// Condor customers: each site running Condor, the version it's on (and the versions it's been on), how
// it's hosted, the Condor products it has (its tier and add-ons) and what it pays a month; and every other
// customer in the hub, with how likely they are to take Condor up (Not approached, Interested, Quoted…).
// Everyone can see them and make a customer's Condor Products document; the Condor team (whoever has the
// full Condor tile) keeps them. Prices are only shown to the Condor team, management and admins.
import { getState, setState, londonDate } from './sync.js';
import { canTile } from './permissions.js';
import * as Audit from './audit.js';
import { MARKS, HOSTING, STATUS_IDS, products } from '../public/condor-products.js';
import { orgKey } from './quotercontacts.js';

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
export const canEdit = (viewer) => canTile(viewer, 'condor');
export const canSeePrices = (viewer) => Boolean(viewer?.isAdmin || canTile(viewer, 'condor') || (viewer?.groups || []).includes('management'));
// The product range as the Condor team keep it with the document.
export async function range(env) {
  const D = await import('./condor-doc.js');
  return products(await D.productsConfig(env));
}
const mustEdit = (viewer) => { if (!canEdit(viewer)) throw refuse('Only the Condor team can change this.', 403); };

// The versions, oldest first: the yearly ones, then the named releases.
export const DEFAULT_VERSIONS = ['2018', '2019', '2020', '2021', '2022', '2023', '2024', 'ATLAS', 'BLANC', 'CASCADE', 'DOOM', 'ETNA', 'FUJI', 'GOBI'];
const cleanVersion = (v) => String(v ?? '').trim().replace(/\.0+$/, '').slice(0, 40);
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

export async function versions(env) {
  try { const v = JSON.parse((await getState(env, 'condor_versions')) || 'null'); if (Array.isArray(v) && v.length) return v; } catch { /* the usual list */ }
  return DEFAULT_VERSIONS;
}
async function addVersions(env, list) {
  const now = await versions(env);
  const add = list.map(cleanVersion).filter((v) => v && !now.some((x) => sameName(x, v)));
  if (add.length) await setState(env, 'condor_versions', JSON.stringify([...now, ...add]));
  return [...now, ...add];
}
const parse = (v, fallback) => { try { return JSON.parse(v || '') ?? fallback; } catch { return fallback; } };
const shape = (r) => ({ ...r, history: parse(r.history, []), cloud: parse(r.cloud, []), addons: parse(r.addons, []), overrides: parse(r.overrides, {}), prices: parse(r.prices, []) });

// ---------- prices ----------
// A customer's prices, each from a month on: [{ from: 'YYYY-MM', monthly }]. The one in force in a month
// is the latest that started by then; 0 means they stopped paying.
export const pricesOf = (r) => parse(r.prices, []).filter((p) => /^\d{4}-\d{2}$/.test(p.from) && Number.isFinite(Number(p.monthly))).sort((a, b) => (a.from < b.from ? -1 : 1));
export const priceIn = (r, month) => { let v = null; for (const p of pricesOf(r)) if (p.from <= month) v = Number(p.monthly); return v; };
const thisMonth = () => londonDate().slice(0, 7);
// Rand is South Africa's; pounds and euros are the UK's (euro customers are run from the UK).
export const regionOf = (r, regions = {}) => (r.currency === 'ZAR' ? 'sa' : r.currency === 'GBP' || r.currency === 'EUR' ? 'uk' : regions[r.project_key] || 'uk');
// Euros in pounds, at the rate the Condor team set in the tile (null until they do).
export async function eurRate(env) { const v = Number(await getState(env, 'condor_eur_gbp')); return v > 0 ? v : null; }
export async function saveRate(env, viewer, input) {
  mustEdit(viewer);
  const v = Number(input?.rate);
  if (!(v > 0 && v < 10)) throw refuse('Give the rate as how many pounds a euro is, like 0.85.');
  await setState(env, 'condor_eur_gbp', String(Math.round(v * 10000) / 10000));
  await Audit.record(env, viewer, { area: 'Condor', action: 'Set the euro rate for Condor prices', label: `€1 = £${v}` });
  return { rate: Math.round(v * 10000) / 10000 };
}
// A price in the region's own money: euros turned into pounds (left out while no rate is set).
const inRegionMoney = (r, v, rate) => (v == null ? null : r.currency === 'EUR' ? (rate ? Math.round(v * rate * 100) / 100 : null) : v);

// ---------- Condor quotes ----------
// The Condor quotes for each customer: Quoter quotes with Condor lines (or Condor in their name or
// template), matched to the hub's customers by name, and quotes built in the hub with Condor work.
// The newest for each customer.
const WON = ['accepted', 'ordered', 'won', 'fulfilled'];
export async function condorQuotes(env, customers) {
  const out = new Map();
  const keep = (key, q) => { const now = out.get(key); if (!now || String(q.at) > String(now.at)) out.set(key, q); };
  // Names compared without spaces too, so "AkzoNobel" and "Akzo Nobel" are the same.
  const squash = (k) => k.replace(/ /g, '');
  const byKey = new Map();
  for (const c of customers) { const k = squash(orgKey(c.name)); if (k.length >= 3) byKey.set(k, c.project_key); }
  const keys = [...byKey.keys()];
  const customerOf = (name) => {
    const k = squash(orgKey(name));
    if (k.length < 3) return null;
    if (byKey.has(k)) return byKey.get(k);
    const hit = keys.filter((x) => Math.min(x.length, k.length) >= 6 && (k.startsWith(x) || x.startsWith(k)));
    return hit.length === 1 ? byKey.get(hit[0]) : null;
  };
  try {
    const { results } = await env.DB.prepare(`SELECT number, name, customer, status, created_at, published_at, won_date, quoter_updated_at FROM quoter_quotes
      WHERE hidden = 0 AND status != 'draft' AND (condor = 1 OR name LIKE '%condor%' OR template LIKE '%condor%')`).all();
    for (const q of results) {
      const key = customerOf(q.customer);
      if (!key) continue;
      keep(key, { ref: q.number, name: q.name, status: WON.includes(q.status) ? 'won' : q.status === 'pending' ? 'open' : q.status, at: q.won_date || q.published_at || q.created_at, from: 'Quoter' });
    }
  } catch (err) { if (!/no such (column|table)/i.test(err.message)) throw err; }
  try {
    const { results } = await env.DB.prepare(`SELECT q.project_key, COALESCE(q.quoter_number, q.quote_key, 'Quote ' || q.id) AS ref, q.title, q.status, q.created_at, q.updated_at FROM quotes q
      WHERE q.title LIKE '%condor%' OR EXISTS (SELECT 1 FROM quote_sections s WHERE s.quote_id = q.id AND s.discipline = 'condor')`).all();
    for (const q of results) {
      if (!q.project_key) continue;
      keep(q.project_key, { ref: q.ref, name: q.title, status: WON.includes(q.status) ? 'won' : q.status === 'lost' ? 'lost' : 'open', at: q.status === 'open' ? q.created_at : q.updated_at, from: 'the hub' });
    }
  } catch (err) { if (!/no such (column|table)/i.test(err.message)) throw err; }
  return out;
}

// A site's customer in the hub, by name, when it hasn't been linked: one customer whose name is the
// site's, starts with it, or shares its first word (four letters or more) with no other customer.
function matchCustomer(name, customers) {
  const k = orgKey(name);
  if (k.length < 3) return null;
  const keyed = customers.map((c) => ({ c, k: orgKey(c.name) })).filter((x) => x.k.length >= 3);
  let hit = keyed.filter((x) => x.k === k || x.k.startsWith(`${k} `) || k.startsWith(`${x.k} `));
  if (hit.length !== 1) {
    const first = k.split(' ')[0];
    hit = first.length >= 4 ? keyed.filter((x) => x.k.split(' ')[0] === first) : [];
  }
  return hit.length === 1 ? hit[0].c.project_key : null;
}

export async function list(env, viewer, again = false) {
  const { results } = await env.DB.prepare('SELECT * FROM condor_sites WHERE removed = 0 ORDER BY name COLLATE NOCASE').all();
  const edit = canEdit(viewer);
  const all = (await env.DB.prepare('SELECT project_key, name, region FROM customers ORDER BY name COLLATE NOCASE').all().catch(() => ({ results: [] }))).results;
  const names = Object.fromEntries(all.map((c) => [c.project_key, c.name]));
  const now = new Date().toISOString();
  const writes = [];
  // Sites from the versions spreadsheet are linked to the hub's customers by name, once.
  for (const r of results) {
    if (r.project_key || r.matched) continue;
    const key = matchCustomer(r.name, all);
    r.matched = 1;
    if (key) { r.project_key = key; writes.push(env.DB.prepare('UPDATE condor_sites SET project_key = ?, matched = 1 WHERE id = ? AND project_key IS NULL').bind(key, r.id)); }
    else writes.push(env.DB.prepare('UPDATE condor_sites SET matched = 1 WHERE id = ?').bind(r.id));
  }
  // Every customer with no Condor site, or a row of their own for how likely they are to take it up.
  const withCondor = new Set(results.filter((r) => r.condor !== 0 && r.project_key).map((r) => r.project_key));
  const ownRow = new Map(results.filter((r) => r.condor === 0 && r.project_key).map((r) => [r.project_key, r]));
  const quotes = await condorQuotes(env, all);
  const others = [];
  let moved = false;
  for (const c of all) {
    if (withCondor.has(c.project_key)) continue;
    let r = ownRow.get(c.project_key) || { id: null, project_key: c.project_key, name: c.name, condor: 0, status: 'not_approached', status_at: null };
    const q = quotes.get(c.project_key);
    // A Condor quote newer than the status sets it: Quoted, or Ordered once it's won.
    if (q && String(q.at || '') > String(r.status_at || '')) {
      const status = q.status === 'won' ? 'ordered' : 'quoted';
      if (r.status !== status || !r.status_at || String(q.at) > String(r.status_at)) {
        r = { ...r, status, status_at: q.at, status_by: `Condor quote ${q.ref}` };
        // Ordered: they now have Condor, so they move to the Condor customers.
        const has = status === 'ordered' ? 1 : 0;
        if (has) moved = true;
        if (r.id) writes.push(env.DB.prepare('UPDATE condor_sites SET status = ?, status_at = ?, status_by = ?, condor = ? WHERE id = ?').bind(status, q.at, r.status_by, has, r.id));
        else writes.push(env.DB.prepare('INSERT INTO condor_sites (name, project_key, condor, status, status_at, status_by, matched, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
          .bind(c.name, c.project_key, has, status, q.at, r.status_by, now, now));
      }
    }
    others.push({ ...shape(r), customer_name: c.name, region: c.region || 'uk', quote: q || null });
  }
  // Customers without Condor added by hand, not in the hub's customers.
  for (const r of results) if (r.condor === 0 && !r.project_key) others.push({ ...shape(r), quote: null });
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50)).catch((err) => console.warn('Condor customers not updated:', err.message));
  // Someone's Condor quote was won: read again, with them among the Condor customers.
  if (moved && !again) return list(env, viewer, true);
  const prices = canSeePrices(viewer);
  const regions = Object.fromEntries(all.map((c) => [c.project_key, c.region || 'uk']));
  const month = thisMonth();
  const out = (r) => {
    const x = { ...shape(r), customer_name: names[r.project_key] || r.customer_name || null, quote: r.quote || quotes.get(r.project_key) || null };
    if (prices) { x.prices = pricesOf(r); x.monthly = priceIn(r, month); x.region = regionOf(r, regions); }
    else { delete x.prices; delete x.monthly; delete x.currency; }
    return x;
  };
  const rg = await range(env);
  return {
    sites: results.filter((r) => r.condor !== 0).map(out),
    others: others.map(out).sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' })),
    versions: await versions(env),
    range: { tiers: rg.tiers, rows: rg.rows },
    canEdit: edit,
    canSeePrices: prices,
    eurRate: prices ? await eurRate(env) : null,
    customers: edit ? all.map((c) => ({ project_key: c.project_key, name: c.name })) : [],
  };
}

// Orders a site's versions as the version list does, with any it doesn't know at the end.
const inOrder = (list, order) => [...new Set(list.map(cleanVersion).filter(Boolean))]
  .sort((a, b) => ((order.findIndex((x) => sameName(x, a)) + 1) || 999) - ((order.findIndex((x) => sameName(x, b)) + 1) || 999));

const FIELDS = ['name', 'short_name', 'project_key', 'host', 'hosting', 'version', 'tier', 'addons', 'users', 'overrides', 'notes', 'history', 'cloud',
  'condor', 'status', 'status_at', 'status_by', 'status_note', 'prices', 'currency', 'matched'];
function clean(input, order, rg) {
  const out = {};
  if ('name' in input) { out.name = String(input.name || '').trim().slice(0, 120); if (!out.name) throw refuse('Give the customer a name.'); }
  if ('short_name' in input) out.short_name = String(input.short_name || '').trim().slice(0, 40) || null;
  if ('project_key' in input) out.project_key = /^[A-Z][A-Z0-9_]{0,19}$/.test(String(input.project_key || '')) ? input.project_key : null;
  if ('host' in input) out.host = String(input.host || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').slice(0, 200) || null;
  if ('hosting' in input) out.hosting = HOSTING[input.hosting] ? input.hosting : null;
  if ('version' in input) out.version = cleanVersion(input.version) || null;
  if ('tier' in input) out.tier = rg.tierIds.includes(input.tier) ? input.tier : null;
  if ('addons' in input) out.addons = JSON.stringify([...new Set((Array.isArray(input.addons) ? input.addons : []).filter((a) => rg.addonIds.includes(a)))]);
  if ('users' in input) { const n = Math.round(Number(input.users)); out.users = input.users === '' || input.users == null || !(n > 0) ? null : Math.min(n, 100000); }
  if ('overrides' in input) {
    const o = input.overrides && typeof input.overrides === 'object' ? input.overrides : {};
    out.overrides = JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k, v]) => rg.rowIds.includes(k) && !rg.rows.find((r) => r.id === k)?.users && MARKS[v])));
  }
  if ('notes' in input) out.notes = String(input.notes || '').trim().slice(0, 2000) || null;
  if ('history' in input) out.history = JSON.stringify(inOrder(Array.isArray(input.history) ? input.history : [], order));
  // The versions they had in Condor cloud (blue in the versions spreadsheet), out of those they've been on.
  if ('cloud' in input) out.cloud = JSON.stringify(inOrder(Array.isArray(input.cloud) ? input.cloud : [], order));
  if ('condor' in input) out.condor = input.condor ? 1 : 0;
  if ('status' in input) out.status = STATUS_IDS.includes(input.status) ? input.status : 'not_approached';
  if ('status_note' in input) out.status_note = String(input.status_note || '').trim().slice(0, 1000) || null;
  if ('currency' in input) out.currency = ['GBP', 'ZAR', 'EUR'].includes(input.currency) ? input.currency : null;
  return out;
}

export async function save(env, viewer, input) {
  mustEdit(viewer);
  const order = await versions(env);
  const id = Number(input.id) || null;
  const before = id ? await env.DB.prepare('SELECT * FROM condor_sites WHERE id = ? AND removed = 0').bind(id).first() : null;
  if (id && !before) throw refuse('That customer isn\'t here any more.', 404);
  const rg = await range(env);
  // A customer in the hub without Condor, saved for the first time: their name is the hub's.
  if (!before && input.project_key && !input.name) {
    const c = await env.DB.prepare('SELECT name FROM customers WHERE project_key = ?').bind(input.project_key).first();
    if (c) input = { ...input, name: c.name };
  }
  const own = !id && input.project_key && Number(input.condor) === 0
    ? await env.DB.prepare('SELECT * FROM condor_sites WHERE removed = 0 AND condor = 0 AND project_key = ?').bind(input.project_key).first() : null;
  if (own) return save(env, viewer, { ...input, id: own.id });
  const vals = clean(input, order, rg);
  if (!before && !vals.name) throw refuse('Give the customer a name.');
  const who0 = viewer?.employee?.name || viewer?.email || null;
  if ('status' in vals && vals.status !== (before?.status || null)) { vals.status_at = new Date().toISOString(); vals.status_by = who0; }
  // A price from a month on (replacing one already from that month); prices are only for those who can see them.
  if (input.price && typeof input.price === 'object') {
    if (!canSeePrices(viewer)) throw refuse('Only the Condor team, management and admins can set prices.', 403);
    const from = /^\d{4}-\d{2}$/.test(input.price.from) ? input.price.from : thisMonth();
    const monthly = input.price.monthly === '' || input.price.monthly == null ? null : Math.round(Number(input.price.monthly) * 100) / 100;
    if (monthly != null && !(monthly >= 0 && monthly < 10_000_000)) throw refuse('Give the monthly price as a number.');
    const list = pricesOf(before || {}).filter((p) => p.from !== from);
    if (monthly != null) list.push({ from, monthly });
    vals.prices = JSON.stringify(list.sort((a, b) => (a.from < b.from ? -1 : 1)));
  }
  // Given a version, or Ordered, a customer without Condor now has it.
  const wasWithout = before ? before.condor === 0 : vals.condor === 0;
  if (wasWithout && (vals.version || vals.status === 'ordered' || vals.condor === 1)) {
    vals.condor = 1;
    if (vals.status !== 'ordered') { vals.status = 'ordered'; vals.status_at = new Date().toISOString(); vals.status_by = who0; }
  }
  const name = vals.name ?? before?.name;
  const condorNow = 'condor' in vals ? vals.condor : before ? before.condor : 1;
  const clash = condorNow === 0 ? null : await env.DB.prepare('SELECT id FROM condor_sites WHERE removed = 0 AND condor != 0 AND name = ? COLLATE NOCASE AND id != ?').bind(name, id || 0).first();
  if (clash) throw refuse(`There's already a customer called ${name}.`);
  // A new current version joins the versions they've been on.
  if (vals.version) {
    if (!order.some((x) => sameName(x, vals.version))) await addVersions(env, [vals.version]);
    const had = vals.history ? JSON.parse(vals.history) : parse(before?.history, []);
    vals.history = JSON.stringify(inOrder([...had, vals.version], await versions(env)));
    // A version they're on in the cloud is a cloud version for them.
    const hosting = 'hosting' in vals ? vals.hosting : before?.hosting;
    const onCloud = vals.cloud ? JSON.parse(vals.cloud) : parse(before?.cloud, []);
    if (hosting === 'cloud' && !onCloud.some((x) => sameName(x, vals.version))) vals.cloud = JSON.stringify(inOrder([...onCloud, vals.version], await versions(env)));
  }
  // Only versions they've been on can be cloud ones.
  if (vals.cloud || vals.history) {
    const had = vals.history ? JSON.parse(vals.history) : parse(before?.history, []);
    vals.cloud = JSON.stringify((vals.cloud ? JSON.parse(vals.cloud) : parse(before?.cloud, [])).filter((x) => had.some((h) => sameName(h, x))));
  }
  const now = new Date().toISOString();
  const who = viewer?.employee?.name || viewer?.email || null;
  const keys = Object.keys(vals).filter((k) => FIELDS.includes(k));
  let siteId = id;
  if (before) {
    if (keys.length) await env.DB.prepare(`UPDATE condor_sites SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ?, updated_by = ? WHERE id = ?`)
      .bind(...keys.map((k) => vals[k]), now, who, id).run();
  } else {
    const r = await env.DB.prepare(`INSERT INTO condor_sites (${[...keys, 'created_at', 'updated_at', 'updated_by'].join(', ')}) VALUES (${[...keys, 1, 2, 3].map(() => '?').join(', ')})`)
      .bind(...keys.map((k) => vals[k]), now, now, who).run();
    siteId = r.meta?.last_row_id;
  }
  const changes = keys.filter((k) => !before || String(before[k] ?? '') !== String(vals[k] ?? '')).map((k) => ({ field: k, before: before?.[k] ?? null, after: vals[k] ?? null }));
  if (changes.length || !before) await Audit.record(env, viewer, { area: 'Condor', action: before ? 'Changed a Condor customer' : condorNow === 0 ? 'Noted a customer\'s interest in Condor' : 'Added a Condor customer', subjectType: 'condor_site', subjectId: siteId, label: name, changes });
  const row = await env.DB.prepare('SELECT * FROM condor_sites WHERE id = ?').bind(siteId).first();
  const site = row ? shape(row) : null;
  if (site && !canSeePrices(viewer)) { delete site.prices; delete site.currency; }
  return { site, versions: await versions(env) };
}

export async function remove(env, viewer, input) {
  mustEdit(viewer);
  const row = await env.DB.prepare('SELECT id, name FROM condor_sites WHERE id = ? AND removed = 0').bind(Number(input.id)).first();
  if (!row) throw refuse('That customer isn\'t here any more.', 404);
  await env.DB.prepare('UPDATE condor_sites SET removed = 1, updated_at = ?, updated_by = ? WHERE id = ?').bind(new Date().toISOString(), viewer?.employee?.name || viewer?.email || null, row.id).run();
  await Audit.record(env, viewer, { area: 'Condor', action: 'Removed a Condor customer', subjectType: 'condor_site', subjectId: row.id, label: row.name });
  return { removed: true };
}

// The order of the versions, and new ones; a version a customer is on can't be taken out.
export async function saveVersions(env, viewer, input) {
  mustEdit(viewer);
  const list = [...new Set((Array.isArray(input.versions) ? input.versions : []).map(cleanVersion).filter(Boolean))];
  if (!list.length) throw refuse('Keep at least one version.');
  const { results } = await env.DB.prepare('SELECT DISTINCT version FROM condor_sites WHERE removed = 0 AND version IS NOT NULL').all();
  const missing = results.map((r) => r.version).filter((v) => !list.some((x) => sameName(x, v)));
  if (missing.length) throw refuse(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} still some customers' current version.`);
  await setState(env, 'condor_versions', JSON.stringify(list));
  await Audit.record(env, viewer, { area: 'Condor', action: 'Changed the Condor versions', label: list.join(', ') });
  return { versions: list };
}

// The versions spreadsheet: a row per customer (organisation, host, cloud or on premise) and a column per
// version, coloured where they've had it. Customers are matched by name; a current version already set
// in the hub is kept, and the versions from the sheet are added to what they've been on.
export async function importSheet(env, viewer, input) {
  mustEdit(viewer);
  const order = await addVersions(env, Array.isArray(input.versions) ? input.versions : []);
  const rows = (Array.isArray(input.rows) ? input.rows : []).slice(0, 500);
  const { results } = await env.DB.prepare('SELECT * FROM condor_sites WHERE removed = 0').all();
  const now = new Date().toISOString();
  const who = viewer?.employee?.name || viewer?.email || null;
  const stmts = [];
  let added = 0, updated = 0, kept = 0;
  for (const r of rows) {
    const name = String(r.name || '').trim().slice(0, 120);
    if (!name) continue;
    const had = inOrder(Array.isArray(r.had) ? r.had : [], order);
    const cloud = inOrder((Array.isArray(r.cloud) ? r.cloud : []).filter((x) => had.some((h) => sameName(h, x))), order);
    const hosting = /cloud/i.test(r.type || '') ? 'cloud' : /prem/i.test(r.type || '') ? 'onprem' : null;
    const host = String(r.host || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').slice(0, 200) || null;
    const site = results.find((s) => sameName(s.name, name) && s.condor !== 0);
    if (!site) {
      added++;
      stmts.push(env.DB.prepare('INSERT INTO condor_sites (name, host, hosting, version, history, cloud, condor, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)')
        .bind(name, host, hosting, had[had.length - 1] || null, JSON.stringify(had), JSON.stringify(cloud), now, now, who));
      continue;
    }
    const history = inOrder([...parse(site.history, []), ...had], order);
    const clouds = inOrder([...parse(site.cloud, []), ...cloud], order);
    const version = site.version || had[had.length - 1] || null;
    if (site.version && had.length && !sameName(site.version, had[had.length - 1])) kept++;
    const same = JSON.stringify(history) === (site.history || '[]') && JSON.stringify(clouds) === (site.cloud || '[]') && version === site.version && (site.host || null) === (site.host || host) && (site.hosting || null) === (site.hosting || hosting);
    if (same) continue;
    updated++;
    stmts.push(env.DB.prepare('UPDATE condor_sites SET history = ?, cloud = ?, version = ?, host = COALESCE(host, ?), hosting = COALESCE(hosting, ?), updated_at = ?, updated_by = ? WHERE id = ?')
      .bind(JSON.stringify(history), JSON.stringify(clouds), version, host, hosting, now, who, site.id));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  await Audit.record(env, viewer, { area: 'Condor', action: 'Loaded the Condor versions spreadsheet', note: `${added} added, ${updated} updated` });
  return { added, updated, kept, versions: order };
}

// ---------- for the finance tiles ----------
// Condor customers paying a monthly price, in a region ('uk' or 'sa'): the price in force this month,
// and when they started paying.
export async function subscriptions(env, region) {
  let rows;
  try { rows = (await env.DB.prepare("SELECT * FROM condor_sites WHERE removed = 0 AND condor != 0 AND prices IS NOT NULL AND prices != '[]'").all()).results; }
  catch (err) { if (/no such (column|table)/i.test(err.message)) return []; throw err; }
  const regions = Object.fromEntries((await env.DB.prepare('SELECT project_key, region FROM customers').all().catch(() => ({ results: [] }))).results.map((c) => [c.project_key, c.region || 'uk']));
  const month = thisMonth();
  const rg = await range(env);
  const rate = await eurRate(env);
  return rows.filter((r) => regionOf(r, regions) === region).map((r) => {
    const prices = pricesOf(r);
    const own = priceIn(r, month);
    // monthly is in the region's money (pounds or rand); a euro price is turned into pounds, and kept as it is too.
    return { id: r.id, name: r.name, project_key: r.project_key, tier: rg.tiers.find((t) => t.id === r.tier)?.name || null, monthly: inRegionMoney(r, own, rate),
      currency: r.currency || null, own, noRate: r.currency === 'EUR' && !rate, since: prices[0]?.from || null, prices };
  }).filter((s) => s.own > 0);
}

// What Condor customers paid each month, from the prices they were on: { 'YYYY-MM': amount }.
export async function incomeByMonth(env, region, months) {
  let rows;
  try { rows = (await env.DB.prepare("SELECT * FROM condor_sites WHERE removed = 0 AND condor != 0 AND prices IS NOT NULL AND prices != '[]'").all()).results; }
  catch (err) { if (/no such (column|table)/i.test(err.message)) return {}; throw err; }
  const regions = Object.fromEntries((await env.DB.prepare('SELECT project_key, region FROM customers').all().catch(() => ({ results: [] }))).results.map((c) => [c.project_key, c.region || 'uk']));
  const mine = rows.filter((r) => regionOf(r, regions) === region);
  const rate = await eurRate(env);
  const out = {};
  for (const m of months) {
    const v = mine.reduce((t, r) => t + (inRegionMoney(r, priceIn(r, m), rate) || 0), 0);
    if (v) out[m] = Math.round(v * 100) / 100;
  }
  return out;
}

// ---------- the Reports tile ----------
// Condor across the customers: what they pay each month (the last twelve months), how many are on each
// tier and version, and the customers without it by how likely they are to take it up.
export async function report(env, viewer, { region = 'uk' } = {}) {
  const now = thisMonth();
  const months = [];
  for (let m = shiftMonthBy(now, -11); m <= now; m = shiftMonthBy(m, 1)) months.push(m);
  const income = await incomeByMonth(env, region, months);
  const subs = await subscriptions(env, region);
  const data = await list(env, { ...viewer, isAdmin: true });
  const regions = Object.fromEntries((await env.DB.prepare('SELECT project_key, region FROM customers').all().catch(() => ({ results: [] }))).results.map((c) => [c.project_key, c.region || 'uk']));
  const inRegion = (r) => (r.project_key ? (regions[r.project_key] || 'uk') : (r.currency === 'ZAR' ? 'sa' : 'uk')) === region;
  const sites = data.sites.filter(inRegion), others = data.others.filter(inRegion);
  const count = (list, f) => { const m = new Map(); for (const r of list) { const k = f(r) || ''; m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].map(([k, n]) => ({ key: k, n })); };
  return {
    region,
    months: months.map((m) => ({ month: m, income: income[m] || 0 })),
    paying: subs.map((s) => ({ name: s.name, tier: s.tier, monthly: s.monthly, own: s.own, currency: s.currency, since: s.since })).sort((a, b) => (b.monthly || 0) - (a.monthly || 0)),
    monthly: subs.reduce((t, s) => t + (s.monthly || 0), 0),
    noRate: subs.filter((s) => s.noRate).length,
    customers: sites.length,
    tiers: count(sites, (r) => data.range.tiers.find((t) => t.id === r.tier)?.name || 'Not set'),
    versions: data.versions.map((v) => ({ key: v, n: sites.filter((r) => String(r.version || '').toLowerCase() === v.toLowerCase()).length })).filter((x) => x.n),
    statuses: count(others, (r) => r.status || 'not_approached'),
    pipeline: others.filter((r) => ['interested', 'quoted', 'ordered'].includes(r.status)).map((r) => ({ name: r.name, status: r.status, quote: r.quote, at: r.status_at, note: r.status_note || null })),
  };
}
const shiftMonthBy = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 1 + n, 1)); return d.toISOString().slice(0, 7); };
