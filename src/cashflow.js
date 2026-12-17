// The finance manager's cash flow spreadsheet in Google Sheets: its "Quoted Orders" tab is filled from
// the hub's quote status. Each UK quote is a row: quote number, customer, value, expected order date (the
// first of the expected month, for pending quotes), the share of it invoiced first (the initial milestone,
// as a fraction), and its status. The tab's own sums (customer terms, expected payment date, GBP) are
// written alongside, so the sheet's other tabs carry on as before.
//
// The hub writes with its Google account, so the spreadsheet has to be shared with that account as an
// editor, and the Google Sheets API turned on in the account's Google Cloud project.
import { getState, setState } from './sync.js';
import { accountEmail } from './library.js';

export const DEFAULT_SHEET = '15R4xukbxCCN_5g3K28xOJf8b1Jjdqp4nK4j0GCmGL4M';
export const DEFAULT_TAB = 'Quoted Orders';
const SEND_EVERY_MS = 15 * 60_000;
export const STATUS_NAMES = { draft: 'Draft', pending: 'Pending', accepted: 'Accepted', ordered: 'Ordered', won: 'Won', fulfilled: 'Fulfilled', lost: 'Lost', expired: 'Expired', declined: 'Declined' };

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const sheetIdOf = (v) => String(v || '').match(/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/)?.[1] || (/^[A-Za-z0-9_-]{20,}$/.test(String(v || '').trim()) ? String(v).trim() : null);

export async function config(env) {
  let c = {};
  try { c = JSON.parse((await getState(env, 'cashflow_sheet')) || '{}') || {}; } catch { c = {}; }
  return { sheet: c.sheet || DEFAULT_SHEET, tab: c.tab || DEFAULT_TAB, on: c.on !== false };
}

// The share of a quote invoiced first, as a fraction: from Quoter's order acknowledgement line, or the
// first part of the milestone allocation sales gave ("50/40/10", "70/30", "0.5", "100%").
export function initialShare(r) {
  if (r.oa_pct != null && Number.isFinite(Number(r.oa_pct)) && Number(r.oa_pct) > 0) return Math.round(Number(r.oa_pct) * 100) / 10000;
  const first = String(r.milestones || '').trim().split(/[/,;\s]+/)[0];
  if (!first) return null;
  const x = Number(first.replace('%', ''));
  if (!Number.isFinite(x) || x <= 0) return null;
  const f = x > 1 || /%/.test(first) ? x / 100 : x;
  return f > 0 && f <= 1 ? Math.round(f * 10000) / 10000 : null;
}

// Every UK quote, in the order they were made, as the tab's rows.
export async function rowsFor(env) {
  const QS = await import('./quotestatus.js');
  const { results } = await env.DB.prepare("SELECT * FROM quoter_quotes WHERE hidden = 0 AND status != 'draft' AND COALESCE(currency, 'GBP') != 'ZAR'").all();
  const rate = await (await import('./money.js')).eurRate(env);
  await QS.annotate(env, results);
  await QS.markNotInQuoter(env, results);
  const rows = results.filter((r) => !r.dup_of && !r.not_in_quoter)
    .sort((a, b) => String(a.published_at || a.created_at || '').localeCompare(String(b.published_at || b.created_at || '')) || String(a.number || '').localeCompare(String(b.number || '')) || a.id - b.id);
  return rows.map((r) => {
    let oa = null;
    try { const ms = r.milestones_quoted ? JSON.parse(r.milestones_quoted) : null; const o = (ms || []).filter((m) => /order acknowledg/i.test(m.text)); oa = o.length ? o.reduce((t, m) => t + (Number(m.pct) || 0), 0) : null; } catch { oa = null; }
    // Only quotes still waiting for an order count towards the cash flow, so only they have an expected order date.
    const counts = r.status === 'pending' && !r.stale;
    // A quote in euros: its value in pounds in C (at the hub's euro rate), and in euros in I.
    const eur = String(r.currency || '').toUpperCase() === 'EUR';
    return {
      number: r.number || '', customer: r.customer || '', value: eur ? (rate && r.one_time != null ? Math.round(r.one_time * rate * 100) / 100 : '') : r.one_time ?? 0,
      euros: eur ? r.one_time ?? '' : '',
      date: counts && r.expected_month ? `${r.expected_month}-01` : '',
      share: initialShare({ oa_pct: oa, milestones: r.milestones }) ?? '',
      status: STATUS_NAMES[r.status] || r.status || '',
    };
  });
}

let tokenCache = null;
async function token(env) {
  if (tokenCache && tokenCache.until > Date.now()) return tokenCache.token;
  const { googleToken } = await import('./pow.js');
  tokenCache = { token: await googleToken(env), until: Date.now() + 45 * 60_000 };
  return tokenCache.token;
}
async function sheets(env, path, init = {}) {
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${path}`, { ...init, headers: { Authorization: `Bearer ${await token(env)}`, 'content-type': 'application/json', ...(init.headers || {}) } });
  if (res.status === 401) tokenCache = null;
  const text = await res.text();
  if (!res.ok) {
    let message = text.slice(0, 200);
    try { message = JSON.parse(text).error?.message || message; } catch { /* not JSON */ }
    if (res.status === 403 && /not been used|disabled/i.test(message)) message = `the Google Sheets API isn't turned on for the hub's Google account's project. ${message}`;
    else if (res.status === 403 || res.status === 404) message = `the hub's Google account (${accountEmail(env) || 'see the settings'}) can't open the spreadsheet: share it with that account as an editor. ${message}`;
    throw Object.assign(new Error(`Google Sheets ${res.status}: ${message}`), { status: res.status });
  }
  return text ? JSON.parse(text) : {};
}
const range = (tab, a1) => `'${String(tab).replace(/'/g, "''")}'!${a1}`;

// Writes the tab: A to H for each quote (with the tab's own sums in F, G and H), and J, the status.
// I is the value in euros, for quotes in euros (their pounds, in C, at the hub's euro rate). Rows below
// the last quote are cleared, so nothing old is left behind.
export async function send(env, { force = false } = {}) {
  const c = await config(env);
  const rows = await rowsFor(env);
  const sig = JSON.stringify([c.sheet, c.tab, rows]);
  const sigHash = (await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sig)));
  const hash = [...new Uint8Array(sigHash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  const last = JSON.parse((await getState(env, 'cashflow_sent')) || '{}');
  if (!force && last.hash === hash) { await setState(env, 'cashflow_dirty', ''); return { unchanged: true, rows: rows.length }; }
  const n = rows.length;
  const main = rows.map((r, i) => {
    const at = i + 2;
    return [r.number, r.customer, r.value, r.date, r.share, `=SUMIF(Terms!A:A,B${at},Terms!B:B)`, `=IF(D${at}="",,D${at}+F${at})`, `=C${at}*E${at}`];
  });
  const status = rows.map((r) => [r.status]);
  const data = n ? [{ range: range(c.tab, `A2:H${n + 1}`), values: main }, { range: range(c.tab, `I2:J${n + 1}`), values: rows.map((r) => [r.euros, r.status]) }] : [];
  if (data.length) await sheets(env, `${encodeURIComponent(c.sheet)}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data }) });
  const below = Math.max(n + 2, 2);
  const upTo = Math.max(below + 10, (last.rows || 0) + 2, 3000);
  await sheets(env, `${encodeURIComponent(c.sheet)}/values:batchClear`, { method: 'POST', body: JSON.stringify({ ranges: [range(c.tab, `A${below}:H${upTo}`), range(c.tab, `I${below}:J${upTo}`)] }) });
  const out = { hash, rows: n, at: new Date().toISOString(), counted: rows.filter((r) => r.date).length };
  await setState(env, 'cashflow_sent', JSON.stringify(out));
  await setState(env, 'cashflow_dirty', '');
  await setState(env, 'cashflow_error', '');
  return out;
}

// The background run: soon after a change in the hub, and every 15 minutes anyway (Quoter's own changes of
// status arrive any time). Nothing is sent to Google when the rows are as they were last sent.
export async function run(env) {
  const c = await config(env);
  if (!c.on || !env.GOOGLE_SERVICE_ACCOUNT) return { skipped: 'off' };
  const lastTry = Number((await getState(env, 'cashflow_tried')) || 0);
  const dirty = Boolean(await getState(env, 'cashflow_dirty'));
  if (Date.now() - lastTry < (dirty ? 2 * 60_000 : SEND_EVERY_MS)) return { skipped: 'recently' };
  await setState(env, 'cashflow_tried', String(Date.now()));
  try { return await send(env); } catch (err) { await setState(env, 'cashflow_error', String(err.message).slice(0, 400)); throw err; }
}

export async function status(env, viewer) {
  if (!viewer?.isAdmin) throw refuse('Admin only.', 403);
  const c = await config(env);
  const last = JSON.parse((await getState(env, 'cashflow_sent')) || '{}');
  return { ...c, link: `https://docs.google.com/spreadsheets/d/${c.sheet}/edit`, account: accountEmail(env), sentAt: last.at || null, rows: last.rows ?? null, counted: last.counted ?? null,
    error: (await getState(env, 'cashflow_error')) || null, configured: Boolean(env.GOOGLE_SERVICE_ACCOUNT) };
}

export async function save(env, viewer, { sheet, tab, on }) {
  if (!viewer?.isAdmin) throw refuse('Admin only.', 403);
  const id = sheetIdOf(sheet);
  if (!id) throw refuse('Paste the spreadsheet\'s link.');
  const name = String(tab || '').trim().slice(0, 100) || DEFAULT_TAB;
  await setState(env, 'cashflow_sheet', JSON.stringify({ sheet: id, tab: name, on: on !== false }));
  await setState(env, 'cashflow_dirty', '1');
  return status(env, viewer);
}

// Sends it now, from the settings, and says how it went.
export async function sendNow(env, viewer) {
  if (!viewer?.isAdmin) throw refuse('Admin only.', 403);
  try { await send(env, { force: true }); } catch (err) { await setState(env, 'cashflow_error', String(err.message).slice(0, 400)); throw refuse(err.message, 502); }
  return status(env, viewer);
}
