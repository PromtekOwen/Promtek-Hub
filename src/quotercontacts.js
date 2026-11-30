// Quoter's contacts, kept in the hub so the quote builder can offer the people a customer's quotes have
// gone to before, and fill in their details. Read from ScalePad once a day, a few pages a run, newest
// first; a contact that hasn't changed isn't written again.

import { getState, setState } from './sync.js';

const STATE = 'quoter_contacts_sync';
const EVERY = 24 * 3600_000;
const PAGE = 90;

// An organisation's name as a key: lower case, without punctuation or words like Ltd, PLC and Group, so
// "Akzo Nobel Group Paint" and "AkzoNobel" and "Akzo Nobel Ltd" sit near each other.
const NOISE = new Set(['ltd', 'limited', 'plc', 'group', 'inc', 'llc', 'co', 'company', 'the', 'uk', 'pty', 'gmbh', 'bv', 'sa', 'and']);
export function orgKey(name) {
  return String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w && !NOISE.has(w)).join(' ').trim();
}

export async function pullContacts(env, { calls = 4, force = false } = {}) {
  const Q = await import('./quoter.js');
  const SP = await import('./scalepad.js');
  const st = JSON.parse((await getState(env, STATE)) || '{}');
  if (!st.running && !force && st.lastFull && Date.now() - Date.parse(st.lastFull) < EVERY) return { skipped: true };
  if (!st.running) Object.assign(st, { running: true, cursor: null, read: 0, written: 0, started: new Date().toISOString() });
  const budget = { left: calls };
  const now = new Date().toISOString();
  try {
    while (budget.left > 0) {
      const r = await Q.call(env, `/contacts?page_size=${PAGE}${st.cursor ? `&cursor=${encodeURIComponent(st.cursor)}` : ''}`, { budget });
      const { rows, next } = SP.page(r);
      const ids = rows.map((c) => String(c.id || '')).filter(Boolean);
      const had = ids.length ? new Map(((await env.DB.prepare(`SELECT id, quoter_updated_at FROM quoter_contacts WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results || []).map((x) => [x.id, x.quoter_updated_at])) : new Map();
      const writes = [];
      for (const c of rows) {
        const id = String(c.id || '');
        const email = String(c.billing_email || '').trim().toLowerCase();
        if (!id || !email) continue;
        const updated = String(c.record_updated_at || '');
        if (had.has(id) && had.get(id) === updated) continue;
        const a = c.billing_address || {};
        const org = c.billing_organization || c.client?.name || '';
        writes.push(env.DB.prepare(`INSERT INTO quoter_contacts (id, email, first_name, last_name, organization, org_key, work_phone, mobile_phone, address1, address2, city, postcode, country, quoter_updated_at, seen_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET email = excluded.email, first_name = excluded.first_name, last_name = excluded.last_name,
          organization = excluded.organization, org_key = excluded.org_key, work_phone = excluded.work_phone, mobile_phone = excluded.mobile_phone, address1 = excluded.address1, address2 = excluded.address2,
          city = excluded.city, postcode = excluded.postcode, country = excluded.country, quoter_updated_at = excluded.quoter_updated_at, seen_at = excluded.seen_at`)
          .bind(id, email, c.billing_first_name || '', c.billing_last_name || '', org, orgKey(org), c.billing_work_phone || '', c.billing_mobile_phone || '',
            a.address_line_1 || '', [a.address_line_2, a.address_line_3].filter(Boolean).join(', '), a.city || '', a.postal_code || '', a.country_code || '', updated, now));
      }
      if (writes.length) await env.DB.batch(writes);
      st.read += rows.length; st.written += writes.length;
      st.cursor = next || null;
      if (!next || !rows.length) { st.running = false; st.lastFull = now; st.cursor = null; break; }
    }
  } catch (err) {
    if (!err.outOfCalls) { st.error = String(err.message).slice(0, 200); st.running = false; st.lastFull = now; }
  }
  await setState(env, STATE, JSON.stringify(st));
  return { read: st.read, written: st.written, running: st.running };
}

// The contacts Quoter has for a customer, by its name: the same organisation, or one whose name starts
// with the other's ("Akzo Nobel" and "Akzo Nobel Paints").
export async function forCustomer(env, customer) {
  const key = orgKey(customer);
  if (key.length < 3) return [];
  // The customer's name, and each shorter start of it ("akzo nobel paint", "akzo nobel"), for an organisation named more briefly.
  const words = key.split(' ');
  // (two words at least, so "Other Customer" doesn't match "Other Ltd").
  const starts = [key, ...words.map((_, i) => words.slice(0, words.length - i)).filter((w) => w.length >= 2 && w.length < words.length).map((w) => w.join(' '))];
  const { results } = await env.DB.prepare(`SELECT * FROM quoter_contacts WHERE org_key IN (${starts.map(() => '?').join(',')}) OR org_key LIKE ?
      ORDER BY (org_key = ?) DESC, quoter_updated_at DESC LIMIT 25`).bind(...starts, `${key} %`, key).all().catch(() => ({ results: [] }));
  return results.map((c) => ({
    firstName: c.first_name || '', lastName: c.last_name || '', email: c.email, phone: c.work_phone || c.mobile_phone || '', mobile: c.mobile_phone || '', title: '',
    organization: c.organization || customer, address: c.address1 || '', address2: c.address2 || '', city: c.city || '', postcode: c.postcode || '', country: c.country || '',
    from: 'Quoter',
  }));
}
