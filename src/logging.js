// Finding the right item to log time against, and writing the worklog to Tempo.
import { jira, searchJql, customerProjects, CUSTOMER_CATEGORY_IDS as CATEGORY_IDS, issueKeyOf, projectKeyOf, mustBeHubIssue, getIssue, blockedForLookup, statusAllowed } from './jira.js';
import { raiseAlert, londonDate, processWorklogs, ledgerChanged, noteDeleted, refreshSnapshots } from './sync.js';
import { normalise } from './tempo.js';
import { applyOvertime, mondayOfDay } from './overtime.js';
import { record } from './audit.js';
import { weekHoursOf, workDaysOf, weekdayOf } from './hours.js';
import { stageNameOf } from './jobs.js';

const TEMPO = 'https://api.tempo.io/4';

export const IMS_PROJECTS = [
  ['GOALS', 'Strategic Objectives'],
  ['LEGAL', 'Legal & Policy'],
  ['HEALTH', 'Health & Safety'],
  ['COMPLIANCE', 'Compliance & Training'],
  ['FINANCE', 'Finance'],
  ['INNOV', 'Innovation Pipeline'],
  ['IS', 'Information Security'],
  ['MARKETING', 'Marketing'],
  ['SUGGEST', 'Operational Improvements'],
  ['QA', 'Quality Assurance'],
];

export const PMB_CATEGORIES = ['Non-Work', 'General Service', 'Admin', 'Dev Ops', 'Housekeeping', 'Management', 'Training'];
export const CUSTOMER_CATEGORY_IDS = CATEGORY_IDS;
const PSC_TYPES = ['Snag', 'Incident', 'Further Investigation', 'PSC', 'Problem', 'Change', 'Service Request'];
const PSC_CLOSED = ['Resolved [Promtek]', 'Verified [Customer]'];
const TEAM_FIELD = 'customfield_14562';
const XP_RATE_FIELD = 'customfield_16566';

const ELO_FIELD = 'customfield_15378';
const LIST_FIELDS = ['summary', 'issuetype', 'status', 'parent', 'project', XP_RATE_FIELD, TEAM_FIELD, ELO_FIELD, 'assignee'];
const quoted = (values) => values.map((v) => `"${v}"`).join(', ');

// What an item is worth to log against, from its XP Rate.
function rateNote(issue) {
  const rate = parseFloat(issue.fields?.[XP_RATE_FIELD]);
  if (!Number.isFinite(rate) || rate === 1) return null;
  if (rate === 0) return 'No XP';
  return `${Math.round(rate * 100)}% XP`;
}

function asOption(issue, { next = null } = {}) {
  return {
    id: issue.key,
    issueId: String(issue.id),
    label: issue.key,
    title: issue.fields?.summary || '',
    sublabel: [issue.fields?.issuetype?.name, issue.fields?.status?.name].filter(Boolean).join(', '),
    note: rateNote(issue),
    rate: Number.isFinite(parseFloat(issue.fields?.[XP_RATE_FIELD])) ? parseFloat(issue.fields[XP_RATE_FIELD]) : 1,
    jobElo: Number.isFinite(parseFloat(issue.fields?.[ELO_FIELD])) ? parseFloat(issue.fields[ELO_FIELD]) : null,
    loggable: true,
    next,
  };
}

async function issuesFor(env, jql, { next = null, limit = 60 } = {}) {
  // Cancelled items aren't offered for time.
  const issues = (await searchJql(env, jql, LIST_FIELDS, { limit })).filter((i) => !/cancel/i.test(String(i.fields?.status?.name || '')));
  return issues.map((i) => asOption(i, { next: next ? `${next}:${i.key}` : null }));
}

async function customerProjectOptions(env, region) {
  const projects = (await customerProjects(env)).filter((p) => p.region === region);
  return projects.map((p) => ({ id: p.key, label: p.name, sublabel: p.key, loggable: false, next: `customer:${region}:${p.key}` }));
}

// One step of the "what did you work on?" tree. node is a colon-separated path.
export async function browse(env, node = 'root') {
  const [head, ...rest] = String(node).split(':');

  if (head === 'root') {
    return {
      title: 'What were you working on?',
      options: [
        { id: 'internal', label: 'Internal', sublabel: 'IMS projects and general tasks', next: 'internal' },
        { id: 'customer', label: 'Customer work', sublabel: 'Orders, service and contracts', next: 'customer' },
      ],
    };
  }

  if (head === 'internal') {
    if (!rest.length) {
      return {
        title: 'Internal work',
        options: [
          { id: 'ims', label: 'IMS', sublabel: 'The ten management system projects', next: 'internal:ims' },
          { id: 'general', label: 'General tasks', sublabel: 'Admin, training, housekeeping, leave', next: 'internal:general' },
        ],
      };
    }
    if (rest[0] === 'ims') {
      if (rest.length === 1) {
        return {
          title: 'Which IMS project?',
          options: IMS_PROJECTS.map(([key, name]) => ({ id: key, label: name, sublabel: key, next: `internal:ims:${key}` })),
        };
      }
      return {
        title: `${IMS_PROJECTS.find(([k]) => k === rest[1])?.[1] || rest[1]}`,
        subtitle: 'Open items',
        options: await issuesFor(env, `project = "${projectKeyOf(rest[1])}" AND statusCategory != Done ORDER BY updated DESC`),
      };
    }
    if (rest[0] === 'general') {
      if (rest.length === 1) {
        return {
          title: 'Which kind of task?',
          options: PMB_CATEGORIES.map((status) => ({ id: status, label: status, next: `internal:general:${status}` })),
        };
      }
      return {
        title: rest.slice(1).join(':'),
        options: await issuesFor(env, `project = PMB AND status = "${rest.slice(1).join(':')}" ORDER BY summary ASC`),
      };
    }
  }

  if (head === 'customer') {
    if (!rest.length) {
      return {
        title: 'Which customer?',
        options: [
          { id: 'uk', label: 'UK customers', next: 'customer:uk' },
          { id: 'sa', label: 'South Africa customers', next: 'customer:sa' },
        ],
      };
    }
    const [region, rawProject, branch, ...tail] = rest;
    if (!rawProject) return { title: 'Which customer?', options: await customerProjectOptions(env, region) };
    const projectKey = projectKeyOf(rawProject);

    if (!branch) {
      return {
        title: projectKey,
        subtitle: 'What kind of work?',
        options: [
          { id: 'service', label: 'Service', next: `customer:${region}:${projectKey}:service` },
          { id: 'projecting', label: 'Projecting', next: `customer:${region}:${projectKey}:projecting` },
        ],
      };
    }

    if (branch === 'projecting') {
      return {
        title: `${projectKey} projecting`,
        subtitle: 'Open orders',
        options: await issuesFor(env,
          `project = "${projectKey}" AND issuetype = Epic AND "${TEAM_FIELD}" = 12681 AND statusCategory != Done ORDER BY updated DESC`,
          { next: 'epic' }),
      };
    }

    if (branch === 'service') {
      if (!tail.length) {
        return {
          title: `${projectKey} service`,
          options: [
            { id: 'psc', label: 'Support and contract work', sublabel: 'PSCs, snags and the maintenance contract', next: `customer:${region}:${projectKey}:service:psc` },
            { id: 'orders', label: 'Service orders', sublabel: 'Quoted service jobs', next: `customer:${region}:${projectKey}:service:orders` },
          ],
        };
      }
      if (tail[0] === 'orders') {
        return {
          title: `${projectKey} service orders`,
          options: await issuesFor(env,
            `project = "${projectKey}" AND issuetype = Epic AND "${TEAM_FIELD}" = 12680 AND statusCategory != Done ORDER BY updated DESC`,
            { next: 'epic' }),
        };
      }
      const contracts = await issuesFor(env, `project = "${projectKey}" AND issuetype = "Service Contract" ORDER BY created DESC`, { limit: 5 });
      const open = await issuesFor(env,
        `project = "${projectKey}" AND issuetype in (${quoted(PSC_TYPES)}) AND status not in (${quoted(PSC_CLOSED)}) ORDER BY updated DESC`);
      return {
        title: `${projectKey} support`,
        subtitle: open.length ? 'Open items and the contract' : 'No open items, so log against the contract',
        options: [...open, ...contracts],
        canCreatePsc: { projectKey },
      };
    }
  }

  // An order: its categories, then the stages underneath. Any item picked (from a search, the shortcuts
  // or the tree) shows what's under it the same way, with the item itself offered to log to instead.
  if (head === 'epic' || head === 'parent' || head === 'item') {
    const key = issueKeyOf(rest[0]);
    const [self] = await searchJql(env, `key = "${key}"`, LIST_FIELDS);
    const isEpic = String(self?.fields?.issuetype?.name || '').toLowerCase() === 'epic' || head === 'epic';
    const children = await issuesFor(env, `parent = "${key}" ORDER BY summary ASC`, { next: isEpic ? 'item' : null });
    const kind = isEpic ? 'order' : head === 'parent' || /categor/i.test(self?.fields?.issuetype?.name || '') ? 'category' : 'item';
    return {
      title: self ? `${key} ${self.fields?.summary || ''}`.trim() : key,
      subtitle: children.length ? (isEpic ? 'Pick the part you worked on' : 'Pick the stage you worked on') : (isEpic ? 'No breakdown on this order' : 'Nothing under it'),
      options: children,
      self: self ? { ...asOption(self), kind } : null,
      flaggable: self && !isEpic ? { issueKey: key, summary: self.fields?.summary || '' } : null,
    };
  }

  throw new Error('Unknown step.');
}

// The shortcuts that skip the tree: what you logged against lately, what you
// starred, and what Jira says is yours.
export const MAX_FAVOURITES = 30;

export async function shortcuts(env, accountId, owner = accountId) {
  const { results } = await env.DB.prepare(
    `SELECT j.issue_key, j.summary, MAX(l.work_date) AS last_used
       FROM xp_ledger l JOIN jobs j ON j.issue_id = l.issue_id
      WHERE l.account_id = ? GROUP BY l.issue_id ORDER BY last_used DESC LIMIT 8`
  ).bind(accountId).all();
  const favRows = (await env.DB.prepare(
    'SELECT issue_key, issue_id, title, sublabel FROM log_favourites WHERE account_id = ? ORDER BY added_at DESC LIMIT ?'
  ).bind(owner, MAX_FAVOURITES).all()).results || [];

  let assigned = [];
  try {
    assigned = await issuesFor(env, `assignee = "${accountId}" AND statusCategory != Done ORDER BY updated DESC`, { limit: 15 });
  } catch (err) {
    console.warn('Assigned lookup failed:', err.message);
  }

  const recentKeys = results.map((r) => r.issue_key).filter(Boolean);
  const favKeys = favRows.map((r) => r.issue_key);
  const keys = [...new Set([...recentKeys, ...favKeys])];
  let found = [];
  if (keys.length) {
    try {
      found = await issuesFor(env, `key in (${quoted(keys)})`, { limit: keys.length });
    } catch (err) {
      console.warn('Shortcut lookup failed:', err.message);
    }
  }
  const byKey = new Map(found.map((o) => [o.id, o]));
  const recent = recentKeys.map((k) => byKey.get(k)).filter(Boolean);
  const favourites = favRows.map((r) => byKey.get(r.issue_key) || {
    id: r.issue_key, issueId: r.issue_id, label: r.issue_key, title: r.title || '', sublabel: r.sublabel || '',
    note: null, rate: 1, jobElo: null, loggable: true, next: null,
  });
  return { recent, favourites, assigned };
}

// Star or unstar an item. A snapshot of its title is kept so the list still
// reads sensibly if Jira can't be reached.
export async function setFavourite(env, owner, { key, issueId, title, sublabel, on }) {
  const issueKey = String(key || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(issueKey)) throw new Error('That is not a Jira key.');
  if (!on) {
    await env.DB.prepare('DELETE FROM log_favourites WHERE account_id = ? AND issue_key = ?').bind(owner, issueKey).run();
    return { ok: true, on: false };
  }
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM log_favourites WHERE account_id = ?').bind(owner).first();
  const exists = await env.DB.prepare('SELECT 1 AS x FROM log_favourites WHERE account_id = ? AND issue_key = ?').bind(owner, issueKey).first();
  if (!exists && (count?.n || 0) >= MAX_FAVOURITES) throw new Error(`You can keep up to ${MAX_FAVOURITES} favourites. Unstar one first.`);
  await env.DB.prepare(
    `INSERT INTO log_favourites (account_id, issue_key, issue_id, title, sublabel, added_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, issue_key) DO UPDATE SET issue_id = excluded.issue_id, title = excluded.title, sublabel = excluded.sublabel`
  ).bind(owner, issueKey, issueId ? String(issueId) : null, String(title || '').slice(0, 300), String(sublabel || '').slice(0, 200),
    new Date().toISOString()).run();
  return { ok: true, on: true };
}

export async function search(env, query) {
  const q = String(query || '').trim();
  if (q.length < 2) return { options: [] };
  const isKey = /^[A-Za-z][A-Za-z0-9]+-\d+$/.test(q);
  const jql = isKey
    ? `key = "${q.toUpperCase()}"`
    : `summary ~ "${q.replace(/["\\]/g, '')}" AND statusCategory != Done ORDER BY updated DESC`;
  try {
    return { options: await issuesFor(env, jql, { limit: 25 }) };
  } catch (err) {
    return { options: [], error: 'No match for that. Check the key, or try a word from the summary.' };
  }
}

// The Jira items that were on someone's screen when they went to log time, ready to log against.
// Orders (epics) aren't logged to, so they're left out, as are projects the hub doesn't use.
export async function itemsByKey(env, keys) {
  const list = [...new Set(String(keys || '').split(',').map((k) => k.trim().toUpperCase()).filter((k) => /^[A-Z][A-Z0-9_]*-\d+$/.test(k)))]
    .filter((k) => !blockedForLookup(k.split('-')[0])).slice(0, 15);
  if (!list.length) return { options: [] };
  const fields = LIST_FIELDS;
  let issues;
  try {
    issues = await searchJql(env, `key in (${list.join(',')})`, fields, { limit: 20 });
  } catch {
    // One key that's gone makes the whole search fail, so each is looked up on its own.
    issues = [];
    for (const k of list) { try { issues.push(...await searchJql(env, `key = ${k}`, fields, { limit: 1 })); } catch { /* gone or hidden */ } }
  }
  const byKey = new Map(issues.filter((i) => String(i.fields?.issuetype?.name || '').toLowerCase() !== 'epic').map((i) => [i.key, asOption(i)]));
  return { options: list.map((k) => byKey.get(k)).filter(Boolean) };
}

// What this kind of stage usually takes, from finished work.
export async function stageHint(env, issueKey) {
  if (!issueKey) return null;
  const issue = (await searchJql(env, `key = "${issueKeyOf(issueKey)}"`, ['summary', 'parent']))[0];
  if (!issue) return null;
  const name = stageNameOf(issue.fields?.summary, issue.key);
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS times, AVG(actual_seconds) / 3600.0 AS mean_hours
       FROM completed_jobs WHERE kind = 'stage' AND stage_name = ? AND actual_seconds > 0`
  ).bind(name).first();
  if (!row || row.times < 2) return null;
  return { stage: name, times: row.times, typicalHours: row.mean_hours };
}

// ---------- Writing the worklog ----------

export async function createWorklog(env, viewer, { issueId, issueKey, seconds, date, startTime, description, chargeable, modifier, notWorkHours }) {
  if (!viewer.accountId) throw new Error("Your account isn't linked to an employee record yet.");
  if (!issueId) throw new Error('Choose something to log against.');
  const secs = Math.round(Number(seconds));
  if (!Number.isFinite(secs) || secs < 60) throw new Error('Log at least a minute.');
  if (secs > 16 * 3600) throw new Error('That is more than 16 hours. Split it across days instead.');
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : londonDate();
  if (day > londonDate()) throw new Error("You can't log time in the future.");

  const res = await fetch(`${TEMPO}/worklogs`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.TEMPO_API_TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      issueId: Number(issueId),
      // Always the signed-in person: nobody can log time as someone else.
      authorAccountId: viewer.accountId,
      timeSpentSeconds: secs,
      startDate: day,
      startTime: /^\d{2}:\d{2}(:\d{2})?$/.test(startTime || '') ? (startTime.length === 5 ? `${startTime}:00` : startTime) : '09:00:00',
      description: String(description || '').slice(0, 500) || 'Logged from Promtek Hub',
    }),
  });
  if (!res.ok) throw new Error(`Tempo wouldn't accept that (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const worklog = await res.json();
  // Time on a service contract item comes with whether it's chargeable, for the token clock.
  if (typeof chargeable === 'boolean') {
    const onContract = await env.DB.prepare('SELECT issue_key FROM contracts WHERE issue_id = ?').bind(String(issueId)).first().catch(() => null);
    if (onContract) await (await import('./contracts.js')).saveTimeCharge(env, viewer, worklog.tempoWorklogId, issueId, chargeable);
  }
  // An XP modifier (its bonus waits for a team lead) and "not work hours", kept in the hub against the log.
  let marked = null;
  if (modifier || notWorkHours) marked = await (await import('./xp-modifiers.js')).setMarks(env, viewer, worklog.tempoWorklogId, { modifier: modifier || null, notWorkHours: Boolean(notWorkHours), log: { work_date: day, issue_key: issueKey } }).catch((err) => { console.warn('Time log marks not saved:', err.message); return null; });
  return { worklogId: String(worklog.tempoWorklogId), issueKey, seconds: secs, date: day, modifier: marked ? modifier || null : null, notWorkHours: Boolean(marked && notWorkHours) };
}

// Engineers can raise service items, and nothing else.
export async function createPsc(env, viewer, { projectKey, issueType, summary, description }) {
  if (!PSC_TYPES.includes(issueType)) throw new Error('Choose a service item type.');
  if (!projectKey || !String(summary || '').trim()) throw new Error('A project and a summary are needed.');
  projectKey = await mustBeHubIssue(env, projectKeyOf(projectKey));

  const created = await jira(env, '/rest/api/3/issue', {
    method: 'POST',
    body: JSON.stringify({
      fields: {
        project: { key: projectKey },
        issuetype: { name: issueType },
        summary: String(summary).slice(0, 250),
        assignee: { id: viewer.accountId },
        description: {
          type: 'doc', version: 1,
          content: [{ type: 'paragraph', content: [{ type: 'text', text: String(description || 'Raised from Promtek Hub.').slice(0, 2000) }] }],
        },
      },
    }),
  });
  return { key: created.key, id: String(created.id) };
}

// Tells the team lead a stage may be missing, without creating anything.
export async function flagMissingStage(env, viewer, { issueKey, summary, note }) {
  await raiseAlert(env, {
    kind: 'missing-stage',
    dedupe: `missing-stage:${issueKey}:${viewer.accountId}:${londonDate()}`,
    subject: `Possible missing stage on ${issueKey}`,
    body: `${viewer.employee?.name || viewer.email} logged time against ${issueKey} (${summary}) because no stage matched the work.\n\n`
      + `What they did: ${String(note || 'Not described').slice(0, 500)}\n\n`
      + 'Worth checking whether the quote missed a stage.',
  });
  return { ok: true };
}

// ---------- A day's time, and changing what's logged ----------

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const timeOf = (t) => (/^\d{2}:\d{2}(:\d{2})?$/.test(t || '') ? (t.length === 5 ? `${t}:00` : t) : null);
const tempoHeaders = (env) => ({ Authorization: `Bearer ${env.TEMPO_API_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json' });

// Everything someone has logged on one day, in the order it happened.
export async function dayLogs(env, viewer, date) {
  const day = isDay(date) ? date : londonDate();
  if (!viewer.accountId) return { date: day, entries: [] };
  const { results } = await env.DB.prepare(
    `SELECT l.worklog_id, l.work_date, l.start_time, l.seconds, l.description, j.issue_key, j.summary, m.modifier, m.bonus_status, COALESCE(m.not_work_hours, 0) AS not_work_hours
       FROM xp_ledger l LEFT JOIN jobs j ON j.issue_id = l.issue_id LEFT JOIN worklog_marks m ON m.worklog_id = l.worklog_id
      WHERE l.account_id = ? AND l.work_date = ? ORDER BY COALESCE(l.start_time, '99:99'), l.logged_at`
  ).bind(viewer.accountId, day).all();
  const emp = await env.DB.prepare('SELECT weekly_hours, work_days FROM employees WHERE account_id = ?').bind(viewer.accountId).first();
  const days = workDaysOf(emp?.work_days);
  return { date: day, entries: results, workDay: days.includes(weekdayOf(day)), dailySeconds: Math.round((weekHoursOf(emp) * 3600) / days.length) };
}

// Only the person who logged it can change it, from the hub.
async function ownWorklog(env, viewer, worklogId) {
  if (!viewer.accountId) throw refuse("Your account isn't linked to an employee record yet.");
  const id = String(worklogId || '');
  if (!/^\d{1,20}$/.test(id)) throw refuse('That time log could not be found.', 404);
  const row = await env.DB.prepare('SELECT * FROM xp_ledger WHERE worklog_id = ?').bind(id).first();
  if (!row || row.account_id !== viewer.accountId) throw refuse('That time log isn\'t yours to change.', 403);
  const res = await fetch(`${TEMPO}/worklogs/${id}`, { headers: tempoHeaders(env) });
  if (res.status === 404) {
    await env.DB.prepare('DELETE FROM xp_ledger WHERE worklog_id = ?').bind(id).run();
    await noteDeleted(env, [row]);
    await applyOvertime(env, [{ accountId: viewer.accountId, monday: mondayOfDay(row.work_date) }]).catch(() => {});
    await ledgerChanged(env);
    throw refuse('That time log has already gone from Tempo.', 404);
  }
  if (!res.ok) throw new Error(`Tempo ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const wl = await res.json();
  if ((wl.author?.accountId || wl.worker?.accountId) !== viewer.accountId) throw refuse('That time log isn\'t yours to change.', 403);
  return { id, row, wl };
}

export async function updateWorklog(env, viewer, { worklogId, seconds, date, startTime, description, modifier, notWorkHours }) {
  const { id, row, wl } = await ownWorklog(env, viewer, worklogId);
  const secs = Math.round(Number(seconds));
  if (!Number.isFinite(secs) || secs < 60) throw refuse('Log at least a minute.');
  if (secs > 16 * 3600) throw refuse('That is more than 16 hours. Split it across days instead.');
  const day = isDay(date) ? date : row.work_date;
  if (day > londonDate()) throw refuse("You can't log time in the future.");
  const body = {
    issueId: Number(wl.issue?.id ?? row.issue_id),
    authorAccountId: viewer.accountId,
    timeSpentSeconds: secs,
    startDate: day,
    startTime: timeOf(startTime) || wl.startTime || '09:00:00',
    description: (description === undefined ? wl.description : String(description || '').slice(0, 500)) || 'Logged from Promtek Hub',
  };
  // Tempo replaces the whole worklog, so anything else on it is sent back unchanged.
  if (wl.billableSeconds != null) body.billableSeconds = wl.billableSeconds === wl.timeSpentSeconds ? secs : Math.min(wl.billableSeconds, secs);
  const attrs = wl.attributes?.values || [];
  if (attrs.length) body.attributes = attrs.map((a) => ({ key: a.key, value: a.value }));
  const res = await fetch(`${TEMPO}/worklogs/${id}`, { method: 'PUT', headers: tempoHeaders(env), body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Tempo wouldn't accept that (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const saved = normalise(await res.json());
  // The marks go with the log: to its new ID if Tempo gave it one, and changed if asked.
  const XM = await import('./xp-modifiers.js');
  if (saved.id && saved.id !== id) await env.DB.prepare('UPDATE worklog_marks SET worklog_id = ? WHERE worklog_id = ?').bind(saved.id, id).run().catch(() => {});
  const marked = (modifier !== undefined || notWorkHours !== undefined)
    ? await XM.setMarks(env, viewer, saved.id || id, { modifier, notWorkHours }).catch((err) => { console.warn('Time log marks not saved:', err.message); return null; }) : null;
  // Tempo can save a change as a new worklog: the old one goes, so it isn't counted twice.
  if (saved.id && saved.id !== id) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM xp_ledger WHERE worklog_id = ?').bind(id),
      env.DB.prepare('DELETE FROM unmatched_worklogs WHERE worklog_id = ?').bind(id),
    ]);
    await noteDeleted(env, [row]);
  }
  await processWorklogs(env, [saved]);
  // A bonus taken off, or the log moved in or out of work hours: its XP and its week's hours are worked out again.
  if (marked?.xpChanged) await XM.rework(env, [saved.id || id]).catch(() => {});
  if (marked?.hoursChanged) { await applyOvertime(env, [{ accountId: viewer.accountId, monday: mondayOfDay(day) }]).catch(() => {}); await ledgerChanged(env); }
  // Moved out of today or before: the week it left is worked out again too.
  if (mondayOfDay(row.work_date) !== mondayOfDay(day)) await applyOvertime(env, [{ accountId: viewer.accountId, monday: mondayOfDay(row.work_date) }]).catch(() => {});
  await record(env, viewer, { area: 'My time', action: 'changed a time log', subjectType: 'worklog', subjectId: id, label: row.description || id,
    changes: [
      ...(row.seconds !== secs ? [{ label: 'Time', before: `${Math.round(row.seconds / 60)}m`, after: `${Math.round(secs / 60)}m` }] : []),
      ...(row.work_date !== day ? [{ label: 'Date', before: row.work_date, after: day }] : []),
      ...((row.start_time || '').slice(0, 5) !== body.startTime.slice(0, 5) ? [{ label: 'Started', before: (row.start_time || '').slice(0, 5), after: body.startTime.slice(0, 5) }] : []),
    ] }).catch(() => {});
  return { ok: true, worklogId: id, seconds: secs, date: day };
}

export async function deleteWorklog(env, viewer, worklogId) {
  const { id, row } = await ownWorklog(env, viewer, worklogId);
  const res = await fetch(`${TEMPO}/worklogs/${id}`, { method: 'DELETE', headers: tempoHeaders(env) });
  if (!res.ok && res.status !== 404) throw new Error(`Tempo wouldn't remove it (${res.status}): ${(await res.text()).slice(0, 200)}`);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM xp_ledger WHERE worklog_id = ?').bind(id),
    env.DB.prepare('DELETE FROM unmatched_worklogs WHERE worklog_id = ?').bind(id),
  ]);
  await noteDeleted(env, [row]);
  await applyOvertime(env, [{ accountId: viewer.accountId, monday: mondayOfDay(row.work_date) }]).catch(() => {});
  await refreshSnapshots(env, [viewer.accountId], row.work_date).catch(() => {});
  await ledgerChanged(env);
  await record(env, viewer, { area: 'My time', action: 'removed a time log', subjectType: 'worklog', subjectId: id, label: row.description || id,
    changes: [{ label: 'Time', before: `${Math.round(row.seconds / 60)}m on ${row.work_date}`, after: '' }] }).catch(() => {});
  return { ok: true };
}

// ---------- Moving the item on after logging ----------

const CAT_ORDER = { new: 0, indeterminate: 1, done: 2 };

// The statuses an item can move to, with the one that comes next in its workflow
// first. Items in PMB are filed by status, so they're never moved from here.
export async function nextStatus(env, issueId, viewer = null) {
  const id = String(issueId || '');
  if (!/^\d{1,20}$/.test(id)) return { transitions: [] };
  const issue = await getIssue(env, id, ['status', 'project', 'issuetype']);
  const project = String(issue?.fields?.project?.key || '').toUpperCase();
  if (!issue || !project || project === 'PMB' || blockedForLookup(project)) return { transitions: [] };
  const current = issue.fields?.status || {};
  const { transitions = [] } = (await jira(env, `/rest/api/3/issue/${encodeURIComponent(issue.key)}/transitions`)) || {};
  const rank = (c) => CAT_ORDER[c] ?? 1;
  const here = rank(current.statusCategory?.key);
  const list = transitions.map((t) => ({ id: String(t.id), to: t.to?.name || t.name, cat: t.to?.statusCategory?.key || null }))
    .filter((t) => t.to !== current.name && statusAllowed(viewer, t.to));
  // Next: the first move Jira offers that doesn't go back a stage. Jira lists them in workflow order.
  const next = here < 2 ? list.find((t) => rank(t.cat) >= here) || null : null;
  return { key: issue.key, status: current.name || null, statusCat: current.statusCategory?.key || null,
    next: next || null, transitions: next ? [next, ...list.filter((t) => t !== next)] : list };
}

export async function moveAfterLog(env, viewer, { issueId, transitionId }) {
  const { key, transitions } = await nextStatus(env, issueId, viewer);
  const t = transitions.find((x) => x.id === String(transitionId));
  if (!t) throw refuse('Jira doesn\'t offer that move from where it is now.');
  if (t.cat === 'done') await (await import('./docs.js')).mustAllowDone(env, key);
  await jira(env, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: t.id } }) });
  await record(env, viewer, { area: 'Log time', action: 'moved an item on', subjectType: 'jira', subjectId: key, label: key, changes: [{ label: 'Status', before: '', after: t.to }] }).catch(() => {});
  return { key, status: t.to };
}
