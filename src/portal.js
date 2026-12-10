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
  documents: 'Documents for the customer',
  pscs: 'Support requests (PSCs)',
  quotes: 'Quotes',
  contract: 'Service contract',
  raisePsc: 'Raising a PSC',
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

export async function dashboard(env, portal) {
  const k = portal.project_key;
  const show = sectionsOf(portal);
  const cust = await customerName(env, k);
  const out = { customer: cust?.name || k, sections: show, at: nowIso(), jobs: [], documents: [], pscs: [], quotes: [], contract: null,
    pscChoices: show.raisePsc ? PSC_CHOICES.map(({ type, label, about }) => ({ type, label, about })) : [], quoteAreas: show.requestQuote ? QUOTE_AREAS : [] };

  // Documents for the customer, by the order they're on.
  let docs = [];
  if (show.documents) {
    const { library } = await import('./docs.js');
    const forCustomer = new Map((await library(env, { all: true })).filter((t) => t.audience === 'customer').map((t) => [t.id, t.name]));
    const { results } = await env.DB.prepare(`SELECT i.id, i.doc_type, i.version, i.finished_at, i.file_name, i.attachments, c.category_key, c.epic_key, c.summary, c.order_summary
      FROM doc_items i JOIN doc_categories c ON c.category_id = i.category_id WHERE i.version > 0 AND i.attachments IS NOT NULL AND c.category_key LIKE ? ORDER BY i.finished_at DESC`).bind(`${k}-%`).all();
    docs = results.filter((d) => d.category_key.startsWith(`${k}-`) && forCustomer.has(d.doc_type) && json(d.attachments, []).length).map((d) => ({
      id: d.id, name: forCustomer.get(d.doc_type), version: d.version, date: String(d.finished_at || '').slice(0, 10) || null, orderKey: d.epic_key || null, part: clean(d.summary),
      order: clean(d.order_summary), files: json(d.attachments, []).map((_, n) => ({ n, kind: n === 0 ? 'PDF' : 'Spreadsheet' })),
    }));
  }

  if (show.jobs || show.invoicing) {
    const { results: orders } = await env.DB.prepare(`SELECT issue_id, issue_key, summary, status, status_cat, created, done_at, updated, progress, non_admin, invoiced, paid
      FROM wip_orders WHERE project_key = ? AND gone = 0 AND customer_item = 0 AND entity IS NOT NULL AND (status_cat IS NOT 'done' OR done_at >= ?)
      ORDER BY CASE WHEN status_cat = 'done' THEN 1 ELSE 0 END, created DESC`).bind(k, daysAgo(120).slice(0, 10)).all();
    const items = [];
    for (const part of chunk(orders.map((o) => String(o.issue_id)), 90)) {
      const { results } = await env.DB.prepare(`SELECT issue_id, order_id, parent_id, level, issuetype, subtask, status, status_cat, summary, share, inv_date, created FROM wip_items WHERE order_id IN (${marks(part.length)})`).bind(...part).all();
      items.push(...results);
    }
    for (const o of orders) {
      const mine = items.filter((i) => String(i.order_id) === String(o.issue_id));
      const lvl2 = mine.filter((i) => i.level === 2);
      const done = (i) => i.status_cat === 'done' || lower(i.status) === 'complete';
      const parts = mine.filter((i) => i.level === 1 && /^category\s*-/i.test(i.issuetype || '')).map((c) => {
        const subs = lvl2.filter((x) => String(x.parent_id) === String(c.issue_id));
        const p = done(c) ? 100 : subs.length ? Math.round((subs.filter(done).length / subs.length) * 100) : 0;
        return { name: partName(c.issuetype), title: clean(c.summary), percent: p, state: p >= 100 ? 'Complete' : p > 0 ? 'In progress' : 'Not started' };
      });
      const milestones = mine.filter((i) => i.level === 1 && /\binvoice\b/i.test(i.issuetype || '') && !invoiceState(i).cancelled && !isTokenInvoice(i))
        .sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')))
        .map((i, n) => ({ name: clean(i.summary) || `Milestone ${n + 1}`, percent: pct(i.share), ...milestoneState(i), date: invoiceState(i).invoiced ? i.inv_date || null : null }));
      const doneOrder = o.status_cat === 'done';
      out.jobs.push({
        key: o.issue_key, title: clean(o.summary), stage: stageOf(o), done: doneOrder,
        percent: doneOrder ? 100 : pct(o.non_admin ?? o.progress) ?? 0, started: o.created || null, finished: doneOrder ? o.done_at : null, updated: o.updated || null,
        parts: show.jobs ? parts : [],
        invoicing: show.invoicing ? { milestones, invoiced: pct(o.invoiced) ?? 0, paid: pct(o.paid) ?? 0 } : null,
        documents: docs.filter((d) => d.orderKey === o.issue_key),
      });
    }
  }
  if (show.documents) {
    const onJobs = new Set(out.jobs.map((j) => j.key));
    out.documents = docs.filter((d) => !onJobs.has(d.orderKey));
  }
  for (const d of [...out.documents, ...out.jobs.flatMap((j) => j.documents)]) delete d.orderKey;

  if (show.pscs) {
    const types = PSC_TYPES.filter((t) => !ORDER_TYPES.includes(t));
    const { results } = await env.DB.prepare(`SELECT issue_key, summary, issuetype, status, done, created_at, updated_at, resolved_at FROM psc_items
      WHERE project_key = ? AND issuetype IN (${marks(types.length)}) AND (done = 0 OR resolved_at >= ?) ORDER BY done, updated_at DESC LIMIT 100`).bind(k, ...types, daysAgo(60)).all();
    out.pscs = results.filter((p) => !HIDDEN_STATUSES.includes(lower(p.status))).map((p) => ({
      key: p.issue_key, title: clean(p.summary), type: (PSC_CHOICES.find((c) => c.type === p.issuetype)?.label) || p.issuetype, status: p.status, open: !p.done,
      raised: p.created_at, updated: p.updated_at, resolved: p.resolved_at || null,
    }));
  }
  if (show.quotes) {
    const { results } = await env.DB.prepare('SELECT issue_key, summary, status, created_at, updated_at FROM jira_quotes WHERE project_key = ? AND done = 0 ORDER BY created_at DESC LIMIT 50').bind(k).all();
    out.quotes = results.map((q) => ({ key: q.issue_key, title: clean(q.summary), status: q.status, asked: q.created_at, updated: q.updated_at }));
  }
  if (show.contract) {
    const { results } = await env.DB.prepare('SELECT issue_key, status, tier, start_date, renewal_date, end_date FROM contracts WHERE project_key = ? ORDER BY start_date DESC').bind(k).all();
    const c = results.find((x) => ['in contract', 'requires renewal'].includes(lower(x.status)));
    if (c) out.contract = { tier: c.tier || null, start: c.start_date, renewal: c.renewal_date, end: c.end_date, renewalDue: lower(c.status) === 'requires renewal' };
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

// A visit, counted once per person every half hour.
export async function viewed(env, portal, request) {
  const visitor = await visitorOf(request);
  const seen = await env.DB.prepare("SELECT 1 FROM customer_portal_events WHERE project_key = ? AND kind = 'view' AND visitor = ? AND at >= ? LIMIT 1")
    .bind(portal.project_key, visitor, new Date(Date.now() - 30 * 60_000).toISOString()).first();
  if (seen) return false;
  await note(env, portal, 'view', request);
  await env.DB.prepare('UPDATE customer_portals SET last_seen_at = ?, views = views + 1 WHERE project_key = ?').bind(nowIso(), portal.project_key).run();
  return true;
}

// ---------- documents ----------

export async function document(env, portal, request, id, n = 0) {
  if (!sectionsOf(portal).documents) throw refuse('Not found.', 404);
  const d = await env.DB.prepare(`SELECT i.id, i.doc_type, i.version, i.file_name, i.attachments, c.category_key FROM doc_items i JOIN doc_categories c ON c.category_id = i.category_id WHERE i.id = ?`).bind(Number(id) || 0).first();
  if (!d || !d.category_key.startsWith(`${portal.project_key}-`)) throw refuse('Not found.', 404);
  const { library } = await import('./docs.js');
  const t = (await library(env, { all: true })).find((x) => x.id === d.doc_type);
  if (!t || t.audience !== 'customer') throw refuse('Not found.', 404);
  const att = json(d.attachments, [])[Number(n) || 0];
  if (!att) throw refuse('Not found.', 404);
  const res = await jiraFetch(env, `/rest/api/3/attachment/content/${encodeURIComponent(att)}`, { headers: { Accept: '*/*' } });
  if (!res.ok) throw refuse('That document can\'t be fetched just now. Try again shortly.', 502);
  const base = String(d.file_name || `${t.name}.pdf`).replace(/\.pdf$/i, '');
  const name = Number(n) ? `${base}.xlsx` : `${base}.pdf`;
  await note(env, portal, 'download', request, { detail: `${t.name} v${d.version}`, key: d.category_key });
  return new Response(res.body, { headers: {
    'content-type': Number(n) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf',
    'content-disposition': `attachment; filename="${name.replace(/[^\w .()-]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow',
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
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM customer_portal_events WHERE project_key = ? AND kind IN ('psc', 'quote') AND at >= ?").bind(portal.project_key, new Date(Date.now() - 3600_000).toISOString()).first();
  if ((r?.n || 0) >= 10) throw refuse('A lot has been sent from this page in the last hour. Try again later, or contact us directly.', 429);
}

export async function raisePsc(env, portal, request, form) {
  if (!sectionsOf(portal).raisePsc) throw refuse('Raising a PSC isn\'t open here.', 403);
  const get = (k) => form.get(k) ?? '';
  if (String(get('website'))) return { ok: true, key: null };
  await notTooMany(env, portal);
  const contact = contactFrom(get);
  const choice = PSC_CHOICES.find((c) => c.type === String(get('type')));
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
  try {
    const N = await import('./notify.js');
    const cust = await customerName(env, k);
    await N.fanOut(env, { tile: 'psc', kind: 'psc-portal', dedupe: `psc-portal:${key}`, subject: `${cust?.name || k} raised ${key} through their portal: ${summary}`,
      body: `${contact.name} (${contact.email}${contact.phone ? `, ${contact.phone}` : ''}) raised a ${choice.type} through the customer portal.\n\n${summary}${description ? `\n\n${description}` : ''}`,
      link: `#/psc?key=${key}`, ref: { key, customer: k } });
  } catch (err) { console.warn('Portal PSC notice:', err.message); }
  return { ok: true, key, pictureProblem: failed.length ? 'Some pictures didn\'t go through. Reply to our email with them if they matter.' : null };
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
  return status(env, viewer, k, origin);
}

// Which customers have a link, for the list.
export async function linked(env, viewer) {
  if (!canManage(viewer)) return {};
  const { results } = await env.DB.prepare('SELECT project_key, enabled, last_seen_at FROM customer_portals').all();
  return Object.fromEntries(results.map((r) => [r.project_key, { enabled: Boolean(r.enabled), lastSeen: r.last_seen_at }]));
}
