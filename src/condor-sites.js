// Condor customers: each site running Condor, the version it's on (and the versions it's been on), how
// it's hosted, and the Condor products it has (its tier and add-ons). Everyone can see them and make a
// customer's Condor Products document; the Condor team (whoever has the full Condor tile) keeps them.
import { getState, setState } from './sync.js';
import { canTile } from './permissions.js';
import * as Audit from './audit.js';
import { TIER_IDS, ADDON_IDS, ROW_IDS, MARKS, HOSTING } from '../public/condor-products.js';

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
export const canEdit = (viewer) => canTile(viewer, 'condor');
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
const shape = (r) => ({ ...r, history: parse(r.history, []), cloud: parse(r.cloud, []), addons: parse(r.addons, []), overrides: parse(r.overrides, {}) });

export async function list(env, viewer) {
  const { results } = await env.DB.prepare('SELECT * FROM condor_sites WHERE removed = 0 ORDER BY name COLLATE NOCASE').all();
  const edit = canEdit(viewer);
  const all = (await env.DB.prepare('SELECT project_key, name FROM customers ORDER BY name COLLATE NOCASE').all().catch(() => ({ results: [] }))).results;
  const names = Object.fromEntries(all.map((c) => [c.project_key, c.name]));
  const customers = edit ? all : [];
  return {
    sites: results.map((r) => ({ ...shape(r), customer_name: names[r.project_key] || null })),
    versions: await versions(env),
    canEdit: edit,
    customers,
  };
}

// Orders a site's versions as the version list does, with any it doesn't know at the end.
const inOrder = (list, order) => [...new Set(list.map(cleanVersion).filter(Boolean))]
  .sort((a, b) => ((order.findIndex((x) => sameName(x, a)) + 1) || 999) - ((order.findIndex((x) => sameName(x, b)) + 1) || 999));

const FIELDS = ['name', 'short_name', 'project_key', 'host', 'hosting', 'version', 'tier', 'addons', 'users', 'overrides', 'notes', 'history', 'cloud'];
function clean(input, order) {
  const out = {};
  if ('name' in input) { out.name = String(input.name || '').trim().slice(0, 120); if (!out.name) throw refuse('Give the customer a name.'); }
  if ('short_name' in input) out.short_name = String(input.short_name || '').trim().slice(0, 40) || null;
  if ('project_key' in input) out.project_key = /^[A-Z][A-Z0-9_]{0,19}$/.test(String(input.project_key || '')) ? input.project_key : null;
  if ('host' in input) out.host = String(input.host || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').slice(0, 200) || null;
  if ('hosting' in input) out.hosting = HOSTING[input.hosting] ? input.hosting : null;
  if ('version' in input) out.version = cleanVersion(input.version) || null;
  if ('tier' in input) out.tier = TIER_IDS.includes(input.tier) ? input.tier : null;
  if ('addons' in input) out.addons = JSON.stringify([...new Set((Array.isArray(input.addons) ? input.addons : []).filter((a) => ADDON_IDS.includes(a)))]);
  if ('users' in input) { const n = Math.round(Number(input.users)); out.users = input.users === '' || input.users == null || !(n > 0) ? null : Math.min(n, 100000); }
  if ('overrides' in input) {
    const o = input.overrides && typeof input.overrides === 'object' ? input.overrides : {};
    out.overrides = JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k, v]) => ROW_IDS.includes(k) && k !== 'users' && MARKS[v])));
  }
  if ('notes' in input) out.notes = String(input.notes || '').trim().slice(0, 2000) || null;
  if ('history' in input) out.history = JSON.stringify(inOrder(Array.isArray(input.history) ? input.history : [], order));
  // The versions they had in Condor cloud (blue in the versions spreadsheet), out of those they've been on.
  if ('cloud' in input) out.cloud = JSON.stringify(inOrder(Array.isArray(input.cloud) ? input.cloud : [], order));
  return out;
}

export async function save(env, viewer, input) {
  mustEdit(viewer);
  const order = await versions(env);
  const id = Number(input.id) || null;
  const before = id ? await env.DB.prepare('SELECT * FROM condor_sites WHERE id = ? AND removed = 0').bind(id).first() : null;
  if (id && !before) throw refuse('That customer isn\'t here any more.', 404);
  const vals = clean(input, order);
  if (!before && !vals.name) throw refuse('Give the customer a name.');
  const name = vals.name ?? before?.name;
  const clash = await env.DB.prepare('SELECT id FROM condor_sites WHERE removed = 0 AND name = ? COLLATE NOCASE AND id != ?').bind(name, id || 0).first();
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
  if (changes.length || !before) await Audit.record(env, viewer, { area: 'Condor', action: before ? 'Changed a Condor customer' : 'Added a Condor customer', subjectType: 'condor_site', subjectId: siteId, label: name, changes });
  const row = await env.DB.prepare('SELECT * FROM condor_sites WHERE id = ?').bind(siteId).first();
  return { site: row ? shape(row) : null, versions: await versions(env) };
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
    const site = results.find((s) => sameName(s.name, name));
    if (!site) {
      added++;
      stmts.push(env.DB.prepare('INSERT INTO condor_sites (name, host, hosting, version, history, cloud, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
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
