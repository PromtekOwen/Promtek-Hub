// Time off in lieu. Each person has a running overtime balance: time logged over
// their contracted hours adds to it, and a working day short of the daily share of
// those hours takes the difference off. Time logged to the TOIL item (PMB-25) is
// time off being taken, so it doesn't count as worked and comes off the balance.
// Lunch and breaks (PMB-1) aren't working time, so they never count.
//
// The balance runs from when they started logging time consistently, so the weeks
// before anyone used Tempo don't count against them. After that, a working day with
// nothing logged is a full day short, and they're told how much those days took off.
// Admins can add or take off hours, to bring in balances kept elsewhere or put one right.
//
// Holiday (PMB-2): a day's holiday counts as no more than their daily hours, so a day logged
// as 8 hours against a 7.5-hour day isn't half an hour of overtime; any other work that day is
// on top, so working on a day booked off is overtime. Holiday runs by calendar year: once someone
// has used their allowance (their holiday days, pro rata in the year they start), any more holiday
// logged is time off in lieu and comes off the balance. Bank holidays are days off like weekends:
// nothing is expected, holiday logged on them is ignored, and any other work is overtime.
// Personal development (PMB-24) is capped the same way: a day of it counts as no more than their daily hours.
import { getIssue } from './jira.js';
import { getState, setState, londonDate } from './sync.js';
import { lunchIssueId, issueIdOf } from './specialitems.js';
import { bankHolidays } from './bankholidays.js';
import { countryOf } from './permissions.js';
import { weekHoursOf, workDaysOf, weekdayOf } from './hours.js';
import { record } from './audit.js';

export const TOIL_KEY = 'PMB-25';
export const HOLIDAY_KEY = 'PMB-2';
export const holidayIssueId = (env) => issueIdOf(env, HOLIDAY_KEY);
export const DEVELOPMENT_KEY = 'PMB-24';
export const developmentIssueId = (env) => issueIdOf(env, DEVELOPMENT_KEY);
const DAY_MS = 86_400_000;
const LOOK_BACK_DAYS = 3 * 366;
const MAX_ADJUST_HOURS = 1000;

const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const mondayOfDay = (iso) => addDays(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

// The TOIL item's Jira ID, looked up once.
export async function toilIssueId(env) {
  const saved = await getState(env, 'toil_issue_id');
  if (saved) return saved;
  const cached = await env.DB.prepare('SELECT issue_id FROM jobs WHERE issue_key = ?').bind(TOIL_KEY).first().catch(() => null);
  let id = cached?.issue_id || null;
  if (!id) id = (await getIssue(env, TOIL_KEY, ['summary']).catch(() => null))?.id || null;
  if (id) await setState(env, 'toil_issue_id', String(id));
  return id ? String(id) : null;
}

export const dailySecondsOf = (emp) => Math.round((weekHoursOf(emp) * 3600) / workDaysOf(emp?.work_days).length);

// One day's effect on the balance. Today only counts once it's over the day's
// share, so a day still being worked never takes anything off; TOIL taken today comes off straight away.
export function dayChange({ date, total, toil, workDay, daily, today }) {
  const worked = total - toil;
  if (!workDay) return worked - toil;
  if (date < today) return worked - daily;
  return total >= daily ? worked - daily : 0 - toil;
}

// Where the balance starts: the first working day with time logged that begins a
// steady run of logging, at least three working days in four over the next four weeks
// (or up to today, if that's sooner). A few logs here and there while people were still
// getting used to Tempo don't start it; a gap later on doesn't restart it.
export const STEADY_DAYS = 20;
export const STEADY_SHARE = 0.75;
export function startOf({ days, workDays, floor, today, offDays = null }) {
  const working = [];
  for (let d = floor; d < today; d = addDays(d, 1)) if (workDays.includes(weekdayOf(d)) && !offDays?.has(d)) working.push(d);
  const logged = working.map((d) => (days.get(d)?.total || 0) > 0);
  for (let i = 0; i < working.length; i++) {
    if (!logged[i]) continue;
    const window = logged.slice(i, i + STEADY_DAYS);
    if (window.filter(Boolean).length >= Math.ceil(window.length * STEADY_SHARE)) return working[i];
  }
  // Nobody steady yet: from today, so nothing counts against them.
  return today;
}

// A calendar year's holiday allowance in seconds, pro rata from the start date in the year they joined.
// Null when no allowance has been set, so no holiday is ever treated as time off in lieu.
export function allowanceFor(emp, year, daily) {
  const days = Number(emp?.holiday_days);
  if (emp?.holiday_days == null || emp?.holiday_days === '' || !Number.isFinite(days)) return null;
  let share = 1;
  const start = String(emp.start_date || '');
  if (start.startsWith(`${year}-`)) {
    const total = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY_MS;
    const left = (Date.UTC(year + 1, 0, 1) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS;
    share = Math.max(0, Math.min(1, left / total));
  }
  return Math.round(days * share * daily);
}

export async function balanceFor(env, emp, { today = londonDate(), toilId, lunchId, holidayId, developmentId } = {}) {
  if (!emp?.account_id) return null;
  const ledgerStart = (await getState(env, 'ledger_start')) || addDays(today, -LOOK_BACK_DAYS);
  const lookBack = addDays(today, -LOOK_BACK_DAYS);
  const floor = [ledgerStart, emp.start_date || '', lookBack].sort().pop();
  const id = toilId === undefined ? await toilIssueId(env) : toilId;
  const lunch = lunchId === undefined ? await lunchIssueId(env) : lunchId;
  const hol = holidayId === undefined ? await holidayIssueId(env).catch(() => null) : holidayId;
  const dev = developmentId === undefined ? await developmentIssueId(env).catch(() => null) : developmentId;
  const { results } = await env.DB.prepare(
    `SELECT work_date, SUM(CASE WHEN issue_id = ? THEN 0 ELSE seconds END) AS total, SUM(CASE WHEN issue_id = ? THEN seconds ELSE 0 END) AS toil,
            SUM(CASE WHEN issue_id = ? THEN seconds ELSE 0 END) AS holiday, SUM(CASE WHEN issue_id = ? THEN seconds ELSE 0 END) AS development
       FROM xp_ledger WHERE account_id = ? AND work_date BETWEEN ? AND ? GROUP BY work_date`
  ).bind(lunch || '', id || '', hol || '', dev || '', emp.account_id, floor, today).all();
  const days = new Map(results.map((r) => [r.work_date, { total: r.total || 0, toil: r.toil || 0, holiday: r.holiday || 0, development: r.development || 0 }]));
  const workDays = workDaysOf(emp.work_days);
  const daily = dailySecondsOf(emp);
  const years = [];
  for (let y = Number(floor.slice(0, 4)); y <= Number(today.slice(0, 4)); y++) years.push(y);
  const offDays = await bankHolidays(env, countryOf(emp), years).catch(() => new Set());
  const start = startOf({ days, workDays, floor, today, offDays });

  const weeks = new Map();
  let worked = 0;
  let taken = 0;
  // Holiday used in each calendar year, and the holiday over the allowance that became time off in lieu.
  const holidayYears = new Map();
  const yearOf = (d) => {
    const y = Number(d.slice(0, 4));
    if (!holidayYears.has(y)) holidayYears.set(y, { year: y, allowance: allowanceFor(emp, y, daily), used: 0, over: 0 });
    return holidayYears.get(y);
  };
  // Working days since the start with nothing logged at all: each takes a full day off.
  const missing = [];
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const day = days.get(d) || { total: 0, toil: 0, holiday: 0, development: 0 };
    const bank = offDays.has(d);
    const workDay = workDays.includes(weekdayOf(d)) && !bank;
    if (workDay && d < today && !(day.total > 0)) missing.push(d);
    // Holiday only counts on a working day, and for no more than the day's hours.
    const holiday = Math.min(day.holiday, day.total - day.toil);
    // Personal development counts, but a day of it is no more than a normal day.
    const development = Math.min(day.development, day.total - day.toil - holiday);
    const other = day.total - day.toil - holiday - development + Math.min(development, daily);
    let credit = workDay ? Math.min(holiday, daily) : 0;
    let over = 0;
    if (credit > 0) {
      const y = yearOf(d);
      if (y.allowance != null) {
        const room = Math.max(0, y.allowance - y.used);
        over = Math.max(0, credit - room);
        credit -= over;
        y.over += over;
      }
      y.used += credit + over;
    }
    const toil = day.toil + over;
    const total = other + credit + toil;
    const change = dayChange({ date: d, total, toil, workDay, daily, today });
    const monday = mondayOfDay(d);
    const w = weeks.get(monday) || { monday, logged: 0, toil: 0, change: 0 };
    w.logged += day.total; w.toil += toil; w.change += change;
    weeks.set(monday, w);
    worked += change + toil;
    taken += toil;
  }
  const thisYear = holidayYears.get(Number(today.slice(0, 4))) || { year: Number(today.slice(0, 4)), allowance: allowanceFor(emp, Number(today.slice(0, 4)), daily), used: 0, over: 0 };
  const { results: adjustments } = await env.DB.prepare(
    'SELECT id, seconds, effective_date, note, created_by_name, created_at FROM toil_adjustments WHERE account_id = ? ORDER BY effective_date DESC, id DESC'
  ).bind(emp.account_id).all().catch(() => ({ results: [] }));
  // Adjustments made before the balance's start went with the time before it.
  const counted = adjustments.filter((a) => a.effective_date >= start);
  const adjusted = counted.reduce((t, a) => t + a.seconds, 0);
  return {
    start, today, dailySeconds: daily, weekSeconds: Math.round(weekHoursOf(emp) * 3600), workDays,
    seconds: worked - taken + adjusted, overtimeSeconds: worked, toilSeconds: taken, adjustedSeconds: adjusted,
    missing: { days: missing.length, seconds: missing.length * daily, dates: missing.slice(-30).reverse() },
    holiday: { year: thisYear.year, allowanceSeconds: thisYear.allowance, usedSeconds: thisYear.used, overSeconds: thisYear.over, holidayKey: HOLIDAY_KEY },
    lunchKey: 'PMB-1',
    weeks: [...weeks.values()].reverse(),
    adjustments: adjustments.map((a) => ({ id: a.id, seconds: a.seconds, date: a.effective_date, note: a.note, by: a.created_by_name, at: a.created_at, counted: a.effective_date >= start })),
    toilKey: TOIL_KEY,
  };
}

export async function mine(env, viewer) {
  const emp = await env.DB.prepare('SELECT * FROM employees WHERE account_id = ?').bind(viewer.accountId || '').first();
  if (!emp) return { linked: false };
  return { linked: true, ...(await balanceFor(env, emp)) };
}

// ---------- for admins ----------

export async function overview(env) {
  const { results } = await env.DB.prepare("SELECT * FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending%' ORDER BY name").all();
  const toilId = await toilIssueId(env);
  const lunchId = await lunchIssueId(env);
  const today = londonDate();
  const people = [];
  for (const e of results) {
    const b = await balanceFor(env, e, { today, toilId, lunchId });
    people.push({ accountId: e.account_id, name: e.name, seconds: b.seconds, start: b.start, toilSeconds: b.toilSeconds, adjustedSeconds: b.adjustedSeconds,
      missingDays: b.missing.days, missingSeconds: b.missing.seconds });
  }
  return { people, toilKey: TOIL_KEY };
}

export async function personFor(env, accountId) {
  const emp = await env.DB.prepare('SELECT * FROM employees WHERE account_id = ?').bind(String(accountId || '')).first();
  if (!emp) throw refuse('That person isn\'t in the hub.', 404);
  return { name: emp.name, accountId: emp.account_id, ...(await balanceFor(env, emp)) };
}

export async function adjust(env, viewer, { accountId, hours, note, date }) {
  const emp = await env.DB.prepare('SELECT * FROM employees WHERE account_id = ?').bind(String(accountId || '')).first();
  if (!emp) throw refuse('That person isn\'t in the hub.', 404);
  const h = Number(hours);
  if (!Number.isFinite(h) || h === 0 || Math.abs(h) > MAX_ADJUST_HOURS) throw refuse('Give the hours to add, or a minus number to take off.');
  const seconds = Math.round(h * 3600);
  const text = String(note || '').trim().slice(0, 300);
  if (text.length < 3) throw refuse('Say what the adjustment is for.');
  const today = londonDate();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : today;
  if (day > today) throw refuse('The date can\'t be in the future.');
  await env.DB.prepare(
    'INSERT INTO toil_adjustments (account_id, seconds, effective_date, note, created_by, created_by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(emp.account_id, seconds, day, text, viewer.email, viewer.employee?.name || viewer.email, new Date().toISOString()).run();
  await record(env, viewer, { area: 'TOIL', action: seconds > 0 ? 'added overtime' : 'took off overtime', subjectType: 'employee', subjectId: emp.account_id, label: emp.name,
    changes: [{ label: 'Hours', before: '', after: `${h > 0 ? '+' : ''}${h}` }], note: text }).catch(() => {});
  return personFor(env, emp.account_id);
}

export async function removeAdjustment(env, viewer, id) {
  const a = await env.DB.prepare('SELECT * FROM toil_adjustments WHERE id = ?').bind(Number(id)).first();
  if (!a) throw refuse('That adjustment has gone.', 404);
  await env.DB.prepare('DELETE FROM toil_adjustments WHERE id = ?').bind(a.id).run();
  const emp = await env.DB.prepare('SELECT name FROM employees WHERE account_id = ?').bind(a.account_id).first();
  await record(env, viewer, { area: 'TOIL', action: 'removed an adjustment', subjectType: 'employee', subjectId: a.account_id, label: emp?.name || a.account_id,
    changes: [{ label: 'Hours', before: String(a.seconds / 3600), after: '' }], note: a.note }).catch(() => {});
  return personFor(env, a.account_id);
}
