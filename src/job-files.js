// A customer's documentation, job by job: the documents made in the hub (Jobs documentation),
// and every file attached in Jira to the job, its categories and their sub-tasks (the files that
// are filed in its Drive folder). A Jira file is given a kind of document from the same list the
// hub's documents use; any of a kind marked For the customer shows on the customer's portal, as
// the hub's own finished documents of those kinds do.
//
// Jobs: those in progress and those finished in the last 12 months. Jira's files are read when the
// list is looked at (in the Customer tile, a category's documents, or the portal), at most every
// ten minutes for each customer, and kept in job_files with the kind given them.
import { jiraFetch, fetchMany, jira, isRetired } from './jira.js';
import { getState, setState } from './sync.js';
import { canTile } from './permissions.js';

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const marks = (n) => Array(n).fill('?').join(',');
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const json = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const nameOf = (viewer) => viewer?.employee?.name || viewer?.name || viewer?.email || 'Someone';
const READ_EVERY_MS = 10 * 60_000;
const YEAR_MS = 365 * 86_400_000;
const FIELDS = ['attachment', 'parent', 'issuetype', 'summary'];

// Kinds for files that aren't one of the hub's documents.
export const OTHER_KINDS = [
  { id: 'other-customer', name: 'Other document', group: 'Other', audience: 'customer' },
  { id: 'other-internal', name: 'Other (internal)', group: 'Other', audience: 'internal' },
];

export async function kinds(env) {
  const { library } = await import('./docs.js');
  const types = (await library(env, { all: true })).filter((t) => !t.deleted);
  return [...types.map((t) => ({ id: t.id, name: t.name, group: t.group, audience: t.audience, active: t.active })), ...OTHER_KINDS.map((k) => ({ ...k, active: true }))];
}

// Who can give a file its kind: anyone on Jobs, and those who look after customer portals.
export const canSetKind = (viewer) => Boolean(viewer?.isAdmin || canTile(viewer, 'jobs') || viewer?.can?.customerPortal);

// ---------- the jobs ----------

async function jobsOf(env, k) {
  const since = new Date(Date.now() - YEAR_MS).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(`SELECT issue_id, issue_key, summary, status, status_cat, created, done_at FROM wip_orders
    WHERE project_key = ? AND COALESCE(gone, 0) = 0 AND customer_item = 0 AND (COALESCE(status_cat, '') != 'done' OR done_at >= ?)
    ORDER BY CASE WHEN status_cat = 'done' THEN 1 ELSE 0 END, created DESC`).bind(k, since).all();
  return results;
}

async function itemsOf(env, orders) {
  const items = [];
  for (const part of chunk(orders.map((o) => String(o.issue_id)), 90)) {
    items.push(...(await env.DB.prepare(`SELECT issue_id, issue_key, order_id, parent_id, level, issuetype, summary FROM wip_items WHERE order_id IN (${marks(part.length)})`).bind(...part).all()).results);
  }
  return items;
}

// ---------- reading Jira's files ----------

// Every file on the customer's jobs, read from Jira if it's been a while (or when asked).
export async function refresh(env, k, { force = false, maxCalls = 8 } = {}) {
  const stateKey = `job_files_at:${k}`;
  if (!force && Date.now() - Number((await getState(env, stateKey)) || 0) < READ_EVERY_MS) return { fresh: false };
  await setState(env, stateKey, String(Date.now()));
  const orders = await jobsOf(env, k);
  if (!orders.length) return { fresh: true, files: 0 };
  const items = await itemsOf(env, orders);
  const byId = new Map(items.map((i) => [String(i.issue_id), i]));
  const orderById = new Map(orders.map((o) => [String(o.issue_id), o]));
  // Each item's order and category (the level-1 item it sits under).
  const place = new Map();
  for (const o of orders) place.set(o.issue_key, { epic: o.issue_key, category: null });
  for (const i of items) {
    const o = orderById.get(String(i.order_id));
    const cat = i.level === 1 ? i : byId.get(String(i.parent_id));
    if (o && i.issue_key) place.set(i.issue_key, { epic: o.issue_key, category: cat?.issue_key || null });
  }
  let calls = 0;
  const call = (path, init) => { if (++calls > maxCalls) throw refuse('Too many calls', 503); return jira(env, path, init); };
  let found;
  try {
    ({ found } = await fetchMany(env, [...place.keys()], FIELDS, call));
  } catch (err) {
    if (calls > maxCalls) return { fresh: false, partial: true };
    throw err;
  }
  // The hub's own documents are attachments too: those are shown as documents, not again as files.
  const { results: hubDocs } = await env.DB.prepare('SELECT i.attachments FROM doc_items i JOIN doc_categories c ON c.category_id = i.category_id WHERE c.category_key LIKE ?').bind(`${k}-%`).all();
  const ours = new Set(hubDocs.flatMap((d) => json(d.attachments, []).map(String)));
  const now = new Date().toISOString();
  const stmts = [];
  const seenKeys = [];
  for (const [key, issue] of found) {
    if (!place.has(key)) continue;
    seenKeys.push(key);
    const p = place.get(key);
    for (const a of issue.fields?.attachment || []) {
      if (ours.has(String(a.id))) continue;
      stmts.push(env.DB.prepare(`INSERT INTO job_files (attachment_id, issue_key, category_key, epic_key, project_key, file_name, mime, size, created_at, author, seen_at, gone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT(attachment_id) DO UPDATE SET issue_key = excluded.issue_key, category_key = excluded.category_key, epic_key = excluded.epic_key, project_key = excluded.project_key,
          file_name = excluded.file_name, mime = excluded.mime, size = excluded.size, created_at = excluded.created_at, author = excluded.author, seen_at = excluded.seen_at, gone = 0`)
        .bind(String(a.id), key, p.category, p.epic, k, String(a.filename || 'file').slice(0, 250), a.mimeType || null, Number(a.size) || null, a.created || null, a.author?.displayName || null, now));
    }
  }
  for (const part of chunk(stmts, 50)) await env.DB.batch(part);
  // Files no longer on an item that was read are gone (taken off in Jira).
  for (const part of chunk(seenKeys, 90)) {
    await env.DB.prepare(`UPDATE job_files SET gone = 1 WHERE issue_key IN (${marks(part.length)}) AND seen_at < ?`).bind(...part, now).run();
  }
  return { fresh: true, files: stmts.length };
}

// ---------- the list ----------

// Each job with its documents and files. forPortal: only what the customer may see, nothing internal.
export async function documentation(env, k, { forPortal = false } = {}) {
  const all = await kinds(env);
  const kindBy = new Map(all.map((t) => [t.id, t]));
  const shown = (id) => kindBy.get(id)?.audience === 'customer';
  const orders = await jobsOf(env, k);
  const { results: docs } = await env.DB.prepare(`SELECT i.id, i.doc_type, i.status, i.version, i.finished_at, i.file_name, i.attachments, c.category_key, c.epic_key, c.summary
    FROM doc_items i JOIN doc_categories c ON c.category_id = i.category_id WHERE c.category_key LIKE ? ORDER BY i.finished_at DESC`).bind(`${k}-%`).all();
  const { results: files } = await env.DB.prepare('SELECT * FROM job_files WHERE project_key = ? AND gone = 0 ORDER BY created_at DESC').bind(k).all().catch(() => ({ results: [] }));
  // What each item is, to group a job's documents under the order and each of its categories, as Jobs does.
  const info = new Map();
  if (!forPortal) for (const i of await itemsOf(env, orders)) if (i.issue_key) info.set(i.issue_key, i);
  const partName = (type) => String(type || '').replace(/^category\s*-\s*/i, '').trim() || 'Item';
  const groupOf = (o, key) => {
    if (!key || key === o.issue_key) return { key: o.issue_key, name: 'The order', type: 'order', order: 0 };
    const i = info.get(key);
    return { key, name: i ? `${partName(i.issuetype)}${i.summary ? `: ${i.summary}` : ''}` : key, type: /^category/i.test(i?.issuetype || '') ? 'category' : 'item', order: 1 };
  };
  const jobs = orders.map((o) => {
    const hub = docs.filter((d) => d.epic_key === o.issue_key && d.category_key.startsWith(`${k}-`))
      .filter((d) => !forPortal || (d.version > 0 && json(d.attachments, []).length && shown(d.doc_type)))
      .map((d) => {
        const t = kindBy.get(d.doc_type);
        const n = json(d.attachments, []).length;
        return { source: 'hub', id: d.id, kind: d.doc_type, name: t?.name || d.doc_type, audience: t?.audience || 'customer', onPortal: shown(d.doc_type) && d.version > 0 && n > 0,
          issued: d.version > 0, version: d.version, date: String(d.finished_at || '').slice(0, 10) || null, where: d.category_key, part: d.summary || null,
          files: Array.from({ length: n }, (_, i) => ({ path: `doc/${d.id}/${i}`, kind: i === 0 ? 'PDF' : 'Spreadsheet' })) };
      });
    const jira = files.filter((f) => f.epic_key === o.issue_key)
      .filter((f) => !forPortal || shown(f.doc_type))
      .map((f) => {
        const t = kindBy.get(f.doc_type);
        return { source: 'jira', id: f.attachment_id, kind: f.doc_type || null, kindName: t?.name || null, audience: t?.audience || null, onPortal: shown(f.doc_type),
          name: f.file_name, date: String(f.created_at || '').slice(0, 10) || null, where: f.issue_key, size: f.size, author: forPortal ? null : f.author,
          setBy: forPortal ? null : f.set_by, files: [{ path: `file/${f.attachment_id}`, kind: (String(f.file_name).match(/\.([a-z0-9]{2,5})$/i)?.[1] || 'File').toUpperCase() }] };
      });
    let groups;
    if (!forPortal) {
      const by = new Map();
      for (const x of [...hub, ...jira]) {
        const g = groupOf(o, x.source === 'hub' ? x.where : files.find((f) => f.attachment_id === x.id)?.category_key);
        if (!by.has(g.key)) by.set(g.key, { ...g, items: [] });
        by.get(g.key).items.push(x);
      }
      groups = [...by.values()].sort((a, b) => a.order - b.order || String(a.key).localeCompare(String(b.key), 'en', { numeric: true }));
    }
    return { key: o.issue_key, title: o.summary, done: o.status_cat === 'done', status: o.status, started: o.created || null, finished: o.status_cat === 'done' ? o.done_at || null : null,
      docs: hub, files: jira, ...(groups ? { groups } : {}) };
  });
  return { jobs: forPortal ? jobs.filter((j) => j.docs.length || j.files.length) : jobs, kinds: forPortal ? undefined : all.filter((t) => t.active) };
}

// For the Customer tile.
export async function forCustomer(env, viewer, raw, { fresh = false } = {}) {
  const { projectKeyOf } = await import('./jira.js');
  const k = projectKeyOf(raw);
  if (isRetired(k)) throw refuse('That project is left out of the hub.', 404);
  let readError = null;
  await refresh(env, k, { force: fresh, maxCalls: 20 }).catch((err) => { readError = err.message; });
  const r = await documentation(env, k);
  return { key: k, ...r, readAt: Number((await getState(env, `job_files_at:${k}`)) || 0) || null, readError, canSet: canSetKind(viewer) };
}

// A category's files (with its sub-tasks'), for its documents in the Jobs tile.
export async function forCategory(env, categoryKey) {
  const k = String(categoryKey).split('-')[0];
  await refresh(env, k, { maxCalls: 4 }).catch(() => {});
  const all = await kinds(env);
  const kindBy = new Map(all.map((t) => [t.id, t]));
  const { results } = await env.DB.prepare('SELECT * FROM job_files WHERE category_key = ? AND gone = 0 ORDER BY created_at DESC').bind(categoryKey).all().catch(() => ({ results: [] }));
  return {
    files: results.map((f) => ({ id: f.attachment_id, name: f.file_name, where: f.issue_key, date: String(f.created_at || '').slice(0, 10) || null, author: f.author,
      kind: f.doc_type || null, onPortal: kindBy.get(f.doc_type)?.audience === 'customer' })),
    kinds: all.filter((t) => t.active),
  };
}

// Gives a file its kind (or none).
export async function setKind(env, viewer, { attachmentId, kind }) {
  if (!canSetKind(viewer)) throw refuse('Only those on Jobs, or who look after customer portals, can do that.', 403);
  const id = String(attachmentId || '');
  const f = await env.DB.prepare('SELECT * FROM job_files WHERE attachment_id = ?').bind(id).first().catch(() => null);
  if (!f) throw refuse('That file isn\'t on a job the hub knows of.', 404);
  const k = kind ? String(kind) : null;
  if (k && !(await kinds(env)).some((t) => t.id === k)) throw refuse('That isn\'t one of the kinds of document.');
  await env.DB.prepare('UPDATE job_files SET doc_type = ?, set_by = ?, set_at = ? WHERE attachment_id = ?').bind(k, k ? nameOf(viewer) : null, k ? new Date().toISOString() : null, id).run();
  // The portal's page is kept for a minute: dropped so the change shows straight away.
  await env.DB.prepare('DELETE FROM sync_state WHERE key = ?').bind(`portal_page:${f.project_key}`).run().catch(() => {});
  const { record } = await import('./audit.js');
  const t = k ? (await kinds(env)).find((x) => x.id === k) : null;
  await record(env, viewer, { area: 'Jobs', action: 'Set the kind of a job file', subjectType: 'jira', subjectId: f.issue_key, label: `${f.issue_key}: ${f.file_name}`,
    changes: [{ label: 'Kind', before: f.doc_type || 'none', after: t ? `${t.name}${t.audience === 'customer' ? ' (for the customer)' : ''}` : 'none' }] }).catch(() => {});
  return { ok: true, kind: k, onPortal: t?.audience === 'customer' };
}

// A file for the portal: only one on this customer's jobs, of a kind for the customer.
export async function portalFile(env, k, attachmentId) {
  const f = await env.DB.prepare('SELECT * FROM job_files WHERE attachment_id = ? AND project_key = ? AND gone = 0').bind(String(attachmentId), k).first().catch(() => null);
  if (!f || !f.doc_type) throw refuse('Not found.', 404);
  const t = (await kinds(env)).find((x) => x.id === f.doc_type);
  if (t?.audience !== 'customer') throw refuse('Not found.', 404);
  const res = await jiraFetch(env, `/rest/api/3/attachment/content/${encodeURIComponent(f.attachment_id)}`, { headers: { Accept: '*/*' } });
  if (!res.ok) throw refuse('That document can\'t be fetched just now. Try again shortly.', 502);
  return { body: res.body, name: f.file_name, mime: f.mime || 'application/octet-stream', kind: t.name, key: f.issue_key };
}
