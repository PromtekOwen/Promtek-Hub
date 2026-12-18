// The Jobs tile's History: every job (order) that made progress in a period: its progress percentage
// changed, time was logged on it or anything under it, or one of its categories was finished. Each with
// its customer, team, its progress then and now, the hours and who did them, and the job's folder in
// the shared drive: set by hand, or the Documentation Drive link in the Epic's Description, or found by the hub.
// Progress changes are kept day by day from when the hub started logging them; before that, the WIP's
// month-end figures show which months an order's progress moved in.
import { jira, searchJql, customerProjects } from './jira.js';
import { onlyCountry } from './permissions.js';
import { teamOf } from './jobs.js';

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const IN = 90;
const marks = (n) => Array(n).fill('?').join(',');
const chunk = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? s : null);
const META_DAYS = 2;            // a job's team and status are read from Jira again after this long
const DRIVE_DAYS = 7;           // a job with no folder found is looked for again after this long
const DRIVE_PER_LOAD = 15;      // folders looked for in Drive each time the history is opened
const MAX_JOBS = 1500;
const ENTITY = 'customfield_14321';
const ENTITIES = { 'promtek ltd': 'uk', 'promtek africa': 'sa' };
const OPEN_CHILDREN_HOURS = 6;  // an open order's children are read again after this long; a finished one's once after it finished
const EPICS_PER_READ = 40;      // orders whose children are read in one search
const CHILD_PAGES = 28;         // Jira pages of children read each time the history is opened (the rest on the next)
const jqlDay = (d) => d.replace(/-/g, '/');
const floorPct = (done, total) => (total ? Math.floor((done / total) * 100) / 100 : null);
const textOf = (v) => (v == null ? '' : typeof v === 'string' ? v : v.value || v.name || (Array.isArray(v) ? v.map(textOf).join(', ') : ''));

// Every order (an Epic with an Invoicing Entity) that could have moved in the period: open ones, and those
// finished or changed since it started. Their children (and when each was done) are kept in the hub, read
// again while the order is open, so an order's progress on any day comes from Jira, not only from what the
// hub saw at the time.
// Every Epic is created with its folder in its Description: "Documentation Drive: https://drive.google.com/…".
// That link first; failing it, the first Drive folder link in the Description.
export function driveFromDescription(desc) {
  if (!desc) return null;
  const parts = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (typeof n.text === 'string') parts.push(n.text);
    for (const m of n.marks || []) if (m?.type === 'link' && m.attrs?.href) parts.push(` ${m.attrs.href} `);
    if (n.attrs?.url) parts.push(` ${n.attrs.url} `);
    if (n.type === 'hardBreak' || n.type === 'paragraph') parts.push('\n');
    walk(n.content);
  };
  const text = typeof desc === 'string' ? desc : (walk(desc), parts.join(''));
  const url = /Documentation\s+Drive\s*:?\s*(https:\/\/drive\.google\.com\/[^\s"'<>|\]\)]+)/i.exec(text)?.[1]
    || /(https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/[^\s"'<>|\]\)]+)/i.exec(text)?.[1];
  if (!url) return null;
  const folder = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(url)?.[1];
  return folder ? `https://drive.google.com/drive/folders/${folder}` : url;
}

// A job's team: Promtek Team on the Epic, or its ProjectsTeam / ServiceTeam label.
export function teamFrom(issue) {
  const t = teamOf(issue);
  if (t) return t;
  const labels = (issue.fields?.labels || []).map((l) => String(l).toLowerCase());
  return labels.includes('projectsteam') ? 'Projecting' : labels.includes('serviceteam') ? 'Service' : null;
}

const STATUS_HOURS = 6;         // a job's last status change is read from Jira again after this long

// When each job's status last changed, from Jira's history of the Epic (many at a time), kept for a few hours.
async function lastStatusChanges(env, jobs, meta, allowRead) {
  const out = new Map();
  for (const x of jobs) { const m = meta.get(x.key); if (m?.status_at) out.set(x.key, m.status_at); }
  if (!allowRead) return out;
  const due = jobs.filter((x) => x.id && (!meta.get(x.key)?.status_read_at || Date.now() - Date.parse(meta.get(x.key).status_read_at) > STATUS_HOURS * 3_600_000));
  if (!due.length) return out;
  const keyOf = new Map(due.map((x) => [String(x.id), x.key]));
  const latest = new Map();
  try {
    for (let i = 0; i < due.length; i += 1000) {
      let token = null, pages = 0;
      do {
        const data = await jira(env, '/rest/api/3/changelog/bulkfetch', { method: 'POST',
          body: JSON.stringify({ issueIdsOrKeys: due.slice(i, i + 1000).map((x) => String(x.id)), fieldIds: ['status'], maxResults: 10000, ...(token ? { nextPageToken: token } : {}) }) });
        for (const log of data?.issueChangeLogs || []) {
          const key = keyOf.get(String(log.issueId));
          for (const h of log.changeHistories || []) {
            if (!(h.items || []).some((it) => it.fieldId === 'status' || it.field === 'status')) continue;
            const at = new Date(typeof h.created === 'number' ? h.created : Date.parse(h.created)).toISOString();
            if (key && (!latest.has(key) || at > latest.get(key))) latest.set(key, at);
          }
        }
        token = data?.nextPageToken || null;
      } while (token && ++pages < 6);
    }
  } catch (err) { console.warn('Status changes not read from Jira:', err.message); return out; }
  const now = new Date().toISOString();
  const stmts = due.map((x) => {
    if (latest.has(x.key)) out.set(x.key, latest.get(x.key));
    return env.DB.prepare('INSERT INTO job_meta (epic_key, status_at, status_read_at) VALUES (?, ?, ?) ON CONFLICT(epic_key) DO UPDATE SET status_at = excluded.status_at, status_read_at = excluded.status_read_at')
      .bind(x.key, latest.get(x.key) || null, now);
  });
  for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90)).catch((err) => console.warn('Status changes not kept:', err.message));
  return out;
}

// Each Epic's status changes, from Jira's history (many Epics at a time). Read again when the Epic has changed since.
const STATUS_CALLS = 8;
async function readStatusLog(env, list, calls = STATUS_CALLS) {
  const log = new Map();
  if (!(await env.DB.prepare('SELECT 1 FROM job_status_log LIMIT 1').all().then(() => true, () => false))) return { ready: false, pending: 0, log };
  const readAt = new Map();
  for (const part of chunk(list.map((x) => x.key), IN)) {
    const { results } = await env.DB.prepare(`SELECT epic_key, status_read_at FROM job_meta WHERE epic_key IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of results) readAt.set(r.epic_key, r.status_read_at);
  }
  const due = list.filter((x) => {
    const at = readAt.get(x.key);
    if (!at) return true;
    if (x.updated) return Date.parse(x.updated) > Date.parse(at);
    return Date.now() - Date.parse(at) > 7 * 86_400_000;
  });
  let used = 0, done = 0;
  const now = new Date().toISOString();
  for (const part of chunk(due, 200)) {
    if (used >= calls) break;
    const keyOf = new Map(part.map((x) => [String(x.id), x.key]));
    const found = new Map(part.map((x) => [x.key, []]));
    let token = null, complete = false;
    try {
      do {
        const data = await jira(env, '/rest/api/3/changelog/bulkfetch', { method: 'POST',
          body: JSON.stringify({ issueIdsOrKeys: part.map((x) => String(x.id)), fieldIds: ['status'], maxResults: 1000, ...(token ? { nextPageToken: token } : {}) }) });
        used++;
        for (const l of data?.issueChangeLogs || []) {
          const key = keyOf.get(String(l.issueId));
          if (!key) continue;
          for (const h of l.changeHistories || []) {
            const at = new Date(typeof h.created === 'number' ? h.created : Date.parse(h.created)).toISOString();
            for (const it of h.items || []) if (it.fieldId === 'status' || it.field === 'status') found.get(key).push({ at, from: it.fromString || null, to: it.toString || null });
          }
        }
        token = data?.nextPageToken || null;
        complete = !token;
      } while (token && used < calls);
    } catch (err) { console.warn('Status changes not read from Jira:', err.message); break; }
    if (!complete) break;
    const stmts = [env.DB.prepare(`DELETE FROM job_status_log WHERE epic_key IN (${marks(part.length)})`).bind(...part.map((x) => x.key))];
    for (const [key, rows] of found) {
      for (const r of rows) stmts.push(env.DB.prepare('INSERT INTO job_status_log (epic_key, at, from_status, to_status) VALUES (?, ?, ?, ?)').bind(key, r.at, r.from, r.to));
      const last = rows.map((r) => r.at).sort().at(-1) || null;
      stmts.push(env.DB.prepare('INSERT INTO job_meta (epic_key, status_at, status_read_at) VALUES (?, ?, ?) ON CONFLICT(epic_key) DO UPDATE SET status_at = excluded.status_at, status_read_at = excluded.status_read_at').bind(key, last, now));
    }
    for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
    done += part.length;
  }
  for (const part of chunk(list.map((x) => x.key), IN)) {
    const { results } = await env.DB.prepare(`SELECT epic_key, at, from_status, to_status FROM job_status_log WHERE epic_key IN (${marks(part.length)}) ORDER BY at`).bind(...part).all();
    for (const r of results) { if (!log.has(r.epic_key)) log.set(r.epic_key, []); log.get(r.epic_key).push({ at: r.at, from: r.from_status, to: r.to_status }); }
  }
  return { ready: true, pending: due.length - done, log };
}

const EPIC_LIST_MINUTES = 30;   // the Epics for a period are searched for again after this long
async function ordersFromJira(env, from, to) {
  const cacheKey = `jobs_history_epics2:${from}|${to}`;
  const saved = await env.DB.prepare('SELECT value FROM sync_state WHERE key = ?').bind(cacheKey).first().catch(() => null);
  if (saved) {
    try { const v = JSON.parse(saved.value); if (Date.now() - v.at < EPIC_LIST_MINUTES * 60_000) return v.list; } catch { /* read again */ }
  }
  const list = await searchEpics(env, from, to);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sync_state WHERE key LIKE 'jobs_history_epics%' AND key != ?").bind(cacheKey),
    env.DB.prepare('INSERT OR REPLACE INTO sync_state (key, value) VALUES (?, ?)').bind(cacheKey, JSON.stringify({ at: Date.now(), list })),
  ]).catch((err) => console.warn('Epic list not kept:', err.message));
  return list;
}
async function searchEpics(env, from, to) {
  const jql = `issuetype = Epic AND created <= "${jqlDay(to)} 23:59" AND (statusCategory != Done OR statusCategoryChangedDate >= "${jqlDay(from)}" OR updated >= "${jqlDay(from)}") ORDER BY key`;
  const epics = await searchJql(env, jql, ['summary', 'status', 'project', 'labels', 'description', 'updated', 'customfield_14562', ENTITY, 'statuscategorychangedate'], { limit: 4000 });
  const projects = new Map((await customerProjects(env).catch(() => [])).map((p) => [p.key.toUpperCase(), p.region]));
  return epics.map((i) => ({
    id: String(i.id), key: i.key, summary: i.fields?.summary || '', customer: i.fields?.project?.name || '', team: teamFrom(i), descDrive: driveFromDescription(i.fields?.description),
    changedAt: i.fields?.statuscategorychangedate || null, updated: i.fields?.updated || null,
    status: i.fields?.status?.name || null, statusCat: i.fields?.status?.statusCategory?.key || null,
    doneAt: i.fields?.status?.statusCategory?.key === 'done' ? i.fields?.statuscategorychangedate || null : null,
    region: ENTITIES[textOf(i.fields?.[ENTITY]).trim().toLowerCase()] || projects.get(String(i.key.split('-')[0]).toUpperCase()) || 'uk',
  }));
}

async function readChildren(env, orders, budget = CHILD_PAGES) {
  const known = new Map();
  if (!(await env.DB.prepare('SELECT status_cat, cat_at FROM job_children LIMIT 1').all().then(() => true, () => false))) return { ready: false, pending: 0, setup: true };
  // Children read before each one's status was kept are read again, once.
  let since = (await env.DB.prepare("SELECT value FROM sync_state WHERE key = 'job_children_format'").first().catch(() => null))?.value;
  if (!since) { since = new Date().toISOString(); await env.DB.prepare("INSERT OR REPLACE INTO sync_state (key, value) VALUES ('job_children_format', ?)").bind(since).run().catch(() => {}); }
  for (const part of chunk(orders.map((o) => o.key), IN)) {
    const { results } = await env.DB.prepare(`SELECT epic_key, children_read_at FROM job_meta WHERE epic_key IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: null }));
    if (!results) return { ready: false, pending: 0, setup: true };
    for (const r of results) known.set(r.epic_key, r.children_read_at);
  }
  const due = orders.filter((o) => {
    const at = known.get(o.key);
    if (!at || at < since) return true;
    if (o.statusCat === 'done') return Boolean(o.doneAt && at < o.doneAt);
    return Date.now() - Date.parse(at) > OPEN_CHILDREN_HOURS * 3_600_000;
  });
  let pages = 0, read = 0;
  const now = new Date().toISOString();
  for (const part of chunk(due, EPICS_PER_READ)) {
    if (pages >= budget) break;
    const issues = await searchJql(env, `parent in (${part.map((o) => o.key).join(',')}) ORDER BY key`, ['parent', 'status', 'statuscategorychangedate', 'created'], { limit: 4000 });
    pages += Math.max(1, Math.ceil(issues.length / 100));
    const stmts = [env.DB.prepare(`DELETE FROM job_children WHERE epic_key IN (${marks(part.length)})`).bind(...part.map((o) => o.key))];
    for (const i of issues) {
      const epic = i.fields?.parent?.key;
      if (!epic) continue;
      const cat = i.fields?.status?.statusCategory?.key || null;
      const catAt = i.fields?.statuscategorychangedate || i.fields?.created || now;
      stmts.push(env.DB.prepare('INSERT OR REPLACE INTO job_children (issue_id, epic_key, epic_id, created, done_at, status_cat, cat_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(String(i.id), epic, String(i.fields.parent.id || ''), i.fields?.created || null, cat === 'done' ? catAt : null, cat, catAt));
    }
    for (const o of part) stmts.push(env.DB.prepare(`INSERT INTO job_meta (epic_key, children_read_at) VALUES (?, ?) ON CONFLICT(epic_key) DO UPDATE SET children_read_at = excluded.children_read_at`).bind(o.key, now));
    for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
    read += part.length;
  }
  return { ready: true, pending: due.length - read };
}

// An order's progress at the start of the period and the end: its children done by then, out of those it had.
async function progressFromChildren(env, keys, from, to) {
  const out = new Map();
  for (const part of chunk(keys, IN)) {
    const { results } = await env.DB.prepare(`SELECT issue_id, epic_key, created, done_at, status_cat, cat_at FROM job_children WHERE epic_key IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const c of results) { if (!out.has(c.epic_key)) out.set(c.epic_key, []); out.get(c.epic_key).push(c); }
  }
  const at = new Map();
  for (const [key, kids] of out) {
    const d = (v) => String(v || '').slice(0, 10);
    const had = (end) => kids.filter((c) => !c.created || d(c.created) <= end);
    const doneBy = (end) => kids.filter((c) => c.done_at && d(c.done_at) <= end).length;
    const before = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const start = floorPct(doneBy(before), had(before).length) ?? 0;
    const end = floorPct(doneBy(to), had(to).length) ?? 0;
    const doneIn = kids.filter((c) => c.done_at && d(c.done_at) >= from && d(c.done_at) <= to).length;
    // Started in the period: moved to an in-progress status then, and still in progress.
    const startedIn = kids.filter((c) => c.status_cat === 'indeterminate' && c.cat_at && d(c.cat_at) >= from && d(c.cat_at) <= to).length;
    at.set(key, { start, end, doneIn, startedIn, kids: kids.length });
  }
  return at;
}

const londonDay = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/London' }) : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// A few words on what happened to a job in the period.
function describe(x) {
  const out = [];
  const moves = x.moves || [];
  if (moves.length) {
    const path = [moves[0].from, ...moves.map((m) => m.to)].filter(Boolean);
    out.push(path.length > 4 ? `Status ${path[0]} → … → ${path.at(-1)} (${plural(moves.length, 'change')})` : `Status ${path.join(' → ')}`);
  }
  if (x.done) out.push(`${plural(x.done, 'item')} done`);
  if (x.started) out.push(`${plural(x.started, 'item')} started`);
  if (!x.done && x.jira && !x.finishedBefore && x.progressFrom !== x.progressTo) out.push('Items added or reopened');
  if (x.seconds) out.push(`${Math.round((x.seconds / 3600) * 10) / 10} h logged${x.people?.length ? ` by ${plural(x.people.length, 'person', 'people')}` : ''}`);
  if (x.finishedBefore) out.push('Already finished before the period');
  return out;
}

export async function history(env, viewer, input = {}) {
  const from = day(input.from), to = day(input.to);
  if (!from || !to) throw refuse('Choose the start and end of the period.');
  if (from > to) throw refuse('The period starts after it ends.');
  // The orders in Jira that could have moved, and their children (kept in the hub, read again as needed).
  let orders = [], kept = false, pending = 0, jiraError = null, setup = false;
  try {
    orders = await ordersFromJira(env, from, to);
    const r = await readChildren(env, orders, Math.max(4, CHILD_PAGES - Math.ceil(orders.length / 100)));
    kept = r.ready; pending = r.pending; setup = Boolean(r.setup);
  } catch (err) { jiraError = err.message; console.warn('Orders not read from Jira for the history:', err.message); }
  // Time logged in the period, by the order each item is under.
  const { results: logged } = await env.DB.prepare(
    `SELECT m.order_id, SUM(l.seconds) AS seconds, MIN(l.work_date) AS first_day, MAX(l.work_date) AS last_day, GROUP_CONCAT(DISTINCT l.account_id) AS people
       FROM xp_ledger l JOIN (
         SELECT issue_id, order_id FROM wip_items
         UNION SELECT issue_id, epic_id AS order_id FROM completed_jobs WHERE epic_id IS NOT NULL
         UNION SELECT issue_id, issue_id AS order_id FROM wip_orders${kept ? `
         UNION SELECT issue_id, epic_id AS order_id FROM job_children WHERE epic_id IS NOT NULL` : ''}
       ) m ON m.issue_id = l.issue_id
      WHERE l.work_date >= ? AND l.work_date <= ?
      GROUP BY m.order_id`
  ).bind(from, to).all();
  // Categories (and older orders' items) finished in the period.
  const { results: finished } = await env.DB.prepare(
    `SELECT epic_id AS order_id, epic_key, project_name, team, COUNT(*) AS done FROM completed_jobs
      WHERE epic_id IS NOT NULL AND done_date >= ? AND done_date <= ? GROUP BY epic_id`
  ).bind(from, `${to}T23:59:59`).all().catch(() => ({ results: [] }));
  const byId = new Map();
  for (const r of logged) byId.set(String(r.order_id), { id: String(r.order_id), seconds: r.seconds || 0, first: r.first_day, last: r.last_day, people: String(r.people || '').split(',').filter(Boolean), done: 0 });
  for (const r of finished) {
    const x = byId.get(String(r.order_id)) || { id: String(r.order_id), seconds: 0, first: null, last: null, people: [], done: 0 };
    x.done = r.done; x.key ||= r.epic_key; x.customer ||= r.project_name; x.teamGuess ||= r.team;
    byId.set(x.id, x);
  }
  // Each order's key, title, customer and country.
  const ids = [...byId.keys()];
  for (const part of chunk(ids, IN)) {
    const { results } = await env.DB.prepare(`SELECT issue_id, issue_key, summary, org, region, status, status_cat, project_key FROM wip_orders WHERE issue_id IN (${marks(part.length)})`).bind(...part).all();
    for (const o of results) Object.assign(byId.get(String(o.issue_id)), { key: o.issue_key, summary: o.summary, customer: o.org || byId.get(String(o.issue_id)).customer, region: o.region, status: o.status, statusCat: o.status_cat });
    const { results: old } = await env.DB.prepare(`SELECT epic_id, epic_key, project_name, team FROM completed_jobs WHERE epic_id IN (${marks(part.length)}) GROUP BY epic_id`).bind(...part).all().catch(() => ({ results: [] }));
    for (const o of old) { const x = byId.get(String(o.epic_id)); x.key ||= o.epic_key; x.customer ||= o.project_name; x.teamGuess ||= o.team; }
  }
  const fromJira = new Map(orders.map((o) => [o.key, o]));
  for (const o of orders) {
    const x = byId.get(o.id);
    if (x) { x.key ||= o.key; x.summary ||= o.summary; x.customer ||= o.customer; x.region ||= o.region; x.status ||= o.status; x.statusCat ||= o.statusCat; }
  }
  const byKey = new Map([...byId.values()].filter((x) => x.key).map((x) => [x.key, x]));
  const blank = (key) => ({ id: null, key, seconds: 0, first: null, last: null, people: [], done: 0 });
  // Each Epic's status changes (orders from Jira, and older jobs with time logged on them).
  let statusLog = new Map(), statusReady = false;
  if (kept) {
    const targets = new Map(orders.map((o) => [o.key, { id: o.id, key: o.key, updated: o.updated || null }]));
    for (const x of byKey.values()) if (x.id && !targets.has(x.key)) targets.set(x.key, { id: x.id, key: x.key, updated: null });
    try {
      const r = await readStatusLog(env, [...targets.values()], pending ? 3 : STATUS_CALLS);
      statusReady = r.ready; statusLog = r.log; pending += r.pending;
      if (!r.ready) setup = true;
    } catch (err) { console.warn('Status changes not used:', err.message); }
  }
  const inPeriod = (iso) => { const d = londonDay(iso); return d >= from && d <= to; };
  // Which jobs had work done in the period, from Jira: a change of status, a change of progress, time logged, or
  // an item under it started. Once a job was finished before the period, its items being tidied up afterwards
  // isn't work on it (only time logged, or a change of its own status, is).
  if (kept) {
    const kids = await progressFromChildren(env, orders.map((o) => o.key), from, to);
    for (const o of orders) {
      const p = kids.get(o.key) || { start: 0, end: 0, doneIn: 0, startedIn: 0, kids: 0 };
      const moves = (statusLog.get(o.key) || []).filter((h) => inPeriod(h.at));
      const finishedBefore = o.statusCat === 'done' && o.doneAt && londonDay(o.doneAt) < from && !moves.length;
      const x0 = byKey.get(o.key);
      const timed = (x0?.seconds || 0) > 0;
      const progressed = !finishedBefore && p.start !== p.end;
      const started = finishedBefore ? 0 : p.startedIn;
      if (!(timed || moves.length || progressed || started)) { if (x0) x0.out = true; continue; }
      const x = x0 || blank(o.key);
      Object.assign(x, { progressFrom: p.start, progressTo: p.end, jira: true, done: finishedBefore ? 0 : p.doneIn, started, moves, finishedBefore, out: false });
      x.summary ||= o.summary; x.customer ||= o.customer; x.region ||= o.region; x.status ||= o.status; x.statusCat ||= o.statusCat;
      byKey.set(o.key, x);
    }
  }
  // ... and for anything else, each day's changes the hub saw ...
  const moved = (key, before, after) => {
    const x = byKey.get(key) || blank(key);
    if (x.jira) return;
    if (x.progressFrom === undefined) x.progressFrom = before ?? 0;
    x.progressTo = after;
    byKey.set(key, x);
  };
  const { results: changes } = await env.DB.prepare('SELECT issue_id, issue_key, day, before, after FROM wip_progress_log WHERE day >= ? AND day <= ? ORDER BY day, id')
    .bind(from, to).all().catch(() => ({ results: [] }));
  for (const c of changes) if (c.issue_key && (c.before ?? null) !== c.after) moved(c.issue_key, c.before, c.after);
  // ... and the WIP's month ends: any month in the period where an order's progress differs from the month before.
  const monthOf = (d) => d.slice(0, 7);
  const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7); };
  const nowMonth = new Date().toISOString().slice(0, 7);
  const { results: snaps } = await env.DB.prepare('SELECT month, issue_key, progress, org, title FROM wip_snapshots WHERE month >= ? AND month <= ?')
    .bind(prevMonth(monthOf(from)), monthOf(to)).all().catch(() => ({ results: [] }));
  const at = new Map();
  for (const sn of snaps) { if (!at.has(sn.issue_key)) at.set(sn.issue_key, new Map()); at.get(sn.issue_key).set(sn.month, sn); }
  // This month so far, from the orders as they are now.
  if (monthOf(to) >= nowMonth) {
    const { results: live } = await env.DB.prepare('SELECT issue_key, progress, org, summary AS title FROM wip_orders WHERE gone = 0 AND customer_item = 0').all().catch(() => ({ results: [] }));
    for (const o of live) { if (!at.has(o.issue_key)) at.set(o.issue_key, new Map()); if (!at.get(o.issue_key).has(nowMonth)) at.get(o.issue_key).set(nowMonth, o); }
  }
  const months = [];
  for (let m = monthOf(from); m <= monthOf(to); m = (() => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7); })()) months.push(m);
  for (const [key, byMonth] of at) {
    const start = byMonth.get(prevMonth(months[0]));
    let changed = false;
    for (const m of months) {
      const a = byMonth.get(prevMonth(m)), b = byMonth.get(m);
      if (a && b && Math.abs((a.progress ?? 0) - (b.progress ?? 0)) > 0.0001) changed = true;
    }
    if (!changed || byKey.get(key)?.jira) continue;
    const end = [...months].reverse().map((m) => byMonth.get(m)).find(Boolean);
    const x = byKey.get(key) || blank(key);
    if (x.progressFrom === undefined) { x.progressFrom = start?.progress ?? 0; x.progressTo = end?.progress ?? null; }
    x.summary ||= end?.title; x.customer ||= end?.org;
    byKey.set(key, x);
  }
  // With Jira read, only the jobs above, and others with time logged on them, are in.
  if (kept) for (const [key, x] of byKey) if (x.out || (!x.jira && !x.seconds)) byKey.delete(key);
  if (kept) for (const x of byKey.values()) if (!x.jira) { x.moves = (statusLog.get(x.key) || []).filter((h) => inPeriod(h.at)); x.done = 0; }
  let jobs = [...byKey.values()].sort((a, b) => b.seconds - a.seconds || Math.abs((b.progressTo ?? 0) - (b.progressFrom ?? 0)) - Math.abs((a.progressTo ?? 0) - (a.progressFrom ?? 0))).slice(0, MAX_JOBS);
  // Their title, customer and country where the order is in the WIP.
  const missing = jobs.filter((x) => !x.region).map((x) => x.key);
  for (const part of chunk(missing, IN)) {
    const { results } = await env.DB.prepare(`SELECT issue_key, summary, org, region, status, status_cat FROM wip_orders WHERE issue_key IN (${marks(part.length)})`).bind(...part).all();
    for (const o of results) Object.assign(byKey.get(o.issue_key), { summary: byKey.get(o.issue_key).summary || o.summary, customer: byKey.get(o.issue_key).customer || o.org, region: o.region, status: o.status, statusCat: o.status_cat });
  }
  // Their team, title and status from Jira (kept a couple of days), and their folder in the shared drive.
  const keys = jobs.map((x) => x.key);
  const meta = new Map();
  for (const part of chunk(keys, IN)) {
    const { results } = await env.DB.prepare(`SELECT * FROM job_meta WHERE epic_key IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const m of results) meta.set(m.epic_key, m);
  }
  const now0 = new Date().toISOString();
  for (const k of keys) {
    const o = fromJira.get(k);
    if (o) meta.set(k, { ...(meta.get(k) || {}), epic_key: k, team: o.team, summary: o.summary, customer: o.customer, status: o.status, status_cat: o.statusCat, read_at: now0, desc_drive: o.descDrive || null, descRead: true });
  }
  const stale = keys.filter((k) => !fromJira.has(k)).filter((k) => !meta.get(k)?.read_at || Date.now() - Date.parse(meta.get(k).read_at) > META_DAYS * 86_400_000);
  const now = new Date().toISOString();
  const writes = [];
  try {
    for (const part of chunk(stale, 50).slice(0, pending ? 3 : 10)) {
      const issues = await searchJql(env, `key in (${part.join(',')})`, ['summary', 'status', 'project', 'labels', 'description', 'customfield_14562'], { limit: 50 });
      for (const i of issues) {
        const m = { epic_key: i.key, team: teamFrom(i), summary: i.fields?.summary || null, customer: i.fields?.project?.name || null, status: i.fields?.status?.name || null,
          status_cat: i.fields?.status?.statusCategory?.key || null, read_at: now, drive_checked_at: meta.get(i.key)?.drive_checked_at || null,
          drive_link: meta.get(i.key)?.drive_link || null, drive_by: meta.get(i.key)?.drive_by || null, desc_drive: driveFromDescription(i.fields?.description), descRead: true };
        meta.set(i.key, m);
        writes.push(env.DB.prepare(`INSERT INTO job_meta (epic_key, team, summary, customer, status, status_cat, read_at, drive_checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(epic_key) DO UPDATE SET team = excluded.team, summary = excluded.summary, customer = excluded.customer, status = excluded.status, status_cat = excluded.status_cat, read_at = excluded.read_at`)
          .bind(m.epic_key, m.team, m.summary, m.customer, m.status, m.status_cat, now, m.drive_checked_at));
      }
    }
  } catch (err) { console.warn('Job details not read from Jira for the history:', err.message); }
  // Each job's Drive link from its Description, kept (in its own writes, so a hub without the column still works).
  const descWrites = keys.map((k) => meta.get(k)).filter((m) => m?.descRead).map((m) => env.DB.prepare(
    'INSERT INTO job_meta (epic_key, desc_drive) VALUES (?, ?) ON CONFLICT(epic_key) DO UPDATE SET desc_drive = excluded.desc_drive WHERE job_meta.desc_drive IS NOT excluded.desc_drive').bind(m.epic_key, m.desc_drive || null));
  for (let i = 0; i < descWrites.length; i += 90) await env.DB.batch(descWrites.slice(i, i + 90)).catch((err) => console.warn('Drive links from Descriptions not kept:', err.message));
  // Folders: those already found, then a few more looked for each time, for jobs with no link in their Description.
  const folders = new Map();
  for (const part of chunk(keys, IN)) {
    const { results } = await env.DB.prepare(`SELECT path, folder_id FROM drive_folders WHERE path IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const f of results) folders.set(f.path, f.folder_id);
  }
  if (env.GOOGLE_SERVICE_ACCOUNT && !pending) {
    const D = await import('./drive-filing.js');
    const look = keys.filter((k) => !folders.has(k) && !meta.get(k)?.desc_drive && !meta.get(k)?.drive_link && (!meta.get(k)?.drive_checked_at || Date.now() - Date.parse(meta.get(k).drive_checked_at) > DRIVE_DAYS * 86_400_000)).slice(0, DRIVE_PER_LOAD);
    for (const k of look) {
      try {
        const id = await D.jobFolder(env, k);
        if (id) folders.set(k, id);
        writes.push(env.DB.prepare(`INSERT INTO job_meta (epic_key, drive_checked_at) VALUES (?, ?) ON CONFLICT(epic_key) DO UPDATE SET drive_checked_at = excluded.drive_checked_at`).bind(k, now));
      } catch (err) { console.warn('Drive folder not looked for:', err.message); break; }
    }
  }
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50)).catch((err) => console.warn('Job details not kept:', err.message));
  // When each job's status last changed.
  for (const x of jobs) x.id ||= fromJira.get(x.key)?.id || null;
  const statusAt = statusReady ? new Map([...statusLog].map(([k, rows]) => [k, rows.at(-1)?.at]).filter(([, at]) => at)) : await lastStatusChanges(env, jobs, meta, !pending);
  // Who did the work.
  const people = [...new Set(jobs.flatMap((x) => x.people))];
  const names = new Map();
  for (const part of chunk(people, IN)) {
    const { results } = await env.DB.prepare(`SELECT account_id, name FROM employees WHERE account_id IN (${marks(part.length)})`).bind(...part).all();
    for (const e of results) names.set(e.account_id, e.name);
  }
  const only = onlyCountry(viewer, 'jobs');
  jobs = jobs.map((x) => {
    const m = meta.get(x.key) || {};
    const folder = folders.get(x.key) || null;
    const link = m.drive_link || m.desc_drive || (folder ? `https://drive.google.com/drive/folders/${folder}` : null);
    return {
      key: x.key, summary: m.summary || x.summary || '', customer: m.customer || x.customer || '', team: m.team || x.teamGuess || null, region: x.region || 'uk',
      status: m.status || x.status || null, statusCat: m.status_cat || x.statusCat || null,
      hours: Math.round((x.seconds / 3600) * 10) / 10, first: x.first, last: x.last, done: x.done,
      statusAt: statusAt.get(x.key) || fromJira.get(x.key)?.changedAt || null,
      changes: describe(x),
      progressFrom: x.progressFrom ?? null, progressTo: x.progressTo ?? null,
      people: x.people.map((id) => names.get(id) || 'Someone').sort(),
      drive: link, driveSet: Boolean(m.drive_link), driveBy: m.drive_by || null,
    };
  }).filter((x) => !only || x.region === only);
  return { from, to, jobs, pending, jiraError, setup, searchDrive: 'https://drive.google.com/drive/search?q=', canSetDrive: canSetDrive(viewer) };
}

// ---------- a job's Google Drive link, set by hand ----------
// Team leads, management and admins can give a job its link (or change it). A link to a folder in the
// shared drive is also where the hub files the job's attachments from then on.
export const canSetDrive = (viewer) => Boolean(viewer?.isAdmin || viewer?.isLead || viewer?.can?.oversight);
export async function setDrive(env, viewer, input) {
  if (!canSetDrive(viewer)) throw refuse('Team leads, management and admins can change a job\'s Google Drive link.', 403);
  const key = String(input?.key || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/.test(key)) throw refuse('That isn\'t a job key.');
  const raw = String(input?.link || '').trim();
  const who = viewer?.employee?.name || viewer?.email || null;
  if (!raw) {
    await env.DB.prepare('UPDATE job_meta SET drive_link = NULL, drive_by = NULL WHERE epic_key = ?').bind(key).run().catch(() => {});
    const row = await env.DB.prepare('SELECT desc_drive FROM job_meta WHERE epic_key = ?').bind(key).first().catch(() => null);
    return { key, drive: row?.desc_drive || null, set: false };
  }
  let url;
  try { url = new URL(raw); } catch { throw refuse('Paste the whole link, starting https://'); }
  if (!/^https:$/.test(url.protocol) || !/(^|\.)google\.com$/.test(url.hostname)) throw refuse('Use a Google Drive link (drive.google.com).');
  const folder = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(url.pathname)?.[1] || (url.searchParams.get('id') && /folderview|open/.test(url.pathname) ? url.searchParams.get('id') : null);
  const link = folder ? `https://drive.google.com/drive/folders/${folder}` : url.toString();
  await env.DB.prepare(`INSERT INTO job_meta (epic_key, drive_link, drive_by) VALUES (?, ?, ?)
    ON CONFLICT(epic_key) DO UPDATE SET drive_link = excluded.drive_link, drive_by = excluded.drive_by`).bind(key, link, who).run()
    .catch((err) => { throw /no such column/i.test(String(err?.message)) ? refuse('Drive links need schema-113.sql run in the D1 console first.') : err; });
  // A folder: attachments are filed there too.
  if (folder) await env.DB.prepare('INSERT OR REPLACE INTO drive_folders (path, folder_id, found_at) VALUES (?, ?, ?)').bind(key, folder, new Date().toISOString()).run();
  return { key, drive: link, set: true };
}
