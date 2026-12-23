// What a time log can be marked with, beyond the job and the hours. An XP modifier ("helping an apprentice",
// "out of hours", "unwell") earns a bonus on the log's XP once a team lead has approved it; the log's own XP comes
// straight away. "Not work hours" keeps a log out of the day's and week's hours (and overtime), for time that
// overlaps other time or isn't working time, while it still counts on its job.
import { teamsOf, leadsOfTeam } from './permissions.js';
import { record } from './audit.js';

// checkIn: the team lead is asked to check in on the person, not only to review the bonus.
export const MODIFIERS = [
  { id: 'apprentice', name: 'Helping or training an apprentice', bonus: 0.2, about: 'Work slowed down by showing an apprentice or trainee how it\'s done.' },
  { id: 'out-of-hours', name: 'Out of hours', bonus: 0.25, about: 'Evenings, nights, weekends or bank holidays.' },
  { id: 'callout', name: 'Emergency breakdown or call-out', bonus: 0.2, about: 'Dropping everything for a customer who\'s stopped.' },
  { id: 'unwell', name: 'Working while unwell', bonus: 0.15, about: 'Carried on while not well, rather than taking the time off.', checkIn: true },
  { id: 'personal', name: 'Going through a difficult time', bonus: 0.15, about: 'Something outside work, such as family, home or personal life, is making work harder at the moment.', checkIn: true },
  { id: 'covering', name: 'Covering for a colleague', bonus: 0.1, about: 'Picking up someone else\'s work while they\'re away.' },
];
// No longer offered, but still named on the time logs that have them.
const RETIRED = [
  { id: 'unfamiliar', name: 'New or unfamiliar work', bonus: 0.1 },
  { id: 'conditions', name: 'Difficult conditions', bonus: 0.1 },
];
const offered = new Map(MODIFIERS.map((m) => [m.id, m]));
const byId = new Map([...RETIRED, ...MODIFIERS].map((m) => [m.id, m]));
// What the log form offers, without the bonus sizes; retired ones only name a log that already has one.
export const offeredList = () => [...MODIFIERS.map(({ id, name, about, checkIn }) => ({ id, name, about, checkIn: Boolean(checkIn) })), ...RETIRED.map(({ id, name }) => ({ id, name, retired: true }))];
export const modifierName = (id) => byId.get(id)?.name || null;

const chunk = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
const marks = (n) => Array(n).fill('?').join(',');

// The marks on these time logs, by worklog.
export async function marksFor(env, worklogIds) {
  const map = new Map();
  for (const part of chunk([...new Set(worklogIds.map(String))], 80)) {
    const { results } = await env.DB.prepare(`SELECT * FROM worklog_marks WHERE worklog_id IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of results) map.set(String(r.worklog_id), r);
  }
  return map;
}

// The XP multiplier each time log's approved modifier adds (1 + its bonus), by worklog.
export async function multipliersFor(env, worklogIds) {
  const out = new Map();
  for (const [id, m] of await marksFor(env, worklogIds)) if (m.modifier && m.bonus_status === 'approved' && m.bonus > 0) out.set(id, 1 + m.bonus);
  return out;
}

// Sets a time log's modifier and "not work hours", as its owner logs or changes it. A modifier newly chosen (or
// changed) waits for a team lead; taking it off takes off any bonus. Returns what changed, for the caller to
// work the log's XP and the week's hours out again.
export async function setMarks(env, viewer, worklogId, { modifier, notWorkHours, log = null } = {}) {
  const id = String(worklogId || '');
  if (!id) return { changed: false };
  const now = new Date().toISOString();
  const prev = await env.DB.prepare('SELECT * FROM worklog_marks WHERE worklog_id = ?').bind(id).first().catch(() => null);
  // A retired modifier stays on a log that already has it; a new choice has to be one still offered.
  const mod = modifier === undefined || (modifier && modifier === prev?.modifier) ? prev?.modifier ?? null : (modifier && offered.has(modifier) ? modifier : null);
  const nwh = notWorkHours === undefined ? Boolean(prev?.not_work_hours) : Boolean(notWorkHours);
  if (!prev && !mod && !nwh) return { changed: false };
  const modChanged = (prev?.modifier || null) !== mod;
  const status = !mod ? null : modChanged ? 'pending' : prev?.bonus_status || 'pending';
  const bonus = mod ? (modChanged ? byId.get(mod).bonus : prev?.bonus ?? byId.get(mod).bonus) : null;
  await env.DB.prepare(`INSERT INTO worklog_marks (worklog_id, account_id, modifier, bonus, bonus_status, decided_by, decided_at, decline_note, not_work_hours, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(worklog_id) DO UPDATE SET modifier = excluded.modifier, bonus = excluded.bonus, bonus_status = excluded.bonus_status,
        decided_by = excluded.decided_by, decided_at = excluded.decided_at, decline_note = excluded.decline_note, not_work_hours = excluded.not_work_hours, updated_at = excluded.updated_at`)
    .bind(id, viewer.accountId, mod, bonus, status, modChanged ? null : prev?.decided_by ?? null, modChanged ? null : prev?.decided_at ?? null,
      modChanged ? null : prev?.decline_note ?? null, nwh ? 1 : 0, prev?.created_at || now, now).run();
  if (modChanged && mod) await tellLeads(env, viewer, id, mod, log).catch(() => {});
  return { changed: modChanged || Boolean(prev?.not_work_hours) !== nwh, xpChanged: modChanged && prev?.bonus_status === 'approved', hoursChanged: Boolean(prev?.not_work_hours) !== nwh };
}

// A modifier chosen: the person's team leads hear about it, to review it in Quick tasks. For one that
// says the person is struggling (unwell, or a difficult time), they're asked to check in on them too.
async function tellLeads(env, viewer, worklogId, modId, given = null) {
  const m = byId.get(modId);
  const leads = await approversOf(env, viewer.accountId);
  if (!m || !leads.size) return;
  const emp = await env.DB.prepare('SELECT name FROM employees WHERE account_id = ?').bind(viewer.accountId).first().catch(() => null);
  const who = emp?.name || viewer.employee?.name || viewer.email || 'Someone in your team';
  const log = (await env.DB.prepare('SELECT l.work_date, l.seconds, j.issue_key, j.summary FROM xp_ledger l LEFT JOIN jobs j ON j.issue_id = l.issue_id WHERE l.worklog_id = ?').bind(worklogId).first().catch(() => null)) || given;
  const when = log ? ` on ${log.work_date}${log.issue_key ? `, ${log.issue_key}${log.summary ? ` ${log.summary}` : ''}` : ''}` : '';
  const subject = m.checkIn ? `Check in with ${who}: "${m.name}"` : `${who} marked a time log "${m.name}"`;
  const body = m.checkIn
    ? `${who} marked a time log${when} as "${m.name}". Please check in with them to see how they are and whether they need any extra support.\n\nThe bonus XP for it is waiting for you to review in Quick tasks on the hub's home page.`
    : `${who} marked a time log${when} as "${m.name}". The bonus XP for it is waiting for you to review in Quick tasks on the hub's home page.`;
  const { toPerson } = await import('./notify.js');
  for (const lead of leads) {
    await toPerson(env, lead, { tile: 'time', kind: 'xp-modifier', dedupe: `xp-modifier:${worklogId}:${modId}`, subject, body, link: '#/', ref: { notTo: viewer.accountId } });
  }
}

// Who can approve someone's bonus: a lead of one of their teams (not themselves), or Management and admins.
async function approversOf(env, accountId) {
  const emp = await env.DB.prepare('SELECT * FROM employees WHERE account_id = ?').bind(accountId).first();
  const ids = new Set();
  if (emp) for (const team of teamsOf(emp)) for (const l of await leadsOfTeam(env, team).catch(() => [])) if (l.account_id && l.account_id !== accountId) ids.add(l.account_id);
  return ids;
}
const isManagement = (viewer) => Boolean(viewer.isAdmin || (viewer.groups || []).includes('management'));

// Bonuses waiting for this viewer: their team's, or everyone's for Management and admins. Never their own.
export async function pendingFor(env, viewer) {
  const { results } = await env.DB.prepare(`SELECT m.*, l.work_date, l.start_time, l.seconds, l.xp, l.description, j.issue_key, j.summary, e.name AS person, e.chart_sa
      FROM worklog_marks m JOIN xp_ledger l ON l.worklog_id = m.worklog_id LEFT JOIN jobs j ON j.issue_id = l.issue_id LEFT JOIN employees e ON e.account_id = m.account_id
      WHERE m.bonus_status = 'pending' AND m.modifier IS NOT NULL ORDER BY l.work_date DESC LIMIT 200`).all().catch(() => ({ results: [] }));
  const out = [];
  for (const r of results) {
    if (r.account_id === viewer.accountId) continue;
    if (!isManagement(viewer) && !(await approversOf(env, r.account_id)).has(viewer.accountId)) continue;
    out.push({ id: r.worklog_id, person: r.person || 'Someone', date: r.work_date, start: r.start_time, seconds: r.seconds, key: r.issue_key, summary: r.summary || '',
      description: r.description || '', modifier: r.modifier, modifierName: modifierName(r.modifier), bonus: r.bonus, xp: r.xp, bonusXp: Math.round((r.xp || 0) * (r.bonus || 0)),
      region: r.chart_sa ? 'sa' : 'uk' });
  }
  return out;
}

// A team lead (or Management) approves or declines a bonus; the log's XP is worked out again to match.
export async function decide(env, viewer, { worklogId, approve, note }) {
  const id = String(worklogId || '');
  const m = await env.DB.prepare('SELECT * FROM worklog_marks WHERE worklog_id = ?').bind(id).first();
  if (!m || !m.modifier) throw Object.assign(new Error('That bonus could not be found.'), { status: 404 });
  if (m.account_id === viewer.accountId) throw Object.assign(new Error("You can't approve your own bonus."), { status: 403 });
  if (!isManagement(viewer) && !(await approversOf(env, m.account_id)).has(viewer.accountId)) throw Object.assign(new Error('Only their team lead or Management can decide this.'), { status: 403 });
  const status = approve ? 'approved' : 'declined';
  await env.DB.prepare('UPDATE worklog_marks SET bonus_status = ?, decided_by = ?, decided_at = ?, decline_note = ?, updated_at = ? WHERE worklog_id = ?')
    .bind(status, viewer.employee?.name || viewer.email || 'Someone', new Date().toISOString(), approve ? null : String(note || '').slice(0, 300) || null, new Date().toISOString(), id).run();
  await rework(env, [id]);
  await record(env, viewer, { area: 'My time', action: approve ? 'approved an XP bonus' : 'declined an XP bonus', subjectType: 'worklog', subjectId: id, label: modifierName(m.modifier) || m.modifier }).catch(() => {});
  return { ok: true, status };
}

// The XP on these time logs worked out again, from what the hub already holds for them.
export async function rework(env, worklogIds) {
  const ids = [...new Set(worklogIds.map(String))];
  const rows = [];
  for (const part of chunk(ids, 80)) {
    const { results } = await env.DB.prepare(`SELECT worklog_id, account_id, issue_id, work_date, seconds, description, logged_at, start_time FROM xp_ledger WHERE worklog_id IN (${marks(part.length)})`).bind(...part).all();
    rows.push(...results);
  }
  if (!rows.length) return { changed: 0 };
  const { processWorklogs } = await import('./sync.js');
  // Forcing the change through: the ledger's own XP is cleared first, so the new figure is always written.
  for (const part of chunk(rows.map((r) => r.worklog_id), 80)) await env.DB.prepare(`UPDATE xp_ledger SET xp = -1 WHERE worklog_id IN (${marks(part.length)})`).bind(...part).run();
  return processWorklogs(env, rows.map((r) => ({ id: r.worklog_id, accountId: r.account_id, issueId: r.issue_id, startDate: r.work_date, seconds: r.seconds,
    description: r.description || '', loggedAt: r.logged_at, startTime: r.start_time })));
}

// Time logs kept out of someone's hours, for SQL: "AND l.worklog_id NOT IN (...)".
export const NOT_WORK_HOURS_SQL = "(SELECT worklog_id FROM worklog_marks WHERE not_work_hours = 1)";
