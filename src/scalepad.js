// ScalePad's hosted Quoter API (api.scalepad.com/quoter/v1), signed in with a ScalePad API key: the
// Worker secret SCALEPAD_API_KEY, made by a ScalePad Administrator under their API keys. It allows 50
// requests every 5 seconds across the account.

const BASE = 'https://api.scalepad.com/quoter/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const connected = (env) => Boolean(env.SCALEPAD_API_KEY);

const errorText = (data) => (Array.isArray(data?.errors) ? data.errors.map((e) => e.detail || e.title || e.code).filter(Boolean).join('; ') : data?.message || data?.error || '');

// One call. budget: { left } shared across a run, so no run makes too many calls out.
export async function sp(env, path, { method = 'GET', body = null, budget = null } = {}) {
  if (!connected(env)) throw Object.assign(new Error('ScalePad isn\'t connected: the Worker needs the SCALEPAD_API_KEY secret.'), { status: 400 });
  for (let attempt = 0; attempt < 3; attempt++) {
    if (budget) { if (budget.left <= 0) throw Object.assign(new Error('out of calls'), { outOfCalls: true }); budget.left -= 1; }
    const r = await fetch(`${BASE}${path}`, {
      method, headers: { 'x-api-key': env.SCALEPAD_API_KEY, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429) { await sleep(1500); continue; }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(`ScalePad said: ${errorText(data) || `error ${r.status}`}`), { status: r.status >= 500 ? 502 : 400, upstream: r.status });
    return data;
  }
  throw Object.assign(new Error('ScalePad is busy. Try again in a minute.'), { status: 503 });
}

// A page of a list: its records and the cursor for the next page, whichever names they come under.
export function page(data) {
  const rows = Array.isArray(data) ? data : data?.data || data?.items || data?.results || data?.quotes || [];
  const next = data?.next_cursor || data?.meta?.next_cursor || data?.pagination?.next_cursor || data?.links?.next_cursor || null;
  return { rows, next };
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
  const walk = (x) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if ((x.name || x.title) && (x.quantity != null || x.qty != null)) out.push({ name: s(x.name, x.title), quantity: n(x.quantity ?? x.qty) ?? 0, options: x.options });
    for (const k of ['sections', 'line_items', 'lineItems', 'items', 'children', 'bundle_items']) if (x[k]) walk(x[k]);
  };
  walk(q.sections || q.line_items || []);
  return out;
}

// A quote from ScalePad, in the shape Quoter's webhook sends, so one path saves both.
export function toHookShape(q, { withLines = false } = {}) {
  const st = stageOf(q.status ?? q.state);
  const contact = q.contact || q.person || q.primary_contact || {};
  const owner = q.owner || q.quote_owner || q.user || {};
  const totals = q.totals || q.total || {};
  const shaped = {
    id: s(q.id, q.public_id, q.quote_id),
    number: s(q.quote_number, q.number, q.custom_number),
    name: s(q.name, q.title),
    status: st.status,
    stage: st.stage,
    won_date: s(q.won_at, q.won_date, q.accepted_at, q.ordered_at),
    expiry_date: s(q.expired_at, q.expiry_date, q.expires_at),
    total: { upfront: n(totals.upfront ?? totals.one_time ?? totals.total_upfront ?? q.total_upfront ?? totals.grand_total), recurring: n(totals.recurring ?? totals.monthly ?? q.total_recurring) },
    currency: { code: s(q.currency_iso, q.currency?.code, q.currency_code, typeof q.currency === 'string' ? q.currency : null) },
    person: { first_name: s(contact.first_name), last_name: s(contact.last_name), email_address: s(contact.email, contact.email_address),
      organization: s(q.client?.name, q.client_name, contact.organization, contact.client_name, contact.client?.name) },
    quote_owner: { full_name: s(owner.full_name, owner.name, [owner.first_name, owner.last_name].filter(Boolean).join(' ')), email: s(owner.email) },
    form: { title: s(q.template?.name, q.template?.title, q.template_name, q.form?.title) },
    revision: q.revision ?? q.revision_number ?? null,
    parent_quote_id: s(q.parent_quote_id, q.parent_id),
    created_at: s(q.created_at), published_at: s(q.published_at), updated_at: s(q.updated_at, q.modified_at),
    draftRevision: q.draft === true && q.primary === false,
  };
  if (withLines) shaped.line_items = linesOf(q);
  return shaped;
}
