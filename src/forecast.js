// Workload ahead: how many hours of engineering the won and likely quotes will bring, month by month,
// against the hours each selling department has planned for customer work.
//
// Hours per pound are learned from finished orders: a won quote's number is on its order Epic in Jira,
// and every worklog the hub holds is traced to its order through the order's items. Quotes still pending
// count at their likelihood of being won; won orders still open count for what's left of their hours.
import { buildModel, typeOf, isWon } from '../public/quote-likelihood.js';
import { model as perfModel, mustSee, DEPARTMENTS } from './performance.js';
import { londonDate } from './sync.js';

const SELL = DEPARTMENTS.filter((d) => d.sellable);
const AHEAD = 6;              // months shown
const SPREAD = 12;            // months a job's hours can run over
const PRIOR_VALUE = 30000;    // value's worth of weight the overall rate has against a kind of quote's own
const PRIOR_HOURS = 100;      // hours' worth of weight the overall split has against a kind of quote's own
const NO_ORDER_DAYS = 120;    // a won quote with no order after this long is taken to need no engineering
const KEY = /[A-Z][A-Z0-9]*-\d+/g;

export const keysIn = (t) => [...new Set(String(t || '').toUpperCase().match(KEY) || [])];
export const keyOf = (n) => keysIn(n)[0] || null;
const countryOf = (r) => (r.currency === 'ZAR' ? 'sa' : 'uk');
const ym = (d) => String(d || '').slice(0, 7);
export function addMonths(m, n) {
  const [y, mo] = m.split('-').map(Number);
  const t = y * 12 + (mo - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
const monthsBetween = (a, b) => { const [y1, m1] = a.split('-').map(Number); const [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1); };
const addDays = (d, n) => new Date(Date.parse(`${String(d).slice(0, 10)}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Hours logged on each order, by person and month. An item belongs to an order through the WIP items
// (open and recent orders) or the finished-jobs record (older ones); time on the Epic itself counts too.
async function orderHours(env) {
  const { results } = await env.DB.prepare(
    `SELECT m.order_id, l.account_id, substr(l.work_date, 1, 7) AS month, SUM(l.seconds) AS seconds
     FROM xp_ledger l JOIN (
       SELECT issue_id, order_id FROM wip_items
       UNION SELECT issue_id, epic_id AS order_id FROM completed_jobs WHERE epic_id IS NOT NULL
       UNION SELECT issue_id, issue_id AS order_id FROM wip_orders
     ) m ON m.issue_id = l.issue_id
     GROUP BY m.order_id, l.account_id, month`
  ).all();
  return results;
}

// Pure: everything worked out from the rows read. Exported so it can be checked on its own.
export function plan({ quotes, orders, hours, deptOf, departments, today, ahead = AHEAD }) {
  const now = ym(today);
  const months = Array.from({ length: ahead }, (_, i) => addMonths(now, i));
  const deptIds = SELL.map((d) => d.id);
  const blank = () => Object.fromEntries([...deptIds, 'other'].map((d) => [d, 0]));

  // Hours on each order, by department and by month.
  const perOrder = new Map();
  for (const h of hours) {
    const o = perOrder.get(h.order_id) || { total: 0, dept: blank(), byMonth: new Map() };
    const hrs = (h.seconds || 0) / 3600;
    const d = deptOf(h.account_id);
    o.total += hrs; o.dept[deptIds.includes(d) ? d : 'other'] += hrs;
    o.byMonth.set(h.month, (o.byMonth.get(h.month) || 0) + hrs);
    perOrder.set(h.order_id, o);
  }
  // Orders by the quote numbers on them.
  const ordersByKey = new Map();
  for (const o of orders) for (const k of keysIn(o.quote_no)) { if (!ordersByKey.has(k)) ordersByKey.set(k, []); ordersByKey.get(k).push(o); }

  // Won quotes, grouped by Jira key (revisions and re-quotes share one), as one job each.
  const live = quotes.filter((q) => q.status !== 'draft' && !q.hidden);
  const jobs = new Map();
  for (const q of live.filter(isWon)) {
    const k = keyOf(q.number);
    if (!k) continue;
    const j = jobs.get(k) || { key: k, value: 0, quotes: [], won: null };
    j.value += q.one_time || 0; j.quotes.push(q);
    if (q.won_date && (!j.won || q.won_date < j.won)) j.won = q.won_date;
    jobs.set(k, j);
  }
  for (const j of jobs.values()) {
    const big = [...j.quotes].sort((a, b) => (b.one_time || 0) - (a.one_time || 0))[0];
    j.kind = typeOf(big.name); j.customer = big.customer; j.name = big.name;
    j.orders = ordersByKey.get(j.key) || [];
    j.done = j.orders.length > 0 && j.orders.every((o) => o.done_at);
    j.hours = { total: 0, dept: blank(), byMonth: new Map() };
    for (const o of j.orders) {
      const h = perOrder.get(o.issue_id);
      if (!h) continue;
      j.hours.total += h.total;
      for (const d of Object.keys(h.dept)) j.hours.dept[d] += h.dept[d];
      for (const [m, v] of h.byMonth) j.hours.byMonth.set(m, (j.hours.byMonth.get(m) || 0) + v);
    }
  }

  // What's learned from finished jobs: hours per pound, how they split between departments, and how they spread over the months after winning.
  const learn = [...jobs.values()].filter((j) => j.done && j.hours.total > 0 && j.value > 0);
  const sumV = learn.reduce((t, j) => t + j.value, 0), sumH = learn.reduce((t, j) => t + j.hours.total, 0);
  const overall = sumV ? sumH / sumV : 0;
  const overallSplit = blank();
  for (const j of learn) for (const d of Object.keys(overallSplit)) overallSplit[d] += j.hours.dept[d];
  for (const d of Object.keys(overallSplit)) overallSplit[d] = sumH ? overallSplit[d] / sumH : 1 / 4;
  const kinds = new Map();
  for (const j of learn) {
    const k = kinds.get(j.kind) || { kind: j.kind, n: 0, value: 0, hours: 0, dept: blank() };
    k.n++; k.value += j.value; k.hours += j.hours.total;
    for (const d of Object.keys(k.dept)) k.dept[d] += j.hours.dept[d];
    kinds.set(j.kind, k);
  }
  const rateOf = (kind) => { const k = kinds.get(kind); return k ? (k.hours + PRIOR_VALUE * overall) / (k.value + PRIOR_VALUE) : overall; };
  const splitOf = (kind) => {
    const k = kinds.get(kind), out = {};
    for (const d of Object.keys(overallSplit)) out[d] = k ? (k.dept[d] + PRIOR_HOURS * overallSplit[d]) / (k.hours + PRIOR_HOURS) : overallSplit[d];
    return out;
  };
  const profile = Array(SPREAD).fill(0);
  for (const j of learn) {
    if (!j.won) continue;
    for (const [m, v] of j.hours.byMonth) profile[Math.min(SPREAD - 1, Math.max(0, monthsBetween(ym(j.won), m)))] += v;
  }
  const pTotal = profile.reduce((t, x) => t + x, 0);
  const spread = pTotal ? profile.map((x) => x / pTotal) : [0.4, 0.3, 0.15, 0.1, 0.05, ...Array(SPREAD - 5).fill(0)];
  // The share of a job's hours still to come, from a given month after winning.
  const tail = (from) => spread.slice(Math.max(0, from)).reduce((t, x) => t + x, 0);

  const grid = new Map(months.map((m) => [m, { committed: blank(), likely: blank() }]));
  const put = (which, startOffset, firstMonth, hoursTotal, split) => {
    // hoursTotal spread over months from firstMonth, following the profile from startOffset on.
    const rest = tail(startOffset);
    if (!rest || hoursTotal <= 0) return;
    for (let i = 0; startOffset + i < SPREAD; i++) {
      const m = addMonths(firstMonth, i);
      const cell = grid.get(m);
      if (!cell) continue;
      const share = spread[startOffset + i] / rest;
      for (const d of Object.keys(split)) cell[which][d] += hoursTotal * share * split[d];
    }
  };

  // Won and still running: what's left of the hours a job like it takes.
  const running = [];
  for (const j of jobs.values()) {
    if (j.done || !j.won) continue;
    const age = Math.round((Date.parse(today) - Date.parse(j.won)) / 86_400_000);
    if (!j.orders.length && age > NO_ORDER_DAYS) continue;
    const expected = j.value * rateOf(j.kind);
    const left = Math.max(0, expected - j.hours.total);
    if (left <= 0) continue;
    const offset = Math.max(0, monthsBetween(ym(j.won), now));
    if (offset >= SPREAD) continue;
    // Split what's left by what's still to come for each department, as far as can be told.
    const split = splitOf(j.kind);
    put('committed', offset, now, left, split);
    running.push({ key: j.key, customer: j.customer, name: j.name, kind: j.kind, value: j.value, expected, logged: j.hours.total, left, hasOrder: j.orders.length > 0 });
  }

  // Pending: hours a job like it takes, times its likelihood, from when it's likely to be won.
  const M = buildModel(live, today);
  const winDays = [...jobs.values()].flatMap((j) => j.quotes).filter((q) => q.won_date && (q.published_at || q.created_at))
    .map((q) => Math.max(0, Math.round((Date.parse(q.won_date) - Date.parse(String(q.published_at || q.created_at).slice(0, 10))) / 86_400_000))).sort((a, b) => a - b);
  const medianWin = winDays.length ? winDays[Math.floor(winDays.length / 2)] : 14;
  const pending = [];
  // Revisions and alternatives share a Jira key and only one of them will be ordered, so each key counts once, at its largest.
  const byKey = new Map();
  for (const q of live.filter((x) => x.status === 'pending')) {
    const k = keyOf(q.number) || `#${q.id}`;
    const p = q.confidence != null ? q.confidence : M.likelihood(q).p;
    const e = (q.one_time || 0) * rateOf(typeOf(q.name)) * p;
    if (!byKey.has(k) || e > byKey.get(k).e) byKey.set(k, { q, e });
  }
  for (const { q } of byKey.values()) {
    const p = q.confidence != null ? q.confidence : M.likelihood(q).p;
    const kind = typeOf(q.name);
    const hoursIf = (q.one_time || 0) * rateOf(kind);
    if (hoursIf <= 0 || p <= 0) continue;
    const created = String(q.published_at || q.created_at || today).slice(0, 10);
    let start = q.expected_month && q.expected_month >= now ? q.expected_month.slice(0, 7) : ym(addDays(created, medianWin));
    if (start < now) start = now;
    put('likely', 0, start, hoursIf * p, splitOf(kind));
    pending.push({ id: q.id, number: q.number, customer: q.customer, name: q.name, kind, value: q.one_time || 0, likelihood: p, set: q.confidence != null, hoursIf, expected: hoursIf * p, start, expectedMonth: q.expected_month || null });
  }

  // Planned hours for customer work, a month, per department.
  const planned = Object.fromEntries(SELL.map((d) => {
    const dep = departments.find((x) => x.id === d.id);
    return [d.id, dep ? (dep.billableHours || 0) * (dep.settings?.plannedUtilisation ?? 0.75) / 12 : 0];
  }));

  // Hours logged on orders in each of the last six months, for comparison.
  const past = Array.from({ length: 6 }, (_, i) => addMonths(now, i - 6));
  const pastHours = new Map(past.map((m) => [m, blank()]));
  for (const h of hours) { const c = pastHours.get(h.month); if (c) { const d = deptOf(h.account_id); c[deptIds.includes(d) ? d : 'other'] += (h.seconds || 0) / 3600; } }

  // How much of the history could be traced: won jobs old enough to have finished, with an order and with time on it.
  const old = [...jobs.values()].filter((j) => j.won && (Date.parse(today) - Date.parse(j.won)) / 86_400_000 > NO_ORDER_DAYS);
  const coverage = {
    wonJobs: old.length, withOrder: old.filter((j) => j.orders.length).length, withHours: old.filter((j) => j.hours.total > 0).length,
    learnedFrom: learn.length, value: sumV, hours: sumH,
  };

  return {
    months, departments: SELL.map((d) => ({ id: d.id, name: d.name, planned: planned[d.id] })),
    grid: months.map((m) => ({ month: m, ...grid.get(m) })),
    past: past.map((m) => ({ month: m, hours: pastHours.get(m) })),
    rates: { overall, perThousand: overall * 1000, kinds: [...kinds.values()].map((k) => ({ kind: k.kind, n: k.n, value: k.value, hours: k.hours, used: rateOf(k.kind) * 1000 })).sort((a, b) => b.value - a.value) },
    spread: spread.slice(0, 6),
    coverage,
    running: running.sort((a, b) => b.left - a.left).slice(0, 15),
    pending: pending.sort((a, b) => b.expected - a.expected).slice(0, 15),
    totals: { running: running.reduce((t, r) => t + r.left, 0), pending: pending.reduce((t, r) => t + r.expected, 0), pendingCount: pending.length },
  };
}

export async function forecast(env, viewer, { country } = {}) {
  mustSee(viewer);
  country = country === 'sa' ? 'sa' : 'uk';
  const today = londonDate();
  const [{ results: all }, { results: orders }, { results: older }, hours, m] = await Promise.all([
    env.DB.prepare('SELECT * FROM quoter_quotes WHERE hidden = 0').all(),
    env.DB.prepare('SELECT issue_id, issue_key, quote_no, created, done_at FROM wip_orders WHERE quote_no IS NOT NULL AND COALESCE(gone, 0) = 0').all(),
    // Orders from before the WIP was read from Jira are all finished.
    env.DB.prepare("SELECT issue_id, issue_key, quote_no, created, COALESCE(created, '0') AS done_at FROM wip_old_orders WHERE quote_no IS NOT NULL").all(),
    orderHours(env),
    perfModel(env, country),
  ]);
  const dept = new Map(m.people.map((p) => [p.account_id, p.department]));
  // People from the other country still did the work; their department comes from their own country's figures.
  const other = await perfModel(env, country === 'uk' ? 'sa' : 'uk').catch(() => null);
  for (const p of other?.people || []) if (!dept.has(p.account_id)) dept.set(p.account_id, p.department);
  // Quotes sharing a number count once, and pending quotes no one has touched for two months are left out, as on the Quote status tab.
  await (await import('./quotestatus.js')).annotate(env, all, today);
  // Quotes in euros, in pounds.
  { const M = await import('./money.js'); const rate = await M.eurRate(env); all.forEach((q, i) => { all[i] = M.quoteInPounds(q, rate); }); }
  const live = all.filter((q) => !q.dup_of && !q.stale && !q.not_sent);
  const seen = new Set(orders.map((o) => o.issue_id));
  return { country, today, ...plan({ quotes: live.filter((q) => countryOf(q) === country), orders: [...orders, ...older.filter((o) => !seen.has(o.issue_id))], hours, deptOf: (id) => dept.get(id) || 'other', departments: m.departments, today }) };
}
