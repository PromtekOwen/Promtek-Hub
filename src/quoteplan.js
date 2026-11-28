// What a quote will be in Quoter, line by line: its invoicing terms first, then each category
// with its labour and the items put with it, then everything else. The quote page shows this and
// Build Quote sends it, so both always agree.
//
// Labour is quoted in Units (site visits in days), starting from the suggestion and changed on its
// line. Software goes on as a line for each product chosen; a site visit as a line for each kind of
// visit, at weekday or weekend rates.
//
// Service quotes with software or a site visit can be paid for with service tokens, at a set number
// of Units a token and only so many on one quote. Tokens pay for software first, then site visit
// days; whatever they don't cover is charged as usual. Travel is always charged.

export const PRODUCTS = { storaweigh: 'StoraWeigh', kestrel: 'Kestrel' };
export const DEFAULT_MILESTONE = 'Invoiced with Order Acknowledgement';
export const NEW_MILESTONE = 'Invoiced with ';
export const PAY = { invoice: 'Only Invoice', tokens: 'Only Tokens', both: 'Both' };
export const RATES = { weekday: 'Weekday', weekend: 'Weekend' };
const ORDER = ['software', 'hardware', 'engineering', 'condor'];
const TITLES = { invoicing: 'Invoicing terms', software: 'Software', hardware: 'Hardware', engineering: 'Site visit', condor: 'Condor', general: 'Everything else' };
const EPS = 1e-9;

const parse = (v, fallback) => { try { return v ? (typeof v === 'string' ? JSON.parse(v) : v) : fallback; } catch { return fallback; } };
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const round1 = (x) => Math.round(x * 10) / 10;

export function invoicingOf(quote) {
  const v = parse(quote?.invoicing, {}) || {};
  const milestones = Array.isArray(v.milestones) && v.milestones.length
    ? v.milestones.map((m) => ({ text: String(m.text ?? '').slice(0, 200), pct: num(m.pct) }))
    : [{ text: DEFAULT_MILESTONE, pct: 100 }];
  return { milestones, pay: PAY[v.pay] ? v.pay : 'invoice', tokens: num(v.tokens) };
}

export const extraOf = (section) => parse(section?.extra, {}) || {};

export function productsOf(section) {
  const picked = (Array.isArray(extraOf(section).products) ? extraOf(section).products : []).filter((p) => PRODUCTS[p]);
  return [...new Set(picked)].sort((a, b) => Object.keys(PRODUCTS).indexOf(a) - Object.keys(PRODUCTS).indexOf(b));
}

// A site visit's visits: one line each, by kind and rate, with days typed in or shared from the suggestion.
export function visitsOf(section) {
  const v = extraOf(section).visits;
  return Array.isArray(v) ? v.filter((x) => x && x.type).map((x) => ({ type: String(x.type), rate: RATES[x.rate] ? x.rate : 'weekday', days: num(x.days) })) : [];
}

// What's typed stays; the rest of the suggestion is shared equally between the lines left blank.
export function share(total, typed) {
  const set = typed.reduce((t, v) => t + (v ?? 0), 0);
  const blank = typed.filter((v) => v == null).length;
  const each = blank ? Math.max(0, (total || 0) - set) / blank : 0;
  return typed.map((v) => v ?? each);
}

export function travelOf(section, siteDays) {
  const ex = extraOf(section);
  const trips = num(ex.trips) ?? (siteDays ? Math.max(1, Math.ceil(siteDays - EPS)) : 0);
  const each = num(ex.milesEachWay);
  return { address: ex.address || '', milesEachWay: each, milesHow: ex.milesHow || null, trips, miles: each != null ? Math.round(each * 2 * trips) : null };
}

// What the hardware on the quote says about the "How much" counts.
export function hardwareCounts(lines) {
  const hw = (lines || []).filter((l) => l.grp === 'hardware');
  const qty = (l) => Number(l.quantity) || 0;
  const io = hw.reduce((t, l) => { const m = String(l.name).match(/(\d+)\s*(?:point|pt|channel|ch)\b/i); return t + (m ? Number(m[1]) * qty(l) : 0); }, 0);
  return {
    panels: hw.filter((l) => /\b(panel|enclosure|pedestal|vdu|cabinet)\b/i.test(l.name)).reduce((t, l) => t + qty(l), 0),
    io,
    weighpoints: hw.filter((l) => /load ?cell|weigh|amplifier|indicator/i.test(l.name)).reduce((t, l) => t + qty(l), 0),
    boughtout: hw.reduce((t, l) => t + qty(l), 0),
  };
}

/**
 * quote: the quote row. sections: each with units (unitsFor at its suggested hours). lines: stored quote_lines.
 * settings: Quoter settings. items: Map of lower-case name → quoter_items row. tokensLeft: { free } or null.
 */
export function plan({ quote, sections, lines, settings: st, items, country = 'uk', tokensLeft = null }) {
  const sa = country === 'sa';
  const bySec = Object.fromEntries((sections || []).map((s) => [s.discipline, s]));
  const service = quote?.team === 'Service';
  const tokenable = service && Boolean(bySec.software || bySec.engineering);
  const inv = invoicingOf(quote);
  const pay = tokenable ? inv.pay : 'invoice';
  const find = (name) => (name ? items.get(String(name).toLowerCase()) || null : null);
  const fromItem = (name, category) => {
    const it = find(name);
    return {
      item_id: it?.id || null, name: it?.name || name, category: it?.category || category, manufacturer: it?.manufacturer || null,
      part_number: it?.code || null, supplier: it?.supplier || null, supplier_sku: it?.supplier_sku || null, taxable: it ? it.taxable : 1,
      recurring: it?.recurring && it.recurring !== 'No' ? 1 : 0, itemPrice: it ? (sa ? it.price_zar : it.price_gbp) : null, itemCost: it ? (sa ? it.cost_zar : it.cost_gbp) : null,
    };
  };
  const problems = [];
  const warnings = [];
  const unitsOf = (s) => s?.units || null;

  // ---- what each category quotes, before tokens ----
  const work = {};
  for (const d of ORDER) {
    const s = bySec[d];
    if (!s) continue;
    const u = unitsOf(s) || {};
    const ex = extraOf(s);
    if (d === 'software') {
      const products = productsOf(s);
      const amounts = share(u.suggested, products.map((p) => num(ex.units?.[p])));
      work[d] = products.map((p, i) => ({ key: `sw:${p}`, product: p, units: amounts[i], typed: num(ex.units?.[p]) != null }));
    } else if (d === 'engineering') {
      const visits = visitsOf(s);
      const suggestedDays = u.suggested != null && u.siteDayHours ? (u.suggestedHours ?? 0) / u.siteDayHours : null;
      const days = share(suggestedDays, visits.map((v) => v.days));
      work[d] = visits.map((v, i) => ({ key: `visit:${i}`, index: i, ...v, days: days[i], typed: v.days != null }));
    } else {
      const typed = num(ex.units?.labour);
      const units = typed ?? u.suggested ?? null;
      work[d] = units != null ? [{ key: `${d}:labour`, units, typed: typed != null }] : [];
    }
  }

  // ---- tokens ----
  const tokenUnits = st.tokenUnits, maxTokens = st.maxTokens;
  const siteU = unitsOf(bySec.engineering);
  const dayUnits = siteU?.siteDayHours && siteU.unitHours ? (siteU.siteDayHours * (siteU.velocity || 1)) / siteU.unitHours : 0;
  const swUnits = (work.software || []).reduce((t, w) => t + (w.units || 0), 0);
  const siteUnits = (work.engineering || []).reduce((t, w) => t + (w.days || 0), 0) * dayUnits;
  const payable = swUnits + siteUnits;
  const tokensWorth = payable / tokenUnits;
  const cap = tokensLeft?.free != null ? Math.max(0, tokensLeft.free) : Infinity;
  const suggested = Math.max(0, Math.min(maxTokens, Math.ceil(tokensWorth - EPS), cap));
  const usesTokens = tokenable && pay !== 'invoice';
  const tokens = usesTokens ? Math.max(0, inv.tokens ?? suggested) : 0;
  if (usesTokens && tokens > maxTokens + EPS) problems.push(`At most ${maxTokens} tokens can go on one quote.`);
  if (usesTokens && tokensLeft?.free != null && tokens > tokensLeft.free + EPS) warnings.push(`They have ${tokensLeft.free} ${tokensLeft.free === 1 ? 'token' : 'tokens'} left.`);
  let cover = Math.min(tokens * tokenUnits, payable);
  // Tokens worth more than the work still all go on it, shared across the lines in proportion.
  const perToken = tokens * tokenUnits > payable + EPS && payable > EPS ? payable / tokens : tokenUnits;

  const groups = [];
  const group = (key) => { let g = groups.find((x) => x.key === key); if (!g) { g = { key, title: TITLES[key] || key, lines: [] }; groups.push(g); } return g; };
  const storedOf = (grp) => (lines || []).filter((l) => (l.grp || 'general') === grp).sort((a, b) => a.position - b.position || a.id - b.id)
    .map((l) => ({ ...l, options: parse(l.options, null), key: `line:${l.id}`, stored: true, total: l.unit_price != null ? l.unit_price * (l.quantity || 0) : null, send: (l.quantity || 0) > EPS }));
  const auto = (grp, key, base, { quantity, unitPrice, total, description = '', editable = {}, hint = null, qtyLabel = null, noPrice = false, send = true, extra = {} }) => {
    const ov = extraOf(bySec[grp]).lines?.[key] || {};
    const qty = editable.qty && num(ov.qty) != null ? num(ov.qty) : quantity;
    let each = editable.price && num(ov.price) != null ? num(ov.price) : unitPrice;
    if (each == null && total != null && qty) each = total / qty;
    const line = {
      key, grp, auto: true, ...base, quantity: qty, unit_price: noPrice ? 0 : each, unit_cost: base.itemCost ?? null,
      total: noPrice ? 0 : each != null && qty != null ? each * qty : null, description: ov.description ?? description, editable, hint, qtyLabel, noPrice,
      edited: Boolean((editable.qty && num(ov.qty) != null) || (editable.price && num(ov.price) != null)),
      send: send && qty != null && qty > EPS, ...extra,
    };
    group(grp).lines.push(line);
    return line;
  };
  const per = (map, units, u, hours) => (map.per === 'unit' ? units : map.per === 'sprint' ? units / st.sprintUnits : map.per === 'hour' ? hours : hours / u.siteDayHours);
  const hoursOf = (units, u) => (units * u.unitHours) / (u.velocity || 1);
  const quoted = {};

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
  if (tokenable) {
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
    const u = unitsOf(s) || {};
    const q = { units: 0, hours: 0, price: 0, priced: true };
    if (d === 'software') {
      if (!work.software.length) group(d).note = 'Choose StoraWeigh, Kestrel or both to put the work on the quote.';
      for (const w of work.software) {
        const covered = Math.min(cover, w.units); cover -= covered;
        if (covered > EPS) auto(d, `${w.key}:tokens`, fromItem(st.tokenItems[w.product], 'Software'), { quantity: covered / perToken, unitPrice: 0, noPrice: true, editable: { description: true } });
        const map = st.labour[w.product === 'kestrel' ? 'kestrel' : 'software'];
        const charged = w.units - covered;
        const line = auto(d, w.key, fromItem(map.item, 'Software'), {
          quantity: per(map, charged, u, hoursOf(charged, u)), total: u.pricePerUnit != null ? charged * u.pricePerUnit : null,
          description: w.product === productsOf(s)[0] ? s.line_description || '' : '', editable: { description: true },
          send: charged > EPS, extra: { labour: true, units: w.units, unitsTyped: w.typed, unitsCharged: charged, per: map.per, product: w.product, hint: null } });
        q.units += w.units; q.hours += hoursOf(w.units, u); q.price += line.total || 0; if (line.total == null) q.priced = false;
      }
    } else if (d === 'engineering') {
      if (!work.engineering.length) group(d).note = 'Choose the kind of visit to put it on the quote.';
      const dayPrice = u.pricePerSiteDay ?? null;
      let coveredDays = dayUnits ? Math.min(cover, siteUnits) / dayUnits : 0; cover -= Math.min(cover, siteUnits);
      const tokenDays = coveredDays;
      for (const w of work.engineering) {
        const map = st.visitItems[w.type] || st.visitItems.Commissioning || {};
        const name = (w.rate === 'weekend' ? map.weekend : map.weekday) || map.weekday || st.labour.engineering.item;
        const off = Math.min(coveredDays, w.days); coveredDays -= off;
        const factor = w.rate === 'weekend' ? st.weekendFactor : 1;
        const line = auto(d, w.key, fromItem(name, 'Engineering'), {
          quantity: w.days - off, unitPrice: dayPrice != null ? dayPrice * factor : null, description: '', editable: { price: true, description: true },
          send: w.days - off > EPS, extra: { visit: true, index: w.index, type: w.type, rate: w.rate, days: w.days, daysTyped: w.typed, daysCharged: w.days - off } });
        q.units += w.days * dayUnits; q.hours += w.days * (u.siteDayHours || 0); q.price += line.total || 0; if (line.total == null) q.priced = false;
      }
      if (tokenDays > EPS) auto(d, 'site:tokens', fromItem(st.tokenItems.site, 'Maintenance'), { quantity: (tokenDays * dayUnits) / perToken, unitPrice: 0, noPrice: true, editable: { description: true } });
      const totalDays = work.engineering.reduce((t, w) => t + (w.days || 0), 0);
      q.days = totalDays;
      const tr = travelOf(s, totalDays);
      const miles = fromItem(st.siteItems.miles, 'Engineering');
      auto(d, 'site:miles', miles, { quantity: tr.miles ?? 0, unitPrice: miles.itemPrice, description: tr.trips ? `${tr.trips} round ${tr.trips === 1 ? 'trip' : 'trips'} to site` : '',
        editable: { qty: true, price: true, description: true }, hint: tr.milesEachWay == null ? 'Work out the miles from the site address' : null });
      const ex = fromItem(st.siteItems.expenses, 'Maintenance');
      auto(d, 'site:expenses', ex, { quantity: totalDays > EPS ? 1 : 0, unitPrice: ex.itemPrice, editable: { qty: true, price: true, description: true } });
      const hotel = fromItem(st.siteItems.hotel, 'Engineering');
      auto(d, 'site:hotel', hotel, { quantity: 0, unitPrice: hotel.itemPrice, editable: { qty: true, price: true, description: true }, hint: 'Nights away, if any' });
    } else {
      const map = st.labour[d];
      for (const w of work[d]) {
        if (!map?.item) continue;
        const line = auto(d, w.key, fromItem(map.item, d === 'condor' ? 'Condor Platform' : 'Project'), {
          quantity: per(map, w.units, u, hoursOf(w.units, u)), total: u.pricePerUnit != null ? w.units * u.pricePerUnit : null,
          description: s.line_description || '', editable: { description: true }, extra: { labour: true, units: w.units, unitsTyped: w.typed, unitsCharged: w.units, per: map.per } });
        q.units += w.units; q.hours += hoursOf(w.units, u); q.price += line.total || 0; if (line.total == null) q.priced = false;
      }
    }
    quoted[d] = q;
    group(d).lines.push(...storedOf(d));
  }
  for (const d of ORDER) if (!done.has(d)) { const rows = storedOf(d); if (rows.length) group(d).lines.push(...rows); }
  const rest = storedOf('general');
  if (rest.length) group('general').lines.push(...rest);

  const sendable = groups.flatMap((g) => g.lines).filter((l) => l.send);
  const charged = sendable.filter((l) => !l.noPrice && (l.total || 0) > EPS);
  if (usesTokens && pay === 'tokens' && charged.length) problems.push('Tokens don\'t cover all of this quote, so it needs invoicing terms too: choose Both.');
  if (usesTokens && tokensWorth > maxTokens + EPS && pay === 'tokens') warnings.push(`The software and site visits come to ${round1(tokensWorth)} tokens, more than the ${maxTokens} a quote can use.`);
  const unpriced = sendable.filter((l) => !l.noPrice && l.unit_price == null);
  return {
    groups, sendable, quoted,
    total: sendable.reduce((t, l) => t + (l.recurring ? 0 : l.total || 0), 0),
    monthly: sendable.reduce((t, l) => t + (l.recurring ? l.total || 0 : 0), 0),
    unpriced: unpriced.length,
    invoicing: { milestones: inv.milestones, pct, pay, payOptions: tokenable ? PAY : null, service },
    tokens: tokenable ? { units: tokenUnits, max: maxTokens, worth: tokensWorth, suggested, used: tokens, typed: inv.tokens != null, left: tokensLeft, dayUnits } : null,
    problems, warnings,
  };
}
