// What a quote will be in Quoter, line by line: its invoicing terms first, then each category
// with its labour (from the hours to quote) and the items put with it, then everything else.
// The quote page shows this and Build Quote sends it, so both always agree.
//
// Service quotes can be paid for with service tokens. Only software and site visit labour can be,
// at a set number of Units a token, and only so many tokens on one quote. Tokens pay for the
// software first, then the site visits; whatever they don't cover is charged as usual.

export const PRODUCTS = { storaweigh: 'StoraWeigh', kestrel: 'Kestrel' };
export const DEFAULT_MILESTONE = 'Invoiced with Order Acknowledgement';
export const NEW_MILESTONE = 'Invoiced with ';
export const PAY = { invoice: 'Only Invoice', tokens: 'Only Tokens', both: 'Both' };
const ORDER = ['software', 'hardware', 'engineering', 'condor'];
const TITLES = { invoicing: 'Invoicing terms', software: 'Software', hardware: 'Hardware', engineering: 'Site visit', condor: 'Condor', general: 'Everything else' };
const EPS = 1e-9;

const parse = (v, fallback) => { try { return v ? (typeof v === 'string' ? JSON.parse(v) : v) : fallback; } catch { return fallback; } };
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export function invoicingOf(quote) {
  const v = parse(quote?.invoicing, {}) || {};
  const milestones = Array.isArray(v.milestones) && v.milestones.length
    ? v.milestones.map((m) => ({ text: String(m.text ?? '').slice(0, 200), pct: num(m.pct) }))
    : [{ text: DEFAULT_MILESTONE, pct: 100 }];
  return { milestones, pay: PAY[v.pay] ? v.pay : 'invoice', tokens: num(v.tokens) };
}

export const extraOf = (section) => parse(section?.extra, {}) || {};

// The Units of a software section going to each product.
export function productsOf(section) {
  const ex = extraOf(section);
  const picked = (Array.isArray(ex.products) ? ex.products : []).filter((p) => PRODUCTS[p]);
  return picked.length ? [...new Set(picked)].sort((a, b) => Object.keys(PRODUCTS).indexOf(a) - Object.keys(PRODUCTS).indexOf(b)) : ['storaweigh'];
}
export function splitOf(section, units) {
  const products = productsOf(section);
  if (products.length === 1) return { [products[0]]: units };
  const asked = num(extraOf(section).split?.storaweigh);
  const sw = Math.min(units, Math.max(0, asked ?? units / 2));
  return { storaweigh: sw, kestrel: units - sw };
}

// Site visit travel: round trips default to one a day.
export function travelOf(section, siteDays) {
  const ex = extraOf(section);
  const trips = num(ex.trips) ?? (siteDays ? Math.max(1, Math.ceil(siteDays - EPS)) : 0);
  const each = num(ex.milesEachWay);
  return { address: ex.address || '', milesEachWay: each, milesHow: ex.milesHow || null, trips, miles: each != null ? Math.round(each * 2 * trips) : null };
}

/**
 * quote: the quote row (team, invoicing). sections: with help.units (from unitsFor, at the hours to quote).
 * lines: stored quote_lines. settings: Quoter settings. items: Map of lower-case name → quoter_items row.
 * tokensLeft: { free } for the customer, or null.
 */
export function plan({ quote, sections, lines, settings: st, items, country = 'uk', tokensLeft = null }) {
  const sa = country === 'sa';
  const service = quote?.team === 'Service';
  const inv = invoicingOf(quote);
  const pay = service ? inv.pay : 'invoice';
  const bySec = Object.fromEntries((sections || []).map((s) => [s.discipline, s]));
  const find = (name) => (name ? items.get(String(name).toLowerCase()) || null : null);
  const fromItem = (name, category) => {
    const it = find(name);
    return {
      item_id: it?.id || null, name: it?.name || name, category: it?.category || category, manufacturer: it?.manufacturer || null,
      part_number: it?.code || null, supplier: it?.supplier || null, supplier_sku: it?.supplier_sku || null, taxable: it ? it.taxable : 1,
      recurring: it?.recurring && it.recurring !== 'No' ? 1 : 0, itemPrice: it ? (sa ? it.price_zar : it.price_gbp) : null, itemCost: it ? (sa ? it.cost_zar : it.cost_gbp) : null,
    };
  };
  const problems = [];   // stop Build Quote
  const warnings = [];   // worth knowing
  const quoted = (s) => (s && s.quoted_hours != null && s.help?.units?.quoted != null ? s.help.units : null);

  // ---- tokens ----
  const tokenUnits = st.tokenUnits, maxTokens = st.maxTokens;
  const swU = quoted(bySec.software), siteU = quoted(bySec.engineering);
  const payable = (swU?.quoted || 0) + (siteU?.quoted || 0);
  const tokensWorth = payable / tokenUnits;
  const cap = tokensLeft?.free != null ? Math.max(0, tokensLeft.free) : Infinity;
  const suggested = Math.max(0, Math.min(maxTokens, Math.ceil(tokensWorth - EPS), cap));
  const usesTokens = service && pay !== 'invoice';
  const tokens = usesTokens ? Math.max(0, inv.tokens ?? suggested) : 0;
  if (usesTokens && tokens > maxTokens + EPS) problems.push(`At most ${maxTokens} tokens can go on one quote.`);
  if (usesTokens && tokensLeft?.free != null && tokens > tokensLeft.free + EPS) warnings.push(`They have ${tokensLeft.free} ${tokensLeft.free === 1 ? 'token' : 'tokens'} left.`);
  let cover = Math.min(tokens * tokenUnits, payable);
  // Tokens worth more than the work still all go on it, shared across the lines in proportion.
  const perToken = tokens * tokenUnits > payable + EPS && payable > EPS ? payable / tokens : tokenUnits;

  const groups = [];
  const group = (key) => { let g = groups.find((x) => x.key === key); if (!g) { g = { key, title: TITLES[key] || key, lines: [] }; groups.push(g); } return g; };
  const storedOf = (grp) => (lines || []).filter((l) => (l.grp || 'general') === grp).sort((a, b) => a.position - b.position || a.id - b.id)
    .map((l) => ({ ...l, key: `line:${l.id}`, stored: true, total: l.unit_price != null ? l.unit_price * (l.quantity || 0) : null, send: true }));
  const auto = (grp, key, base, { quantity, unitPrice, total, description = '', editable = {}, hint = null, qtyLabel = null, noPrice = false, send = true }) => {
    const ov = extraOf(bySec[grp]).lines?.[key] || {};
    const qty = editable.qty && num(ov.qty) != null ? num(ov.qty) : quantity;
    let each = editable.price && num(ov.price) != null ? num(ov.price) : unitPrice;
    if (each == null && total != null && qty) each = total / qty;
    const line = {
      key, grp, auto: true, ...base, quantity: qty, unit_price: noPrice ? 0 : each, unit_cost: base.itemCost ?? null,
      total: noPrice ? 0 : each != null && qty != null ? each * qty : null, description: ov.description ?? description, editable, hint, qtyLabel, noPrice,
      edited: Boolean((editable.qty && num(ov.qty) != null) || (editable.price && num(ov.price) != null)),
      send: send && qty != null && qty > EPS,
    };
    group(grp).lines.push(line);
    return line;
  };
  const per = (map, units, u, hours) => (map.per === 'unit' ? units : map.per === 'sprint' ? units / st.sprintUnits : map.per === 'hour' ? hours : hours / u.siteDayHours);
  const hoursOf = (units, u) => (units * u.unitHours) / (u.velocity || 1);

  // ---- invoicing terms ----
  const g0 = group('invoicing');
  const pct = inv.milestones.reduce((t, m) => t + (m.pct || 0), 0);
  inv.milestones.forEach((m, i) => {
    const text = m.text.trim() || NEW_MILESTONE.trim();
    const name = `% ${text}`;
    const it = find(name) || [...items.values()].find((x) => /^invoicing$/i.test(x.category || '') && x.name.toLowerCase().startsWith(name.toLowerCase())) || null;
    g0.lines.push({
      key: `inv:${i}`, grp: 'invoicing', auto: true, milestone: i, item_id: it?.id || null, name, text: m.text, category: it?.category || 'Invoicing',
      part_number: it?.code || null, quantity: m.pct, unit_price: 0, unit_cost: null, total: 0, qtyLabel: '%', noPrice: true, recurring: 0, taxable: 1,
      send: pay !== 'tokens' && (m.pct || 0) > EPS,
    });
  });
  if (pay !== 'tokens' && Math.abs(pct - 100) > 1e-6) problems.push(`The invoicing milestones add up to ${Math.round(pct * 100) / 100}%. They need to add up to 100%.`);
  if (pay !== 'tokens' && inv.milestones.some((m) => !m.text.trim() || /^invoiced with\s*$/i.test(m.text.trim()))) problems.push('Each invoicing milestone needs saying what it\'s invoiced with.');
  if (service) {
    const t = fromItem(st.tokenItems.invoice, 'Token Allocation');
    g0.lines.push({ key: 'inv:tokens', grp: 'invoicing', auto: true, tokenLine: true, ...t, quantity: tokens, unit_price: 0, total: 0, noPrice: true, send: usesTokens && tokens > EPS });
  }
  g0.lines.push(...storedOf('invoicing'));

  // ---- the categories ----
  const done = new Set(['invoicing', 'general']);
  for (const d of ORDER) {
    const s = bySec[d];
    if (!s) continue;
    done.add(d);
    group(d);
    const u = quoted(s);
    if (d === 'software' && u) {
      const split = splitOf(s, u.quoted);
      for (const p of productsOf(s)) {
        const units = split[p] || 0;
        const covered = Math.min(cover, units); cover -= covered;
        const legacy = p === productsOf(s)[0] ? s.line_description || '' : '';
        if (covered > EPS) auto(d, `sw:${p}:tokens`, fromItem(st.tokenItems[p], 'Software'), { quantity: covered / perToken, unitPrice: 0, noPrice: true, editable: { description: true } });
        const map = st.labour[p === 'kestrel' ? 'kestrel' : 'software'];
        const charged = units - covered;
        if (charged > EPS || covered <= EPS) {
          auto(d, `sw:${p}`, fromItem(map.item, 'Software'), { quantity: per(map, charged, u, hoursOf(charged, u)), total: u.pricePerUnit ? charged * u.pricePerUnit : null,
            description: legacy, editable: { description: true }, hint: `${PRODUCTS[p]}: ${round1(charged)} Units` });
        }
      }
    } else if (d === 'engineering' && u) {
      const coveredUnits = Math.min(cover, u.quoted); cover -= coveredUnits;
      const coveredHours = hoursOf(coveredUnits, u);
      const days = Math.max(0, (s.quoted_hours - coveredHours) / u.siteDayHours);
      if (coveredUnits > EPS) auto(d, 'site:tokens', fromItem(st.tokenItems.site, 'Maintenance'), { quantity: coveredUnits / perToken, unitPrice: 0, noPrice: true, editable: { description: true } });
      const map = st.labour.engineering;
      const lab = auto(d, 'site:days', fromItem(map.item, 'Engineering'), {
        quantity: map.per === 'siteDay' ? days : per(map, u.quoted - coveredUnits, u, days * u.siteDayHours),
        unitPrice: map.per === 'siteDay' ? u.pricePerSiteDay ?? null : null, total: u.pricePerSiteDay ? days * u.pricePerSiteDay : null,
        description: s.line_description || '', editable: { qty: map.per === 'siteDay', price: true, description: true } });
      const tr = travelOf(s, (lab.quantity ?? days) + coveredHours / u.siteDayHours);
      const miles = fromItem(st.siteItems.miles, 'Engineering');
      auto(d, 'site:miles', miles, { quantity: tr.miles ?? 0, unitPrice: miles.itemPrice, description: tr.trips ? `${tr.trips} round ${tr.trips === 1 ? 'trip' : 'trips'} to site` : '',
        editable: { qty: true, price: true, description: true }, hint: tr.milesEachWay == null ? 'Work out the miles from the site address' : null });
      const ex = fromItem(st.siteItems.expenses, 'Maintenance');
      auto(d, 'site:expenses', ex, { quantity: days + coveredHours / u.siteDayHours > EPS ? 1 : 0, unitPrice: ex.itemPrice, editable: { qty: true, price: true, description: true } });
      const hotel = fromItem(st.siteItems.hotel, 'Engineering');
      auto(d, 'site:hotel', hotel, { quantity: 0, unitPrice: hotel.itemPrice, editable: { qty: true, price: true, description: true }, hint: 'Nights away, if any' });
    } else if (u && st.labour[d]?.item) {
      const map = st.labour[d];
      auto(d, `${d}:labour`, fromItem(map.item, d === 'condor' ? 'Condor Platform' : 'Project'), {
        quantity: per(map, u.quoted, u, s.quoted_hours), total: u.price, description: s.line_description || '', editable: { description: true } });
    }
    group(d).lines.push(...storedOf(d));
  }
  // Items put with a category the quote doesn't have, then everything else.
  for (const d of ORDER) if (!done.has(d)) { const rows = storedOf(d); if (rows.length) group(d).lines.push(...rows); }
  const rest = storedOf('general');
  if (rest.length) group('general').lines.push(...rest);

  const sendable = groups.flatMap((g) => g.lines).filter((l) => l.send);
  const charged = sendable.filter((l) => !l.noPrice && (l.total || 0) > EPS);
  if (usesTokens && pay === 'tokens' && charged.length) problems.push('Tokens don\'t cover all of this quote, so it needs invoicing terms too: choose Both.');
  if (usesTokens && tokensWorth > maxTokens + EPS && pay === 'tokens') warnings.push(`The software and site visits come to ${round1(tokensWorth)} tokens, more than the ${maxTokens} a quote can use.`);
  const unpriced = sendable.filter((l) => !l.noPrice && l.unit_price == null);
  return {
    groups, sendable,
    total: sendable.reduce((t, l) => t + (l.recurring ? 0 : l.total || 0), 0),
    monthly: sendable.reduce((t, l) => t + (l.recurring ? l.total || 0 : 0), 0),
    unpriced: unpriced.length,
    invoicing: { milestones: inv.milestones, pct, pay, payOptions: service ? PAY : null, service },
    tokens: service ? { units: tokenUnits, max: maxTokens, worth: tokensWorth, suggested, used: tokens, typed: inv.tokens != null, left: tokensLeft } : null,
    problems, warnings,
  };
}
const round1 = (x) => Math.round(x * 10) / 10;
