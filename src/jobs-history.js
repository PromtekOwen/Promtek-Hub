// The Jobs tile's History: every job (order) that had work done on it in a period: time logged on it
// or anything under it, or one of its categories finished. Each with its customer, team, the hours
// and who did them, and the job's folder in the shared drive.
import { searchJql } from './jira.js';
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

export async function history(env, viewer, input = {}) {
  const from = day(input.from), to = day(input.to);
  if (!from || !to) throw refuse('Choose the start and end of the period.');
  if (from > to) throw refuse('The period starts after it ends.');
  // Time logged in the period, by the order each item is under.
  const { results: logged } = await env.DB.prepare(
    `SELECT m.order_id, SUM(l.seconds) AS seconds, MIN(l.work_date) AS first_day, MAX(l.work_date) AS last_day, GROUP_CONCAT(DISTINCT l.account_id) AS people
       FROM xp_ledger l JOIN (
         SELECT issue_id, order_id FROM wip_items
         UNION SELECT issue_id, epic_id AS order_id FROM completed_jobs WHERE epic_id IS NOT NULL
         UNION SELECT issue_id, issue_id AS order_id FROM wip_orders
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
  let jobs = [...byId.values()].filter((x) => x.key).sort((a, b) => b.seconds - a.seconds).slice(0, MAX_JOBS);
  // Their team, title and status from Jira (kept a couple of days), and their folder in the shared drive.
  const keys = jobs.map((x) => x.key);
  const meta = new Map();
  for (const part of chunk(keys, IN)) {
    const { results } = await env.DB.prepare(`SELECT * FROM job_meta WHERE epic_key IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const m of results) meta.set(m.epic_key, m);
  }
  const stale = keys.filter((k) => !meta.get(k)?.read_at || Date.now() - Date.parse(meta.get(k).read_at) > META_DAYS * 86_400_000);
  const now = new Date().toISOString();
  const writes = [];
  try {
    for (const part of chunk(stale, 50).slice(0, 20)) {
      const issues = await searchJql(env, `key in (${part.join(',')})`, ['summary', 'status', 'project', 'customfield_14562'], { limit: 50 });
      for (const i of issues) {
        const m = { epic_key: i.key, team: teamOf(i), summary: i.fields?.summary || null, customer: i.fields?.project?.name || null, status: i.fields?.status?.name || null,
          status_cat: i.fields?.status?.statusCategory?.key || null, read_at: now, drive_checked_at: meta.get(i.key)?.drive_checked_at || null };
        meta.set(i.key, m);
        writes.push(env.DB.prepare(`INSERT INTO job_meta (epic_key, team, summary, customer, status, status_cat, read_at, drive_checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(epic_key) DO UPDATE SET team = excluded.team, summary = excluded.summary, customer = excluded.customer, status = excluded.status, status_cat = excluded.status_cat, read_at = excluded.read_at`)
          .bind(m.epic_key, m.team, m.summary, m.customer, m.status, m.status_cat, now, m.drive_checked_at));
      }
    }
  } catch (err) { console.warn('Job details not read from Jira for the history:', err.message); }
  // Folders: those already found, then a few more looked for each time.
  const folders = new Map();
  for (const part of chunk(keys, IN)) {
    const { results } = await env.DB.prepare(`SELECT path, folder_id FROM drive_folders WHERE path IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const f of results) folders.set(f.path, f.folder_id);
  }
  if (env.GOOGLE_SERVICE_ACCOUNT) {
    const D = await import('./drive-filing.js');
    const look = keys.filter((k) => !folders.has(k) && (!meta.get(k)?.drive_checked_at || Date.now() - Date.parse(meta.get(k).drive_checked_at) > DRIVE_DAYS * 86_400_000)).slice(0, DRIVE_PER_LOAD);
    for (const k of look) {
      try {
        const id = await D.jobFolder(env, k);
        if (id) folders.set(k, id);
        writes.push(env.DB.prepare(`INSERT INTO job_meta (epic_key, drive_checked_at) VALUES (?, ?) ON CONFLICT(epic_key) DO UPDATE SET drive_checked_at = excluded.drive_checked_at`).bind(k, now));
      } catch (err) { console.warn('Drive folder not looked for:', err.message); break; }
    }
  }
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50)).catch((err) => console.warn('Job details not kept:', err.message));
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
    return {
      key: x.key, summary: m.summary || x.summary || '', customer: m.customer || x.customer || '', team: m.team || x.teamGuess || null, region: x.region || 'uk',
      status: m.status || x.status || null, statusCat: m.status_cat || x.statusCat || null,
      hours: Math.round((x.seconds / 3600) * 10) / 10, first: x.first, last: x.last, done: x.done,
      people: x.people.map((id) => names.get(id) || 'Someone').sort(),
      drive: folder ? `https://drive.google.com/drive/folders/${folder}` : null,
    };
  }).filter((x) => !only || x.region === only);
  return { from, to, jobs, searchDrive: 'https://drive.google.com/drive/search?q=' };
}
