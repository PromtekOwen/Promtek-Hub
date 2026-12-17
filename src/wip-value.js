// The WIP as value of work against what's been invoiced and paid, over a month or any run of months.
//
// Work value is each order's value times its non admin progress (invoices and the Documentation
// Check Phase left out). Work vs Invoiced is the work value less what's been invoiced: above
// nothing, work done that isn't invoiced yet (under-invoiced); below, invoiced ahead of the work
// (over-invoiced). Work vs Paid is the same against what's been paid.
//
// Active orders (New, Work in progress, Phase Complete and the like) count in every month.
// Parked orders (On Hold, Snagging, Awaiting Payment, Documentation Check, Backlog) and finished
// ones only count in a month something happened on them: work moved on, or an invoice was raised
// or paid. A parked order that didn't count is kept to one side, so its balance isn't lost.

import { fxContext } from './money.js';
import {
  REGIONS, thisMonth, shiftMonth, monthOf, mustSee, regionArg, snapRow, liveRows, chunk, marks, IN, lower,
  overridesAndSeeds, isInvoice, isTokenInvoice, invoiceState, inPounds,
} from './wip.js';

const PARKED = ['on hold [customer]', 'on hold [promtek]', 'snagging', 'awaiting payment', 'documentation check', 'backlog'];
const FINISHED = ['done', 'archive'];
export const groupOf = (status) => {
  const s = lower(status);
  return FINISHED.includes(s) ? 'finished' : PARKED.includes(s) || s.startsWith('on hold') ? 'parked' : 'active';
};
const isMonth = (m) => /^\d{4}-\d{2}$/.test(String(m || ''));
const tiny = (v) => Math.abs(v || 0) < 0.005;
const round2 = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

// What was invoiced and paid in each month, order by order, from each invoice's own dates.
async function datedByOrder(env, region, from, to) {
  const out = new Map();
  const { results: orders } = await env.DB.prepare('SELECT issue_id, issue_key, upfront, token_only, quote_no FROM wip_orders WHERE region = ? AND customer_item = 0').bind(region).all();
  if (!orders.length) return out;
  const { over, seed } = await overridesAndSeeds(env, orders.map((o) => o.issue_key));
  const byId = new Map(orders.map((o) => [o.issue_id, o]));
  const fx = await fxContext(env);
  const value = (o) => (o.token_only ? 0 : (inPounds(over.get(o.issue_key)?.upfront ?? seed.get(o.issue_key)?.upfront ?? o.upfront ?? 0, over.get(o.issue_key), o.quote_no || seed.get(o.issue_key)?.quote_no, fx) ?? 0));
  const start = `${from}-01`, end = `${shiftMonth(to, 1)}-01`;
  for (const part of chunk(orders.map((o) => o.issue_id), IN - 4)) {
    const { results } = await env.DB.prepare(
      `SELECT order_id, issue_key, share, summary, issuetype, status, status_cat, inv_date, paid_at FROM wip_items
        WHERE level = 1 AND order_id IN (${marks(part.length)}) AND ((inv_date >= ? AND inv_date < ?) OR (paid_at >= ? AND paid_at < ?))`
    ).bind(...part, start, end, start, end).all();
    for (const i of results) {
      if (!isInvoice(i) || isTokenInvoice(i)) continue;
      const o = byId.get(i.order_id);
      const amount = value(o) * (Number(i.share) || 0);
      const st = invoiceState(i);
      const at = (m) => { const k = `${m}|${o.issue_key}`; if (!out.has(k)) out.set(k, { invoiced: 0, paid: 0, items: [] }); return out.get(k); };
      const note = String(i.summary || '').trim();
      if (st.invoiced && i.inv_date >= start && i.inv_date < end) { const g = at(monthOf(i.inv_date)); g.invoiced += amount; g.items.push({ item: i.issue_key, note, kind: 'invoiced', date: i.inv_date, amount }); }
      if (st.paid && i.paid_at >= start && i.paid_at < end) { const g = at(monthOf(i.paid_at)); g.paid += amount; g.items.push({ item: i.issue_key, note, kind: 'paid', date: String(i.paid_at).slice(0, 10), amount }); }
    }
  }
  return out;
}

// Each order's invoices that were raised but not paid by a day: what was owed then, and since when.
async function unpaidBy(env, region, day) {
  const out = new Map();
  const { results: orders } = await env.DB.prepare('SELECT issue_id, issue_key, upfront, token_only, quote_no FROM wip_orders WHERE region = ? AND customer_item = 0').bind(region).all();
  if (!orders.length) return out;
  const { over, seed } = await overridesAndSeeds(env, orders.map((o) => o.issue_key));
  const byId = new Map(orders.map((o) => [o.issue_id, o]));
  const fx = await fxContext(env);
  const value = (o) => (o.token_only ? 0 : (inPounds(over.get(o.issue_key)?.upfront ?? seed.get(o.issue_key)?.upfront ?? o.upfront ?? 0, over.get(o.issue_key), o.quote_no || seed.get(o.issue_key)?.quote_no, fx) ?? 0));
  for (const part of chunk(orders.map((o) => o.issue_id), IN - 2)) {
    const { results } = await env.DB.prepare(
      `SELECT order_id, issue_key, share, summary, issuetype, status, status_cat, inv_date, paid_at FROM wip_items
        WHERE level = 1 AND order_id IN (${marks(part.length)}) AND inv_date IS NOT NULL AND inv_date <= ? AND (paid_at IS NULL OR paid_at > ?)`
    ).bind(...part, day, `${day}T23:59:59`).all();
    for (const i of results) {
      if (!isInvoice(i) || isTokenInvoice(i)) continue;
      const st = invoiceState(i);
      if (st.cancelled || !(st.invoiced || st.paid)) continue;
      const o = byId.get(i.order_id);
      if (!out.has(o.issue_key)) out.set(o.issue_key, []);
      out.get(o.issue_key).push({ item: i.issue_key, note: String(i.summary || '').trim(), kind: 'owed', date: i.inv_date, amount: value(o) * (Number(i.share) || 0) });
    }
  }
  return out;
}

// One order's month: what it's worth and what happened to it.
export function ledgerRow(r, { dated = null, prevDone = null } = {}) {
  const money = r.value !== null && r.value !== undefined;
  const v = money ? r.value : 0;
  const workValue = money ? v * (r.work || 0) : null;
  const workIn = money && r.lastWork !== null && r.lastWork !== undefined ? v * ((r.work || 0) - r.lastWork) : null;
  const delta = (now, before) => (money && before !== null && before !== undefined ? v * ((now || 0) - before) : null);
  const invoicedIn = dated ? (money ? dated.invoiced : null) : delta(r.invoiced, r.lastInvoiced);
  const paidIn = dated ? (money ? dated.paid : null) : delta(r.paid, r.lastPaid);
  const invoicedValue = money ? v * (r.invoiced || 0) : null;
  const paidValue = money ? v * (r.paid || 0) : null;
  const group = groupOf(r.status);
  const workMoved = money ? !tiny(workIn) : r.lastWork !== null && r.lastWork !== undefined && Math.abs((r.work || 0) - r.lastWork) > 0.0001;
  const finishedNow = group === 'finished' && prevDone === false;
  const did = [workMoved && 'work done', !tiny(invoicedIn) && 'invoiced', !tiny(paidIn) && 'paid'].filter(Boolean);
  const counted = group === 'active' || did.length > 0 || finishedNow || r.isNew;
  const why = group === 'active' ? 'Active'
    : group === 'finished' ? (did.length ? `Finished, ${did.join(' and ')} this month` : finishedNow ? 'Finished this month' : 'Finished')
      : did.length ? `Parked, ${did.join(' and ')} this month` : r.isNew ? 'Parked, new this month' : 'Parked, nothing this month';
  return {
    key: r.key, org: r.org || '', title: r.title || '', status: r.status || '', division: r.division || null, value: r.value ?? null, tokens: r.tokens ?? null,
    quoteNo: r.quoteNo || null, accepted: r.accepted || null, doneAt: r.doneAt || null, isNew: Boolean(r.isNew),
    work: r.work ?? null, lastWork: r.lastWork ?? null, nonAdmin: r.nonAdmin ?? null, progress: r.progress ?? null,
    invoiced: r.invoiced ?? null, paid: r.paid ?? null,
    workValue, workIn, invoicedIn, paidIn, invoicedValue, paidValue,
    vsInvoiced: money ? workValue - invoicedValue : null, vsPaid: money ? workValue - paidValue : null,
    owed: money ? Math.max(0, invoicedValue - paidValue) : null,
    group, counted, why, finishedNow, items: dated?.items || [],
  };
}

const ZERO = () => ({
  orders: 0, active: 0, parkedCounted: 0, orderBook: 0, activeBook: 0, parkedBook: 0, workValue: 0, invoiced: 0, paid: 0, vsInvoiced: 0, vsPaid: 0, owed: 0, unrealised: 0,
  workIn: 0, invoicedIn: 0, paidIn: 0, newCount: 0, newValue: 0, finishedCount: 0, finishedValue: 0,
  parked: { orders: 0, value: 0, workValue: 0, invoiced: 0, paid: 0, vsInvoiced: 0, vsPaid: 0 },
});

// A month's totals, for everything and by division.
export function monthTotals(lines) {
  const part = (list) => {
    const t = ZERO();
    for (const l of list) {
      t.workIn += l.workIn || 0; t.invoicedIn += l.invoicedIn || 0; t.paidIn += l.paidIn || 0;
      t.owed += l.owed || 0;
      if (l.isNew) { t.newCount++; t.newValue += l.value || 0; }
      if (l.finishedNow) { t.finishedCount++; t.finishedValue += l.value || 0; }
      if (l.counted) {
        t.orders++;
        if (l.group === 'active') { t.active++; t.activeBook += l.value || 0; } else { t.parkedCounted++; t.parkedBook += l.value || 0; }
        t.orderBook += l.value || 0; t.workValue += l.workValue || 0; t.invoiced += l.invoicedValue || 0; t.paid += l.paidValue || 0;
        t.vsInvoiced += l.vsInvoiced || 0; t.vsPaid += l.vsPaid || 0;
        if (l.group === 'active') t.unrealised += (l.value || 0) - (l.workValue || 0);
      } else if (l.group === 'parked') {
        const p = t.parked;
        p.orders++; p.value += l.value || 0; p.workValue += l.workValue || 0; p.invoiced += l.invoicedValue || 0; p.paid += l.paidValue || 0;
        p.vsInvoiced += l.vsInvoiced || 0; p.vsPaid += l.vsPaid || 0;
      }
    }
    t.vsInvoicedIn = t.workIn - t.invoicedIn; t.vsPaidIn = t.workIn - t.paidIn;
    return t;
  };
  return { all: part(lines), projects: part(lines.filter((l) => l.division !== 'ServiceTeam')), service: part(lines.filter((l) => l.division === 'ServiceTeam')) };
}

// Every month from one to another, as the WIP has them, each order with its ledger line.
export async function ledgerMonths(env, region, from, to) {
  const now = thisMonth();
  const firstHub = await env.DB.prepare("SELECT MIN(month) AS m FROM wip_snapshots WHERE region = ? AND source = 'hub'").bind(region).first();
  const datedFrom = firstHub?.m || now;
  const loadFrom = shiftMonth(from, -1);
  const { results: snaps } = await env.DB.prepare('SELECT * FROM wip_snapshots WHERE region = ? AND month >= ? AND month <= ? ORDER BY month, issue_key').bind(region, loadFrom, to).all();
  const byMonth = new Map();
  for (const s of snaps) { if (s.month >= now) continue; if (!byMonth.has(s.month)) byMonth.set(s.month, []); byMonth.get(s.month).push(s); }
  const dated = to >= datedFrom ? await datedByOrder(env, region, from > datedFrom ? from : datedFrom, to) : new Map();
  const out = [];
  let prevRows = null;
  for (let m = loadFrom; m <= to; m = shiftMonth(m, 1)) {
    let rows = null;
    if (m === now) rows = await liveRows(env, region, now);
    else if (byMonth.has(m)) {
      const last = new Map((byMonth.get(shiftMonth(m, -1)) || []).map((s) => [s.issue_key, s]));
      rows = byMonth.get(m).map((s) => snapRow(s, last.get(s.issue_key), m));
    }
    if (m >= from) {
      const prevDone = prevRows ? new Map(prevRows.map((r) => [r.key, FINISHED.includes(lower(r.status))])) : null;
      const lines = rows ? rows.map((r) => ledgerRow(r, {
        dated: m >= datedFrom ? (dated.get(`${m}|${r.key}`) || { invoiced: 0, paid: 0, items: [] }) : null,
        prevDone: prevDone ? (prevDone.has(r.key) ? prevDone.get(r.key) : false) : null,
      })) : null;
      out.push({ month: m, live: m === now, hasOrders: Boolean(rows?.length), dated: m >= datedFrom, hasPrev: Boolean(prevRows), lines, totals: lines ? monthTotals(lines) : null });
    }
    prevRows = rows;
  }
  return out;
}

// One order over a run of months: where it started and ended, and what happened in between.
function orderOver(monthsList) {
  const map = new Map();
  monthsList.forEach((mo, i) => {
    for (const l of mo.lines || []) {
      let o = map.get(l.key);
      if (!o) {
        o = { ...l, workIn: 0, invoicedIn: 0, paidIn: 0, monthsCounted: 0, counted: false, isNew: false, finishedNow: false, items: [], firstIndex: i,
          start: { work: l.lastWork, workValue: l.lastWork === null || l.value === null ? null : l.value * l.lastWork } };
        map.set(l.key, o);
      }
      Object.assign(o, { status: l.status, group: l.group, why: l.why, work: l.work, nonAdmin: l.nonAdmin, progress: l.progress, invoiced: l.invoiced, paid: l.paid,
        workValue: l.workValue, invoicedValue: l.invoicedValue, paidValue: l.paidValue, vsInvoiced: l.vsInvoiced, vsPaid: l.vsPaid, owed: l.owed, doneAt: l.doneAt,
        countedAtEnd: l.counted, lastIndex: i, division: l.division, value: l.value });
      o.workIn += l.workIn || 0; o.invoicedIn += l.invoicedIn || 0; o.paidIn += l.paidIn || 0;
      if (l.counted) { o.monthsCounted++; o.counted = true; }
      if (l.isNew) o.isNew = true;
      if (l.finishedNow) o.finishedNow = true;
      o.items.push(...l.items.map((x) => ({ ...x, month: mo.month })));
    }
  });
  const last = monthsList.length - 1;
  return [...map.values()].map((o) => ({ ...o, gone: o.lastIndex !== last }));
}

const sumUp = (list) => {
  const t = ZERO();
  for (const x of list) {
    for (const k of ['workIn', 'invoicedIn', 'paidIn', 'newCount', 'newValue', 'finishedCount', 'finishedValue']) t[k] += x[k] || 0;
  }
  t.vsInvoicedIn = t.workIn - t.invoicedIn; t.vsPaidIn = t.workIn - t.paidIn;
  return t;
};

// The figures for a run of months: what happened in them added up, and where things stood at each end.
export async function period(env, viewer, { region, from, to, lines = false } = {}) {
  mustSee(viewer);
  region = regionArg(region);
  const now = thisMonth();
  to = isMonth(to) && to <= now ? to : now;
  if (from === 'all') {
    // From the first month the WIP has.
    const first = await env.DB.prepare('SELECT MIN(m) AS m FROM (SELECT MIN(month) AS m FROM wip_snapshots WHERE region = ? UNION ALL SELECT MIN(month) AS m FROM wip_history WHERE region = ?)').bind(region, region).first();
    from = first?.m || to;
  }
  from = isMonth(from) && from <= to ? from : to;
  const all = await ledgerMonths(env, region, shiftMonth(from, -1), to);
  const before = all[0];
  const list = all.slice(1);
  const withOrders = list.filter((m) => m.lines);
  const end = list[list.length - 1];
  const totals = {};
  for (const d of ['all', 'projects', 'service']) {
    const flows = sumUp(withOrders.map((m) => m.totals[d]));
    const e = end.totals?.[d] || null;
    const s = before.totals?.[d] || null;
    totals[d] = {
      ...flows,
      ...(e ? { orders: e.orders, active: e.active, parkedCounted: e.parkedCounted, orderBook: e.orderBook, activeBook: e.activeBook, parkedBook: e.parkedBook, workValue: e.workValue, invoiced: e.invoiced, paid: e.paid,
        vsInvoiced: e.vsInvoiced, vsPaid: e.vsPaid, owed: e.owed, unrealised: e.unrealised, parked: e.parked } : {}),
      start: s ? { vsInvoiced: s.vsInvoiced, vsPaid: s.vsPaid, owed: s.owed, orderBook: s.orderBook, workValue: s.workValue } : null,
      months: list.length, monthsWithOrders: withOrders.length, avgWorkIn: withOrders.length ? flows.workIn / withOrders.length : null,
      avgInvoicedIn: withOrders.length ? flows.invoicedIn / withOrders.length : null, avgPaidIn: withOrders.length ? flows.paidIn / withOrders.length : null,
    };
  }
  const [ty, tm] = to.split('-').map(Number);
  const endDay = to === now ? new Date().toISOString().slice(0, 10) : new Date(Date.UTC(ty, tm, 0)).toISOString().slice(0, 10);
  const owedItems = await unpaidBy(env, region, endDay);
  const orders = orderOver(withOrders).map((o) => {
    const { firstIndex, lastIndex, ...rest } = o;
    return { ...rest, workIn: round2(o.workIn), invoicedIn: round2(o.invoicedIn), paidIn: round2(o.paidIn), items: [...o.items, ...(owedItems.get(o.key) || [])] };
  }).sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
  const series = list.map((m) => ({ month: m.month, live: m.live, hasOrders: m.hasOrders, dated: m.dated, hasPrev: m.hasPrev, totals: m.totals, ...(lines ? { lines: m.lines } : {}) }));
  return {
    region, regions: REGIONS, from, to, now, months: series, totals, orders,
    complete: withOrders.length === list.length,
  };
}
