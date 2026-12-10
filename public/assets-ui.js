// The asset register tile: every asset, who has it and where it is, its history, and its life from being
// registered to being disposed of. Kept in Jira's ASSET project; the hub reads it, searches it, moves assets
// through their workflow and adds new makes, models and the like to Jira's drop-downs as they're typed.

let H = null;
const S = {
  data: null, at: 0, tab: 'register', q: '', filter: { state: 'active', category: '', location: '', person: '' },
  open: null, detail: null, action: null, form: null, choices: null, busy: false, settings: null, inSettings: false,
};
const STATE_LABEL = { registered: 'Registered', assigned: 'Assigned', maintenance: 'Maintenance required', retired: 'Retired', disposed: 'Disposed' };
const DISPOSAL = ['Recycled (WEEE)', 'Sold', 'Donated', 'Returned to supplier or lessor', 'Destroyed', 'Lost or stolen', 'Other'];

const here = () => location.hash.startsWith('#/assets');
const esc = (v) => H.esc(v ?? '');
const get = (p) => H.api(`/api/assets/${p}`);
const post = (p, body) => H.api(`/api/assets/${p}`, { method: 'POST', body: JSON.stringify(body || {}) });
const view = () => document.getElementById('view');
const money = (v) => (v == null ? '—' : `£${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dateText = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const daysTo = (d) => (d ? Math.round((Date.parse(`${String(d).slice(0, 10)}T12:00:00Z`) - Date.now()) / 86_400_000) : null);
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const mm = (a) => [a.make, a.model].filter(Boolean).join(' ');
const chip = (state) => `<span class="as-state ${esc(state || 'none')}">${esc(STATE_LABEL[state] || 'Unknown')}</span>`;
const isMine = (a) => a.assigneeId && a.assigneeId === S.data?.me?.accountId;
const manager = () => Boolean(S.data?.me?.canManage);

export function init(helpers) {
  const first = !H;
  H = helpers;
  if (!first) return;
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  installCombo();
}

async function load(force = false) {
  if (!force && S.data && Date.now() - S.at < 60_000) return;
  S.data = await get(`list${force ? '' : ''}`);
  S.at = Date.now();
}
async function loadChoices(force = false) {
  if (!force && S.choices) return S.choices;
  S.choices = await get('choices');
  return S.choices;
}

export async function render() {
  if (S.inSettings) { S.inSettings = false; }
  const m = location.hash.match(/[?&]key=([A-Z]+-\d+)/i);
  if (m && S.open !== m[1].toUpperCase()) { S.open = m[1].toUpperCase(); S.detail = null; S.action = null; history.replaceState(null, '', '#/assets'); }
  await load();
  if (S.open && (!S.detail || S.detail.asset.key !== S.open)) S.detail = await get(`asset?key=${encodeURIComponent(S.open)}`).catch((err) => { H.toast(err.message); S.open = null; return null; });
  return `<div class="as">${html()}</div>`;
}
function redraw() { const root = document.querySelector('.as'); if (root && here()) root.innerHTML = html(); }
async function refresh() { await load(true); if (S.open) S.detail = await get(`asset?key=${encodeURIComponent(S.open)}`).catch(() => null); redraw(); }

function html() {
  const d = S.data;
  const mine = d.assets.filter(isMine);
  const tabs = [['register', 'Register'], ['mine', `Yours${mine.length ? ` (${mine.length})` : ''}`], ...(manager() ? [['due', 'Due'], ['value', 'Value']] : [])];
  const top = `<div class="row as-top"><div class="tabs as-tabs">${tabs.map(([k, l]) => `<button class="tab${S.tab === k && !S.open && !S.form ? ' on' : ''}" data-as-tab="${k}">${l}</button>`).join('')}</div>
    <button class="btn" data-as-add>+ Add an asset</button></div>
    ${d.note ? `<p class="as-note">${esc(d.note)}</p>` : ''}`;
  let body;
  if (S.form) body = formHtml();
  else if (S.open && S.detail) body = detailHtml();
  else body = ({ register: registerHtml, mine: mineHtml, due: dueHtml, value: valueHtml }[S.tab] || registerHtml)();
  return `${top}${body}`;
}

// ---------- the register ----------

function filtered() {
  const f = S.filter;
  const q = S.q.trim().toLowerCase();
  return S.data.assets.filter((a) => {
    if (f.state === 'active' && ['retired', 'disposed'].includes(a.state)) return false;
    if (f.state && f.state !== 'active' && f.state !== 'all' && a.state !== f.state) return false;
    if (f.category && a.category !== f.category) return false;
    if (f.location && a.location !== f.location) return false;
    if (f.person === '-' ? a.assigneeId : f.person && a.assigneeId !== f.person) return false;
    if (q && ![a.key, a.summary, a.name, a.serial, a.make, a.model, a.category, a.assigneeName, a.location].some((x) => String(x || '').toLowerCase().includes(q))) return false;
    return true;
  });
}

function registerHtml() {
  const all = S.data.assets;
  const list = filtered();
  const uniq = (k) => [...new Set(all.map((a) => a[k]).filter(Boolean))].sort();
  const people = [...new Map(all.filter((a) => a.assigneeId).map((a) => [a.assigneeId, a.assigneeName])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const count = (s) => all.filter((a) => a.state === s).length;
  const opt = (v, l, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(l)}</option>`;
  const states = [['active', 'In use'], ['all', 'All'], ['registered', 'Registered'], ['assigned', 'Assigned'], ['maintenance', 'Maintenance'], ['retired', 'Retired'], ['disposed', 'Disposed']];
  return `<div class="as-summary">
      <span><b>${all.filter((a) => !['retired', 'disposed'].includes(a.state)).length}</b> in use</span>
      <span><b>${count('assigned')}</b> assigned</span><span><b>${count('registered')}</b> not assigned</span>
      <span><b>${count('maintenance')}</b> in maintenance</span><span><b>${count('retired')}</b> retired</span>
      <span class="muted small">${S.data.syncedAt ? `Read from Jira ${when(S.data.syncedAt)}` : ''}</span>
    </div>
    <div class="as-filters">
      <input type="search" id="as-q" value="${esc(S.q)}" placeholder="Search: key, name, serial, make, model, person" aria-label="Search the register" autocomplete="off">
      <select data-as-filter="state" aria-label="Status">${states.map(([v, l]) => opt(v, l, S.filter.state === v)).join('')}</select>
      <select data-as-filter="category" aria-label="Category">${opt('', 'Every category', !S.filter.category)}${uniq('category').map((c) => opt(c, c, S.filter.category === c)).join('')}</select>
      <select data-as-filter="location" aria-label="Location">${opt('', 'Every location', !S.filter.location)}${uniq('location').map((c) => opt(c, c, S.filter.location === c)).join('')}</select>
      <select data-as-filter="person" aria-label="Assigned to">${opt('', 'Anyone', !S.filter.person)}${opt('-', 'Not assigned', S.filter.person === '-')}${people.map(([id, n]) => opt(id, n, S.filter.person === id)).join('')}</select>
      <button class="btn secondary small" data-as-export>Download</button>
    </div>
    <p class="muted small">${list.length} of ${all.length}</p>
    <div class="table-wrap"><table class="as-table"><thead><tr><th>Asset</th><th>Category</th><th>Make and model</th><th>Serial</th><th>Assigned to</th><th>Location</th><th>Status</th></tr></thead>
      <tbody>${list.slice(0, 400).map((a) => `<tr data-as-open="${esc(a.key)}" tabindex="0">
        <td><b>${esc(a.key)}</b> ${esc(a.summary)}${a.name ? `<br><span class="muted small">${esc(a.name)}</span>` : ''}</td>
        <td>${esc(a.category || '—')}</td><td>${esc(mm(a) || '—')}</td><td>${esc(a.serial || '—')}</td>
        <td>${esc(a.assigneeName || '—')}</td><td>${esc(a.location || '—')}</td><td>${chip(a.state)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Nothing matches.</td></tr>'}</tbody></table></div>
    ${list.length > 400 ? '<p class="muted small">The first 400 are shown: search or filter for the rest.</p>' : ''}`;
}

function mineHtml() {
  const mine = S.data.assets.filter(isMine);
  if (!mine.length) return '<div class="card"><p class="muted" style="margin:0">Nothing is assigned to you in the register.</p></div>';
  return `<p class="muted">The kit assigned to you. Anything wrong with it, ask IT here.</p>
    <div class="as-cards">${mine.map((a) => `<div class="card as-card">
      <div class="row" style="justify-content:space-between"><b>${esc(a.key)}</b>${chip(a.state)}</div>
      <h3>${esc(a.summary)}</h3>
      <p class="muted small">${esc([a.category, mm(a), a.serial ? `serial ${a.serial}` : null].filter(Boolean).join(' · '))}</p>
      <p class="muted small">${a.dateIssued ? `Yours since ${dateText(a.dateIssued)}` : ''}${a.warrantyEnd ? ` · warranty to ${dateText(a.warrantyEnd)}` : ''}</p>
      <div class="row">${a.state === 'maintenance' ? '<span class="tag">Maintenance asked for</span>' : `<button class="btn secondary small" data-as-it="maint" data-key="${esc(a.key)}">Request maintenance</button>`}
        <button class="linklike" data-as-it="help" data-key="${esc(a.key)}">Ask for support</button>
        <button class="linklike" data-as-open="${esc(a.key)}">Details</button></div>
    </div>`).join('')}</div>`;
}

function dueHtml() {
  const live = S.data.assets.filter((a) => !['retired', 'disposed'].includes(a.state));
  const warn = S.data.warnDays || 30;
  const within = (d) => { const n = daysTo(d); return n !== null && n <= warn; };
  const groups = [
    ['Repairs waiting', 'In maintenance: mark each repair successful or not once it\'s done.', live.filter((a) => a.state === 'maintenance'), (a) => a.ticketKey ? `IT ticket ${a.ticketKey}` : 'No IT ticket'],
    ['Warranty ending', `Within ${warn} days, or already ended.`, live.filter((a) => within(a.warrantyEnd)), (a) => `Warranty ${daysTo(a.warrantyEnd) < 0 ? 'ended' : 'ends'} ${dateText(a.warrantyEnd)}`],
    ['End of life', `Within ${warn} days, or already reached: plan replacements.`, live.filter((a) => within(a.eol)), (a) => `End of life ${dateText(a.eol)}`],
    ['Not assigned', 'Registered and not with anyone: spare, or waiting to be given out.', live.filter((a) => a.state === 'registered'), (a) => a.location || 'No location'],
    ['Details missing', 'No category, serial number or location.', live.filter((a) => !a.category || !a.serial || !a.location), (a) => ['category', 'serial', 'location'].filter((k) => !a[k]).map((k) => `no ${k}`).join(', ')],
  ];
  return groups.map(([title, about, list, line]) => `<section class="card as-due"><h3>${esc(title)} <span class="muted">(${list.length})</span></h3><p class="muted small">${esc(about)}</p>
    ${list.length ? `<ul class="as-list">${list.slice(0, 60).map((a) => `<li data-as-open="${esc(a.key)}" tabindex="0"><span><b>${esc(a.key)}</b> ${esc(a.summary)}</span><span class="muted small">${esc(line(a))}${a.assigneeName ? ` · ${esc(a.assigneeName)}` : ''}</span></li>`).join('')}</ul>` : '<p class="muted small" style="margin:0">None.</p>'}</section>`).join('');
}

function valueHtml() {
  const live = S.data.assets.filter((a) => a.state !== 'disposed');
  const priced = live.filter((a) => a.price != null);
  const byCat = new Map();
  for (const a of live) {
    const k = a.category || 'No category';
    if (!byCat.has(k)) byCat.set(k, { n: 0, cost: 0, book: 0, priced: 0, valued: 0 });
    const g = byCat.get(k); g.n++;
    if (a.price != null) { g.cost += a.price; g.priced++; }
    if (a.book != null) { g.book += a.book; g.valued++; }
  }
  const tot = [...byCat.values()].reduce((t, g) => ({ cost: t.cost + g.cost, book: t.book + g.book, priced: t.priced + g.priced, valued: t.valued + g.valued }), { cost: 0, book: 0, priced: 0, valued: 0 });
  return `<dl class="stats"><div><dt>What they cost</dt><dd>${money(tot.cost)}<small>${tot.priced} of ${live.length} with a cost</small></dd></div>
      <div><dt>Book value today</dt><dd>${money(tot.book)}<small>${tot.valued} with a cost, purchase date and useful life</small></dd></div></dl>
    <p class="muted small">Straight-line depreciation over each asset's useful life (its own, or its category's from the settings), down to nothing. Assets disposed of are left out; those without a cost, purchase date or useful life aren't valued.</p>
    <div class="table-wrap"><table class="as-table"><thead><tr><th>Category</th><th class="num">Assets</th><th class="num">Cost</th><th class="num">Book value</th></tr></thead>
      <tbody>${[...byCat.entries()].sort((a, b) => b[1].cost - a[1].cost).map(([k, g]) => `<tr><td>${esc(k)}</td><td class="num">${g.n}</td><td class="num">${g.priced ? money(g.cost) : '—'}</td><td class="num">${g.valued ? money(g.book) : '—'}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted small">${live.length - priced.length} asset${live.length - priced.length === 1 ? ' has' : 's have'} no cost recorded.</p>`;
}

// ---------- one asset ----------

function detailHtml() {
  const { asset: a, events } = S.detail;
  const mgr = manager();
  const mine = isMine(a);
  const row = (l, v) => (v === null || v === undefined || v === '' ? '' : `<div><dt>${esc(l)}</dt><dd>${v}</dd></div>`);
  const w = daysTo(a.warrantyEnd);
  const e = daysTo(a.eol);
  const acts = [];
  if (mgr && !['retired', 'disposed'].includes(a.state)) acts.push(`<button class="btn small" data-as-act="assign">${a.assigneeId ? 'Reassign' : 'Assign'}</button>`);
  if (mgr && a.assigneeId && !['retired', 'disposed'].includes(a.state)) acts.push('<button class="btn secondary small" data-as-act="unassign">Handed back</button>');
  if ((mine || mgr) && a.state === 'assigned') acts.push(`<button class="btn secondary small" data-as-it="maint" data-key="${esc(a.key)}">Request maintenance</button>`);
  if (mine && a.state !== 'disposed') acts.push(`<button class="linklike" data-as-it="help" data-key="${esc(a.key)}">Ask for support</button>`);
  if (mgr && a.state === 'maintenance') acts.push('<button class="btn small" data-as-act="fixed">Repair successful</button><button class="btn secondary small" data-as-act="notfixed">Repair unsuccessful</button>');
  if (mgr && !['retired', 'disposed'].includes(a.state)) acts.push('<button class="btn secondary small" data-as-act="retire">Retire</button>');
  if (mgr && a.state === 'retired') acts.push('<button class="btn small" data-as-act="dispose">Disposed of</button>');
  if (mgr && a.state !== 'disposed') acts.push('<button class="linklike" data-as-edit>Edit</button>');
  if (S.data.jiraBase) acts.push(`<a class="linklike" href="${esc(S.data.jiraBase)}/browse/${esc(a.key)}" target="_blank" rel="noopener">Open in Jira</a>`);
  return `<button class="linklike" data-as-back>‹ Back</button>
    <section class="card as-detail">
      <div class="row" style="justify-content:space-between;align-items:flex-start"><div><p class="muted" style="margin:0">${esc(a.key)}</p><h2 style="margin:.15rem 0">${esc(a.summary)}</h2>${a.name ? `<p class="muted" style="margin:0">${esc(a.name)}</p>` : ''}</div>${chip(a.state)}</div>
      <div class="row as-acts">${acts.join('')}</div>
      ${S.action ? actionHtml(a) : ''}
      <dl class="as-grid">
        ${row('Category', esc(a.category))}${row('Make', esc(a.make))}${row('Model', esc(a.model))}${row('Serial number', esc(a.serial))}
        ${row('Assigned to', a.assigneeName ? `${esc(a.assigneeName)}${a.dateIssued ? ` <span class="muted small">since ${dateText(a.dateIssued)}</span>` : ''}` : '<span class="muted">No one</span>')}
        ${row('Location', esc(a.location))}${row('Supplier', esc(a.supplier))}${row('Operating system', esc(a.os))}
        ${row('Purchased', a.purchaseDate ? dateText(a.purchaseDate) : null)}
        ${row('Warranty', a.warrantyEnd ? `${dateText(a.warrantyEnd)} <span class="muted small">${w < 0 ? 'ended' : `${w} days left`}</span>` : null)}
        ${row('End of life', a.eol ? `${dateText(a.eol)} <span class="muted small">${e < 0 ? 'reached' : `${e} days`}</span>` : null)}
        ${mgr ? `${row('Cost', a.price != null ? money(a.price) : null)}${row('Useful life', a.life ? `${a.life} months${a.lifeFrom === 'category' ? ' <span class="muted small">(its category\'s)</span>' : ''}` : null)}${row('Book value today', a.book != null ? money(a.book) : null)}` : ''}
        ${row('IT ticket', a.ticketKey && S.data.jiraBase ? `<a href="${esc(S.data.jiraBase)}/browse/${esc(a.ticketKey)}" target="_blank" rel="noopener">${esc(a.ticketKey)}</a>` : esc(a.ticketKey))}
        ${row('Retired', a.retiredAt ? `${dateText(a.retiredAt)}${a.retireReason ? `: ${esc(a.retireReason)}` : ''}` : null)}
        ${row('Disposed of', a.disposedAt ? `${dateText(a.disposedAt)}, ${esc(a.disposalMethod || '')}${a.dataWiped === true ? ', data wiped or destroyed' : a.dataWiped === false ? ', no data on it' : ''}${a.disposalRef ? `, ref ${esc(a.disposalRef)}` : ''}` : null)}
      </dl>
      ${a.notes ? `<p class="as-notes">${esc(a.notes)}</p>` : ''}
    </section>
    <section class="card"><h3>History</h3>
      ${events.length ? `<ul class="as-history">${events.map((x) => `<li><span class="as-h-what">${esc(EVENT_LABEL[x.kind] || x.kind)}${x.detail ? `: ${esc(x.detail)}` : ''}${x.ticketKey ? ` <span class="muted">(${esc(x.ticketKey)})</span>` : ''}</span><span class="muted small">${when(x.at)}${x.who ? ` · ${esc(x.who)}` : ''}</span></li>`).join('')}</ul>`
        : '<p class="muted small" style="margin:0">Nothing recorded in the hub yet. Its earlier history is in Jira.</p>'}
    </section>`;
}
const EVENT_LABEL = { created: 'Added', edited: 'Details changed', assigned: 'Assigned', returned: 'Handed back', maintenance: 'Maintenance asked for', repaired: 'Repair successful', retired: 'Retired', disposed: 'Disposed of' };

function actionHtml(a) {
  const k = S.action;
  const people = S.data.people || [];
  const today = new Date().toISOString().slice(0, 10);
  const close = '<button class="linklike" type="button" data-as-act-cancel>Cancel</button>';
  if (k === 'assign') {
    return `<form class="as-action" data-as-form="assign"><h4>${a.assigneeId ? 'Reassign' : 'Assign'} ${esc(a.key)}</h4>
      <label>To <select name="accountId" required>${['<option value="">Choose someone</option>', ...people.filter((p) => p.id !== a.assigneeId).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)].join('')}</select></label>
      <label>Date issued <input type="date" name="issued" value="${today}"></label>
      ${comboHtml('location', 'Location (if it\'s moving)', '', 'Remote - Employee Home')}
      <div class="row"><button class="btn" type="submit">Assign</button>${close}</div></form>`;
  }
  if (k === 'unassign') {
    return `<form class="as-action" data-as-form="unassign"><h4>Handed back by ${esc(a.assigneeName || 'its person')}</h4>
      ${comboHtml('location', 'Where it\'s kept now', '', 'Main Office - Server Room')}
      <label>Note <input name="note" maxlength="300" placeholder="Condition, accessories returned"></label>
      <div class="row"><button class="btn" type="submit">Record it</button>${close}</div></form>`;
  }
  if (k === 'fixed' || k === 'notfixed') {
    return `<form class="as-action" data-as-form="${k}"><h4>${k === 'fixed' ? 'Repair successful: back to Assigned' : 'Repair unsuccessful: retired'}</h4>
      <label>Note <input name="note" maxlength="500" placeholder="${k === 'fixed' ? 'What was done' : 'Why it can\'t be mended'}"></label>
      <div class="row"><button class="btn" type="submit">${k === 'fixed' ? 'Repair successful' : 'Retire it'}</button>${close}</div></form>`;
  }
  if (k === 'retire') {
    return `<form class="as-action" data-as-form="retire"><h4>Retire ${esc(a.key)}</h4>
      <p class="muted small">Taken out of use. Once it's gone (recycled, sold, destroyed), mark it disposed of.</p>
      <label>Why <input name="reason" required maxlength="500" placeholder="End of life, beyond economic repair, replaced"></label>
      <div class="row"><button class="btn" type="submit">Retire it</button>${close}</div></form>`;
  }
  if (k === 'dispose') {
    return `<form class="as-action" data-as-form="dispose"><h4>Disposed of</h4>
      <label>How <select name="method" required><option value="">Choose</option>${DISPOSAL.map((d) => `<option>${esc(d)}</option>`).join('')}</select></label>
      <label>Date <input type="date" name="date" value="${today}"></label>
      <label>Data on it <select name="wiped"><option value="">Choose</option><option value="yes">Wiped or destroyed first</option><option value="no">It held no data</option></select></label>
      <label>Certificate or reference <input name="ref" maxlength="200" placeholder="WEEE note, certificate of destruction, sale invoice"></label>
      <label>Note <input name="note" maxlength="300"></label>
      <div class="row"><button class="btn" type="submit">Record it</button>${close}</div></form>`;
  }
  return '';
}

// ---------- adding and editing ----------

function formHtml() {
  const f = S.form;
  const v = f.values;
  const mgr = manager();
  const people = S.data.people || [];
  const lifeHint = S.choices?.lifeByCategory?.[v.category];
  return `<button class="linklike" data-as-back>‹ Back</button>
    <form class="card as-form" data-as-form="save"><h2 style="margin-top:0">${f.key ? `Edit ${esc(f.key)}` : 'Add an asset'}</h2>
      <div class="as-fields">
        <label class="wide">Name <input name="summary" required maxlength="240" value="${esc(v.summary || '')}" placeholder="Dell laptop - Service team"></label>
        ${comboHtml('category', 'Category', v.category, 'Hardware - Laptop', true)}
        ${comboHtml('make', 'Make', v.make, 'Dell')}
        ${comboHtml('model', 'Model', v.model, 'Latitude 5440')}
        <label>Serial number <input name="serial" maxlength="120" value="${esc(v.serial || '')}" autocomplete="off"></label>
        <label>Promtek function or name <input name="name" maxlength="120" value="${esc(v.name || '')}" placeholder="PRLT00061, NAS1"></label>
        ${comboHtml('location', 'Location', v.location, 'Main Office - Office')}
        ${comboHtml('supplier', 'Supplied by', v.supplier, 'Dell, Currys')}
        ${comboHtml('os', 'Operating system', v.os, 'Windows 11 Pro')}
        <label>Purchase date <input type="date" name="purchaseDate" value="${esc(v.purchaseDate || '')}"></label>
        <label>Warranty end <input type="date" name="warrantyEnd" value="${esc(v.warrantyEnd || '')}"></label>
        ${mgr ? `<label>Cost (£) <input name="price" type="number" min="0" step="0.01" value="${v.price ?? ''}"></label>
        <label>Useful life (months) <input name="lifeMonths" type="number" min="1" max="600" step="1" value="${v.lifeMonths ?? ''}" placeholder="${lifeHint ? `${lifeHint} (its category's)` : 'Optional'}"></label>
        <label>End of life <input type="date" name="eolDate" value="${esc(v.eolDate || '')}" title="Leave blank to work it out from the purchase date and useful life"></label>` : ''}
        ${mgr && !f.key ? `<label>Assign to <select name="assigneeId"><option value="">No one yet</option>${people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>` : ''}
        <label class="wide">Notes <input name="notes" maxlength="2000" value="${esc(v.notes || '')}" placeholder="Accessories, licence, anything worth knowing"></label>
      </div>
      <p class="muted small">Everything but the name and category is optional. A make, model or anything else not on the lists is added to them, here and in Jira, when it's saved.</p>
      <div class="row"><button class="btn" type="submit"${S.busy ? ' disabled' : ''}>${S.busy ? 'Saving…' : f.key ? 'Save' : 'Add it'}</button><button class="linklike" type="button" data-as-back>Cancel</button></div>
    </form>`;
}

// ---------- the drop-downs: narrowed as they're typed, a make by its category, a model by its make ----------

const COMBO_NOUN = { category: 'category', make: 'make', model: 'model', location: 'location', supplier: 'supplier', os: 'operating system' };
function comboHtml(kind, label, value, placeholder, required = false) {
  return `<label class="as-combo-wrap">${esc(label)} <span class="as-combo"><input name="${kind}" value="${esc(value || '')}" data-as-combo="${kind}" autocomplete="off" role="combobox" aria-expanded="false"${placeholder ? ` placeholder="${esc(placeholder)}"` : ''}${required ? ' required' : ''}>
    <span class="as-combo-list" role="listbox" hidden></span></span></label>`;
}
function comboOptions(el) {
  const kind = el.dataset.asCombo;
  const form = el.form;
  const c = S.choices || {};
  const cat = form?.querySelector('[name=category]')?.value.trim() || '';
  const make = form?.querySelector('[name=make]')?.value.trim() || '';
  if (kind === 'make') {
    const list = c.makes || [];
    const forCat = cat ? list.filter((m) => m.categories.some((x) => x.toLowerCase() === cat.toLowerCase())) : [];
    const rest = list.filter((m) => !forCat.includes(m));
    return [...forCat.map((m) => ({ v: m.make, hint: `Used for ${cat}` })), ...rest.map((m) => ({ v: m.make }))];
  }
  if (kind === 'model') {
    const m = (c.makes || []).find((x) => x.make.toLowerCase() === make.toLowerCase());
    if (!m) return [];
    const forCat = cat ? m.models.filter((x) => x.categories.some((y) => y.toLowerCase() === cat.toLowerCase())) : [];
    return [...forCat.map((x) => ({ v: x.model, hint: `${cat}` })), ...m.models.filter((x) => !forCat.includes(x)).map((x) => ({ v: x.model }))];
  }
  return (c[kind] || []).map((v) => ({ v }));
}
function comboShow(el, active = 0) {
  const box = el.parentElement.querySelector('.as-combo-list');
  const kind = el.dataset.asCombo;
  const q = el.value.trim().toLowerCase();
  const all = comboOptions(el);
  if (kind === 'model' && !el.form?.querySelector('[name=make]')?.value.trim()) {
    box.innerHTML = '<span class="as-combo-empty">Choose the make first.</span>'; box.hidden = false; return;
  }
  const matches = (q ? all.filter((o) => o.v.toLowerCase().includes(q)) : all).slice(0, 10);
  const exact = all.some((o) => o.v.toLowerCase() === q);
  const opts = [...matches, ...(q && !exact ? [{ add: el.value.trim() }] : [])];
  if (!opts.length) { box.hidden = true; el.setAttribute('aria-expanded', 'false'); return; }
  box.innerHTML = opts.map((o, k) => (o.add
    ? `<button type="button" class="as-combo-opt add${k === active ? ' on' : ''}" data-combo-add="${esc(o.add)}" tabindex="-1">+ Add "${esc(o.add)}" as a new ${COMBO_NOUN[kind]}</button>`
    : `<button type="button" class="as-combo-opt${k === active ? ' on' : ''}" data-combo-val="${esc(o.v)}" tabindex="-1">${esc(o.v)}${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</button>`)).join('');
  box.hidden = false;
  el.setAttribute('aria-expanded', 'true');
}
function comboHide(el) { const box = el?.parentElement?.querySelector('.as-combo-list'); if (box) box.hidden = true; el?.setAttribute('aria-expanded', 'false'); }
async function comboPick(el, opt) {
  const kind = el.dataset.asCombo;
  if (opt.dataset.comboVal !== undefined) el.value = opt.dataset.comboVal;
  else {
    try {
      const form = el.form;
      const r = await post('choice', { kind, value: opt.dataset.comboAdd, parent: form?.querySelector('[name=make]')?.value.trim() || '', category: form?.querySelector('[name=category]')?.value.trim() || '' });
      S.choices = { ...r.choices, lifeByCategory: S.choices?.lifeByCategory };
      el.value = r.value;
      H.toast(`"${r.value}" added to the ${COMBO_NOUN[kind]}s`);
    } catch (err) { H.toast(err.message); }
  }
  comboHide(el);
  // A new make empties the model; a category may narrow the make.
  if (kind === 'make') { const m = el.form?.querySelector('[name=model]'); if (m) m.value = ''; }
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
function installCombo() {
  const open = async (el) => { await loadChoices().catch(() => null); if (document.activeElement === el) comboShow(el); };
  document.addEventListener('focusin', (e) => { if (e.target.matches?.('[data-as-combo]')) open(e.target); });
  document.addEventListener('focusout', (e) => { if (e.target.matches?.('[data-as-combo]')) setTimeout(() => { if (document.activeElement !== e.target) comboHide(e.target); }, 150); });
  document.addEventListener('mousedown', (e) => { if (e.target.closest('.as-combo-opt')) e.preventDefault(); });
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!el.matches?.('[data-as-combo]')) return;
    const box = el.parentElement.querySelector('.as-combo-list');
    if (box.hidden) { if (e.key === 'ArrowDown') { e.preventDefault(); comboShow(el); } return; }
    const opts = [...box.querySelectorAll('.as-combo-opt')];
    const at = opts.findIndex((o) => o.classList.contains('on'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); comboShow(el, Math.max(0, Math.min(opts.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))); }
    else if (e.key === 'Enter' && at >= 0) { e.preventDefault(); comboPick(el, opts[at]); }
    else if (e.key === 'Escape') { e.preventDefault(); comboHide(el); }
  });
}

// ---------- doing things ----------

function onInput(e) {
  if (!here()) return;
  if (e.target.matches?.('[data-as-combo]')) { if (S.choices) comboShow(e.target); return; }
  if (e.target.id === 'as-q') {
    S.q = e.target.value;
    const pos = e.target.selectionStart;
    redraw();
    const box = document.getElementById('as-q'); if (box) { box.focus(); box.setSelectionRange(pos, pos); }
  }
}
function onChange(e) {
  if (!here()) return;
  const f = e.target.closest?.('[data-as-filter]');
  if (f) { S.filter[f.dataset.asFilter] = f.value; redraw(); }
}

async function onClick(e) {
  if (!here() && !e.target.closest('#as-settings-root')) return;
  const t = (sel) => e.target.closest(sel);
  let b;
  const opt = t('.as-combo-opt');
  if (opt) { e.preventDefault(); return comboPick(opt.closest('.as-combo').querySelector('[data-as-combo]'), opt); }
  if (t('#as-settings-root')) return settingsClick(e);
  if ((b = t('[data-as-tab]'))) { S.tab = b.dataset.asTab; S.open = null; S.form = null; S.action = null; return redraw(); }
  if ((b = t('[data-as-open]'))) { S.open = b.dataset.asOpen; S.action = null; S.detail = await get(`asset?key=${encodeURIComponent(S.open)}`).catch((err) => { H.toast(err.message); return null; }); window.scrollTo(0, 0); return redraw(); }
  if (t('[data-as-back]')) { if (S.form?.key) { S.form = null; return redraw(); } S.open = null; S.form = null; S.action = null; return redraw(); }
  if (t('[data-as-add]')) { await loadChoices(true).catch(() => null); S.form = { key: null, values: {} }; S.open = null; window.scrollTo(0, 0); redraw(); return document.querySelector('[data-as-form="save"] [name=summary]')?.focus(); }
  if (t('[data-as-edit]')) { await loadChoices(true).catch(() => null); const a = S.detail.asset; S.form = { key: a.key, values: { ...a } }; return redraw(); }
  if ((b = t('[data-as-act]'))) { S.action = b.dataset.asAct; await loadChoices().catch(() => null); return redraw(); }
  if (t('[data-as-act-cancel]')) { S.action = null; return redraw(); }
  if ((b = t('[data-as-it]'))) {
    const a = S.data.assets.find((x) => x.key === b.dataset.key) || S.detail?.asset;
    return H.openIt(b.dataset.asIt, { key: a.key, label: a.key, title: a.summary, sublabel: [a.category, mm(a)].filter(Boolean).join(', '), state: a.state });
  }
  if (t('[data-as-export]')) return exportCsv();
}

document.addEventListener('keydown', (e) => {
  if (!here() || e.key !== 'Enter') return;
  const r = e.target.closest?.('tr[data-as-open], li[data-as-open]');
  if (r) r.click();
});

async function onSubmit(e) {
  const form = e.target.closest?.('[data-as-form]');
  if (!form || (!here() && !form.closest('#as-settings-root'))) return;
  e.preventDefault();
  const kind = form.dataset.asForm;
  const fd = Object.fromEntries(new FormData(form));
  const key = S.detail?.asset?.key;
  const run = async (fn) => {
    if (S.busy) return;
    S.busy = true;
    const btn = form.querySelector('button[type=submit]'); if (btn) btn.disabled = true;
    try { await fn(); } catch (err) { H.toast(err.message); } finally { S.busy = false; if (btn) btn.disabled = false; }
  };
  const done = async (r, msg) => {
    if (r?.warn?.length) H.toast(r.warn.join(' ')); else if (msg) H.toast(msg);
    if (r?.asset) S.detail = { asset: r.asset, events: r.events || [] };
    S.action = null;
    await load(true);
    if (S.open) S.detail = await get(`asset?key=${encodeURIComponent(S.open)}`).catch(() => S.detail);
    redraw();
  };
  if (form.closest('#as-settings-root')) return run(() => settingsSubmit(kind, fd, form));
  if (kind === 'save') {
    return run(async () => {
      const body = { ...fd, key: S.form.key || undefined };
      for (const k of ['price', 'lifeMonths', 'eolDate', 'purchaseDate', 'warrantyEnd']) if (body[k] === '') body[k] = null;
      // Kept as typed, so a problem saving loses nothing.
      S.form.values = { ...S.form.values, ...fd };
      const editing = Boolean(S.form.key);
      const r = await post(editing ? 'update' : 'create', body);
      const k = r.asset?.key || r.key;
      S.form = null; S.open = k;
      await done(r, editing ? 'Saved' : `${k} added`);
    });
  }
  if (kind === 'assign') return run(async () => done(await post('assign', { key, accountId: fd.accountId, issued: fd.issued || null, location: fd.location || null }), 'Assigned'));
  if (kind === 'unassign') return run(async () => done(await post('unassign', { key, location: fd.location || null, note: fd.note || null }), 'Recorded as handed back'));
  if (kind === 'fixed' || kind === 'notfixed') return run(async () => done(await post('repaired', { key, ok: kind === 'fixed', note: fd.note || null }), kind === 'fixed' ? 'Back to Assigned' : 'Retired'));
  if (kind === 'retire') return run(async () => done(await post('retire', { key, reason: fd.reason }), 'Retired'));
  if (kind === 'dispose') return run(async () => done(await post('dispose', { key, method: fd.method, date: fd.date || null, ref: fd.ref || null, note: fd.note || null, wiped: fd.wiped === 'yes' ? true : fd.wiped === 'no' ? false : null }), 'Recorded as disposed of'));
}

function exportCsv() {
  const list = filtered();
  const mgr = manager();
  const cols = [['Key', 'key'], ['Name', 'summary'], ['Promtek function or name', 'name'], ['Category', 'category'], ['Make', 'make'], ['Model', 'model'], ['Serial number', 'serial'], ['Status', (a) => STATE_LABEL[a.state] || a.status],
    ['Assigned to', 'assigneeName'], ['Date issued', 'dateIssued'], ['Location', 'location'], ['Supplier', 'supplier'], ['Operating system', 'os'], ['Purchase date', 'purchaseDate'], ['Warranty end', 'warrantyEnd'], ['End of life', 'eol'],
    ...(mgr ? [['Cost', 'price'], ['Useful life (months)', 'life'], ['Book value', 'book']] : []), ['Retired', 'retiredAt'], ['Retired because', 'retireReason'], ['Disposed of', 'disposedAt'], ['Disposal', 'disposalMethod'], ['Disposal reference', 'disposalRef'], ['Notes', 'notes']];
  const cell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [cols.map(([h]) => h).join(','), ...list.map((a) => cols.map(([, k]) => cell(typeof k === 'function' ? k(a) : a[k])).join(','))].join('\r\n');
  const blob = new Blob([`﻿${csv}`], { type: 'text/csv' });
  if (H.saveFile) return H.saveFile(blob, `Asset register ${new Date().toISOString().slice(0, 10)}.csv`);
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'Asset register.csv'; a.click();
}

// ---------- settings ----------

export async function settingsRender() {
  S.inSettings = true;
  S.settings = await get('settings');
  await loadChoices(true).catch(() => null);
  return `<div id="as-settings-root">${settingsHtml()}</div>`;
}
function settingsHtml() {
  const s = S.settings;
  const cats = S.choices?.category || [];
  const jf = Array.isArray(s.jiraFields) ? s.jiraFields : [];
  const kinds = { category: 'Categories', make: 'Makes', model: 'Models', location: 'Locations', supplier: 'Suppliers', os: 'Operating systems' };
  return `<section class="card"><h3>Useful life by category</h3>
      <p class="muted small">For book value and end of life: the months an asset in each category is expected to last, unless the asset has its own. Leave blank where it doesn't apply.</p>
      <form data-as-form="life" class="as-life">${cats.map((c) => `<label>${esc(c)} <input type="number" min="1" max="600" name="${esc(c)}" value="${s.lifeByCategory?.[c] ?? ''}" placeholder="Months"></label>`).join('') || '<p class="muted">No categories yet.</p>'}
        <label>Warn about warranties and end of life this many days ahead <input type="number" min="1" max="365" name="__warn" value="${s.warnDays || 30}"></label>
        <div class="row"><button class="btn secondary small" type="submit">Save</button></div></form></section>
    <section class="card"><h3>Jira</h3>
      <p class="muted small">${s.syncedAt ? `Read from Jira ${when(s.syncedAt)}; everything read ${when(s.fullAt)}.` : 'Not read from Jira yet.'}</p>
      ${s.jiraFields?.error ? `<p class="bad">${esc(s.jiraFields.error)}</p>` : jf.every((f) => f.found) ? `<p class="small">✓ All ${jf.length} of the register's fields found in Jira.</p>`
        : `<p class="small">${jf.filter((f) => f.found).length} of ${jf.length} fields found. Not found in the ASSET project, so left out:</p><ul class="as-jira">${jf.filter((f) => !f.found).map((f) => `<li class="bad">${esc(f.name)}</li>`).join('')}</ul>`}
      <button class="btn secondary small" data-as-sync>Read everything from Jira now</button></section>
    <section class="card"><h3>Added in the hub</h3>
      <p class="muted small">Makes, models and other choices typed in the hub. They reach Jira's own drop-downs once an asset's saved with them. Remove any added by mistake.</p>
      ${Object.entries(kinds).map(([k, l]) => { const list = s.added.filter((x) => x.kind === k); return list.length ? `<h4>${l}</h4><ul class="as-added">${list.map((x) => `<li>${esc(x.parent ? `${x.parent} ` : '')}<b>${esc(x.value)}</b>${x.category ? ` <span class="muted small">(${esc(x.category)})</span>` : ''} <span class="muted small">${esc(x.created_by || '')}</span> <button class="linklike" data-as-unchoice="${esc(k)}" data-value="${esc(x.value)}" data-parent="${esc(x.parent)}">Remove</button></li>`).join('')}</ul>` : ''; }).join('') || '<p class="muted small">None yet.</p>'}
    </section>`;
}
async function settingsClick(e) {
  const t = (sel) => e.target.closest(sel);
  let b;
  const root = document.getElementById('as-settings-root');
  if (t('[data-as-sync]')) {
    b = t('[data-as-sync]'); b.disabled = true; b.textContent = 'Reading…';
    try { S.settings = await post('settings', { sync: true }); H.toast('Read from Jira'); S.at = 0; } catch (err) { H.toast(err.message); }
    root.innerHTML = settingsHtml(); return;
  }
  if ((b = t('[data-as-unchoice]'))) {
    try { await post('choice-remove', { kind: b.dataset.asUnchoice, value: b.dataset.value, parent: b.dataset.parent }); S.settings = await get('settings'); S.choices = null; } catch (err) { H.toast(err.message); }
    root.innerHTML = settingsHtml();
  }
}
async function settingsSubmit(kind, fd) {
  if (kind !== 'life') return;
  const { __warn, ...life } = fd;
  S.settings = await post('settings', { lifeByCategory: Object.fromEntries(Object.entries(life).filter(([, v]) => v !== '')), warnDays: Number(__warn) || 30 });
  S.at = 0;
  H.toast('Saved');
  document.getElementById('as-settings-root').innerHTML = settingsHtml();
}
