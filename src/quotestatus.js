// Quote status: every quote in Quoter, its status and totals as Quoter reports them, and what sales
// add (expected month, milestones, feedback, comments), with a log of every change.
//
// Quoter sends each quote to the hub whenever it's created or updated (a webhook set up in Quoter's
// Settings → Integrations → Webhooks, "Applies To: Quotes", JSON). Each delivery is a form with
// `hash`, `timestamp` and `data`; the hash is md5(hash key + timestamp + data), and the hash key is
// the QUOTER_WEBHOOK_KEY secret here. Deliveries that don't match it are refused.


export const WON = ['accepted', 'ordered', 'won', 'fulfilled'];
const MAX_AGE = 15 * 60;      // seconds a delivery's timestamp can be behind
const EDITABLE = {
  expected_month: 'Expected order acceptance month', milestones: 'Milestone allocation', milestone1: 'Milestone 1 expected date',
  milestone2: 'Milestone 2 expected date', milestone3: 'Milestone 3 expected date', confidence: 'Confidence of order acceptance',
  lost_feedback: 'If lost, feedback from the customer', comments: 'Comments',
};
const TRACKED = { status: 'Quoter status', one_time: 'One-time total', monthly: 'Monthly total', name: 'Quote name', won_date: 'Won date', owner_name: 'Quoted by', customer: 'Customer', number: 'Quote number' };

// ---------- MD5 (Quoter's hash) ----------
export function md5(text) {
  const bytes = new TextEncoder().encode(String(text));
  const n = ((bytes.length + 8) >>> 6) + 1;
  const w = new Uint32Array(n * 16);
  for (let i = 0; i < bytes.length; i++) w[i >> 2] |= bytes[i] << ((i % 4) * 8);
  w[bytes.length >> 2] |= 0x80 << ((bytes.length % 4) * 8);
  w[n * 16 - 2] = (bytes.length * 8) >>> 0;
  w[n * 16 - 1] = Math.floor((bytes.length * 8) / 0x100000000);
  const K = new Uint32Array(64).map((_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000));
  const R = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let o = 0; o < w.length; o += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const t = d; d = c; c = b;
      const x = (a + f + K[i] + w[o + g]) >>> 0;
      const s = R[(i >> 4) * 4 + (i % 4)];
      b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0;
      a = t;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((s) => ((v >>> s) & 0xff).toString(16).padStart(2, '0')).join('')).join('');
}

// ---------- the webhook ----------

const num = (v) => { if (v === '' || v == null) return null; const x = Number(String(v).replace(/[£R$,\s]/g, '')); return Number.isFinite(x) ? x : null; };
const clean = (s) => (s == null ? null : String(s).replace(/\s+/g, ' ').trim() || null);
const day = (v) => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); };

async function logHook(env, ok, detail, quoterId = null) {
  await env.DB.prepare('INSERT INTO quoter_hooks (at, ok, detail, quoter_id) VALUES (?, ?, ?, ?)').bind(new Date().toISOString(), ok ? 1 : 0, String(detail).slice(0, 300), quoterId).run().catch(() => null);
  await env.DB.prepare('DELETE FROM quoter_hooks WHERE id NOT IN (SELECT id FROM quoter_hooks ORDER BY id DESC LIMIT 200)').run().catch(() => null);
}

// Quoter's POST. Answers quickly; Quoter only needs to hear it arrived.
export async function webhook(request, env, ctx = null) {
  if (request.method !== 'POST') return new Response('Quoter sends quotes here.', { status: 405 });
  if (!env.QUOTER_WEBHOOK_KEY) { await logHook(env, false, 'The hash key secret (QUOTER_WEBHOOK_KEY) isn\'t set in the hub'); return new Response('Not set up', { status: 503 }); }
  let form;
  try {
    const type = request.headers.get('content-type') || '';
    form = type.includes('json') ? await request.json() : Object.fromEntries((await request.formData()).entries());
  } catch { await logHook(env, false, 'Couldn\'t read the delivery'); return new Response('Bad request', { status: 400 }); }
  const { hash, timestamp, data } = form;
  if (!hash || !timestamp || typeof data !== 'string') { await logHook(env, false, 'The delivery had no hash, timestamp or data'); return new Response('Bad request', { status: 400 }); }
  if (md5(`${env.QUOTER_WEBHOOK_KEY}${timestamp}${data}`) !== String(hash).toLowerCase()) {
    await logHook(env, false, 'The hash didn\'t match: check the hash key in Quoter matches QUOTER_WEBHOOK_KEY');
    return new Response('Forbidden', { status: 403 });
  }
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE) { await logHook(env, false, 'The delivery was too old'); return new Response('Too old', { status: 403 }); }
  let q;
  try { q = JSON.parse(data); } catch { await logHook(env, false, 'The data wasn\'t JSON: choose JSON as the webhook\'s format in Quoter'); return new Response('Send JSON', { status: 400 }); }
  if (Array.isArray(q)) q = q[0];
  if (!q || q.id == null || !('status' in q) || !('total' in q)) { await logHook(env, true, 'Not a quote, so nothing to do'); return new Response('OK'); }
  try {
    const r = await saveFromQuoter(env, q);
    await logHook(env, true, `${r.created ? 'New quote' : r.changed.length ? `Changed ${r.changed.join(', ')}` : 'No change'}: ${q.number || q.name || q.id}`, String(q.id));
    // A service contract quote: tied to its draft, and set up in Jira once it's accepted.
    try {
      const CS = await import('./contractsetup.js');
      const c = await CS.fromQuoter(env, q);
      if (c?.queued && !c.already) {
        await logHook(env, true, `Accepted service contract: setting it up in Jira (${q.number || q.id})`, String(q.id));
        const work = CS.runSetup(env, c.setup).catch((err) => console.error('Contract set-up:', err));
        if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
      } else if (c?.setup && !c.queued && !c.already) {
        await logHook(env, true, `Accepted service contract waiting for its customer to be chosen (${q.number || q.id})`, String(q.id));
      }
    } catch (err) {
      console.error('Contract from Quoter:', err);
      await logHook(env, false, `Accepted service contract couldn't be queued: ${err.message}`, String(q.id));
    }
  } catch (err) {
    console.error('Quoter webhook:', err);
    await logHook(env, false, `Couldn't save it: ${err.message}`, String(q.id));
    return new Response('Error', { status: 500 });
  }
  return new Response('OK');
}

// A quote as Quoter sent it, saved over what's here. A quote first loaded from the spreadsheet is
// matched by its number until Quoter has sent it.
export async function saveFromQuoter(env, q) {
  const now = new Date().toISOString();
  const owner = q.quote_owner || {};
  const person = q.person || {};
  const v = {
    quoter_id: String(q.id), number: clean(q.number), name: clean(q.name), customer: clean(person.organization) || clean(`${person.first_name || ''} ${person.last_name || ''}`),
    owner_name: clean(owner.full_name) || clean(`${owner.first_name || ''} ${owner.last_name || ''}`), owner_email: clean(owner.email),
    status: clean(q.status)?.toLowerCase() || null, won_date: day(q.won_date), one_time: num(q.total?.upfront), monthly: num(q.total?.recurring),
    currency: clean(q.currency?.code)?.toUpperCase() || null, revision: q.revision == null ? null : Number(q.revision) || null, parent_quoter_id: q.parent_quote_id == null ? null : String(q.parent_quote_id),
    expiry_date: day(q.expiry_date), contact_name: clean(`${person.first_name || ''} ${person.last_name || ''}`), contact_email: clean(person.email_address),
  };
  let row = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE quoter_id = ?').bind(v.quoter_id).first();
  if (!row && v.number) {
    // One number (the Jira key) can cover several quotes, so the one with the same name and total is
    // taken, then the same name, then the only one with that number.
    const { results: same } = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE quoter_id IS NULL AND UPPER(number) = UPPER(?) ORDER BY id').bind(v.number).all();
    const named = same.filter((x) => String(x.name || '').toLowerCase() === String(v.name || '').toLowerCase());
    row = named.find((x) => v.one_time != null && x.one_time != null && Math.abs(x.one_time - v.one_time) < 0.01) || (named.length === 1 ? named[0] : null) || (same.length === 1 ? same[0] : null);
  }
  if (!row) {
    const r = await env.DB.prepare(`INSERT INTO quoter_quotes (quoter_id, number, name, customer, owner_name, owner_email, status, won_date, one_time, monthly, currency, revision, parent_quoter_id, expiry_date,
        contact_name, contact_email, created_at, published_at, quoter_updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quoter')`)
      .bind(v.quoter_id, v.number, v.name, v.customer, v.owner_name, v.owner_email, v.status, v.won_date, v.one_time, v.monthly, v.currency, v.revision, v.parent_quoter_id, v.expiry_date,
        v.contact_name, v.contact_email, now, v.status && v.status !== 'draft' ? now : null, now).run();
    await addLog(env, r.meta.last_row_id, [{ field: 'Quote', before: null, after: `Created in Quoter${v.status ? ` (${v.status})` : ''}` }], { name: 'Quoter' });
    return { created: true, changed: [] };
  }
  const changes = [];
  for (const [k, label] of Object.entries(TRACKED)) {
    const before = row[k] ?? null, after = v[k] ?? null;
    const same = typeof after === 'number' && before != null ? Math.abs(Number(before) - after) < 0.005 : String(before ?? '') === String(after ?? '');
    if (!same && !(after == null && k !== 'won_date' && k !== 'status')) changes.push({ field: label, before: before == null ? null : String(before), after: after == null ? null : String(after) });
  }
  const keep = (k) => (v[k] == null && !['won_date'].includes(k) ? row[k] : v[k]);
  await env.DB.prepare(`UPDATE quoter_quotes SET quoter_id = ?, number = ?, name = ?, customer = ?, owner_name = ?, owner_email = ?, status = ?, won_date = ?, one_time = ?, monthly = ?, currency = COALESCE(?, currency),
      revision = ?, parent_quoter_id = ?, expiry_date = ?, contact_name = COALESCE(?, contact_name), contact_email = COALESCE(?, contact_email),
      published_at = COALESCE(published_at, ?), quoter_updated_at = ? WHERE id = ?`)
    .bind(v.quoter_id, keep('number'), keep('name'), keep('customer'), keep('owner_name'), keep('owner_email'), keep('status'), v.won_date, keep('one_time'), keep('monthly'), v.currency,
      v.revision, v.parent_quoter_id, v.expiry_date, v.contact_name, v.contact_email, v.status && v.status !== 'draft' ? now : null, now, row.id).run();
  if (changes.length) await addLog(env, row.id, changes, { name: 'Quoter' });
  return { created: false, changed: changes.map((c) => c.field) };
}

async function addLog(env, rowId, changes, by, comment = null) {
  const at = new Date().toISOString();
  const stmts = changes.map((c) => env.DB.prepare('INSERT INTO quoter_quote_log (quote_row, at, field, before, after, by_name, by_email, comment) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(rowId, at, c.field, c.before, c.after, by.name || null, by.email || null, comment));
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}

// ---------- the Sales tile ----------

const mustSee = (viewer) => { if (!viewer.can?.quotes && !viewer.isAdmin) throw Object.assign(new Error('Quote status is for the sales team, team leads and management.'), { status: 403 }); };
const countryOf = (r) => (r.currency === 'ZAR' ? 'sa' : 'uk');

// Who can correct a quote's own details and remove quotes: admins, and admins of the Sales tile.
export const canManage = (viewer) => Boolean(viewer?.isAdmin || viewer?.tileAdmin?.includes('sales'));

// How far a status is along: of quotes sharing a number, the furthest along is the one that counts.
const RANK = (st) => (WON.includes(st) ? 3 : st === 'pending' ? 2 : st === 'draft' ? 0 : 1);
export const STALE_MONTHS = 2;
const dayOf = (v) => String(v || '').slice(0, 10);

// Adds to each quote: when it was last updated (by Quoter, or in the hub), whether a pending one has gone
// two months or more without one (stale), and, where quotes share the same number, which one counts.
export async function annotate(env, rows, today = new Date().toISOString().slice(0, 10)) {
  const { results: logs } = await env.DB.prepare("SELECT quote_row, MAX(at) AS at FROM quoter_quote_log WHERE field != 'Shown' GROUP BY quote_row").all().catch(() => ({ results: [] }));
  const touched = new Map(logs.map((l) => [l.quote_row, dayOf(l.at)]));
  const cutoff = (() => { const [y, m, d] = today.split('-').map(Number); const t = y * 12 + (m - 1) - STALE_MONTHS; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`; })();
  for (const r of rows) {
    r.last_update = [dayOf(r.quoter_updated_at), dayOf(r.published_at), dayOf(r.created_at), touched.get(r.id) || ''].filter(Boolean).sort().pop() || null;
    r.stale = r.status === 'pending' && Boolean(r.last_update) && r.last_update <= cutoff;
  }
  const groups = new Map();
  for (const r of rows) {
    if (r.hidden) continue;
    const n = String(r.number || '').trim().toUpperCase();
    if (!n) continue;
    if (!groups.has(n)) groups.set(n, []);
    groups.get(n).push(r);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => RANK(b.status) - RANK(a.status) || String(b.last_update || '').localeCompare(String(a.last_update || '')) || b.id - a.id);
    for (const r of g.slice(1)) r.dup_of = g[0].id;
    g[0].dups = g.slice(1).map((r) => ({ id: r.id, status: r.status, name: r.name, one_time: r.one_time, created: dayOf(r.published_at || r.created_at) }));
  }
  return rows;
}

export async function list(env, viewer) {
  mustSee(viewer);
  const manage = canManage(viewer);
  const { results } = await env.DB.prepare(`SELECT * FROM quoter_quotes ${manage ? '' : 'WHERE hidden = 0'} ORDER BY COALESCE(published_at, created_at) DESC, id DESC`).all();
  await annotate(env, results);
  // Quotes built or started in the hub, to link through to.
  const { results: hub } = await env.DB.prepare('SELECT id, quote_key, quoter_id FROM quotes WHERE quote_key IS NOT NULL OR quoter_id IS NOT NULL').all().catch(() => ({ results: [] }));
  const byQuoter = new Map(hub.filter((h) => h.quoter_id).map((h) => [String(h.quoter_id), h.id]));
  const byKey = new Map(hub.filter((h) => h.quote_key).map((h) => [h.quote_key.toUpperCase(), h.id]));
  const rows = results.map((r) => ({
    ...r, country: countryOf(r),
    hubQuote: byQuoter.get(String(r.quoter_id)) || byKey.get(String(r.number || '').toUpperCase().replace(/\s*V\d+$/i, '')) || null,
  }));
  const out = { rows, canImport: Boolean(viewer.isAdmin), canManage: manage, staleMonths: STALE_MONTHS };
  if (viewer.isAdmin) out.hook = await hookStatus(env);
  return out;
}

export async function hookStatus(env) {
  const { results } = await env.DB.prepare('SELECT at, ok, detail FROM quoter_hooks ORDER BY id DESC LIMIT 8').all().catch(() => ({ results: [] }));
  return { keySet: Boolean(env.QUOTER_WEBHOOK_KEY), recent: results };
}

export async function history(env, viewer, id) {
  mustSee(viewer);
  const { results } = await env.DB.prepare('SELECT at, field, before, after, by_name, comment FROM quoter_quote_log WHERE quote_row = ? ORDER BY id DESC LIMIT 100').bind(Number(id)).all();
  return { log: results };
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// A quote's own details, for correcting quotes carried over from the spreadsheet. Quoter's next update
// to a quote it knows about still wins.
const CORE = { number: 'Quote number', customer: 'Customer', name: 'Quote name', owner_name: 'Quoted by', status: 'Quoter status', one_time: 'One-time total',
  monthly: 'Monthly total', published_at: 'Created', won_date: 'Won date' };
export const STATUSES = ['pending', 'accepted', 'ordered', 'fulfilled', 'lost', 'expired', 'declined', 'draft'];

export async function edit(env, viewer, input) {
  mustSee(viewer);
  const row = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE id = ?').bind(Number(input.id)).first();
  if (!row) throw new Error('That quote isn\'t here any more.');
  const field = String(input.field || '');
  if (CORE[field]) return editCore(env, viewer, row, field, input);
  if (!EDITABLE[field]) throw new Error('That can\'t be changed here.');
  let value = input.value === '' || input.value == null ? null : input.value;
  if (value != null) {
    if (field === 'expected_month' && !MONTH.test(String(value))) throw new Error('Choose a month.');
    if (/^milestone\d$/.test(field) && !DATE.test(String(value))) throw new Error('Choose a date.');
    if (field === 'confidence') { const x = Number(value); if (!Number.isFinite(x) || x < 0 || x > 100) throw new Error('Confidence is a percentage from 0 to 100.'); value = x / 100; }
    if (['milestones', 'lost_feedback', 'comments'].includes(field)) value = String(value).slice(0, field === 'milestones' ? 60 : 4000);
  }
  const before = row[field];
  if (String(before ?? '') === String(value ?? '')) return { ok: true, row: { ...row, country: countryOf(row) } };
  await env.DB.prepare(`UPDATE quoter_quotes SET ${field} = ? WHERE id = ?`).bind(value, row.id).run();
  const show = (x) => (x == null ? null : field === 'confidence' ? `${Math.round(Number(x) * 1000) / 10}%` : String(x));
  await addLog(env, row.id, [{ field: EDITABLE[field], before: show(before), after: show(value) }], { name: viewer.employee?.name || viewer.email, email: viewer.email }, input.comment ? String(input.comment).slice(0, 500) : null);
  const now = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE id = ?').bind(row.id).first();
  return { ok: true, row: { ...now, country: countryOf(now) } };
}

async function editCore(env, viewer, row, field, input) {
  if (!canManage(viewer)) throw Object.assign(new Error('Only admins of the Sales tile can change a quote\'s own details.'), { status: 403 });
  let value = input.value === '' || input.value == null ? null : String(input.value).trim();
  if (value != null) {
    if (['one_time', 'monthly'].includes(field)) { const x = Number(value.replace(/[£R,\s]/g, '')); if (!Number.isFinite(x) || x < 0) throw new Error('Type an amount.'); value = Math.round(x * 100) / 100; }
    if (['published_at', 'won_date'].includes(field) && !DATE.test(value)) throw new Error('Choose a date.');
    if (field === 'status') { value = value.toLowerCase(); if (!STATUSES.includes(value)) throw new Error('Choose a status.'); }
    if (['number', 'customer', 'name', 'owner_name'].includes(field)) value = value.slice(0, field === 'name' ? 300 : 120);
  }
  if (['status', 'published_at', 'customer'].includes(field) && value == null) throw new Error(`${CORE[field]} can't be blank.`);
  const before = row[field];
  if (String(before ?? '') === String(value ?? '')) return { ok: true, row: { ...row, country: countryOf(row) } };
  const extra = field === 'published_at' ? ', created_at = ?' : '';
  await env.DB.prepare(`UPDATE quoter_quotes SET ${field} = ?${extra} WHERE id = ?`).bind(...(extra ? [value, value] : [value]), row.id).run();
  await addLog(env, row.id, [{ field: CORE[field], before: before == null ? null : String(before), after: value == null ? null : String(value) }], { name: viewer.employee?.name || viewer.email, email: viewer.email });
  const now = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE id = ?').bind(row.id).first();
  return { ok: true, row: { ...now, country: countryOf(now) } };
}

// Removed quotes (tests, carry-overs from the spreadsheet) leave the lists and figures; they can be brought back.
export async function hide(env, viewer, input) {
  mustSee(viewer);
  if (!canManage(viewer)) throw Object.assign(new Error('Only admins of the Sales tile can remove quotes.'), { status: 403 });
  const row = await env.DB.prepare('SELECT id, hidden FROM quoter_quotes WHERE id = ?').bind(Number(input.id)).first();
  if (!row) throw new Error('That quote isn\'t here any more.');
  await env.DB.prepare('UPDATE quoter_quotes SET hidden = ? WHERE id = ?').bind(input.hidden === false ? 0 : 1, row.id).run();
  await addLog(env, row.id, [{ field: 'Shown', before: row.hidden ? 'Removed' : 'Shown', after: input.hidden === false ? 'Shown' : 'Removed' }], { name: viewer.employee?.name || viewer.email, email: viewer.email });
  return { ok: true };
}

// ---------- loading the spreadsheet ----------

// "05/01/2026", "2026-01-05", "5 Jan 2026" → 2026-01-05 (day first, as the UK sheet is).
export function sheetDate(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  const d = new Date(`${s} 12:00 UTC`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

// The quote status sheet's first tab, downloaded as CSV. Quotes already here (by number) are updated;
// anything Quoter has since sent is left as Quoter has it.
export async function importCsv(env, viewer, { csv, currency: cur = 'GBP' }) {
  const currency = cur === 'ZAR' ? 'ZAR' : 'GBP';
  mustSee(viewer);
  if (!viewer.isAdmin) throw Object.assign(new Error('Only admins can load the spreadsheet.'), { status: 403 });
  const { parseCsv } = await import('./stock.js');
  const rows = parseCsv(String(csv || ''));
  if (rows.length < 2) throw new Error('That file has no quotes in it.');
  if (rows.length > 5001) throw new Error('That file has more than 5,000 rows: load the first tab only.');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (re) => head.findIndex((h) => re.test(h));
  const c = {
    number: col(/quote number/), owner: col(/^quoted by/), customer: col(/^customer$/), created: col(/^created/), name: col(/^quote name/), status: col(/status/),
    won: col(/^won date/), oneTime: col(/one time total/), monthly: col(/monthly total/), month: col(/expected order acceptance month/), milestones: col(/milestone allocation/),
    m1: col(/milestone 1/), m2: col(/milestone 2/), m3: col(/milestone 3/), lost: col(/if lost/), comments: col(/^comments/),
  };
  if (c.number < 0 || c.status < 0) throw new Error('That doesn\'t look like the quote status sheet: it needs "Custom Quote Number" and "Quoter Status" columns.');
  const get = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  const monthOf = (s) => { const d = sheetDate(s); return d ? d.slice(0, 7) : /^\d{4}-\d{2}$/.test(s) ? s : null; };
  let added = 0, updated = 0, skipped = 0;
  const now = new Date().toISOString();
  // Everything already here, looked up once. One number (the Jira key) can cover several quotes, so a
  // quote is its number, customer, name, date and total; the same again in the file is the next one.
  const { results: existing } = await env.DB.prepare('SELECT * FROM quoter_quotes ORDER BY id').all();
  const keyOf = (number, customer, name, date, total) => `${String(number || '').toUpperCase()}|${String(customer || '').toLowerCase()}|${String(name || '').toLowerCase()}|${date || ''}|${total == null ? '' : Math.round(total * 100)}`;
  const have = new Map();
  for (const e of existing.filter((x) => (x.currency || 'GBP') === currency)) {
    const k = keyOf(e.number, e.customer, e.name, String(e.published_at || e.created_at || '').slice(0, 10), e.one_time);
    if (!have.has(k)) have.set(k, []);
    have.get(k).push(e);
  }
  const seen = new Map();
  const stmts = [];
  for (const r of rows.slice(1)) {
    const number = clean(get(r, c.number));
    if (!number && !(clean(get(r, c.customer)) && clean(get(r, c.status)))) { skipped++; continue; }
    const v = {
      owner_name: clean(get(r, c.owner)), customer: clean(get(r, c.customer)), created: sheetDate(get(r, c.created)), name: clean(get(r, c.name)), status: clean(get(r, c.status))?.toLowerCase() || null,
      won_date: sheetDate(get(r, c.won)), one_time: num(get(r, c.oneTime)), monthly: num(get(r, c.monthly)), expected_month: monthOf(get(r, c.month)), milestones: clean(get(r, c.milestones)),
      milestone1: sheetDate(get(r, c.m1)), milestone2: sheetDate(get(r, c.m2)), milestone3: sheetDate(get(r, c.m3)), lost_feedback: clean(get(r, c.lost)), comments: clean(get(r, c.comments)),
    };
    const k = keyOf(number, v.customer, v.name, v.created, v.one_time);
    const nth = seen.get(k) || 0; seen.set(k, nth + 1);
    const h = (have.get(k) || [])[nth];
    if (!h) {
      const at = v.created ? `${v.created}T12:00:00.000Z` : now;
      stmts.push(env.DB.prepare(`INSERT INTO quoter_quotes (number, name, customer, owner_name, status, won_date, one_time, monthly, currency, created_at, published_at, expected_month, milestones, milestone1, milestone2, milestone3, lost_feedback, comments, source)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sheet')`)
        .bind(number, v.name, v.customer, v.owner_name, v.status, v.won_date, v.one_time, v.monthly, currency, at, at, v.expected_month, v.milestones, v.milestone1, v.milestone2, v.milestone3, v.lost_feedback, v.comments));
      added++;
    } else {
      // What sales add is taken from the sheet where the hub has nothing; Quoter's own figures only if Quoter hasn't sent the quote.
      const q = Boolean(h.quoter_id);
      stmts.push(env.DB.prepare(`UPDATE quoter_quotes SET name = ?, customer = ?, owner_name = ?, status = ?, won_date = ?, one_time = ?, monthly = ?,
          expected_month = COALESCE(expected_month, ?), milestones = COALESCE(milestones, ?), milestone1 = COALESCE(milestone1, ?), milestone2 = COALESCE(milestone2, ?), milestone3 = COALESCE(milestone3, ?),
          lost_feedback = COALESCE(lost_feedback, ?), comments = COALESCE(comments, ?) WHERE id = ?`)
        .bind(q ? h.name : v.name ?? h.name, q ? h.customer : v.customer ?? h.customer, q ? h.owner_name : v.owner_name ?? h.owner_name, q ? h.status : v.status ?? h.status,
          q ? h.won_date : v.won_date, q ? h.one_time : v.one_time ?? h.one_time, q ? h.monthly : v.monthly ?? h.monthly,
          v.expected_month, v.milestones, v.milestone1, v.milestone2, v.milestone3, v.lost_feedback, v.comments, h.id));
      updated++;
    }
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return { added, updated, skipped };
}

