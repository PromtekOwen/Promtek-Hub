// Service contracts as quoted: the prices of each tier, what a contract with given visits and tokens
// costs, when its invoices fall, and reading an accepted contract quote from Quoter.
// Pure: no database or network, so it can be checked on its own and used by the builder as well.

export const TIERS = ['Platinum', 'Gold', 'Silver', 'Bronze'];
export const INVOICING = {
  monthly: { months: 1, label: 'Monthly', text: (n) => `${n} Invoices - Monthly` },
  quarterly: { months: 3, label: 'Quarterly', text: (n) => `${n} Invoices - Quarterly` },
  biannual: { months: 6, label: 'Twice a year', text: (n) => `${n} Invoices - Bi-Annually` },
  upfront: { months: 0, label: 'Upfront', text: () => '1 Invoice - Upfront' },
};
export const UPFRONT_SUMMARY = '100% Invoiced with Order Acknowledgement';

// What each tier includes and costs. Prices are the UK ones from current contract quotes; South Africa
// starts as a copy, in rand, to be set in the tile's settings.
const UK_TIERS = {
  Platinum: { token: 360, hourly: 90, mileage: 0.9, phone: 700, tokens: 15, serviceVisits: 2, calibrationVisits: 2, serviceEngineers: 1, calibrationEngineers: 2,
    response: 'Same-day', terms: '30 days EOM from DOI', cover: '1-3 shifts anytime', serviceLine: true, portal: true, rollover: true, serviceItems: true },
  Gold: { token: 400, hourly: 100, mileage: 1, phone: 1000, tokens: 10, serviceVisits: 1, calibrationVisits: 0, serviceEngineers: 1, calibrationEngineers: 2,
    response: '1 working day', terms: '30 days from DOI', cover: '1-3 shifts weekdays', serviceLine: true, portal: true, rollover: false, serviceItems: false },
  Silver: { token: 440, hourly: 110, mileage: 1.1, phone: 1000, tokens: 5, serviceVisits: 1, calibrationVisits: 0, serviceEngineers: 1, calibrationEngineers: 2,
    response: '2 working days', terms: 'On due date', cover: '1 shift weekdays', serviceLine: false, portal: false, rollover: false, serviceItems: false },
  Bronze: { token: 480, hourly: 120, mileage: 1.2, phone: 1000, tokens: 0, serviceVisits: 1, calibrationVisits: 0, serviceEngineers: 1, calibrationEngineers: 2,
    response: '3 working days', terms: 'On due date', cover: '1 shift weekdays', serviceLine: false, portal: false, rollover: false, serviceItems: false },
};
const UK_EXTRAS = { bankHoliday: 1000, obsolescence: 500, sundries: 299.99, expenses: 65, hotel: 150, weightHire: 185, apprentice: 60, hoursPerDay: 12 };

export function defaultPrices(country = 'uk') {
  return { currency: country === 'sa' ? 'ZAR' : 'GBP', tiers: JSON.parse(JSON.stringify(UK_TIERS)), ...UK_EXTRAS };
}

// Saved prices over the defaults, so a price added later still has a value.
export function pricesFrom(saved, country = 'uk') {
  const base = defaultPrices(country);
  if (!saved || typeof saved !== 'object') return base;
  const out = { ...base, ...pick(saved, Object.keys(UK_EXTRAS)), currency: base.currency, tiers: {} };
  for (const t of TIERS) out.tiers[t] = { ...base.tiers[t], ...(saved.tiers?.[t] || {}) };
  return out;
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] != null && o[k] !== '').map((k) => [k, typeof UK_EXTRAS[k] === 'number' ? Number(o[k]) : o[k]]));

// ---------- dates ----------

const toMs = (d) => Date.parse(`${d}T00:00:00Z`);
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(toMs(d));
export function addMonths(d, n, day = null) {
  const [y, m, dd] = d.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  const yy = Math.floor(t / 12), mm = (t % 12) + 1;
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${String(mm).padStart(2, '0')}-${String(Math.min(day ?? dd, last)).padStart(2, '0')}`;
}
export const addDays = (d, n) => iso(toMs(d) + n * 86_400_000);
// The usual year's contract: a year from the start, ending the day before.
export const yearEnd = (start) => addDays(addMonths(start, 12), -1);
// The renewal (chase-up) date: a month and a day before the end.
export const chaseDate = (end) => addDays(addMonths(end, -1), -1);
// Whole months a contract runs, rounded to the nearest.
export function monthsOf(start, end) {
  const [y1, m1, d1] = start.split('-').map(Number);
  const [y2, m2, d2] = addDays(end, 1).split('-').map(Number);
  return Math.max(1, Math.round((y2 - y1) * 12 + (m2 - m1) + (d2 - d1) / 30));
}

// Invoices: the first on the day the contract is accepted, the rest on the start date's day of the month,
// each invoicing period after the start.
export function invoices({ invoicing, start, end, accepted }) {
  const how = INVOICING[invoicing] || INVOICING.monthly;
  if (!how.months) return [{ n: 1, of: 1, summary: UPFRONT_SUMMARY, due: accepted }];
  const count = Math.max(1, Math.ceil(monthsOf(start, end) / how.months));
  const day = Number(start.slice(8, 10));
  return Array.from({ length: count }, (_, i) => ({
    n: i + 1, of: count, summary: `Invoice ${i + 1} of ${count}`, due: i === 0 ? accepted : addMonths(start, i * how.months, day),
  }));
}
export const invoicingText = (invoicing, start, end) => {
  const how = INVOICING[invoicing] || INVOICING.monthly;
  return how.text(how.months ? Math.max(1, Math.ceil(monthsOf(start, end) / how.months)) : 1);
};

// ---------- a contract's spec and price ----------

// A new contract's starting point for a tier.
export function blankSpec({ tier = 'Gold', country = 'uk', start, prices = defaultPrices(country) } = {}) {
  const t = prices.tiers[tier] || prices.tiers.Gold;
  const s = start || null;
  const e = s ? yearEnd(s) : null;
  return {
    country, tier, projectKey: '', customer: '', start: s, end: e, chase: e ? chaseDate(e) : null,
    tokens: t.tokens, phone: true, bankHoliday: false, obsolescence: true,
    service: { visits: t.serviceVisits, engineers: t.serviceEngineers, days: 1 },
    calibration: { visits: t.calibrationVisits, engineers: t.calibrationEngineers, days: 1 },
    milesEachWay: 0, hotel: true, invoicing: 'monthly', schedule: {},
    contact: { name: '', email: '', phone: '' }, address: '', equipment: [], weighers: [], po: '', notes: '',
  };
}

const r2 = (x) => Math.round(x * 100) / 100;
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

// What a spec costs, as Quoter's lines and its cost breakdown.
export function price(spec, prices = defaultPrices(spec.country)) {
  const t = prices.tiers[spec.tier] || prices.tiers.Gold;
  const tier = spec.tier;
  const lines = [];
  const cats = { Tokens: 0, Service: 0, Travel: 0, Expenses: 0, Accommodation: 0, Calibration: 0 };
  const add = (cat, item, qty, unit, parent = null) => {
    const total = r2(qty * unit);
    lines.push({ cat, item, qty, unit, total, parent });
    cats[cat] = r2(cats[cat] + total);
    return total;
  };
  const roundTrip = Math.round(num(spec.milesEachWay) * 2);

  add('Tokens', `${tier} Service Token`, num(spec.tokens), t.token);
  add('Service', 'Phone Support Suppliment', spec.phone ? 1 : 0, t.phone);
  add('Service', 'Bank/Public Holiday Support Supplement', spec.bankHoliday ? 1 : 0, prices.bankHoliday);

  const sv = spec.service || {};
  const svVisits = num(sv.visits), svEng = Math.max(1, num(sv.engineers, 1)), svDays = Math.max(1, num(sv.days, 1));
  if (svVisits > 0) {
    const head = `${tier} Service Visit`;
    lines.push({ cat: 'Service', item: head, qty: svVisits, unit: null, total: 0, bundle: true });
    const at = lines.length - 1;
    const parts = [
      add('Service', `Service Engineer Time (${tier} Rates)`, svVisits * svDays * svEng * prices.hoursPerDay, t.hourly, head),
      add('Service', 'Obsolescence Report', spec.obsolescence ? svVisits : 0, prices.obsolescence, head),
      t.serviceItems ? add('Service', 'Service Sundries', svVisits, prices.sundries, head) : 0,
      add('Travel', `${tier} Mileage Cost`, svVisits * svDays * roundTrip, t.mileage, head),
      add('Expenses', 'Expenses', svVisits * svDays * svEng, prices.expenses, head),
      spec.hotel ? add('Accommodation', 'Hotel', svVisits * svDays * svEng, prices.hotel, head) : 0,
    ];
    lines[at].total = r2(parts.reduce((a, b) => a + b, 0));
    lines.splice(at + 1, 0, { cat: 'Engineering', item: 'Number of Service Visits', qty: svVisits, unit: 0, total: 0, parent: head });
  }

  const cv = spec.calibration || {};
  const cvVisits = num(cv.visits), cvEng = Math.max(1, num(cv.engineers, 1)), cvDays = Math.max(1, num(cv.days, 1));
  if (cvVisits > 0) {
    const head = `${tier} Calibration Visit`;
    lines.push({ cat: 'Calibration', item: head, qty: cvVisits, unit: null, total: 0, bundle: true });
    const at = lines.length - 1;
    const hours = cvVisits * cvDays * prices.hoursPerDay;
    const parts = [
      add('Calibration', `Calibration Engineer Time (${tier} Rates)`, hours, t.hourly, head),
      cvEng > 1 ? add('Calibration', `Apprentice Engineer Time (${tier} Rates)`, hours * (cvEng - 1), prices.apprentice, head) : 0,
      add('Calibration', 'Weight Hire', cvVisits * cvDays, prices.weightHire, head),
      add('Travel', `${tier} Mileage Cost`, cvVisits * cvDays * roundTrip, t.mileage, head),
      add('Expenses', 'Expenses', cvVisits * cvDays * cvEng, prices.expenses, head),
      spec.hotel ? add('Accommodation', 'Hotel', cvVisits * cvDays * cvEng, prices.hotel, head) : 0,
    ];
    lines[at].total = r2(parts.reduce((a, b) => a + b, 0));
    lines.splice(at + 1, 0, { cat: 'Engineering', item: 'Number of Calibration Visits', qty: cvVisits, unit: 0, total: 0, parent: head });
  }
  const total = r2(Object.values(cats).reduce((a, b) => a + b, 0));
  return { lines, cats, total, currency: prices.currency, tier: t };
}

// The visits suggested for the schedule: spread evenly through the contract, calibration first.
export function suggestSchedule(spec) {
  const out = {};
  if (!spec.start) return out;
  const months = monthsOf(spec.start, spec.end || yearEnd(spec.start));
  const place = (n, tag, offset) => {
    for (let i = 0; i < n; i++) {
      const m = Number(addMonths(spec.start, Math.floor(((i + offset) * months) / Math.max(1, n))).slice(5, 7));
      (out[m] ||= []).push(tag);
    }
  };
  place(num(spec.calibration?.visits), 'CAL', 0.25);
  place(num(spec.service?.visits), 'SER', num(spec.calibration?.visits) ? 0.4 : 0.25);
  return out;
}

// ---------- the quote's cover letter ----------

const escHtml = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dmy = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');
const cash = (v, country) => `${country === 'sa' ? 'R' : '£'}${Number(v || 0).toLocaleString('en-GB', { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

// The configuration chosen, as label and value, as the cover letter lists it.
export function configuration(spec, prices = defaultPrices(spec.country)) {
  const t = prices.tiers[spec.tier] || prices.tiers.Gold;
  const yes = (b) => (b ? 'Included' : 'Not Included');
  const sv = spec.service || {}, cv = spec.calibration || {};
  const days = (v) => num(v.visits) * Math.max(1, num(v.days, 1));
  const visit = (v) => (num(v.visits) ? `Included (${Math.max(1, num(v.engineers, 1))} engineer${num(v.engineers, 1) > 1 ? 's' : ''} for ${days(v)} separate day${days(v) > 1 ? 's' : ''} on site)` : 'Not Included');
  return [
    ['Contract Type', spec.tier], ['Callout Hourly Rates', `${cash(t.hourly, spec.country)} / hour`], ['Callout Mileage Rates', `${cash(t.mileage, spec.country)} / mile`],
    ['Callout Response Times', t.response || ''], ['Invoice payment terms', t.terms || ''],
    ['Service Visit', `${visit(sv)} ***`], ['Obsolescence Report', yes(spec.obsolescence && num(sv.visits))], ['Support Cover', t.cover || ''],
    ['Service Tokens', `${num(spec.tokens)} tokens`], ['Calibration Visit', `${visit(cv)} ***`],
    ['Dedicated service line', yes(t.serviceLine)], ['Support portal access', yes(t.portal)],
    ['Token rollover', `${yes(t.rollover)}${t.rollover ? ' *' : ''}`], ['Service items', `${yes(t.serviceItems)}${t.serviceItems ? ' **' : ''}`],
  ];
}

// The first pages of the quote, before the template's own terms (which start at section 4): the tier
// comparison, the configuration chosen, the equipment and weighers covered, and the visit schedule.
export function letterHtml(spec, prices = defaultPrices(spec.country), { imageUrl = '' } = {}) {
  const tier = escHtml(spec.tier);
  const cell = 'style="border:1px solid #dddddd;padding:4px 8px;text-align:left"';
  const head = 'style="border:1px solid #dddddd;padding:6px 8px;text-align:left;background:#efefef"';
  const h2 = (text) => `<h2 style="color:#4594c9">${text}</h2>`;
  const table = (heads, rows) => `<table style="width:100%;border-collapse:collapse"><thead><tr>${heads.map((h) => `<th ${head}>${escHtml(h)}</th>`).join('')}</tr></thead>
<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td ${cell}>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const out = [];
  if (imageUrl) out.push(`<p><img src="${escHtml(imageUrl)}" alt="Maintenance contract tiers" style="width: 462px;" class="fr-fic fr-dib fr-fil"></p>`);
  out.push(h2(`PROMTEK ${tier.toUpperCase()} MAINTENANCE CONTRACT`),
    `<p>Following our discovery session the ${tier} maintenance contract was selected as the most suitable contract type for your current business needs.</p>`,
    '<p>This is the configuration that was selected:</p>',
    `<ul>${configuration(spec, prices).map(([k, v]) => `<li>${escHtml(k)}: <strong>${escHtml(v)}</strong></li>`).join('')}</ul>`,
    `<ul><li>Contract Start Date: <strong>${dmy(spec.start)}</strong></li><li>Contract End Date: <strong>${dmy(spec.end)}</strong></li></ul>`);
  const equipment = (spec.equipment || []).filter((e) => String(e.name || '').trim());
  out.push(h2('1. EQUIPMENT COVERED'), '<p>Below is a list of the Promtek equipment covered.</p>',
    table(['EQUIPMENT', 'LOCATION'], equipment.length ? equipment.map((e) => [e.name, e.location || 'TBC']) : [['To be confirmed', 'TBC']]));
  const weighers = (spec.weighers || []).filter((w) => String(w.ref || '').trim());
  out.push(h2('2. WEIGHERS COVERED'));
  if (weighers.length) out.push('<p>Below is a list of the weighers covered where applicable.</p>', table(['WEIGHER / METRE REF', 'SIZE (KG)', 'AMPLIFIER TYPE'], weighers.map((w) => [w.ref, w.size || '', w.amplifier || ''])));
  else if (!num(spec.calibration?.visits)) out.push('<p>We understand that a calibration service is already provided via a third party.</p>');
  else out.push('<p>The weighers to be calibrated will be confirmed with the site contact.</p>');
  out.push('<p>We understand that Trading Standard Weights can be obtained by the site contact as and when required.</p>');
  const sched = spec.schedule && Object.values(spec.schedule).some((v) => v?.length) ? spec.schedule : suggestSchedule(spec);
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  out.push(h2('3. SERVICE &amp; CALIBRATION SCHEDULE'),
    `<table style="width:100%;border-collapse:collapse;table-layout:fixed"><thead><tr>${MONTHS.map((m) => `<th style="border:1px solid #dddddd;padding:4px;text-align:center;background:#efefef">${m}</th>`).join('')}</tr></thead>
<tbody><tr>${MONTHS.map((_, i) => `<td style="border:1px solid #dddddd;padding:6px 2px;text-align:center;height:28px">${escHtml((sched[i + 1] || []).join(' '))}</td>`).join('')}</tr></tbody></table>`);
  return out.join('\n');
}

// ---------- reading a contract quote sent by Quoter ----------

export function isContractQuote(data) {
  const title = `${data?.form?.title || ''} ${data?.name || ''}`;
  if (/maintenance contract/i.test(title)) return true;
  const names = (data?.line_items || []).map((l) => l.name || '').join('\n');
  return /service token/i.test(names) && /contract (start|end) date/i.test(names);
}

// Dates in Quoter's line names come as 01/10/2026 or 10/01/2026: whichever reading gives an end after
// the start and closest to a year apart is the one meant.
export function readDates(startText, endText) {
  const both = (s) => {
    const m = String(s || '').match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    if (!m) { const i = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})/); return i ? [`${i[1]}-${i[2]}-${i[3]}`] : []; }
    const [, a, b, y] = m, pad = (x) => String(x).padStart(2, '0');
    return [...new Set([`${y}-${pad(b)}-${pad(a)}`, `${y}-${pad(a)}-${pad(b)}`])].filter(isDate);
  };
  const S = both(startText), E = both(endText);
  let best = null;
  for (const s of S) for (const e of E) {
    if (e <= s) continue;
    const off = Math.abs((toMs(e) - toMs(s)) / 86_400_000 - 364);
    if (!best || off < best.off) best = { start: s, end: e, off };
  }
  if (best) return { start: best.start, end: best.end };
  return { start: S[0] || null, end: E[0] || null };
}

const qtyOf = (items, re) => items.filter((l) => re.test(l.name || '')).reduce((t, l) => t + num(l.quantity), 0);
const has = (items, re) => items.some((l) => re.test(l.name || ''));

// The PO number: the checkout field when the customer accepted it, otherwise from the notes when it was
// marked ordered in Promtek. Blank when neither has one.
export function readPo(data) {
  for (const f of data?.checkout_custom_fields || []) {
    const v = String(f?.value ?? '').trim();
    if (v && (/po|purchase|order/i.test(`${f?.name || ''} ${f?.label || ''}`) || (data.checkout_custom_fields.length === 1))) return v.slice(0, 80);
  }
  const notes = String(data?.internal_notes || '').replace(/<[^>]+>/g, ' ').trim();
  if (!notes) return '';
  const m = notes.match(/\b(?:P\.?O\.?|purchase order)(?:\s*(?:no\.?|number|num|#))?\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,})/i);
  if (m) return m[1];
  if (notes.length <= 40 && /\d/.test(notes) && !/\s{2,}/.test(notes) && notes.split(/\s+/).length <= 3) return notes;
  return '';
}

export function readQuote(data, { country } = {}) {
  const items = (data?.line_items || []).map((l) => ({ ...l, quantity: num(l.quantity) }));
  const text = [data?.form?.title, data?.name, ...items.map((l) => l.name),
    ...items.flatMap((l) => (l.options || []).flatMap((o) => (o.values || []).map((v) => v.name)))].join('\n');
  const tier = TIERS.find((t) => new RegExp(`\\b${t}\\b`, 'i').test(`${data?.form?.title || ''} ${items.map((l) => l.name).join(' ')}`)) || null;
  const start = items.find((l) => /contract start date/i.test(l.name || ''));
  const end = items.find((l) => /contract end date/i.test(l.name || ''));
  const dates = readDates(start?.name?.split(/date:?/i)[1], end?.name?.split(/date:?/i)[1]);
  // The invoicing line names its schedule, or carries it in its description.
  const invText = items.filter((l) => /invoic/i.test(l.name || '')).map((l) => `${l.name} ${String(l.description || '').replace(/<[^>]+>/g, ' ')}`).join('\n');
  const invoicing = invText && /bi-?annual|twice|quarter|upfront|up-front|monthly/i.test(invText)
    ? (/bi-?annual|twice/i.test(invText) ? 'biannual' : /quarter/i.test(invText) ? 'quarterly' : /upfront|up-front/i.test(invText) ? 'upfront' : 'monthly')
    : /bi-?annual|twice/i.test(text) ? 'biannual' : /quarter/i.test(text) ? 'quarterly' : /upfront|up-front|100%/i.test(text) ? 'upfront' : 'monthly';
  const sv = has(items, /number of service visits/i) ? qtyOf(items, /number of service visits/i) : qtyOf(items, /\bservice visit\b/i);
  const cv = has(items, /number of calibration visits/i) ? qtyOf(items, /number of calibration visits/i) : qtyOf(items, /\bcalibration visit\b/i);
  const person = data?.person || {};
  const bill = person.addresses?.billing || person.addresses?.shipping || {};
  const address = [bill.line1, bill.line2, bill.city, bill.state?.name, bill.postal_code, bill.country?.name].filter((x) => x && String(x).trim()).join('\n');
  const currency = data?.currency?.code || '';
  return {
    country: country || (currency === 'ZAR' ? 'sa' : 'uk'),
    tier,
    start: dates.start, end: dates.end, chase: dates.end ? chaseDate(dates.end) : null,
    tokens: qtyOf(items, /service tokens?\b/i),
    bankHoliday: qtyOf(items, /bank\s*\/?\s*public holiday/i) > 0,
    obsolescence: qtyOf(items, /obsolescence report/i) > 0,
    service: { visits: sv }, calibration: { visits: cv },
    invoicing,
    customer: person.organization || '',
    contact: { name: [person.first_name, person.last_name].filter(Boolean).join(' '), email: person.email_address || '', phone: person.telephone_numbers?.work || person.telephone_numbers?.mobile || '' },
    address,
    po: readPo(data),
    total: num(data?.total?.upfront),
    currency,
    number: data?.number || '',
    title: data?.form?.title || data?.name || '',
    owner: data?.quote_owner?.full_name || [data?.quote_owner?.first_name, data?.quote_owner?.last_name].filter(Boolean).join(' '),
    pdf: data?.pdf_link || null,
  };
}

// What's missing before a contract can be set up in Jira.
export function problems(spec) {
  const p = [];
  if (!spec.projectKey) p.push('Which customer it\'s for in Jira');
  if (!spec.tier) p.push('The contract tier');
  if (!isDate(spec.start) || !isDate(spec.end)) p.push('The start and end dates');
  else if (spec.end <= spec.start) p.push('An end date after the start');
  return p;
}
