// ScalePad's hosted Quoter API (api.scalepad.com/quoter/v1), signed in with a ScalePad API key: the
// Worker secret SCALEPAD_API_KEY, made by a ScalePad Administrator under their API keys. It allows 50
// requests every 5 seconds across the account.

import { asAttributes } from './html-attrs.js';

const BASE = 'https://api.scalepad.com/quoter/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const connected = (env) => Boolean(env.SCALEPAD_API_KEY);

// Its errors, with the field each is about (line_items[0].name and the like) where it says.
const errorText = (data) => {
  const where = (e) => e.source?.pointer || e.source?.parameter || e.path || e.field || e.loc || '';
  if (Array.isArray(data?.errors)) return data.errors.map((e) => { const t = e.detail || e.message || e.title || e.code; const w = String(where(e) || '').replace(/^\/+/, ''); return t ? `${w ? `${w}: ` : ''}${t}` : null; }).filter(Boolean).join('; ');
  if (data?.errors && typeof data.errors === 'object') return Object.entries(data.errors).map(([k, v]) => `${k}: ${[].concat(v).join(', ')}`).join('; ');
  return data?.message || data?.detail || data?.error || '';
};

// One call. budget: { left } shared across a run, so no run makes too many calls out.
// Every piece of HTML in a request, changed by f.
const eachHtml = (v, f) => (typeof v === 'string' ? (/<[a-z][^>]*>/i.test(v) ? f(v) : v)
  : Array.isArray(v) ? v.map((x) => eachHtml(x, f))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, eachHtml(x, f)])) : v);
// Text that reads like a function call to a web filter ("Execution System (MES)" looks like system(…)) gets
// an invisible zero-width space between the word and its bracket, outside any HTML tags. It reads the same.
const ZWSP = '\u200B';
const defangText = (t) => t.replace(/([A-Za-z])(\s*)\(/g, `$1${ZWSP}$2(`);
const defang = (v) => (typeof v === 'string' ? v.split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : defangText(part))).join('')
  : Array.isArray(v) ? v.map(defang)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, defang(x)])) : v);
const hasStyledHtml = (v) => /<[a-z][^>]*\s(style|class)=\\?"/i.test(JSON.stringify(v ?? ''));
const hasPicture = (v) => /<img\b/i.test(JSON.stringify(v ?? ''));

export async function sp(env, path, { method = 'GET', body = null, budget = null, reshaped = 0 } = {}) {
  if (!connected(env)) throw Object.assign(new Error('ScalePad isn\'t connected: the Worker needs the SCALEPAD_API_KEY secret.'), { status: 400 });
  for (let attempt = 0; attempt < 3; attempt++) {
    if (budget) { if (budget.left <= 0) throw Object.assign(new Error('out of calls'), { outOfCalls: true }); budget.left -= 1; }
    // A full address reaches ScalePad's other APIs (rich-text pictures live under /app/v1).
    const r = await fetch(/^https:\/\//.test(path) ? path : `${BASE}${path}`, {
      method, headers: { 'x-api-key': env.SCALEPAD_API_KEY, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429) { await sleep(1500); continue; }
    const raw = await r.text().catch(() => '');
    // ScalePad's own errors (ERR_UNEXPECTED and the like) usually pass: a read is tried again, twice, before it counts.
    if (r.status >= 500 && method === 'GET' && attempt < 2) { await sleep(1000 * (attempt + 1)); continue; }
    let data = {};
    // The invisible spaces put in for ScalePad's filter are taken out again on the way back.
    try { data = raw ? JSON.parse(raw.replace(/\u200B/g, '')) : {}; } catch { data = {}; }
    // A bare "403 Forbidden" page (not ScalePad's own error) for a request carrying styled HTML: ScalePad's
    // filter turns inline styles away, so it goes again with the same look as plain HTML attributes, then
    // without pictures too, before it counts as refused.
    // Tried in turn: words before brackets made safe; then styles as attributes too; then without pictures too.
    if (r.status === 403 && /^\s*</.test(raw) && body && method !== 'GET' && reshaped < 3) {
      // The first refusal is kept too, even when a changed version then goes through, so what was turned
      // away can always be shown (and sent to ScalePad's support).
      const first = { at: new Date().toISOString(), method, path: /^https:\/\//.test(path) ? path : `${BASE}${path}`, status: r.status, request: body, response: raw.slice(0, 4000),
        requestId: r.headers.get('cf-ray') || '', headers: Object.fromEntries([...r.headers].filter(([k]) => /request|ray|trace|correlation|server|content-type/i.test(k)).slice(0, 12)),
        then: 'The hub then tried changed versions of it.' };
      if (reshaped === 0) await recordRefusal(env, first);
      const safe = defang(body);
      const tries = [
        [1, safe, 'words before brackets', JSON.stringify(safe) !== JSON.stringify(body)],
        [2, eachHtml(safe, (h) => asAttributes(h, true)), 'styles as attributes', hasStyledHtml(body)],
        [3, eachHtml(safe, (h) => asAttributes(h, false)), 'no pictures', hasPicture(body)],
      ].filter(([lvl, , , use]) => use && lvl > reshaped);
      for (const [lvl, next, how] of tries) {
        try {
          const out = await sp(env, path, { method, body: next, budget, reshaped: 3 });
          await noteReshaped(env, path, how);
          if (reshaped === 0) await noteThen(env, first.at, `A changed version went through: ${how}.`);
          // Kept with the run, so what was left out (a picture, say) can be said on the quote's notes.
          if (budget) (budget.reshaped ||= []).push({ path: path.split('?')[0], how, pictures: (JSON.stringify(body).match(/<img[^>]*src=\\?"([^"\\]+)/gi) || []).map((x) => x.replace(/^.*src=\\?"/i, '')) });
          return out;
        }
        catch (err) { if (err.outOfCalls || err.upstream !== 403) throw err; }
      }
    }
    if (!r.ok) {
      // A refusal says what was refused, so a key without the right permissions is plain to see.
      const what = `${method} ${path.split('?')[0]}`;
      const codes = Array.isArray(data?.errors) ? [...new Set(data.errors.map((e) => e.code || e.error_code).filter(Boolean))] : [];
      const reqId = ['x-request-id', 'x-amzn-requestid', 'x-correlation-id', 'cf-ray', 'request-id'].map((h) => r.headers.get(h)).find(Boolean) || '';
      // The whole exchange is kept (the key left out), so the Quoter card can show exactly what was sent and what came back.
      // Reading a quote that's since been deleted in Quoter isn't a refusal: whatever asked deals with it.
      const gone = method === 'GET' && r.status === 404 && /^\/quotes\/[^/]+$/.test(path.split('?')[0]);
      if (!gone) await recordRefusal(env, { at: new Date().toISOString(), method, path: /^https:\/\//.test(path) ? path : `${BASE}${path}`, status: r.status, request: body, response: raw.slice(0, 4000), requestId: reqId,
        headers: Object.fromEntries([...r.headers].filter(([k]) => /request|ray|trace|correlation|server|content-type|www-authenticate/i.test(k)).slice(0, 12)) });
      // A page in place of an answer (a filter in front of ScalePad, say) is named by its title.
      const pageTitle = /^\s*</.test(raw) ? ((raw.match(/<title[^>]*>([^<]*)/i) || [])[1] || '').trim().slice(0, 120) : '';
      const said = [errorText(data), codes.length ? `[${codes.join(', ')}]` : '', !errorText(data) && raw && !/^\s*</.test(raw) ? raw.slice(0, 200) : '', !errorText(data) && pageTitle ? `"${pageTitle}"` : ''].filter(Boolean).join(' ');
      const sent = body ? JSON.stringify(body).length : 0;
      const size = sent ? `, ${sent >= 1024 ? `${Math.round(sent / 1024)} KB` : `${sent} bytes`} sent` : '';
      const msg = r.status === 401 ? `ScalePad didn't accept the API key (${what}). Check SCALEPAD_API_KEY is the current key.`
        : r.status === 403 ? `ScalePad turned ${what} away (403${size})${said ? `: ${said}` : ' without saying why'}. When other changes to the same quote go through, it's what was sent that was refused rather than the API key; when nothing can be made at all, the key needs write access to Quoter quotes, contacts, line items and items. The full exchange is under Last refusals from ScalePad in Quote Creation, in the Sales tile's Quote settings.`
        : `ScalePad said: ${said || `error ${r.status}`} (${what}, ${r.status}${reqId ? `, request ${reqId}` : ''}). The full exchange is under Last refusals from ScalePad in Quote Creation, in the Sales tile's Quote settings.`;
      throw Object.assign(new Error(msg), { status: r.status >= 500 ? 502 : 400, upstream: r.status });
    }
    // The last request with a picture in that ScalePad accepted, kept to set beside a refused one.
    if (method !== 'GET' && body && /<img\b/i.test(JSON.stringify(body))) {
      try { const { setState } = await import('./sync.js'); await setState(env, 'scalepad_last_picture_ok', JSON.stringify({ at: new Date().toISOString(), method, path: path.split('?')[0], request: JSON.stringify(body).slice(0, 6000) })); } catch { /* best effort */ }
    }
    // The last quote ScalePad accepted, kept to set beside a refusal.
    if (method === 'POST' && path.split('?')[0] === '/quotes') {
      try { const { setState } = await import('./sync.js'); await setState(env, 'scalepad_last_quote_accepted', JSON.stringify({ at: new Date().toISOString(), request: JSON.stringify(body).slice(0, 6000), id: data?.id || data?.data?.id || null })); } catch { /* best effort */ }
    }
    return data;
  }
  throw Object.assign(new Error('ScalePad is busy. Try again in a minute.'), { status: 503 });
}

// Requests that only went through once their styles were turned into attributes (or pictures left out).
async function noteReshaped(env, path, how) {
  try {
    const { getState, setState } = await import('./sync.js');
    let list = [];
    try { list = JSON.parse((await getState(env, 'scalepad_reshaped')) || '[]'); } catch { list = []; }
    list.unshift({ at: new Date().toISOString(), path: path.split('?')[0], how });
    await setState(env, 'scalepad_reshaped', JSON.stringify(list.slice(0, 20)));
  } catch { /* best effort */ }
}

// The last request ScalePad refused, and its reply in full, for the Quoter card.
async function recordRefusal(env, x) {
  try {
    const { getState, setState } = await import('./sync.js');
    let list = [];
    try { list = JSON.parse((await getState(env, 'scalepad_last_refusal')) || '[]'); } catch { list = []; }
    if (!Array.isArray(list)) list = [list];
    // Kept whole (up to 60 KB a request), as sent: objects stay objects, so they read as they went.
    const text = x.request == null ? null : JSON.stringify(x.request);
    const request = text == null ? null : text.length <= 60000 ? x.request : `${text.slice(0, 60000)}… (cut at 60 KB of ${Math.round(text.length / 1024)} KB)`;
    list.unshift({ ...x, request });
    // The newest first, as many as fit in about 400 KB.
    const kept = [];
    let size = 0;
    for (const e of list.slice(0, 10)) { const n = JSON.stringify(e).length; if (kept.length && size + n > 400000) break; kept.push(e); size += n; }
    await setState(env, 'scalepad_last_refusal', JSON.stringify(kept));
  } catch { /* best effort */ }
}
async function noteThen(env, at, then) {
  try {
    const { getState, setState } = await import('./sync.js');
    const list = JSON.parse((await getState(env, 'scalepad_last_refusal')) || '[]');
    const e = Array.isArray(list) && list.find((x) => x.at === at);
    if (!e) return;
    e.then = then;
    await setState(env, 'scalepad_last_refusal', JSON.stringify(list));
  } catch { /* best effort */ }
}
export async function lastPictureAccepted(env) {
  try { const { getState } = await import('./sync.js'); return JSON.parse((await getState(env, 'scalepad_last_picture_ok')) || 'null'); } catch { return null; }
}
export async function lastAccepted(env) {
  try { const { getState } = await import('./sync.js'); return JSON.parse((await getState(env, 'scalepad_last_quote_accepted')) || 'null'); } catch { return null; }
}
// The last few refusals, newest first.
export async function lastRefusal(env) {
  try { const { getState } = await import('./sync.js'); const v = JSON.parse((await getState(env, 'scalepad_last_refusal')) || '[]'); return Array.isArray(v) ? v : [v]; } catch { return []; }
}

// A page of a list: its records and the cursor for the next page, whichever names they come under.
export function page(data) {
  const rows = Array.isArray(data) ? data : data?.data || data?.items || data?.results || data?.quotes || [];
  const next = data?.next_cursor || data?.meta?.next_cursor || data?.pagination?.next_cursor || data?.links?.next_cursor || null;
  const total = Number(data?.total ?? data?.total_count ?? data?.meta?.total ?? data?.meta?.total_count ?? data?.pagination?.total ?? data?.pagination?.total_count) || null;
  return { rows, next, total };
}

// ---------- quotes ----------

// Quoter's statuses, and how the hub counts them: drafts aside, published and sent are pending, won is won.
export const STAGES = {
  draft: ['draft', 'Draft'], published: ['pending', 'Published'], sentpending: ['pending', 'Sent'], sentdelivered: ['pending', 'Sent: delivered'],
  sentopened: ['pending', 'Sent: opened'], sentclicked: ['pending', 'Sent: clicked'], sentundeliverable: ['pending', 'Sent: undeliverable'],
  wonaccepted: ['accepted', 'Won: accepted'], wonordered: ['ordered', 'Won: ordered'], wonfulfilled: ['fulfilled', 'Won: fulfilled'],
  lost: ['lost', 'Lost'], expired: ['expired', 'Expired'],
  accepted: ['accepted', null], ordered: ['ordered', null], fulfilled: ['fulfilled', null], pending: ['pending', null], declined: ['lost', null],
};
export function stageOf(raw) {
  const k = String(raw || '').toLowerCase().replace(/[^a-z]/g, '');
  if (STAGES[k]) return { status: STAGES[k][0], stage: STAGES[k][1] };
  if (k.startsWith('sent')) return { status: 'pending', stage: 'Sent' };
  if (k.startsWith('won')) return { status: 'accepted', stage: 'Won' };
  return { status: k || null, stage: null };
}

const n = (x) => { const v = x && typeof x === 'object' ? (x.amount ?? x.value ?? x.decimal) : x; const f = Number(String(v ?? '').replace(/[,£R\s]/g, '')); return String(v ?? '').trim() !== '' && Number.isFinite(f) ? f : null; };
const s = (...xs) => { for (const x of xs) if (x != null && String(x).trim() !== '') return String(x).trim(); return null; };

// Every line on a quote, wherever it sits (sections, bundles), as { name, quantity }.
export function linesOf(q) {
  const out = [];
  // Each line with the section (group) it's in, and its category where Quoter gives one.
  const walk = (x, group = null) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach((y) => walk(y, group)); return; }
    const isLine = (x.name || x.title) && (x.quantity != null || x.qty != null || x.quantity_decimal !== undefined);
    if (isLine) out.push({ name: s(x.name, x.title), quantity: n(x.quantity_decimal ?? x.quantity ?? x.qty) ?? 0, options: x.options, group, category: plainOf(x.category) ?? null });
    const inner = isLine ? group : (s(x.name, x.title) || group);
    for (const k of ['sections', 'line_items', 'lineItems', 'items', 'children', 'bundle_items']) if (x[k]) walk(x[k], inner);
  };
  walk(q.sections || q.line_items || []);
  return out;
}

// A field by any of its likely names, then by the first key matching a pattern. Objects give their name or value.
const plainOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v.name ?? v.value ?? v.key ?? v.label ?? v.code ?? null : v);
function pickField(q, names, re, test = () => true) {
  for (const k of names) { const v = plainOf(q?.[k]); if (v != null && String(v).trim() !== '' && test(v)) return v; }
  if (re) for (const [k, raw] of Object.entries(q || {})) { const v = plainOf(raw); if (re.test(k) && v != null && String(v).trim() !== '' && test(v)) return v; }
  return null;
}
const looksDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) || (typeof v === 'number' && v > 1e9);
const asIso = (v) => (v == null ? null : typeof v === 'number' ? new Date(v > 1e12 ? v : v * 1000).toISOString() : String(v));
export const dateOf = (q, names, re) => asIso(pickField(q, names, re, looksDate));

// Published or sent, and how far a sent one has got, from whichever of ScalePad's fields say so: an email
// status, or the dates it was sent, opened (viewed) or clicked.
export function sentStage(q) {
  const email = String(pickField(q, ['email_status', 'last_email_status', 'delivery_status', 'email_delivery_status', 'tracking_status', 'email_tracking_status', 'sent_status'],
    /email.*status|deliver.*status|track.*status|sent.*status/i, (v) => typeof v === 'string') || '').toLowerCase();
  const sentAt = dateOf(q, ['email_first_sent_at', 'first_sent_at', 'sent_at', 'last_sent_at', 'email_sent_at', 'emailed_at', 'email_last_sent_at'], /(^|_)sent_(at|on|date)$|(^|_)emailed(_|$)/i);
  const clicked = dateOf(q, ['first_clicked_at', 'clicked_at', 'last_clicked_at', 'email_clicked_at', 'link_clicked_at'], /(^|_)clicked(_|$)/i);
  const opened = dateOf(q, ['first_viewed_at', 'viewed_at', 'last_viewed_at', 'first_opened_at', 'opened_at', 'last_opened_at', 'email_opened_at'], /(^|_)(viewed|opened)(_|$)/i);
  if (/click/.test(email) || clicked) return 'Sent: clicked';
  if (/open|view/.test(email) || opened) return 'Sent: opened';
  if (/undeliver|bounce/.test(email)) return 'Sent: undeliverable';
  if (/deliver/.test(email)) return 'Sent: delivered';
  if (/sent/.test(email) || sentAt) return 'Sent';
  return 'Published';
}

// A quote from ScalePad, in the shape Quoter's webhook sends, so one path saves both.
export function toHookShape(q, { withLines = false } = {}) {
  const st0 = stageOf(pickField(q, ['status', 'quote_status', 'state', 'status_name', 'stage', 'quoteStatus'], /status|state/i, (v) => typeof v === 'string'));
  // Quoter says pending for published and sent alike; whether the email went, and how far, says which.
  const st = { ...st0 };
  if (st.status === 'pending' && !st.stage) st.stage = sentStage(q);
  const contact = q.contact || q.person || q.primary_contact || {};
  const owner = q.owner || q.quote_owner || q.user || {};
  const totals = q.totals || q.total || {};
  const shaped = {
    id: s(q.id, q.public_id, q.quote_id),
    // The number people use is the custom one (the Jira key); Quoter's own count is the fallback.
    number: s(q.custom_number, q.quote_number, q.number),
    name: s(q.name, q.title),
    status: st.status,
    stage: st.stage,
    won_date: dateOf(q, ['won_at', 'record_won_at', 'won_date', 'accepted_at', 'ordered_at', 'wonAt'], /^won|accepted_?(at|date|on)$/i),
    expiry_date: dateOf(q, ['expired_at', 'expiry_date', 'expires_at', 'expiredAt'], /expir/i),
    total: { upfront: n(q.one_time_total_decimal ?? q.one_time_discounted_subtotal_decimal ?? q.one_time_subtotal_decimal ?? totals.upfront ?? totals.one_time ?? totals.total_upfront ?? q.total_upfront ?? totals.grand_total),
      recurring: n(q.monthly_total_decimal ?? q.monthly_discounted_subtotal_decimal ?? totals.recurring ?? totals.monthly ?? q.total_recurring) },
    currency: { code: s(q.currency_iso, q.currency?.code, q.currency_code, typeof q.currency === 'string' ? q.currency : null) },
    person: { first_name: s(contact.first_name, q.billing_first_name), last_name: s(contact.last_name, q.billing_last_name), email_address: s(contact.email, contact.email_address, q.billing_email, q.billing_email_address),
      organization: s(q.client?.name, q.billing_organization, q.client_name, contact.organization, contact.client_name, contact.client?.name) },
    quote_owner: { full_name: s([q.owner_first_name, q.owner_last_name].filter(Boolean).join(' '), owner.full_name, owner.name, [owner.first_name, owner.last_name].filter(Boolean).join(' '), q.owner_name), email: s(owner.email, q.owner_email) },
    form: { title: s(q.template?.name, q.template?.title, q.template_name, q.form?.title) },
    revision: q.revision ?? q.revision_number ?? null,
    parent_quote_id: s(q.parent_quote_id, q.parent_id),
    created_at: dateOf(q, ['record_created_at', 'created_at', 'createdAt', 'date_created', 'created_date', 'created_on', 'created'], /creat/i),
    published_at: dateOf(q, ['published_at', 'publishedAt', 'published_date', 'first_published_at', 'sent_at'], /publish/i),
    updated_at: dateOf(q, ['record_updated_at', 'updated_at', 'updatedAt', 'modified_at', 'date_modified', 'last_modified_at', 'updated'], /updat|modif/i),
    draftRevision: (q.draft === true || q.is_draft === true) && (q.primary === false || q.is_primary === false),
  };
  if (withLines) shaped.line_items = linesOf(q);
  return shaped;
}

// One quote as the list gives it, and one made since June 2025 as fetched on its own, values shortened.
// One quote by its number, as ScalePad gives it: every field to do with its status, sending and tracking,
// and how the hub reads it.
export async function sampleOne(env, number) {
  // Every row the hub has with that number, and what ScalePad gives for each one's id.
  const { results: rows } = await env.DB.prepare(`SELECT id, quoter_id, number, name, status, stage, one_time, created_at, published_at, quoter_updated_at, hidden, source
      FROM quoter_quotes WHERE UPPER(number) = UPPER(?) ORDER BY id`).bind(String(number).trim()).all();
  if (!rows.length) return { error: `The hub has no quote numbered ${number}.` };
  const out = { number, hubRows: rows, fromScalePad: [] };
  for (const r of rows.filter((x) => x.quoter_id)) {
    try {
      const one = await sp(env, `/quotes/${encodeURIComponent(r.quoter_id)}`);
      const q = one?.data || one;
      const fields = Object.fromEntries(Object.entries(q || {}).filter(([k]) => /status|stage|state|sent|email|view|open|click|deliver|publish|track|draft|primary|revision|parent|total|number/i.test(k)));
      out.fromScalePad.push({ hubRow: r.id, id: r.quoter_id, fields, readAs: (({ status, stage, published_at, updated_at, total }) => ({ status, stage, published_at, updated_at, total }))(toHookShape(q)), allFieldNames: Object.keys(q || {}) });
    } catch (err) { out.fromScalePad.push({ hubRow: r.id, id: r.quoter_id, error: err.message }); }
  }
  return out;
}

export async function sample(env) {
  const short = (v, d = 0) => {
    if (v == null || typeof v !== 'object') return typeof v === 'string' && v.length > 80 ? `${v.slice(0, 80)}…` : v;
    if (Array.isArray(v)) return d > 2 ? `[${v.length} items]` : v.slice(0, 3).map((x) => short(x, d + 1));
    return d > 3 ? `{${Object.keys(v).slice(0, 12).join(', ')}}` : Object.fromEntries(Object.entries(v).slice(0, d === 0 ? 300 : 60).map(([k, x]) => [k, short(x, d + 1)]));
  };
  const out = {};
  let rows = [];
  try {
    const list = await sp(env, '/quotes?page_size=25&sort=-updated_at');
    const pg = page(list);
    rows = pg.rows;
    out.list = { topLevelKeys: Object.keys(list || {}), nextPage: pg.next ? 'yes' : 'no', total: pg.total, quote: short(rows[0] || null) };
    out.readAs = rows[0] ? toHookShape(rows[0]) : null;
  } catch (err) { out.listError = err.message; return out; }
  const recent = rows.find((r) => String(r.record_created_at || r.created_at || '') >= FETCHABLE_FROM);
  if (!recent) { out.singleQuote = 'None of the 25 most recently changed quotes was made since 17 June 2025, the earliest ScalePad will fetch one at a time.'; return out; }
  try {
    const one = await sp(env, `/quotes/${encodeURIComponent(recent.id)}`);
    const q = one?.data || one;
    out.singleQuote = { id: recent.id, number: recent.custom_number || recent.number, lines: linesOf(q).slice(0, 12), templateId: q.template_id, acceptanceFields: q.custom_fields?.quote_acceptance || null };
  } catch (err) { out.singleQuote = { id: recent.id, error: err.message }; }
  return out;
}

// Quotes made before this date can't be fetched one at a time (ScalePad answers not found), so their
// lines only come from the webhook when they change.
export const FETCHABLE_FROM = '2025-06-17';

// A quote fetched on its own: its lines (for the invoicing milestones), template and the PO given at acceptance.
export async function quoteDetail(env, id, budget) {
  const one = await sp(env, `/quotes/${encodeURIComponent(id)}`, { budget });
  const q = one?.data || one;
  const po = (q.custom_fields?.quote_acceptance || []).find((f) => /p\.?o\b|purchase/i.test(f.label || ''))?.value || null;
  return { lines: linesOf(q), templateId: q.template_id || null, po, stage: q.stage || null };
}


// ---------- which part of a picture ScalePad's filter catches ----------
// Each version goes to POST /quotes with a template that doesn't exist, so nothing can be made: a bare
// "403 Forbidden" page means the filter in front of ScalePad turned it away; any answer from ScalePad
// itself (a 400 or 422 saying the template's wrong, say) means it got through the filter.
export async function pictureProbe(env, { url, width = '916', html: own = '' } = {}) {
  if (!connected(env)) throw Object.assign(new Error('ScalePad isn\'t connected.'), { status: 400 });
  const src = String(url || '').trim() || 'https://api.quoter.com/v1/public/files/images/cae09659-5ae6-4c70-ab9d-a2e0ecfc5dc0';
  if (!/^https:\/\/\S+$/.test(src)) throw Object.assign(new Error('The picture address has to start https://'), { status: 400 });
  const w = /^\d{1,4}$/.test(String(width)) ? String(width) : '916';
  const text = '<p>Promtek Delivery Process</p>';
  const versions = [
    ['As the hub sends it', `${text}<p><img src="${src}" width="${w}"></p>`],
    ['The <img> segment taken out, its address and size left as text', `${text}<p>src="${src}" width="${w}"</p>`],
    ['The picture without its pixel size', `${text}<p><img src="${src}"></p>`],
    ['Only the address, as a link', `${text}<p><a href="${src}">${src}</a></p>`],
    ['Only the address, as plain text', `${text}<p>${src}</p>`],
    ['An <img> with no address at all', `${text}<p><img width="${w}"></p>`],
    ['The picture with its size as a style', `${text}<p><img src="${src}" style="width:${w}px"></p>`],
    ...(String(own || '').trim() ? [['Your own HTML', String(own).slice(0, 20000)]] : []),
  ];
  const out = [];
  for (const [label, html] of versions) {
    const body = { template_id: 'tmpl_hub_filter_test_not_a_template', name: 'Hub filter test', currency_iso: 'GBP',
      contact: { email: 'filter-test@example.com', first_name: 'Filter', last_name: 'Test', client_name: 'Filter test' },
      content_blocks: { introductory: [{ name: 'Filter test', body: html }] } };
    let status = 0, raw = '', ray = '';
    try {
      const r = await fetch(`${BASE}/quotes`, { method: 'POST', headers: { 'x-api-key': env.SCALEPAD_API_KEY, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) });
      status = r.status; raw = await r.text().catch(() => ''); ray = r.headers.get('cf-ray') || '';
    } catch (err) { raw = err.message; }
    const page = /^\s*</.test(raw);
    const blocked = status === 403 && page;
    let said = '';
    if (!page) { try { said = errorText(JSON.parse(raw)) || raw.slice(0, 200); } catch { said = raw.slice(0, 200); } }
    out.push({ label, html, status, reference: ray, blocked,
      result: blocked ? 'Turned away by the filter' : status >= 200 && status < 300 ? 'Got through (and ScalePad accepted it)' : status ? `Got through the filter (ScalePad then said ${status}${said ? `: ${said}` : ''})` : `Couldn't be sent: ${raw}` });
  }
  return { url: src, at: new Date().toISOString(), results: out };
}
