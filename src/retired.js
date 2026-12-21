// Projects the hub leaves out of everything: ones deleted or archived in Jira (the hub notices
// these itself), and any an admin adds by hand (templates, customers that have gone). Their
// copies of Jira (PSCs, quotes, lists, open WIP orders and the like) are cleared out; what people
// made in the hub (quotes, forms, feedback, time) is kept, and comes back if the project does.
import { jira, loadRetired, projectKeyOf, HUB_PROJECTS, BLOCKED_PROJECTS } from './jira.js';
import { getState, setState } from './sync.js';

const CHECK_EVERY_MS = 7 * 86_400_000;
const CHECKS_PER_RUN = 5;
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

// Copies of Jira, kept per project: cleared when a project is retired, read again if it comes back.
const MIRRORS = [
  'DELETE FROM customers WHERE project_key = ?',
  'DELETE FROM customer_items WHERE project_key = ?',
  'DELETE FROM customer_lists WHERE project_key = ?',
  'DELETE FROM archive_lists WHERE project_key = ?',
  'DELETE FROM list_moves WHERE project_key = ?',
  'DELETE FROM psc_items WHERE project_key = ?',
  'DELETE FROM jira_quotes WHERE project_key = ?',
  'DELETE FROM capacity_items WHERE project_key = ?',
  'DELETE FROM contracts WHERE project_key = ?',
  "DELETE FROM wip_orders WHERE project_key = ? AND COALESCE(status_cat, '') != 'done'",
  "DELETE FROM wip_contracts WHERE project_key = ? AND COALESCE(status_cat, '') != 'done'",
];

async function purge(env, key) {
  // The customer's name, kept for Admin before its row goes.
  await env.DB.prepare('UPDATE retired_projects SET name = COALESCE(name, (SELECT name FROM customers WHERE project_key = ?)) WHERE project_key = ?').bind(key, key).run().catch(() => {});
  for (const sql of MIRRORS) await env.DB.prepare(sql).bind(key).run().catch(() => {});
  await env.DB.prepare('UPDATE retired_projects SET purged_at = ? WHERE project_key = ?').bind(new Date().toISOString(), key).run();
}

// The project list is held for a few hours: dropped so the change shows at once.
async function forgetProjectList(env) {
  await env.DB.prepare("DELETE FROM sync_state WHERE key = 'customer_projects'").run().catch(() => {});
}

export async function list(env) {
  const { results } = await env.DB.prepare('SELECT project_key AS key, name, reason, added_by AS addedBy, added_at AS addedAt FROM retired_projects ORDER BY project_key').all()
    .catch(() => ({ results: null }));
  return results ? { ready: true, projects: results } : { ready: false, projects: [] };
}

export async function add(env, { key, name = null, reason = 'Added by hand', by = null }) {
  const k = projectKeyOf(key);
  if (HUB_PROJECTS.includes(k)) throw refuse(`${k} is one of the hub's own projects.`);
  await env.DB.prepare(`INSERT INTO retired_projects (project_key, name, reason, added_by, added_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project_key) DO NOTHING`).bind(k, name, reason, by, new Date().toISOString()).run();
  await purge(env, k);
  await forgetProjectList(env);
  await loadRetired(env, { fresh: true });
  return { key: k };
}

export async function remove(env, key) {
  const k = projectKeyOf(key);
  await env.DB.prepare('DELETE FROM retired_projects WHERE project_key = ?').bind(k).run();
  await forgetProjectList(env);
  await loadRetired(env, { fresh: true });
  // Read again from Jira on the next runs.
  await setState(env, 'customers_at', '0');
  await setState(env, 'lists_read_at', '0');
  return { key: k };
}

// What Jira says of a project the hub no longer sees: deleted, archived, or still there.
async function jiraState(env, key) {
  try {
    const p = await jira(env, `/rest/api/3/project/${encodeURIComponent(key)}`);
    if (p?.deleted) return { gone: 'Deleted in Jira', name: p.name };
    if (p?.archived) return { gone: 'Archived in Jira', name: p.name };
    return { gone: null };
  } catch (err) {
    if (err.status === 404) return { gone: 'Deleted in Jira' };
    throw err;
  }
}

// Run with the customers read: projects that have dropped out of Jira's live customer projects,
// or that the hub still holds items for, are checked, and retired if deleted or archived.
// Also clears out the copies of any project retired by schema or by hand that haven't been yet.
export async function check(env, { liveKeys, droppedKeys = [] }) {
  const out = { retired: [], purged: 0 };
  const { results: waiting } = await env.DB.prepare('SELECT project_key FROM retired_projects WHERE purged_at IS NULL').all().catch(() => ({ results: [] }));
  for (const r of waiting) { await purge(env, r.project_key); out.purged++; }
  await loadRetired(env, { fresh: true });
  const live = new Set(liveKeys.map((k) => k.toUpperCase()));
  const { results: held } = await env.DB.prepare(
    `SELECT project_key FROM psc_items UNION SELECT project_key FROM jira_quotes UNION SELECT project_key FROM contracts
     UNION SELECT project_key FROM wip_orders WHERE COALESCE(status_cat, '') != 'done' UNION SELECT project_key FROM customer_lists`
  ).all().catch(() => ({ results: [] }));
  let checked = {};
  try { checked = JSON.parse((await getState(env, 'retired_checked')) || '{}'); } catch { /* start again */ }
  const retired = await loadRetired(env);
  const ignore = (k) => !k || live.has(k) || HUB_PROJECTS.includes(k) || BLOCKED_PROJECTS.includes(k) || retired.has(k);
  const dropped = new Set(droppedKeys.map((k) => String(k).toUpperCase()));
  const candidates = [...new Set([...dropped, ...held.map((r) => String(r.project_key || '').toUpperCase())])]
    .filter((k) => !ignore(k) && (dropped.has(k) || Date.now() - Number(checked[k] || 0) > CHECK_EVERY_MS))
    .slice(0, CHECKS_PER_RUN);
  for (const k of candidates) {
    const s = await jiraState(env, k).catch(() => null);
    if (!s) continue;
    checked[k] = Date.now();
    if (s.gone) { await add(env, { key: k, name: s.name || null, reason: s.gone, by: 'Promtek Hub' }); out.retired.push(k); }
  }
  for (const [k, at] of Object.entries(checked)) if (Date.now() - at > 4 * CHECK_EVERY_MS) delete checked[k];
  await setState(env, 'retired_checked', JSON.stringify(checked));
  return out;
}
