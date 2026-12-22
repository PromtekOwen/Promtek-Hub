// Quote status: every quote in Quoter, its status and totals as Quoter reports them, and what sales
// add (expected month, milestones, feedback, comments), with a log of every change.
//
// Quoter sends each quote to the hub whenever it's created or updated (a webhook set up in Quoter's
// Settings → Integrations → Webhooks, "Applies To: Quotes", JSON). Each delivery is a form with
// `hash`, `timestamp` and `data`; the hash is md5(hash key + timestamp + data), and the hash key is
// the QUOTER_WEBHOOK_KEY secret here. Deliveries that don't match it are refused.


import { typeOf } from '../public/quote-likelihood.js';
import { stageOf } from './scalepad.js';
import { getState, setState } from './sync.js';

export const WON = ['accepted', 'ordered', 'won', 'fulfilled'];
// Quote status tracks quotes created from this day: the earliest ScalePad gives in full (lines and all).
export const TRACK_FROM = '2025-06-17';
const beforeTracking = (d) => Boolean(d) && String(d).slice(0, 10) < TRACK_FROM;

// Takes out every quote created before tracking starts, with its history.
export async function dropBeforeTracking(env) {
  const old = "COALESCE(created_at, published_at) < ?";
  await env.DB.prepare(`DELETE FROM quoter_quote_log WHERE quote_row IN (SELECT id FROM quoter_quotes WHERE ${old})`).bind(TRACK_FROM).run();
  const r = await env.DB.prepare(`DELETE FROM quoter_quotes WHERE ${old}`).bind(TRACK_FROM).run();
  return r.meta?.changes ?? 0;
}
// The teams quotes are for. Condor quotes count as Projecting.
export const TEAMS = { projecting: 'Projecting', service: 'Service' };
const SERVICE_KINDS = ['Maintenance and calibration contracts', 'Service tokens', 'Spares and hardware', 'Site visits and service'];
// A quote's team when nobody has set it: from the Quoter template it was made from, then from its name.
export function guessTeam(r) {
  const t = String(r.template || '').toLowerCase();
  if (/service|maintenance|contract|calibration|token|spares|visit/.test(t)) return 'service';
  if (/project|condor/.test(t)) return 'projecting';
  return SERVICE_KINDS.includes(typeOf(r.name)) ? 'service' : 'projecting';
}
// Whether a quote has Condor on it: a line in a Condor section (group) or category, or named Condor.
export function hasCondor(lineItems) {
  if (!Array.isArray(lineItems)) return null;
  return lineItems.some((l) => [l?.group, l?.category, l?.section, l?.item_category, l?.name].some((x) => /\bcondor\b/i.test(String(x ?? '')))) ? 1 : 0;
}
// The invoicing milestones on a quote: its "% …" lines, the quantity being the percentage.
export function milestonesOf(lineItems, total) {
  if (!Array.isArray(lineItems)) return null;
  const ms = lineItems.filter((l) => /^\s*%/.test(l?.name || '') || /invoiced with/i.test(l?.name || ''))
    .map((l) => ({ text: String(l.name).replace(/^\s*%\s*/, '').trim(), pct: Number(l.quantity) || 0 })).filter((m) => m.pct > 0);
  const oa = ms.filter((m) => /order acknowledg/i.test(m.text));
  const pct = oa.length ? oa.reduce((t, m) => t + m.pct, 0) : null;
  return { milestones: ms, oaPct: pct, oaValue: pct != null && total != null ? Math.round(total * pct) / 100 : null };
}
const MAX_AGE = 15 * 60;      // seconds a delivery's timestamp can be behind
const EDITABLE = {
  expected_month: 'Expected order acceptance month', milestones: 'Milestone allocation', milestone1: 'Milestone 1 expected date',
  milestone2: 'Milestone 2 expected date', milestone3: 'Milestone 3 expected date', confidence: 'Confidence of order acceptance',
  lost_feedback: 'If lost, feedback from the customer', comments: 'Comments', team: 'Team',
};
const TRACKED = { stage: 'Quoter stage', status: 'Quoter status', one_time: 'One-time total', monthly: 'Monthly total', name: 'Quote name', won_date: 'Won date', owner_name: 'Quoted by', customer: 'Customer', number: 'Quote number' };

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
  // The invisible spaces the hub puts in for ScalePad's filter aren't part of any name.
  try { q = JSON.parse(String(data).replace(/\u200B/g, '')); } catch { await logHook(env, false, 'The data wasn\'t JSON: choose JSON as the webhook\'s format in Quoter'); return new Response('Send JSON', { status: 400 }); }
  if (Array.isArray(q)) q = q[0];
  if (!q || q.id == null || !('status' in q) || !('total' in q)) { await logHook(env, true, 'Not a quote, so nothing to do'); return new Response('OK'); }
  try {
    const r = await saveFromQuoter(env, q);
    await logHook(env, true, `${r.created ? 'New quote' : r.changed.length ? `Changed ${r.changed.join(', ')}` : 'No change'}: ${q.number || q.name || q.id}`, String(q.id));
    // Its Quote item in Jira follows, straight away.
    if (r.jiraKey) {
      const work = import('./quote-jira.js').then((QJ) => QJ.run(env, { numbers: [r.jiraKey], calls: 10 })).catch((err) => console.error('Quote item in Jira:', err));
      if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
    }
    // A service contract quote: tied to its draft, and set up in Jira once it's accepted.
    try {
      const CS = await import('./contractsetup.js');
      const c = await CS.fromQuoter(env, q);
      if (c?.queued && !c.already) {
        await logHook(env, true, `Accepted service contract: setting it up in Jira (${q.number || q.id})`, String(q.id));
        const work = CS.runSetup(env, c.setup).catch((err) => console.error('Contract set-up:', err));
        if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
      } else if (c?.rerun) {
        await logHook(env, true, `Quote PDF link arrived for an accepted service contract: attaching it (${q.number || q.id})`, String(q.id));
        const work = CS.runSetup(env, c.setup).catch((err) => console.error('Contract set-up:', err));
        if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
      } else if (c?.setup && !c.queued && !c.already) {
        await logHook(env, true, `Accepted service contract waiting for its customer to be chosen (${q.number || q.id})`, String(q.id));
      }
    } catch (err) {
      console.error('Contract from Quoter:', err);
      await logHook(env, false, `Accepted service contract couldn't be queued: ${err.message}`, String(q.id));
    }
    // Any other accepted quote: the order set up in Jira (held for a person while it's switched off).
    try {
      const OS = await import('./order-setup.js');
      const o = await OS.fromQuoter(env, q);
      if (o && !o.already) {
        await logHook(env, true, `Accepted order ${q.number || q.id}: ${o.queued ? 'setting it up in Jira' : o.status === 'held' ? 'held, as orders from Quoter are switched off' : o.status === 'duplicate' ? 'set up already under its number' : 'waiting for its customer to be chosen'}`, String(q.id));
        if (o.queued) {
          const work = OS.runSetup(env, o.setup).catch((err) => console.error('Order set-up:', err));
          if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
        }
      }
    } catch (err) {
      console.error('Order from Quoter:', err);
      await logHook(env, false, `Accepted order couldn't be queued: ${err.message}`, String(q.id));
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
    status: stageOf(q.status).status || null, stage: q.stage !== undefined ? q.stage : stageOf(q.status).stage, won_date: day(q.won_date), one_time: num(q.total?.upfront), monthly: num(q.total?.recurring),
    currency: clean(q.currency?.code)?.toUpperCase() || null, revision: q.revision == null ? null : Number(q.revision) || null, parent_quoter_id: q.parent_quote_id == null ? null : String(q.parent_quote_id),
    expiry_date: day(q.expiry_date), contact_name: clean(`${person.first_name || ''} ${person.last_name || ''}`), contact_email: clean(person.email_address),
    template: clean(q.form?.title),
    condor: hasCondor(q.line_items),
  };
  // From ScalePad's list, the dates Quoter has; from a webhook delivery, now.
  const updatedAt = clean(q.updated_at) || now;
  const createdAt = clean(q.created_at) || now;
  const publishedAt = clean(q.published_at) || (v.status && v.status !== 'draft' ? updatedAt : null);
  const ms = milestonesOf(q.line_items, v.one_time);
  let row = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE quoter_id = ?').bind(v.quoter_id).first();
  // Created before tracking starts: not kept (and taken out if it was).
  if (beforeTracking(q.created_at) || (row && beforeTracking(row.created_at) && !q.created_at)) {
    if (row) { await env.DB.prepare('DELETE FROM quoter_quote_log WHERE quote_row = ?').bind(row.id).run(); await env.DB.prepare('DELETE FROM quoter_quotes WHERE id = ?').bind(row.id).run(); }
    return { created: false, changed: [], skipped: 'before tracking' };
  }
  if (!row && v.number) {
    // One number (the Jira key) can cover several quotes, so the one with the same name and total is
    // taken, then the same name, then the only one with that number.
    const { results: same } = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE quoter_id IS NULL AND UPPER(number) = UPPER(?) ORDER BY id').bind(v.number).all();
    const named = same.filter((x) => String(x.name || '').toLowerCase() === String(v.name || '').toLowerCase());
    row = named.find((x) => v.one_time != null && x.one_time != null && Math.abs(x.one_time - v.one_time) < 0.01) || (named.length === 1 ? named[0] : null) || (same.length === 1 ? same[0] : null);
  }
  // From a webhook (which says nothing about published or sent), a new quote starts as a Draft, and only
  // ScalePad's read moves a Draft on to Published or Sent; a webhook can still mark it won or lost.
  const fromHook = q.stage === undefined;
  if (fromHook && (!row || row.status === 'draft') && (v.status === 'pending' || v.status === 'draft' || !v.status)) { v.status = 'draft'; v.stage = 'Draft'; }
  // A quote once sent stays sent: a read that only says published (ScalePad doesn't always carry the email's
  // progress) doesn't move it back.
  if (row && row.status === 'pending' && /^sent/i.test(row.stage || '') && v.status === 'pending' && /^(published|draft)$/i.test(v.stage || '')) v.stage = row.stage;
  if (!row) {
    const r = await env.DB.prepare(`INSERT INTO quoter_quotes (quoter_id, number, name, customer, owner_name, owner_email, status, won_date, one_time, monthly, currency, revision, parent_quoter_id, expiry_date,
        contact_name, contact_email, created_at, published_at, quoter_updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quoter')`)
      .bind(v.quoter_id, v.number, v.name, v.customer, v.owner_name, v.owner_email, v.status, v.won_date, v.one_time, v.monthly, v.currency, v.revision, v.parent_quoter_id, v.expiry_date,
        v.contact_name, v.contact_email, createdAt, publishedAt, updatedAt).run();
    await addLog(env, r.meta.last_row_id, [{ field: 'Quote', before: null, after: `Created in Quoter${v.status ? ` (${v.status})` : ''}` }], { name: 'Quoter' });
    await saveExtras(env, r.meta.last_row_id, v, ms);
    const jiraKey = v.status && v.status !== 'draft' ? await followInJira(env, v.number) : null;
    return { created: true, changed: [], jiraKey };
  }
  // Matched by Quoter's id but now carrying the number people use: a spreadsheet or hand-added quote
  // with that number (and name or total) is the same quote, so what sales added to it moves across.
  if (row.quoter_id && v.number) {
    const { results: twins } = await env.DB.prepare("SELECT * FROM quoter_quotes WHERE quoter_id IS NULL AND id != ? AND UPPER(number) = UPPER(?)").bind(row.id, v.number).all();
    const twin = twins.find((x) => String(x.name || '').toLowerCase() === String(v.name || '').toLowerCase())
      || twins.find((x) => v.one_time != null && x.one_time != null && Math.abs(x.one_time - v.one_time) < 0.01) || (twins.length === 1 ? twins[0] : null);
    if (twin) {
      const keepCols = ['expected_month', 'milestones', 'milestone1', 'milestone2', 'milestone3', 'confidence', 'lost_feedback', 'comments', 'team'];
      const sets = keepCols.filter((c) => row[c] == null && twin[c] != null);
      if (sets.length) await env.DB.prepare(`UPDATE quoter_quotes SET ${sets.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).bind(...sets.map((c) => twin[c]), row.id).run();
      await env.DB.prepare('UPDATE quoter_quote_log SET quote_row = ? WHERE quote_row = ?').bind(row.id, twin.id).run();
      await env.DB.prepare('DELETE FROM quoter_quotes WHERE id = ?').bind(twin.id).run();
      for (const c of sets) row[c] = twin[c];
    }
  }
  const changes = [];
  for (const [k, label] of Object.entries(TRACKED)) {
    const before = row[k] ?? null, after = v[k] ?? null;
    const same = typeof after === 'number' && before != null ? Math.abs(Number(before) - after) < 0.005 : String(before ?? '') === String(after ?? '');
    if (!same && !(after == null && k !== 'won_date' && k !== 'status')) changes.push({ field: label, before: before == null ? null : String(before), after: after == null ? null : String(after) });
  }
  // Read again with nothing new: nothing written.
  if (!fromHook && !changes.length && (v.stage == null || v.stage === row.stage) && String(row.quoter_updated_at || '') === String(updatedAt)
    && (!q.created_at || String(row.created_at || '').slice(0, 10) === String(q.created_at).slice(0, 10)) && !ms) return { created: false, changed: [] };
  const keep = (k) => (v[k] == null && !['won_date'].includes(k) ? row[k] : v[k]);
  await env.DB.prepare(`UPDATE quoter_quotes SET quoter_id = ?, number = ?, name = ?, customer = ?, owner_name = ?, owner_email = ?, status = ?, won_date = ?, one_time = ?, monthly = ?, currency = COALESCE(?, currency),
      revision = ?, parent_quoter_id = ?, expiry_date = ?, contact_name = COALESCE(?, contact_name), contact_email = COALESCE(?, contact_email),
      created_at = COALESCE(?, created_at), published_at = COALESCE(?, published_at, ?), quoter_updated_at = ? WHERE id = ?`)
    .bind(v.quoter_id, keep('number'), keep('name'), keep('customer'), keep('owner_name'), keep('owner_email'), keep('status'), v.won_date, keep('one_time'), keep('monthly'), v.currency,
      v.revision, v.parent_quoter_id, v.expiry_date, v.contact_name, v.contact_email,
      // Quoter's own dates, when ScalePad gives them, put right whatever was there; a webhook delivery is an update now.
      clean(q.created_at) || null, clean(q.published_at) || null, publishedAt, updatedAt, row.id).run();
  await saveExtras(env, row.id, v, ms);
  if (changes.length) await addLog(env, row.id, changes, { name: 'Quoter' });
  const moved = changes.some((c) => c.field === TRACKED.status || c.field === TRACKED.stage) || (v.stage != null && v.stage !== row.stage);
  const jiraKey = moved ? await followInJira(env, keep('number')) : null;
  return { created: false, changed: changes.map((c) => c.field), jiraKey };
}

// A quote moved on in Quoter: its Quote item in Jira (the quote's number) is moved to match.
async function followInJira(env, number) {
  try { const QJ = await import('./quote-jira.js'); return (await QJ.queue(env, number)) ? QJ.keyOf(number) : null; } catch (err) { console.warn('Quote item not queued:', err.message); return null; }
}

// The template it was made from, and its invoicing milestones, when Quoter sends them (kept if a delivery leaves them out).
async function saveExtras(env, id, v, ms) {
  // A webhook's plain "pending" says nothing about published or sent, so the stage read from ScalePad is kept.
  if (v.stage !== undefined && (v.stage != null || v.status !== 'pending')) await env.DB.prepare('UPDATE quoter_quotes SET stage = ? WHERE id = ?').bind(v.stage, id).run().catch(() => {});
  await env.DB.prepare(`UPDATE quoter_quotes SET template = COALESCE(?, template), milestones_quoted = COALESCE(?, milestones_quoted),
      oa_pct = CASE WHEN ? THEN ? ELSE oa_pct END, oa_value = CASE WHEN ? THEN ? ELSE oa_value END WHERE id = ?`)
    .bind(v.template || null, ms ? JSON.stringify(ms.milestones) : null, ms ? 1 : 0, ms?.oaPct ?? null, ms ? 1 : 0, ms?.oaValue ?? null, id).run()
    .catch((err) => { if (!/no such column/i.test(err.message)) throw err; });    // schema-099.sql not run yet
  if (v.condor != null) await env.DB.prepare('UPDATE quoter_quotes SET condor = ? WHERE id = ?').bind(v.condor, id).run().catch(() => {});    // schema-111.sql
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
// A quote as the Sales tile shows it: a quote in euros counted in pounds, keeping its euro amounts.
async function poundsRow(env, r) {
  const M = await import('./money.js');
  return { ...M.quoteInPounds(r, await M.eurRate(env)), country: countryOf(r) };
}

// Who can correct a quote's own details and remove quotes: admins, and admins of the Sales tile.
export const canManage = (viewer) => Boolean(viewer?.isAdmin || viewer?.tileAdmin?.includes('sales'));

// How far a status is along: of quotes sharing a number, the furthest along is the one that counts.
// Won, then sent, then published but not sent, then lost or expired, then a draft: so of a quote and its
// unsent copy or revision with the same number, the one actually sent to the customer is the one listed.
const RANK = (r) => (WON.includes(r.status) ? 4 : r.status === 'pending' ? (/^sent/i.test(r.stage || '') ? 3 : 2) : r.status === 'draft' ? 0 : 1);
export const STALE_MONTHS = 2;
const dayOf = (v) => String(v || '').slice(0, 10);

// Adds to each quote: when it was last updated (in Quoter, by its own date, or in the hub by someone), whether a pending one has gone
// two months or more without one (stale), and, where quotes share the same number, which one counts.
// Once every quote in Quoter has been checked, hub quotes it didn't find (from the spreadsheet, or added by hand) are marked.
export async function markNotInQuoter(env, rows, pull) {
  if (pull === undefined) pull = await pullStatus(env).catch(() => null);
  if (pull?.lastFullCheck) for (const r of rows) if (!r.quoter_id && r.source !== 'quoter' && String(r.created_at || '') < pull.lastFullCheck) r.not_in_quoter = true;
  return rows;
}

export async function annotate(env, rows, today = new Date().toISOString().slice(0, 10)) {
  const { results: logs } = await env.DB.prepare("SELECT quote_row, MAX(at) AS at FROM quoter_quote_log WHERE field != 'Shown' AND COALESCE(by_name, '') != 'Quoter' GROUP BY quote_row").all().catch(() => ({ results: [] }));
  const touched = new Map(logs.map((l) => [l.quote_row, dayOf(l.at)]));
  const cutoff = (() => { const [y, m, d] = today.split('-').map(Number); const t = y * 12 + (m - 1) - STALE_MONTHS; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`; })();
  for (const r of rows) {
    r.not_sent = r.status === 'draft' || (r.status === 'pending' && /^(published|draft)$/i.test(r.stage || ''));
    r.team_guess = guessTeam(r);
    r.team_now = TEAMS[r.team] ? r.team : r.team_guess;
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
    // Quoter keeps each revision of a quote (V1, V2…) as its own record under the same number, and its own list
    // shows the current one: so the latest revision that isn't a draft is listed, the earlier ones under it.
    const rev = (r) => Number(r.revision) || 1;
    g.sort((a, b) => (a.status === 'draft') - (b.status === 'draft') || rev(b) - rev(a)
      || String(b.created_at || '').localeCompare(String(a.created_at || '')) || RANK(b) - RANK(a)
      || String(b.last_update || '').localeCompare(String(a.last_update || '')) || b.id - a.id);
    for (const r of g.slice(1)) r.dup_of = g[0].id;
    g[0].dups = g.slice(1).map((r) => ({ id: r.id, status: r.status, name: r.name, one_time: r.one_time, created: dayOf(r.published_at || r.created_at) }));
  }
  return rows;
}

export async function list(env, viewer) {
  mustSee(viewer);
  const manage = canManage(viewer);
  const { results } = await env.DB.prepare(`SELECT * FROM quoter_quotes WHERE COALESCE(created_at, published_at, '9999') >= ? ${manage ? '' : 'AND hidden = 0'} ORDER BY COALESCE(published_at, created_at) DESC, id DESC`).bind(TRACK_FROM).all();
  await annotate(env, results);
  // Quotes built or started in the hub, to link through to.
  const { results: hub } = await env.DB.prepare('SELECT id, quote_key, quoter_id FROM quotes WHERE quote_key IS NOT NULL OR quoter_id IS NOT NULL').all().catch(() => ({ results: [] }));
  const byQuoter = new Map(hub.filter((h) => h.quoter_id).map((h) => [String(h.quoter_id), h.id]));
  const byKey = new Map(hub.filter((h) => h.quote_key).map((h) => [h.quote_key.toUpperCase(), h.id]));
  // Quotes in euros are counted in pounds (at the hub's euro rate), keeping their euro amounts to show.
  const M = await import('./money.js');
  const rate = await M.eurRate(env);
  const rows = results.map((x) => M.quoteInPounds(x, rate)).map((r) => ({
    ...r, country: countryOf(r),
    hubQuote: byQuoter.get(String(r.quoter_id)) || byKey.get(String(r.number || '').toUpperCase().replace(/\s*V\d+$/i, '')) || null,
  }));
  const pull = await pullStatus(env).catch(() => null);
  await markNotInQuoter(env, rows, pull);
  const out = { rows, canImport: Boolean(viewer.isAdmin), canManage: manage, staleMonths: STALE_MONTHS, quoter: pull ? { connected: pull.connected, checking: pull.checking, lastFullCheck: pull.lastFullCheck, at: pull.at, error: pull.error } : null };
  if (viewer.isAdmin) out.hook = await hookStatus(env);
  if (manage) out.jiraMoves = await (await import('./quote-jira.js')).summary(env).catch(() => null);
  return out;
}

export async function hookStatus(env) {
  const { results } = await env.DB.prepare('SELECT at, ok, detail FROM quoter_hooks ORDER BY id DESC LIMIT 8').all().catch(() => ({ results: [] }));
  return { keySet: Boolean(env.QUOTER_WEBHOOK_KEY), recent: results, api: await pullStatus(env).catch(() => null) };
}

export async function history(env, viewer, id) {
  mustSee(viewer);
  const { results } = await env.DB.prepare('SELECT at, field, before, after, by_name, comment FROM quoter_quote_log WHERE quote_row = ? ORDER BY id DESC LIMIT 100').bind(Number(id)).all();
  return { log: results };
}

// Every change made to the quotes, for the report's change log (newest first).
export async function historyAll(env, viewer, { since = null } = {}) {
  mustSee(viewer);
  const { results } = await env.DB.prepare(`SELECT l.id, l.quote_row, l.at, l.field, l.before, l.after, l.by_name, l.comment FROM quoter_quote_log l
      WHERE (? IS NULL OR l.at >= ?) ORDER BY l.id DESC LIMIT 20000`).bind(since, since).all();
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
    if (field === 'team' && !TEAMS[value]) throw new Error('Choose Projecting or Service.');
  }
  const before = row[field];
  if (String(before ?? '') === String(value ?? '')) return { ok: true, row: await poundsRow(env, row) };
  // Moving (or clearing) an expected month once it's been set needs a reason, kept with the change.
  const reason = String(input.comment || input.reason || '').trim();
  if (field === 'expected_month' && before && !reason) throw Object.assign(new Error('Give a reason for changing the expected month.'), { status: 400, needsReason: true });
  await env.DB.prepare(`UPDATE quoter_quotes SET ${field} = ? WHERE id = ?`).bind(value, row.id).run();
  const show = (x) => (x == null ? null : field === 'confidence' ? `${Math.round(Number(x) * 1000) / 10}%` : field === 'team' ? TEAMS[x] || String(x) : String(x));
  await addLog(env, row.id, [{ field: EDITABLE[field], before: show(before), after: show(value) }], { name: viewer.employee?.name || viewer.email, email: viewer.email }, reason ? reason.slice(0, 1000) : null);
  if (field === 'expected_month' || field === 'team' || field === 'milestones') await setState(env, 'cashflow_dirty', '1').catch(() => {});
  const now = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE id = ?').bind(row.id).first();
  return { ok: true, row: await poundsRow(env, now) };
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
  if (String(before ?? '') === String(value ?? '')) return { ok: true, row: await poundsRow(env, row) };
  const extra = field === 'published_at' ? ', created_at = ?' : '';
  await env.DB.prepare(`UPDATE quoter_quotes SET ${field} = ?${extra} WHERE id = ?`).bind(...(extra ? [value, value] : [value]), row.id).run();
  await addLog(env, row.id, [{ field: CORE[field], before: before == null ? null : String(before), after: value == null ? null : String(value) }], { name: viewer.employee?.name || viewer.email, email: viewer.email });
  const now = await env.DB.prepare('SELECT * FROM quoter_quotes WHERE id = ?').bind(row.id).first();
  return { ok: true, row: await poundsRow(env, now) };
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

// ---------- reading every quote from ScalePad ----------

const PULL_EVERY = 10 * 60 * 1000;
const SWEEP_EVERY = 60 * 60 * 1000;
const MAP_VERSION = 5;
const PULL_CALLS = 25;
const DETAILS_PER_RUN = 12;
const UNSENT_PER_RUN = 6;

// Reads quotes from ScalePad's Quoter API, newest changes first, and saves each as a webhook delivery
// would: so statuses (Draft, Published, Sent, Won, Lost, Expired), totals and dates follow Quoter even
// for quotes whose deliveries were missed. The first time it reads them all, over as many runs as it
// takes; after that, only what's changed since. Quotes changed since their lines were last read have
// them read too, a few each run, for their invoicing milestones.
// check: go through every quote in Quoter, past and present, correcting each in the hub and adding any
// missing; it carries on over the next runs if there are more than one run can read.
export async function pullFromQuoter(env, { force = false, check = false, calls = PULL_CALLS } = {}) {
  const SP = await import('./scalepad.js');
  if (!SP.connected(env)) return { skipped: 'not connected' };
  const st = JSON.parse((await getState(env, 'quoter_pull')) || '{}');
  // When how ScalePad's fields are read changes, every quote is read again so all of them are put right.
  if (st.mapVersion !== MAP_VERSION) {
    st.full = { cursor: null, started: new Date().toISOString(), read: 0 }; st.mapVersion = MAP_VERSION; delete st.linesBlockedUntil; st.linesError = null;
    st.dropped = await dropBeforeTracking(env).catch(() => 0);
  }
  if (check && !st.full) st.full = { cursor: null, started: new Date().toISOString(), read: 0 };
  if (check && st.full?.sweep) st.full.sweep = false;
  // Every hour, a sweep of every tracked quote, as Quoter doesn't send a webhook for most changes of status.
  if (!st.full && st.backfillDone && (!st.lastFullCheck || Date.now() - Date.parse(st.lastFullCheck) > SWEEP_EVERY)) st.full = { cursor: null, started: new Date().toISOString(), read: 0, sweep: true };
  if (!force && !st.full && st.at && Date.now() - Date.parse(st.at) < PULL_EVERY) return { skipped: 'recently' };
  const budget = { left: calls };
  const out = { read: 0, saved: 0, details: 0 };
  const full = st.full || null;
  let newest = st.newest || null;
  // Contract drafts made in Quoter and waiting for the number Quoter gives them when they're published.
  const drafts = new Set(((await env.DB.prepare("SELECT quoter_id FROM contract_drafts WHERE quoter_id IS NOT NULL AND status != 'done'").all().catch(() => ({ results: [] }))).results || []).map((x) => String(x.quoter_id)));
  const save = async (q2) => {
    await saveFromQuoter(env, q2);
    out.saved++;
    if (q2.number && drafts.has(String(q2.id))) await (await import('./contractsetup.js')).numberFromRead(env, q2.id, q2.number).catch(() => {});
  };
  const readPage = async (sort, cursor) => {
    const q = new URLSearchParams({ sort, page_size: String(st.pageSize || 100), ...(cursor ? { cursor } : {}) });
    const data = await SP.sp(env, `/quotes?${q}`, { budget });
    const pg = SP.page(data);
    if (!st.sample && pg.rows[0]) st.sample = Object.keys(pg.rows[0]).slice(0, 60);
    return pg;
  };
  try {
    // First, every run: what's changed since the last read, newest changes first. This goes on while a full
    // check or the hourly sweep is under way too, so a quote made or sent meanwhile isn't left waiting for it.
    if (st.backfillDone) {
      let cursor = null;
      for (;;) {
        const { rows, next } = await readPage('-updated_at', cursor);
        let older = false;
        for (const raw of rows) {
          const q2 = SP.toHookShape(raw);
          out.read++;
          if (!q2.id || q2.draftRevision) continue;
          if (st.newest && q2.updated_at && q2.updated_at <= st.newest) { older = true; break; }
          if (beforeTracking(q2.created_at)) continue;
          if (q2.updated_at && (!newest || q2.updated_at > newest)) newest = q2.updated_at;
          await save(q2);
        }
        cursor = next;
        if (older || !next || !rows.length) break;
      }
      st.newest = newest;
    }
    // Quoter doesn't count sending a quote (or the customer opening it) as a change, so quotes the hub still has
    // as Draft or Published-not-sent, from the last month, are each read again: a few each run, newest first.
    if (st.backfillDone) {
      const since = new Date(Date.now() - 31 * 86_400_000).toISOString();
      const { results: unsent } = await env.DB.prepare(`SELECT quoter_id FROM quoter_quotes WHERE quoter_id IS NOT NULL AND hidden = 0 AND created_at >= ?
          AND (status = 'draft' OR (status = 'pending' AND lower(COALESCE(stage, '')) IN ('published', 'draft'))) ORDER BY created_at DESC LIMIT ?`).bind(since, UNSENT_PER_RUN).all().catch(() => ({ results: [] }));
      for (const u of unsent) {
        if (budget.left <= 1) break;
        try {
          const raw = await SP.sp(env, `/quotes/${encodeURIComponent(u.quoter_id)}`, { budget });
          const q2 = SP.toHookShape(raw?.data || raw);
          if (q2.id && !q2.draftRevision) { out.rechecked = (out.rechecked || 0) + 1; await save(q2); }
        } catch (err) { if (err.outOfCalls) throw err; }
      }
    }
    // Then a full read (the first one, a check, or the hourly sweep), carrying on where it left off. It goes
    // newest-created first, so it can stop at the quotes made before tracking starts.
    if (full || !st.backfillDone) {
      let cursor = full ? full.cursor : st.cursor || null;
      for (;;) {
        const { rows, next, total } = await readPage(full ? '-created_at' : '-updated_at', cursor);
        if (full && !full.total) full.total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM quoter_quotes WHERE quoter_id IS NOT NULL").first().catch(() => null))?.n || total || null;
        let reachedStart = false;
        for (const raw of rows) {
          const q2 = SP.toHookShape(raw);
          out.read++;
          if (!q2.id || q2.draftRevision) continue;
          if (full && beforeTracking(q2.created_at)) { reachedStart = true; break; }
          // The first read sets where "changed since" starts; a full read after that leaves it alone.
          if (!st.backfillDone && q2.updated_at && (!newest || q2.updated_at > newest)) newest = q2.updated_at;
          await save(q2);
        }
        cursor = next;
        if (full) { full.cursor = next; full.read += rows.length; } else st.cursor = next;
        if (reachedStart || !next || !rows.length) {
          st.backfillDone = true;
          if (full) { st.lastFullCheck = full.started; st.lastFullCount = full.read; st.full = null; out.checked = true; }
          break;
        }
      }
      if (!st.newest) st.newest = newest;
    }
    st.error = null;
  } catch (err) {
    if (!err.outOfCalls) st.error = String(err.message).slice(0, 300);
    // ScalePad failing on its own side over a page of 100 quotes: smaller pages from then on.
    if (err.upstream >= 500 && (st.pageSize || 100) > 25) st.pageSize = Math.max(25, Math.floor((st.pageSize || 100) / 2));
    if (st.backfillDone && newest && (!st.newest || newest > st.newest)) st.newest = newest;
  }
  // Lines, for the invoicing milestones: quotes changed since their lines were read, the biggest first
  // (once a check has finished, so it isn't slowed down).
  if (!st.full && !(st.linesBlockedUntil && Date.now() < Date.parse(st.linesBlockedUntil))) try {
    // Quotes read before the hub looked for Condor lines are read once more, a few at a time.
    const pick = (extra) => env.DB.prepare(`SELECT id, quoter_id, one_time FROM quoter_quotes WHERE quoter_id IS NOT NULL AND hidden = 0 AND status != 'draft' AND created_at >= ?
      AND (lines_read_at IS NULL OR lines_read_at < quoter_updated_at${extra}) ORDER BY lines_read_at IS NOT NULL, one_time DESC LIMIT ?`).bind(SP.FETCHABLE_FROM, DETAILS_PER_RUN).all();
    const { results } = await pick(' OR condor IS NULL').catch((err) => { if (/no such column/i.test(err.message)) return pick(''); throw err; });
    // Templates by id, to name each quote's template (and so guess its team).
    let tpls = st.templates && Date.now() - Date.parse(st.templates.at) < 86_400_000 ? st.templates.map : null;
    if (!tpls && results.length) {
      try { tpls = Object.fromEntries((await (await import('./quoter.js')).templates(env)).map((t) => [t.id, t.title])); st.templates = { at: new Date().toISOString(), map: tpls }; }
      catch { tpls = {}; }
    }
    for (const r of results) {
      if (budget.left <= 0) break;
      let detail;
      try { detail = await SP.quoteDetail(env, r.quoter_id, budget); }
      catch (err) {
        if (err.outOfCalls) throw err;
        if (err.upstream === 403) { st.linesError = String(err.message).slice(0, 200); st.linesBlockedUntil = new Date(Date.now() + 24 * 3600 * 1000).toISOString(); break; }
        // ScalePad won't give this quote's lines: noted, so it isn't asked again until the quote changes.
        await env.DB.prepare('UPDATE quoter_quotes SET lines_read_at = ? WHERE id = ?').bind(new Date().toISOString(), r.id).run();
        await env.DB.prepare('UPDATE quoter_quotes SET condor = COALESCE(condor, 0) WHERE id = ?').bind(r.id).run().catch(() => {});
        st.linesError = String(err.message).slice(0, 200);
        continue;
      }
      const ms = milestonesOf(detail.lines, r.one_time ?? null);
      await saveExtras(env, r.id, { template: tpls?.[detail.templateId] || null, condor: hasCondor(detail.lines) }, ms);
      st.linesError = null;
      await env.DB.prepare('UPDATE quoter_quotes SET lines_read_at = ? WHERE id = ?').bind(new Date().toISOString(), r.id).run();
      out.details++;
    }
  } catch (err) {
    if (!err.outOfCalls && !/no such column/i.test(err.message)) st.error = String(err.message).slice(0, 300);
  }
  st.at = new Date().toISOString();
  st.last = out;
  await setState(env, 'quoter_pull', JSON.stringify(st));
  return out;
}

export async function pullStatus(env) {
  const SP = await import('./scalepad.js');
  const st = JSON.parse((await getState(env, 'quoter_pull')) || '{}');
  return { connected: SP.connected(env), at: st.at || null, last: st.last || null, error: st.error || null, backfillDone: Boolean(st.backfillDone), sample: st.sample || null, detailSample: st.detailSample || null,
    checking: st.full ? { started: st.full.started, read: st.full.read, total: st.full.total || null, sweep: Boolean(st.full.sweep) } : null, linesError: st.linesError || null, lastFullCheck: st.lastFullCheck || null, lastFullCount: st.lastFullCount ?? null };
}

// Check Quoter, from the tab: anyone who can see it can start one, once every few minutes.
export async function checkQuoter(env, viewer) {
  mustSee(viewer);
  const SP = await import('./scalepad.js');
  if (!SP.connected(env)) throw Object.assign(new Error('Quoter isn\'t connected to the hub yet (the SCALEPAD_API_KEY secret).'), { status: 400 });
  const st = JSON.parse((await getState(env, 'quoter_pull')) || '{}');
  if (!st.full && st.lastFullCheck && Date.now() - Date.parse(st.lastFullCheck) < 3 * 60 * 1000) return { ...(await pullStatus(env)), recent: true };
  const r = await pullFromQuoter(env, { force: true, check: true });
  return { ...r, ...(await pullStatus(env)) };
}

// ---------- adding a quote by hand ----------

// For quotes Quoter's deliveries missed. When Quoter later sends a quote with the same number (and name or
// total), it takes this one over, as it does the spreadsheet's.
export async function add(env, viewer, input) {
  mustSee(viewer);
  const t = (v, n = 120) => (v == null ? null : String(v).trim().slice(0, n) || null);
  const money = (v) => { if (v === '' || v == null) return null; const x = Number(String(v).replace(/[£R,\s]/g, '')); if (!Number.isFinite(x) || x < 0) throw new Error('Type the totals as amounts.'); return Math.round(x * 100) / 100; };
  const status = String(input.status || 'pending').toLowerCase();
  if (!STATUSES.includes(status)) throw new Error('Choose a status.');
  const created = t(input.created, 10) || new Date().toISOString().slice(0, 10);
  if (!DATE.test(created)) throw new Error('Choose the date it was created.');
  const won = t(input.won_date, 10);
  if (won && !DATE.test(won)) throw new Error('Choose the date it was won.');
  const v = { number: t(input.number, 60), customer: t(input.customer), name: t(input.name, 300), owner_name: t(input.owner_name) || viewer.employee?.name || null,
    one_time: money(input.one_time), monthly: money(input.monthly), currency: input.currency === 'ZAR' ? 'ZAR' : 'GBP', team: TEAMS[input.team] ? input.team : null };
  if (!v.customer || !v.name) throw new Error('Give it at least a customer and a name.');
  if (v.one_time == null) throw new Error('Type its one-time total.');
  if (v.number) {
    const same = await env.DB.prepare('SELECT id FROM quoter_quotes WHERE UPPER(number) = UPPER(?) AND LOWER(name) = LOWER(?) AND hidden = 0').bind(v.number, v.name).first();
    if (same) throw new Error('A quote with that number and name is already in the list.');
  }
  const r = await env.DB.prepare(`INSERT INTO quoter_quotes (number, name, customer, owner_name, status, won_date, one_time, monthly, currency, created_at, published_at, source, team)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?)`)
    .bind(v.number, v.name, v.customer, v.owner_name, status, won, v.one_time, v.monthly, v.currency, created, created, v.team).run();
  await addLog(env, r.meta.last_row_id, [{ field: 'Quote', before: null, after: `Added by hand (${status})` }], { name: viewer.employee?.name || viewer.email, email: viewer.email });
  return { ok: true, id: r.meta.last_row_id };
}

// ---------- reminding team leads ----------

// Each Monday, each team lead hears about their team's pending quotes with no expected acceptance month.
export async function remindLeads(env, { today = new Date() } = {}) {
  const london = new Date(today.toLocaleString('en-US', { timeZone: 'Europe/London' }));
  if (london.getDay() !== 1 || london.getHours() < 8) return { skipped: 'not Monday morning' };
  let rows;
  try { ({ results: rows } = await env.DB.prepare("SELECT * FROM quoter_quotes WHERE hidden = 0 AND status != 'draft'").all()); }
  catch (err) { if (/no such (table|column)/i.test(err.message)) return { skipped: 'tables' }; throw err; }
  await annotate(env, rows, london.toISOString().slice(0, 10));
  const missing = rows.filter((r) => r.status === 'pending' && !r.not_sent && !r.dup_of && !r.stale && !r.expected_month);
  if (!missing.length) return { sent: 0 };
  const P = await import('./permissions.js');
  const { results: staff } = await env.DB.prepare("SELECT * FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending%'").all();
  const { toPerson } = await import('./notify.js');
  const week = london.toISOString().slice(0, 10);
  let sent = 0;
  for (const [team, name] of Object.entries(TEAMS)) {
    for (const country of ['uk', 'sa']) {
      const theirs = missing.filter((r) => r.team_now === team && countryOf(r) === country);
      if (!theirs.length) continue;
      const leads = staff.filter((e) => P.countryOf(e) === country && P.groupsOf(e).includes('lead') && P.leadOf(e).some((t) => t === name || (team === 'projecting' && t === 'Condor')));
      const value = theirs.reduce((t, r) => t + (r.one_time || 0), 0);
      const sym = country === 'sa' ? 'R' : '£';
      const list = [...theirs].sort((a, b) => (b.one_time || 0) - (a.one_time || 0)).slice(0, 15)
        .map((r) => `• ${r.number || 'No number'}: ${r.customer || ''}, ${r.name || ''} (${sym}${Math.round(r.one_time || 0).toLocaleString('en-GB')})`).join('\n');
      for (const e of leads) {
        if (await toPerson(env, e.account_id, { tile: 'quotes', kind: 'quote-expected', dedupe: `quote-expected:${e.account_id}:${team}:${country}:${week}`,
          subject: `${theirs.length} ${name} ${theirs.length === 1 ? 'quote needs' : 'quotes need'} an expected acceptance month`,
          body: `These pending ${name} quotes (${sym}${Math.round(value).toLocaleString('en-GB')} in all) have no expected acceptance month yet:\n\n${list}${theirs.length > 15 ? `\n…and ${theirs.length - 15} more` : ''}\n\nAdd the month in Invoicing, under No expected month, or on the Sales tile's Quote status tab.`,
          link: '#/invoicing' }).catch(() => false)) sent++;
      }
    }
  }
  return { sent };
}

// The pending quotes with no expected month that a viewer can fill in: a lead's own teams, or all of them
// for management and admins. For the Invoicing tile, beside milestones with no Target End.
export async function needingMonth(env, viewer) {
  const P = await import('./permissions.js');
  // Team leads get their own team's; the sales team and developers get both. Management and admins only as leads.
  const all = (viewer.groups || []).some((g) => g === 'sales' || g === 'developer');
  const mine = Object.entries(TEAMS).filter(([, name]) => (viewer.leads || []).some((t) => t === name || (name === 'Projecting' && t === 'Condor'))).map(([k]) => k);
  if (!all && !mine.length) return { quotes: [], teams: [] };
  const { results: raw } = await env.DB.prepare("SELECT * FROM quoter_quotes WHERE hidden = 0 AND status = 'pending' AND (expected_month IS NULL OR expected_month = '')").all();
  const M = await import('./money.js');
  const rate = await M.eurRate(env);
  const results = raw.map((r) => M.quoteInPounds(r, rate));
  await annotate(env, results);
  await markNotInQuoter(env, results);
  const only = P.onlyCountry ? P.onlyCountry(viewer, 'quotes') : null;
  const quotes = results.filter((r) => !r.dup_of && !r.stale && !r.not_sent && !r.not_in_quoter && (all || mine.includes(r.team_now)) && (!only || countryOf(r) === only))
    .sort((a, b) => (b.one_time || 0) - (a.one_time || 0))
    .map((r) => ({ id: r.id, number: r.number, customer: r.customer, name: r.name, owner: r.owner_name, value: r.one_time, eurValue: r.eur ? r.eur_one_time : null, currency: r.eur ? 'EUR' : r.currency, region: countryOf(r), team: r.team_now, teamSet: Boolean(TEAMS[r.team]), created: String(r.published_at || r.created_at || '').slice(0, 10) }));
  return { quotes, teams: all ? Object.keys(TEAMS) : mine };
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
  let added = 0, updated = 0, skipped = 0, skippedOld = 0;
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
  // Notes written in the "If lost" column against quotes that weren't lost: kept as notes in each
  // quote's history instead. Expected months the hub didn't have are logged as coming from the sheet.
  const SHEET = { name: 'The old quote status sheet', email: null };
  const ENDED = ['lost', 'declined', 'expired'];
  const { results: noted } = await env.DB.prepare("SELECT quote_row, comment FROM quoter_quote_log WHERE field = 'Note' AND by_name = ?").bind(SHEET.name).all();
  const hasNote = new Set(noted.map((n) => `${n.quote_row}|${n.comment}`));
  const logs = [];
  let notes = 0, months = 0, monthsDiffer = 0;
  const at = new Date().toISOString();
  const log = (rowId, field, before, after, comment = null) => logs.push(env.DB.prepare('INSERT INTO quoter_quote_log (quote_row, at, field, before, after, by_name, by_email, comment) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)')
    .bind(rowId, at, field, before, after, SHEET.name, comment));
  const later = [];
  for (const r of rows.slice(1)) {
    const number = clean(get(r, c.number));
    if (!number && !(clean(get(r, c.customer)) && clean(get(r, c.status)))) { skipped++; continue; }
    const v = {
      owner_name: clean(get(r, c.owner)), customer: clean(get(r, c.customer)), created: sheetDate(get(r, c.created)), name: clean(get(r, c.name)), status: clean(get(r, c.status))?.toLowerCase() || null,
      won_date: sheetDate(get(r, c.won)), one_time: num(get(r, c.oneTime)), monthly: num(get(r, c.monthly)), expected_month: monthOf(get(r, c.month)), milestones: clean(get(r, c.milestones)),
      milestone1: sheetDate(get(r, c.m1)), milestone2: sheetDate(get(r, c.m2)), milestone3: sheetDate(get(r, c.m3)), lost_feedback: clean(get(r, c.lost)), comments: clean(get(r, c.comments)),
    };
    if (beforeTracking(v.created)) { skippedOld++; continue; }
    const k = keyOf(number, v.customer, v.name, v.created, v.one_time);
    const nth = seen.get(k) || 0; seen.set(k, nth + 1);
    const h = (have.get(k) || [])[nth];
    const note = v.lost_feedback && !ENDED.includes(String((h?.quoter_id ? h.status : v.status) || '').toLowerCase()) ? v.lost_feedback : null;
    if (note) v.lost_feedback = null;
    if (!h) {
      const created = v.created ? `${v.created}T12:00:00.000Z` : now;
      stmts.push(env.DB.prepare(`INSERT INTO quoter_quotes (number, name, customer, owner_name, status, won_date, one_time, monthly, currency, created_at, published_at, expected_month, milestones, milestone1, milestone2, milestone3, lost_feedback, comments, source)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sheet')`)
        .bind(number, v.name, v.customer, v.owner_name, v.status, v.won_date, v.one_time, v.monthly, currency, created, created, v.expected_month, v.milestones, v.milestone1, v.milestone2, v.milestone3, v.lost_feedback, v.comments));
      // Its row number is only known once it's in, so its history is written afterwards.
      later.push({ key: [number, v.customer, v.name, created], month: v.expected_month, note });
      added++;
    } else {
      if (v.expected_month && !h.expected_month) { log(h.id, EDITABLE.expected_month, null, v.expected_month); months++; }
      else if (v.expected_month && h.expected_month && v.expected_month !== h.expected_month) monthsDiffer++;
      if (note && !hasNote.has(`${h.id}|${note}`)) { log(h.id, 'Note', null, null, note); hasNote.add(`${h.id}|${note}`); notes++; }
      // A note copied into "If lost" by an earlier load, on a quote that wasn't lost, comes out of there.
      if (note && h.lost_feedback === note) stmts.push(env.DB.prepare('UPDATE quoter_quotes SET lost_feedback = NULL WHERE id = ?').bind(h.id));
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
  for (const l of later) {
    if (!l.month && !l.note) continue;
    const row = await env.DB.prepare("SELECT id FROM quoter_quotes WHERE COALESCE(number, '') = COALESCE(?, '') AND COALESCE(customer, '') = COALESCE(?, '') AND COALESCE(name, '') = COALESCE(?, '') AND created_at = ? AND source = 'sheet' ORDER BY id DESC")
      .bind(...l.key).first();
    if (!row) continue;
    if (l.month) { log(row.id, EDITABLE.expected_month, null, l.month); months++; }
    if (l.note) { log(row.id, 'Note', null, null, l.note); notes++; }
  }
  for (let i = 0; i < logs.length; i += 50) await env.DB.batch(logs.slice(i, i + 50));
  if (months || added) await setState(env, 'cashflow_dirty', '1').catch(() => {});
  return { added, updated, skipped, beforeTracking: skippedOld, months, monthsDiffer, notes };
}

