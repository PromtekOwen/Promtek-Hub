// Quote items in Jira follow their quotes in Quoter. A Quoter quote's number is its Jira Quote item's key, and
// when a quote changes in Quoter the item is moved on: Quote In Progress → Quote Sent once it's sent, then
// Quote Accepted, Quote Rejected or Quote Expired as it ends. Items only ever move forward (never back from
// Sent to In Progress, say), and a cancelled or on-hold quote is left alone. Each move waits in a queue, tried a few at
// a time, so no run makes too many calls to Jira; ones Jira won't make are kept with its reason.

import { jira, moveViaAdmin } from './jira.js';
import { WON } from './quotestatus.js';

export const STATUS = { sent: 'Quote Sent', accepted: 'Quote Accepted', rejected: 'Quote Rejected', expired: 'Quote Expired', inProgress: 'Quote In Progress' };
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
// How far along each status is; an item is only moved to a later one.
const RANK = { 'quote request': 0, 'quote in progress': 1, 'on hold': 1, 'quote on hold': 1, 'quote sent': 2, 'quote rejected': 3, 'quote expired': 3, 'quote accepted': 4 };
// Left alone: cancelled, and on hold (someone put it there on purpose).
const NEVER = ['quote cancelled', 'quote canceled', 'on hold', 'quote on hold'];
const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const MAX_TRIES = 4;
const WAIT_MINUTES = 30;
// A quote's number is its Jira key, sometimes with its revision after it ("ABC-123 V2").
export const keyOf = (number) => { const k = String(number || '').trim().toUpperCase().replace(/[\s_-]*V\d+$/, ''); return KEY.test(k) ? k : null; };

export async function isOn(env) {
  const r = await env.DB.prepare("SELECT value FROM sync_state WHERE key = 'quote_jira_moves'").first().catch(() => null);
  return r?.value !== 'off';
}
export async function setOn(env, viewer, on) {
  if (!(viewer?.isAdmin || viewer?.tileAdmin?.includes('sales'))) throw Object.assign(new Error('Only admins and the Sales tile\'s admins can change this.'), { status: 403 });
  await env.DB.prepare("INSERT OR REPLACE INTO sync_state (key, value) VALUES ('quote_jira_moves', ?)").bind(on ? 'on' : 'off').run();
  return { on: Boolean(on) };
}

// A quote changed in Quoter: its Jira item is looked at again.
export async function queue(env, number) {
  const key = keyOf(number);
  if (!key) return false;
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO quote_jira_moves (number, due_at, attempts, error, updated_at) VALUES (?, ?, 0, NULL, ?)
    ON CONFLICT(number) DO UPDATE SET due_at = excluded.due_at, attempts = 0, error = NULL, updated_at = excluded.updated_at`).bind(key, now, now).run().catch(() => {});
  return true;
}

// Where a Jira Quote item should be, from every Quoter quote with its number (one number can cover a few
// revisions): Accepted if any was won; otherwise from the latest one: Rejected if lost, Expired if expired,
// Sent once sent. Drafts and quotes only published (not sent) don't move it.
export function targetFor(quotes) {
  const live = quotes.filter((q) => q.status && q.status !== 'draft');
  if (live.some((q) => WON.includes(q.status))) return STATUS.accepted;
  const latest = [...live].sort((a, b) => String(b.quoter_updated_at || b.created_at || '').localeCompare(String(a.quoter_updated_at || a.created_at || '')))[0];
  if (!latest) return null;
  if (latest.status === 'lost' || latest.status === 'declined') return STATUS.rejected;
  if (latest.status === 'expired') return STATUS.expired;
  if (latest.status === 'pending' && /^sent/i.test(latest.stage || '')) return STATUS.sent;
  return null;
}

// The step towards the target from where the item is now, when Jira has no move straight there.
const stepFrom = (now) => (RANK[now] === 0 ? STATUS.inProgress : RANK[now] === 1 ? STATUS.sent : null);

async function moveOne(env, key, target, call) {
  const issue = await call(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=status,issuetype`);
  if (!issue?.fields) return { done: true, note: 'not found in Jira' };
  if (norm(issue.fields.issuetype?.name) !== 'quote') return { done: true, note: `${key} isn't a Quote item` };
  let now = norm(issue.fields.status?.name);
  const goal = norm(target);
  if (now === goal) return { done: true, note: `already ${target}` };
  if (NEVER.includes(now)) return { done: true, note: `left alone (${issue.fields.status?.name})` };
  if ((RANK[goal] ?? 0) <= (RANK[now] ?? -1)) return { done: true, note: `left at ${issue.fields.status?.name}` };
  const path = [];
  for (let hop = 0; hop < 3 && now !== goal; hop++) {
    const { transitions = [] } = (await call(`/rest/api/3/issue/${encodeURIComponent(key)}/transitions`)) || {};
    const step = stepFrom(now);
    const t = transitions.find((x) => norm(x.to?.name) === goal) || (step && transitions.find((x) => norm(x.to?.name) === norm(step)));
    if (!t) {
      // No way there in the regular flow: through Admin, straight to the target.
      const via = await moveViaAdmin(call, key, (x) => norm(x.to?.name) === goal, { offered: transitions }).catch((e) => ({ failed: e.message }));
      if (via && !via.failed) { path.push('Admin', via.to?.name); now = goal; break; }
      const offered = transitions.map((x) => x.to?.name).filter(Boolean).join(', ') || 'nothing';
      return { done: false, error: via?.failed || `Jira has no move from ${issue.fields.status?.name || now} towards ${target} (it offers ${offered})`, path };
    }
    await call(`/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: t.id } }) });
    path.push(t.to?.name);
    now = norm(t.to?.name);
  }
  return now === goal ? { done: true, moved: path } : { done: false, error: `stopped at ${path.at(-1)}`, path };
}

// Works through what's waiting: from the scheduled sync (a few each time) or straight after a Quoter delivery.
export async function run(env, { calls = 20, numbers = null } = {}) {
  if (!(await isOn(env))) return { off: true };
  const now = new Date().toISOString();
  const waitBefore = new Date(Date.now() - WAIT_MINUTES * 60_000).toISOString();
  const rows = numbers
    ? numbers.map(keyOf).filter(Boolean).map((number) => ({ number }))
    : (await env.DB.prepare(`SELECT number FROM quote_jira_moves WHERE due_at IS NOT NULL AND attempts < ? AND (attempts = 0 OR updated_at < ?) ORDER BY due_at LIMIT 12`)
      .bind(MAX_TRIES, waitBefore).all().catch(() => ({ results: [] }))).results;
  let left = calls;
  const call = async (path, opts) => { if (left-- <= 0) throw Object.assign(new Error('out of calls'), { outOfCalls: true }); return jira(env, path, opts); };
  const out = { moved: [], left: [], failed: [] };
  for (const { number } of rows) {
    if (left < 4) break;
    const { results: like } = await env.DB.prepare("SELECT number, status, stage, quoter_updated_at, created_at FROM quoter_quotes WHERE UPPER(TRIM(number)) LIKE ? || '%'").bind(number).all();
    const quotes = like.filter((q) => keyOf(q.number) === number);
    const target = targetFor(quotes);
    const finish = (sets, args) => env.DB.prepare(`UPDATE quote_jira_moves SET ${sets}, updated_at = ? WHERE number = ?`).bind(...args, now, number).run().catch(() => {});
    if (!target) { await finish('due_at = NULL, target = NULL, error = NULL', []); continue; }
    try {
      const r = await moveOne(env, number, target, call);
      if (r.done) {
        await finish('due_at = NULL, target = ?, error = NULL, last_note = ?, moved_at = CASE WHEN ? THEN ? ELSE moved_at END',
          [target, r.moved ? `Moved to ${r.moved.join(' → ')}` : r.note, r.moved ? 1 : 0, now]);
        (r.moved ? out.moved : out.left).push({ number, target, note: r.moved ? r.moved.join(' → ') : r.note });
      } else {
        await finish('attempts = attempts + 1, target = ?, error = ?', [target, r.error]);
        out.failed.push({ number, target, error: r.error });
      }
    } catch (err) {
      if (err.outOfCalls) break;
      await finish('attempts = attempts + 1, target = ?, error = ?', [target, String(err.message).slice(0, 300)]);
      out.failed.push({ number, target, error: err.message });
    }
  }
  return out;
}

// For the Quote status tile: whether it's on, and what's waiting or stuck.
export async function summary(env) {
  const on = await isOn(env);
  const r = await env.DB.prepare(`SELECT
      SUM(CASE WHEN due_at IS NOT NULL AND attempts < ? THEN 1 ELSE 0 END) AS waiting,
      SUM(CASE WHEN due_at IS NOT NULL AND attempts >= ? THEN 1 ELSE 0 END) AS stuck,
      MAX(moved_at) AS last_moved FROM quote_jira_moves`).bind(MAX_TRIES, MAX_TRIES).first().catch(() => null);
  if (!r) return { on, ready: false };
  const { results: stuck } = await env.DB.prepare('SELECT number, target, error FROM quote_jira_moves WHERE due_at IS NOT NULL AND attempts >= ? ORDER BY updated_at DESC LIMIT 20')
    .bind(MAX_TRIES).all().catch(() => ({ results: [] }));
  return { on, ready: true, waiting: r.waiting || 0, stuckCount: r.stuck || 0, lastMoved: r.last_moved || null, stuck };
}
