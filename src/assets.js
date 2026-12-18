// The asset register: every asset Promtek owns, kept in Jira's ASSET project and read into the hub.
//
// Jira stays the record: assets are created, edited, assigned and moved through their workflow there
// (Asset Registered → Asset Assigned → Maintenance Required → Asset Assigned or Asset Retired → Disposed).
// The hub keeps a copy to search and report on, a history of what happened to each asset, the choices
// for its drop-downs (a make under each category, a model under each make) and anything Jira has no
// field for: useful life, end of life, notes, and how it was retired and disposed of.
//
// A make, model, supplier, location, category or operating system Jira's drop-down hasn't got is added
// to the drop-down in Jira when an asset is saved with it (the hub's Jira account administers Jira).

import { jira, searchJql, moveViaAdmin } from './jira.js';
import { access, loadAccessConfig } from './permissions.js';

export const PROJECT = 'ASSET';
const ISSUE_TYPE = 'Asset';

// The Jira fields the register uses, by their names in Jira.
export const FIELDS = {
  category: 'Asset Category',
  makeModel: 'Asset Make & Model',
  newMake: 'New Asset Make',
  newModel: 'New Asset Model',
  serial: 'Asset Serial Number',
  name: 'Promtek Function / Name',
  location: 'Asset Location',
  issued: 'Date Issued',
  purchased: 'Date of Purchase',
  warranty: 'Warranty End',
  price: 'Sales Price',
  supplier: 'Asset Supplied By',
  newSupplier: 'New Asset Supplier',
  os: 'Asset Operating System',
  newOs: 'New Asset OS',
};
// The drop-downs the hub adds to; each with Jira's "not listed" stand-in and the text field it fills instead.
const CHOICE_FIELDS = { category: {}, location: {}, supplier: { notListed: /supplier not listed/i, text: 'newSupplier' }, os: { notListed: /os not listed/i, text: 'newOs' } };
export const NOT_LISTED = /not listed/i;

// The workflow, by what each status means (Jira's own names can be spelt their own way).
export const STATES = [
  ['registered', /registered/i, 'Registered'],
  ['assigned', /assigned/i, 'Assigned'],
  ['maintenance', /mainten[ae]nce/i, 'Maintenance required'],
  ['retired', /retired/i, 'Retired'],
  ['disposed', /dispos/i, 'Disposed'],
];
export const stateOf = (status) => (STATES.find(([, re]) => re.test(String(status || ''))) || [null])[0];
// The moves the workflow allows, so a move several steps away is made one step at a time.
const GRAPH = { registered: ['assigned'], assigned: ['maintenance'], maintenance: ['assigned', 'retired'], retired: ['disposed'] };

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const nowIso = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
const text = (v, max = 200) => { const s = String(v ?? '').trim().replace(/\s+/g, ' '); return s ? s.slice(0, max) : null; };
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const money = (v) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/[£,\s]/g, '')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null; };
const whoOf = (viewer) => viewer?.employee?.name || viewer?.email || 'Someone';

export const canManage = (viewer) => Boolean(viewer?.isAdmin || viewer?.can?.assetsManage);
export function mustSee(viewer) {
  if (!viewer?.isAdmin && !viewer?.tiles?.assets) throw bad('The asset register isn\'t open to you.', 403);
}
function mustManage(viewer) {
  mustSee(viewer);
  if (!canManage(viewer)) throw bad('Only those who manage assets can do that.', 403);
}

async function getState(env, key) { return (await env.DB.prepare('SELECT value FROM sync_state WHERE key = ?').bind(key).first())?.value ?? null; }
async function setState(env, key, value) {
  await env.DB.prepare('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, String(value)).run();
}

// ---------- Jira's fields and their drop-downs ----------

// What each field is in Jira: its id, kind and the choices it offers. Read from Jira's create screen
// for an asset (and an existing asset's edit screen, for fields only shown there), kept for six hours.
export async function meta(env, { fresh = false } = {}) {
  if (!fresh) {
    try {
      const kept = JSON.parse(await getState(env, 'asset_meta') || 'null');
      if (kept && Date.now() - kept.at < 6 * 3600_000) return kept;
    } catch { /* read again */ }
  }
  const types = await jira(env, `/rest/api/3/issue/createmeta/${PROJECT}/issuetypes`);
  const type = (types.issueTypes || types.values || []).find((t) => String(t.name).toLowerCase() === ISSUE_TYPE.toLowerCase()) || (types.issueTypes || types.values || [])[0];
  if (!type) throw bad(`Jira's ${PROJECT} project has no ${ISSUE_TYPE} item type.`, 502);
  const all = [];
  let start = 0;
  for (let page = 0; page < 5; page++) {
    const r = await jira(env, `/rest/api/3/issue/createmeta/${PROJECT}/issuetypes/${type.id}?maxResults=100&startAt=${start}`);
    const list = r.fields || r.values || [];
    all.push(...list);
    if (list.length < 100 || r.isLast !== false) break;
    start += list.length;
  }
  const byName = new Map(all.map((f) => [String(f.name).toLowerCase(), f]));
  // Fields not on the create screen are found on an asset's edit screen.
  const missing = Object.values(FIELDS).filter((n) => !byName.has(n.toLowerCase()));
  if (missing.length) {
    const one = await env.DB.prepare('SELECT key FROM assets WHERE gone = 0 ORDER BY updated_at DESC LIMIT 1').first().catch(() => null);
    const key = one?.key || (await searchJql(env, `project = ${PROJECT} ORDER BY created DESC`, ['summary'], { limit: 1 }))[0]?.key;
    if (key) {
      const em = await jira(env, `/rest/api/3/issue/${key}/editmeta`).catch(() => null);
      for (const [id, f] of Object.entries(em?.fields || {})) if (!byName.has(String(f.name).toLowerCase())) byName.set(String(f.name).toLowerCase(), { ...f, fieldId: id, key: id });
    }
  }
  const fields = {};
  for (const [k, name] of Object.entries(FIELDS)) {
    const f = byName.get(name.toLowerCase());
    if (!f) continue;
    const s = f.schema || {};
    const kind = s.type === 'option-with-child' || /cascadingselect/.test(s.custom || '') ? 'cascade'
      : s.type === 'option' ? 'option' : s.type === 'array' && s.items === 'option' ? 'options'
        : s.type === 'date' ? 'date' : s.type === 'number' ? 'number' : 'text';
    fields[k] = {
      id: f.fieldId || f.key, name: f.name, kind,
      options: (f.allowedValues || []).filter((o) => !o.disabled).map((o) => ({ id: String(o.id), value: o.value, children: (o.children || []).filter((c) => !c.disabled).map((c) => ({ id: String(c.id), value: c.value })) })),
    };
  }
  const m = { at: Date.now(), typeId: String(type.id), fields };
  await setState(env, 'asset_meta', JSON.stringify(m));
  return m;
}

// Adding a choice to one of Jira's drop-downs (a make, or a model under its make): its context for the
// ASSET project, then the new option.
async function addJiraOption(env, f, value, parentValue = null) {
  const ctx = await jira(env, `/rest/api/3/field/${f.id}/context?maxResults=50`);
  const contexts = ctx.values || [];
  let contextId = contexts.length === 1 ? contexts[0].id : null;
  if (!contextId) {
    const project = await jira(env, `/rest/api/3/project/${PROJECT}`).catch(() => null);
    const maps = (await jira(env, `/rest/api/3/field/${f.id}/context/projectmapping?maxResults=50`).catch(() => ({ values: [] }))).values || [];
    contextId = maps.find((x) => project && String(x.projectId) === String(project.id))?.contextId
      || maps.find((x) => x.isGlobalContext)?.contextId || contexts.find((c) => c.isGlobalContext)?.id || contexts[0]?.id;
  }
  if (!contextId) throw new Error(`No set of choices found for ${f.name}`);
  let option = { value };
  if (parentValue) {
    const parent = f.options.find((o) => o.value.toLowerCase() === parentValue.toLowerCase());
    if (!parent) throw new Error(`${parentValue} isn't in ${f.name} yet`);
    option = { value, optionId: parent.id };
  }
  const r = await jira(env, `/rest/api/3/field/${f.id}/context/${contextId}/option`, { method: 'POST', body: JSON.stringify({ options: [option] }) });
  const made = (r?.options || [])[0];
  // Kept in step without reading the whole field again.
  if (parentValue) f.options.find((o) => o.value.toLowerCase() === parentValue.toLowerCase())?.children.push({ id: String(made?.id || ''), value });
  else f.options.push({ id: String(made?.id || ''), value, children: [] });
  return made;
}

const has = (list, v) => list.find((o) => o.value.toLowerCase() === String(v).toLowerCase());

// The value Jira wants for a drop-down, adding the choice to Jira first if it's new to it. Where it can't be
// added, Jira's "not listed" choice with the text field beside it.
async function choiceValue(env, m, key, value, notes) {
  const f = m.fields[key];
  if (!f || !value) return { set: {} };
  let found = has(f.options, value);
  if (!found) {
    try { await addJiraOption(env, f, value); found = has(f.options, value); notes.added.push(`${f.name}: ${value}`); }
    catch (err) {
      const cf = CHOICE_FIELDS[key];
      const stand = cf?.notListed ? f.options.find((o) => cf.notListed.test(o.value)) : null;
      if (stand && m.fields[cf.text]) { notes.warn.push(`${value} couldn't be added to ${f.name} in Jira (${err.message}), so it's "${stand.value}" with ${value} written beside it.`); return { set: { [f.id]: { value: stand.value }, [m.fields[cf.text].id]: value } }; }
      throw bad(`${value} couldn't be added to ${f.name} in Jira: ${err.message}`, 502);
    }
  }
  return { set: { [f.id]: f.kind === 'options' ? [{ value: found.value }] : { value: found.value } } };
}

// Make and model: Jira's two-level drop-down, the make with its models under it.
async function makeModelValue(env, m, make, model, notes) {
  const f = m.fields.makeModel;
  if (!f || !make) return { set: {} };
  let parent = has(f.options, make);
  if (!parent) {
    try { await addJiraOption(env, f, make); parent = has(f.options, make); notes.added.push(`Make: ${make}`); }
    catch (err) { return notListed(m, f, make, model, notes, err); }
  }
  if (!model) return { set: { [f.id]: { value: parent.value } } };
  let child = has(parent.children, model);
  if (!child) {
    try { await addJiraOption(env, f, model, parent.value); child = has(has(f.options, make).children, model); notes.added.push(`Model: ${make} ${model}`); }
    catch (err) { return notListed(m, f, make, model, notes, err, parent); }
  }
  return { set: { [f.id]: { value: parent.value, child: { value: child.value } } } };
}
function notListed(m, f, make, model, notes, err, parent = null) {
  const set = {};
  const standMake = parent || f.options.find((o) => /make not listed/i.test(o.value));
  const standModel = standMake?.children.find((c) => NOT_LISTED.test(c.value));
  if (standMake) set[f.id] = standModel && model ? { value: standMake.value, child: { value: standModel.value } } : { value: standMake.value };
  if (!parent && m.fields.newMake) set[m.fields.newMake.id] = make;
  if (model && m.fields.newModel) set[m.fields.newModel.id] = model;
  notes.warn.push(`${[make, model].filter(Boolean).join(' ')} couldn't be added to Jira's make and model list (${err.message}), so it's written in New Asset Make and Model instead.`);
  return { set };
}

// ---------- reading assets from Jira ----------

const READ = ['summary', 'status', 'assignee', 'created', 'updated'];
function fromIssue(i, m) {
  const f = i.fields || {};
  const v = (k) => (m.fields[k] ? f[m.fields[k].id] : undefined);
  const opt = (x) => (x == null ? null : Array.isArray(x) ? (x[0]?.value ?? null) : typeof x === 'object' ? (x.value ?? x.name ?? null) : String(x));
  const mm = v('makeModel');
  let make = mm?.value || null; let model = mm?.child?.value || null;
  if (!make || NOT_LISTED.test(make)) make = text(v('newMake')) || (make && !NOT_LISTED.test(make) ? make : null);
  if (!model || NOT_LISTED.test(model)) model = text(v('newModel')) || null;
  const pick = (k, alt) => { const x = opt(v(k)); return x && NOT_LISTED.test(x) ? (text(v(alt)) || null) : x; };
  return {
    key: i.key, issue_id: String(i.id), summary: f.summary || '', status: f.status?.name || null, status_cat: f.status?.statusCategory?.key || null,
    category: opt(v('category')), make, model, serial: text(v('serial')), name: text(v('name')), location: opt(v('location')),
    supplier: pick('supplier', 'newSupplier'), os: pick('os', 'newOs'),
    assignee_id: f.assignee?.accountId || null, assignee_name: f.assignee?.displayName || null,
    date_issued: day(String(v('issued') || '').slice(0, 10)), purchase_date: day(String(v('purchased') || '').slice(0, 10)),
    purchase_price: v('price') == null || v('price') === '' ? null : Number(v('price')), warranty_end: day(String(v('warranty') || '').slice(0, 10)),
    created_at: f.created || null, updated_at: f.updated || null,
  };
}
const SYNC_COLS = ['issue_id', 'summary', 'status', 'status_cat', 'category', 'make', 'model', 'serial', 'name', 'location', 'supplier', 'os', 'assignee_id', 'assignee_name', 'date_issued', 'purchase_date', 'purchase_price', 'warranty_end', 'created_at', 'updated_at'];
function upsert(env, a) {
  const cols = ['key', ...SYNC_COLS, 'synced_at', 'gone'];
  return env.DB.prepare(`INSERT INTO assets (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
      ON CONFLICT(key) DO UPDATE SET ${[...SYNC_COLS, 'synced_at', 'gone'].map((c) => `${c} = excluded.${c}`).join(', ')}`)
    .bind(a.key, ...SYNC_COLS.map((c) => a[c] ?? null), nowIso(), 0);
}

// Every asset (full), or those changed since the last read.
export async function sync(env, { full = false } = {}) {
  const m = await meta(env);
  const fields = [...READ, ...Object.values(m.fields).map((f) => f.id)];
  const since = full ? null : await getState(env, 'assets_synced_at');
  const started = nowIso();
  const jql = since ? `project = ${PROJECT} AND updated >= "${new Date(Date.parse(since) - 5 * 60_000).toISOString().slice(0, 16).replace('T', ' ')}" ORDER BY key ASC` : `project = ${PROJECT} ORDER BY key ASC`;
  const issues = await searchJql(env, jql, fields, { limit: since ? 200 : 5000 });
  const rows = issues.map((i) => fromIssue(i, m));
  for (let k = 0; k < rows.length; k += 40) await env.DB.batch(rows.slice(k, k + 40).map((a) => upsert(env, a)));
  if (!since) {
    // Gone from Jira: deleted or moved out of the project.
    const seen = new Set(rows.map((r) => r.key));
    const held = (await env.DB.prepare('SELECT key FROM assets WHERE gone = 0').all()).results || [];
    const goneKeys = held.map((r) => r.key).filter((k) => !seen.has(k));
    for (let k = 0; k < goneKeys.length; k += 90) await env.DB.prepare(`UPDATE assets SET gone = 1 WHERE key IN (${goneKeys.slice(k, k + 90).map(() => '?').join(', ')})`).bind(...goneKeys.slice(k, k + 90)).run();
  }
  await setState(env, 'assets_synced_at', started);
  if (full) await setState(env, 'assets_full_at', started);
  return { read: rows.length, full: !since };
}

async function readOne(env, key) {
  const m = await meta(env);
  const i = await jira(env, `/rest/api/3/issue/${key}?fields=${encodeURIComponent([...READ, ...Object.values(m.fields).map((f) => f.id)].join(','))}`);
  const a = fromIssue(i, m);
  await upsert(env, a).run();
  return a;
}

// Kept fresh as it's used: a quick read of what's changed at most once a minute, a full one each hour.
export async function freshen(env) {
  const at = Date.parse(await getState(env, 'assets_synced_at') || 0) || 0;
  const fullAt = Date.parse(await getState(env, 'assets_full_at') || 0) || 0;
  if (Date.now() - fullAt > 3600_000) return sync(env, { full: true });
  if (Date.now() - at > 60_000) return sync(env);
  return { idle: true };
}

// ---------- the register ----------

async function settingsOf(env) {
  try { return { lifeByCategory: {}, warnDays: 30, ...JSON.parse(await getState(env, 'asset_settings') || '{}') }; } catch { return { lifeByCategory: {}, warnDays: 30 }; }
}

const monthsBetween = (a, b) => { const x = new Date(`${a}T12:00:00Z`); const y = new Date(`${b}T12:00:00Z`); return (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + (y.getUTCMonth() - x.getUTCMonth()) + (y.getUTCDate() - x.getUTCDate()) / 30.44; };
const addMonths = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCMonth(x.getUTCMonth() + Math.round(n)); return x.toISOString().slice(0, 10); };

// Straight-line depreciation over its useful life, to nothing: what it's worth on the books today.
export function valueOf(a, settings, on = today()) {
  const life = a.life_months || settings.lifeByCategory?.[a.category] || null;
  const eol = a.eol_date || (a.purchase_date && life ? addMonths(a.purchase_date, life) : null);
  let book = null;
  if (a.purchase_price != null && a.purchase_date && life) {
    const used = Math.max(0, monthsBetween(a.purchase_date, on));
    book = Math.round(a.purchase_price * Math.max(0, 1 - used / life) * 100) / 100;
  }
  return { life, eol, book, lifeFrom: a.life_months ? 'asset' : life ? 'category' : null };
}

function shape(a, viewer, settings) {
  const state = stateOf(a.status);
  const out = {
    key: a.key, summary: a.summary, status: a.status, state, category: a.category, make: a.make, model: a.model, serial: a.serial, name: a.name,
    location: a.location, supplier: a.supplier, os: a.os, assigneeId: a.assignee_id, assigneeName: a.assignee_name, dateIssued: a.date_issued,
    warrantyEnd: a.warranty_end, purchaseDate: a.purchase_date, notes: a.notes, ticketKey: a.ticket_key, created: a.created_at, updated: a.updated_at,
    retiredAt: a.retired_at, retireReason: a.retire_reason, disposedAt: a.disposed_at, disposalMethod: a.disposal_method, disposalRef: a.disposal_ref, dataWiped: a.data_wiped == null ? null : Boolean(a.data_wiped),
  };
  const v = valueOf(a, settings);
  out.eol = v.eol;
  // Cost and book value: for those who manage assets.
  if (canManage(viewer)) Object.assign(out, { price: a.purchase_price, lifeMonths: a.life_months, life: v.life, lifeFrom: v.lifeFrom, book: v.book });
  return out;
}

export async function list(env, viewer, { refresh = true } = {}) {
  mustSee(viewer);
  let note = null;
  if (refresh) { try { await freshen(env); } catch (err) { note = `Jira couldn't be read just now (${err.message}), so this is the hub's copy.`; } }
  const settings = await settingsOf(env);
  const rows = (await env.DB.prepare('SELECT * FROM assets WHERE gone = 0 ORDER BY CAST(substr(key, instr(key, \'-\') + 1) AS INTEGER) DESC').all()).results || [];
  const people = (await env.DB.prepare("SELECT account_id, name FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending%' ORDER BY name").all()).results || [];
  return {
    assets: rows.map((a) => shape(a, viewer, settings)),
    people: people.map((p) => ({ id: p.account_id, name: p.name })),
    me: { accountId: viewer.accountId, canManage: canManage(viewer) },
    syncedAt: await getState(env, 'assets_synced_at'), note, warnDays: settings.warnDays,
    jiraBase: env.JIRA_BASE_URL || null,
  };
}

export async function get(env, viewer, key) {
  mustSee(viewer);
  const k = String(key || '').toUpperCase();
  const a = await env.DB.prepare('SELECT * FROM assets WHERE key = ?').bind(k).first();
  if (!a) throw bad(`${k} isn't in the register.`, 404);
  const events = (await env.DB.prepare('SELECT * FROM asset_events WHERE asset_key = ? ORDER BY at DESC, id DESC LIMIT 200').bind(k).all()).results || [];
  return { asset: shape(a, viewer, await settingsOf(env)), events: events.map((e) => ({ at: e.at, kind: e.kind, who: e.who, detail: e.detail, ticketKey: e.ticket_key })) };
}

// The choices for each drop-down: Jira's, those on assets already, and those added in the hub. Makes are
// tied to the categories they've been used under, and models to their make, so a category narrows both.
export async function choices(env, viewer) {
  mustSee(viewer);
  let m = null;
  try { m = await meta(env); } catch { m = { fields: {} }; }
  const rows = (await env.DB.prepare('SELECT category, make, model, location, supplier, os FROM assets WHERE gone = 0').all()).results || [];
  const added = (await env.DB.prepare('SELECT * FROM asset_choices').all()).results || [];
  const uniq = (list) => { const seen = new Map(); for (const v of list) { const s = text(v); if (s && !NOT_LISTED.test(s) && !seen.has(s.toLowerCase())) seen.set(s.toLowerCase(), s); } return [...seen.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })); };
  const from = (k) => (m.fields[k]?.options || []).map((o) => o.value);
  const out = {};
  for (const k of ['category', 'location', 'supplier', 'os']) out[k] = uniq([...from(k), ...rows.map((r) => r[k]), ...added.filter((x) => x.kind === k).map((x) => x.value)]);
  // Makes and models: from Jira's two-level list, the register and the hub's additions, with the categories each is used under.
  const makes = new Map();
  const mk = (name) => { const s = text(name); if (!s || NOT_LISTED.test(s)) return null; const k = s.toLowerCase(); if (!makes.has(k)) makes.set(k, { make: s, categories: new Set(), models: new Map() }); return makes.get(k); };
  const md = (make, name, cat) => { const s = text(name); if (!make || !s || NOT_LISTED.test(s)) return; const k = s.toLowerCase(); if (!make.models.has(k)) make.models.set(k, { model: s, categories: new Set() }); if (cat) make.models.get(k).categories.add(cat); };
  for (const o of m.fields.makeModel?.options || []) { const x = mk(o.value); for (const c of o.children || []) md(x, c.value); }
  for (const r of rows) { const x = mk(r.make); if (x && r.category) x.categories.add(r.category); md(x, r.model, r.category); }
  for (const c of added.filter((x) => x.kind === 'make')) { const x = mk(c.value); if (x && c.category) x.categories.add(c.category); }
  for (const c of added.filter((x) => x.kind === 'model')) md(mk(c.parent), c.value, c.category || null);
  out.makes = [...makes.values()].map((x) => ({ make: x.make, categories: [...x.categories], models: [...x.models.values()].map((y) => ({ model: y.model, categories: [...y.categories] })).sort((a, b) => a.model.localeCompare(b.model)) })).sort((a, b) => a.make.localeCompare(b.make));
  out.lifeByCategory = (await settingsOf(env)).lifeByCategory;
  out.jira = { fields: Object.fromEntries(Object.entries(FIELDS).map(([k, n]) => [k, m.fields[k] ? m.fields[k].kind : null])), missing: Object.entries(FIELDS).filter(([k]) => !m.fields[k]).map(([, n]) => n) };
  return out;
}

// A new choice, kept for the drop-down straight away (it reaches Jira's own drop-down when an asset's saved with it).
export async function addChoice(env, viewer, { kind, value, parent = '', category = '' }) {
  mustSee(viewer);
  if (!['category', 'location', 'supplier', 'os', 'make', 'model'].includes(kind)) throw bad('That isn\'t one of the lists.');
  const v = text(value, 120);
  if (!v) throw bad('Type the new one first.');
  if (NOT_LISTED.test(v)) throw bad('Type what it actually is.');
  if (kind === 'model' && !text(parent)) throw bad('Choose the make first.');
  await env.DB.prepare('INSERT OR IGNORE INTO asset_choices (kind, value, parent, category, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(kind, v, kind === 'model' ? text(parent) : '', text(category) || '', nowIso(), whoOf(viewer)).run();
  return { value: v, choices: await choices(env, viewer) };
}

export async function removeChoice(env, viewer, { kind, value, parent = '' }) {
  mustManage(viewer);
  await env.DB.prepare('DELETE FROM asset_choices WHERE kind = ? AND value = ? AND parent = ?').bind(kind, String(value || ''), String(parent || '')).run();
  return { choices: await choices(env, viewer) };
}

async function event(env, key, kind, viewer, detail = null, ticketKey = null) {
  await env.DB.prepare('INSERT INTO asset_events (asset_key, at, kind, who, detail, ticket_key, account_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(key, nowIso(), kind, viewer ? whoOf(viewer) : 'The hub', detail, ticketKey, viewer?.accountId || null).run();
}

// A note on the asset in Jira, so its history there says what the hub did.
async function jiraNote(env, key, line) {
  try {
    await jira(env, `/rest/api/3/issue/${key}/comment`, { method: 'POST', body: JSON.stringify({ body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: line }] }] } }) });
  } catch (err) { console.warn(`Asset note on ${key}:`, err.message); }
}

// Moving an asset through the workflow to a state, one allowed step at a time.
async function moveTo(env, key, target) {
  const a = await env.DB.prepare('SELECT status FROM assets WHERE key = ?').bind(key).first();
  let at = stateOf(a?.status);
  if (at === target) return [];
  // The way there by the workflow's own steps.
  const seen = new Set([at]); const queue = [[at]]; let path = null;
  while (queue.length && !path) {
    const p = queue.shift();
    for (const n of GRAPH[p[p.length - 1]] || []) { if (seen.has(n)) continue; seen.add(n); const q = [...p, n]; if (n === target) { path = q; break; } queue.push(q); }
  }
  const steps = path ? path.slice(1) : [target];
  const done = [];
  for (const step of steps) {
    const { transitions = [] } = await jira(env, `/rest/api/3/issue/${key}/transitions`);
    // A direct way to the end, where Jira offers one, is taken.
    const direct = transitions.find((t) => stateOf(t.to?.name) === target);
    const t = direct || transitions.find((x) => stateOf(x.to?.name) === step);
    if (!t) {
      // No way there in the regular flow: through Admin, straight to the end.
      const via = await moveViaAdmin((p, i) => jira(env, p, i), key, (x) => stateOf(x.to?.name) === target, { offered: transitions });
      if (via) { done.push('Admin', via.to?.name || target); at = target; break; }
      const offered = transitions.map((x) => x.to?.name).filter(Boolean).join(', ') || 'nothing';
      throw bad(`Jira won't move ${key} to ${STATES.find(([k]) => k === step)[2]} from where it is (it offers: ${offered}).`, 409);
    }
    await jira(env, `/rest/api/3/issue/${key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: t.id } }) });
    done.push(t.to?.name || step);
    at = stateOf(t.to?.name);
    if (at === target) break;
  }
  return done;
}

async function assetOr404(env, key) {
  const k = String(key || '').toUpperCase();
  if (!new RegExp(`^${PROJECT}-\\d+$`).test(k)) throw bad('That isn\'t an asset.');
  const a = await env.DB.prepare('SELECT * FROM assets WHERE key = ?').bind(k).first();
  if (!a) throw bad(`${k} isn't in the register.`, 404);
  return a;
}

// The fields Jira gets from what's typed in, drop-downs extended where something's new to them.
async function jiraFields(env, input, m, notes) {
  const set = {};
  const put = (k, v) => { if (m.fields[k] && v !== undefined) set[m.fields[k].id] = v; };
  if (input.summary !== undefined) set.summary = text(input.summary, 240);
  for (const k of Object.keys(CHOICE_FIELDS)) if (input[k] !== undefined) Object.assign(set, text(input[k]) ? (await choiceValue(env, m, k, text(input[k]), notes)).set : { [m.fields[k]?.id || '_']: null });
  if (input.make !== undefined || input.model !== undefined) {
    const mm = await makeModelValue(env, m, text(input.make), text(input.model), notes);
    Object.assign(set, text(input.make) ? mm.set : { [m.fields.makeModel?.id || '_']: null });
  }
  if (input.serial !== undefined) put('serial', text(input.serial, 120));
  if (input.name !== undefined) put('name', text(input.name, 120));
  for (const [k, f] of [['purchaseDate', 'purchased'], ['warrantyEnd', 'warranty'], ['dateIssued', 'issued']]) if (input[k] !== undefined) put(f, day(input[k]));
  if (input.price !== undefined) put('price', money(input.price));
  delete set._;
  return set;
}
const HUB_ONLY = { lifeMonths: 'life_months', eolDate: 'eol_date', notes: 'notes' };
async function hubFields(env, key, input, viewer) {
  const sets = [];
  const vals = [];
  if (input.notes !== undefined) { sets.push('notes = ?'); vals.push(text(input.notes, 2000)); }
  if (canManage(viewer)) {
    if (input.lifeMonths !== undefined) { const n = Number(input.lifeMonths); sets.push('life_months = ?'); vals.push(Number.isFinite(n) && n > 0 ? Math.round(n) : null); }
    if (input.eolDate !== undefined) { sets.push('eol_date = ?'); vals.push(day(input.eolDate)); }
  }
  if (sets.length) await env.DB.prepare(`UPDATE assets SET ${sets.join(', ')} WHERE key = ?`).bind(...vals, key).run();
}

export async function create(env, viewer, input = {}) {
  mustSee(viewer);
  const summary = text(input.summary, 240);
  if (!summary) throw bad('Give it a short name, such as "Dell laptop - Service".');
  if (!text(input.category)) throw bad('Choose its category.');
  // Cost and dates are for those who manage assets; anyone else's are left for them to fill in.
  if (!canManage(viewer)) { delete input.price; delete input.lifeMonths; delete input.eolDate; }
  const m = await meta(env);
  const notes = { added: [], warn: [] };
  const fields = await jiraFields(env, { ...input, dateIssued: undefined }, m, notes);
  const made = await jira(env, '/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields: { project: { key: PROJECT }, issuetype: { id: m.typeId }, ...fields } }) });
  const key = made.key;
  await readOne(env, key).catch(() => env.DB.prepare('INSERT OR IGNORE INTO assets (key, summary, status, category, synced_at) VALUES (?, ?, ?, ?, ?)').bind(key, summary, 'Asset Registered', text(input.category), nowIso()).run());
  await hubFields(env, key, input, viewer);
  await event(env, key, 'created', viewer, notes.added.length ? `New in Jira's lists: ${notes.added.join(', ')}` : null);
  await jiraNote(env, key, `Added to the asset register from Promtek Hub by ${whoOf(viewer)}.`);
  // Given to someone as it's added.
  if (input.assigneeId && canManage(viewer)) {
    const r = await assign(env, viewer, { key, accountId: input.assigneeId, issued: input.dateIssued || today() });
    notes.warn.push(...(r.warn || []));
  }
  return { key, warn: notes.warn, added: notes.added, ...(await get(env, viewer, key)) };
}

export async function update(env, viewer, input = {}) {
  mustManage(viewer);
  const a = await assetOr404(env, input.key);
  const m = await meta(env);
  const notes = { added: [], warn: [] };
  const fields = await jiraFields(env, { ...input, dateIssued: input.dateIssued }, m, notes);
  if (Object.keys(fields).length) await jira(env, `/rest/api/3/issue/${a.key}`, { method: 'PUT', body: JSON.stringify({ fields }) });
  await hubFields(env, a.key, input, viewer);
  await readOne(env, a.key).catch(() => null);
  await event(env, a.key, 'edited', viewer, notes.added.length ? `New in Jira's lists: ${notes.added.join(', ')}` : null);
  return { warn: notes.warn, added: notes.added, ...(await get(env, viewer, a.key)) };
}

// Given to someone: Jira's assignee, the date issued, and moved to Asset Assigned.
export async function assign(env, viewer, { key, accountId, issued = null, location = null }) {
  mustManage(viewer);
  const a = await assetOr404(env, key);
  const emp = await env.DB.prepare('SELECT account_id, name FROM employees WHERE account_id = ?').bind(String(accountId || '')).first();
  if (!emp) throw bad('Choose who it\'s going to.');
  const state = stateOf(a.status);
  if (['retired', 'disposed'].includes(state)) throw bad(`${a.key} is ${state}, so it can't be given to anyone.`, 409);
  const m = await meta(env);
  const notes = { added: [], warn: [] };
  const fields = { assignee: { accountId: emp.account_id } };
  if (m.fields.issued) fields[m.fields.issued.id] = day(issued) || today();
  if (location) Object.assign(fields, (await choiceValue(env, m, 'location', text(location), notes)).set);
  await jira(env, `/rest/api/3/issue/${a.key}`, { method: 'PUT', body: JSON.stringify({ fields }) });
  if (state === 'registered') await moveTo(env, a.key, 'assigned');
  await readOne(env, a.key).catch(() => null);
  const from = a.assignee_name && a.assignee_id !== emp.account_id ? ` (from ${a.assignee_name})` : '';
  await event(env, a.key, 'assigned', viewer, `To ${emp.name}${from}`);
  await jiraNote(env, a.key, `Assigned to ${emp.name} from Promtek Hub by ${whoOf(viewer)}.`);
  try {
    const N = await import('./notify.js');
    await N.toPerson(env, emp.account_id, { tile: 'assets', kind: 'asset-assigned', dedupe: `asset-assigned:${a.key}:${emp.account_id}:${today()}`,
      subject: `${a.key} ${a.summary} has been assigned to you`, body: `${a.summary} (${a.key}) is now yours to look after. It's under Assets, Yours, where you can ask for maintenance or support.`, link: `#/assets?key=${a.key}`, ref: { key: a.key } });
  } catch (err) { console.warn('Asset assigned notice:', err.message); }
  return { warn: notes.warn, ...(await get(env, viewer, a.key)) };
}

// Handed back: no one has it now. Jira's workflow has no way back to Asset Registered unless one's been added.
export async function unassign(env, viewer, { key, location = null, note = null }) {
  mustManage(viewer);
  const a = await assetOr404(env, key);
  const m = await meta(env);
  const notes = { added: [], warn: [] };
  const fields = { assignee: null };
  if (location) Object.assign(fields, (await choiceValue(env, m, 'location', text(location), notes)).set);
  await jira(env, `/rest/api/3/issue/${a.key}`, { method: 'PUT', body: JSON.stringify({ fields }) });
  let moved = false;
  if (stateOf(a.status) === 'assigned') {
    const { transitions = [] } = await jira(env, `/rest/api/3/issue/${a.key}/transitions`);
    const back = transitions.find((t) => stateOf(t.to?.name) === 'registered');
    if (back) { await jira(env, `/rest/api/3/issue/${a.key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: back.id } }) }); moved = true; }
    else if (await moveViaAdmin((p, i) => jira(env, p, i), a.key, (t) => stateOf(t.to?.name) === 'registered', { offered: transitions }).catch(() => null)) moved = true;
    else notes.warn.push('Jira\'s workflow has no way back from Asset Assigned to Asset Registered, so it\'s still Asset Assigned, with no one assigned. Adding that step to the workflow in Jira lets the hub move it back.');
  }
  await readOne(env, a.key).catch(() => null);
  await event(env, a.key, 'returned', viewer, [a.assignee_name ? `From ${a.assignee_name}` : null, location ? `to ${location}` : null, text(note, 300)].filter(Boolean).join(', ') || null);
  await jiraNote(env, a.key, `Handed back${a.assignee_name ? ` by ${a.assignee_name}` : ''}, recorded in Promtek Hub by ${whoOf(viewer)}.${note ? ` ${note}` : ''}`);
  return { warn: notes.warn, moved, ...(await get(env, viewer, a.key)) };
}

// Maintenance or a repair needed: from IT Support (with its ticket) or the register. The person it's
// assigned to, or someone who manages assets.
export async function maintenance(env, viewer, { key, ticketKey = null, note = null }) {
  mustSee(viewer);
  const a = await assetOr404(env, key);
  if (!canManage(viewer) && a.assignee_id !== viewer.accountId) throw bad('Maintenance is asked for by the person the asset\'s assigned to, or IT.', 403);
  const state = stateOf(a.status);
  if (['retired', 'disposed'].includes(state)) throw bad(`${a.key} is ${state}.`, 409);
  if (state === 'registered') throw bad(`${a.key} isn't assigned to anyone yet, and Jira's workflow only sends an assigned asset for maintenance. Assign it first.`, 409);
  if (state !== 'maintenance') await moveTo(env, a.key, 'maintenance');
  await env.DB.prepare('UPDATE assets SET ticket_key = COALESCE(?, ticket_key) WHERE key = ?').bind(ticketKey, a.key).run();
  await readOne(env, a.key).catch(() => null);
  await event(env, a.key, 'maintenance', viewer, text(note, 500), ticketKey);
  try {
    const N = await import('./notify.js');
    for (const p of await managers(env)) {
      await N.toPerson(env, p.account_id, { tile: 'assets', kind: 'asset-maintenance', dedupe: `asset-maintenance:${a.key}:${ticketKey || today()}`,
        subject: `${a.key} ${a.summary} needs maintenance`, body: `${whoOf(viewer)} asked for maintenance on ${a.summary} (${a.key})${ticketKey ? `, IT ticket ${ticketKey}` : ''}.${note ? `\n\n${note}` : ''}`, link: `#/assets?key=${a.key}`, ref: { key: a.key } });
    }
  } catch (err) { console.warn('Asset maintenance notice:', err.message); }
  return get(env, viewer, a.key);
}

// The repair's done: back to its person (Repair Successful), or it can't be mended (Repair Unsuccessful, so retired).
export async function repaired(env, viewer, { key, ok, note = null }) {
  mustManage(viewer);
  const a = await assetOr404(env, key);
  if (stateOf(a.status) !== 'maintenance') throw bad(`${a.key} isn't waiting on maintenance.`, 409);
  if (ok) {
    await moveTo(env, a.key, 'assigned');
    await env.DB.prepare('UPDATE assets SET ticket_key = NULL WHERE key = ?').bind(a.key).run();
    await event(env, a.key, 'repaired', viewer, text(note, 500), a.ticket_key);
    await jiraNote(env, a.key, `Repair successful, recorded in Promtek Hub by ${whoOf(viewer)}.${note ? ` ${note}` : ''}`);
  } else {
    await moveTo(env, a.key, 'retired');
    await env.DB.prepare('UPDATE assets SET ticket_key = NULL, retired_at = ?, retired_by = ?, retire_reason = ? WHERE key = ?').bind(nowIso(), whoOf(viewer), text(note, 500) || 'Repair unsuccessful', a.key).run();
    await event(env, a.key, 'retired', viewer, `Repair unsuccessful${note ? `: ${note}` : ''}`, a.ticket_key);
    await jiraNote(env, a.key, `Repair unsuccessful, so retired. Recorded in Promtek Hub by ${whoOf(viewer)}.${note ? ` ${note}` : ''}`);
  }
  await readOne(env, a.key).catch(() => null);
  return get(env, viewer, a.key);
}

// Taken out of use: through maintenance if Jira's workflow has no direct way.
export async function retire(env, viewer, { key, reason }) {
  mustManage(viewer);
  const a = await assetOr404(env, key);
  const why = text(reason, 500);
  if (!why) throw bad('Say why it\'s being retired.');
  if (['retired', 'disposed'].includes(stateOf(a.status))) throw bad(`${a.key} is already ${stateOf(a.status)}.`, 409);
  const steps = await moveTo(env, a.key, 'retired');
  await env.DB.prepare('UPDATE assets SET retired_at = ?, retired_by = ?, retire_reason = ?, ticket_key = NULL WHERE key = ?').bind(nowIso(), whoOf(viewer), why, a.key).run();
  await readOne(env, a.key).catch(() => null);
  await event(env, a.key, 'retired', viewer, why);
  await jiraNote(env, a.key, `Retired from Promtek Hub by ${whoOf(viewer)}: ${why}`);
  return { steps, ...(await get(env, viewer, a.key)) };
}

// Gone for good, and how: recorded for the ISMS, data wiped or destroyed first.
export const DISPOSAL_METHODS = ['Recycled (WEEE)', 'Sold', 'Donated', 'Returned to supplier or lessor', 'Destroyed', 'Lost or stolen', 'Other'];
export async function dispose(env, viewer, { key, method, date = null, ref = null, wiped = null, note = null }) {
  mustManage(viewer);
  const a = await assetOr404(env, key);
  if (stateOf(a.status) !== 'retired') throw bad(`${a.key} has to be retired before it's disposed of.`, 409);
  if (!DISPOSAL_METHODS.includes(method)) throw bad('Choose how it was disposed of.');
  await moveTo(env, a.key, 'disposed');
  const on = day(date) || today();
  await env.DB.prepare('UPDATE assets SET disposed_at = ?, disposed_by = ?, disposal_method = ?, disposal_ref = ?, data_wiped = ? WHERE key = ?')
    .bind(on, whoOf(viewer), method, text(ref, 200), wiped == null ? null : wiped ? 1 : 0, a.key).run();
  await readOne(env, a.key).catch(() => null);
  const line = [method, `on ${on}`, wiped === true ? 'data wiped or destroyed' : wiped === false ? 'no data on it' : null, ref ? `ref ${text(ref, 200)}` : null, text(note, 300)].filter(Boolean).join(', ');
  await event(env, a.key, 'disposed', viewer, line);
  await jiraNote(env, a.key, `Disposed of (${line}), recorded in Promtek Hub by ${whoOf(viewer)}.`);
  return get(env, viewer, a.key);
}

export async function settings(env, viewer) {
  mustManage(viewer);
  const s = await settingsOf(env);
  const added = (await env.DB.prepare('SELECT kind, value, parent, category, created_at, created_by FROM asset_choices ORDER BY kind, value').all()).results || [];
  let jiraFields = null;
  try { const m = await meta(env); jiraFields = Object.entries(FIELDS).map(([k, name]) => ({ name, found: Boolean(m.fields[k]), kind: m.fields[k]?.kind || null })); } catch (err) { jiraFields = { error: err.message }; }
  return { ...s, added, jiraFields, syncedAt: await getState(env, 'assets_synced_at'), fullAt: await getState(env, 'assets_full_at') };
}
export async function setSettings(env, viewer, input = {}) {
  mustManage(viewer);
  const s = await settingsOf(env);
  if (input.lifeByCategory && typeof input.lifeByCategory === 'object') {
    s.lifeByCategory = Object.fromEntries(Object.entries(input.lifeByCategory).map(([k, v]) => [text(k, 120), Math.round(Number(v))]).filter(([k, v]) => k && Number.isFinite(v) && v > 0 && v <= 600));
  }
  if (input.warnDays !== undefined) { const n = Math.round(Number(input.warnDays)); if (!(n >= 1 && n <= 365)) throw bad('Warn between 1 and 365 days ahead.'); s.warnDays = n; }
  await setState(env, 'asset_settings', JSON.stringify(s));
  if (input.sync) await sync(env, { full: true });
  return settings(env, viewer);
}

// ---------- reminders ----------

async function managers(env) {
  const config = await loadAccessConfig(env);
  const admins = (env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const staff = (await env.DB.prepare("SELECT * FROM employees WHERE active = 1 AND email IS NOT NULL AND account_id NOT LIKE 'pending%'").all()).results || [];
  return staff.filter((e) => { const a = access(e, { config, fallbackAdmin: admins.includes(String(e.email).toLowerCase()) }); return a.isAdmin || a.can.assetsManage; });
}

// Once a day: warranties and end of life coming up, and repairs whose IT ticket is resolved.
export async function daily(env) {
  const s = await settingsOf(env);
  const rows = (await env.DB.prepare("SELECT * FROM assets WHERE gone = 0").all()).results || [];
  const soon = (d) => d && (Date.parse(`${d}T12:00:00Z`) - Date.now()) / 86_400_000 <= s.warnDays && (Date.parse(`${d}T12:00:00Z`) - Date.now()) / 86_400_000 >= -1;
  const live = rows.filter((a) => !['retired', 'disposed'].includes(stateOf(a.status)));
  const warranty = live.filter((a) => soon(a.warranty_end));
  const eol = live.filter((a) => soon(valueOf(a, s).eol));
  // Repairs waiting: their IT ticket resolved in Jira.
  const waiting = live.filter((a) => stateOf(a.status) === 'maintenance' && a.ticket_key);
  let resolved = [];
  if (waiting.length) {
    try {
      const done = await searchJql(env, `key in (${waiting.map((a) => a.ticket_key).join(', ')}) AND statusCategory = Done`, ['status'], { limit: 90 });
      const keys = new Set(done.map((i) => i.key));
      resolved = waiting.filter((a) => keys.has(a.ticket_key));
    } catch (err) { console.warn('Asset repair tickets:', err.message); }
  }
  if (!warranty.length && !eol.length && !resolved.length) return { sent: 0 };
  const N = await import('./notify.js');
  let sent = 0;
  for (const p of await managers(env)) {
    for (const a of warranty) sent += await N.toPerson(env, p.account_id, { tile: 'assets', kind: 'asset-due', dedupe: `asset-warranty:${a.key}:${a.warranty_end}`, subject: `${a.key} ${a.summary}: warranty ends ${a.warranty_end}`, body: `The warranty on ${a.summary} (${a.key}) ends on ${a.warranty_end}.`, link: `#/assets?key=${a.key}`, ref: { key: a.key } }) ? 1 : 0;
    for (const a of eol) { const e = valueOf(a, s).eol; sent += await N.toPerson(env, p.account_id, { tile: 'assets', kind: 'asset-due', dedupe: `asset-eol:${a.key}:${e}`, subject: `${a.key} ${a.summary}: end of life ${e}`, body: `${a.summary} (${a.key}) reaches the end of its useful life on ${e}. Plan its replacement, then retire it.`, link: `#/assets?key=${a.key}`, ref: { key: a.key } }) ? 1 : 0; }
    for (const a of resolved) sent += await N.toPerson(env, p.account_id, { tile: 'assets', kind: 'asset-repair', dedupe: `asset-repair:${a.key}:${a.ticket_key}`, subject: `${a.key} ${a.summary}: ${a.ticket_key} is resolved`, body: `IT ticket ${a.ticket_key} for ${a.summary} (${a.key}) is resolved. Mark the repair successful (back to its person) or unsuccessful (retired).`, link: `#/assets?key=${a.key}`, ref: { key: a.key } }) ? 1 : 0;
  }
  return { sent, warranty: warranty.length, eol: eol.length, resolved: resolved.length };
}

// For IT Support: the assets assigned to someone, from the register.
export async function assignedTo(env, accountId, query = '') {
  const q = String(query || '').trim().toLowerCase();
  const rows = q
    ? (await env.DB.prepare("SELECT * FROM assets WHERE gone = 0 AND (LOWER(summary) LIKE ? OR LOWER(key) LIKE ? OR LOWER(COALESCE(serial, '')) LIKE ? OR LOWER(COALESCE(name, '')) LIKE ?) ORDER BY updated_at DESC LIMIT 25").bind(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`).all()).results || []
    : (await env.DB.prepare('SELECT * FROM assets WHERE gone = 0 AND assignee_id = ? ORDER BY updated_at DESC').bind(String(accountId || '')).all()).results || [];
  return rows.filter((a) => !['retired', 'disposed'].includes(stateOf(a.status)));
}
