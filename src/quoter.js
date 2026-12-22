// Quoter: the item list the quote builder picks from, and building a draft quote in Quoter from a
// hub quote, with its contact, Business Case, labour and items.
//
// Quoter's API (api.quoter.com/v1) signs in with a client ID and secret (Worker secrets
// QUOTER_CLIENT_ID and QUOTER_CLIENT_SECRET, made by the Account Owner under Account > API Keys).
// Every quote it creates is a draft owned by whoever made the key. It can't put line items into
// groups, mark them optional or set the quote number, so those are done in Quoter afterwards.
// It allows 5 requests a second; a big quote is built over more than one request so no single
// Worker run makes more than about 40 calls out.
import { getState, setState, londonDate } from './sync.js';
import { templateToHtml, toHtml } from './richtext.js';
import { SUPPLIER_SITES } from './supplierprices.js';

const BASE = 'https://api.quoter.com/v1';
const CALLS_PER_RUN = 40;
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Connected through ScalePad (SCALEPAD_API_KEY, which covers Quoter) or, as before, Quoter's own API key.
export const viaScalePad = (env) => Boolean(env.SCALEPAD_API_KEY);
export const configured = (env) => viaScalePad(env) || Boolean(env.QUOTER_CLIENT_ID && env.QUOTER_CLIENT_SECRET);
export const MARKER = '.NOTE TO SALES, PLEASE PUT INFORMATION HERE!!';
export const TEMPLATE_KEYS = [['uk:Projecting', 'UK, Projecting'], ['uk:Service', 'UK, Service'], ['uk:Condor', 'UK, Condor'],
  ['sa:Projecting', 'Africa, Projecting'], ['sa:Service', 'Africa, Service'], ['sa:Condor', 'Africa, Condor']];
// How a category's labour goes onto the quote: which Quoter item, and what its quantity counts.
export const PER = { unit: 'Units', sprint: 'Sprints', siteDay: 'Site days', hour: 'Hours' };

export const SPARES_LIST = `## Server Critical Spares
Promtek Intime Server - ASUS Blade
*Refurbished* Promtek INtime Control Server
1TB 2.5" HDD
2U Control Server Power Supply
## Networking Critical Spares
Network Switch 24 Port
5 Port Network Switch
Nport 5230 With Power Adapter HS 8517699000
## Operations Critical Spares
HP Pro Mini 400 G9 Desktop PC
21.5" Monitor
## Weighing Critical Spares
PK486 Load Cell Amplifier
PK430 Weight Indicator
## PLC Critical Spares (Allen Bradley SLC 500)
Allen Bradley SLC 500 Processor 5/03
Allen Bradley SLC 500 Processor 5/04
Allen Bradley SLC 500 Processor 5/05
Allen Bradley SLC 500 Input Card 110Vac
Allen Bradley SLC 500 Input Card 24Vdc
Allen Bradley SLC 500 Relay Output Card
Allen Bradley SLC 500 PSU
## PLC Critical Spares (Allen Bradley CompactLogix)
Allen Bradley CompactLogix L36 Processor
Allen Bradley CompactLogix Input Card 24Vdc
Allen Bradley CompactLogix Input Card 110Vac
Allen Bradley CompactLogix Relay Output Card
Allen Bradley CompactLogix Analogue Input Card
Allen Bradley CompactLogix Analogue Output Card
Allen Bradley CompactLogix Power Supply
## PLC Critical Spares (Brainbox I/O)
Brainbox Digital Input Card
Brainbox Digital Output Card
Brainbox Analogue Input Card
Brainbox Analogue Output Card
## MCC Critical Spares
TeSys Island Bus Coupler
TeSys Island Contactor (11kW)
TeSys Island Contactor (4kW)
TeSys Island I/O Module
TeSys Island SIL Unit
TeSys Island Voltage Interface Module
Pilz Safety Relay`;

export const ITEM_OPTIONS = `PK486 Load Cell Amplifier > Configuration Options > 4-20mA / 0-10V Analogue Output and Dual Trip Relays | A3 | 0 | 0
PK486 Load Cell Amplifier > Configuration Options > 4-20mA / 0-10V Analogue Output and Dual Trip Relays, Additional Remote | AR3 | 60 | 90
PK486 Load Cell Amplifier > Configuration Options > Modbus TCP Interface and Dual Trip Relays | E | 40 | 60
PK486 Load Cell Amplifier > Configuration Options > Ethernet/IP Interface and Dual Trip Relays | EIP1 | 280 | 420
PK486 Load Cell Amplifier > Configuration Options > Profibus DB Interface | P2 | 280 | 420
PK430 Weight Indicator > Setup Options > Out of the Box |  | 0 | 0
PK430 Weight Indicator > Setup Options > Pre-configured with customer settings | LABOUR | 25 | 80.65
PK430 Weight Indicator > Comms Options > 4-20mA / 0-10V Analogue Output and Dual Trip Relays | A3 | 0 | 0
PK430 Weight Indicator > Comms Options > 4-20mA / 0-10V Analogue Output and Dual Trip Relays, Additional Remote | AR3 | 60 | 92.31
PK430 Weight Indicator > Comms Options > Ethernet Modbus TCP Interface and Dual Trip Relays | E | 40 | 61.54
PK430 Weight Indicator > Comms Options > Ethernet/IP Interface and Dual Trip Relays | EIP1 | 280 | 430.77
PK430 Weight Indicator > Comms Options > Profibus DB Interface | P2 | 280 | 430.77
PK430 Weight Indicator > Comms Options > Serial Interface and Dual Trip Relays | S2 | 20 | 30.77
PK430 Weight Indicator > Enclosure Options > Not Included |  | 0 | 0
PK430 Weight Indicator > Enclosure Options > IP65 Transparent Front Cover | /TC | 10 | 15.38
PK430 Weight Indicator > Enclosure Options > Complete IP65 Enclosure | E43X-1P | 95 | 146.15`;

// "Item > Group > Option | SKU | cost | price" lines, with rand cost and price after if they're known,
// as { item name (lower case): [{ group, options: [...] }] }.
export function parseItemOptions(text) {
  const out = new Map();
  for (const raw of String(text || '').split('\n')) {
    const [path, sku = '', cost = '0', price = '0', zarCost = '', zarPrice = ''] = raw.split('|').map((x) => x.trim());
    const parts = (path || '').split('>').map((x) => x.trim());
    if (parts.length !== 3 || !parts.every(Boolean)) continue;
    const [item, group, name] = parts;
    const k = item.toLowerCase();
    if (!out.has(k)) out.set(k, []);
    let g = out.get(k).find((x) => x.group === group);
    if (!g) { g = { group, options: [] }; out.get(k).push(g); }
    const zar = (v) => (v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    g.options.push({ name, sku, cost: Number(cost) || 0, price: Number(price) || 0, zarCost: zar(zarCost), zarPrice: zar(zarPrice) });
  }
  return out;
}

export const DEFAULT_SETTINGS = {
  enabled: false,
  templates: {
    'uk:Projecting': 'UK Projects Template', 'uk:Service': 'UK Service Template', 'uk:Condor': 'UK Projects Template',
    'sa:Projecting': 'Africa Projects Template', 'sa:Service': 'Africa Service Template', 'sa:Condor': 'Africa Condor Template',
  },
  labour: {
    software: { item: 'StoraWeigh Planned Development Sprint Allocation', per: 'sprint' },
    kestrel: { item: 'Kestrel SCADA Planned Development Sprint', per: 'sprint' },
    hardware: { item: 'Electrical Panel Design Sprint Allocation', per: 'sprint' },
    engineering: { item: 'Engineer Days for Planned Site Work (Weekday rate)', per: 'siteDay' },
    condor: { item: 'Condor Planned Development Sprint Allocation', per: 'sprint' },
  },
  sprintUnits: 5,
  // Service tokens: how many Units one pays for, and the most one quote can use.
  tokenUnits: 0.5,
  maxTokens: 6,
  tokenItems: {
    storaweigh: 'StoraWeigh Service Development Token Allocation', kestrel: 'Kestrel SCADA Service Development Token Allocation',
    site: 'Paid with Tokens', invoice: 'Invoiced with Tokens',
  },
  // A site visit's travel, beside its engineer days.
  siteItems: { miles: 'Miles from Promtek to Site', expenses: 'Expenses', hotel: 'Hotel, subsistence and per diem expense allowances' },
  // Where miles to site are measured from.
  origins: { uk: 'Promtek Limited, Fisher Street, Brindley Ford, Stoke-on-Trent ST8 7QJ', sa: '' },
  // Each kind of site visit's Quoter item at weekday and weekend rates. Weekend days are priced at
  // the weekday site day price times weekendFactor.
  visitItems: {
    Commissioning: { weekday: 'Engineer Days for Planned Site Work (Weekday rate)', weekend: 'Engineer Days for Planned Site Work (Weekend rate)' },
    Training: { weekday: 'Engineer Days for Operator Training', weekend: 'Engineer Days for Operator Training' },
    Calibration: { weekday: 'Engineer Days for Calibration (Weekday rate)', weekend: 'Engineer Days for Calibration (Weekend rate)' },
    Maintenance: { weekday: 'Engineer Days for Planned Site Work (Weekday rate)', weekend: 'Engineer Days for Planned Site Work (Weekend rate)' },
    Breakdown: { weekday: 'Engineer Days for Planned Site Work (Weekday rate)', weekend: 'Engineer Days for Planned Site Work (Weekend rate)' },
  },
  weekendFactor: 2,
  // Critical Spares quotes: the checklist, as for Condor.
  sparesList: SPARES_LIST,
  // Configuration options for items, chosen on the quote and added to the item's price:
  // "Item > Option group > Option | SKU | cost | price", one a line, in pounds. Rand prices can follow;
  // without them, Africa quotes convert at the item's own rand-to-pound ratio from the item list.
  itemOptions: ITEM_OPTIONS,
  // Suppliers' websites for checking today's prices: "Name | search address with {part} | ex VAT or inc VAT".
  supplierSites: SUPPLIER_SITES,
  // The Condor checklist: item names, one a line, with "## " lines as headings. Blank lists the item list's Condor items.
  condorList: '',
  // Each template's Business Case as it stands in Quoter, with the marker where the hub's text goes.
  businessCase: {},
  // The Promtek Delivery Process diagram at the bottom of the Business Case, as on Promtek's quotes.
  // Blank uses the copy the hub serves at /quote/promtek-delivery-process.jpg.
  deliveryImage: '',
  deliveryProcess: true,
};
export const DELIVERY_IMAGE_PATH = '/quote/promtek-delivery-process.jpg';
// The Promtek Delivery Process diagram as uploaded to Quoter, used unless the quote settings give another.
export const DELIVERY_IMAGE_QUOTER = 'https://promtek.quoter.com/images/6ac65c34-0030-4744-87b9-42a80a1e06b0';
export const DELIVERY_TEXT = 'We like to be open and honest about how we conduct our work on your behalf, so we have provided a diagram below to illustrate how we will deliver your project. '
  + 'We measure quality at Promtek according to how well we deliver the work detailed by our quotation, so it is very important that the quotation matches your requirements. '
  + 'Please note that during the project if our engineers identify a requirement that in our opinion is a variation from the quoted scope of work, the project team will pause '
  + 'the next delivery milestone until the amendment is quoted and agreed. Any delay that this causes will be classed as a delay beyond our control.';

const pick = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => typeof v === 'string' && v.trim()));

export async function settings(env) {
  let saved = {};
  try { saved = JSON.parse((await getState(env, 'quoter_settings')) || '{}'); } catch { saved = {}; }
  const d = DEFAULT_SETTINGS;
  return {
    // With ScalePad's key, building quotes is on unless an admin has switched it off since.
    enabled: viaScalePad(env) ? saved.spEnabled !== false : Boolean(saved.enabled),
    templates: { ...d.templates, ...(saved.templates || {}) },
    labour: Object.fromEntries(Object.keys(d.labour).map((k) => [k, { ...d.labour[k], ...(saved.labour?.[k] || {}) }])),
    sprintUnits: Number(saved.sprintUnits) > 0 ? Number(saved.sprintUnits) : d.sprintUnits,
    tokenUnits: Number(saved.tokenUnits) > 0 ? Number(saved.tokenUnits) : d.tokenUnits,
    maxTokens: Number(saved.maxTokens) >= 0 && saved.maxTokens != null && saved.maxTokens !== '' ? Number(saved.maxTokens) : d.maxTokens,
    tokenItems: { ...d.tokenItems, ...pick(saved.tokenItems) },
    siteItems: { ...d.siteItems, ...pick(saved.siteItems) },
    origins: { ...d.origins, ...(saved.origins && typeof saved.origins === 'object' ? saved.origins : {}) },
    condorList: typeof saved.condorList === 'string' ? saved.condorList : d.condorList,
    visitItems: Object.fromEntries([...new Set([...Object.keys(d.visitItems), ...Object.keys(saved.visitItems || {})])].map((k) => [k, { ...(d.visitItems[k] || {}), ...pick(saved.visitItems?.[k]) }])),
    weekendFactor: Number(saved.weekendFactor) > 0 ? Number(saved.weekendFactor) : d.weekendFactor,
    sparesList: typeof saved.sparesList === 'string' && saved.sparesList.trim() ? saved.sparesList : d.sparesList,
    itemOptions: typeof saved.itemOptions === 'string' && saved.itemOptions.trim() ? saved.itemOptions : d.itemOptions,
    supplierSites: typeof saved.supplierSites === 'string' && saved.supplierSites.trim() ? saved.supplierSites : d.supplierSites,
    businessCase: saved.businessCase && typeof saved.businessCase === 'object' ? saved.businessCase : {},
    deliveryImage: typeof saved.deliveryImage === 'string' ? saved.deliveryImage : d.deliveryImage,
    deliveryProcess: saved.deliveryProcess === undefined ? d.deliveryProcess : Boolean(saved.deliveryProcess),
  };
}

export async function saveSettings(env, viewer, body) {
  if (!viewer.isAdmin) throw refuse('Only admins can change how quotes go to Quoter.', 403);
  const now = await settings(env);
  const clip = (v, n) => String(v ?? '').slice(0, n);
  const next = {
    enabled: body.enabled === undefined ? now.enabled : Boolean(body.enabled),
    templates: Object.fromEntries(TEMPLATE_KEYS.map(([k]) => [k, clip(body.templates?.[k] ?? now.templates[k], 200)])),
    labour: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.labour).map((k) => [k, {
      item: clip(body.labour?.[k]?.item ?? now.labour[k].item, 200),
      per: PER[body.labour?.[k]?.per] ? body.labour[k].per : now.labour[k].per,
    }])),
    sprintUnits: Number(body.sprintUnits) > 0 ? Math.min(100, Number(body.sprintUnits)) : now.sprintUnits,
    tokenUnits: Number(body.tokenUnits) > 0 ? Math.min(100, Number(body.tokenUnits)) : now.tokenUnits,
    maxTokens: body.maxTokens != null && body.maxTokens !== '' && Number(body.maxTokens) >= 0 ? Math.min(1000, Number(body.maxTokens)) : now.maxTokens,
    tokenItems: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.tokenItems).map((k) => [k, clip(body.tokenItems?.[k] ?? now.tokenItems[k], 200).trim() || DEFAULT_SETTINGS.tokenItems[k]])),
    siteItems: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.siteItems).map((k) => [k, clip(body.siteItems?.[k] ?? now.siteItems[k], 200).trim() || DEFAULT_SETTINGS.siteItems[k]])),
    origins: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.origins).map((k) => [k, clip(body.origins?.[k] ?? now.origins[k], 300).trim()])),
    condorList: clip(body.condorList ?? now.condorList, 8000),
    visitItems: body.visitItems && typeof body.visitItems === 'object'
      ? Object.fromEntries(Object.entries(body.visitItems).slice(0, 20).map(([k, v]) => [clip(k, 60), { weekday: clip(v?.weekday, 200).trim(), weekend: clip(v?.weekend, 200).trim() }]))
      : now.visitItems,
    weekendFactor: Number(body.weekendFactor) > 0 ? Math.min(10, Number(body.weekendFactor)) : now.weekendFactor,
    sparesList: clip(body.sparesList ?? now.sparesList, 8000),
    itemOptions: clip(body.itemOptions ?? now.itemOptions, 12000),
    supplierSites: clip(body.supplierSites ?? now.supplierSites, 8000),
    businessCase: Object.fromEntries(Object.entries(body.businessCase || now.businessCase).filter(([, v]) => v).map(([k, v]) => [clip(k, 200), clip(v, 20000)])),
    deliveryImage: body.deliveryImage === undefined ? now.deliveryImage : /^https:\/\/\S+$/i.test(String(body.deliveryImage).trim()) ? String(body.deliveryImage).trim().slice(0, 500) : '',
    deliveryProcess: body.deliveryProcess === undefined ? now.deliveryProcess : Boolean(body.deliveryProcess),
  };
  if (next.enabled && !configured(env)) throw refuse('Add the ScalePad API key to the Worker first (SCALEPAD_API_KEY).');
  let saved = {};
  try { saved = JSON.parse((await getState(env, 'quoter_settings')) || '{}'); } catch { saved = {}; }
  if (viaScalePad(env)) next.spEnabled = next.enabled; else if (saved.spEnabled !== undefined) next.spEnabled = saved.spEnabled;
  await setState(env, 'quoter_settings', JSON.stringify(next));
  return { ok: true, settings: next };
}

// ---------- talking to Quoter ----------

async function token(env, { fresh = false } = {}) {
  if (!configured(env)) throw refuse('Quoter isn\'t connected yet.');
  if (!fresh) {
    try { const t = JSON.parse((await getState(env, 'quoter_token')) || 'null'); if (t?.access && t.exp > Date.now() + 60_000) return t.access; } catch { /* sign in again */ }
  }
  const r = await fetch(`${BASE}/auth/oauth/authorize`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ client_id: env.QUOTER_CLIENT_ID, client_secret: env.QUOTER_CLIENT_SECRET, grant_type: 'client_credentials' }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw refuse(`Quoter didn't let the hub sign in: ${errorText(data) || r.status}`, 502);
  // Access tokens last an hour.
  await setState(env, 'quoter_token', JSON.stringify({ access: data.access_token, exp: Date.now() + (Number(data.expires_in) || 3600) * 1000 }));
  return data.access_token;
}

const errorText = (data) => (Array.isArray(data?.errors) ? data.errors.map((e) => e.detail || e.title || e.key).filter(Boolean).join('; ') : data?.message || data?.error || '');

// One call, counted against the run's allowance; a 429 waits a second and tries once more.
export async function call(env, path, { method = 'GET', body = null, budget = null } = {}) {
  // ScalePad's hosted Quoter API has the same resources, with hyphens in its paths and pages by cursor.
  if (viaScalePad(env)) {
    const SP = await import('./scalepad.js');
    const p = path.replace('/quote_templates', '/quote-templates').replace('/line_items', '/line-items').replace(/([?&])limit=/, '$1page_size=').replace(/[?&]page=\d+/, (m) => (m.startsWith('?') ? '?' : ''));
    return SP.sp(env, p.replace('?&', '?'), { method, body, budget });
  }
  if (budget) { if (budget.left <= 0) throw Object.assign(new Error('out of calls'), { outOfCalls: true }); budget.left -= 1; }
  for (let attempt = 0; attempt < 3; attempt++) {
    const auth = await token(env, { fresh: attempt === 2 });
    const r = await fetch(`${BASE}${path}`, {
      method, headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json', accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429) { await sleep(1100); continue; }
    if (r.status === 401 && attempt < 2) { await setState(env, 'quoter_token', 'null'); continue; }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw refuse(`Quoter said: ${errorText(data) || `error ${r.status}`}`, r.status >= 500 ? 502 : 400);
    await sleep(210);
    return data;
  }
  throw refuse('Quoter is busy. Try again in a minute.', 503);
}

export async function templates(env) {
  const out = [];
  if (viaScalePad(env)) {
    const SP = await import('./scalepad.js');
    let cursor = null;
    for (let i = 0; i < 10; i++) {
      const { rows, next } = SP.page(await call(env, `/quote_templates?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
      out.push(...rows.map((t) => ({ id: String(t.id ?? t.public_id), title: t.title ?? t.name })));
      if (!next) break;
      cursor = next;
    }
    return out;
  }
  for (let page = 1; page <= 5; page++) {
    const r = await call(env, `/quote_templates?page=${page}&limit=100`);
    out.push(...(r.data || []).map((t) => ({ id: String(t.id), title: t.title })));
    if (!r.has_more) break;
  }
  return out;
}

// A template by name, allowing for the country Quoter's template names start with ("UK Gold Maintenance
// Contract", "Africa Gold Maintenance Contract").
const PREFIX = { uk: ['uk', 'united kingdom', 'gb'], sa: ['africa', 'sa', 'south africa', 'za', 'rsa'] };
export function findTemplate(list, title, country = 'uk') {
  const norm = (x) => String(x || '').toLowerCase().replace(/[\s\-–:|]+/g, ' ').trim();
  const want = norm(title);
  const exact = list.find((t) => norm(t.title) === want);
  if (exact) return exact;
  const mine = PREFIX[country === 'sa' ? 'sa' : 'uk'], other = PREFIX[country === 'sa' ? 'uk' : 'sa'];
  const ending = list.filter((t) => norm(t.title).endsWith(` ${want}`));
  return ending.find((t) => mine.some((p) => norm(t.title) === `${p} ${want}`))
    || ending.find((t) => !other.some((p) => norm(t.title).startsWith(`${p} `)))
    || null;
}

// ---------- the item list ----------

const num = (v) => { const n = Number(String(v ?? '').replace(/[£R,\s]/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null; };
const yes = (v) => /^(yes|true|1)$/i.test(String(v ?? '').trim());
const plain = (html) => String(html || '').replace(/<\s*(br|\/p|\/li|\/h\d)\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim();

// From Quoter, page by page. Prices in both currencies only come with the CSV export, so an item
// read from the API keeps any ZAR price the CSV gave it.
export async function syncItems(env, viewer) {
  if (!viewer.isAdmin && !viewer.can?.quotes) throw refuse('Only the sales team can read the item list.', 403);
  const now = new Date().toISOString();
  let n = 0;
  const budget = { left: CALLS_PER_RUN };
  const SP = viaScalePad(env) ? await import('./scalepad.js') : null;
  let cursor = null;
  for (let page = 1; page <= 30; page++) {
    let r = await call(env, `/items?page=${page}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { budget });
    if (SP) { const pg = SP.page(r); cursor = pg.next; r = { data: pg.rows, has_more: Boolean(pg.next) }; }
    const stmts = (r.data || []).map((i) => env.DB.prepare(
      `INSERT INTO quoter_items (id, name, category, subcategory, description, manufacturer, code, supplier, supplier_sku, pricing_type, price_gbp, cost_gbp, recurring, allow_decimal, taxable, source, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'api', ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, category = excluded.category, subcategory = excluded.subcategory, description = excluded.description,
         manufacturer = excluded.manufacturer, code = excluded.code, supplier = excluded.supplier, supplier_sku = excluded.supplier_sku, pricing_type = excluded.pricing_type,
         price_gbp = excluded.price_gbp, cost_gbp = excluded.cost_gbp, recurring = excluded.recurring, allow_decimal = excluded.allow_decimal, taxable = excluded.taxable,
         source = 'api', synced_at = excluded.synced_at`
    ).bind(String(i.id), String(i.name || '').slice(0, 300), nameOf(i.category), nameOf(i.subcategory), plain(i.description).slice(0, 4000), nameOf(i.manufacturer), i.code || null,
      nameOf(i.supplier), i.sku || i.supplier_sku || null, i.pricing_scheme || null, num(i.price_decimal ?? i.price), num(i.cost_decimal ?? i.cost),
      i.recurring ? String(i.recurring_interval || 'Monthly') : 'No', i.allow_decimal_quantities ? 1 : 0, i.taxable === false ? 0 : 1, now));
    for (let k = 0; k < stmts.length; k += 50) await env.DB.batch(stmts.slice(k, k + 50));
    n += stmts.length;
    if (!r.has_more) break;
  }
  await setState(env, 'quoter_items_at', now);
  return { ok: true, items: n };
}
const nameOf = (v) => (v == null ? null : typeof v === 'object' ? v.name || v.title || null : String(v));

// From the CSV export (Products > Export), which also carries the rand prices.
export async function importItems(env, viewer, { csv }) {
  if (!viewer.isAdmin && !viewer.can?.quotes) throw refuse('Only the sales team can load the item list.', 403);
  const { parseCsv } = await import('./stock.js');
  const rows = parseCsv(String(csv || ''));
  if (rows.length < 2) throw refuse('That file has no items in it.');
  const head = rows[0].map((h) => h.replace(/^\*/, '').toLowerCase());
  const col = (re) => head.findIndex((h) => re.test(h));
  const C = { name: col(/^item name/), cat: col(/^category/), sub: col(/^subcategory/), desc: col(/^description/), maker: col(/^manufacturer/), code: col(/^code$/),
    supplier: col(/^supplier$/), sku: col(/^supplier sku/), type: col(/^pricing type/), gbp: col(/^gbp price/), gbpCost: col(/^gbp cost \(/), zar: col(/^zar price/),
    zarCost: col(/^zar cost \(/), recurring: col(/^recurring/), decimal: col(/^allow decimal/), taxable: col(/^taxable/), level: col(/^item level/) };
  if (C.name < 0 || C.cat < 0) throw refuse('That doesn\'t look like a Quoter item export (no Item Name or Category column).');
  const now = new Date().toISOString();
  const stmts = [];
  const seen = new Set();
  for (const r of rows.slice(1)) {
    const g = (k) => (C[k] >= 0 ? String(r[C[k]] ?? '').trim() : '');
    if (!g('name') || /child/i.test(g('level'))) continue;
    // The export has no Quoter ID, so items are known by name and code.
    const id = `csv:${(g('code') || g('name')).toLowerCase()}|${g('name').toLowerCase()}`.slice(0, 300);
    if (seen.has(id)) continue;
    seen.add(id);
    stmts.push(env.DB.prepare(
      `INSERT INTO quoter_items (id, name, category, subcategory, description, manufacturer, code, supplier, supplier_sku, pricing_type, price_gbp, cost_gbp, price_zar, cost_zar, recurring, allow_decimal, taxable, source, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'csv', ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, category = excluded.category, subcategory = excluded.subcategory, description = excluded.description,
         manufacturer = excluded.manufacturer, code = excluded.code, supplier = excluded.supplier, supplier_sku = excluded.supplier_sku, pricing_type = excluded.pricing_type,
         price_gbp = excluded.price_gbp, cost_gbp = excluded.cost_gbp, price_zar = excluded.price_zar, cost_zar = excluded.cost_zar, recurring = excluded.recurring,
         allow_decimal = excluded.allow_decimal, taxable = excluded.taxable, synced_at = excluded.synced_at`
    ).bind(id, g('name').slice(0, 300), g('cat') || null, g('sub') || null, plain(g('desc')).slice(0, 4000), g('maker') || null, g('code') || null, g('supplier') || null,
      g('sku') || null, g('type') || null, num(g('gbp')), num(g('gbpCost')), num(g('zar')), num(g('zarCost')), g('recurring') || 'No', yes(g('decimal')) ? 1 : 0,
      g('taxable') && !yes(g('taxable')) ? 0 : 1, now));
  }
  for (let k = 0; k < stmts.length; k += 50) await env.DB.batch(stmts.slice(k, k + 50));
  await setState(env, 'quoter_items_at', now);
  return { ok: true, items: stmts.length };
}

// Searching the item list, with what Stock last paid for the same part.
export async function searchItems(env, { q = '', country = 'uk', limit = 20 } = {}) {
  const term = String(q || '').trim().slice(0, 40);
  if (!term) return [];
  const like = `%${term.replace(/[%_]/g, ' ')}%`;
  const { results } = await env.DB.prepare(
    `SELECT * FROM quoter_items WHERE (name LIKE ? OR code LIKE ? OR supplier_sku LIKE ? OR manufacturer LIKE ?) AND COALESCE(category, '') NOT LIKE 'Jira%'
     ORDER BY CASE WHEN name LIKE ? THEN 0 ELSE 1 END, name LIMIT ?`
  ).bind(like, like, like, like, `${term.replace(/[%_]/g, ' ')}%`, Math.min(50, limit)).all();
  const bought = await lastBought(env, results);
  return results.map((i) => itemOut(i, country, bought.get(i.id)));
}

export function itemOut(i, country, bought = null) {
  const sa = country === 'sa';
  return {
    id: i.id, name: i.name, category: i.category, subcategory: i.subcategory, description: i.description, manufacturer: i.manufacturer, code: i.code,
    supplier: i.supplier, supplierSku: i.supplier_sku, recurring: i.recurring && i.recurring !== 'No', taxable: Boolean(i.taxable), allowDecimal: Boolean(i.allow_decimal),
    price: sa ? i.price_zar : i.price_gbp, cost: sa ? i.cost_zar : i.cost_gbp, bought,
  };
}

// The last price Stock paid for the same part (by code, supplier part or manufacturer's part number),
// to compare with the cost saved in Quoter. In pounds, as Stock records it.
export async function lastBought(env, items) {
  const out = new Map();
  const codes = new Map();
  for (const i of items) for (const c of [i.code, i.supplier_sku]) if (c) codes.set(String(c).toUpperCase(), i.id);
  const list = [...codes.keys()];
  for (let k = 0; k < list.length; k += 25) {
    const part = list.slice(k, k + 25);
    const q = part.map(() => '?').join(', ');
    const { results } = await env.DB.prepare(
      `SELECT s.id, UPPER(s.code) AS c1, UPPER(s.supplier_part) AS c2, UPPER(s.mpn) AS c3,
              (SELECT u.unit_cost FROM stock_units u WHERE u.item_id = s.id AND u.unit_cost > 0 ORDER BY u.received_at DESC LIMIT 1) AS cost,
              (SELECT u.received_at FROM stock_units u WHERE u.item_id = s.id AND u.unit_cost > 0 ORDER BY u.received_at DESC LIMIT 1) AS at,
              (SELECT u.supplier FROM stock_units u WHERE u.item_id = s.id AND u.unit_cost > 0 ORDER BY u.received_at DESC LIMIT 1) AS supplier
         FROM stock_items s WHERE UPPER(s.code) IN (${q}) OR UPPER(s.supplier_part) IN (${q}) OR UPPER(s.mpn) IN (${q})`
    ).bind(...part, ...part, ...part).all().catch(() => ({ results: [] }));
    for (const r of results) {
      if (r.cost == null) continue;
      for (const c of [r.c1, r.c2, r.c3]) if (c && codes.has(c)) out.set(codes.get(c), { cost: r.cost, at: r.at, supplier: r.supplier });
    }
  }
  // Parts with no matching code are matched by name.
  const byName = new Map();
  for (const i of items) if (!out.has(i.id) && i.name) byName.set(String(i.name).trim().toLowerCase(), i.id);
  const names = [...byName.keys()];
  for (let k = 0; k < names.length; k += 40) {
    const part = names.slice(k, k + 40);
    const { results } = await env.DB.prepare(
      `SELECT LOWER(TRIM(s.name)) AS n,
              (SELECT u.unit_cost FROM stock_units u WHERE u.item_id = s.id AND u.unit_cost > 0 ORDER BY u.received_at DESC LIMIT 1) AS cost,
              (SELECT u.received_at FROM stock_units u WHERE u.item_id = s.id AND u.unit_cost > 0 ORDER BY u.received_at DESC LIMIT 1) AS at,
              (SELECT u.supplier FROM stock_units u WHERE u.item_id = s.id AND u.unit_cost > 0 ORDER BY u.received_at DESC LIMIT 1) AS supplier
         FROM stock_items s WHERE LOWER(TRIM(s.name)) IN (${part.map(() => '?').join(', ')})`
    ).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of results) if (r.cost != null && byName.has(r.n)) out.set(byName.get(r.n), { cost: r.cost, at: r.at, supplier: r.supplier });
  }
  return out;
}

export async function categories(env) {
  const { results } = await env.DB.prepare("SELECT DISTINCT category FROM quoter_items WHERE category IS NOT NULL AND category NOT LIKE 'Jira%' ORDER BY category").all().catch(() => ({ results: [] }));
  return results.map((r) => r.category);
}

export async function itemCount(env) {
  return (await env.DB.prepare('SELECT COUNT(*) AS n FROM quoter_items').first().catch(() => null))?.n || 0;
}

// ---------- changing an item's cost ----------

// A new cost for an item in the item list: kept here at once, and sent to Quoter now if it's connected,
// or the next time the hub can. Items loaded from the CSV export are found in Quoter by name.
export async function setItemCost(env, { itemId, cost, country = 'uk' }) {
  const it = await env.DB.prepare('SELECT * FROM quoter_items WHERE id = ?').bind(String(itemId)).first();
  if (!it) throw refuse('That item isn\'t in the item list any more.');
  const c = Number(cost);
  if (!Number.isFinite(c) || c < 0) throw refuse('The cost has to be a number.');
  await env.DB.prepare(`UPDATE quoter_items SET ${country === 'sa' ? 'cost_zar' : 'cost_gbp'} = ? WHERE id = ?`).bind(c, it.id).run();
  // Quoter keeps one cost, in pounds; rand costs stay in the hub's copy.
  if (country === 'sa') return { quoter: 'rand' };
  let queue = [];
  try { queue = JSON.parse((await getState(env, 'quoter_cost_queue')) || '[]'); } catch { queue = []; }
  queue = [...queue.filter((q) => q.itemId !== it.id), { itemId: it.id, cost: c }];
  await setState(env, 'quoter_cost_queue', JSON.stringify(queue.slice(-200)));
  if (!configured(env)) return { quoter: 'queued' };
  const r = await flushCosts(env, { max: 1, only: it.id });
  return { quoter: r.done ? 'updated' : r.missing ? 'not-found' : 'queued' };
}

// Sends waiting cost changes to Quoter.
export async function flushCosts(env, { max = 10, only = null } = {}) {
  if (!configured(env)) return { done: 0 };
  let queue = [];
  try { queue = JSON.parse((await getState(env, 'quoter_cost_queue')) || '[]'); } catch { queue = []; }
  const budget = { left: max * 2 + 2 };
  let done = 0, missing = 0;
  const left = [];
  for (const q of queue) {
    if ((only && q.itemId !== only) || done + missing >= max) { left.push(q); continue; }
    const it = await env.DB.prepare('SELECT * FROM quoter_items WHERE id = ?').bind(q.itemId).first();
    if (!it) continue;
    try {
      let id = it.source === 'api' ? it.id : null;
      if (!id) {
        const found = viaScalePad(env)
          ? { data: (await import('./scalepad.js')).page(await call(env, `/items?filter[name]=${encodeURIComponent(`eq:${it.name}`)}&page_size=20`, { budget })).rows }
          : await call(env, `/items?name=${encodeURIComponent(it.name)}&limit=20`, { budget });
        const hit = (found?.data || []).find((x) => String(x.name || '').trim().toLowerCase() === it.name.trim().toLowerCase() && (!it.code || !x.code || String(x.code) === String(it.code)));
        id = hit ? String(hit.id) : null;
      }
      if (!id) { missing++; continue; }
      await call(env, `/items/${id}`, { method: 'PATCH', budget, body: { cost_decimal: String(q.cost), ...(viaScalePad(env) ? { cost_type: 'amount' } : {}), pricing_scheme: /flat/i.test(it.pricing_type || '') ? 'flat' : 'per_unit' } });
      done++;
    } catch (err) { console.warn('Cost not sent to Quoter:', err.message); left.push(q); }
  }
  await setState(env, 'quoter_cost_queue', JSON.stringify(left));
  return { done, missing, waiting: left.length };
}

// ---------- building a quote ----------

const html = (text) => String(text || '').split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`).join('');

// The template's Business Case with the hub's text where the marker is, and the Promtek Delivery
// Process diagram at the bottom (unless the template's text already has it).
export function businessCase(templateText, ours, { deliveryProcess = true, imageUrl = '' } = {}) {
  if (!templateText) return null;
  templateText = templateToHtml(templateText);
  const body = toHtml(ours);
  const esc = MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The marker's own paragraph is replaced whole, so the hub's paragraphs aren't put inside it.
  const wrapped = new RegExp(`<p[^>]*>\\s*(?:<[^>]+>\\s*)*${esc}(?:\\s*<\\/[^>]+>)*\\s*<\\/p>`, 'i');
  let out = wrapped.test(templateText) ? templateText.replace(wrapped, () => body)
    : templateText.includes(MARKER) ? templateText.replace(MARKER, () => body) : `${templateText}${body}`;
  if (deliveryProcess && imageUrl && !out.includes(imageUrl) && !/promtek-delivery-process/i.test(out)) {
    const heading = /Promtek Delivery Process/i.test(out) ? '' : `<h2>Promtek Delivery Process</h2><p>${DELIVERY_TEXT}</p>`;
    out += `${heading}<p><img src="${imageUrl}" alt="Promtek Delivery Process" style="width:916px;height:820px;" class="fr-fic fr-dib fr-fil"></p>`;
  }
  return out;
}

export const lineBody = (quoterId, l) => ({
  quote_id: quoterId, name: String(l.name).slice(0, 255), category: l.category || 'General', quantity: Number(l.quantity) || 0,
  ...(l.description ? { description: html(l.description) } : {}), ...(l.manufacturer ? { manufacturer: l.manufacturer } : {}),
  ...(l.part_number ? { part_number: l.part_number } : {}), ...(l.supplier ? { supplier: l.supplier } : {}), ...(l.supplier_sku ? { supplier_sku: l.supplier_sku } : {}),
  ...(l.unit_price != null ? { unit_price: Number(l.unit_price) } : {}), ...(l.unit_cost != null ? { unit_cost: Number(l.unit_cost) } : {}),
  recurring: Boolean(l.recurring), taxable: l.taxable !== 0 && l.taxable !== false,
});

export async function contactId(env, c, budget) {
  const found = await call(env, `/contacts?filter[email]=${encodeURIComponent(c.email)}&limit=5`, { budget }).catch(() => null);
  const hit = (found?.data || []).find((x) => String(x.email || '').toLowerCase() === c.email.toLowerCase());
  if (hit) return String(hit.id);
  const made = await call(env, '/contacts', { method: 'POST', budget, body: {
    first_name: c.firstName, last_name: c.lastName || '', email: c.email, organization: c.organization || '', ...(c.title ? { title: c.title } : {}),
    ...(c.phone ? { work_phone: c.phone } : {}), ...(c.mobile ? { mobile_phone: c.mobile } : {}),
    ...(c.address ? { billing_address: c.address } : {}), ...(c.address2 ? { billing_address2: c.address2 } : {}), ...(c.city ? { billing_city: c.city } : {}),
    ...(c.postcode ? { billing_postal_code: c.postcode } : {}), ...(c.country ? { billing_country_iso: c.country } : {}),
  } });
  return String(made.id);
}

// Rich text made plainer, a step at a time, for when ScalePad turns a request away (a 403 with no reason,
// as its firewall gives for some HTML): 1 without pictures, 2 without inline styles as well, 3 only
// headings, paragraphs, lists and bold, 4 nothing.
export function plainer(html, level) {
  let h = String(html || '');
  if (level >= 1) h = h.replace(/<p>\s*<img[^>]*>\s*<\/p>/gi, '').replace(/<img[^>]*>/gi, '');
  if (level >= 2) h = h.replace(/\s(style|class|width|height|alt)="[^"]*"/gi, '');
  if (level >= 3) h = h.replace(/<(table|thead|tbody)[^>]*>|<\/(table|thead|tbody)>/gi, '').replace(/<tr[^>]*>/gi, '<p>').replace(/<\/tr>/gi, '</p>')
    .replace(/<t[hd][^>]*>/gi, '').replace(/<\/t[hd]>/gi, ' | ').replace(/ \| <\/p>/g, '</p>')
    .replace(/<(?!\/?(p|h2|h3|ul|ol|li|strong|b|br)\b)[^>]+>/gi, '');
  return level >= 4 ? '' : h;
}
// The words alone, a paragraph a line, for the last try at a content block ScalePad keeps turning away.
export function textOnly(html) {
  const t = String(html || '').replace(/<img[^>]*>/gi, '').replace(/<\/(p|h\d|li|tr|div)>|<br\s*\/?>/gi, '\n').replace(/<\/t[hd]>/gi, ' | ').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').split('\n').map((x) => x.replace(/\s*\|\s*$/, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return t.map((x) => `<p>${x}</p>`).join('');
}
export { asAttributes } from './html-attrs.js';
import { asAttributes } from './html-attrs.js';
const refusedOutright = (err) => err?.upstream === 403;
export { refusedOutright };

// ---------- content blocks and pictures (ScalePad) ----------

// A picture put in ScalePad's rich-text store, so Quoter shows it from its own address rather than
// fetching it from the hub. Each picture goes up once; its address is kept by where it came from.
const IMAGES = 'scalepad_images';
export async function uploadedImage(env, { source, name, bytes }, budget) {
  let saved = {};
  try { saved = JSON.parse((await getState(env, IMAGES)) || '{}'); } catch { saved = {}; }
  if (saved[source]) return saved[source];
  const buf = new Uint8Array(await bytes());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const r = await call(env, 'https://api.scalepad.com/lifecycle-manager/v1/rich-text/files', { method: 'POST', budget, body: { file_name: name, content_base64: btoa(bin) } });
  const find = (o) => { if (typeof o === 'string') return /^https:\/\//.test(o) ? o : null; if (o && typeof o === 'object') for (const v of Object.values(o)) { const f = find(v); if (f) return f; } return null; };
  const url = find(r);
  if (!url) throw Object.assign(new Error('ScalePad took the picture but didn\'t say where it is.'), { status: 502 });
  saved[source] = url;
  await setState(env, IMAGES, JSON.stringify(saved));
  return url;
}

// Quoter's categories, by name (and "Parent / Child"), to their ids, which its line items need.
export async function categoryIds(env, budget) {
  const SP = await import('./scalepad.js');
  const out = new Map();
  let cursor = null;
  for (let i = 0; i < 5; i++) {
    const { rows, next } = SP.page(await call(env, `/categories?page_size=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { budget }));
    for (const c of rows) {
      const name = String(c.name || '').trim().toLowerCase();
      if (!c.id || !name) continue;
      const parent = String(c.parent_category?.name ?? c.parent_category ?? '').trim().toLowerCase();
      if (parent) out.set(`${parent} / ${name}`, String(c.id));
      // A top-level category wins a name both share.
      if (!out.has(name) || !parent) out.set(name, String(c.id));
    }
    if (!next) break;
    cursor = next;
  }
  return out;
}

// Puts a block of rich text on a quote, in its content blocks: in place of a block with a matching name
// (the template's Business Case, say), or first in the section before the line items. The blocks already
// on the quote are kept. The section names are read from the quote; if it has none yet, the likely ones
// are tried in turn. Sent plainer (no pictures, then no formatting) if ScalePad turns it away outright.
// ScalePad's own names are introductory (before the line items) and closing; a block's name has to be one
// in Quoter's content-block library, and its body at most 10,000 characters.
const BODY_MAX = 10000;
const BLOCK_KEYS = [['introductory', 'closing'], ['before_line_items', 'after_line_items'], ['before', 'after'], ['intro', 'terms'], ['top', 'bottom'], ['pre_line_items', 'post_line_items'], ['header', 'footer']];
export async function putContentBlock(env, quoterId, { name, html, match = null }, budget) {
  const q = await call(env, `/quotes/${encodeURIComponent(quoterId)}`, { budget });
  const now = (q?.data || q)?.content_blocks;
  // A block's library name, under whichever field ScalePad gives it.
  const nameOf = (x) => {
    const direct = [x.name, x.title, x.label, x.content_block_name, x.block_name, x.library_name, x.content_block?.name, x.block?.name, x.library?.name, x.library_block?.name].find((v) => typeof v === 'string' && v.trim());
    if (direct) return direct;
    const k = Object.keys(x || {}).find((key) => /name|title/i.test(key) && typeof x[key] === 'string' && x[key].trim());
    return k ? x[k] : '';
  };
  const shape = (x) => ({ name: String(nameOf(x)).slice(0, 255), body: x.body ?? x.content ?? x.html ?? '' });
  const have = now && typeof now === 'object' && !Array.isArray(now) ? Object.fromEntries(Object.entries(now).map(([k, v]) => [k, (Array.isArray(v) ? v : []).map(shape)])) : null;
  const keys = have ? Object.keys(have) : [];
  const tries = keys.length ? [[keys.find((k) => /before|intro|top|pre|head|open|start/i.test(k)) || keys[0]]] : BLOCK_KEYS.map((pair) => [pair[0]]);
  const reasons = [];
  let cut = false;
  // Each version keeps as much as it can: as written; without the picture; with the formatting as plain HTML
  // attributes (borders, shading, colours) instead of styles, with and then without the picture; then plainer
  // still.
  const VARIANTS = [
    ['full', (h) => h, null],
    ['nopic', (h) => plainer(h, 1), 'without its picture'],
    ['attrs', (h) => asAttributes(h, true), 'with its formatting simplified'],
    ['attrs-nopic', (h) => asAttributes(h, false), 'without its picture and with its formatting simplified'],
    ['plain', (h) => plainer(h, 2), 'without its formatting'],
    ['plainer', (h) => plainer(h, 3), 'without its formatting or tables'],
    ['text', (h) => textOnly(h), 'as plain text'],
  ];
  const order = VARIANTS;
  for (const [key] of tries) {
    for (const [id, make, said] of order) {
      let body = make(html);
      // Over ScalePad's limit: straight on to the next version, and the plain text is cut to fit.
      if (body.length > BODY_MAX && id !== 'text') continue;
      if (body.length > BODY_MAX) { body = `${body.slice(0, BODY_MAX - 20).replace(/<[^>]*$/, '')}</p>`; cut = true; }
      const next = have ? JSON.parse(JSON.stringify(have)) : {};
      let placed = false;
      if (match) for (const k of Object.keys(next)) for (const b of next[k]) if (!placed && match.test(b.name)) { b.body = body; placed = true; }
      if (!placed) next[key] = [{ name, body }, ...(next[key] || [])];
      try {
        await call(env, `/quotes/${encodeURIComponent(quoterId)}`, { method: 'PATCH', budget, body: { content_blocks: next } });
        return { ok: true, key, level: id, note: cut ? `${name} was longer than Quoter allows in a block (10,000 characters), so it went as plain text and was cut short: check the end of it in Quoter.`
          : said ? `${name} went ${said}, as ScalePad turned the fuller versions away or they were longer than Quoter allows.` : null };
      } catch (err) {
        if (err.outOfCalls) throw err;
        reasons.push(String(err.message).slice(0, 400));
        if (err.upstream === 403) continue;          // turned away outright: the next version
        break;                                       // anything else: the next section name, if there is one
      }
    }
  }
  // Turned away whatever was sent, so not its content: the full exchange is kept to see why.
  const outright = reasons.length && reasons.every((r) => /\(403/.test(r));
  return { ok: false, note: outright
    ? `${name} couldn't go on the quote: ScalePad turned every version of it away (even as plain text) without saying why, so fill it in on the quote in Quoter. What was sent and what came back are under Last refusals from ScalePad in Quote Creation, in the Sales tile's Quote settings.`
    : `${name} couldn't go on the quote (${reasons.slice(-1)[0] || 'refused'}): add it in Quoter.` };
}

// ScalePad's address shape, from the contact's lines.
// A country as the two-letter ISO code Quoter looks up: "UK" and "United Kingdom" are GB, "SA" and "RSA" are ZA.
// Anything Quoter wouldn't know falls back to the quote's own country, as an unknown code is refused with "Record not found".
const COUNTRY_NAMES = { uk: 'GB', 'united kingdom': 'GB', 'great britain': 'GB', britain: 'GB', england: 'GB', scotland: 'GB', wales: 'GB', 'northern ireland': 'GB', gb: 'GB',
  sa: 'ZA', rsa: 'ZA', 'south africa': 'ZA', za: 'ZA', ireland: 'IE', 'republic of ireland': 'IE', usa: 'US', 'united states': 'US' };
export function countryCode(value, country = 'uk') {
  const v = String(value || '').trim().toLowerCase().replace(/\./g, '');
  if (COUNTRY_NAMES[v]) return COUNTRY_NAMES[v];
  if (/^[a-z]{2}$/.test(v)) return v.toUpperCase();
  return country === 'sa' ? 'ZA' : 'GB';
}
const spAddress = (c, country) => ({ country_code: countryCode(c.country, country), ...(c.address ? { address_line_1: String(c.address).slice(0, 200) } : {}),
  ...(c.address2 ? { address_line_2: String(c.address2).slice(0, 200) } : {}), ...(c.city ? { city: String(c.city).slice(0, 100) } : {}), ...(c.postcode ? { postal_code: String(c.postcode).slice(0, 20) } : {}) });

async function spMakeContact(env, c, country, budget) {
  const body = (address) => ({ billing_email: c.email, billing_first_name: c.firstName, billing_last_name: c.lastName || '-', billing_organization: c.organization || `${c.firstName} ${c.lastName || ''}`.trim(),
    ...(c.phone ? { billing_work_phone: c.phone } : {}), ...(c.mobile ? { billing_mobile_phone: c.mobile } : {}), ...(c.title ? { title: c.title } : {}), billing_address: address });
  try { return await call(env, '/contacts', { method: 'POST', budget, body: body(spAddress(c, country)) }); }
  catch (err) {
    if (err.upstream !== 404 && !/address/i.test(err.message)) throw err;
    // "Record not found" making a contact: tried again with only what Quoter requires (no job title or phones, the country only).
    const lean = { billing_email: c.email, billing_first_name: c.firstName, billing_last_name: c.lastName || '-', billing_organization: c.organization || `${c.firstName} ${c.lastName || ''}`.trim(), billing_address: { country_code: spAddress(c, country).country_code } };
    if (err.upstream === 404) return call(env, '/contacts', { method: 'POST', budget, body: lean });
    // If Quoter won't take the address as given, the contact is made with its country only, and the address added in Quoter.
    return call(env, '/contacts', { method: 'POST', budget, body: body({ country_code: spAddress(c, country).country_code }) });
  }
}

// Makes a draft quote, through ScalePad or Quoter's own API. Through ScalePad the contact is found (or
// made) from its email and organisation, the quote can carry its own number (the Jira key), and it's
// put in the name of whoever made it, if they're a Quoter user.
// The pictures ScalePad's filter made the hub leave out in this run, for a note: their addresses, or null.
export function droppedPictures(budget) {
  const pics = [...new Set((budget?.reshaped || []).filter((r) => r.how === 'no pictures').flatMap((r) => r.pictures))];
  if (budget) budget.reshaped = (budget.reshaped || []).filter((r) => r.how !== 'no pictures');
  return pics.length ? pics.join(', ') : null;
}

// Rich text as full as fits in one of Quoter's content blocks (10,000 characters).
export function fitBody(html) {
  for (const f of [(h) => h, (h) => plainer(h, 1), (h) => asAttributes(h, true), (h) => asAttributes(h, false), (h) => plainer(h, 2), (h) => plainer(h, 3), (h) => textOnly(h)]) {
    const b = f(html);
    if (b.length <= 10000) return b;
  }
  return `${textOnly(html).slice(0, 9980).replace(/<[^>]*$/, '')}</p>`;
}

// blocks: content blocks for the new quote by section ({ introductory: [{ name, html }] }). Given when the quote's
// made, a section's blocks take the place of the template's in that section and every other section is kept as
// the template has it (its terms and conditions, say), which a later change can't do: a change replaces them all.
export async function createQuote(env, { contact: c, templateId, templateName = '', name, currency, letter = null, number = null, country = 'uk', owner = null, blocks = null }, budget) {
  if (viaScalePad(env)) {
    // The contact goes by email and organisation name, as the Contract builder's always have: Quoter matches it to
    // the contact it has, or makes it. Nothing is looked up first.
    let found = null;
    const make = async ({ withOwner = true, fullAddress = true } = {}) => {
      const client = { client_name: c.organization || `${c.firstName} ${c.lastName || ''}`.trim() };
      return call(env, '/quotes', { method: 'POST', budget, body: {
        template_id: templateId, name: String(name || '').slice(0, 75), currency_iso: currency, ...(number && opts.withNumber ? { custom_number: String(number).slice(0, 250) } : {}),
        contact: { email: c.email, first_name: c.firstName, last_name: c.lastName || '-', ...client },
        billing_address: fullAddress ? spAddress(c, country) : { country_code: spAddress(c, country).country_code },
        ...(withOwner && owner ? { owner: { email: owner } } : {}),
        ...(letter && plainer(letter, opts.letterLevel) ? { cover_page: { content: plainer(letter, opts.letterLevel) } } : {}),
        ...(blocks && opts.withBlocks ? { content_blocks: Object.fromEntries(Object.entries(blocks).map(([section, list]) => [section, list.map((b) => ({ name: String(b.name).slice(0, 255), body: fitBody(b.html) }))])) } : {}),
      } });
    };
    let made = null;
    const opts = { withOwner: true, fullAddress: true, letterLevel: 0, withNumber: true, withBlocks: Boolean(blocks) };
    const tried = [];
    for (let attempt = 0; attempt < 10 && !made; attempt++) {
      try { made = await make(opts); } catch (err) {
        const m = String(err.message);
        // Turned away outright: the cover letter is sent plainer and plainer, then not at all.
        if (refusedOutright(err) && letter && opts.letterLevel < 4) { opts.letterLevel += 1; continue; }
        // The content blocks turned away: the quote's made without them, and they're tried again once it's made.
        if (opts.withBlocks && (refusedOutright(err) || /content.?block/i.test(m))) { opts.withBlocks = false; opts.blocksRefused = m.replace(/^ScalePad said: /, '').slice(0, 200); continue; }
        if (opts.withOwner && owner && /owner/i.test(m)) { opts.withOwner = false; continue; }      // not a Quoter user: the API key's user owns it
        if (opts.fullAddress && /address/i.test(m)) { opts.fullAddress = false; continue; }
        tried.push(m.replace(/^ScalePad said: /, '').slice(0, 120));
        // Quoter's own refusal that the contact isn't there: it's made, and the quote tried once more.
        if (!opts.madeContact && /ERR_CONTACT_NOT_FOUND|contact.*not found/i.test(m)) {
          opts.madeContact = true;
          const made2 = await spMakeContact(env, c, country, budget).catch((e2) => { if (e2.outOfCalls) throw e2; tried.push(`making the contact: ${String(e2.message).slice(0, 120)}`); return null; });
          if (made2) found = made2?.data || made2;
          continue;
        }
        throw err;
      }
    }
    const q = made?.data || made;
    const leftOff = [!opts.withOwner && owner ? 'without you as its owner' : '', !opts.withNumber && number ? `without the quote number ${number}` : '', !opts.fullAddress ? 'with only the country for the address' : ''].filter(Boolean);
    const letterNote0 = opts.letterLevel ? ['', 'The cover letter went without its pictures, as ScalePad turned them away.', 'The cover letter went without its pictures or formatting, as ScalePad turned them away.',
      'The cover letter went as plain text, as ScalePad turned the formatting away.', 'The cover letter didn\'t go, as ScalePad turned it away: add it in Quoter.'][opts.letterLevel] : null;
    const letterNote = [letterNote0, leftOff.length ? `Quoter only took the quote ${leftOff.join(', ')} (it refused the rest): add ${leftOff.length > 1 ? 'those' : 'that'} in Quoter.` : ''].filter(Boolean).join(' ') || null;
    return { id: String(q.id ?? q.public_id), number: (opts.withNumber ? q.custom_number : null) || q.quote_number || (opts.withNumber ? number : null) || null, letterNote,
      blocksPlaced: Boolean(blocks && opts.withBlocks), blocksRefused: opts.blocksRefused || null };
  }
  const cid = await contactId(env, c, budget);
  const made = await call(env, '/quotes', { method: 'POST', budget, body: { contact_id: cid, template_id: templateId, name, currency_abbr: currency, ...(letter ? { cover_letter: letter } : {}) } });
  return { id: String(made.id), number: made.number || null };
}

// ---------- lines in sections (ScalePad) ----------

const GROUP_NAMES = { invoicing: 'Invoicing Terms', software: 'Software', hardware: 'Hardware', engineering: 'Site Visit', condor: 'Condor', general: 'Other Items' };
// The quote's lines by its parts, in order, each line as ScalePad takes it.
export function sectionGroups(all) {
  const out = [];
  for (const l of all) {
    const key = l.grp || 'general';
    let g = out.find((x) => x.key === key);
    if (!g) { g = { key, name: GROUP_NAMES[key] || key, lines: [] }; out.push(g); }
    g.lines.push({ name: String(l.name).slice(0, 255), description: l.description ? html(l.description) : null, category: l.category || 'General',
      code: l.part_number ? String(l.part_number).slice(0, 50) : null, sku: l.supplier_sku ? String(l.supplier_sku).slice(0, 50) : null,
      quantity: Number(l.quantity) || 0, unit_price: Number(l.unit_price) || 0, unit_cost: l.unit_cost != null ? Number(l.unit_cost) : null, recurring: Boolean(l.recurring) });
  }
  return out.filter((g) => g.lines.some((l) => l.quantity > 0)).map((g) => ({ ...g, lines: g.lines.filter((l) => l.quantity > 0) }));
}

// Puts the sections on the quote, then each section's lines (a list at a time), then checks every price and
// quantity on Quoter's copy and puts right any it didn't take. Where it got to is kept on pending, so it
// carries on over several calls. A field Quoter won't take is left off and the lines sent again; a
// description ScalePad turns away outright goes plainer.
const LINE_DROPPABLE = ['description', 'code', 'sku', 'unit_cost_decimal', 'recurring_interval', 'taxable'];
export async function sendSections(env, pending, budget, save) {
  const qid = encodeURIComponent(pending.quoterId);
  pending.notes ||= [];
  if (!pending.cats) {
    const cats = await categoryIds(env, budget);
    pending.cats = Object.fromEntries(cats);
    await save();
  }
  const catId = (name) => pending.cats[String(name || '').toLowerCase()] || pending.cats.general || pending.cats.maintenance || Object.values(pending.cats)[0] || null;
  if (!pending.sectionIds) {
    const names = pending.groups.map((g) => g.name);
    const r = await call(env, `/quotes/${qid}/sections`, { method: 'POST', budget, body: names.map((name) => ({ name })) });
    const secs = (r?.data || r)?.sections || [];
    pending.sectionIds = names.map((n, i) => String((secs.find((x) => String(x.name ?? '').toLowerCase() === n.toLowerCase()) || secs[secs.length - names.length + i] || {}).id || ''));
    if (pending.sectionIds.some((x) => !x)) throw Object.assign(new Error('Quoter made the sections but didn\'t say which is which.'), { status: 502 });
    pending.sent = pending.groups.map(() => 0);
    pending.drop ||= [];
    pending.descLevel ||= 0;
    await save();
  }
  for (let gi = 0; gi < pending.groups.length; gi++) {
    const g = pending.groups[gi];
    while (pending.sent[gi] < g.lines.length) {
      const batch = g.lines.slice(pending.sent[gi], pending.sent[gi] + 25);
      const body = batch.map((l) => Object.fromEntries(Object.entries({
        name: l.name, description: l.description ? (pending.descLevel ? plainer(l.description, pending.descLevel) || undefined : l.description) : undefined,
        category: catId(l.category) ? { id: catId(l.category) } : undefined, code: l.code || undefined, sku: l.sku || undefined,
        quantity_decimal: String(l.quantity), unit_price_decimal: l.unit_price.toFixed(2), unit_cost_decimal: l.unit_cost != null ? l.unit_cost.toFixed(2) : undefined,
        recurring_interval: l.recurring ? 'monthly' : undefined, taxable: true,
      }).filter(([k, v]) => v !== undefined && !pending.drop.includes(k))));
      try {
        await call(env, `/quotes/${qid}/sections/${encodeURIComponent(pending.sectionIds[gi])}/line-items`, { method: 'POST', budget, body });
        pending.sent[gi] += batch.length;
      } catch (err) {
        if (err.outOfCalls) throw err;
        // ScalePad can turn a list of lines away after putting them on; if they're on the quote, it carries on.
        if (await linesLanded(env, qid, pending.sectionIds[gi], g.lines.slice(0, pending.sent[gi] + batch.length).map((l) => l.name), budget)) {
          pending.sent[gi] += batch.length;
          await save();
          continue;
        }
        const m = String(err.message);
        const fields = [...m.matchAll(/line_items[\[/.]\d+[\]/.]+([a-z_]+)/gi)].map((x) => x[1]).concat(LINE_DROPPABLE.filter((f) => new RegExp(`\\b${f}\\b`).test(m)));
        const drop = [...new Set(fields)].filter((f) => LINE_DROPPABLE.includes(f) && !pending.drop.includes(f));
        if (drop.length) { pending.drop.push(...drop); pending.notes.push(`Quoter wouldn't take ${drop.join(', ').replace(/_decimal|_/g, ' ').trim()} on the lines, so they went without (${m.slice(0, 140)}).`); }
        else if (err.upstream === 403 && batch.some((l) => l.recurring) && !pending.drop.includes('recurring_interval')) { pending.drop.push('recurring_interval'); pending.notes.push('ScalePad turned the monthly lines away as monthly, so they went on as one-off lines: set them to monthly in Quoter.'); }
        else if (err.upstream === 403 && batch.some((l) => l.description) && pending.descLevel < 4) { pending.descLevel += 1; if (pending.descLevel === 1) pending.notes.push('ScalePad turned the line descriptions away as they were, so they went plainer.'); }
        else throw err;
      }
      await save();
    }
  }
  // Each price and quantity checked on Quoter's copy, and put right where it differs.
  if (!pending.patches) {
    const intended = pending.groups.flatMap((g) => g.lines.map((l) => ({ name: l.name, quantity: l.quantity, unit_price: l.unit_price, description: !pending.descLevel && !pending.drop.includes('description') ? l.description : null })));
    const found = await pricePatches(env, pending.quoterId, intended, budget);
    pending.patches = [...found];
    if (!found.found) pending.notes.push(`Quoter's copy of the quote showed no lines to check the prices against (it held: ${found.keys || 'nothing'}).`);
    await save();
  }
  while (pending.patches.length) {
    const pt = pending.patches[0];
    await call(env, `/quotes/${qid}/sections/${encodeURIComponent(pt.section)}/line-items/${encodeURIComponent(pt.line)}`, { method: 'PATCH', budget, body: pt.body })
      .catch((err) => { if (err.outOfCalls) throw err; pending.notes.push(`A price didn't go on (${pt.body.unit_price_decimal || ''}): ${String(err.message).slice(0, 140)}`); });
    pending.patches.shift();
    await save();
  }
  pending.done = pending.lines.length;
}

// Whether a section on Quoter's copy of the quote holds every one of these line names (as many times as listed).
async function linesLanded(env, qid, sectionId, names, budget) {
  try {
    const q = await call(env, `/quotes/${qid}`, { budget });
    let found = null;
    const walk = (x, depth = 0) => {
      if (found || !x || typeof x !== 'object' || depth > 12) return;
      if (Array.isArray(x)) { x.forEach((y) => walk(y, depth + 1)); return; }
      if (String(x.id) === String(sectionId) && Array.isArray(x.line_items ?? x.lineItems)) { found = x.line_items ?? x.lineItems; return; }
      Object.values(x).forEach((v) => walk(v, depth + 1));
    };
    walk(q?.data || q);
    if (!found) return false;
    const have = found.map((l) => String(l.name ?? l.title ?? '').trim().toLowerCase());
    for (const n of names) {
      const i = have.indexOf(String(n).slice(0, 100).trim().toLowerCase());
      if (i < 0) return false;
      have.splice(i, 1);
    }
    return true;
  } catch (err) { if (err.outOfCalls) throw err; return false; }
}

// What needs putting right on a quote made through ScalePad: each line found by name, in order, and its
// price or quantity where it isn't what was sent.
export async function pricePatches(env, quoterId, intended, budget) {
  const q = await call(env, `/quotes/${encodeURIComponent(quoterId)}`, { budget });
  // Every line on the quote, wherever it sits (sections, bundles), with the section it belongs to.
  const lines = [];
  // The whole reply is searched, as a draft's reply can hold more than one revision: a line is anything with
  // a name, a quantity and an id; its section is the nearest thing above it holding line items.
  const walk = (x, sectionId, depth = 0) => {
    if (!x || typeof x !== 'object' || depth > 12) return;
    if (Array.isArray(x)) { x.forEach((y) => walk(y, sectionId, depth + 1)); return; }
    const isLine = (x.name || x.title) && (x.quantity_decimal !== undefined || x.quantity !== undefined || x.qty !== undefined);
    if (isLine && x.id) lines.push({ ...x, sectionId });
    const sec = !isLine && x.id && Array.isArray(x.line_items ?? x.lineItems) ? String(x.id) : sectionId;
    for (const [k, v] of Object.entries(x)) if (v && typeof v === 'object' && !['totals', 'category', 'manufacturer', 'supplier', 'owner', 'client', 'contacts', 'billing_address', 'shipping_address', 'cover_page', 'content_blocks', 'custom_fields'].includes(k)) walk(v, sec, depth + 1);
  };
  const root = q?.data || q;
  walk(root, null);
  const seen = new Set();
  for (let i = lines.length - 1; i >= 0; i--) { if (seen.has(lines[i].id)) lines.splice(i, 1); else seen.add(lines[i].id); }
  const num = (v) => (v == null || v === '' ? null : typeof v === 'object' ? num(v.amount ?? v.value ?? v.decimal) : Number(v));
  const priceOf = (x) => num(x.unit_price_decimal ?? x.unit_price ?? x.price_decimal ?? x.price ?? x.unit_price_amount);
  const qtyOf = (x) => num(x.quantity_decimal ?? x.quantity ?? x.qty);
  const used = new Set();
  const out = [];
  for (const l of intended) {
    const x = lines.find((y) => !used.has(y.id) && String(y.name ?? y.title ?? '').trim().toLowerCase() === String(l.name).slice(0, 100).trim().toLowerCase());
    if (!x || !x.sectionId) continue;
    used.add(x.id);
    const price = priceOf(x), qty = qtyOf(x), want = Number(l.unit_price || 0);
    const body = {};
    if (price == null ? want > 0 : Math.abs(price - want) > 0.005) body.unit_price_decimal = want.toFixed(2);
    if (qty != null && Math.abs(qty - Number(l.quantity)) > 0.0001) body.quantity_decimal = String(l.quantity);
    // Quoter can put the item list's own description on a line it recognises, so the hub's (tidied) one goes on again.
    if (l.description && String(x.description || '') !== String(l.description)) body.description = l.description;
    if (Object.keys(body).length) out.push({ section: x.sectionId, line: String(x.id), body });
  }
  // Nothing found to check is worth knowing about.
  out.found = lines.length;
  out.keys = Object.keys(root || {}).slice(0, 12).join(', ');
  return out;
}

// An item list description, sized for a quote: pictures no wider than half the page, and headings as
// bold text rather than headings, so they sit with the line's own text.
export function tidyDescription(html) {
  return String(html || '')
    .replace(/<img\b([^>]*?)\s*\/?>/gi, (m, attrs) => `<img${attrs.replace(/\s(width|height|style)="[^"]*"/gi, '')} width="320" style="width:320px;max-width:50%;height:auto;">`)
    .replace(/<h[1-6]\b[^>]*>/gi, '<p><strong>').replace(/<\/h[1-6]>/gi, '</strong></p>');
}

// Starts the quote in Quoter, or carries on one already started, until every line is on it.
// all: the quote's lines in order, from quoteplan.js; lines: its stored lines, for new items.
export async function build(env, viewer, { quote, all, lines, country, templateTitle, origin = '' }) {
  const s = await settings(env);
  if (!s.enabled || !configured(env)) throw refuse('Building quotes in Quoter isn\'t switched on yet.');
  const budget = { left: CALLS_PER_RUN };
  let pending = null;
  try { pending = quote.quoter_pending ? JSON.parse(quote.quoter_pending) : null; } catch { pending = null; }
  const save = (fields) => env.DB.prepare(`UPDATE quotes SET ${Object.keys(fields).map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(...Object.values(fields), new Date().toISOString(), quote.id).run();
  try {
    if (!pending) {
      const c = quote.contact ? JSON.parse(quote.contact) : null;
      if (!c?.email || !c?.firstName) throw refuse('Add the customer contact\'s first name and email first.');
      const tpl = findTemplate(await templates(env), templateTitle, country);
      if (!tpl) throw refuse(`There's no Quoter template called "${templateTitle}". Check the templates in the quote settings.`);
      // New items for Quoter's item list go there first (pound prices only: the API takes one price).
      const newItems = lines.filter((l) => l.add_to_catalogue && !l.item_id && country === 'uk');
      const letter = businessCase(s.businessCase[templateTitle], quote.business_case || quote.description,
        { deliveryProcess: s.deliveryProcess, imageUrl: s.deliveryImage || (origin ? `${origin}${DELIVERY_IMAGE_PATH}` : '') });
      // Through ScalePad the Business Case is the quote's content block, not its cover page, so it goes on once the quote's made.
      // Through ScalePad the Business Case goes on with the quote, as its introductory content block: the
      // template's terms and other closing blocks are kept, which changing the blocks afterwards can't do.
      const caseBlock = viaScalePad(env) && letter ? businessCase(s.businessCase[templateTitle], quote.business_case || quote.description,
        { deliveryProcess: s.deliveryProcess && Boolean(s.deliveryImage || DELIVERY_IMAGE_QUOTER), imageUrl: s.deliveryProcess ? (s.deliveryImage || DELIVERY_IMAGE_QUOTER) : '' }) : null;
      const made = await createQuote(env, { contact: c, templateId: tpl.id, templateName: tpl.title, name: quote.title, currency: country === 'sa' ? 'ZAR' : 'GBP', letter: viaScalePad(env) ? null : letter, number: quote.quote_key || null, country, owner: viewer.email || null,
        blocks: caseBlock ? { introductory: [{ name: 'Business Case', html: caseBlock }] } : null }, budget);
      pending = { quoterId: String(made.id), number: made.number || null, newItems: newItems.map((l) => l.id), lines: all.map((l) => lineBody(String(made.id), l)), done: 0, notes: made.letterNote ? [made.letterNote] : [],
        caseToDo: viaScalePad(env) && Boolean(letter) && !made.blocksPlaced, template: templateTitle };
      if (made.blocksRefused) pending.notes.push(`Quoter wouldn't take the Business Case with the quote (${made.blocksRefused}), so it's tried again now the quote's made.`);
      const dropped = droppedPictures(budget);
      if (dropped) pending.notes.push(`The Business Case went on without its picture: ScalePad's filter turned away every version with the picture in (${dropped}), whichever address it has. The rest of it is there.`);
      // Through ScalePad the lines go in a section for each part of the quote (Software, Hardware, Site visit and so on).
      if (viaScalePad(env)) pending.groups = sectionGroups(all);
      await save({ quoter_id: pending.quoterId, quoter_number: pending.number, quoter_pending: JSON.stringify(pending), quoter_error: null });
    }
    // The Business Case goes where the template's own is, in the cover letter, with the Delivery Process picture as
    // Quoter has it. If Quoter won't take the cover letter, it goes on as a content block instead.
    if (pending.caseToDo) {
      const s2 = await settings(env);
      const imageUrl = s2.deliveryProcess ? (s2.deliveryImage || DELIVERY_IMAGE_QUOTER) : '';
      const letter2 = businessCase(s2.businessCase[pending.template], quote.business_case || quote.description, { deliveryProcess: s2.deliveryProcess && Boolean(imageUrl), imageUrl });
      let placed = false;
      const reasons = [];
      for (let level = 0; level <= 2 && !placed; level++) {
        try {
          await call(env, `/quotes/${encodeURIComponent(pending.quoterId)}`, { method: 'PATCH', budget, body: { cover_page: { content: level ? plainer(letter2, level) : letter2 } } });
          placed = true;
          if (level) pending.notes.push(`The Business Case went in ${level === 1 ? 'without its picture' : 'without its formatting'}, as ScalePad turned it away as it was.`);
        } catch (err) { if (err.outOfCalls) throw err; reasons.push(String(err.message).slice(0, 140)); if (err.upstream !== 403) break; }
      }
      if (!placed) {
        const r = await putContentBlock(env, pending.quoterId, { name: 'Business Case', html: letter2, match: /business case/i }, budget);
        pending.notes.push(r.ok ? `Quoter wouldn't take the Business Case in the template's cover letter (${reasons.slice(-1)[0] || 'refused'}), so it's in a content block after it: clear the template's cover letter in Quoter so it isn't there twice.` : r.note);
      }
      pending.caseToDo = false;
      await save({ quoter_pending: JSON.stringify(pending) });
    }
    while (pending.newItems.length) {
      const id = pending.newItems[0];
      const l = lines.find((x) => x.id === id);
      if (l) {
        const item = await call(env, '/items', { method: 'POST', budget, body: viaScalePad(env) ? {
          name: l.name, category: l.category || 'Hardware', pricing_scheme: 'per_unit', ...(l.part_number ? { code: l.part_number } : {}), ...(l.manufacturer ? { manufacturer: l.manufacturer } : {}),
          ...(l.supplier ? { supplier: l.supplier } : {}), ...(l.supplier_sku ? { sku: l.supplier_sku } : {}), ...(l.description ? { description: html(l.description) } : {}),
          ...(l.unit_price != null ? { price_decimal: String(Number(l.unit_price)) } : {}), ...(l.unit_cost != null ? { cost_decimal: String(Number(l.unit_cost)), cost_type: 'amount' } : {}),
          taxable: l.taxable !== 0,
        } : {
          name: l.name, category: l.category || 'Hardware', ...(l.part_number ? { code: l.part_number } : {}), ...(l.manufacturer ? { manufacturer: l.manufacturer } : {}),
          ...(l.supplier ? { supplier: l.supplier } : {}), ...(l.supplier_sku ? { sku: l.supplier_sku } : {}), ...(l.description ? { description: html(l.description) } : {}),
          ...(l.unit_price != null ? { price_decimal: Number(l.unit_price) } : {}), ...(l.unit_cost != null ? { cost_decimal: Number(l.unit_cost) } : {}),
          taxable: l.taxable !== 0,
        } }).catch((err) => { if (err.outOfCalls) throw err; (pending.notes ||= []).push(`${l.name} didn't go into Quoter's item list (${String(err.message).slice(0, 120)}); it's on the quote all the same.`); return null; });
        if (item) await env.DB.prepare('UPDATE quote_lines SET item_id = ?, add_to_catalogue = 0 WHERE id = ?').bind(String((item?.data || item).id), id).run();
      }
      pending.newItems.shift();
      await save({ quoter_pending: JSON.stringify(pending) });
    }
    if (viaScalePad(env) && pending.groups) await sendSections(env, pending, budget, () => save({ quoter_pending: JSON.stringify(pending) }));
    else {
      while (pending.done < pending.lines.length) {
        const body = pending.lines[pending.done];
        try { await call(env, '/line_items', { method: 'POST', budget, body }); }
        catch (err) {
          // Turned away outright: the description is sent plainer, and the line goes on without it at worst.
          if (!refusedOutright(err) || !body.description) throw err;
          let sent = false;
          for (let level = 1; level <= 4 && !sent; level++) {
            const d = plainer(body.description, level);
            try { await call(env, '/line_items', { method: 'POST', budget, body: { ...body, ...(d ? { description: d } : { description: undefined }) } }); sent = true; }
            catch (e2) { if (!refusedOutright(e2)) throw e2; }
          }
          if (!sent) throw err;
          (pending.notes ||= []).push(`${body.name}: its description was made plainer, as ScalePad turned it away.`);
        }
        pending.done += 1;
        if (pending.done % 5 === 0) await save({ quoter_pending: JSON.stringify(pending) });
      }
      // Through ScalePad, each line's price and quantity is checked on the quote and put right where Quoter didn't take it.
      if (viaScalePad(env)) {
        if (!pending.patches) { pending.patches = await pricePatches(env, pending.quoterId, pending.lines.map((l) => ({ name: l.name, quantity: l.quantity, unit_price: l.unit_price })), budget); await save({ quoter_pending: JSON.stringify(pending) }); }
        while (pending.patches.length) {
          const pt = pending.patches[0];
          await call(env, `/quotes/${encodeURIComponent(pending.quoterId)}/sections/${encodeURIComponent(pt.section)}/line-items/${encodeURIComponent(pt.line)}`, { method: 'PATCH', budget, body: pt.body })
            .catch((err) => { if (err.outOfCalls) throw err; console.warn('Price not put right in Quoter:', err.message); });
          pending.patches.shift();
          await save({ quoter_pending: JSON.stringify(pending) });
        }
      }
    }
    await save({ quoter_pending: null, quoter_built_at: new Date().toISOString(), quoter_built_by: viewer.email || null, quoter_error: pending.notes?.length ? pending.notes.join(' ').slice(0, 500) : null });
    return { done: true, quoterId: pending.quoterId, number: pending.number, notes: pending.notes || [] };
  } catch (err) {
    if (err.outOfCalls && pending) {
      await save({ quoter_pending: JSON.stringify(pending) });
      const sent = pending.sent ? pending.sent.reduce((a, b) => a + b, 0) : pending.done;
      const of = pending.groups ? pending.groups.reduce((t, g) => t + g.lines.length, 0) : pending.lines.length;
      return { done: false, quoterId: pending.quoterId, progress: { done: sent, of } };
    }
    if (pending) await save({ quoter_pending: JSON.stringify(pending), quoter_error: err.message.slice(0, 500) });
    else await save({ quoter_error: err.message.slice(0, 500) });
    throw err;
  }
}

export const today = () => londonDate();
