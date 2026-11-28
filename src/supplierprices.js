// Today's price for a part from its supplier's own website, against the cost in Quoter's item list.
//
// Each supplier has a search address with {part} where the part number goes (in the quote settings),
// and any part can be given its exact product page instead. The page is read for a price the way
// shops publish it for search engines (structured product data), then from price tags, then from the
// first price after the part number in the page. Sites that need a login for trade prices, that build
// their prices in the browser, or that turn away automated visits can't be read; the quote says so.
// Results are kept, so the quote shows the last price found and when.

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

const VAT = 1.2;
const PER_RUN = 20;   // pages read in one go, well inside the Worker's 50 calls out
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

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

const money = (v) => { const x = Number(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(x) && x > 0 ? x : null; };
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// The price on a page, preferring one tied to the part number.
export function readPrice(html, part) {
  const want = norm(part);
  const found = [];
  // 1. Structured product data.
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { o.forEach(walk); return; }
      const types = [].concat(o['@type'] || []).map(String);
      if (types.includes('Product') || o.offers) {
        const ids = [o.sku, o.mpn, o.productID, o.gtin13, o.name].map(norm);
        const offers = [].concat(o.offers || []).flatMap((x) => (x?.offers ? [].concat(x.offers) : [x]));
        for (const of of offers) {
          const price = money(of?.price ?? of?.lowPrice ?? of?.priceSpecification?.price);
          if (price) found.push({ price, currency: of.priceCurrency || of.priceSpecification?.priceCurrency || null, match: Boolean(want && ids.some((i) => i && (i.includes(want) || want.includes(i)) && i.length >= 3)),
            incVat: of.priceSpecification?.valueAddedTaxIncluded ?? null, how: 'product data' });
        }
      }
      for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v);
    };
    walk(data);
  }
  const best = found.find((f) => f.match) || (found.length === 1 ? found[0] : null);
  if (best) return best;
  // 2. Price tags.
  const meta = html.match(/<meta[^>]+(?:property|name|itemprop)=["'](?:product:price:amount|og:price:amount|price)["'][^>]*content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["'](?:product:price:amount|og:price:amount|price)["']/i)
    || html.match(/itemprop=["']price["'][^>]*content=["']([^"']+)["']/i);
  if (meta && money(meta[1])) return { price: money(meta[1]), currency: (html.match(/(?:product:price:currency|og:price:currency|priceCurrency)["'][^>]*content=["']([A-Z]{3})/i) || [])[1] || null, match: false, incVat: null, how: 'price tag' };
  // 3. The first pound price after the part number.
  if (want) {
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&pound;|&#163;/g, '£').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const at = norm(text).indexOf(want);
    if (at >= 0) {
      // Find roughly the same place in the spaced text.
      let i = 0, k = 0; while (i < text.length && k < at) { if (/[A-Za-z0-9]/.test(text[i])) k++; i++; }
      const near = text.slice(i, i + 1500).match(/£\s?([0-9][0-9,]*\.?[0-9]{0,2})/);
      if (near && money(near[1])) return { price: money(near[1]), currency: 'GBP', match: true, incVat: null, how: 'page text' };
    }
  }
  if (found.length) return { ...found[0], how: `${found[0].how}, not tied to the part` };
  return null;
}

async function fetchPage(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-GB,en;q=0.9' }, redirect: 'follow' });
  if (r.status === 403 || r.status === 429 || r.status === 503) return { blocked: r.status };
  if (!r.ok) return { error: r.status };
  return { html: (await r.text()).slice(0, 3_000_000), url: r.url || url };
}

// Check the lines' parts. Returns what was found for each, and keeps it.
export async function check(env, { lines, sites, pages = new Map(), limit = PER_RUN }) {
  const now = new Date().toISOString();
  const out = {};
  let read = 0, left = 0;
  for (const l of lines) {
    const part = l.supplier_sku || l.part_number;
    const key = norm(l.part_number || l.supplier_sku || l.name);
    if (!key) continue;
    const page = pages.get(key) || null;
    const site = siteFor(sites, l.supplier);
    if (!page && (!site || !part)) { out[l.id] = { status: 'no-site', supplier: l.supplier || null }; continue; }
    if (read >= limit) { left++; continue; }
    read++;
    const url = page || site.url.replace('{part}', encodeURIComponent(String(part).split(/[|,]/)[0].trim()));
    let res;
    try {
      const got = await fetchPage(url);
      if (got.blocked) res = { status: 'blocked', detail: `${site?.name || 'The site'} turned the hub away (${got.blocked})` };
      else if (got.error) res = { status: 'failed', detail: `The page answered ${got.error}` };
      else {
        const p = readPrice(got.html, part || l.name);
        if (!p) res = { status: 'no-price', detail: 'No price on the page: it may need a login or be built in the browser' };
        else {
          const inc = p.incVat ?? (page ? false : site?.incVat ?? false);
          const price = p.currency && p.currency !== 'GBP' ? null : inc ? p.price / VAT : p.price;
          res = price == null ? { status: 'no-price', detail: `The price is in ${p.currency}` } : { status: 'found', price, how: p.how, matched: p.match };
        }
        res.url = got.url;
      }
    } catch (err) { res = { status: 'failed', detail: err.message }; }
    res.url ||= url;
    res.supplier = site?.name || l.supplier || null;
    out[l.id] = { ...res, checkedAt: now };
    await env.DB.prepare(`INSERT INTO supplier_prices (part_key, supplier, status, price, detail, how, url, checked_at, found_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(part_key) DO UPDATE SET supplier = excluded.supplier, status = excluded.status, price = COALESCE(excluded.price, supplier_prices.price),
        detail = excluded.detail, how = excluded.how, url = excluded.url, checked_at = excluded.checked_at, found_at = COALESCE(excluded.found_at, supplier_prices.found_at)`)
      .bind(key, res.supplier, res.status, res.status === 'found' ? res.price : null, res.detail || null, res.how || null, res.url, now, res.status === 'found' ? now : null)
      .run().catch((err) => console.warn('Supplier price not kept:', err.message));
  }
  return { results: out, read, left };
}

// The last check of each line's part, and its product page if one was given.
export async function known(env, lines) {
  const keys = [...new Set(lines.map((l) => norm(l.part_number || l.supplier_sku || l.name)).filter(Boolean))];
  const prices = new Map(), pages = new Map();
  for (let i = 0; i < keys.length; i += 40) {
    const part = keys.slice(i, i + 40);
    const q = part.map(() => '?').join(', ');
    const { results: p } = await env.DB.prepare(`SELECT * FROM supplier_prices WHERE part_key IN (${q})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of p) prices.set(r.part_key, r);
    const { results: g } = await env.DB.prepare(`SELECT * FROM supplier_pages WHERE part_key IN (${q})`).bind(...part).all().catch(() => ({ results: [] }));
    for (const r of g) pages.set(r.part_key, r.url);
  }
  return { prices, pages, keyOf: (l) => norm(l.part_number || l.supplier_sku || l.name) };
}
