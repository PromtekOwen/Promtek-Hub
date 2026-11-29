// How likely a pending quote is to be won, from how quotes like it have gone before.
//
// It starts from the overall win rate of decided quotes (won ÷ won and lost; pending ones aren't
// counted either way), then moves it by how much more or less often quotes have been won for:
// the same customer (or, for a customer with no decided quotes, new customers generally), the same
// value band, the same kind of quote and the same salesperson. Each is held towards the overall rate
// until there's enough history to trust it, and their combined pull is softened, as they overlap.
// Last, the quote's age: most quotes are won quickly, so one still pending long after quotes like it
// were usually won is less likely to be.

export const WON = ['accepted', 'ordered', 'won', 'fulfilled'];
const PRIOR = 8;        // decided quotes' worth of weight the overall rate has against a group's own
const SOFTEN = 0.7;     // how much of each factor's pull is kept, as customer, value and type overlap
const DAY = 86_400_000;

export const BANDS = [[0, 5000, 'Under 5,000'], [5000, 20000, '5,000 to 20,000'], [20000, 50000, '20,000 to 50,000'], [50000, 150000, '50,000 to 150,000'], [150000, Infinity, 'Over 150,000']];
export const bandOf = (v) => BANDS.findIndex(([lo, hi]) => (v || 0) >= lo && (v || 0) < hi);
const TYPES = [
  ['Budget quotes', /\bbudget/i],
  ['Maintenance and calibration contracts', /maintenance contract|calibration contract|\b(gold|silver|platinum|bronze)\b/i],
  ['Service tokens', /token/i],
  ['Condor', /condor|\bmes\b|\berp\b/i],
  ['Spares and hardware', /spares?\b|replacement|server|\bpc\b|scanner|printer|monitor|supply|switch|label/i],
  ['Site visits and service', /visit|call ?out|service|commission|training|calibrat|surcharge|engineer/i],
];
export const typeOf = (name) => (TYPES.find(([, re]) => re.test(name || '')) || ['Projects and software'])[0];

export const created = (r) => String(r.published_at || r.created_at || '').slice(0, 10);
export const isWon = (r) => WON.includes(r.status);
export const isDecided = (r) => isWon(r) || r.status === 'lost';
const odds = (p) => p / (1 - p);
const prob = (o) => o / (1 + o);
const daysBetween = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / DAY));

// rows: every quote for one country (drafts and hidden ones left out). today: 'YYYY-MM-DD'.
export function buildModel(rows, today = new Date().toISOString().slice(0, 10)) {
  const decided = rows.filter(isDecided);
  const wonAll = decided.filter(isWon);
  const p0 = (wonAll.length + 1) / (decided.length + 2);
  const keys = {
    customer: (r) => r.customer || '',
    band: (r) => bandOf(r.one_time),
    type: (r) => typeOf(r.name),
    owner: (r) => r.owner_name || '',
  };
  const count = {};
  for (const k of Object.keys(keys)) {
    count[k] = new Map();
    for (const r of decided) {
      const g = keys[k](r);
      const c = count[k].get(g) || { won: 0, n: 0 };
      c.n++; if (isWon(r)) c.won++;
      count[k].set(g, c);
    }
  }
  // New customers: how often a customer's first decided quote was won.
  const firsts = new Map();
  for (const r of [...decided].sort((a, b) => created(a).localeCompare(created(b)))) if (!firsts.has(r.customer || '')) firsts.set(r.customer || '', r);
  const firstWon = [...firsts.values()].filter(isWon).length;
  const newRate = (firstWon + PRIOR * p0) / (firsts.size + PRIOR);
  // Days from creation to won date, by value: for how long a pending quote can still be expected to win.
  const toWin = (band) => wonAll.filter((r) => r.won_date && created(r) && (band == null || Math.min(bandOf(r.one_time), 2) === band)).map((r) => daysBetween(created(r), r.won_date));
  const winDays = [0, 1, 2].map((b) => { const d = toWin(b); return d.length >= 8 ? d : toWin(null); });

  const rateOf = (k, g, self = null) => {
    const c = count[k].get(g) || { won: 0, n: 0 };
    const won = c.won - (self && keys[k](self) === g && isWon(self) ? 1 : 0);
    const n = c.n - (self && keys[k](self) === g ? 1 : 0);
    return { rate: (won + PRIOR * p0) / (n + PRIOR), n, won };
  };
  const NAMES = { customer: 'Customer', band: 'Value', type: 'Kind of quote', owner: 'Quoted by' };

  // self: leave this quote out of its own history (for checking the model against what happened).
  function likelihood(r, { self = null, age = true } = {}) {
    const parts = [];
    let o = odds(p0);
    for (const k of Object.keys(keys)) {
      const g = keys[k](r);
      let { rate, n, won } = rateOf(k, g, self);
      let label = { customer: r.customer || 'No customer', band: BANDS[g]?.[2] || '—', type: g, owner: r.owner_name || '—' }[k];
      let note = `${won} of ${n} decided won`;
      if (k === 'customer' && n === 0) { rate = newRate; label = 'New customer'; note = `${firstWon} of ${firsts.size} customers' first decided quotes won`; }
      const f = Math.pow(odds(rate) / odds(p0), SOFTEN);
      o *= f;
      parts.push({ factor: NAMES[k], label, note, effect: f });
    }
    let p = prob(o);
    if (age && r.status === 'pending' && created(r)) {
      const a = daysBetween(created(r), today);
      const d = winDays[Math.min(Math.max(bandOf(r.one_time), 0), 2)];
      // Of quotes like this that were won, the share that took longer than this one has so far.
      const later = (d.filter((x) => x > a).length + 0.5) / (d.length + 1);
      const before = p;
      p = (p * later) / (p * later + (1 - p));
      parts.push({ factor: 'Age', label: `${a} ${a === 1 ? 'day' : 'days'} pending`, note: `${Math.round(later * 100)}% of similar wins took longer`, effect: odds(p) / odds(before) });
    }
    return { p, parts, base: p0 };
  }

  // How well it would have done: each decided quote scored without itself, against what happened.
  function backtest() {
    const scored = decided.map((r) => ({ p: likelihood(r, { self: r, age: false }).p, won: isWon(r) ? 1 : 0 }));
    const bins = [[0, 0.6], [0.6, 0.75], [0.75, 0.85], [0.85, 0.92], [0.92, 1.01]].map(([lo, hi]) => {
      const s = scored.filter((x) => x.p >= lo && x.p < hi);
      return { lo, hi, n: s.length, predicted: s.length ? s.reduce((t, x) => t + x.p, 0) / s.length : null, actual: s.length ? s.reduce((t, x) => t + x.won, 0) / s.length : null };
    });
    const brier = scored.reduce((t, x) => t + (x.p - x.won) ** 2, 0) / (scored.length || 1);
    const flat = scored.reduce((t, x) => t + (p0 - x.won) ** 2, 0) / (scored.length || 1);
    return { n: scored.length, bins, brier, flat, better: flat ? 1 - brier / flat : 0 };
  }

  return { p0, decided: decided.length, won: wonAll.length, likelihood, backtest, winDays: winDays[0].length ? winDays : null, newRate };
}

export function percentile(xs, q) {
  const v = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = (v.length - 1) * q;
  return v[Math.floor(i)] + (v[Math.ceil(i)] - v[Math.floor(i)]) * (i - Math.floor(i));
}
