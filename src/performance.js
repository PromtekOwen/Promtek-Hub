// Performance: what each person costs, what their time is worth in Units, what the
// departments need to charge, and how each part of the business is doing.
//
// A Unit is a standard 7.5-hour block of engineering, adjusted by who does it: someone
// whose loaded cost is above their department's average gets through more in an hour,
// so each of their hours counts for more than one standard hour.
//   Velocity = own loaded cost ÷ department average loaded cost
//   Units    = hours × Velocity ÷ hours per Unit
// Sales and Operations sell nothing themselves, so their costs (and the XP rewards fund)
// are spread over Projecting, Service and Condor by billable hours.
import { canTile, countryOf, loadAccessConfig, saveAccessConfig, TILES } from './permissions.js';
import * as Audit from './audit.js';
import { REWARDS, priceFor } from './shop.js';
import { levelFromXp } from './progression.js';
import { londonDate, getState, setState } from './sync.js';
import { historyRows, thisMonth, shiftMonth } from './wip.js';

export const DEPARTMENTS = [
  { id: 'projecting', name: 'Projecting', sellable: true },
  { id: 'service', name: 'Service', sellable: true },
  { id: 'condor', name: 'Condor', sellable: true },
  { id: 'operations', name: 'Operations', sellable: false },
  { id: 'sales', name: 'Sales', sellable: false },
];
const DEPT_IDS = DEPARTMENTS.map((d) => d.id);
const SELLABLE = DEPARTMENTS.filter((d) => d.sellable).map((d) => d.id);
export const COUNTRIES = { uk: { name: 'UK', symbol: '£', currency: 'GBP' }, sa: { name: 'Africa', symbol: 'R', currency: 'ZAR' } };
const EXPENSE_CATEGORIES = ['Direct (hardware and licences)', 'Vehicles', 'Travel', 'Premises', 'Software', 'R&D', 'Marketing', 'Other'];
const DIRECT = EXPENSE_CATEGORIES[0];

// Hours off for each time reward, and how often a money reward can be taken in a year.
const TIME_OFF_HOURS = { 'early-friday': 3.5, 'half-day': 3.75, 'extra-day': 7.5, 'extra-two-days': 15, 'extra-week': 37.5, sabbatical: 150 };
const PER_YEAR = { 'cash-100': 6, 'cash-500': 2, 'home-office': 1, 'pay-review': 1, 'cash-1000': 1, 'senior-band': 1, 'cash-5000': 1, equity: 0.5, legend: 0.2 };
const GBP_VALUES = { 'cash-100': 100, 'cash-500': 500, 'home-office': 750, 'pay-review': 0, 'cash-1000': 1000, 'senior-band': 0, 'cash-5000': 5000, equity: 0, legend: 10000 };

// How each measure is scored: a straight line from "bad" (0) to "good" (100).
export const KPIS = {
  utilisation: { name: 'Utilisation', format: 'pct', bad: 0.5, good: 0.85, about: 'Billable hours logged ÷ billable hours available' },
  realisation: { name: 'Realisation', format: 'pct', bad: 0.6, good: 1, about: 'Revenue invoiced ÷ (Units delivered × quote price per Unit)' },
  quoteAccuracy: { name: 'Quote accuracy', format: 'pct', bad: 0.3, good: 0.8, about: 'Finished categories that came in within 20% of their estimate' },
  grossMargin: { name: 'Gross margin', format: 'pct', bad: 0.1, good: 0.5, about: '(Revenue − direct costs − the department\'s people) ÷ revenue' },
  costRecovery: { name: 'Cost recovery', format: 'x', bad: 0.8, good: 1.2, about: 'Revenue ÷ full cost, including its share of Sales, Operations and the rewards fund' },
  winRate: { name: 'Win rate', format: 'pct', bad: 0.15, good: 0.45, about: 'Quotes won ÷ quotes decided, over the last 12 months' },
  orderCover: { name: 'Order book cover', format: 'months', bad: 1, good: 6, about: 'Work won but not yet done ÷ average monthly revenue' },
  revenueVsTarget: { name: 'Revenue against target', format: 'pct', bad: 0.6, good: 1, about: 'Revenue earned ÷ the revenue target for the same months' },
  debtorDays: { name: 'Debtor days', format: 'days', bad: 75, good: 30, about: 'Invoiced and not yet paid ÷ invoicing over the last 90 days, × 90' },
  labourCost: { name: 'Labour cost', format: 'pct', bad: 0.8, good: 0.5, about: 'Cost of all staff ÷ revenue' },
  overheadShare: { name: 'Overheads', format: 'pct', bad: 0.35, good: 0.12, about: 'Sales, Operations and shared expenses ÷ revenue' },
  unitsVsPlan: { name: 'Units against plan', format: 'pct', bad: 0.6, good: 1, about: 'Units delivered ÷ the Units planned for the same months' },
  contributionMargin: { name: 'Contribution margin', format: 'pct', bad: 0.15, good: 0.55, about: '(Revenue − direct costs − the department\'s people and overheads) ÷ revenue' },
  netMargin: { name: 'Net margin', format: 'pct', bad: 0, good: 0.25, about: 'Profit after every cost ÷ revenue' },
};
// The measures each department can be scored on. A weight of 0 leaves one out.
export const DEPT_KPIS = {
  projecting: ['utilisation', 'realisation', 'quoteAccuracy', 'unitsVsPlan', 'grossMargin', 'contributionMargin', 'netMargin', 'costRecovery', 'revenueVsTarget', 'labourCost'],
  service: ['utilisation', 'realisation', 'unitsVsPlan', 'grossMargin', 'contributionMargin', 'netMargin', 'costRecovery', 'revenueVsTarget', 'labourCost'],
  condor: ['utilisation', 'realisation', 'quoteAccuracy', 'unitsVsPlan', 'grossMargin', 'contributionMargin', 'netMargin', 'costRecovery', 'revenueVsTarget', 'labourCost'],
  sales: ['winRate', 'orderCover', 'revenueVsTarget', 'netMargin'],
  operations: ['debtorDays', 'labourCost', 'overheadShare', 'netMargin', 'costRecovery'],
};
const DEFAULT_WEIGHTS = {
  projecting: { utilisation: 25, realisation: 20, quoteAccuracy: 15, grossMargin: 20, costRecovery: 20 },
  service: { utilisation: 30, realisation: 20, grossMargin: 25, costRecovery: 25 },
  condor: { utilisation: 25, quoteAccuracy: 15, grossMargin: 30, costRecovery: 30 },
  sales: { winRate: 35, orderCover: 35, revenueVsTarget: 30 },
  operations: { debtorDays: 40, labourCost: 30, overheadShare: 30 },
};

function defaults(country) {
  const sa = country === 'sa';
  const rate = 23;
  const round = (v) => Math.round(v / 100) * 100;
  return {
    unitHours: 7.5, siteDayHours: 12, tokenHours: 4, workDays: 260,
    holidays: sa ? 15 : 25, statHolidays: sa ? 12 : 8,
    departments: Object.fromEntries(DEPT_IDS.map((id) => [id, { margin: 0.69, siteMargin: 0.5, revenueTarget: null, plannedUtilisation: 0.75, overallWeight: 1 }])),
    weights: Object.fromEntries(DEPT_IDS.map((id) => [id, Object.fromEntries(DEPT_KPIS[id].map((k) => [k, DEFAULT_WEIGHTS[id][k] || 0]))])),
    overtimePayRate: 1,
    thresholds: {},
    fund: {
      basis: 'yearly', inPrice: true, growth: 1, maxTimeOffDays: 25,
      values: Object.fromEntries(Object.entries(GBP_VALUES).map(([k, v]) => [k, sa ? round(v * rate) : v])),
    },
  };
}

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const pos = (v) => { const n = num(v); return n == null ? null : Math.max(0, n); };
const countryArg = (c) => (c in COUNTRIES ? c : 'uk');
const sum = (xs) => xs.reduce((t, x) => t + (x || 0), 0);
const div = (a, b) => (b ? a / b : null);
const nowIso = () => new Date().toISOString();

export function mustSee(viewer) {
  if (!canTile(viewer, 'performance')) throw refuse('Performance isn\'t open to you.', 403);
}

// ---------- who can see each team's people (pay included) ----------
// Each department names who sees its People: names, pay, Velocity and each person's own page. It's
// strict: developers, and the people named as seeing every team (the directors), see every team's
// people; anyone else, hub admins and Management included, sees a team's people only once they're named
// for it. Everyone with Performance still sees every department's figures. Hub admins, developers and
// those named for every team can change who's named.
const PEOPLE_ACCESS = 'perf_people_access';
export async function peopleAccess(env) {
  let saved = {};
  try { saved = JSON.parse((await getState(env, PEOPLE_ACCESS)) || '{}'); } catch { saved = {}; }
  return { ...Object.fromEntries(DEPT_IDS.map((id) => [id, Array.isArray(saved[id]) ? saved[id].map(String) : []])), all: Array.isArray(saved.all) ? saved.all.map(String) : [] };
}
const seesAll = (viewer, access) => Boolean(viewer.groups?.includes('developer') || (access?.all || []).includes(viewer.accountId));
export const canSeePeople = (viewer, access, dept) => seesAll(viewer, access) || (access[dept] || []).includes(viewer.accountId);
const hiddenFor = (viewer, access) => DEPT_IDS.filter((d) => !canSeePeople(viewer, access, d));
function mustSeePeople(viewer, access, ...depts) {
  if (depts.filter(Boolean).some((d) => !canSeePeople(viewer, access, d))) throw refuse('You can\'t see the people in that team.', 403);
}

// Hub admins can set it, and so can anyone who already sees every team's people.
export async function savePeopleAccess(env, viewer, body) {
  mustSee(viewer);
  const before = await peopleAccess(env);
  if (!viewer.isAdmin && !seesAll(viewer, before)) throw refuse('Only hub admins, developers and directors can change this.', 403);
  const config = await loadAccessConfig(env);
  const allowed = new Set(Array.isArray(config.tileAdmins?.performance) ? config.tileAdmins.performance : []);
  const { results } = await env.DB.prepare("SELECT account_id, name FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending-%'").all();
  const names = new Map(results.map((e) => [e.account_id, e.name]));
  const next = { ...before };
  for (const d of [...DEPT_IDS, 'all']) {
    if (!body.departments || !(d in body.departments)) continue;
    next[d] = [...new Set((Array.isArray(body.departments[d]) ? body.departments[d] : []).map(String))].filter((id) => names.has(id) && (allowed.has(id) || id === viewer.accountId));
  }
  await setState(env, PEOPLE_ACCESS, JSON.stringify(next));
  const say = (ids) => (ids.length ? ids.map((id) => names.get(id) || id).join(', ') : 'Nobody named');
  const changes = [...DEPT_IDS, 'all'].filter((d) => before[d].join() !== next[d].join()).map((d) => ({ label: d === 'all' ? 'Sees every team' : `${DEPARTMENTS.find((x) => x.id === d).name} people`, before: say(before[d]), after: say(next[d]) }));
  if (changes.length) await Audit.record(env, viewer, { area: 'Performance', action: 'Who can see people changed', subjectType: 'access', subjectId: 'performance-people', label: TILES.performance.name, changes });
  return { ok: true, departments: next };
}

// ---------- settings ----------

function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = base && typeof base[k] === 'object' && base[k] !== null && !Array.isArray(base[k]) ? merge(base[k], v) : v;
  return out;
}

export async function loadSettings(env, country) {
  const row = await env.DB.prepare('SELECT data FROM perf_settings WHERE country = ?').bind(country).first().catch(() => null);
  let saved = {};
  try { saved = row ? JSON.parse(row.data) : {}; } catch { saved = {}; }
  return merge(defaults(country), saved);
}

// Only the parts that can be changed, each checked.
function cleanSettings(body, country) {
  const d = defaults(country);
  const out = {};
  const range = (v, lo, hi, fallback) => { const n = num(v); return n == null ? fallback : Math.min(hi, Math.max(lo, n)); };
  out.unitHours = range(body.unitHours, 1, 24, d.unitHours);
  out.siteDayHours = range(body.siteDayHours, 1, 24, d.siteDayHours);
  out.tokenHours = range(body.tokenHours, 0.5, 24, d.tokenHours);
  out.workDays = range(body.workDays, 100, 366, d.workDays);
  out.holidays = range(body.holidays, 0, 100, d.holidays);
  out.statHolidays = range(body.statHolidays, 0, 50, d.statHolidays);
  out.overtimePayRate = range(body.overtimePayRate, 0, 5, d.overtimePayRate);
  out.departments = {};
  for (const id of DEPT_IDS) {
    const b = body.departments?.[id] || {}, dd = d.departments[id];
    out.departments[id] = {
      margin: range(b.margin, 0, 0.95, dd.margin), siteMargin: range(b.siteMargin, 0, 0.95, dd.siteMargin),
      revenueTarget: pos(b.revenueTarget), plannedUtilisation: range(b.plannedUtilisation, 0.05, 1, dd.plannedUtilisation),
      overallWeight: range(b.overallWeight, 0, 100, dd.overallWeight),
    };
  }
  out.weights = {};
  for (const id of DEPT_IDS) {
    out.weights[id] = {};
    for (const k of Object.keys(d.weights[id])) out.weights[id][k] = range(body.weights?.[id]?.[k], 0, 100, d.weights[id][k]);
  }
  out.thresholds = {};
  for (const k of Object.keys(KPIS)) {
    const t = body.thresholds?.[k];
    if (t && num(t.bad) != null && num(t.good) != null && num(t.bad) !== num(t.good)) out.thresholds[k] = { bad: num(t.bad), good: num(t.good) };
  }
  const f = body.fund || {};
  out.fund = {
    basis: ['yearly', 'now', 'none'].includes(f.basis) ? f.basis : d.fund.basis,
    inPrice: f.inPrice === undefined ? d.fund.inPrice : Boolean(f.inPrice),
    growth: range(f.growth, 0, 5, d.fund.growth),
    maxTimeOffDays: range(f.maxTimeOffDays, 0, 100, d.fund.maxTimeOffDays),
    values: Object.fromEntries(Object.keys(d.fund.values).map((k) => [k, range(f.values?.[k], 0, 10_000_000, d.fund.values[k])])),
  };
  return out;
}

export async function saveSettings(env, viewer, body) {
  mustSee(viewer);
  forgetPrices();
  const country = countryArg(body.country);
  const before = await loadSettings(env, country);
  const data = cleanSettings(body.settings || {}, country);
  await env.DB.prepare(`INSERT INTO perf_settings (country, data, updated_at, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(country) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .bind(country, JSON.stringify(data), nowIso(), viewer.email || null).run();
  const changes = [];
  const walk = (a, b, path) => {
    if (a && typeof a === 'object' && b && typeof b === 'object') { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], path ? `${path} ${k}` : k); return; }
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ label: path, before: a ?? '', after: b ?? '' });
  };
  walk(before, data, '');
  await Audit.record(env, viewer, { area: 'Performance', action: 'Settings changed', subjectType: 'settings', subjectId: country, label: COUNTRIES[country].name, changes: changes.slice(0, 40) });
  await recordVelocities(env, country);
  return { ok: true, settings: data };
}

// ---------- people ----------

const PERSON_FIELDS = ['salary', 'bonus', 'employer_tax', 'pension', 'training', 'other_cost', 'holidays', 'stat_holidays',
  'prof_dev_h', 'mentoring_h', 'sales_support_h', 'testing_h', 'management_h', 'site_days', 'product_units'];
const COST_FIELDS = ['salary', 'bonus', 'employer_tax', 'pension', 'training', 'other_cost'];
const INTERNAL_FIELDS = ['prof_dev_h', 'mentoring_h', 'sales_support_h', 'testing_h', 'management_h'];

export function guessDepartment(emp) {
  const t = `${emp?.team || ''} ${emp?.teams || ''} ${emp?.department || ''}`.toLowerCase();
  if (/condor/.test(t)) return 'condor';
  if (/service/.test(t)) return 'service';
  if (/project/.test(t)) return 'projecting';
  if (/sales|marketing/.test(t)) return 'sales';
  return 'operations';
}

async function peopleRows(env) {
  const { results: emps } = await env.DB.prepare("SELECT * FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending-%' ORDER BY name").all();
  const { results: saved } = await env.DB.prepare('SELECT * FROM perf_people').all();
  const by = new Map(saved.map((p) => [p.account_id, p]));
  const inHub = new Set(emps.map((e) => e.account_id));
  // People added here who aren't in the hub: outsourced engineers and the like.
  const outside = saved.filter((p) => p.account_id.startsWith('ext-') && !inHub.has(p.account_id))
    .map((p) => ({ emp: { account_id: p.account_id, name: p.name || 'Unnamed', team: null, email: null }, saved: p, external: true }));
  return [...emps.map((e) => ({ emp: e, saved: by.get(e.account_id) || null })), ...outside].sort((a, b) => String(a.emp.name).localeCompare(String(b.emp.name)));
}

async function velocityHistory(env) {
  const { results } = await env.DB.prepare('SELECT account_id, from_date, velocity FROM perf_velocity ORDER BY account_id, from_date').all();
  const map = new Map();
  for (const r of results) { if (!map.has(r.account_id)) map.set(r.account_id, []); map.get(r.account_id).push({ from: r.from_date, velocity: r.velocity }); }
  return map;
}
// The Velocity in force on a day: the latest one recorded on or before it, or the earliest one there is.
export function velocityOn(history, date) {
  if (!history?.length) return null;
  let v = history[0].velocity;
  for (const h of history) { if (h.from <= date) v = h.velocity; else break; }
  return v;
}

// Every figure for one person, from what has been entered and the settings.
function personFigures(p, s) {
  const cost = sum(COST_FIELDS.map((k) => p[k]));
  const days = Math.max(0, s.workDays - (p.holidays ?? s.holidays) - (p.stat_holidays ?? s.statHolidays));
  const workingHours = days * s.unitHours;
  const internalHours = sum(INTERNAL_FIELDS.map((k) => p[k]));
  const sellable = SELLABLE.includes(p.department);
  const billableHours = sellable ? Math.max(0, workingHours - internalHours) : 0;
  return { cost, days, workingHours, internalHours, billableHours, sellable };
}

// The model for one country: people, departments, costs, capacity and prices.
export async function model(env, country, { settings = null } = {}) {
  const s = settings || await loadSettings(env, country);
  const rows = await peopleRows(env);
  const vh = await velocityHistory(env);
  const people = [];
  for (const { emp, saved, external } of rows) {
    const c = saved?.country || countryOf(emp);
    if (c !== country) continue;
    const p = { account_id: emp.account_id, name: emp.name, team: emp.team, email: emp.email, country: c,
      department: DEPT_IDS.includes(saved?.department) ? saved.department : guessDepartment(emp),
      // The job title comes from the person's employee details, as on the company chart.
      role: external ? saved?.role || '' : emp.job_title || '', external: Boolean(external), paidOvertime: Boolean(saved?.paid_overtime),
      included: saved ? Boolean(saved.included) : true, notes: saved?.notes || '',
      saved: Boolean(saved), updated_at: saved?.updated_at || null, updated_by: saved?.updated_by || null };
    for (const k of PERSON_FIELDS) p[k] = saved ? saved[k] : null;
    // Holidays live in the employee details, shared with the overtime balance.
    if (!external) p.holidays = emp.holiday_days ?? null;
    p.emp = external ? null : emp;
    Object.assign(p, personFigures(p, s));
    p.counted = p.included && p.cost > 0;
    people.push(p);
  }
  // Professional development used this financial year (from 1 May): time logged to PMB-24, a day of it counting as no more than a normal day.
  const dev = await developmentUsed(env, s);
  for (const p of people) { p.devUsedH = dev.hours.get(p.account_id) || 0; p.devYearFrom = dev.from; }

  // Velocity: own cost against the average of the counted people in the same sellable department.
  const avgCost = {};
  for (const id of DEPT_IDS) {
    const list = people.filter((p) => p.counted && p.department === id && (!SELLABLE.includes(id) || p.billableHours > 0));
    avgCost[id] = list.length ? sum(list.map((p) => p.cost)) / list.length : null;
  }
  const today = londonDate();
  for (const p of people) {
    p.velocityNow = p.counted && p.sellable && avgCost[p.department] ? p.cost / avgCost[p.department] : null;
    p.velocityHistory = vh.get(p.account_id) || [];
    p.velocity = p.velocityNow;
    // Capacity, yearly and monthly. Product Units and site days come out of billable time first.
    const v = p.velocity || 0;
    const siteHours = (p.site_days || 0) * s.siteDayHours;
    const productHours = v ? ((p.product_units || 0) * s.unitHours) / v : 0;
    const rest = Math.max(0, p.billableHours - siteHours - productHours);
    p.capacity = {
      units: v ? (p.billableHours * v) / s.unitHours : 0,
      engineeringUnits: v ? (rest * v) / s.unitHours : 0,
      productUnits: p.product_units || 0,
      siteDays: p.site_days || 0,
      tokens: v ? (rest * v) / s.tokenHours : 0,
      overbooked: p.billableHours > 0 && siteHours + productHours > p.billableHours,
    };
    p.costPerHour = div(p.cost, p.billableHours);
    p.costPerUnit = div(p.cost, p.capacity.units);
  }

  // Expenses, by department; Sales and Operations go into the shared pool.
  const { results: expenses } = await env.DB.prepare('SELECT * FROM perf_expenses WHERE country = ? ORDER BY department, name').bind(country).all();
  const deptExp = (id, direct) => sum(expenses.filter((e) => e.department === id && (e.category === DIRECT) === direct).map((e) => e.annual));
  const departments = DEPARTMENTS.map((d) => {
    const mine = people.filter((p) => p.department === d.id);
    const counted = mine.filter((p) => p.counted);
    return {
      id: d.id, name: d.name, sellable: d.sellable, settings: s.departments[d.id],
      headcount: mine.length, counted: counted.length, missing: mine.filter((p) => p.included && !p.counted).length,
      headcountCost: sum(counted.map((p) => p.cost)), directCosts: deptExp(d.id, true), overheads: deptExp(d.id, false),
      billableHours: sum(counted.map((p) => p.billableHours)), avgCost: avgCost[d.id],
      development: { planned: sum(mine.filter((p) => p.included).map((p) => p.prof_dev_h || 0)), used: sum(mine.filter((p) => p.included).map((p) => p.devUsedH || 0)), from: dev.from },
      capacity: {
        units: sum(counted.map((p) => p.capacity.units)), engineeringUnits: sum(counted.map((p) => p.capacity.engineeringUnits)),
        productUnits: sum(counted.map((p) => p.capacity.productUnits)), siteDays: sum(counted.map((p) => p.capacity.siteDays)), tokens: sum(counted.map((p) => p.capacity.tokens)),
      },
    };
  });
  const shared = departments.filter((d) => !d.sellable);
  const sharedCost = sum(shared.map((d) => d.headcountCost + d.overheads + d.directCosts));
  const sellHours = sum(departments.filter((d) => d.sellable).map((d) => d.billableHours));
  return { country, settings: s, people, departments, expenses, sharedCost, sellHours, today };
}

// Prices, once the rewards fund is known.
function price(m, fundCash) {
  const s = m.settings;
  for (const d of m.departments) {
    const share = d.sellable && m.sellHours ? d.billableHours / m.sellHours : 0;
    d.sharedShare = m.sharedCost * share;
    d.fundShare = s.fund.inPrice && s.fund.basis !== 'none' ? fundCash * share : 0;
    d.ownCost = d.headcountCost + d.overheads;
    d.fullCost = d.sellable ? d.ownCost + d.sharedShare + d.fundShare : d.ownCost + d.directCosts;
    if (!d.sellable) continue;
    const ds = d.settings;
    d.costPerUnit = div(d.fullCost, d.capacity.units);
    d.costPerHour = div(d.fullCost, d.billableHours);
    d.pricePerUnit = d.costPerUnit == null ? null : d.costPerUnit / (1 - ds.margin);
    d.costPerSiteDay = d.costPerHour == null ? null : d.costPerHour * s.siteDayHours;
    d.pricePerSiteDay = d.costPerSiteDay == null ? null : d.costPerSiteDay / (1 - ds.siteMargin);
    // Tokens are only ever sold on Service jobs, so only Service has a token price.
    d.costPerToken = d.costPerUnit == null || d.id !== 'service' ? null : (d.costPerUnit * s.tokenHours) / s.unitHours;
    d.pricePerToken = d.costPerToken == null ? null : d.costPerToken / (1 - ds.margin);
    d.plannedUnits = d.capacity.units * ds.plannedUtilisation;
    d.requiredPrice = ds.revenueTarget ? div(ds.revenueTarget, d.plannedUnits) : null;
    d.breakEvenUnits = d.pricePerUnit ? (d.fullCost + d.directCosts) / d.pricePerUnit : null;
    d.fundPerUnit = div(d.fundShare, d.capacity.units);
  }
}

// ---------- the rewards fund ----------

// The most someone could take of one kind of reward. Cash: the dearest one they're eligible
// for each time. Time off: the most hours for their XP each time, up to the yearly limit.
// Each is worked out on its own, so neither is held back by XP spent on the other.
function bestSpend(xp, kind, values, { counts, maxTimeHours }) {
  const left = { ...counts };
  let hours = 0, cash = 0;
  const picks = [];
  for (let guard = 0; guard < 80; guard++) {
    let best = null;
    for (const r of REWARDS) {
      const [id, name, , , , k] = r;
      if (k !== kind || !(left[id] > 0)) continue;
      const pr = priceFor(xp, r);
      if (!pr.eligible || pr.xpCost <= 0 || pr.xpCost > xp) continue;
      if (kind === 'time') {
        const h = TIME_OFF_HOURS[id] || 0;
        if (!h || hours + h > maxTimeHours) continue;
        const per = h / pr.xpCost;
        if (!best || per > best.rank) best = { id, name, cost: pr.xpCost, hours: h, money: 0, rank: per };
      } else {
        const money = (values[id] || 0) * Math.min(1, left[id]);
        if (money <= 0) continue;
        if (!best || money > best.rank) best = { id, name, cost: pr.xpCost, hours: 0, money, rank: money };
      }
    }
    if (!best) break;
    xp -= best.cost;
    left[best.id] -= 1;
    cash += best.money;
    hours += best.hours;
    const prev = picks.find((x) => x.id === best.id);
    if (prev) prev.times += 1; else picks.push({ id: best.id, name: best.name, kind, times: 1 });
  }
  return { cash, hours, picks };
}

async function fund(env, m) {
  const s = m.settings;
  const since = shiftDays(m.today, -365);
  const { results } = await env.DB.prepare(
    'SELECT account_id, COALESCE(SUM(xp), 0) AS total, COALESCE(SUM(CASE WHEN work_date >= ? THEN xp ELSE 0 END), 0) AS year FROM xp_ledger GROUP BY account_id'
  ).bind(since).all();
  const xpBy = new Map(results.map((r) => [r.account_id, r]));
  const { results: opening } = await env.DB.prepare('SELECT account_id, opening_xp FROM employees').all();
  const openBy = new Map(opening.map((r) => [r.account_id, r.opening_xp || 0]));
  const deptCost = new Map(m.departments.map((d) => [d.id, d.headcountCost && d.capacity.units ? d.headcountCost / d.capacity.units : null]));
  const allCounts = (n) => Object.fromEntries(REWARDS.map(([id, , , , , kind]) => [id, kind === 'time' ? n : PER_YEAR[id] ?? 1]));
  const once = Object.fromEntries(REWARDS.map(([id]) => [id, 1]));
  const rows = [];
  for (const p of m.people.filter((x) => x.included)) {
    const x = xpBy.get(p.account_id);
    const xpNow = (openBy.get(p.account_id) || 0) + (x?.total || 0);
    const xpYear = (x?.year || 0) * s.fund.growth;
    // Time off is valued at what the person's Units cost to provide, at their own Velocity.
    const perUnit = deptCost.get(p.department) || p.costPerUnit || 0;
    const unitValue = p.velocity ? (p.velocity / s.unitHours) * perUnit : div(p.cost, p.workingHours) || 0;
    const lim = { maxTimeHours: s.fund.maxTimeOffDays * s.unitHours };
    const spend = (xp, counts) => {
      const c = bestSpend(xp, 'money', s.fund.values, { counts, ...lim });
      const t = bestSpend(xp, 'time', s.fund.values, { counts, ...lim });
      return { cash: c.cash, hours: t.hours, units: units(t.hours), unitValue: t.hours * unitValue, cashPicks: c.picks, timePicks: t.picks };
    };
    const units = (h) => (p.velocity ? (h * p.velocity) / s.unitHours : h / s.unitHours);
    rows.push({ accountId: p.account_id, name: p.name, department: p.department, level: levelFromXp(xpNow), xpNow, xpYear: Math.round(xpYear),
      now: spend(xpNow, once), year: spend(xpNow + xpYear, allCounts(40)) });
  }
  const tot = (k) => ({ cash: sum(rows.map((r) => r[k].cash)), hours: sum(rows.map((r) => r[k].hours)), units: sum(rows.map((r) => r[k].units)), unitValue: sum(rows.map((r) => r[k].unitValue)) });
  const unpriced = REWARDS.filter(([id, , , , , kind]) => kind === 'money' && !s.fund.values[id]).map(([id, name]) => ({ id, name }));
  const totals = { now: tot('now'), year: tot('year') };
  const cashForPrice = s.fund.basis === 'now' ? totals.now.cash : s.fund.basis === 'yearly' ? totals.year.cash : 0;
  return { basis: s.fund.basis, inPrice: s.fund.inPrice, totals, cashForPrice, unpriced, people: rows.sort((a, b) => b.year.cash + b.year.unitValue - (a.year.cash + a.year.unitValue)) };
}

function shiftDays(date, by) {
  return new Date(Date.parse(`${date}T12:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
}

// ---------- what happened: time, revenue, quotes ----------

const IMS_KEYS = ['GOALS', 'LEGAL', 'HEALTH', 'COMPLIANCE', 'FINANCE', 'INNOV', 'IS', 'MARKETING', 'SUGGEST', 'QA'];

async function projectRegionsMap(env) {
  try {
    const { customerProjects } = await import('./jira.js');
    const map = new Map((await customerProjects(env)).map((p) => [p.key.toUpperCase(), p.region]));
    return map.size ? map : null;
  } catch { return null; }
}

// Hours logged per person per month, split into billable (customer, service and Condor
// development work) and internal.
async function loggedTime(env, from, to) {
  const lunch = (await (await import('./specialitems.js')).lunchIssueId(env).catch(() => null)) || '';
  const { results } = await env.DB.prepare(
    `SELECT l.account_id, substr(l.work_date, 1, 7) AS month, UPPER(substr(j.issue_key, 1, instr(j.issue_key, '-') - 1)) AS project, SUM(l.seconds) AS s
       FROM xp_ledger l LEFT JOIN jobs j ON j.issue_id = l.issue_id
      WHERE l.work_date >= ? AND l.work_date <= ? AND l.issue_id != ?
      GROUP BY l.account_id, month, project`
  ).bind(from, to, lunch).all();
  return results;
}

function billableProject(project, regions, dept) {
  if (!project) return false;
  if (project === 'PSC') return true;
  if (project === 'MES') return dept === 'condor';
  if (IMS_KEYS.includes(project) || project === 'PROMTEKIT' || project === 'PMB' || project === 'ASSET') return false;
  return regions ? regions.has(project) : true;
}

// Revenue is what's been invoiced: each invoice on a customer order or service contract, in the
// month it was sent, by the order's division. The WIP still gives the order book.
async function revenueByMonth(env, country) {
  let rows = [];
  try { rows = (await historyRows(env, country)).rows; } catch { rows = []; }
  const { results: manual } = await env.DB.prepare('SELECT * FROM perf_revenue WHERE country = ? ORDER BY month').bind(country).all();
  const months = new Map();
  const cell = (mo) => {
    if (!months.has(mo)) months.set(mo, { month: mo, projecting: null, service: null, condor: null, invoiced: null, awaiting: null, orderBook: null, wipValue: null });
    return months.get(mo);
  };
  for (const r of rows) Object.assign(cell(r.month), { orderBook: r.orderBook ?? null, wipValue: r.wipValue ?? null });
  let invoices = [];
  const today = londonDate();
  try {
    const IS = await import('./invoice-stats.js');
    const W = await import('./wip.js');
    invoices = (await IS.invoiceRecords(env, country, today, await W.paymentTerms(env))).records.filter((r) => r.value != null && r.value > 0);
  } catch (err) { console.warn('Invoices not read for Performance:', err.message); }
  const deptOf = (division) => (/service/i.test(division || '') ? 'service' : /condor/i.test(division || '') ? 'condor' : 'projecting');
  for (const r of invoices) {
    if (!r.invoicedAt) continue;
    const c = cell(r.invoicedAt.slice(0, 7));
    const d = deptOf(r.division);
    c[d] = (c[d] || 0) + r.value;
    c.invoiced = (c.invoiced || 0) + r.value;
  }
  // Condor customers' monthly prices (set in the Condor tile), as Condor's earnings in each month they paid,
  // up to this month.
  try {
    const CS = await import('./condor-sites.js');
    const first = [...months.keys()].sort()[0] || today.slice(0, 7);
    const span = [];
    for (let m = `${Math.min(Number(first.slice(0, 4)), Number(today.slice(0, 4)) - 2)}-01`; m <= today.slice(0, 7); m = shiftMonth(m, 1)) span.push(m);
    for (const [mo, v] of Object.entries(await CS.incomeByMonth(env, country, span))) {
      const c = cell(mo);
      c.condor = (c.condor || 0) + v;
      c.invoiced = (c.invoiced || 0) + v;
      c.condorSubscriptions = v;
    }
  } catch (err) { console.warn('Condor prices not read for Performance:', err.message); }
  // Every selling department has a figure for a month anything was invoiced in, even if it's nothing.
  for (const c of months.values()) if (c.invoiced != null) for (const d of SELLABLE) c[d] ??= 0;
  for (const r of manual) {
    const m = cell(r.month);
    if (!m.manual) m.manual = {};
    // Typed-in figures replace the invoiced ones for that department and month; more than one line adds up.
    m.manual[r.department] = (m.manual[r.department] || 0) + r.amount;
  }
  for (const m of months.values()) for (const [d, v] of Object.entries(m.manual || {})) m[d] = v;
  // Owed now, and invoiced over the last 90 days, for debtor days.
  const owed = invoices.filter((r) => r.stage === 'invoiced' || r.stage === 'overdue').reduce((t, r) => t + r.value, 0);
  const since = shiftDays(today, -90);
  const sent90 = invoices.filter((r) => r.invoicedAt && r.invoicedAt > since && r.invoicedAt <= today).reduce((t, r) => t + r.value, 0);
  return { months: [...months.values()].sort((a, b) => (a.month < b.month ? -1 : 1)), manual, owed, sent90, invoiceCount: invoices.length };
}

async function quoteFigures(env, country, regions, since) {
  const { results } = await env.DB.prepare("SELECT project_key, status, updated_at FROM quotes WHERE status IN ('won', 'accepted', 'lost') AND updated_at >= ?").bind(since).all();
  const mine = results.filter((q) => (regions?.get(String(q.project_key).toUpperCase()) || 'uk') === country);
  const won = mine.filter((q) => q.status !== 'lost').length;
  return { won, lost: mine.length - won, winRate: mine.length >= 3 ? won / mine.length : null };
}

async function accuracy(env, country, regions, since) {
  const out = {};
  const { results } = await env.DB.prepare('SELECT issue_key, estimate_seconds, actual_seconds FROM elo_matches WHERE done_date >= ? AND estimate_seconds > 0 AND actual_seconds > 0').bind(since).all();
  const jobs = results.filter((r) => (regions?.get(String(r.issue_key).split('-')[0].toUpperCase()) || 'uk') === country);
  const within = (list) => (list.length >= 3 ? list.filter((r) => Math.abs(r.actual_seconds / r.estimate_seconds - 1) <= 0.2).length / list.length : null);
  out.projecting = { value: within(jobs), count: jobs.length };
  if (country === 'uk') {
    const { results: mes } = await env.DB.prepare('SELECT estimate_seconds, actual_seconds FROM mes_matches WHERE done_date >= ? AND estimate_seconds > 0 AND actual_seconds > 0').bind(since).all().catch(() => ({ results: [] }));
    out.condor = { value: within(mes), count: mes.length };
  } else out.condor = { value: null, count: 0 };
  return out;
}

async function orderSizes(env, country, since) {
  const { results } = await env.DB.prepare('SELECT upfront, division_jira, token_qty FROM wip_orders WHERE region = ? AND created >= ? AND upfront > 0 AND gone = 0').bind(country, since).all().catch(() => ({ results: [] }));
  const avg = (list) => (list.length ? sum(list.map((r) => r.upfront)) / list.length : null);
  // An order with tokens on it is Service's, never Projecting's.
  const isService = (r) => r.division_jira === 'ServiceTeam' || Number(r.token_qty) > 0;
  return { all: avg(results), service: avg(results.filter(isService)), projecting: avg(results.filter((r) => !isService(r))), count: results.length };
}

// ---------- quoted against logged ----------

// Finished categories (and Condor Dev tickets) in the months looked back over: the Units quoted
// against the Units logged on them, at the Velocity of whoever logged the time. A quote made in the
// quote builder counts its hours at the Velocity of whoever gave them; older quotes at the average,
// 1. The part of any overrun logged
// as overtime (time over someone's contracted week) by people not paid for it shows how much of
// the underquoting the team absorbed.
async function quotedVsLogged(env, m, { country, regions, from, to, priceOf }) {
  const s = m.settings;
  const cats = [];
  const { results: elo } = await env.DB.prepare('SELECT category_id, issue_key, epic_key, discipline, summary, done_date, estimate_seconds FROM elo_matches WHERE done_date >= ? AND done_date <= ? AND estimate_seconds > 0')
    .bind(from, to).all().catch(() => ({ results: [] }));
  for (const r of elo) if ((regions?.get(String(r.issue_key).split('-')[0].toUpperCase()) || 'uk') === country) cats.push({ id: String(r.category_id), key: r.issue_key, epic: r.epic_key, discipline: r.discipline, summary: r.summary, dept: 'projecting', quotedH: r.estimate_seconds / 3600 });
  if (country === 'uk') {
    const { results: mes } = await env.DB.prepare('SELECT issue_id, issue_key, summary, done_date, estimate_seconds FROM mes_matches WHERE done_date >= ? AND done_date <= ? AND estimate_seconds > 0')
      .bind(from, to).all().catch(() => ({ results: [] }));
    for (const r of mes) cats.push({ id: String(r.issue_id), key: r.issue_key, summary: r.summary, dept: 'condor', quotedH: r.estimate_seconds / 3600 });
  }
  // Quotes made in Units keep the Velocity of whoever gave the hours.
  const { results: qs } = await env.DB.prepare(`SELECT q.epic_key, s.discipline, s.unit_velocity FROM quote_sections s JOIN quotes q ON q.id = s.quote_id
     WHERE q.epic_key IS NOT NULL AND s.unit_velocity IS NOT NULL`).all().catch(() => ({ results: [] }));
  const quotedV = new Map(qs.map((r) => [`${r.epic_key}|${r.discipline}`, r.unit_velocity]));
  for (const c of cats) c.velocity = quotedV.get(`${c.epic}|${c.discipline}`) || 1;
  const byId = new Map(cats.map((c) => [c.id, { ...c, logged: 0, overtime: 0, hours: 0 }]));
  const people = new Map(m.people.map((p) => [p.account_id, p]));
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 40) {
    const part = ids.slice(i, i + 40);
    const q = part.map(() => '?').join(', ');
    const { results } = await env.DB.prepare(
      `SELECT l.account_id, l.issue_id, j.parent_id, l.work_date, l.seconds, COALESCE(l.overtime_seconds, 0) AS ot
         FROM xp_ledger l LEFT JOIN jobs j ON j.issue_id = l.issue_id WHERE l.issue_id IN (${q}) OR j.parent_id IN (${q})`
    ).bind(...part, ...part).all();
    for (const r of results) {
      const c = byId.get(String(r.issue_id)) || byId.get(String(r.parent_id));
      if (!c) continue;
      const p = people.get(r.account_id);
      const v = (p ? velocityOn(p.velocityHistory, r.work_date) ?? p.velocity : null) || 1;
      c.hours += r.seconds / 3600;
      c.logged += (r.seconds / 3600) * v / s.unitHours;
      if (!p?.paidOvertime) c.overtime += (Math.min(r.ot, r.seconds) / 3600) * v / s.unitHours;
    }
  }
  const out = {};
  for (const dept of ['projecting', 'condor']) {
    const list = [...byId.values()].filter((c) => c.dept === dept).map((c) => {
      const quoted = (c.quotedH * (c.velocity || 1)) / s.unitHours;
      const over = Math.max(0, c.logged - quoted);
      return { key: c.key, summary: c.summary, quotedHours: c.quotedH, hours: c.hours, quoted, logged: c.logged, over, under: Math.max(0, quoted - c.logged), overtime: c.overtime, overtimeInOver: Math.min(c.overtime, over) };
    });
    if (!list.length) continue;
    const price = priceOf.get(dept) || 0;
    out[dept] = {
      categories: list.length, quoted: sum(list.map((c) => c.quoted)), logged: sum(list.map((c) => c.logged)),
      over: sum(list.map((c) => c.over)), under: sum(list.map((c) => c.under)), overCount: list.filter((c) => c.over > 0.01).length,
      overtimeInOver: sum(list.map((c) => c.overtimeInOver)), overValue: sum(list.map((c) => c.over)) * price,
      worst: list.filter((c) => c.over > 0.01).sort((a, b) => b.over - a.over).slice(0, 10),
    };
  }
  return out;
}

// ---------- professional development ----------

export function financialYearStart(today) {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  return `${m >= 5 ? y : y - 1}-05-01`;
}

async function developmentUsed(env, s) {
  const today = londonDate();
  const from = financialYearStart(today);
  const hours = new Map();
  const T = await import('./toil.js');
  const id = await T.developmentIssueId(env).catch(() => null);
  if (!id) return { from, hours };
  const { results } = await env.DB.prepare(
    `SELECT l.account_id, l.work_date, SUM(l.seconds) AS s, e.weekly_hours, e.work_days FROM xp_ledger l LEFT JOIN employees e ON e.account_id = l.account_id
      WHERE l.issue_id = ? AND l.work_date >= ? AND l.work_date <= ? GROUP BY l.account_id, l.work_date`
  ).bind(id, from, today).all();
  for (const r of results) {
    const daily = T.dailySecondsOf(r);
    hours.set(r.account_id, (hours.get(r.account_id) || 0) + Math.min(r.s, daily) / 3600);
  }
  return { from, hours };
}

// ---------- unpaid overtime ----------

// The Sunday that ended the last full week, so the figure moves once a week and the
// current week's time, still being logged, doesn't count.
export function lastSunday(today) {
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  return shiftDays(today, -(dow === 0 ? 7 : dow));
}

// Everyone's overtime balance, the same one shown on their time logs, as it stood at the end of
// last week. Only a balance above zero is unpaid overtime; someone ticked as paid for overtime
// isn't counted. Its worth: what paying it would cost, and, for the selling departments, what the
// billable share of it (their billable share of time logged recently) sells for in Units.
async function overtimeFor(env, m, { personMonths, periodMonths, weeks = false, live = false }) {
  const s = m.settings;
  const asAt = live ? m.today : lastSunday(m.today);
  const T = await import('./toil.js');
  const [toilId, lunchId, holidayId, developmentId] = await Promise.all([T.toilIssueId(env).catch(() => null), (await import('./specialitems.js')).lunchIssueId(env).catch(() => null),
    T.holidayIssueId(env).catch(() => null), T.developmentIssueId(env).catch(() => null)]);
  const priceOf = new Map((m.departments || []).map((d) => [d.id, d.pricePerUnit || 0]));
  const people = new Map();
  for (const p of m.people) {
    if (p.external || !p.included || !p.emp) continue;
    let b;
    try { b = await T.balanceFor(env, p.emp, { today: asAt, toilId, lunchId, holidayId, developmentId }); } catch { continue; }
    if (!b) continue;
    // Adjustments dated after the Sunday wait for the next week.
    const later = (b.adjustments || []).filter((a) => a.counted && a.date > asAt).reduce((t, a) => t + a.seconds, 0);
    const hours = (b.seconds - later) / 3600;
    const pm = personMonths.get(p.account_id) || {};
    const billable = sum(periodMonths.map((mo) => pm[mo]?.billable || 0));
    const internal = sum(periodMonths.map((mo) => pm[mo]?.internal || 0));
    const share = billable + internal ? billable / (billable + internal) : 0;
    // Only a balance above zero is overtime the company has had; time owed isn't counted.
    const unpaid = p.paidOvertime ? 0 : Math.max(0, hours);
    const hourly = p.workingHours ? p.cost / p.workingHours : 0;
    const units = p.sellable && p.velocity ? (unpaid * share * p.velocity) / s.unitHours : 0;
    const row = { name: p.name, department: p.department, balance: hours, unpaid, paid: p.paidOvertime, billableShare: share, units,
      value: units * (priceOf.get(p.department) || 0), cost: unpaid * hourly * s.overtimePayRate, asAt };
    if (weeks) {
      // Each week's change and the balance at its end, newest first.
      let end = hours;
      row.weeks = (b.weeks || []).slice(0, 12).map((w) => { const out = { monday: w.monday, change: w.change / 3600, balance: end }; end -= w.change / 3600; return out; });
      row.holiday = { ...b.holiday, dailySeconds: b.dailySeconds };
    }
    people.set(p.account_id, row);
  }
  const forDept = (id) => {
    const list = [...people.values()].filter((r) => (id ? r.department === id : true));
    return { asAt, hours: sum(list.map((r) => r.unpaid)), units: sum(list.map((r) => r.units)), value: sum(list.map((r) => r.value)), cost: sum(list.map((r) => r.cost)),
      people: list.filter((r) => r.unpaid > 0 || r.paid).map((r) => ({ name: r.name, hours: r.unpaid, paid: r.paid })).sort((a, b) => b.hours - a.hours) };
  };
  return { people, forDept, asAt };
}

// ---------- scores ----------

export function scoreOf(kpi, value, thresholds = {}) {
  if (value == null || !Number.isFinite(value)) return null;
  const t = { ...KPIS[kpi], ...(thresholds[kpi] || {}) };
  const s = ((value - t.bad) / (t.good - t.bad)) * 100;
  return Math.round(Math.max(0, Math.min(100, s)));
}
function weighted(list) {
  const scored = list.filter((k) => k.score != null && k.weight > 0);
  const w = sum(scored.map((k) => k.weight));
  return w ? Math.round(sum(scored.map((k) => k.score * k.weight)) / w) : null;
}

// ---------- the overview ----------

export async function overview(env, viewer, { country, months, live = false } = {}) {
  mustSee(viewer);
  country = countryArg(country);
  const span = [1, 3, 6, 12].includes(Number(months)) ? Number(months) : 3;
  const m = await model(env, country);
  await recordVelocities(env, country, m, { onlyMissing: true });
  const f = await fund(env, m);
  price(m, f.cashForPrice);
  const s = m.settings;

  // The months looked back over: the last whole months, not this one.
  const current = thisMonth();
  // Live: this month so far is the last month looked back over.
  const periodMonths = Array.from({ length: span }, (_, i) => shiftMonth(current, -(span - i) + (live ? 1 : 0)));
  const chartMonths = Array.from({ length: 12 }, (_, i) => shiftMonth(current, -(11 - i)));
  const from = `${chartMonths[0]}-01`, to = m.today;
  const regions = await projectRegionsMap(env);
  const logs = await loggedTime(env, from, to);
  const byPerson = new Map(m.people.map((p) => [p.account_id, p]));
  // Per department per month: billable and internal hours, and Units delivered at the Velocity of the time.
  const blank = () => ({ billable: 0, internal: 0, units: 0 });
  const series = Object.fromEntries(DEPT_IDS.map((id) => [id, Object.fromEntries(chartMonths.map((mo) => [mo, blank()]))]));
  const personMonths = new Map();
  const priceOf = new Map(m.departments.map((d) => [d.id, d.pricePerUnit || 0]));
  for (const r of logs) {
    const p = byPerson.get(r.account_id);
    if (!p || !series[p.department]?.[r.month]) continue;
    const h = r.s / 3600;
    const cell = series[p.department][r.month];
    const pm = personMonths.get(p.account_id) || {};
    pm[r.month] ||= blank();
    const both = (fn) => { fn(cell); fn(pm[r.month]); };
    const v = velocityOn(p.velocityHistory, `${r.month}-15`) ?? p.velocity ?? 0;
    const billable = billableProject(r.project, regions, p.department);
    if (billable) both((c) => { c.billable += h; c.units += (h * v) / s.unitHours; });
    else both((c) => { c.internal += h; });
    personMonths.set(p.account_id, pm);
  }
  // Unpaid overtime: everyone's overtime balance as it stood at the end of last week.
  const ot = await overtimeFor(env, m, { personMonths, periodMonths, live });
  const rev = await revenueByMonth(env, country);
  const revOf = (dept, mo) => rev.months.find((x) => x.month === mo)?.[dept] ?? null;
  const inPeriod = (fn) => sum(periodMonths.map(fn));
  const since12 = `${shiftMonth(current, -12)}-01`;
  const quotes = await quoteFigures(env, country, regions, since12);
  const acc = await accuracy(env, country, regions, `${periodMonths[0]}-01`);
  const quoted = await quotedVsLogged(env, m, { country, regions, from: `${periodMonths[0]}-01`, to: `${periodMonths[periodMonths.length - 1]}-31`, priceOf: new Map(m.departments.map((d) => [d.id, d.pricePerUnit || 0])) });
  const sizes = await orderSizes(env, country, since12);
  // The share of a year looked back over; live, this month counts for the part of it gone so far.
  const dom = Number(m.today.slice(8, 10)), dim = new Date(Date.UTC(Number(current.slice(0, 4)), Number(current.slice(5, 7)), 0)).getUTCDate();
  const share = live ? (span - 1 + dom / dim) / 12 : span / 12;

  // Company-wide figures used by more than one department.
  const sellDepts = m.departments.filter((d) => d.sellable);
  const revenueAll = inPeriod((mo) => sum(SELLABLE.map((d) => revOf(d, mo))));
  const revenueKnown = periodMonths.some((mo) => SELLABLE.some((d) => revOf(d, mo) != null));
  const last = rev.months.filter((x) => x.month < current && x.orderBook != null).pop() || rev.months.filter((x) => x.orderBook != null).pop() || null;
  const monthlyRevenue = revenueKnown ? revenueAll / span : null;
  const labourAll = sum(m.departments.map((d) => d.headcountCost));
  const sharedExp = sum(m.departments.filter((d) => !d.sellable).map((d) => d.overheads + d.directCosts));
  const sharedPeople = sum(m.departments.filter((d) => !d.sellable).map((d) => d.headcountCost));
  const targetAll = sum(sellDepts.map((d) => d.settings.revenueTarget || 0));
  const costAll = sum(m.departments.map((d) => d.headcountCost + d.overheads + d.directCosts)) * share;
  const companyNet = revenueKnown && revenueAll ? (revenueAll - costAll) / revenueAll : null;
  const companyRecovery = revenueKnown && costAll ? revenueAll / costAll : null;

  for (const d of m.departments) {
    const ser = series[d.id];
    const billable = inPeriod((mo) => ser[mo]?.billable || 0);
    const delivered = inPeriod((mo) => ser[mo]?.units || 0);
    const available = d.billableHours * share;
    const revenue = d.sellable ? inPeriod((mo) => revOf(d.id, mo)) : null;
    const hasRevenue = d.sellable && periodMonths.some((mo) => revOf(d.id, mo) != null);
    const periodCost = (d.fullCost + (d.sellable ? d.directCosts : 0)) * share;
    const fig = {
      overtime: ot.forDept(d.id),
      quoted: quoted[d.id] || null,
      months: span, billableHours: billable, internalHours: inPeriod((mo) => ser[mo]?.internal || 0), availableHours: available, unitsDelivered: delivered,
      revenue: hasRevenue ? revenue : null, periodCost, profit: hasRevenue ? revenue - periodCost : null,
      revenuePerHead: hasRevenue && d.counted ? (revenue / span) * 12 / d.counted : null,
    };
    const vals = {};
    if (d.sellable) {
      vals.utilisation = available ? billable / available : null;
      vals.realisation = hasRevenue && delivered && d.pricePerUnit ? revenue / (delivered * d.pricePerUnit) : null;
      vals.quoteAccuracy = acc[d.id]?.value ?? null;
      vals.grossMargin = hasRevenue && revenue ? (revenue - (d.directCosts + d.headcountCost) * share) / revenue : null;
      vals.costRecovery = hasRevenue && periodCost ? revenue / periodCost : null;
      fig.labourCostPct = hasRevenue && revenue ? (d.headcountCost * share) / revenue : null;
      fig.contributionMargin = hasRevenue && revenue ? (revenue - (d.directCosts + d.ownCost) * share) / revenue : null;
      fig.netMargin = hasRevenue && revenue ? fig.profit / revenue : null;
      vals.labourCost = fig.labourCostPct;
      vals.contributionMargin = fig.contributionMargin;
      vals.netMargin = fig.netMargin;
      vals.unitsVsPlan = d.plannedUnits ? delivered / (d.plannedUnits * share) : null;
      vals.revenueVsTarget = hasRevenue && d.settings.revenueTarget ? revenue / (d.settings.revenueTarget * share) : null;
      fig.revenuePerUnit = hasRevenue && delivered ? revenue / delivered : null;
      fig.averageJob = d.id === 'service' ? sizes.service : d.id === 'projecting' ? sizes.projecting : null;
      fig.accuracyCount = acc[d.id]?.count ?? 0;
    } else if (d.id === 'sales') {
      vals.winRate = quotes.winRate;
      vals.orderCover = last && monthlyRevenue ? Math.max(0, (last.orderBook || 0) - (last.wipValue || 0)) / monthlyRevenue : null;
      vals.revenueVsTarget = revenueKnown && targetAll ? revenueAll / (targetAll * share) : null;
      vals.netMargin = companyNet;
      Object.assign(fig, { quotesWon: quotes.won, quotesLost: quotes.lost, averageJob: sizes.all, orderBook: last?.orderBook ?? null, workToDo: last ? Math.max(0, (last.orderBook || 0) - (last.wipValue || 0)) : null });
    } else {
      vals.debtorDays = rev.sent90 > 0 ? (rev.owed / rev.sent90) * 90 : null;
      vals.labourCost = revenueKnown && revenueAll ? (labourAll * share) / revenueAll : null;
      vals.overheadShare = revenueKnown && revenueAll ? ((sharedExp + sharedPeople) * share) / revenueAll : null;
      vals.netMargin = companyNet;
      vals.costRecovery = companyRecovery;
      Object.assign(fig, { awaiting: rev.owed, sharedCost: m.sharedCost });
    }
    d.kpis = DEPT_KPIS[d.id].filter((k) => k in (s.weights[d.id] || {})).map((k) => ({ id: k, name: KPIS[k].name, format: KPIS[k].format, about: KPIS[k].about, value: vals[k] ?? null,
      score: scoreOf(k, vals[k], s.thresholds), weight: s.weights[d.id][k], bad: (s.thresholds[k] || KPIS[k]).bad, good: (s.thresholds[k] || KPIS[k]).good }));
    d.score = weighted(d.kpis);
    d.figures = fig;
    d.series = chartMonths.map((mo) => ({ month: mo, billable: ser[mo].billable, internal: ser[mo].internal, units: ser[mo].units, revenue: d.sellable ? revOf(d.id, mo) : null }));
  }
  const ow = m.departments.map((d) => ({ score: d.score, weight: d.settings.overallWeight }));
  const overall = { score: weighted(ow), revenue: revenueKnown ? revenueAll : null, cost: sum(m.departments.map((d) => (d.sellable ? d.fullCost - d.fundShare + d.directCosts : 0))) * share,
    labour: labourAll, people: m.people.filter((p) => p.counted).length,
    netMargin: companyNet,
    profitPerHead: revenueKnown && m.people.some((p) => p.counted) ? ((revenueAll - (labourAll + sum(m.departments.map((d) => d.overheads + d.directCosts))) * share) / span * 12) / m.people.filter((p) => p.counted).length : null,
    revenuePerHead: revenueKnown && m.people.some((p) => p.counted) ? (revenueAll / span * 12) / m.people.filter((p) => p.counted).length : null };

  const access = await peopleAccess(env);
  const hidden = new Set(hiddenFor(viewer, access));
  const deptOfP = new Map(m.people.map((p) => [p.account_id, p.department]));
  return {
    country, countryName: COUNTRIES[country].name, symbol: COUNTRIES[country].symbol, months: span, periodMonths, live: Boolean(live), today: m.today,
    settings: s, kpiInfo: KPIS, overall, hiddenPeople: [...hidden],
    departments: m.departments.map((d) => ({ ...d, ...(hidden.has(d.id) ? { avgCost: null } : {}) })),
    fund: { ...f, people: f.people.filter((r) => !hidden.has(r.department)).slice(0, 200) },
    revenueSource: rev.manual.length ? 'invoices+manual' : 'invoices',
    missing: m.people.filter((p) => p.included && !p.counted).length,
    personMonths: Object.fromEntries([...personMonths].filter(([id]) => !hidden.has(deptOfP.get(id)))),
    overtime: ot.forDept(null),
    personOvertime: Object.fromEntries([...ot.people].filter(([id]) => !hidden.has(deptOfP.get(id)))),
    // Enough about each person to break the figures down by who they come from. No pay.
    peopleBrief: Object.fromEntries(m.people.filter((p) => p.included && !hidden.has(p.department)).map((p) => [p.account_id, { name: p.name, department: p.department, counted: p.counted,
      billableHours: p.billableHours, units: p.capacity.units, velocity: p.velocity, devPlanned: p.prof_dev_h || 0, devUsed: p.devUsedH || 0 }])),
  };
}

// Fetch the latest straight away, for a live view: time logs from Tempo and the WIP's orders.
export async function refreshNow(env, viewer) {
  mustSee(viewer);
  const out = {};
  try { const { pollRecent } = await import('./sync.js'); await pollRecent(env, { force: true }); out.time = true; } catch (err) { out.timeError = err.message; }
  try { const W = await import('./wip.js'); await W.quick(env); out.wip = true; } catch (err) { out.wipError = err.message; }
  return { ok: true, ...out, at: new Date().toISOString() };
}

// ---------- for the quote builder ----------

// Each country's prices and everyone's Velocity, worked out at most every five minutes.
const BOOKS = new Map();
export async function priceBook(env, country, { fresh = false } = {}) {
  country = countryArg(country);
  const hit = BOOKS.get(country);
  if (!fresh && hit && Date.now() - hit.at < 5 * 60_000) return hit.book;
  const m = await model(env, country);
  const f = await fund(env, m);
  price(m, f.cashForPrice);
  const s = m.settings;
  const book = {
    country, symbol: COUNTRIES[country].symbol, unitHours: s.unitHours, siteDayHours: s.siteDayHours, tokenHours: s.tokenHours,
    departments: Object.fromEntries(m.departments.filter((d) => d.sellable).map((d) => [d.id, {
      pricePerUnit: d.pricePerUnit ?? null, costPerUnit: d.costPerUnit ?? null, pricePerSiteDay: d.pricePerSiteDay ?? null, costPerSiteDay: d.costPerSiteDay ?? null }])),
    people: Object.fromEntries(m.people.filter((p) => p.velocity).map((p) => [p.account_id, { velocity: p.velocity, department: p.department }])),
  };
  BOOKS.set(country, { at: Date.now(), book });
  return book;
}
export const forgetPrices = () => BOOKS.clear();

// Someone's Velocity now, from whichever country they're in; 1, the average, when there's none yet.
export async function velocityNow(env, accountId) {
  for (const c of Object.keys(COUNTRIES)) {
    const b = await priceBook(env, c);
    if (b.people[accountId]) return { velocity: b.people[accountId].velocity, known: true, country: c };
  }
  return { velocity: 1, known: false, country: null };
}

// Units logged on categories (and their sub-tasks), each hour at the Velocity of whoever logged it at the time.
export async function unitsOn(env, categoryIds, unitHours = 7.5) {
  const vh = await velocityHistory(env);
  const out = new Map(categoryIds.map((id) => [String(id), { units: 0, hours: 0, people: new Set() }]));
  const ids = [...out.keys()];
  for (let i = 0; i < ids.length; i += 40) {
    const part = ids.slice(i, i + 40);
    const q = part.map(() => '?').join(', ');
    const { results } = await env.DB.prepare(
      `SELECT l.account_id, l.issue_id, j.parent_id, l.work_date, l.seconds FROM xp_ledger l LEFT JOIN jobs j ON j.issue_id = l.issue_id
        WHERE l.issue_id IN (${q}) OR j.parent_id IN (${q})`
    ).bind(...part, ...part).all();
    for (const r of results) {
      const c = out.get(String(r.issue_id)) || out.get(String(r.parent_id));
      if (!c) continue;
      const v = velocityOn(vh.get(r.account_id), r.work_date) || 1;
      c.hours += r.seconds / 3600;
      c.units += (r.seconds / 3600) * v / unitHours;
      c.people.add(r.account_id);
    }
  }
  for (const c of out.values()) c.people = c.people.size;
  return out;
}

// ---------- people: list, one person, saving ----------

export async function people(env, viewer, { country } = {}) {
  mustSee(viewer);
  country = countryArg(country);
  const m = await model(env, country);
  const f = await fund(env, m);
  price(m, f.cashForPrice);
  const { results: others } = await env.DB.prepare('SELECT account_id, country FROM perf_people').all();
  const access = await peopleAccess(env);
  const hidden = new Set(hiddenFor(viewer, access));
  return {
    country, symbol: COUNTRIES[country].symbol, settings: m.settings, departments: DEPARTMENTS, expenseCategories: EXPENSE_CATEGORIES,
    // The people of a team the viewer can't see aren't sent at all.
    people: m.people.filter((p) => !hidden.has(p.department)).map((p) => ({ ...p, emp: undefined, velocityHistory: p.velocityHistory.slice(-12) })),
    hidden: [...hidden],
    deptPrices: Object.fromEntries(m.departments.map((d) => [d.id, { costPerUnit: d.costPerUnit ?? null, pricePerUnit: d.pricePerUnit ?? null, avgCost: hidden.has(d.id) ? null : d.avgCost }])),
    elsewhere: others.filter((o) => o.country && o.country !== country).length,
  };
}

export async function personDetail(env, viewer, { id, country } = {}) {
  mustSee(viewer);
  const m = await model(env, countryArg(country));
  const p = m.people.find((x) => x.account_id === id);
  if (!p) throw refuse('That person isn\'t in this country\'s figures.', 404);
  mustSeePeople(viewer, await peopleAccess(env), p.department);
  const from = `${shiftMonth(thisMonth(), -11)}-01`;
  const regions = await projectRegionsMap(env);
  const logs = (await loggedTime(env, from, m.today)).filter((r) => r.account_id === id);
  price(m, (await fund(env, m)).cashForPrice);
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(thisMonth(), -(11 - i))).map((mo) => {
    const mine = logs.filter((r) => r.month === mo);
    const billable = sum(mine.filter((r) => billableProject(r.project, regions, p.department)).map((r) => r.s / 3600));
    const internal = sum(mine.filter((r) => !billableProject(r.project, regions, p.department)).map((r) => r.s / 3600));
    const v = velocityOn(p.velocityHistory, `${mo}-15`) ?? p.velocity ?? 0;
    return { month: mo, billable, internal, units: (billable * v) / m.settings.unitHours, expected: p.capacity.units / 12 };
  });
  const { results: log } = await env.DB.prepare("SELECT at, actor_name, action, changes FROM audit_log WHERE area = 'Performance' AND subject_type = 'person' AND subject_id = ? ORDER BY id DESC LIMIT 20").bind(id).all();
  // Their overtime balance week by week, and what it's worth, as at the end of last week.
  const pm = new Map([[p.account_id, Object.fromEntries(months.map((x) => [x.month, x]))]]);
  const ot = await overtimeFor(env, { ...m, people: [p] }, { personMonths: pm, periodMonths: months.slice(-4, -1).map((x) => x.month), weeks: true });
  const xs = await xpSettings(env);
  const mine = (await velocityFactors(env, { settings: xs })).get(p.account_id);
  const held = await env.DB.prepare('SELECT perf_factor_week FROM employees WHERE account_id = ?').bind(p.account_id).first().catch(() => null);
  const xp = { on: xs.on, week: held?.perf_factor_week ?? 1, now: mine?.factor ?? 1, raw: mine?.raw ?? null, earned: mine?.earned ?? 0, paid: mine?.paid ?? 0, jobs: mine?.jobs ?? 0, enough: Boolean(mine?.enough), list: (mine?.list || []).slice(0, 15) };
  return { person: { ...p, emp: undefined }, months, xp, overtime: ot.people.get(p.account_id) || null, log: log.map((r) => ({ ...r, changes: JSON.parse(r.changes || '[]') })) };
}

export async function savePerson(env, viewer, body) {
  mustSee(viewer);
  forgetPrices();
  const id = String(body.accountId || '');
  const before = await env.DB.prepare('SELECT * FROM perf_people WHERE account_id = ?').bind(id).first();
  const emp = id.startsWith('ext-') ? (before ? { account_id: id, name: before.name } : null) : await env.DB.prepare('SELECT * FROM employees WHERE account_id = ?').bind(id).first();
  if (!emp) throw refuse('That person isn\'t in the hub.', 404);
  // Their team now and the one they're moving to must both be open to whoever changes them.
  mustSeePeople(viewer, await peopleAccess(env), before?.department || guessDepartment(emp), DEPT_IDS.includes(body.department) ? body.department : null);
  const row = {
    country: body.country in COUNTRIES ? body.country : before?.country || countryOf(emp),
    department: DEPT_IDS.includes(body.department) ? body.department : before?.department || guessDepartment(emp),
    role: id.startsWith('ext-') ? String(body.role ?? before?.role ?? '').slice(0, 80) : before?.role ?? null,
    name: id.startsWith('ext-') ? String(body.name ?? before?.name ?? '').trim().slice(0, 120) || before?.name || 'Unnamed' : null,
    paid_overtime: body.paidOvertime === undefined ? before?.paid_overtime || 0 : body.paidOvertime ? 1 : 0,
    included: body.included === undefined ? (before ? before.included : 1) : body.included ? 1 : 0,
    notes: String(body.notes ?? before?.notes ?? '').slice(0, 500),
  };
  for (const k of PERSON_FIELDS) row[k] = k in body ? pos(body[k]) : before ? before[k] : null;
  const cols = ['country', 'department', 'role', 'name', 'paid_overtime', 'included', 'notes', ...PERSON_FIELDS];
  await env.DB.prepare(`INSERT INTO perf_people (account_id, ${cols.join(', ')}, updated_at, updated_by) VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .bind(id, ...cols.map((c) => row[c]), nowIso(), viewer.email || null).run();
  // The audit log says which fields changed, never the amounts, so pay stays inside this tile.
  const money = new Set(COST_FIELDS);
  const changes = cols.filter((c) => String(before?.[c] ?? '') !== String(row[c] ?? ''))
    .map((c) => (money.has(c) ? { label: LABELS[c] || c, before: before?.[c] == null ? '' : 'set', after: row[c] == null ? '' : 'changed' } : { label: LABELS[c] || c, before: before?.[c] ?? '', after: row[c] ?? '' }));
  if (changes.length) await Audit.record(env, viewer, { area: 'Performance', action: before ? 'Person changed' : 'Person added', subjectType: 'person', subjectId: id, label: emp.name, changes });
  if (!id.startsWith('ext-') && 'holidays' in body) {
    await env.DB.prepare('UPDATE employees SET holiday_days = ? WHERE account_id = ?').bind(row.holidays, id).run().catch(() => null);
  }
  await recordVelocities(env, row.country);
  if (before?.country && before.country !== row.country) await recordVelocities(env, before.country);
  return { ok: true };
}

const LABELS = { salary: 'Salary', bonus: 'Bonus', employer_tax: 'Employer NI / UIF', pension: 'Pension', training: 'Training', other_cost: 'Other costs',
  holidays: 'Holidays', stat_holidays: 'Bank holidays', prof_dev_h: 'Professional development', mentoring_h: 'Mentoring', sales_support_h: 'Sales support',
  testing_h: 'Testing', management_h: 'Team management', site_days: 'Site days', product_units: 'Product Units', country: 'Country', department: 'Department',
  role: 'Role', name: 'Name', paid_overtime: 'Paid for overtime', included: 'Counted', notes: 'Notes' };

// Someone who isn't in the hub (an outsourced engineer, say), kept only in this tile.
export async function addPerson(env, viewer, body) {
  mustSee(viewer);
  const name = String(body.name || '').trim().slice(0, 120);
  if (!name) throw refuse('Give them a name.');
  const country = countryArg(body.country);
  const department = DEPT_IDS.includes(body.department) ? body.department : 'projecting';
  mustSeePeople(viewer, await peopleAccess(env), department);
  const id = `ext-${crypto.randomUUID().slice(0, 12)}`;
  await env.DB.prepare('INSERT INTO perf_people (account_id, name, country, department, role, included, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .bind(id, name, country, department, String(body.role || '').slice(0, 80), nowIso(), viewer.email || null).run();
  await Audit.record(env, viewer, { area: 'Performance', action: 'Person added (not in the hub)', subjectType: 'person', subjectId: id, label: name, changes: [{ label: 'Department', before: '', after: department }] });
  return { ok: true, id };
}

export async function removePerson(env, viewer, body) {
  mustSee(viewer);
  const id = String(body.accountId || '');
  if (!id.startsWith('ext-')) throw refuse('Only people added here can be removed. People in the hub can be left out with Count in the figures.');
  const row = await env.DB.prepare('SELECT * FROM perf_people WHERE account_id = ?').bind(id).first();
  if (!row) return { ok: true };
  mustSeePeople(viewer, await peopleAccess(env), row.department);
  await env.DB.batch([env.DB.prepare('DELETE FROM perf_people WHERE account_id = ?').bind(id), env.DB.prepare('DELETE FROM perf_velocity WHERE account_id = ?').bind(id)]);
  await Audit.record(env, viewer, { area: 'Performance', action: 'Person removed', subjectType: 'person', subjectId: id, label: row.name, changes: [] });
  await recordVelocities(env, row.country || 'uk');
  return { ok: true };
}

// Today's Velocity for anyone whose has moved, so time logged from today counts at the new rate.
// Earlier time keeps the Velocity it was logged at.
export async function recordVelocities(env, country, m = null, { onlyMissing = false } = {}) {
  m ||= await model(env, country);
  const stmts = [];
  for (const p of m.people) {
    if (p.velocityNow == null) continue;
    const lastV = p.velocityHistory.length ? p.velocityHistory[p.velocityHistory.length - 1].velocity : null;
    if (onlyMissing ? lastV != null : lastV != null && Math.abs(lastV - p.velocityNow) < 0.005) continue;
    stmts.push(env.DB.prepare(`INSERT INTO perf_velocity (account_id, from_date, velocity) VALUES (?, ?, ?)
      ON CONFLICT(account_id, from_date) DO UPDATE SET velocity = excluded.velocity`).bind(p.account_id, m.today, Math.round(p.velocityNow * 10000) / 10000));
    p.velocityHistory = [...p.velocityHistory.filter((h) => h.from !== m.today), { from: m.today, velocity: p.velocityNow }];
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return stmts.length;
}

// ---------- expenses and revenue lines ----------

export async function saveExpense(env, viewer, body) {
  mustSee(viewer);
  forgetPrices();
  const country = countryArg(body.country);
  const department = DEPT_IDS.includes(body.department) ? body.department : null;
  const name = String(body.name || '').trim().slice(0, 120);
  if (!department || !name) throw refuse('Give the expense a name and a department.');
  const category = EXPENSE_CATEGORIES.includes(body.category) ? body.category : 'Other';
  const annual = pos(body.annual) || 0;
  const id = Number(body.id) || null;
  const before = id ? await env.DB.prepare('SELECT * FROM perf_expenses WHERE id = ?').bind(id).first() : null;
  if (id && !before) throw refuse('That expense has gone.', 404);
  if (before) await env.DB.prepare('UPDATE perf_expenses SET department = ?, name = ?, category = ?, annual = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(department, name, category, annual, nowIso(), viewer.email || null, id).run();
  else await env.DB.prepare('INSERT INTO perf_expenses (country, department, name, category, annual, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(country, department, name, category, annual, nowIso(), viewer.email || null).run();
  await Audit.record(env, viewer, { area: 'Performance', action: before ? 'Expense changed' : 'Expense added', subjectType: 'expense', subjectId: id, label: `${name} (${COUNTRIES[country].name})`,
    changes: [{ label: 'Annual amount', before: before?.annual ?? '', after: annual }, { label: 'Department', before: before?.department ?? '', after: department }].filter((c) => String(c.before) !== String(c.after)) });
  return { ok: true };
}

export async function removeExpense(env, viewer, body) {
  mustSee(viewer);
  const row = await env.DB.prepare('SELECT * FROM perf_expenses WHERE id = ?').bind(Number(body.id)).first();
  if (!row) return { ok: true };
  await env.DB.prepare('DELETE FROM perf_expenses WHERE id = ?').bind(row.id).run();
  await Audit.record(env, viewer, { area: 'Performance', action: 'Expense removed', subjectType: 'expense', subjectId: row.id, label: row.name, changes: [{ label: 'Annual amount', before: row.annual, after: '' }] });
  return { ok: true };
}

export async function saveRevenue(env, viewer, body) {
  mustSee(viewer);
  const country = countryArg(body.country);
  const department = SELLABLE.includes(body.department) ? body.department : null;
  const month = /^\d{4}-\d{2}$/.test(body.month || '') ? body.month : null;
  const amount = num(body.amount);
  if (!department || !month || amount == null) throw refuse('Give a department, a month and an amount.');
  const note = String(body.note || '').slice(0, 200);
  const id = Number(body.id) || null;
  if (id) await env.DB.prepare('UPDATE perf_revenue SET department = ?, month = ?, amount = ?, note = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(department, month, amount, note, nowIso(), viewer.email || null, id).run();
  else await env.DB.prepare('INSERT INTO perf_revenue (country, department, month, amount, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(country, department, month, amount, note, nowIso(), viewer.email || null).run();
  await Audit.record(env, viewer, { area: 'Performance', action: id ? 'Revenue changed' : 'Revenue added', subjectType: 'revenue', subjectId: id, label: `${department} ${month} (${COUNTRIES[country].name})`, changes: [{ label: 'Amount', before: '', after: amount }] });
  return { ok: true };
}

export async function removeRevenue(env, viewer, body) {
  mustSee(viewer);
  const row = await env.DB.prepare('SELECT * FROM perf_revenue WHERE id = ?').bind(Number(body.id)).first();
  if (!row) return { ok: true };
  await env.DB.prepare('DELETE FROM perf_revenue WHERE id = ?').bind(row.id).run();
  await Audit.record(env, viewer, { area: 'Performance', action: 'Revenue removed', subjectType: 'revenue', subjectId: row.id, label: `${row.department} ${row.month}`, changes: [{ label: 'Amount', before: row.amount, after: '' }] });
  return { ok: true };
}

// ---------- settings page and access ----------

export async function settingsView(env, viewer, { country } = {}) {
  mustSee(viewer);
  country = countryArg(country);
  const [settings, config, { results: expenses }, { results: revenue }, { results: emps }] = await Promise.all([
    loadSettings(env, country), loadAccessConfig(env),
    env.DB.prepare('SELECT * FROM perf_expenses WHERE country = ? ORDER BY department, name').bind(country).all(),
    env.DB.prepare('SELECT * FROM perf_revenue WHERE country = ? ORDER BY month DESC, department').bind(country).all(),
    env.DB.prepare("SELECT account_id, name, email FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending-%' ORDER BY name").all(),
  ]);
  const named = Array.isArray(config.tileAdmins?.performance) ? config.tileAdmins.performance : [];
  return {
    country, symbol: COUNTRIES[country].symbol, settings, defaults: defaults(country), departments: DEPARTMENTS, kpis: KPIS, expenseCategories: EXPENSE_CATEGORIES,
    rewards: REWARDS.filter((r) => r[5] === 'money').map(([id, name]) => ({ id, name })),
    expenses, revenue,
    access: { people: named.map((id) => ({ id, name: emps.find((e) => e.account_id === id)?.name || id })), everyone: emps.map((e) => ({ id: e.account_id, name: e.name })) },
    peopleAccess: await (async () => {
      const pa = await peopleAccess(env);
      const nameOf = (id) => emps.find((e) => e.account_id === id)?.name || id;
      return { canChange: Boolean(viewer.isAdmin) || seesAll(viewer, pa),
        departments: Object.fromEntries([...DEPT_IDS, 'all'].map((d) => [d, pa[d].map((id) => ({ id, name: nameOf(id) }))])) };
    })(),
  };
}

// Named people open the tile; nobody gets in through a group. Hub admins always can.
export async function saveAccess(env, viewer, body) {
  mustSee(viewer);
  const { results } = await env.DB.prepare("SELECT account_id, name FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending-%'").all();
  const names = new Map(results.map((e) => [e.account_id, e.name]));
  const people = [...new Set((Array.isArray(body.people) ? body.people : []).map(String))].filter((id) => names.has(id));
  const config = JSON.parse(JSON.stringify(await loadAccessConfig(env)));
  config.tileAdmins ||= {};
  const before = config.tileAdmins.performance || [];
  // Nobody takes themselves off by accident unless an admin is left to put them back.
  if (!viewer.isAdmin && viewer.accountId && before.includes(viewer.accountId) && !people.includes(viewer.accountId)) throw refuse('You can\'t take yourself off. Ask someone else with access to.');
  if (people.length) config.tileAdmins.performance = people; else delete config.tileAdmins.performance;
  await saveAccessConfig(env, config);
  const say = (ids) => ids.map((id) => names.get(id) || id).join(', ') || 'Nobody';
  await Audit.record(env, viewer, { area: 'Performance', action: 'Access changed', subjectType: 'access', subjectId: 'performance', label: TILES.performance.name, changes: [{ label: 'People with access', before: say(before), after: say(people) }] });
  return { ok: true, people: people.map((id) => ({ id, name: names.get(id) })) };
}


// ---------- XP from Velocity ----------
// Each person's XP rate is scaled by how their finished work compares with what was quoted for it:
// the quoted Units of every category finished in the last few months, shared between the people who
// worked on it by their part of the time, against the Units their time cost (hours at their Velocity).
// An accepted dispute's estimate counts as the quote. Time covered by an agreed modifier (unwell,
// supporting apprentices and so on) is left out. The figure is worked out each Monday and held for
// the week; time keeps the figure it was logged with, so it only ever applies from then on.
export const XP_DEFAULTS = { on: false, floor: 0.8, ceiling: 1.25, months: 3, minHours: 20, minJobs: 2 };

export async function xpSettings(env) {
  let saved = {};
  try { saved = JSON.parse((await getState(env, 'perf_xp')) || '{}'); } catch { saved = {}; }
  const n = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d);
  return { on: Boolean(saved.on), floor: n(saved.floor, XP_DEFAULTS.floor), ceiling: n(saved.ceiling, XP_DEFAULTS.ceiling), months: n(saved.months, XP_DEFAULTS.months),
    minHours: n(saved.minHours, XP_DEFAULTS.minHours), minJobs: n(saved.minJobs, XP_DEFAULTS.minJobs) };
}

export async function saveXpSettings(env, viewer, body) {
  mustSee(viewer);
  if (!viewer.isAdmin) throw refuse('Only admins can change how Velocity affects XP.', 403);
  const now = await xpSettings(env);
  const n = (v, lo, hi, d) => { const x = Number(v); return v === undefined || v === '' || !Number.isFinite(x) ? d : Math.min(hi, Math.max(lo, x)); };
  const next = {
    on: body.on === undefined ? now.on : Boolean(body.on),
    floor: n(body.floor, 0.5, 1, now.floor), ceiling: n(body.ceiling, 1, 2, now.ceiling),
    months: Math.round(n(body.months, 1, 12, now.months)), minHours: n(body.minHours, 0, 500, now.minHours), minJobs: Math.round(n(body.minJobs, 1, 50, now.minJobs)),
  };
  await setState(env, 'perf_xp', JSON.stringify(next));
  await Audit.record(env, viewer, { area: 'Performance', action: 'XP from Velocity changed', subjectType: 'settings', subjectId: 'xp',
    changes: Object.keys(next).filter((k) => next[k] !== now[k]).map((k) => ({ label: k, before: String(now[k]), after: String(next[k]) })) }).catch(() => {});
  // Switching it on or off takes effect from now, for the rest of the week.
  if (next.on !== now.on || next.floor !== now.floor || next.ceiling !== now.ceiling) await freezeXpFactors(env, { force: true });
  return { ok: true, settings: next };
}

const minusMonths = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 10); };

// Earned and paid Units for everyone with finished work in the window, from what's known today.
export async function velocityFactors(env, { today = londonDate(), settings = null } = {}) {
  const st = settings || await xpSettings(env);
  const from = minusMonths(today, st.months);
  const cats = new Map();
  const { results: elo } = await env.DB.prepare(`SELECT m.category_id, m.epic_key, m.discipline, m.issue_key, COALESCE(o.estimate_seconds, m.estimate_seconds) AS est
      FROM elo_matches m LEFT JOIN job_overrides o ON o.category_id = m.category_id WHERE m.done_date >= ? AND m.done_date <= ? AND COALESCE(o.estimate_seconds, m.estimate_seconds) > 0`)
    .bind(from, today).all().catch(() => ({ results: [] }));
  const { results: qs } = await env.DB.prepare(`SELECT q.epic_key, s.discipline, s.unit_velocity FROM quote_sections s JOIN quotes q ON q.id = s.quote_id
     WHERE q.epic_key IS NOT NULL AND s.unit_velocity IS NOT NULL`).all().catch(() => ({ results: [] }));
  const quotedV = new Map(qs.map((r) => [`${r.epic_key}|${r.discipline}`, r.unit_velocity]));
  for (const r of elo) cats.set(String(r.category_id), { key: r.issue_key, quoted: (r.est / 3600) * (quotedV.get(`${r.epic_key}|${r.discipline}`) || 1), logged: 0, by: new Map() });
  const { results: mes } = await env.DB.prepare('SELECT issue_id, issue_key, estimate_seconds FROM mes_matches WHERE done_date >= ? AND done_date <= ? AND estimate_seconds > 0')
    .bind(from, today).all().catch(() => ({ results: [] }));
  for (const r of mes) cats.set(String(r.issue_id), { key: r.issue_key, quoted: r.estimate_seconds / 3600, logged: 0, by: new Map() });
  // Agreed modifiers: time they cover doesn't count either way.
  const { results: mods } = await env.DB.prepare("SELECT account_id, start_date, end_date FROM modifiers WHERE status = 'approved' AND (end_date IS NULL OR end_date >= ?)").bind(minusMonths(from, 12)).all().catch(() => ({ results: [] }));
  const covered = (id, date) => mods.some((m) => m.account_id === id && m.start_date <= date && (!m.end_date || m.end_date >= date));
  const vh = await velocityHistory(env);
  const ids = [...cats.keys()];
  for (let i = 0; i < ids.length; i += 40) {
    const part = ids.slice(i, i + 40);
    const q = part.map(() => '?').join(', ');
    const { results } = await env.DB.prepare(
      `SELECT l.account_id, l.issue_id, j.parent_id, l.work_date, l.seconds FROM xp_ledger l LEFT JOIN jobs j ON j.issue_id = l.issue_id
        WHERE l.issue_id IN (${q}) OR j.parent_id IN (${q})`
    ).bind(...part, ...part).all();
    for (const r of results) {
      const c = cats.get(String(r.issue_id)) || cats.get(String(r.parent_id));
      if (!c) continue;
      // Everyone's time counts towards how far over or under the job came in.
      const units = (r.seconds / 3600) * (velocityOn(vh.get(r.account_id), r.work_date) || 1);
      c.logged += units;
      const mine = c.by.get(r.account_id) || { units: 0, hours: 0, skipped: 0 };
      if (covered(r.account_id, r.work_date)) mine.skipped += units; else { mine.units += units; mine.hours += r.seconds / 3600; }
      c.by.set(r.account_id, mine);
    }
  }
  const out = new Map();
  for (const c of cats.values()) {
    if (!c.logged) continue;
    for (const [id, m] of c.by) {
      if (!m.units) continue;
      const p = out.get(id) || { earned: 0, paid: 0, hours: 0, jobs: 0, list: [] };
      const share = m.units / c.logged;
      p.earned += c.quoted * share; p.paid += m.units; p.hours += m.hours; p.jobs++;
      p.list.push({ key: c.key, earned: c.quoted * share, paid: m.units });
      out.set(id, p);
    }
  }
  for (const p of out.values()) {
    p.raw = p.paid ? p.earned / p.paid : null;
    p.enough = p.hours >= st.minHours && p.jobs >= st.minJobs;
    p.factor = p.enough && p.raw != null ? Math.min(st.ceiling, Math.max(st.floor, p.raw)) : 1;
    p.list.sort((a, b) => b.paid - a.paid);
  }
  return out;
}

// Monday: this week's figure for everyone, kept for the record and, when switched on, for the XP rate.
export async function freezeXpFactors(env, { force = false } = {}) {
  const today = londonDate();
  const d = new Date(`${today}T12:00:00Z`);
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
  if (!force && (await getState(env, 'perf_xp_week_of')) === monday) return { skipped: 'Already worked out this week' };
  const st = await xpSettings(env);
  const f = await velocityFactors(env, { today, settings: st });
  const { results: emps } = await env.DB.prepare('SELECT account_id FROM employees WHERE active = 1').all();
  const stmts = [];
  for (const e of emps) {
    const p = f.get(e.account_id);
    const factor = st.on && p ? Math.round(p.factor * 1000) / 1000 : 1;
    stmts.push(env.DB.prepare('UPDATE employees SET perf_factor_week = ? WHERE account_id = ?').bind(factor, e.account_id));
    if (p) stmts.push(env.DB.prepare(`INSERT INTO perf_factors (account_id, week_start, factor, raw, earned, paid, hours, jobs, applied) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, week_start) DO UPDATE SET factor = excluded.factor, raw = excluded.raw, earned = excluded.earned, paid = excluded.paid, hours = excluded.hours, jobs = excluded.jobs, applied = excluded.applied`)
      .bind(e.account_id, monday, p.factor, p.raw, p.earned, p.paid, p.hours, p.jobs, st.on ? 1 : 0));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  await setState(env, 'perf_xp_week_of', monday);
  return { week: monday, people: f.size, on: st.on };
}

// For the Performance tile: everyone's figure now, and this week's held one.
export async function xpView(env, viewer) {
  mustSee(viewer);
  const st = await xpSettings(env);
  const f = await velocityFactors(env, { settings: st });
  const { results: emps } = await env.DB.prepare('SELECT account_id, name, perf_factor_week FROM employees WHERE active = 1 ORDER BY name').all();
  const people = emps.filter((e) => f.has(e.account_id) || (e.perf_factor_week != null && e.perf_factor_week !== 1)).map((e) => {
    const p = f.get(e.account_id);
    return { id: e.account_id, name: e.name, week: e.perf_factor_week ?? 1, now: p?.factor ?? 1, raw: p?.raw ?? null, earned: p?.earned ?? 0, paid: p?.paid ?? 0, hours: p?.hours ?? 0, jobs: p?.jobs ?? 0, enough: Boolean(p?.enough), jobsList: (p?.list || []).slice(0, 12) };
  });
  return { settings: st, people, weekOf: await getState(env, 'perf_xp_week_of'), isAdmin: Boolean(viewer.isAdmin) };
}

// One person's own figure, for their profile.
export async function myXpFactor(env, accountId) {
  const st = await xpSettings(env);
  if (!st.on || !accountId) return null;
  const { results } = await env.DB.prepare('SELECT week_start, factor, raw, earned, paid, hours, jobs FROM perf_factors WHERE account_id = ? AND applied = 1 ORDER BY week_start DESC LIMIT 1').bind(accountId).all().catch(() => ({ results: [] }));
  const emp = await env.DB.prepare('SELECT perf_factor_week FROM employees WHERE account_id = ?').bind(accountId).first().catch(() => null);
  const r = results[0];
  return { factor: emp?.perf_factor_week ?? 1, raw: r?.raw ?? null, jobs: r?.jobs ?? 0, hours: r?.hours ?? 0, enough: Boolean(r && r.hours >= st.minHours && r.jobs >= st.minJobs), months: st.months, floor: st.floor, ceiling: st.ceiling, week: r?.week_start || null };
}
