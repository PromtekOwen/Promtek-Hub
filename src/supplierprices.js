// Price checks: each part's cost is checked against its supplier's page at least once a month
// before a quote with it goes to Quoter. The page opens in the person's own browser (suppliers'
// sites turn away the hub itself), from the part's own link if it has one, or the supplier's search.

export const SUPPLIER_SITES = `RS Components | https://uk.rs-online.com/web/c/?searchTerm={part} | ex VAT
Radwell | https://www.radwell.co.uk/en-GB/Search/?q={part} | ex VAT
Routeco | https://www.routeco.com/en-gb/search?q={part} | ex VAT
CPC | https://cpc.farnell.com/search?st={part} | ex VAT
ebuyer | https://www.ebuyer.com/search?q={part} | inc VAT
Laptops Direct | https://www.laptopsdirect.co.uk/ct/search?q={part} | inc VAT
Broadberry | https://www.broadberry.co.uk/search?q={part} | ex VAT
Barcode Warehouse | https://www.barcodewarehouse.co.uk/search?q={part} | ex VAT
Comms Express | https://www.comms-express.com/search/?q={part} | ex VAT
Broadband Buyer | https://www.broadbandbuyer.com/search/?q={part} | ex VAT
Scales and Balances | https://www.scalesandbalances.co.uk/search?q={part} | ex VAT`;

export const CHECK_MONTHS = 1;

// "Name | search address | ex VAT" lines.
export function parseSites(text) {
  return String(text || '').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter(([n, u]) => n && /^https?:\/\/\S+$/i.test(u || ''))
    .map(([name, url, vat = 'ex VAT']) => ({ name, url, incVat: /inc/i.test(vat) }));
}

const words = (s) => String(s || '').toLowerCase().replace(/\b(ltd|limited|plc|uk|international|corporation|the|com|co)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
export function siteFor(sites, supplier) {
  const w = words(supplier);
  if (!w) return null;
  return sites.find((s) => { const n = words(s.name); return n && (w.includes(n) || n.includes(w.split(' ')[0])); }) || null;
}

export const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// A line's (or item's) part: its part number, supplier code or name.
export const keyOf = (l) => norm(l.part_number || l.code || l.supplier_sku || l.name);

// Where to check a part: its own page, or its supplier's search for its code.
export function linkFor(l, sites, pages) {
  const page = pages.get(keyOf(l));
  if (page) return { url: page, kind: 'page' };
  const site = siteFor(sites, l.supplier);
  const part = String(l.supplier_sku || l.part_number || l.code || '').split(/[|,]/)[0].trim();
  if (site && part) return { url: site.url.replace('{part}', encodeURIComponent(part)), kind: 'search', site: site.name, incVat: site.incVat };
  return null;
}

// Due when never checked, or last checked more than a month ago.
export function isDue(checkedAt, today = new Date()) {
  if (!checkedAt) return true;
  const limit = new Date(today); limit.setUTCMonth(limit.getUTCMonth() - CHECK_MONTHS);
  return new Date(checkedAt) < limit;
}

// Which lines need their price checking: bought-in parts.
export const needsCheck = (l) => l.stored !== false && (l.grp === 'hardware' || (l.grp === 'general' && Boolean(l.supplier)));

export async function known(env, lines) {
  const keys = [...new Set(lines.map(keyOf).filter(Boolean))];
  const checks = new Map(), pages = new Map();
  for (let i = 0; i < keys.length; i += 40) {
    const part = keys.slice(i, i + 40);
    const q = part.map(() => '?').join(', ');
    const { results: c } = await env.DB.prepare(`SELECT * FROM price_checks WHERE part_key IN (${q})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of c) checks.set(r.part_key, r);
    const { results: g } = await env.DB.prepare(`SELECT * FROM supplier_pages WHERE part_key IN (${q})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of g) pages.set(r.part_key, r.url);
  }
  return { checks, pages };
}

export async function recordCheck(env, l, { by = null, cost = null } = {}) {
  const key = keyOf(l);
  if (!key) return;
  await env.DB.prepare('INSERT INTO price_checks (part_key, checked_at, checked_by, cost) VALUES (?, ?, ?, ?) ON CONFLICT(part_key) DO UPDATE SET checked_at = excluded.checked_at, checked_by = excluded.checked_by, cost = excluded.cost')
    .bind(key, new Date().toISOString(), by, cost).run().catch((err) => console.warn('Price check not kept:', err.message));
}

export async function setPage(env, key, url, by = null) {
  const u = String(url || '').trim();
  if (u && !/^https?:\/\/\S+$/i.test(u)) throw new Error('Paste the page\'s full address, starting https://');
  if (u) await env.DB.prepare('INSERT INTO supplier_pages (part_key, url, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(part_key) DO UPDATE SET url = excluded.url, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
    .bind(key, u.slice(0, 600), by, new Date().toISOString()).run();
  else await env.DB.prepare('DELETE FROM supplier_pages WHERE part_key = ?').bind(key).run();
}

// Whether a page is there at all. A site that turns the hub away may still be fine in a browser, so only
// "not found" counts.
export async function pageStatus(url) {
  try {
    const r = await fetch(url, { method: 'GET', redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (Promtek Hub link check)', accept: 'text/html' } });
    return { notFound: r.status === 404 || r.status === 410, status: r.status };
  } catch { return { notFound: false, status: null }; }
}
