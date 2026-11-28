// Driving miles from a Promtek office to a customer's site, for a site visit's travel.
// UK postcodes are placed with postcodes.io; other addresses with OpenStreetMap's Nominatim.
// The road distance comes from the public OSRM router. If routing isn't reachable, the
// straight-line distance plus a quarter stands in, and the quote page says it's approximate.
// At most four calls out a lookup; the office's place is kept for a month.
import { getState, setState } from './sync.js';

const UA = 'Promtek Hub (quotes)';
const POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
const MILE = 1609.344;

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': UA } });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
}

export async function place(address) {
  const text = String(address || '').trim();
  if (!text) throw new Error('Give the site address first.');
  const pc = text.match(POSTCODE);
  if (pc) {
    try {
      const d = await getJson(`https://api.postcodes.io/postcodes/${encodeURIComponent(`${pc[1]}${pc[2]}`.toUpperCase())}`);
      if (d?.result?.latitude != null) return { lat: d.result.latitude, lon: d.result.longitude };
    } catch { /* try the whole address */ }
  }
  const hits = await getJson(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(text.slice(0, 250))}`);
  if (!hits?.[0]) throw new Error('That address couldn\'t be found on the map. Check it, or type the miles in.');
  return { lat: Number(hits[0].lat), lon: Number(hits[0].lon) };
}

export function straightMiles(a, b) {
  const rad = (x) => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return (2 * 6371008.8 * Math.asin(Math.sqrt(h))) / MILE;
}

async function origin(env, country, address) {
  const key = `miles_origin_${country}`;
  try {
    const c = JSON.parse((await getState(env, key)) || 'null');
    if (c?.address === address && c.at > Date.now() - 30 * 86400_000) return c.place;
  } catch { /* look it up */ }
  const p = await place(address);
  await setState(env, key, JSON.stringify({ address, place: p, at: Date.now() }));
  return p;
}

// { miles, how: 'road' | 'straight' } one way.
export async function milesTo(env, { from, country = 'uk', to }) {
  if (!from) throw new Error(country === 'sa' ? 'The Africa office\'s address isn\'t in the quote settings yet, so type the miles in.' : 'The office address isn\'t in the quote settings yet.');
  const a = await origin(env, country, from);
  const b = await place(to);
  try {
    const r = await getJson(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`);
    const m = r?.routes?.[0]?.distance;
    if (m > 0) return { miles: m / MILE, how: 'road' };
  } catch { /* fall back */ }
  return { miles: straightMiles(a, b) * 1.25, how: 'straight' };
}
