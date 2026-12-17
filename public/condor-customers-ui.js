// Condor customers: which version of Condor each customer is on (and has been on), how it's hosted, and
// the Condor products they have. Everyone outside the Condor team sees this when they open Condor; the
// Condor team have it as their Customers tab, and keep it up to date. Anyone can download a customer's
// Condor Products document.

import { TIERS, ROWS, ADDONS, MARKS, MARK_NAMES, HOSTING, TIER_IDS, columnFor, productsText } from './condor-products.js';

let H = null; // helpers from the hub: api, esc, toast, saveFile, render
const view = document.getElementById('view');
const S = { data: null, error: null, search: '', version: '', hosting: '', show: 'list', open: null, draft: null, saving: false, making: null, importing: false, note: null, versionsOpen: false, versionsDraft: null };

export function init(helpers) {
  if (H) { H = helpers; return; }
  H = helpers;
  view.addEventListener('click', (e) => { if (here()) onClick(e); });
  view.addEventListener('change', (e) => { if (here()) onChange(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
}
const here = () => location.hash.startsWith('#/condor') && view.querySelector('[data-cc-root]');
const esc = (s) => H.esc(s);
const post = (path, body) => H.api(`/api/condor-sites/${path}`, { method: 'POST', body: JSON.stringify(body || {}) });
// Whether they had a version in Condor cloud: blue in the versions spreadsheet.
const onCloud = (s, v) => (s.cloud || []).some((x) => String(x).toLowerCase() === String(v).toLowerCase());
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

async function load() {
  try { S.data = await H.api('/api/condor-sites'); S.error = null; } catch (err) { S.error = err.message; }
}
export function reset() { S.data = null; }

// ---------- pieces ----------
const tierName = (id) => TIERS.find((t) => t.id === id)?.name || '';
const versionChip = (v, current = true) => (v ? `<span class="cc-ver${current ? ' cc-ver-now' : ''}">${esc(v)}</span>` : '<span class="muted">Not known</span>');
const hostLink = (h) => (h ? `<a href="https://${esc(h)}" target="_blank" rel="noopener" class="cc-host">${esc(h)}</a>` : '');
const markHtml = (v, users) => (users ? `<b>${esc(v)}</b>` : `<span class="cc-mark cc-mark-${v}" title="${esc(MARK_NAMES[v] || '')}">${MARKS[v] || ''}</span>`);

function shown() {
  const q = S.search.trim().toLowerCase();
  return (S.data?.sites || []).filter((s) => (!S.version || (S.version === '-' ? !s.version : sameName(s.version, S.version)))
    && (!S.hosting || (S.hosting === '-' ? !s.hosting : s.hosting === S.hosting))
    && (!q || [s.name, s.short_name, s.host, s.customer_name, s.version, tierName(s.tier)].some((x) => String(x || '').toLowerCase().includes(q))));
}

// How many customers are on each version, newest first.
function summaryHtml(sites) {
  const order = S.data.versions;
  const counts = new Map();
  for (const s of sites) counts.set(s.version || '', (counts.get(s.version || '') || 0) + 1);
  const keys = [...counts.keys()].sort((a, b) => (b ? order.findIndex((x) => sameName(x, b)) : -2) - (a ? order.findIndex((x) => sameName(x, a)) : -2));
  const max = Math.max(1, ...counts.values());
  const cloud = sites.filter((s) => s.hosting === 'cloud').length, prem = sites.filter((s) => s.hosting === 'onprem').length;
  return `<div class="card cc-summary">
    <div class="cc-totals"><div><b>${sites.length}</b><span>customers on Condor</span></div><div><b>${cloud}</b><span>in the cloud</span></div><div><b>${prem}</b><span>on premises</span></div></div>
    <div class="cc-bars" role="list" aria-label="Customers on each version">${keys.map((k) => `<button class="cc-bar${S.version === (k || '-') ? ' on' : ''}" role="listitem" data-cc-version-pick="${esc(k || '-')}" title="Show only these">
      <span class="cc-bar-name">${k ? esc(k) : 'Not known'}</span><span class="cc-bar-track"><span style="width:${Math.round((counts.get(k) / max) * 100)}%"></span></span><span class="cc-bar-n">${counts.get(k)}</span></button>`).join('')}</div>
  </div>`;
}

function barHtml() {
  const v = S.data.versions;
  return `<div class="qs-bar cc-bar-row">
    <span class="segment" role="group" aria-label="Show"><button class="seg${S.show === 'list' ? ' on' : ''}" data-cc-show="list">Customers</button><button class="seg${S.show === 'history' ? ' on' : ''}" data-cc-show="history">Version history</button></span>
    <input type="search" data-cc-search placeholder="Search customer, site or version" value="${esc(S.search)}" aria-label="Search">
    <label>Version<select data-cc-filter="version"><option value="">All</option>${[...v].reverse().map((x) => `<option${sameName(S.version, x) ? ' selected' : ''}>${esc(x)}</option>`).join('')}<option value="-"${S.version === '-' ? ' selected' : ''}>Not known</option></select></label>
    <label>Hosting<select data-cc-filter="hosting"><option value="">All</option>${Object.entries(HOSTING).map(([k, l]) => `<option value="${k}"${S.hosting === k ? ' selected' : ''}>${l}</option>`).join('')}<option value="-"${S.hosting === '-' ? ' selected' : ''}>Not known</option></select></label>
    <button class="btn secondary" data-cc-excel>Download as Excel</button>
    ${S.data.canEdit ? '<button class="btn" data-cc-add>Add a customer</button>' : ''}
  </div>`;
}

// ---------- the list ----------
function listHtml(sites) {
  const rows = sites.map((s) => {
    const open = S.open === s.id;
    return `<tr class="qs-row${open ? ' on' : ''}" data-cc-open="${s.id}" tabindex="0">
      <td><b>${esc(s.name)}</b>${s.host ? `<small class="muted">${esc(s.host)}</small>` : ''}</td>
      <td>${HOSTING[s.hosting] || '<span class="muted">—</span>'}</td>
      <td>${versionChip(s.version)}</td>
      <td>${esc(productsText(s)) || '<span class="muted">Not set</span>'}</td>
      <td class="num"><button class="btn secondary small" data-cc-doc="${s.id}"${S.making === s.id ? ' disabled' : ''}>${S.making === s.id ? 'Making…' : 'Products document'}</button></td>
    </tr>${open ? `<tr class="qs-detail-row"><td colspan="5">${detailHtml(s)}</td></tr>` : ''}`;
  }).join('');
  return `<div class="card qs-table-card"><div class="table-wrap"><table class="qs-table cc-table">
    <thead><tr><th>Customer</th><th>Hosting</th><th>Version</th><th>Condor products</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" class="muted">No customers match.</td></tr>'}</tbody></table></div>
    <p class="help">Click a customer for the products they have and the versions they've been on. Products document downloads the Condor Products document with a column for that customer.</p></div>`;
}

// The versions spreadsheet's layout: a row per customer, a column per version, filled where they've had it.
function historyHtml(sites) {
  const v = S.data.versions;
  const head = v.map((x) => `<th class="cc-hv"><span>${esc(x)}</span></th>`).join('');
  const rows = sites.map((s) => {
    const had = new Set((s.history || []).map((x) => x.toLowerCase()));
    return `<tr data-cc-open="${s.id}" class="qs-row" tabindex="0"><td><b>${esc(s.name)}</b>${s.host ? `<small class="muted">${esc(s.host)}</small>` : ''}</td><td>${HOSTING[s.hosting] || ''}</td>
      ${v.map((x) => { const now = sameName(s.version, x); return `<td class="cc-hc${had.has(x.toLowerCase()) || now ? (onCloud(s, x) ? ' cc-had cc-cloud' : ' cc-had') : ''}${now ? ' cc-now' : ''}" title="${esc(x)}${now ? ': current' : had.has(x.toLowerCase()) ? ': had it' : ''}${onCloud(s, x) ? ', in the cloud' : ''}">${now ? '●' : ''}</td>`; }).join('')}</tr>`;
  }).join('');
  return `<div class="card qs-table-card"><div class="table-wrap"><table class="qs-table cc-history">
    <thead><tr><th>Customer</th><th>Hosting</th>${head}</tr></thead><tbody>${rows || `<tr><td colspan="${v.length + 2}" class="muted">No customers match.</td></tr>`}</tbody></table></div>
    <p class="help">Filled where a customer has been on that version, green on premises and blue in Condor cloud; ● is the version they're on now.</p></div>`;
}

// ---------- one customer ----------
function productsTableHtml(site, editing) {
  const col = columnFor(site);
  return `<table class="cc-products"><thead><tr><th>Product</th><th>${esc(site.short_name || site.name)}</th>${editing ? '<th>Set by hand</th>' : ''}</tr></thead><tbody>
    ${col.map((c) => `<tr${c.byHand ? ' class="cc-byhand"' : ''}><td>${esc(c.row.label)}</td><td class="cc-mark-cell">${markHtml(c.value, c.row.users)}</td>
      ${editing ? `<td>${c.row.users ? '<span class="muted small">From the users box</span>' : `<select data-cc-override="${c.row.id}"><option value="">From the tier</option>${Object.entries(MARK_NAMES).map(([k, l]) => `<option value="${k}"${(S.draft.overrides || {})[c.row.id] === k ? ' selected' : ''}>${MARKS[k]} ${l}</option>`).join('')}</select>`}</td>` : ''}</tr>`).join('')}
  </tbody></table>
  <p class="help cc-key">${Object.entries(MARK_NAMES).map(([k, l]) => `${MARKS[k]} ${l}`).join(' · ')}</p>`;
}

function versionsStripHtml(site) {
  const had = new Set((site.history || []).map((x) => x.toLowerCase()));
  return `<div class="cc-strip">${S.data.versions.map((x) => { const now = sameName(site.version, x); return `<span class="cc-step${had.has(x.toLowerCase()) || now ? ' had' : ''}${(had.has(x.toLowerCase()) || now) && onCloud(site, x) ? ' cloud' : ''}${now ? ' now' : ''}"${onCloud(site, x) ? ' title="In Condor cloud"' : ''}>${esc(x)}</span>`; }).join('')}</div>`;
}

function detailHtml(site) {
  const editing = S.data.canEdit && S.draft?.id === site.id;
  const s = editing ? { ...site, ...S.draft } : site;
  return `<div class="cc-detail${editing ? ' cc-editing' : ''}">
    <div class="cc-detail-main">
      <div class="qs-detail-head"><h3 style="margin:0">${esc(site.name)}</h3>
        <span class="row">${S.data.canEdit && !editing ? `<button class="btn secondary small" data-cc-edit="${site.id}">Change</button>` : ''}<button class="btn small" data-cc-doc="${site.id}"${S.making === site.id ? ' disabled' : ''}>${S.making === site.id ? 'Making…' : 'Download Condor Products document'}</button></span></div>
      ${editing ? formHtml(s) : `<dl class="cc-facts">
        <div><dt>Version</dt><dd>${versionChip(site.version)}</dd></div>
        <div><dt>Hosting</dt><dd>${HOSTING[site.hosting] || '—'}${site.host ? ` · ${hostLink(site.host)}` : ''}</dd></div>
        <div><dt>Condor products</dt><dd>${esc(productsText(site)) || 'Not set'}</dd></div>
        ${site.customer_name ? `<div><dt>Customer in the hub</dt><dd><button class="linklike" data-cc-cust="${esc(site.project_key)}">${esc(site.customer_name)}</button></dd></div>` : ''}
        ${site.notes ? `<div class="cc-notes"><dt>Notes</dt><dd>${esc(site.notes).replace(/\n/g, '<br>')}</dd></div>` : ''}
      </dl>`}
      ${editing ? '' : `<h4>Versions they've been on</h4>${versionsStripHtml(s)}`}
      ${site.updated_by && site.updated_at ? `<p class="help">Last changed by ${esc(site.updated_by)}, ${new Date(site.updated_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.</p>` : ''}
    </div>
    <div class="cc-detail-side">${productsTableHtml(s, editing)}</div>
  </div>`;
}

function formHtml(s) {
  const d = S.draft;
  const tierAt = TIER_IDS.indexOf(d.tier);
  const versions = S.data.versions;
  return `<div class="cc-form">
    <label>Name<input data-cc-field="name" value="${esc(d.name || '')}" maxlength="120"></label>
    <label>Name in the document's table<input data-cc-field="short_name" value="${esc(d.short_name || '')}" maxlength="40" placeholder="${esc(d.name || '')}"><small class="muted">A short name fits the column best, like AkzoNobel IP.</small></label>
    <label>Customer in the hub<select data-cc-field="project_key"><option value="">None</option>${(S.data.customers || []).map((c) => `<option value="${esc(c.project_key)}"${d.project_key === c.project_key ? ' selected' : ''}>${esc(c.name || c.project_key)}</option>`).join('')}</select></label>
    <label>Host<input data-cc-field="host" value="${esc(d.host || '')}" placeholder="name.promtek.com"></label>
    <label>Hosting<select data-cc-field="hosting"><option value="">Not known</option>${Object.entries(HOSTING).map(([k, l]) => `<option value="${k}"${d.hosting === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Version now<select data-cc-field="version"><option value="">Not known</option>${[...versions].reverse().map((x) => `<option${sameName(d.version, x) ? ' selected' : ''}>${esc(x)}</option>`).join('')}<option value="__new">A new version…</option></select></label>
    ${d.version === '__new' ? `<label>New version<input data-cc-field="newVersion" value="${esc(d.newVersion || '')}" placeholder="e.g. HIMALAYA" maxlength="40"></label>` : ''}
    <label>Tier<select data-cc-field="tier"><option value="">None</option>${TIERS.map((t) => `<option value="${t.id}"${d.tier === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
    <label>Users<input type="number" min="1" data-cc-field="users" value="${esc(d.users ?? '')}" placeholder="${tierAt >= 0 ? `${ROWS.find((r) => r.users).users[tierAt]}, as the tier` : ''}"></label>
    <fieldset class="cc-addons"><legend>Add-ons they have</legend>${ADDONS.map((a) => {
      const offered = tierAt >= 0 && a.tiers[tierAt] === 'a';
      return `<label class="inline${offered ? '' : ' muted'}"><input type="checkbox" data-cc-addon="${a.id}"${(d.addons || []).includes(a.id) ? ' checked' : ''}${offered ? '' : ' disabled'}> ${esc(a.label.replace(/ add-on.*$/, ''))}</label>`;
    }).join('')}<small class="muted">Only the add-ons their tier can have can be ticked.</small></fieldset>
    <details class="cc-had"${d.historyOpen ? ' open' : ''}><summary>Versions they've been on</summary><div class="cc-had-list">${versions.map((x) => { const had = (d.history || []).some((h) => sameName(h, x)); return `<span class="cc-had-one"><label class="inline"><input type="checkbox" data-cc-had="${esc(x)}"${had ? ' checked' : ''}> ${esc(x)}</label>${had ? `<label class="inline small cc-cloud-tick"><input type="checkbox" data-cc-cloud="${esc(x)}"${onCloud(d, x) ? ' checked' : ''}> cloud</label>` : ''}</span>`; }).join('')}</div><small class="muted">Tick cloud for the versions they had in Condor cloud.</small></details>
    <label class="cc-notes">Notes<textarea data-cc-field="notes" rows="2" maxlength="2000">${esc(d.notes || '')}</textarea></label>
    <div class="row cc-form-actions"><button class="btn" data-cc-save${S.saving ? ' disabled' : ''}>${S.saving ? 'Saving…' : 'Save'}</button><button class="btn secondary" data-cc-cancel>Cancel</button>
      ${d.id ? `<button class="linklike bad" data-cc-remove="${d.id}">Remove this customer</button>` : ''}</div>
  </div>`;
}

function newHtml() {
  if (S.draft?.id !== 0) return '';
  const s = { ...S.draft, history: S.draft.history || [] };
  return `<div class="card cc-new"><h3 style="margin-top:0">Add a customer</h3><div class="cc-detail cc-editing"><div class="cc-detail-main">${formHtml(s)}</div><div class="cc-detail-side">${productsTableHtml(s, true)}</div></div></div>`;
}

// ---------- the Condor team's upkeep ----------
function upkeepHtml() {
  if (!S.data.canEdit) return '';
  const vd = S.versionsDraft || S.data.versions;
  return `<details class="card cc-upkeep"${S.versionsOpen ? ' open' : ''} data-cc-upkeep><summary><b>Versions and the versions spreadsheet</b></summary>
    <h4>Condor versions, oldest first</h4>
    <p class="help">The order is the order customers move through them. Add a new release here when it ships.</p>
    <ol class="cc-vlist">${vd.map((x, i) => `<li><span>${esc(x)}</span><button class="icon-btn" data-cc-vmove="${i}:-1" aria-label="Move ${esc(x)} earlier"${i ? '' : ' disabled'}>↑</button><button class="icon-btn" data-cc-vmove="${i}:1" aria-label="Move ${esc(x)} later"${i < vd.length - 1 ? '' : ' disabled'}>↓</button><button class="icon-btn" data-cc-vdrop="${i}" aria-label="Take ${esc(x)} out">×</button></li>`).join('')}</ol>
    <div class="row"><input data-cc-vnew placeholder="New version, e.g. HIMALAYA" maxlength="40"><button class="btn secondary" data-cc-vadd>Add</button>${S.versionsDraft ? '<button class="btn" data-cc-vsave>Save the versions</button><button class="linklike" data-cc-vcancel>Cancel</button>' : ''}</div>
    <h4>Load the versions spreadsheet</h4>
    <p class="help">An Excel file laid out as Customer_Condor_Versions: Organisation, Host and Type, then a column for each version, with a cell coloured where the customer has had that version: green on premises, blue in Condor cloud. Customers are matched by name. New ones are added; for ones already here, the versions they've been on are added to, and a version already set in the hub is kept. Loading it again changes nothing.</p>
    <label class="btn secondary">${S.importing ? 'Loading…' : 'Choose the spreadsheet'}<input type="file" accept=".xlsx" data-cc-import hidden${S.importing ? ' disabled' : ''}></label>
    ${S.note ? `<p class="${S.note.bad ? 'bad' : 'good'}">${esc(S.note.text)}</p>` : ''}
  </details>`;
}

export async function html({ team = false } = {}) {
  if (!S.data) await load();
  if (S.error) return `<div class="card"><p class="bad">${esc(S.error)}</p></div>`;
  const sites = shown();
  return `<div data-cc-root${team ? ' class="cc-team"' : ''}>${summaryHtml(S.data.sites)}${barHtml()}${newHtml()}${S.show === 'history' ? historyHtml(sites) : listHtml(sites)}${upkeepHtml()}</div>`;
}

// ---------- doing things ----------
// Redrawn in place: the page and the customer list stay where they were scrolled to, and a box being used keeps focus.
async function redraw() {
  const y = window.scrollY;
  const boxes = [...view.querySelectorAll('[data-cc-root] .table-wrap')].map((w) => [w.scrollTop, w.scrollLeft]);
  const el = document.activeElement;
  const key = el && view.contains(el) ? ['data-cc-had', 'data-cc-cloud', 'data-cc-addon', 'data-cc-override', 'data-cc-field', 'data-cc-filter'].map((a) => (el.hasAttribute(a) ? `[${a}="${CSS.escape(el.getAttribute(a))}"]` : '')).find(Boolean) : null;
  await H.render();
  view.querySelectorAll('[data-cc-root] .table-wrap').forEach((w, i) => { if (boxes[i]) [w.scrollTop, w.scrollLeft] = boxes[i]; });
  window.scrollTo(0, y);
  if (key) view.querySelector(key)?.focus({ preventScroll: true });
}

function startEdit(site) {
  S.draft = { id: site?.id || 0, name: site?.name || '', short_name: site?.short_name || '', project_key: site?.project_key || '', host: site?.host || '', hosting: site?.hosting || '',
    version: site?.version || '', tier: site?.tier || '', users: site?.users ?? '', addons: [...(site?.addons || [])], overrides: { ...(site?.overrides || {}) }, notes: site?.notes || '', history: [...(site?.history || [])], cloud: [...(site?.cloud || [])] };
}

async function makeDoc(id) {
  const site = S.data.sites.find((s) => s.id === id);
  if (!site || S.making) return;
  S.making = id; await redraw();
  try {
    const D = await import('./condor-doc.js');
    const blob = await D.productsDocument(site);
    await H.saveFile(blob, D.fileName(site));
  } catch (err) { H.toast(err.message); }
  S.making = null; await redraw();
}

async function excel() {
  const { writeBook } = await import('./xlsx-write.js');
  const v = S.data.versions;
  const head = { bold: true, fill: '4285F4', color: 'FFFFFF' };
  const sites = shown();
  const rows = [['Organisation', 'Host', 'Type', 'Version now', 'Condor products', ...v].map((x) => ({ v: x, s: head }))];
  for (const s of sites) {
    const had = new Set((s.history || []).map((x) => x.toLowerCase()));
    rows.push([s.name, s.host ? { v: s.host, link: `https://${s.host}` } : '', s.hosting === 'cloud' ? 'Cloud' : s.hosting === 'onprem' ? 'On Premise' : '', s.version || '', productsText(s),
      ...v.map((x) => { const now = sameName(s.version, x); return had.has(x.toLowerCase()) || now ? { v: now ? '●' : '', s: { fill: onCloud(s, x) ? '4A86E8' : '34A853', color: 'FFFFFF', align: 'center' } } : ''; })]);
  }
  const products = [['Organisation', 'Tier', ...ROWS.map((r) => r.label)].map((x) => ({ v: x, s: { ...head, wrap: true } }))];
  for (const s of sites) products.push([s.name, tierName(s.tier), ...columnFor(s).map((c) => (c.row.users ? c.value : MARKS[c.value]))]);
  const blob = writeBook([
    { name: 'Condor Versions', rows, widths: [24, 28, 12, 12, 40, ...v.map(() => 6)], freeze: { rows: 1, cols: 1 } },
    { name: 'Condor Products', rows: products, widths: [24, 20, ...ROWS.map(() => 12)], freeze: { rows: 1, cols: 1 } },
  ]);
  await H.saveFile(blob, `Customer_Condor_Versions_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

// Blue cells are Condor cloud (green ones on premises): a fill whose blue is well above its red and green.
function isBlue(fill) {
  const m = /([0-9A-F]{6})$/i.exec(String(fill || ''));
  if (!m) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  return b > r + 40 && b > g + 30;
}

// The spreadsheet's header names the versions; a coloured cell under one means the customer has had it.
async function importSheet(file) {
  S.importing = true; S.note = null; await redraw();
  try {
    const { readSheet } = await import('./xlsx-read.js');
    const { rows } = await readSheet(file);
    const head = (rows[0] || []).map((c) => String(c?.value ?? '').trim().replace(/\.0+$/, ''));
    const at = (re) => head.findIndex((h) => re.test(h));
    const nameAt = Math.max(0, at(/^(organisation|organization|customer|name)$/i)), hostAt = at(/^host/i), typeAt = at(/^type|hosting/i);
    const vcols = head.map((h, i) => ({ h, i })).filter(({ h, i }) => h && ![nameAt, hostAt, typeAt].includes(i));
    if (!vcols.length) throw new Error('That spreadsheet has no version columns after Organisation, Host and Type.');
    const out = rows.slice(1).map((r) => ({
      name: String(r[nameAt]?.value ?? '').trim(),
      host: hostAt >= 0 ? String(r[hostAt]?.value ?? '').trim() : '',
      type: typeAt >= 0 ? String(r[typeAt]?.value ?? '').trim() : '',
      had: vcols.filter(({ i }) => r[i]?.fill || String(r[i]?.value ?? '').trim()).map(({ h }) => h),
      cloud: vcols.filter(({ i }) => isBlue(r[i]?.fill)).map(({ h }) => h),
    })).filter((r) => r.name);
    const res = await post('import', { versions: vcols.map((c) => c.h), rows: out });
    S.note = { text: `${res.added} customer${res.added === 1 ? '' : 's'} added and ${res.updated} updated.${res.kept ? ` ${res.kept} kept the version set in the hub, which differs from the spreadsheet's latest.` : ''}` };
    await load();
  } catch (err) { S.note = { bad: true, text: err.message }; }
  S.importing = false; await redraw();
}

async function save() {
  const d = S.draft;
  if (d.version === '__new' && !String(d.newVersion || '').trim()) { H.toast('Type the new version, or choose one.'); return; }
  S.saving = true; await redraw();
  try {
    const body = { ...d };
    if (body.version === '__new') body.version = String(d.newVersion).trim();
    delete body.historyOpen; delete body.newVersion;
    if (!body.id) delete body.id;
    const r = await post('save', body);
    S.draft = null; S.open = r.site?.id ?? S.open;
    await load();
    H.toast('Saved');
  } catch (err) { H.toast(err.message); }
  S.saving = false; await redraw();
}

async function onClick(e) {
  const t = (sel) => e.target.closest(sel);
  if (t('[data-cc-doc]')) { e.stopPropagation(); return makeDoc(Number(t('[data-cc-doc]').dataset.ccDoc)); }
  if (t('[data-cc-cust]')) return H.openCustomer(t('[data-cc-cust]').dataset.ccCust);
  if (t('[data-cc-show]')) { S.show = t('[data-cc-show]').dataset.ccShow; return redraw(); }
  if (t('[data-cc-version-pick]')) { const v = t('[data-cc-version-pick]').dataset.ccVersionPick; S.version = S.version === v ? '' : v; return redraw(); }
  if (t('[data-cc-excel]')) return excel().catch((err) => H.toast(err.message));
  if (t('[data-cc-add]')) { startEdit(null); S.open = null; return redraw(); }
  if (t('[data-cc-edit]')) { startEdit(S.data.sites.find((s) => s.id === Number(t('[data-cc-edit]').dataset.ccEdit))); return redraw(); }
  if (t('[data-cc-cancel]')) { S.draft = null; return redraw(); }
  if (t('[data-cc-save]')) return save();
  if (t('[data-cc-remove]')) {
    const site = S.data.sites.find((s) => s.id === Number(t('[data-cc-remove]').dataset.ccRemove));
    if (!site || !confirm(`Remove ${site.name} from Condor customers?`)) return;
    try { await post('remove', { id: site.id }); S.draft = null; S.open = null; await load(); } catch (err) { H.toast(err.message); }
    return redraw();
  }
  if (t('[data-cc-vmove]')) {
    const [i, d] = t('[data-cc-vmove]').dataset.ccVmove.split(':').map(Number);
    const list = [...(S.versionsDraft || S.data.versions)];
    [list[i], list[i + d]] = [list[i + d], list[i]];
    S.versionsDraft = list; S.versionsOpen = true; return redraw();
  }
  if (t('[data-cc-vdrop]')) { const list = [...(S.versionsDraft || S.data.versions)]; list.splice(Number(t('[data-cc-vdrop]').dataset.ccVdrop), 1); S.versionsDraft = list; S.versionsOpen = true; return redraw(); }
  if (t('[data-cc-vadd]')) {
    const box = view.querySelector('[data-cc-vnew]');
    const v = String(box?.value || '').trim();
    if (!v) return;
    const list = [...(S.versionsDraft || S.data.versions)];
    if (!list.some((x) => sameName(x, v))) list.push(v);
    S.versionsDraft = list; S.versionsOpen = true; return redraw();
  }
  if (t('[data-cc-vcancel]')) { S.versionsDraft = null; return redraw(); }
  if (t('[data-cc-vsave]')) {
    try { const r = await post('versions', { versions: S.versionsDraft }); S.data.versions = r.versions; S.versionsDraft = null; H.toast('Saved'); } catch (err) { H.toast(err.message); }
    return redraw();
  }
  if (t('[data-cc-upkeep] > summary')) { S.versionsOpen = !t('[data-cc-upkeep]').open; return; }
  if (t('.cc-had > summary') && S.draft) { S.draft.historyOpen = !t('.cc-had').open; return; }
  const row = t('[data-cc-open]');
  if (row && !t('.qs-detail-row') && !t('a, button, input, select, textarea, label')) {
    const id = Number(row.dataset.ccOpen);
    S.open = S.open === id ? null : id;
    if (S.draft && S.draft.id !== S.open) S.draft = null;
    if (S.show === 'history') S.show = 'list';
    return redraw();
  }
}

async function onChange(e) {
  const el = e.target;
  if (el.matches('[data-cc-filter]')) { S[el.dataset.ccFilter] = el.value; return redraw(); }
  if (el.matches('[data-cc-import]') && el.files?.[0]) return importSheet(el.files[0]);
  if (!S.draft) return;
  if (el.matches('[data-cc-field]')) {
    const k = el.dataset.ccField;
    S.draft[k] = el.value;
    if (k === 'tier') { const at = TIER_IDS.indexOf(el.value); S.draft.addons = (S.draft.addons || []).filter((a) => at >= 0 && ADDONS.find((x) => x.id === a)?.tiers[at] === 'a'); }
    if (['tier', 'hosting', 'version', 'users', 'short_name', 'name'].includes(k)) return redraw();
    return;
  }
  if (el.matches('[data-cc-addon]')) {
    const set = new Set(S.draft.addons || []);
    if (el.checked) set.add(el.dataset.ccAddon); else set.delete(el.dataset.ccAddon);
    S.draft.addons = [...set]; return redraw();
  }
  if (el.matches('[data-cc-override]')) {
    const o = { ...(S.draft.overrides || {}) };
    if (el.value) o[el.dataset.ccOverride] = el.value; else delete o[el.dataset.ccOverride];
    S.draft.overrides = o; return redraw();
  }
  if (el.matches('[data-cc-had]')) {
    const list = (S.draft.history || []).filter((h) => !sameName(h, el.dataset.ccHad));
    if (el.checked) list.push(el.dataset.ccHad);
    S.draft.history = list; S.draft.historyOpen = true;
    if (!el.checked) S.draft.cloud = (S.draft.cloud || []).filter((h) => !sameName(h, el.dataset.ccHad));
    return redraw();
  }
  if (el.matches('[data-cc-cloud]')) {
    const list = (S.draft.cloud || []).filter((h) => !sameName(h, el.dataset.ccCloud));
    if (el.checked) list.push(el.dataset.ccCloud);
    S.draft.cloud = list; S.draft.historyOpen = true; return redraw();
  }
}

function onInput(e) {
  const el = e.target;
  if (el.matches('[data-cc-search]')) {
    S.search = el.value;
    clearTimeout(onInput.t);
    onInput.t = setTimeout(async () => { const pos = el.selectionStart; await redraw(); const box = view.querySelector('[data-cc-search]'); if (box) { box.focus(); box.setSelectionRange(pos, pos); } }, 200);
    return;
  }
  if (S.draft && el.matches('[data-cc-field]') && ['name', 'short_name', 'host', 'notes', 'users', 'newVersion'].includes(el.dataset.ccField)) S.draft[el.dataset.ccField] = el.value;
}
