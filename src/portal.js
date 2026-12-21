// Customer portal: a page for each customer, reached by a long secret link, with no sign-in.
//
// The link is the key: 32 random bytes, so it can't be guessed. Anyone holding it sees that one customer's
// page, and only that; the customer is always taken from the link, never from what's asked for. It can be
// reset (the old link stops working at once) or switched off. Everything shown is picked for customers here:
// nothing is passed through from the hub's own pages, so costs, values, hours, internal comments and staff
// aren't there to leak. Invoicing is shown as milestones and percentages, never money.
//
// The page is view-only, apart from raising a PSC and asking for a quote. Those are made in Jira with the
// hub's account, with the name and contact details the person gives written on the item.

import { jira, jiraFetch, customerProjects } from './jira.js';
import { invoiceState, isTokenInvoice } from './wip.js';
import { PSC_TYPES, ORDER_TYPES, HIDDEN_STATUSES, readOne, changed } from './psc.js';

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const nowIso = () => new Date().toISOString();
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const clip = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const one = (v, max) => clip(v, max).replace(/\s+/g, ' ');
const lower = (v) => String(v ?? '').trim().toLowerCase();
const json = (v, fallback) => { try { return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const marks = (n) => Array(n).fill('?').join(',');
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// What the page shows, each of which can be switched off per customer.
export const SECTIONS = {
  jobs: 'Jobs and their progress',
  invoicing: 'Invoicing milestones (percentages only)',
  documents: 'Documentation tab (documents and files for the customer)',
  pscs: 'Support requests (PSCs)',
  quotes: 'Quotes',
  contract: 'Service contract',
  raisePsc: 'Raising a PSC',
  raiseCondor: 'Raising Condor bugs and questions',
  requestQuote: 'Asking for a quote',
};
const DEFAULT_SECTIONS = Object.fromEntries(Object.keys(SECTIONS).map((k) => [k, true]));
const sectionsOf = (row) => ({ ...DEFAULT_SECTIONS, ...json(row?.sections, {}) });

// What a customer can raise, in their words.
export const PSC_CHOICES = [
  { type: 'Incident', label: 'Something has stopped working', about: 'A fault, or something not working as it should, that needs fixing.' },
  { type: 'Problem', label: 'Something keeps going wrong', about: 'A fault that keeps coming back, so the cause needs finding.' },
  { type: 'Further Investigation', label: 'Something to look into', about: 'Something odd, or a question about how it\'s behaving, to be looked at.' },
  { type: 'Service Request', label: 'Something routine', about: 'A visit, a backup, a new user, a calibration or anything else routine.' },
  { type: 'Change', label: 'A change', about: 'A change to how the system works or what it does.' },
  { type: 'PSC', label: 'Something else', about: 'Anything else for our support team.' },
];
// Condor: straight to Condor Dev's project, as the PSC tile's Condor button would send it.
export const CONDOR_CHOICES = [
  { type: 'condor-bug', mes: 'Bug', label: 'Condor: something\'s wrong', about: 'A fault in Condor, such as a screen, report or figure that isn\'t right.' },
  { type: 'condor-query', mes: 'Service Request', label: 'Condor: a question', about: 'A question about Condor, how to do something in it, or something you\'d like it to do.' },
];
const MES_PROJECT = 'MES';
const MES_LABEL = { bug: 'Condor bug', 'service request': 'Condor question' };
export const QUOTE_AREAS = [
  { id: 'software', label: 'Software' },
  { id: 'hardware', label: 'Hardware' },
  { id: 'engineering', label: 'Site visit' },
  { id: 'condor', label: 'Condor' },
];

// ---------- the link ----------

const TOKEN = /^[A-Za-z0-9_-]{40,64}$/;
function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The portal a link opens, if it's live.
export async function byToken(env, token) {
  if (!TOKEN.test(String(token || ''))) return null;
  const row = await env.DB.prepare('SELECT * FROM customer_portals WHERE token = ?').bind(token).first();
  return row && row.enabled ? row : null;
}

async function customerName(env, key) {
  const c = await env.DB.prepare('SELECT name, region FROM customers WHERE project_key = ?').bind(key).first().catch(() => null);
  if (c) return c;
  const p = (await customerProjects(env).catch(() => [])).find((x) => x.key === key);
  return p ? { name: p.name, region: p.region } : null;
}

// ---------- tidying what customers see ----------

// Money is never shown: any amount in a summary is taken out.
const MONEY = /(?:[£$€]|\bR\s?(?=\d)|\b(?:GBP|ZAR|USD|EUR)\s?)\d[\d,\s]*(?:\.\d+)?\s?[kKmM]?\b|\b\d[\d,]*(?:\.\d+)?\s?(?:GBP|ZAR|USD|EUR)\b|\+\s?VAT\b|\bexc(?:l|luding)?\.?\s?VAT\b/gi;
export function clean(text) {
  return String(text || '').replace(MONEY, '').replace(/\(\s*\)/g, '').replace(/\s*[-–:,]\s*$/, '').replace(/^\s*[-–:,]\s*/, '').replace(/\s{2,}/g, ' ').trim();
}

const STAGES = [
  [/on hold \[customer\]/i, 'On hold, waiting on you'],
  [/on hold/i, 'On hold'],
  [/awaiting payment/i, 'Work complete'],
  [/documentation/i, 'Work complete, final documents'],
  [/work in progress|in progress/i, 'In progress'],
  [/^new$/i, 'Order received'],
];
function stageOf(order) {
  if (order.status_cat === 'done') return 'Complete';
  for (const [re, label] of STAGES) if (re.test(order.status || '')) return label;
  return 'In progress';
}
const partName = (type) => {
  const t = String(type || '').replace(/^category\s*-\s*/i, '').trim();
  return /site visit/i.test(t) ? 'Site visit' : t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
};
function milestoneState(i) {
  const s = invoiceState(i);
  if (s.paid) return { state: 'paid', label: 'Paid' };
  if (s.overdue) return { state: 'overdue', label: 'Invoiced, payment overdue' };
  if (s.invoiced) return { state: 'invoiced', label: 'Invoiced' };
  if (s.ready) return { state: 'ready', label: 'Reached, being invoiced' };
  return { state: 'upcoming', label: 'Not reached yet' };
}
const pct = (v) => (v == null ? null : Math.max(0, Math.min(100, Math.round(Number(v) * 100))));

// ---------- the page's data ----------
//
// Read from the hub's copy, then checked against Jira as the page opens (at most once a minute for each
// customer), so it's as near live as can be: statuses, sub-tasks and milestones as they are now, and
// anything deleted in Jira gone (from the hub's copy too). If Jira can't be reached, the hub's copy is shown.

const taskState = (i) => (i.status_cat === 'done' ? 'done' : i.status_cat === 'indeterminate' ? 'doing' : 'todo');
const isCat = (i) => /^category\s*-/i.test(i.issuetype || '');
const isInv = (i) => /\binvoice\b/i.test(i.issuetype || '');
const isAdmin = (i) => isInv(i) || /documentation check phase/i.test(i.issuetype || '');
const byMade = (a, b) => String(a.created || '').localeCompare(String(b.created || '')) || String(a.issue_key || '').localeCompare(String(b.issue_key || ''), 'en', { numeric: true });
const visible = (i) => !HIDDEN_STATUSES.includes(lower(i.status));
const taskOut = (i, kids = []) => ({ key: i.issue_key, title: clean(i.summary), status: i.status_cat === 'done' && !i.status ? 'Done' : i.status || '', state: taskState(i),
  ...(kids.length ? { tasks: kids.map((k) => taskOut(k)) } : {}) });

// One job, as the customer sees it, from the order and everything under it.
function jobOf(o, items, show, docs) {
  const { computeOrder } = WIP;
  // Items kept from customers (the admin status) don't count towards what they see either.
  const r = computeOrder({ status: o.status, labels: '[]' }, items.filter(visible));
  const lvl1 = items.filter((i) => i.level === 1).filter(visible).sort(byMade);
  const lvl2 = items.filter((i) => i.level === 2).filter(visible).sort(byMade);
  const under = (p) => lvl2.filter((x) => String(x.parent_id) === String(p.issue_id));
  const done = (i) => i.status_cat === 'done' || lower(i.status) === 'complete';
  const cats = lvl1.filter(isCat);
  const parts = cats.map((c) => {
    const subs = under(c);
    const p = done(c) ? 100 : subs.length ? Math.round((subs.filter(done).length / subs.length) * 100) : 0;
    // Its status in Jira, as it is; where Jira still says it's open with every task done, it's complete.
    const status = p >= 100 && !done(c) ? 'Complete' : c.status || (p > 0 ? 'In Progress' : 'To Do');
    return { name: partName(c.issuetype), title: clean(c.summary), status, state: done(c) || p >= 100 ? 'done' : p > 0 || taskState(c) === 'doing' ? 'doing' : 'todo', tasks: subs.map((x) => taskOut(x)) };
  });
  // Older jobs have no parts: their tasks sit straight under the job.
  const tasks = cats.length ? [] : lvl1.filter((i) => !isAdmin(i)).map((i) => taskOut(i, under(i)));
  const milestones = lvl1.filter((i) => isInv(i) && !invoiceState(i).cancelled && !isTokenInvoice(i))
    .map((i, n) => ({ name: clean(i.summary) || `Milestone ${n + 1}`, percent: pct(i.share), ...milestoneState(i), date: invoiceState(i).invoiced ? i.inv_date || null : null }));
  const doneOrder = o.status_cat === 'done';
  return {
    key: o.issue_key, title: clean(o.summary), stage: stageOf(o), done: doneOrder, started: o.created || null, finished: doneOrder ? (o.done_at || null) : null, updated: o.updated || null,
    parts: show.jobs ? parts : [], tasks: show.jobs ? tasks : [],
    invoicing: show.invoicing ? { milestones, invoiced: pct(r.invoiced) ?? 0, paid: pct(r.paid) ?? 0 } : null,
  };
}
let WIP = null;

const PSC_SHOWN = () => PSC_TYPES.filter((t) => !ORDER_TYPES.includes(t));
const CACHE_MS = 60_000;

export async function dashboard(env, portal, { live = true } = {}) {
  const k = portal.project_key;
  const show = sectionsOf(portal);
  // Read from Jira at most once a minute for each customer; in between, the last read is shown.
  const cacheKey = `portal_page:${k}`;
  if (live) {
    const kept = json((await env.DB.prepare('SELECT value FROM sync_state WHERE key = ?').bind(cacheKey).first().catch(() => null))?.value, null);
    if (kept && Date.now() - kept.t < CACHE_MS && kept.s === JSON.stringify(show)) return kept.d;
  }
  WIP ||= await import('./wip.js');
  const raw = await fromHub(env, k, show);
  if (live) raw.live = await fromJira(env, k, show, raw).then(() => true, (err) => { console.warn(`Portal live read for ${k}:`, err.message); return false; });
  const out = await shape(env, k, show, raw);
  if (live) await env.DB.prepare('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(cacheKey, JSON.stringify({ t: Date.now(), s: JSON.stringify(show), d: out })).run().catch(() => {});
  return out;
}
export const forget = (env, k) => env.DB.prepare('DELETE FROM sync_state WHERE key = ?').bind(`portal_page:${k}`).run().catch(() => {});

// What the hub already holds.
async function fromHub(env, k, show) {
  const raw = { orders: [], items: [], pscs: [], condor: [], quotes: [], contracts: [], live: false };
  if (show.jobs || show.invoicing) {
    raw.orders = (await env.DB.prepare(`SELECT issue_id, issue_key, summary, status, status_cat, created, done_at, updated FROM wip_orders
      WHERE project_key = ? AND gone = 0 AND customer_item = 0 AND region IS NOT NULL AND (status_cat IS NOT 'done' OR done_at >= ?)
      ORDER BY CASE WHEN status_cat = 'done' THEN 1 ELSE 0 END, created DESC`).bind(k, daysAgo(120).slice(0, 10)).all()).results;
    for (const part of chunk(raw.orders.map((o) => String(o.issue_id)), 90)) {
      raw.items.push(...(await env.DB.prepare(`SELECT issue_id, issue_key, order_id, parent_id, level, issuetype, subtask, status, status_cat, summary, share, inv_date, created FROM wip_items WHERE order_id IN (${marks(part.length)})`).bind(...part).all()).results);
    }
  }
  if (show.pscs) {
    const types = PSC_SHOWN();
    raw.pscs = (await env.DB.prepare(`SELECT issue_key, summary, issuetype, status, done, created_at, updated_at, resolved_at FROM psc_items
      WHERE project_key = ? AND issuetype IN (${marks(types.length)}) AND (done = 0 OR resolved_at >= ?) ORDER BY done, updated_at DESC LIMIT 100`).bind(k, ...types, daysAgo(60)).all()).results;
  }
  // Condor items they raised here: kept in MES, so read by key.
  if (show.pscs) {
    const { results } = await env.DB.prepare("SELECT item_key, at, detail FROM customer_portal_events WHERE project_key = ? AND kind = 'condor' AND item_key IS NOT NULL ORDER BY at DESC LIMIT 50").bind(k).all();
    raw.condor = results.map((e) => ({ issue_key: e.item_key, summary: String(e.detail || '').replace(/^[^:]*:\s*/, ''), issuetype: /^Bug/.test(e.detail || '') ? 'Bug' : 'Service Request', status: 'Sent to Condor Dev', done: 0, created_at: e.at, updated_at: e.at, resolved_at: null }));
  }
  if (show.quotes) raw.quotes = (await env.DB.prepare('SELECT issue_key, summary, status, created_at, updated_at FROM jira_quotes WHERE project_key = ? AND done = 0 ORDER BY created_at DESC LIMIT 50').bind(k).all()).results;
  if (show.contract) {
    const { results } = await env.DB.prepare('SELECT issue_key, summary, status, tier, start_date, renewal_date, end_date, f_available, f_used, f_overdraft FROM contracts WHERE project_key = ? ORDER BY start_date DESC').bind(k).all();
    raw.contracts = results.filter((x) => ACTIVE_CONTRACT.includes(lower(x.status)));
  }
  return raw;
}

const LIVE_ITEM = ['summary', 'status', 'issuetype', 'created', 'parent'];
const itemFrom = (i, level) => {
  const f = i.fields || {};
  return { issue_id: String(i.id), issue_key: i.key, parent_id: f.parent?.id ? String(f.parent.id) : null, level, issuetype: f.issuetype?.name || '', subtask: f.issuetype?.subtask ? 1 : 0,
    status: f.status?.name || '', status_cat: f.status?.statusCategory?.key || 'new', summary: f.summary || '', share: f[WIP.F.share] == null || f[WIP.F.share] === '' ? null : Number(f[WIP.F.share]),
    inv_date: f[WIP.F.invoiceDate] ? String(f[WIP.F.invoiceDate]).slice(0, 10) : null, created: f.created || null };
};
const keyList = (keys) => keys.map((x) => `"${x}"`).join(', ');

// Jira as it is now, over what the hub holds. Deleted items are dropped here and from the hub's copy.
async function fromJira(env, k, show, raw) {
  const { searchJql, fetchMany } = await import('./jira.js');
  const q = (jql, fields, limit = 500) => searchJql(env, jql, fields, { limit });
  // By key: a search for a deleted key refuses the whole search, so these are fetched, and the deleted ones come back missing.
  const byKey = async (keys, fields) => (await fetchMany(env, keys, fields)).found;
  if (raw.orders.length) {
    const held = raw.orders.slice(0, 90);
    const now = await byKey(held.map((o) => o.issue_key), ['summary', 'status', 'created', 'updated', 'statuscategorychangedate']);
    const gone = held.filter((o) => !now.has(o.issue_key)).map((o) => o.issue_key);
    if (gone.length) await env.DB.prepare(`UPDATE wip_orders SET gone = 1 WHERE project_key = ? AND issue_key IN (${marks(gone.length)})`).bind(k, ...gone).run();
    raw.orders = held.filter((o) => now.has(o.issue_key)).map((o) => {
      const f = now.get(o.issue_key).fields || {};
      const cat = f.status?.statusCategory?.key || o.status_cat;
      return { ...o, summary: f.summary ?? o.summary, status: f.status?.name || o.status, status_cat: cat, updated: f.updated || o.updated,
        done_at: cat === 'done' ? (o.done_at || String(f.statuscategorychangedate || f.updated || '').slice(0, 10) || null) : null };
    });
    if (raw.orders.length) {
      const level1 = (await q(`parent in (${keyList(raw.orders.map((o) => o.issue_key))})`, [...LIVE_ITEM, WIP.F.share, WIP.F.invoiceDate], 1000)).map((i) => itemFrom(i, 1));
      const parents = level1.filter((i) => !isInv(i)).map((i) => i.issue_key);
      const level2 = [];
      for (const part of chunk(parents, 90)) level2.push(...(await q(`parent in (${keyList(part)})`, LIVE_ITEM, 1000)).map((i) => itemFrom(i, 2)));
      const orderOf = new Map(raw.orders.map((o) => [String(o.issue_id), o]));
      const lvl1Order = new Map(level1.map((i) => [i.issue_id, i.parent_id]));
      for (const i of level1) i.order_id = i.parent_id;
      for (const i of level2) i.order_id = lvl1Order.get(i.parent_id) || null;
      const fresh = [...level1, ...level2].filter((i) => orderOf.has(String(i.order_id)));
      // What the hub held under these orders that Jira no longer has.
      const have = new Set(fresh.map((i) => i.issue_id));
      const lost = raw.items.filter((i) => !have.has(String(i.issue_id))).map((i) => String(i.issue_id));
      for (const part of chunk(lost, 90)) await env.DB.prepare(`DELETE FROM wip_items WHERE issue_id IN (${marks(part.length)})`).bind(...part).run();
      raw.items = fresh;
    }
  }
  if (show.pscs) {
    const held = raw.pscs.map((p) => p.issue_key).slice(0, 100);
    const PF = ['summary', 'status', 'issuetype', 'created', 'updated', 'resolutiondate'];
    const now = await q(`project = "${k}" AND issuetype in (${keyList(PSC_SHOWN())}) AND (statusCategory != Done OR resolved >= -60d) ORDER BY updated DESC`, PF, 100);
    const seen = new Set(now.map((i) => i.key));
    // Held but not found by the search: resolved a while ago, or deleted.
    const others = await byKey(held.filter((x) => !seen.has(x)), PF);
    now.push(...others.values());
    for (const i of others.values()) seen.add(i.key);
    const gone = held.filter((x) => !seen.has(x));
    if (gone.length) await env.DB.prepare(`DELETE FROM psc_items WHERE project_key = ? AND issue_key IN (${marks(gone.length)})`).bind(k, ...gone).run();
    raw.pscs = now.map((i) => { const f = i.fields || {}; const done = f.status?.statusCategory?.key === 'done';
      return { issue_key: i.key, summary: f.summary || '', issuetype: f.issuetype?.name || '', status: f.status?.name || '', done: done ? 1 : 0, created_at: f.created, updated_at: f.updated, resolved_at: done ? (f.resolutiondate || f.updated) : null }; })
      .filter((p) => !p.done || (p.resolved_at && p.resolved_at >= daysAgo(60)));
  }
  if (show.pscs && raw.condor.length) {
    const held = raw.condor.map((x) => x.issue_key).slice(0, 90);
    const now = [...(await byKey(held, ['summary', 'status', 'issuetype', 'created', 'updated', 'resolutiondate'])).values()];
    raw.condor = now.map((i) => { const f = i.fields || {}; const done = f.status?.statusCategory?.key === 'done';
      return { issue_key: i.key, summary: f.summary || '', issuetype: f.issuetype?.name || '', status: f.status?.name || '', done: done ? 1 : 0, created_at: f.created, updated_at: f.updated, resolved_at: done ? (f.resolutiondate || f.updated) : null }; })
      .filter((p) => !p.done || (p.resolved_at && p.resolved_at >= daysAgo(60)));
  }
  if (show.quotes) {
    const held = raw.quotes.map((x) => x.issue_key).slice(0, 100);
    const now = await q(`project = "${k}" AND issuetype = Quote AND statusCategory != Done ORDER BY created DESC`, ['summary', 'status', 'created', 'updated'], 50);
    const seen = new Set(now.map((i) => i.key));
    const others = await byKey(held.filter((x) => !seen.has(x)), ['summary', 'status', 'created', 'updated']);
    for (const i of others.values()) seen.add(i.key);
    const gone = held.filter((x) => !seen.has(x));
    if (gone.length) await env.DB.prepare(`DELETE FROM jira_quotes WHERE project_key = ? AND issue_key IN (${marks(gone.length)})`).bind(k, ...gone).run();
    raw.quotes = now.filter((i) => i.fields?.status?.statusCategory?.key !== 'done')
      .map((i) => ({ issue_key: i.key, summary: i.fields?.summary || '', status: i.fields?.status?.name || '', created_at: i.fields?.created, updated_at: i.fields?.updated }));
  }
  if (show.contract && raw.contracts.length) {
    const { FIELDS } = await import('./contracts.js');
    const now = await byKey(raw.contracts.map((c) => c.issue_key), ['summary', 'status', FIELDS.available, FIELDS.used, FIELDS.overdraft]);
    const n = (v) => (v == null || v === '' ? null : Number(v));
    raw.contracts = raw.contracts.filter((c) => now.has(c.issue_key)).map((c) => {
      const f = now.get(c.issue_key).fields || {};
      return { ...c, summary: f.summary ?? c.summary, status: f.status?.name || c.status, f_available: n(f[FIELDS.available]) ?? c.f_available, f_used: n(f[FIELDS.used]) ?? c.f_used, f_overdraft: n(f[FIELDS.overdraft]) ?? c.f_overdraft };
    }).filter((c) => ACTIVE_CONTRACT.includes(lower(c.status)));
    // Their tokens as Jira has them now, so one moved to another contract is counted there straight away.
    if (raw.contracts.length) {
      const keys = raw.contracts.map((c) => c.issue_key);
      const live = await q(`parent in (${keyList(keys)}) AND issuetype = "Service Token"`, ['summary', 'status', 'parent', 'issuelinks'], 1000);
      // What each token is linked to: an Order it was set aside for, or the service request that used it.
      const linkOf = (i) => (i.fields?.issuelinks || []).map((l) => l.outwardIssue || l.inwardIssue).filter(Boolean)
        .map((x) => ({ key: x.key, summary: x.fields?.summary || '', type: x.fields?.issuetype?.name || '' }))
        .sort((a, b) => Number(/order/i.test(b.type)) - Number(/order/i.test(a.type)))[0] || null;
      raw.tokens = live.map((i) => ({ issue_id: String(i.id), issue_key: i.key, contract_key: i.fields?.parent?.key || '', summary: i.fields?.summary || '',
        status: i.fields?.status?.name || '', done: i.fields?.status?.statusCategory?.key === 'done' ? 1 : 0, link: linkOf(i) }));
      const now = new Date().toISOString();
      const stmts = raw.tokens.map((t) => env.DB.prepare(`INSERT INTO contract_items (issue_id, issue_key, contract_key, kind, summary, status, done, synced_at) VALUES (?, ?, ?, 'token', ?, ?, ?, ?)
        ON CONFLICT(issue_id) DO UPDATE SET issue_key = excluded.issue_key, contract_key = excluded.contract_key, summary = excluded.summary, status = excluded.status, done = excluded.done, synced_at = excluded.synced_at
        WHERE contract_items.contract_key IS NOT excluded.contract_key OR contract_items.status IS NOT excluded.status OR contract_items.summary IS NOT excluded.summary OR contract_items.done IS NOT excluded.done`)
        .bind(t.issue_id, t.issue_key, t.contract_key, t.summary, t.status, t.done, now));
      for (const part of chunk(stmts, 50)) await env.DB.batch(part);
      // Held under these contracts but not under them in Jira now: moved off (the contracts job finds where) or deleted.
      const seen = new Set(raw.tokens.map((t) => t.issue_id));
      const { results: held } = await env.DB.prepare(`SELECT issue_id FROM contract_items WHERE kind = 'token' AND contract_key IN (${marks(keys.length)})`).bind(...keys).all();
      const lost = held.map((r) => String(r.issue_id)).filter((id) => !seen.has(id));
      for (const part of chunk(lost, 90)) await env.DB.prepare(`DELETE FROM contract_items WHERE issue_id IN (${marks(part.length)})`).bind(...part).run();
    }
  }
}

const ACTIVE_CONTRACT = ['in contract', 'requires renewal'];

async function shape(env, k, show, raw) {
  const cust = await customerName(env, k);
  const out = { customer: cust?.name || k, sections: show, at: nowIso(), live: raw.live, jobs: [], documentation: [], pscs: [], quotes: [], contracts: [],
    pscChoices: [...(show.raisePsc ? PSC_CHOICES : []), ...(show.raiseCondor ? CONDOR_CHOICES : [])].map(({ type, label, about, mes }) => ({ type, label, about, condor: Boolean(mes) })), quoteAreas: show.requestQuote ? QUOTE_AREAS : [] };

  // Documentation, job by job, for its own tab: the hub's documents and Jira's files of kinds for the customer.
  if (show.documents) {
    const JF = await import('./job-files.js');
    if (raw.live) await JF.refresh(env, k, { maxCalls: 6 }).catch((err) => console.warn(`Portal files for ${k}:`, err.message));
    out.documentation = (await JF.documentation(env, k, { forPortal: true })).jobs.map((j) => ({
      key: j.key, title: clean(j.title), done: j.done, started: j.started, finished: j.finished,
      documents: [...j.docs.map((d) => ({ name: d.displayName || d.name, version: d.version, date: d.date, part: d.displayName ? d.name : clean(d.part), files: d.files })),
        ...j.files.map((f) => {
          const kind = f.kindName && f.kind !== 'other-customer' ? f.kindName : null;
          return { name: f.displayName || kind || f.name, file: f.displayName ? kind : kind ? f.name : null, date: f.date, files: f.files };
        })],
    }));
  }
  const docs = [];
  if (show.jobs || show.invoicing) {
    const recent = daysAgo(120).slice(0, 10);
    for (const o of raw.orders.filter((x) => x.status_cat !== 'done' || !x.done_at || x.done_at >= recent)) {
      out.jobs.push(jobOf(o, raw.items.filter((i) => String(i.order_id) === String(o.issue_id)), show, docs));
    }
    out.jobs.sort((a, b) => Number(a.done) - Number(b.done) || String(b.started || '').localeCompare(String(a.started || '')));
  }

  out.pscs = [...raw.pscs.filter(visible).map((p) => ({ ...p, label: (PSC_CHOICES.find((c) => c.type === p.issuetype)?.label) || p.issuetype })),
    ...(raw.condor || []).filter(visible).map((p) => ({ ...p, label: MES_LABEL[lower(p.issuetype)] || 'Condor' }))]
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    .map((p) => ({ key: p.issue_key, title: clean(p.summary), type: p.label, status: p.status, open: !p.done, raised: p.created_at, updated: p.updated_at, resolved: p.resolved_at || null }));
  out.quotes = raw.quotes.map((x) => ({ key: x.issue_key, title: clean(x.summary), status: x.status, asked: x.created_at, updated: x.updated_at }));

  // Every active contract, each with its own tokens and what used them. A token used for time on another
  // of their contracts (one with none left) is listed under the contract it came from.
  if (show.contract && raw.contracts.length) {
    const keys = raw.contracts.map((c) => c.issue_key);
    const items = raw.tokens || (await env.DB.prepare(`SELECT issue_key, contract_key, summary, status, done FROM contract_items WHERE kind = 'token' AND contract_key IN (${marks(keys.length)})`).bind(...keys).all().catch(() => ({ results: [] }))).results;
    const { tokenCounts } = await import('./contracts.js');
    const tokenKeys = items.map((t) => t.issue_key);
    const charges = [];
    for (const part of chunk(tokenKeys, 90)) {
      charges.push(...(await env.DB.prepare(`SELECT contract_key, seq, reason, trigger_key, trigger_summary, token_key, overdraft, created_at, done_at FROM contract_charges WHERE token_key IN (${marks(part.length)})`).bind(...part).all().catch(() => ({ results: [] }))).results);
    }
    const owner = new Map(items.map((t) => [t.issue_key, t.contract_key]));
    const orderKeys = new Set([...raw.orders.map((o) => o.issue_key), ...(await env.DB.prepare('SELECT issue_key FROM wip_orders WHERE project_key = ?').bind(k).all().catch(() => ({ results: [] }))).results.map((r) => r.issue_key)]);
    out.contracts = raw.contracts.map((c) => {
      const mine = items.filter((t) => t.contract_key === c.issue_key);
      const spent = charges.filter((x) => owner.get(x.token_key) === c.issue_key).sort((a, b) => String(b.done_at || b.created_at).localeCompare(String(a.done_at || a.created_at)) || b.seq - a.seq);
      const charged = new Set(spent.map((x) => x.token_key));
      // Overdraft is whether the token is one now (its name in Jira), not whether it was made as one.
      const isOver = (key) => /\[OVERDRAFT\]/i.test(mine.find((t) => t.issue_key === key)?.summary || '');
      // Support time on a service request (a PSC), counted on the hub's clock.
      const uses = spent.map((x) => ({ kind: 'service', date: String(x.done_at || x.created_at || '').slice(0, 10), key: x.trigger_key && !keys.includes(x.trigger_key) ? x.trigger_key : null,
        title: clean(x.trigger_summary), note: x.reason === 'end' ? 'Time left at the end of the contract' : null, overdraft: isOver(x.token_key) }));
      // Tokens used or set aside in Jira itself: for an Order (its token cost), or a service request, by what they're linked to.
      for (const t of mine.filter((x) => !charged.has(x.issue_key) && (/allocated/i.test(x.status) || (x.done && !/expired/i.test(x.status))))) {
        const allocated = /allocated/i.test(t.status);
        const isOrder = t.link ? /order/i.test(t.link.type) || orderKeys.has(t.link.key) : allocated;
        uses.push({ kind: isOrder ? 'order' : 'service', date: null, key: t.link?.key || null, title: clean(t.link?.summary || String(t.summary || '').replace(/\[OVERDRAFT\]/i, '').replace(/^token used for\s*/i, '')).replace(/^token\s*\d*$/i, ''),
          note: allocated ? 'Set aside' : null, overdraft: /\[OVERDRAFT\]/i.test(t.summary || '') });
      }
      // Counted from the tokens themselves (as the Service contracts tile does); Jira's count fields only where the hub holds none.
      const n = mine.length ? tokenCounts(mine.map((t) => ({ ...t, kind: 'token' }))) : null;
      const tokens = n ? { available: n.available, used: n.used, overdraft: n.overdraft }
        : c.f_available != null || c.f_used != null ? { available: c.f_available ?? 0, used: c.f_used ?? 0, overdraft: c.f_overdraft || 0 } : null;
      return { key: c.issue_key, title: clean(c.summary), tier: c.tier || null, start: c.start_date, renewal: c.renewal_date, end: c.end_date, renewalDue: lower(c.status) === 'requires renewal',
        tokens: tokens && (tokens.available || tokens.used || tokens.overdraft || uses.length) ? { ...tokens, total: mine.length || null, hoursEach: 4, uses } : null };
    });
  }
  return out;
}

// ---------- who's looked ----------

export async function visitorOf(request) {
  const ip = request.headers.get('cf-connecting-ip') || '';
  const ua = request.headers.get('user-agent') || '';
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ip}|${ua}`));
  return [...new Uint8Array(h)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function note(env, portal, kind, request, extra = {}) {
  await env.DB.prepare('INSERT INTO customer_portal_events (project_key, at, kind, visitor, country, name, email, phone, item_key, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(portal.project_key, nowIso(), kind, request ? await visitorOf(request) : null, request?.cf?.country || null, extra.name || null, extra.email || null, extra.phone || null, extra.key || null, extra.detail || null).run();
}

// A visit, counted once per person every half hour (checked and written in one go, so loads at the same moment count once).
export async function viewed(env, portal, request) {
  const visitor = await visitorOf(request);
  const at = nowIso();
  const r = await env.DB.prepare(`INSERT INTO customer_portal_events (project_key, at, kind, visitor, country)
      SELECT ?, ?, 'view', ?, ? WHERE NOT EXISTS (SELECT 1 FROM customer_portal_events WHERE project_key = ? AND kind = 'view' AND visitor = ? AND at >= ?)`)
    .bind(portal.project_key, at, visitor, request?.cf?.country || null, portal.project_key, visitor, new Date(Date.now() - 30 * 60_000).toISOString()).run();
  if (!r.meta?.changes) return false;
  await env.DB.prepare('UPDATE customer_portals SET last_seen_at = ?, views = views + 1 WHERE project_key = ?').bind(at, portal.project_key).run();
  return true;
}

// ---------- documents ----------

export async function document(env, portal, request, id, n = 0) {
  if (!sectionsOf(portal).documents) throw refuse('Not found.', 404);
  const d = await env.DB.prepare(`SELECT i.id, i.doc_type, i.version, i.file_name, i.attachments, i.portal_name, c.category_key FROM doc_items i JOIN doc_categories c ON c.category_id = i.category_id WHERE i.id = ?`).bind(Number(id) || 0).first();
  if (!d || !d.category_key.startsWith(`${portal.project_key}-`)) throw refuse('Not found.', 404);
  const { library } = await import('./docs.js');
  const t = (await library(env, { all: true })).find((x) => x.id === d.doc_type);
  if (!t || t.audience !== 'customer') throw refuse('Not found.', 404);
  const att = json(d.attachments, [])[Number(n) || 0];
  if (!att) throw refuse('Not found.', 404);
  const res = await jiraFetch(env, `/rest/api/3/attachment/content/${encodeURIComponent(att)}`, { headers: { Accept: '*/*' } });
  if (!res.ok) throw refuse('That document can\'t be fetched just now. Try again shortly.', 502);
  const base = String(d.portal_name || d.file_name || `${t.name}.pdf`).replace(/\.pdf$/i, '');
  const name = Number(n) ? `${base}.xlsx` : `${base}.pdf`;
  await note(env, portal, 'download', request, { detail: `${t.name} v${d.version}`, key: d.category_key });
  return new Response(res.body, { headers: {
    'content-type': Number(n) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf',
    'content-disposition': `attachment; filename="${name.replace(/[^\w .()-]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow',
  } });
}

// A file attached in Jira, of a kind for the customer.
export async function jiraFile(env, portal, request, id) {
  if (!sectionsOf(portal).documents) throw refuse('Not found.', 404);
  const f = await (await import('./job-files.js')).portalFile(env, portal.project_key, id);
  await note(env, portal, 'download', request, { detail: `${f.kind}: ${f.name}`, key: f.key });
  const inline = /^(application\/pdf|image\/(png|jpe?g|gif|webp))$/i.test(f.mime);
  return new Response(f.body, { headers: {
    'content-type': inline ? f.mime : 'application/octet-stream',
    'content-disposition': `attachment; filename="${String(f.name).replace(/[^\w .()-]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow',
  } });
}

// ---------- raising things ----------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function contactFrom(get) {
  const name = one(get('name'), 120);
  const email = one(get('email'), 160).toLowerCase();
  const phone = one(get('phone'), 40);
  if (name.length < 2) throw refuse('Enter your name.');
  if (!EMAIL.test(email)) throw refuse('Enter your email address, so we can reply.');
  return { name, email, phone };
}
const contactLines = (c) => `Raised through the Promtek customer portal by ${c.name}\nEmail: ${c.email}${c.phone ? `\nPhone: ${c.phone}` : ''}`;

// A few at a time, so a link in the wrong hands can't flood Jira.
async function notTooMany(env, portal) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM customer_portal_events WHERE project_key = ? AND kind IN ('psc', 'quote', 'condor') AND at >= ?").bind(portal.project_key, new Date(Date.now() - 3600_000).toISOString()).first();
  if ((r?.n || 0) >= 10) throw refuse('A lot has been sent from this page in the last hour. Try again later, or contact us directly.', 429);
}

export async function raisePsc(env, portal, request, form) {
  const show = sectionsOf(portal);
  const get = (k) => form.get(k) ?? '';
  const choice = [...(show.raisePsc ? PSC_CHOICES : []), ...(show.raiseCondor ? CONDOR_CHOICES : [])].find((c) => c.type === String(get('type')));
  if (!show.raisePsc && !show.raiseCondor) throw refuse('Raising a request isn\'t open here.', 403);
  if (String(get('website'))) return { ok: true, key: null };
  await notTooMany(env, portal);
  const contact = contactFrom(get);
  if (!choice) throw refuse('Choose what kind of request it is.');
  const summary = one(get('summary'), 250);
  const description = clip(get('description'), 20000);
  if (summary.length < 3) throw refuse('Give it a short summary.');
  const files = form.getAll('files').filter((f) => f && typeof f === 'object' && f.size > 0);
  if (files.length > 5) throw refuse('Add up to 5 pictures.');
  for (const f of files) {
    if (!/^image\//.test(f.type || '')) throw refuse(`${f.name || 'One file'} isn't a picture.`);
    if (f.size > 10 * 1024 * 1024) throw refuse(`${f.name || 'One picture'} is over 10 MB.`);
  }
  const P = await import('./psc-create.js');
  const k = portal.project_key;
  if (choice.mes) return raiseCondor(env, portal, request, { choice, summary, description, contact, files, P });
  const info = await jira(env, `/rest/api/3/project/${encodeURIComponent(k)}`);
  const type = (info?.issueTypes || []).find((t) => !t.subtask && lower(t.name) === lower(choice.type))
    || (info?.issueTypes || []).find((t) => !t.subtask && lower(t.name) === 'psc');
  if (!type) throw refuse('Requests can\'t be raised here just now. Contact us directly and we\'ll pick it up.', 502);
  const parent = await P.listFor(env, k, type.name).catch(() => null);
  const fields = { project: { key: k }, issuetype: { id: String(type.id) }, summary, description: P.adf(`${description || summary}\n\n${contactLines(contact)}`), ...(parent ? { parent: { key: parent } } : {}) };
  let made;
  try { made = await jira(env, '/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) }); } catch (err) {
    if (err.status !== 400 || !fields.parent) throw refuse('It couldn\'t be sent just now. Try again, or contact us directly.', 502);
    delete fields.parent;
    made = await jira(env, '/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) });
  }
  const key = made?.key;
  if (!key) throw refuse('It couldn\'t be sent just now. Try again, or contact us directly.', 502);
  const failed = files.length ? await P.attach(env, key, files) : [];
  await readOne(env, key).catch(() => changed(env).catch(() => {}));
  await note(env, portal, 'psc', request, { ...contact, key, detail: `${choice.type}: ${summary}` });
  await forget(env, k);
  try {
    const N = await import('./notify.js');
    const cust = await customerName(env, k);
    await N.fanOut(env, { tile: 'psc', kind: 'psc-portal', dedupe: `psc-portal:${key}`, subject: `${cust?.name || k} raised ${key} through their portal: ${summary}`,
      body: `${contact.name} (${contact.email}${contact.phone ? `, ${contact.phone}` : ''}) raised a ${choice.type} through the customer portal.\n\n${summary}${description ? `\n\n${description}` : ''}`,
      link: `#/psc?key=${key}`, ref: { key, customer: k } });
  } catch (err) { console.warn('Portal PSC notice:', err.message); }
  return { ok: true, key, pictureProblem: failed.length ? 'Some pictures didn\'t go through. Reply to our email with them if they matter.' : null };
}

// A Condor bug or question, made straight in Condor Dev's project with who it's from written on it.
async function raiseCondor(env, portal, request, { choice, summary, description, contact, files, P }) {
  const k = portal.project_key;
  const cust = await customerName(env, k);
  const text = `${description || summary}\n\nCustomer: ${cust?.name || k} (${k})\n${contactLines(contact)}`;
  const release = await (await import('./mes.js')).nextVersion(env);
  const post = (fields) => jira(env, '/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields: { ...fields, ...(release ? { fixVersions: [{ id: release.id }] } : {}) } }) });
  let made;
  try { made = await post({ project: { key: MES_PROJECT }, issuetype: { name: choice.mes }, summary, description: P.adf(text) }); } catch (err) {
    // Condor Dev without that type: a Bug, saying what was asked for.
    if (err.status !== 400 || choice.mes === 'Bug') throw refuse('It couldn\'t be sent just now. Try again, or contact us directly.', 502);
    made = await post({ project: { key: MES_PROJECT }, issuetype: { name: 'Bug' }, summary, description: P.adf(`${choice.label}\n\n${text}`) });
  }
  const key = made?.key;
  if (!key) throw refuse('It couldn\'t be sent just now. Try again, or contact us directly.', 502);
  const failed = files.length ? await P.attach(env, key, files) : [];
  await note(env, portal, 'condor', request, { ...contact, key, detail: `${choice.mes}: ${summary}` });
  await forget(env, k);
  try {
    const N = await import('./notify.js');
    await N.fanOut(env, { tile: 'condor', kind: 'condor-portal', dedupe: `condor-portal:${key}`, subject: `${cust?.name || k} raised ${key} through their portal: ${summary}`,
      body: `${contact.name} (${contact.email}${contact.phone ? `, ${contact.phone}` : ''}) raised a Condor ${choice.mes === 'Bug' ? 'bug' : 'question'} through the customer portal.\n\n${summary}${description ? `\n\n${description}` : ''}`,
      link: '#/condor', ref: { key, customer: k } });
  } catch (err) { console.warn('Portal Condor notice:', err.message); }
  return { ok: true, key, condor: true, pictureProblem: failed.length ? 'Some pictures didn\'t go through. Reply to our email with them if they matter.' : null };
}

export async function requestQuote(env, portal, request, body) {
  if (!sectionsOf(portal).requestQuote) throw refuse('Asking for a quote isn\'t open here.', 403);
  const get = (k) => body?.[k] ?? '';
  if (String(get('website'))) return { ok: true, key: null };
  await notTooMany(env, portal);
  const contact = contactFrom(get);
  const title = one(get('title'), 200);
  const description = clip(get('description'), 20000);
  if (title.length < 3) throw refuse('Say in a few words what it\'s for.');
  if (description.length < 10) throw refuse('Tell us what you need, so we can quote for it.');
  const areas = QUOTE_AREAS.map((a) => a.id).filter((id) => (Array.isArray(body.areas) ? body.areas : []).includes(id));
  const Q = await import('./quotes.js');
  const k = portal.project_key;
  const cust = await customerName(env, k);
  const disciplines = areas.length ? areas : ['engineering'];
  const text = `${description}\n\nAreas: ${areas.length ? areas.map((a) => QUOTE_AREAS.find((x) => x.id === a).label).join(', ') : 'Not sure'}\n\n${contactLines(contact)}`;
  const r = await Q.createFor(env, { accountId: null, email: contact.email, employee: { name: `${contact.name} (customer portal)` } },
    { projectKey: k, customer: cust?.name || k, title, description: text, disciplines, team: Q.suggestTeam(disciplines) });
  const parts = contact.name.split(/\s+/);
  await env.DB.prepare('UPDATE quotes SET contact = ? WHERE id = ?').bind(JSON.stringify({ firstName: parts[0], lastName: parts.slice(1).join(' '), email: contact.email, phone: contact.phone, organization: cust?.name || '' }), r.id).run().catch(() => {});
  await note(env, portal, 'quote', request, { ...contact, key: r.quoteKey || null, detail: title });
  await forget(env, k);
  try {
    const N = await import('./notify.js');
    await N.fanOut(env, { tile: 'quotes', kind: 'quote-portal', dedupe: `quote-portal:${r.id}`, subject: `${cust?.name || k} asked for a quote through their portal: ${title}`,
      body: `${contact.name} (${contact.email}${contact.phone ? `, ${contact.phone}` : ''}) asked for a quote through the customer portal.\n\n${title}\n\n${description}`,
      link: '#/quotes', ref: { key: r.quoteKey || null, customer: k } });
  } catch (err) { console.warn('Portal quote notice:', err.message); }
  return { ok: true, key: r.quoteKey || null };
}

// ---------- managing links, in the Customers tile ----------

export const canManage = (viewer) => Boolean(viewer?.isAdmin || viewer?.can?.customerPortal);
function mustManage(viewer) {
  if (!canManage(viewer)) throw refuse('Only those who look after customer portals can do that.', 403);
}
const keyOf = (raw) => {
  const k = String(raw || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(k)) throw refuse('Choose the customer.');
  return k;
};
const whoOf = (viewer) => viewer?.employee?.name || viewer?.email || 'Someone';

export async function status(env, viewer, raw, origin) {
  mustManage(viewer);
  const k = keyOf(raw);
  const row = await env.DB.prepare('SELECT * FROM customer_portals WHERE project_key = ?').bind(k).first();
  if (!row) return { exists: false, sections: DEFAULT_SECTIONS, sectionNames: SECTIONS };
  const { results } = await env.DB.prepare('SELECT at, kind, country, name, email, phone, item_key, detail FROM customer_portal_events WHERE project_key = ? ORDER BY at DESC LIMIT 60').bind(k).all();
  return {
    exists: true, link: `${origin}/c/${row.token}`, enabled: Boolean(row.enabled), sections: sectionsOf(row), sectionNames: SECTIONS,
    createdAt: row.created_at, createdBy: row.created_by, resetAt: row.reset_at, resetBy: row.reset_by, lastSeen: row.last_seen_at, views: row.views,
    events: results.map((e) => ({ at: e.at, kind: e.kind, country: e.country, name: e.name, email: e.email, phone: e.phone, key: e.item_key, detail: e.detail })),
  };
}

export async function make(env, viewer, raw, origin) {
  mustManage(viewer);
  const k = keyOf(raw);
  if (!(await customerName(env, k))) throw refuse('That customer isn\'t in the hub.', 404);
  if (await env.DB.prepare('SELECT 1 FROM customer_portals WHERE project_key = ?').bind(k).first()) return status(env, viewer, k, origin);
  await env.DB.prepare('INSERT INTO customer_portals (project_key, token, enabled, sections, created_at, created_by) VALUES (?, ?, 1, ?, ?, ?)')
    .bind(k, newToken(), JSON.stringify(DEFAULT_SECTIONS), nowIso(), whoOf(viewer)).run();
  return status(env, viewer, k, origin);
}

// A new link: the old one stops working straight away.
export async function reset(env, viewer, raw, origin) {
  mustManage(viewer);
  const k = keyOf(raw);
  const r = await env.DB.prepare('UPDATE customer_portals SET token = ?, reset_at = ?, reset_by = ? WHERE project_key = ?').bind(newToken(), nowIso(), whoOf(viewer), k).run();
  if (!r.meta?.changes) throw refuse('There\'s no link to reset.', 404);
  return status(env, viewer, k, origin);
}

export async function setEnabled(env, viewer, raw, on, origin) {
  mustManage(viewer);
  const k = keyOf(raw);
  await env.DB.prepare('UPDATE customer_portals SET enabled = ? WHERE project_key = ?').bind(on ? 1 : 0, k).run();
  return status(env, viewer, k, origin);
}

export async function setSections(env, viewer, raw, input, origin) {
  mustManage(viewer);
  const k = keyOf(raw);
  const row = await env.DB.prepare('SELECT sections FROM customer_portals WHERE project_key = ?').bind(k).first();
  if (!row) throw refuse('Make the link first.', 404);
  const next = { ...sectionsOf(row) };
  for (const key of Object.keys(SECTIONS)) if (input && key in input) next[key] = Boolean(input[key]);
  await env.DB.prepare('UPDATE customer_portals SET sections = ? WHERE project_key = ?').bind(JSON.stringify(next), k).run();
  await forget(env, k);
  return status(env, viewer, k, origin);
}

// Which customers have a link, for the list.
export async function linked(env, viewer) {
  if (!canManage(viewer)) return {};
  const { results } = await env.DB.prepare('SELECT project_key, enabled, last_seen_at FROM customer_portals').all();
  return Object.fromEntries(results.map((r) => [r.project_key, { enabled: Boolean(r.enabled), lastSeen: r.last_seen_at }]));
}
