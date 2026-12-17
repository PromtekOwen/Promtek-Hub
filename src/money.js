// Euros across the hub. Promtek's UK figures are in pounds; anything priced in euros (Quoter quotes in
// EUR, orders and service contracts invoiced in euros, Condor customers' euro prices) is counted in
// those figures in pounds, at the one rate the hub keeps (€1 = £…), and shown in euros beside it.
// Until a rate is set, euro amounts are left out of pound totals rather than counted as pounds.
import { getState, setState } from './sync.js';
import { canTile } from './permissions.js';
import * as Audit from './audit.js';

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

// The rate, kept once for the whole hub (it started as the Condor tile's).
export async function eurRate(env) {
  const v = Number((await getState(env, 'eur_gbp')) || (await getState(env, 'condor_eur_gbp')));
  return v > 0 ? v : null;
}
export const canSetRate = (viewer) => Boolean(viewer?.isAdmin || viewer?.can?.wipEdit || canTile(viewer, 'condor'));
export async function saveRate(env, viewer, input) {
  if (!canSetRate(viewer)) throw refuse('Only finance, the Condor team and admins can set the euro rate.', 403);
  const v = Number(input?.rate);
  if (!(v > 0 && v < 10)) throw refuse('Give the rate as how many pounds a euro is, like 0.85.');
  const rate = Math.round(v * 10000) / 10000;
  await setState(env, 'eur_gbp', String(rate));
  await setState(env, 'condor_eur_gbp', String(rate));
  await setState(env, 'eur_gbp_at', new Date().toISOString());
  await Audit.record(env, viewer, { area: 'Finance', action: 'Set the euro rate', label: `€1 = £${rate}` });
  return { rate };
}
export async function rateInfo(env, viewer) {
  return { rate: await eurRate(env), at: (await getState(env, 'eur_gbp_at')) || null, canSet: canSetRate(viewer) };
}

// An amount in euros as pounds (null while there's no rate).
export const toPounds = (amount, rate) => (amount == null ? null : rate ? Math.round(Number(amount) * rate * 100) / 100 : null);

// A Quoter quote with its money in pounds: a euro quote keeps its own amounts as eur_one_time and
// eur_monthly, and its pound ones are worked out (left empty while there's no rate).
export function quoteInPounds(r, rate) {
  if (String(r?.currency || '').toUpperCase() !== 'EUR') return r;
  return { ...r, eur: true, eur_one_time: r.one_time, eur_monthly: r.monthly, one_time: toPounds(r.one_time, rate), monthly: toPounds(r.monthly, rate), no_rate: !rate };
}

// What the WIP needs to put orders and contracts in pounds: the rate, and the quote numbers of quotes in
// euros (an order made from one is in euros too, unless the WIP says otherwise).
export async function fxContext(env) {
  const rate = await eurRate(env);
  let eurQuotes = new Set();
  try {
    const { results } = await env.DB.prepare("SELECT DISTINCT UPPER(number) AS n FROM quoter_quotes WHERE UPPER(currency) = 'EUR' AND number IS NOT NULL").all();
    eurQuotes = new Set(results.map((r) => r.n));
  } catch { /* no quotes yet */ }
  return { rate, eurQuotes };
}
// An order's or contract's currency: as set in the WIP, or euros when its quote was in euros.
export function currencyOf({ over, quoteNo, fx }) {
  if (over?.currency) return over.currency;
  if (quoteNo && fx?.eurQuotes?.has(String(quoteNo).toUpperCase())) return 'EUR';
  return null;
}
