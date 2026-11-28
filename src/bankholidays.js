// Bank holidays: England and Wales for the UK, public holidays for South Africa.
// Worked out from the rules each country follows, so nothing has to be kept up to date by hand.
// For the UK, GOV.UK's list is also read once a month, which picks up one-off days (a coronation,
// a moved May bank holiday) that the rules can't know about.
import { getState, setState } from './sync.js';

const DAY_MS = 86_400_000;
const iso = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dow = (date) => new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 Sunday

// Easter Sunday (Gregorian), by the anonymous algorithm.
export function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(y, month, day);
}
const firstMonday = (y, m) => { let d = iso(y, m, 1); while (dow(d) !== 1) d = addDays(d, 1); return d; };
const lastMonday = (y, m) => { let d = addDays(iso(y, m + 1, 1), -1); while (dow(d) !== 1) d = addDays(d, -1); return d; };

export function ukRules(y) {
  const out = [];
  // New Year's Day moves to the Monday when it falls at a weekend.
  let ny = iso(y, 1, 1);
  while (dow(ny) === 0 || dow(ny) === 6) ny = addDays(ny, 1);
  out.push(ny);
  const e = easter(y);
  out.push(addDays(e, -2), addDays(e, 1), firstMonday(y, 5), lastMonday(y, 5), lastMonday(y, 8));
  // Christmas and Boxing Day: a weekend one moves to the next free weekday.
  const xmas = iso(y, 12, 25), boxing = iso(y, 12, 26);
  const taken = new Set();
  for (const d of [xmas, boxing]) {
    let x = d;
    while (dow(x) === 0 || dow(x) === 6 || taken.has(x)) x = addDays(x, 1);
    taken.add(x);
  }
  out.push(...taken);
  return out;
}

export function saRules(y) {
  const fixed = [[1, 1], [3, 21], [4, 27], [5, 1], [6, 16], [8, 9], [9, 24], [12, 16], [12, 25], [12, 26]].map(([m, d]) => iso(y, m, d));
  const e = easter(y);
  const out = new Set([...fixed, addDays(e, -2), addDays(e, 1)]);
  // A public holiday on a Sunday gives the Monday off too.
  for (const d of [...out]) if (dow(d) === 0) out.add(addDays(d, 1));
  return [...out];
}

const memo = new Map();
// The bank holidays for a country across the years asked for, as a Set of YYYY-MM-DD.
export async function bankHolidays(env, country, years) {
  const key = `${country}:${years.join(',')}`;
  if (memo.has(key) && Date.now() - memo.get(key).at < 3600_000) return memo.get(key).set;
  const set = new Set();
  const gov = country === 'sa' ? [] : await govUk(env);
  for (const y of years) {
    // GOV.UK's list wins for any year it covers; the rules fill in the rest.
    const listed = gov.filter((d) => Number(d.slice(0, 4)) === y);
    for (const d of listed.length ? listed : (country === 'sa' ? saRules : ukRules)(y)) set.add(d);
  }
  memo.set(key, { at: Date.now(), set });
  return set;
}

// GOV.UK's England and Wales list, read at most once a month and kept.
async function govUk(env) {
  let saved = null;
  try { saved = JSON.parse((await getState(env, 'bank_holidays_uk')) || 'null'); } catch { saved = null; }
  if (saved && Date.now() - saved.at < 30 * DAY_MS) return saved.dates || [];
  try {
    const r = await fetch('https://www.gov.uk/bank-holidays.json', { headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`GOV.UK said ${r.status}`);
    const data = await r.json();
    const dates = (data?.['england-and-wales']?.events || []).map((e) => e.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (dates.length) await setState(env, 'bank_holidays_uk', JSON.stringify({ at: Date.now(), dates }));
    return dates;
  } catch {
    // Try again in a day rather than on every request.
    if (env.DB) await setState(env, 'bank_holidays_uk', JSON.stringify({ at: Date.now() - 29 * DAY_MS, dates: saved?.dates || [] })).catch(() => {});
    return saved?.dates || [];
  }
}
