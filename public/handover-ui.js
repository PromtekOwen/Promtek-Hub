// A customer's Handover tab: what an engineer taking the customer over needs to know. Most sections are
// line items with their own fields; a few are rich text. Each saves by itself a moment after typing stops.
// What the hub already holds (sites, contacts, their Jira team, Condor, obsolescence, visits, PSCs, their
// Drive folder) is shown from where it lives, with room beside it for what only people know.

let H = null;           // the hub's helpers: api, esc, toast, render, jiraBase, fullDate, timeOf, agoText, contactHtml, openTab
const view = document.getElementById('view');
const S = { key: null, data: null, live: null, liveFor: null, timers: new Map(), saving: new Set(), pending: new Set(), errors: new Map(), range: null, milesRun: null, uploading: 0, found: null, finding: '' };
const esc = (s) => H.esc(s);

const COLOURS = [['', 'Text colour'], ['#1f2933', 'Black'], ['#c62828', 'Red'], ['#e65100', 'Orange'], ['#2e7d32', 'Green'], ['#0277bd', 'Blue'], ['#6a1b9a', 'Purple'], ['#6b7785', 'Grey']];
const SIZES = [['', 'Size'], ['small', 'Small'], ['medium', 'Normal'], ['large', 'Large'], ['x-large', 'Larger']];
const STYLES = [['', 'Style'], ['p', 'Normal text'], ['h2', 'Heading'], ['h3', 'Subheading'], ['h4', 'Small heading'], ['blockquote', 'Quote']];
const OTHER = '__other';

export function init(helpers) {
  const first = !H;
  H = helpers;
  if (!first) return;
  view.addEventListener('click', (e) => { if (here()) onClick(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
  view.addEventListener('change', (e) => { if (here()) onChange(e); });
  view.addEventListener('keydown', (e) => { if (here()) onKey(e); });
  view.addEventListener('paste', (e) => { if (here()) onPaste(e); });
  view.addEventListener('drop', (e) => { if (here()) onDrop(e); });
  view.addEventListener('focusout', (e) => { if (here() && e.target.closest?.('[data-ho-sec]')) { const id = e.target.closest('[data-ho-sec]').dataset.hoSec; setTimeout(() => flush(id), 300); } });
  view.addEventListener('mousedown', (e) => { if (here() && e.target.closest('[data-ho-cmd]')) e.preventDefault(); });
  document.addEventListener('selectionchange', () => {
    if (!here()) return;
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    const r = sel.getRangeAt(0);
    const node = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
    const box = node?.closest?.('[data-ho-edit]');
    if (box) S.range = { id: box.dataset.hoEdit, range: r.cloneRange() };
  });
  window.addEventListener('beforeunload', (e) => { if (S.pending.size || S.saving.size) { e.preventDefault(); e.returnValue = ''; } });
}
const here = () => Boolean(view.querySelector('[data-ho-root]'));

// Before the customer page is drawn again: anything typed is saved.
export function keep() { for (const id of [...S.pending]) flush(id); }
export function forget() { S.key = null; S.data = null; S.live = null; S.liveFor = null; S.found = null; }

const sectionOf = (id) => S.data?.sections.find((s) => s.id === id) || null;
const rid = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export async function html(d) {
  if (S.key !== d.key || !S.data) {
    S.data = await H.api(`/api/customers/handover?key=${encodeURIComponent(d.key)}`);
    S.key = d.key;
  }
  const x = S.data;
  setTimeout(milesLater, 50);
  setTimeout(liveLater, 60);
  const p = x.progress;
  const pct = p.total ? Math.round((p.filled / p.total) * 100) : 0;
  const top = `<section class="card ho-top">
      <div class="ho-progress"><span class="bar"><span style="width:${pct}%"></span></span>
        <strong>${p.filled} of ${p.total} sections filled in</strong></div>
      <p class="muted" style="margin:.4rem 0 0">${x.lastUpdate ? `Last updated ${esc(H.timeOf(x.lastUpdate))}.` : 'Nothing has been written yet.'}
        Everything saves by itself a moment after you stop typing.</p>
      ${x.stale ? '<p class="notice-line" style="margin:.5rem 0 0">Nobody has updated this handover in over six months. Check it\'s still right.</p>' : ''}
    </section>`;
  const body = x.groups.map((g) => {
    const pulled = pulledFor(g.id, x);
    const secs = x.sections.filter((s) => s.group === g.id);
    if (!pulled && !secs.length) return '';
    return `<h2 class="ho-group">${esc(g.title)}</h2>${pulled}${secs.map(sectionHtml).join('')}`;
  }).join('');
  return `<div data-ho-root>${logoHtml()}${top}${body}</div>`;
}

// ---------- the company's logo ----------

function logoHtml() {
  const l = S.data.logo;
  return `<section class="card ho-logo" data-ho-logo>
      <div class="ho-logo-box">${l ? `<img src="${esc(l.src)}" alt="${esc(S.data.name)} logo">` : '<span class="muted">No logo yet</span>'}</div>
      <div class="ho-logo-side"><h3 style="margin:0">Company logo</h3>
        <p class="muted" style="margin:.2rem 0 .5rem">${l ? `Added by ${esc(l.by || 'someone')} ${esc(H.agoText(l.at))}. It shows on their card in Customers too.` : 'Shows here and on their card in Customers. A PNG with a see-through background looks best.'}</p>
        <div class="row"><label class="btn secondary small">${l ? 'Replace it' : 'Add a logo'}<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-ho-logo-file hidden></label>
          ${l ? '<button class="linklike danger" data-ho-logo-remove>Remove it</button>' : ''}</div></div>
    </section>`;
}

function redrawLogo() {
  const el = view.querySelector('[data-ho-logo]');
  if (!el) return;
  const t = document.createElement('div'); t.innerHTML = logoHtml();
  el.replaceWith(t.firstElementChild);
}

// Logos are kept small: no wider or taller than 500 pixels, still see-through where they were.
async function shrinkLogo(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 500 / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.size < 300 * 1024) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d');
  const jpeg = file.type === 'image/jpeg';
  if (jpeg) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob((b) => res(b || file), jpeg ? 'image/jpeg' : 'image/png', 0.9));
}

async function uploadLogo(file) {
  if (!file) return;
  const key = S.key;
  try {
    const blob = await shrinkLogo(file);
    const res = await fetch(`/api/customers/logo?key=${encodeURIComponent(key)}`, { method: 'POST', headers: { 'content-type': blob.type || file.type }, body: blob, credentials: 'include' });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.error || `the hub answered ${res.status}`);
    if (S.key !== key) return;
    S.data.logo = { src: r.logo, by: 'you', at: new Date().toISOString() };
    H.logoChanged?.(key, r.logo);
    redrawLogo(); H.toast('Logo saved');
  } catch (err) { H.toast(`The logo couldn't be saved: ${err.message}`); }
}

async function removeLogo() {
  if (!confirm('Remove their logo?')) return;
  const key = S.key;
  try {
    await H.api(`/api/customers/logo?key=${encodeURIComponent(key)}`, { method: 'DELETE' });
    S.data.logo = null; H.logoChanged?.(key, null); redrawLogo();
  } catch (err) { H.toast(err.message); }
}

// ---------- what's already on the customer page ----------

const fromOverview = (title, inner, note = 'From the Overview tab') => `<section class="card ho-sec ho-pulled">
    <div class="ho-sec-head"><h3>${esc(title)}</h3><span class="ho-from">${esc(note)} <button class="linklike" data-ho-overview>Change it there</button></span></div>
    <div class="ho-pulled-body">${inner}</div></section>`;

function pulledFor(group, x) {
  const p = x.pulled;
  if (group !== 'glance') return '';
  const jira = `<a href="${esc(H.jiraBase())}/browse/${esc(x.key)}" target="_blank" rel="noopener">${esc(x.key)}</a>`;
  const facts = `<section class="card ho-sec ho-pulled"><dl class="ho-facts"><div><dt>Jira project</dt><dd>${jira} · <a href="${esc(H.jiraBase())}/jira/core/projects/${esc(x.key)}/list" target="_blank" rel="noopener">Open the list</a></dd></div>
      <div><dt>Customer since</dt><dd>${p.customerSince ? `${esc(H.fullDate(p.customerSince.slice(0, 10)))} <small class="muted">(their first item in Jira)</small>` : '<span class="muted">Not known</span>'}</dd></div></dl></section>`;
  const a = p.about;
  const about = a ? fromOverview('About them', `<dl class="ho-facts">${[['What they do', a.business], ['Sector', a.sector], ['Size', a.size], ['Sites', a.sites], ['Notes', a.notes]]
    .filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`) : '';
  const sites = fromOverview('Sites and distance', p.sites.length ? `<ul class="ho-sites">${p.sites.map((s) => `<li><span>${s.label ? `<strong>${esc(s.label)}</strong><br>` : ''}${esc(s.address)}</span>
      <span class="ho-miles" data-ho-miles="${s.id}">${milesText(s.miles)}</span></li>`).join('')}</ul>` : '<p class="muted" style="margin:0">No site addresses yet.</p>');
  const prim = fromOverview('Primary contacts', p.primaries.length ? `<ul class="ho-people">${p.primaries.map((c) => `<li>${c.primaryFor ? `<small class="cust-primary-for">${esc(c.primaryFor)}</small>` : ''}${H.contactHtml(c)}</li>`).join('')}</ul>`
    : '<p class="muted" style="margin:0">No primary contact chosen yet.</p>');
  return `${facts}${about}${sites}${prim}`;
}

const milesText = (m) => {
  if (!m) return '<span class="muted">Working out the distance…</span>';
  if (m.error) return `<span class="muted" title="${esc(m.error)}">Distance not known</span>`;
  return `<strong>${m.miles} miles</strong> <small class="muted">${m.how === 'road' ? 'by road' : 'roughly, by road'} from the office</small>`;
};

async function milesLater() {
  if (!S.data || S.milesRun === S.key) return;
  if (!S.data.pulled.sites.some((s) => !s.miles)) return;
  const key = S.key;
  S.milesRun = key;
  for (let round = 0; round < 6; round++) {
    let r;
    try { r = await H.api('/api/customers/handover/miles', { method: 'POST', body: JSON.stringify({ key }) }); } catch { break; }
    if (S.key !== key) return;
    for (const s of r.sites) {
      const site = S.data.pulled.sites.find((x) => x.id === s.id);
      if (site) site.miles = s.miles;
      const el = view.querySelector(`[data-ho-miles="${s.id}"]`);
      if (el && s.miles) el.innerHTML = milesText(s.miles);
    }
    if (!r.more) break;
  }
}

// What comes from Jira and Drive: read once the page is showing, then the sections that use it are drawn again.
async function liveLater(fresh = false) {
  if (!S.data || (!fresh && S.liveFor === S.key)) return;
  const key = S.key;
  S.liveFor = key;
  try { S.live = await H.api(`/api/customers/handover/live?key=${encodeURIComponent(key)}${fresh ? '&fresh=1' : ''}`); } catch (err) { S.live = { error: err.message, team: [], visits: [] }; }
  if (S.key !== key) return;
  for (const id of ['team', 'legacy', 'commissioning', 'training']) redraw(id);
}

// ---------- the sections ----------

const metaText = (s) => (S.errors.get(s.id) ? `<span class="bad">${esc(S.errors.get(s.id))}</span>`
  : S.saving.has(s.id) ? 'Saving…' : S.pending.has(s.id) ? 'Not saved yet'
    : s.kind === 'team' ? 'From Jira'
      : s.updatedAt ? `Updated by ${esc(s.updatedBy || 'someone')} ${esc(H.agoText(s.updatedAt))}` : 'Not filled in yet');

function sectionHtml(s) {
  return `<section class="card ho-sec${s.filled ? ' filled' : ''}" data-ho-sec="${esc(s.id)}">
      <div class="ho-sec-head"><h3>${esc(s.title)}</h3><span class="ho-meta" data-ho-meta="${esc(s.id)}">${metaText(s)}</span></div>
      ${s.hint ? `<p class="help ho-hint">${esc(s.hint)}</p>` : ''}
      ${bodyOf(s)}
      ${s.earlier ? `<details class="ho-earlier"><summary>Written here before this section had its own fields</summary><div class="rich-doc">${s.earlier}</div>
        <p style="margin:.4rem 0 0"><button class="linklike danger" data-ho-clear-earlier="${esc(s.id)}">Remove this once it's copied into the fields above</button></p></details>` : ''}
    </section>`;
}

function redraw(id) {
  const s = sectionOf(id);
  const el = view.querySelector(`[data-ho-sec="${CSS.escape(id)}"]`);
  if (!s || !el) return;
  const t = document.createElement('div');
  t.innerHTML = sectionHtml(s);
  el.replaceWith(t.firstElementChild);
}

function bodyOf(s) {
  switch (s.kind) {
    case 'rich': return `${toolbar(esc(s.id))}<div class="ho-edit rich-doc" contenteditable="true" data-ho-edit="${esc(s.id)}" role="textbox" aria-multiline="true" aria-label="${esc(s.title)}" data-placeholder="Write here">${s.html || ''}</div>`;
    case 'bullets': return bulletsHtml(s);
    case 'fields': return `<div class="ho-fields">${s.fields.map((f) => fieldHtml(s.id, f, s.data[f.id] || '', { path: f.id })).join('')}</div>`;
    case 'team': return teamHtml();
    case 'comms': return commsHtml(s);
    case 'legacy': return `${legacyHtml()}${rowsHtml(s, s.fields, s.data.rows, 'rows')}`;
    case 'software': return softwareHtml(s);
    case 'bugs': return `${rowsHtml(s, s.fields, s.data.rows, 'rows')}${openPscsHtml()}`;
    case 'visits': return visitsHtml(s);
    case 'recurring': return `${recurringHtml()}${rowsHtml(s, s.fields, s.data.rows, 'rows')}`;
    case 'tickets': return ticketsHtml(s);
    case 'training': return `${driveHtml()}${rowsHtml(s, s.fields, s.data.rows, 'rows')}`;
    default: return rowsHtml(s, s.fields, s.data.rows, 'rows');
  }
}

// One field. path says where its value lives in the section's data: "goal", "rows.3.goal", "visits.ABC-1.goal".
function fieldHtml(secId, f, value, { path, compact = false } = {}) {
  const a = `data-ho-field="${esc(secId)}" data-path="${esc(path)}" aria-label="${esc(f.label)}"`;
  let input;
  if (f.type === 'area') input = `<textarea rows="${Math.min(8, Math.max(1, String(value).split('\n').length))}" ${a}>${esc(value)}</textarea>`;
  else if (f.type === 'date') input = `<input type="date" ${a} value="${esc(value)}">`;
  else if (f.type === 'url') input = `<span class="ho-url"><input type="url" ${a} value="${esc(value)}" placeholder="https://promtek.atlassian.net/wiki/…">${/^https?:\/\//.test(value) ? `<a href="${esc(value)}" target="_blank" rel="noopener" class="btn secondary small">Open</a>` : ''}</span>`;
  else if (f.type === 'select' || f.type === 'doctype' || f.type === 'contact') {
    const opts = f.type === 'doctype' ? S.data.docTypes.map((n) => [n, n])
      : f.type === 'contact' ? S.data.pulled.contacts.map((c) => [c.name, `${c.name}${c.jobTitle ? `, ${c.jobTitle}` : ''}`])
        : (f.options || []).map((o) => [o, o]);
    if (value && !opts.some(([v]) => v === value)) opts.unshift([value, value]);
    input = `<select ${a}><option value="">${f.type === 'contact' ? 'Choose a contact' : 'Choose…'}</option>${opts.map(([v, l]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  } else input = `<input type="text" ${a} value="${esc(value)}">`;
  return `<label class="ho-field${f.type === 'area' ? ' wide' : ''}${compact ? ' compact' : ''}"><span>${esc(f.label)}</span>${input}</label>`;
}

function rowsHtml(s, fields, rows, base) {
  return `<div class="ho-items">${(rows || []).map((r, i) => `<div class="ho-item" data-ho-row="${esc(r.id)}">
      <div class="ho-item-fields">${fields.map((f) => fieldHtml(s.id, f, r[f.id] || '', { path: `${base}.${i}.${f.id}` })).join('')}</div>
      <button class="ho-x" data-ho-remove="${esc(s.id)}" data-base="${esc(base)}" data-i="${i}" title="Remove this" aria-label="Remove this">×</button></div>`).join('')}</div>
    <button class="btn secondary small ho-add" data-ho-add="${esc(s.id)}" data-base="${esc(base)}">+ ${esc(s.add || 'Add new')}</button>`;
}

function bulletsHtml(s) {
  const list = s.data.list.length ? s.data.list : [''];
  return `<ul class="ho-bullets">${list.map((t, i) => `<li><input type="text" data-ho-bullet="${esc(s.id)}" data-i="${i}" value="${esc(t)}" placeholder="${i ? '' : 'Type, then press Enter for the next one'}" aria-label="${esc(s.title)} ${i + 1}">
      ${list.length > 1 || t ? `<button class="ho-x" data-ho-bullet-x="${esc(s.id)}" data-i="${i}" title="Remove" aria-label="Remove">×</button>` : ''}</li>`).join('')}</ul>
    <button class="btn secondary small ho-add" data-ho-bullet-add="${esc(s.id)}">+ Add another</button>`;
}

function teamHtml() {
  const L = S.live;
  if (!L) return '<p class="muted" style="margin:0">Reading their Jira project…</p>';
  if (!L.team?.length) return `<p class="muted" style="margin:0">${L.error ? esc(L.error) : 'Nobody is assigned to anything open in their project.'}</p>`;
  const face = (t) => `<span class="ho-face">${t.avatar ? `<img src="${esc(t.avatar)}" alt="">` : esc(String(t.name).split(/\s+/).slice(0, 2).map((x) => x[0] || '').join('').toUpperCase())}</span>`;
  const open = L.team.find((t) => t.id === S.teamOpen);
  return `<ul class="ho-team">${L.team.map((t) => `<li><button class="ho-person${S.teamOpen === t.id ? ' on' : ''}" data-ho-person="${esc(t.id)}" aria-expanded="${S.teamOpen === t.id}">
      ${face(t)}<span class="ho-person-name">${esc(t.name)}</span><span class="psc-chip plain">${t.count} open ${t.count === 1 ? 'item' : 'items'}</span></button></li>`).join('')}</ul>
    ${open ? `<div class="ho-person-items"><strong>${esc(open.name)}'s open items</strong>
      <ul class="ho-links">${(open.items || []).map((x) => `<li><a href="${esc(H.jiraBase())}/browse/${esc(x.key)}" target="_blank" rel="noopener">${esc(x.key)}</a> ${esc(x.summary)} <small class="muted">${esc([x.type, x.status].filter(Boolean).join(' · '))}</small></li>`).join('')}</ul>
      ${open.count > (open.items || []).length ? `<p class="muted" style="margin:.3rem 0 0"><small>The ${open.items.length} most recently updated of ${open.count}.</small></p>` : ''}</div>` : ''}
    <p class="muted" style="margin:.5rem 0 0"><small>Read from Jira ${L.at ? esc(H.agoText(L.at)) : ''}. <button class="linklike" data-ho-live-fresh>Read again</button></small></p>`;
}

// Each of their contacts is a line: how they like to be reached, and anything that makes it harder.
function commsHtml(s) {
  const people = S.data.pulled.contacts;
  if (!people.length) return '<p class="muted" style="margin:0">No contacts yet. Add them on the Overview tab, and they appear here. <button class="linklike" data-ho-overview>Go to Overview</button></p>';
  const methods = S.data.methods;
  return `<div class="ho-items">${people.map((c) => {
    const k = String(c.id);
    const v = s.data.contacts[k] || {};
    const other = v.method && !methods.includes(v.method) ? true : v._other;
    const sel = `<select data-ho-method="${esc(k)}" aria-label="Preferred way to contact ${esc(c.name)}"><option value="">Choose…</option>${methods.map((m) => `<option${m === v.method ? ' selected' : ''}>${esc(m)}</option>`).join('')}
      <option value="${OTHER}"${other ? ' selected' : ''}>Other…</option></select>`;
    return `<div class="ho-item ho-contact"><div class="ho-contact-who">${H.contactHtml(c)}${c.primary ? ' <span class="psc-chip plain">Primary</span>' : ''}</div>
      <div class="ho-item-fields">
        <label class="ho-field"><span>Preferred way to contact</span>${sel}${other ? `<input type="text" data-ho-field="comms" data-path="contacts.${esc(k)}.method" value="${esc(v.method && !methods.includes(v.method) ? v.method : '')}" placeholder="How they like to be contacted" aria-label="Other way to contact" maxlength="60">` : ''}</label>
        ${fieldHtml('comms', { id: 'challenge', label: 'Challenge', type: 'area' }, v.challenge || '', { path: `contacts.${k}.challenge` })}
        ${fieldHtml('comms', { id: 'workaround', label: 'Solution or workaround', type: 'area' }, v.workaround || '', { path: `contacts.${k}.workaround` })}
      </div></div>`;
  }).join('')}</div>`;
}

function legacyHtml() {
  const L = S.live;
  if (!L) return '<div class="ho-pulled-inline muted">Looking for their obsolescence report…</div>';
  const o = L.obsolescence;
  if (!o) return '';
  const r = o.report;
  return `<div class="ho-pulled-inline">
      <div class="ho-sec-head"><strong>Obsolescence</strong><span class="psc-chip ${o.due ? 'warn' : 'good'}">${o.due ? 'Due a new survey' : 'Survey up to date'}</span></div>
      <dl class="ho-facts" style="margin-top:.4rem">
        <div><dt>Latest report</dt><dd>${r ? `<a href="${esc(H.jiraBase())}/browse/${esc(r.key)}" target="_blank" rel="noopener">${esc(r.key)}</a> ${esc(r.summary)} <span class="psc-chip plain">${esc(r.status)}</span>${r.link ? ` <a href="${esc(r.link)}" target="_blank" rel="noopener">Open the report</a>` : ''}` : '<span class="muted">None in Jira</span>'}</dd></div>
        <div><dt>Last survey</dt><dd>${o.lastSurvey ? `${esc(H.fullDate(o.lastSurvey.slice(0, 10)))}${o.surveyLink ? ` · <a href="${esc(o.surveyLink)}" target="_blank" rel="noopener">The survey</a>` : ''}` : '<span class="muted">None in the hub</span>'}</dd></div>
        <div><dt>On their contract</dt><dd>${o.contractSurvey ? `<a href="${esc(H.jiraBase())}/browse/${esc(o.contractSurvey.key)}" target="_blank" rel="noopener">${esc(o.contractSurvey.key)}</a> ${o.contractSurvey.done ? 'done' : 'still to do'}` : '<span class="muted">No survey on an active contract</span>'}</dd></div>
      </dl><p class="muted" style="margin:.3rem 0 0"><small>${esc(o.why)}</small></p></div>`;
}

function softwareHtml(s) {
  const x = S.data;
  const condor = x.pulled.condor.map((c) => {
    const v = s.data.condor[String(c.id)] || {};
    const version = x.canEditCondor
      ? `<select data-ho-condor-version="${c.id}" aria-label="Condor version for ${esc(c.name)}"><option value="">Not set</option>${[...new Set([...(x.condorVersions || []), c.version].filter(Boolean))].map((n) => `<option${n === c.version ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`
      : `<strong>${esc(c.version || 'Not set')}</strong>`;
    return `<div class="ho-item ho-condor"><div class="ho-condor-head"><span class="ho-condor-name">Condor · ${esc(c.name)}</span><span class="ho-from">From the Condor tile</span></div>
      <dl class="ho-facts"><div><dt>Version</dt><dd>${version}</dd></div><div><dt>Hosting</dt><dd>${esc(c.hosting || '—')}</dd></div><div><dt>Tier</dt><dd>${esc(c.tier || '—')}</dd></div>
        <div><dt>Add-ons</dt><dd>${esc((c.addons || []).join(', ') || '—')}</dd></div>${c.users ? `<div><dt>Users</dt><dd>${c.users}</dd></div>` : ''}</dl>
      <div class="ho-item-fields">${s.condorFields.map((f) => fieldHtml(s.id, f, v[f.id] || '', { path: `condor.${c.id}.${f.id}` })).join('')}</div></div>`;
  }).join('');
  return `<div class="ho-items">${condor}</div>${rowsHtml(s, s.fields, s.data.rows, 'rows')}`;
}

function openPscsHtml() {
  const list = S.data.pulled.openPscs || [];
  return `<details class="ho-fold"><summary>Their open PSCs <span class="cust-sec-count">${list.length}</span></summary>
      ${list.length ? `<ul class="ho-links">${list.map((p) => `<li><a href="${esc(H.jiraBase())}/browse/${esc(p.key)}" target="_blank" rel="noopener">${esc(p.key)}</a> ${esc(p.summary || '')} <span class="psc-chip plain">${esc(p.status || '')}</span>${p.assignee ? ` <small class="muted">${esc(p.assignee)}</small>` : ''}</li>`).join('')}</ul>` : '<p class="muted" style="margin:.4rem 0 0">No open PSCs.</p>'}</details>`;
}

function visitsHtml(s) {
  const L = S.live;
  const visits = L?.visits || [];
  const top = !L ? '<p class="muted" style="margin:0 0 .5rem">Reading their visits from Jira…</p>'
    : visits.length ? `<div class="ho-items">${visits.map((v) => {
      const d = s.data.visits[v.key] || {};
      return `<div class="ho-item"><div class="ho-condor-head"><span><a href="${esc(H.jiraBase())}/browse/${esc(v.key)}" target="_blank" rel="noopener">${esc(v.key)}</a> ${esc(v.summary)}</span>
          <span class="ho-from">${esc(v.type)} · ${esc(v.status)}${v.date ? ` · ${esc(H.fullDate(v.date))}` : ''}</span></div>
        <div class="ho-item-fields">${s.fields.map((f) => fieldHtml(s.id, f, d[f.id] || '', { path: `visits.${v.key}.${f.id}` })).join('')}</div></div>`;
    }).join('')}</div>`
      : `<p class="muted" style="margin:0 0 .5rem">${L.errors?.length ? `Jira couldn't be read: ${esc(L.errors[0])}` : 'No commissioning, service or calibration visits in their Jira project.'}</p>`;
  return `${top}${rowsHtml(s, s.manualFields, s.data.rows, 'rows')}`;
}

function recurringHtml() {
  const r = S.data.pulled.recurring;
  if (!r?.groups?.length) return `<p class="muted" style="margin:0 0 .5rem">${r?.total ? `None of their ${r.total} PSCs share enough words to group.` : 'No PSCs for them in the hub yet.'}</p>`;
  return `<details class="ho-fold" open><summary>Similar PSCs <span class="cust-sec-count">${r.groups.length}</span></summary>
      <p class="help" style="margin:.3rem 0">Their PSCs grouped by the words their titles share, out of ${r.total}. A guide to what keeps coming up, not a diagnosis.</p>
      <ul class="ho-groups">${r.groups.map((g, i) => `<li><details><summary><strong>${esc(g.term)}</strong> <span class="psc-chip plain">${g.count} tickets</span>${g.open ? ` <span class="psc-chip warn">${g.open} open</span>` : ''}
          ${g.latest ? `<small class="muted">latest ${esc(H.fullDate(g.latest.slice(0, 10)))}</small>` : ''}</summary>
        <ul class="ho-links">${g.tickets.map((t) => `<li><a href="${esc(H.jiraBase())}/browse/${esc(t.key)}" target="_blank" rel="noopener">${esc(t.key)}</a> ${esc(t.summary || '')} <small class="muted">${esc(t.status || '')}</small></li>`).join('')}</ul>
        <button class="linklike" data-ho-recurring-add="${i}">Add this as a recurring issue below</button></details></li>`).join('')}</ul></details>`;
}

function ticketsHtml(s) {
  const rows = s.data.rows;
  const found = S.found;
  return `<div class="ho-items">${rows.map((r, i) => `<div class="ho-item" data-ho-row="${esc(r.id)}">
      <div class="ho-condor-head"><span><a href="${esc(H.jiraBase())}/browse/${esc(r.key)}" target="_blank" rel="noopener"><strong>${esc(r.key)}</strong></a> ${esc(r.summary)}</span>
        <span class="ho-from">${esc([r.type, r.status].filter(Boolean).join(' · '))}</span></div>
      <div class="ho-item-fields">${fieldHtml(s.id, s.fields[0], r.why || '', { path: `rows.${i}.why` })}</div>
      <button class="ho-x" data-ho-remove="tickets" data-base="rows" data-i="${i}" title="Remove this" aria-label="Remove this">×</button></div>`).join('')}</div>
    <div class="ho-find"><input type="search" data-ho-find value="${esc(S.finding)}" placeholder="Type a Jira key, like ${esc(S.key)}-204, or words to search their project" aria-label="Find a Jira ticket">
      <button class="btn secondary small" data-ho-find-go>Find</button></div>
    ${found ? `<ul class="ho-found">${found.issues.length ? found.issues.map((x, i) => `<li><button class="linklike" data-ho-find-pick="${i}"><strong>${esc(x.key)}</strong> ${esc(x.summary)}</button> <small class="muted">${esc(x.status)}</small></li>`).join('')
      : `<li class="muted">${found.notFound ? 'There\'s no ticket with that key.' : 'Nothing found.'}</li>`}</ul>` : ''}`;
}

function driveHtml() {
  const L = S.live;
  const d = L?.drive;
  const inner = !L ? '<span class="muted">Looking for their Google Drive folder…</span>'
    : d?.link ? `<a class="btn secondary small" href="${esc(d.link)}" target="_blank" rel="noopener">Open their Google Drive folder</a>`
      : d?.missing ? '<span class="muted">They don\'t have a folder in the projects folder in Google Drive yet. One is made with their first order.</span>'
        : d?.error ? `<span class="muted">Google Drive couldn't be read: ${esc(d.error)}</span>` : '<span class="muted">Google Drive isn\'t connected.</span>';
  return `<div class="ho-pulled-inline">${inner}</div>`;
}

// ---------- changes ----------

function setMeta(id) {
  const s = sectionOf(id);
  const el = view.querySelector(`[data-ho-meta="${CSS.escape(id)}"]`);
  if (s && el) el.innerHTML = metaText(s);
}

function touch(id) {
  S.pending.add(id); S.errors.delete(id);
  setMeta(id);
  clearTimeout(S.timers.get(id));
  S.timers.set(id, setTimeout(() => flush(id), 1500));
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = /^\d+$/.test(parts[i]) && Array.isArray(o) ? Number(parts[i]) : parts[i];
    if (o[k] == null || typeof o[k] !== 'object') o[k] = {};
    o = o[k];
  }
  o[parts.at(-1)] = value;
}

function autogrow(el) { if (el.tagName === 'TEXTAREA') { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight + 2, 400)}px`; } }

function onInput(e) {
  const el = e.target;
  const box = el.closest?.('[data-ho-edit]');
  if (box) { const s = sectionOf(box.dataset.hoEdit); if (s) { s.html = box.innerHTML; touch(s.id); } return; }
  if (el.dataset.hoField) {
    const s = sectionOf(el.dataset.hoField);
    if (!s) return;
    setPath(s.data, el.dataset.path, el.value);
    autogrow(el);
    touch(s.id);
    return;
  }
  if (el.dataset.hoBullet) {
    const s = sectionOf(el.dataset.hoBullet);
    if (!s.data.list.length) s.data.list = [''];
    s.data.list[Number(el.dataset.i)] = el.value;
    touch(s.id);
    return;
  }
  if (el.matches('[data-ho-find]')) S.finding = el.value;
}

function onChange(e) {
  const el = e.target;
  if (el.matches('[data-ho-logo-file]')) { uploadLogo(el.files?.[0]); el.value = ''; return; }
  if (el.dataset.hoFile || el.dataset.hoSel) return richChange(e);
  if (el.dataset.hoMethod != null) {
    const s = sectionOf('comms');
    const k = el.dataset.hoMethod;
    const v = s.data.contacts[k] || (s.data.contacts[k] = {});
    if (el.value === OTHER) { v._other = true; v.method = ''; redraw('comms'); view.querySelector(`[data-path="contacts.${CSS.escape(k)}.method"]`)?.focus(); return; }
    v._other = false; v.method = el.value;
    touch('comms'); redraw('comms');
    return;
  }
  if (el.dataset.hoCondorVersion) { condorVersion(el); return; }
  if (el.dataset.hoField && el.tagName === 'SELECT') onInput(e);
}

async function condorVersion(el) {
  el.disabled = true;
  try {
    await H.api('/api/condor-sites/save', { method: 'POST', body: JSON.stringify({ id: Number(el.dataset.hoCondorVersion), version: el.value }) });
    const c = S.data.pulled.condor.find((x) => String(x.id) === el.dataset.hoCondorVersion);
    if (c) c.version = el.value || null;
    H.toast('Condor version saved');
  } catch (err) { H.toast(err.message); }
  el.disabled = false;
}

function onKey(e) {
  const el = e.target;
  if (el.dataset?.hoBullet) {
    const s = sectionOf(el.dataset.hoBullet);
    const i = Number(el.dataset.i);
    if (!s.data.list.length) s.data.list = [''];
    if (e.key === 'Enter') {
      e.preventDefault();
      s.data.list.splice(i + 1, 0, '');
      redraw(s.id);
      view.querySelector(`[data-ho-bullet="${CSS.escape(s.id)}"][data-i="${i + 1}"]`)?.focus();
    } else if (e.key === 'Backspace' && !el.value && s.data.list.length > 1) {
      e.preventDefault();
      s.data.list.splice(i, 1); touch(s.id); redraw(s.id);
      const prev = view.querySelector(`[data-ho-bullet="${CSS.escape(s.id)}"][data-i="${Math.max(0, i - 1)}"]`);
      if (prev) { prev.focus(); prev.setSelectionRange(prev.value.length, prev.value.length); }
    }
    return;
  }
  if (el.matches?.('[data-ho-find]') && e.key === 'Enter') { e.preventDefault(); find(); }
}

async function find() {
  const q = S.finding.trim();
  if (!q) return;
  const btn = view.querySelector('[data-ho-find-go]');
  if (btn) btn.disabled = true;
  try { S.found = await H.api(`/api/customers/handover/find?key=${encodeURIComponent(S.key)}&q=${encodeURIComponent(q)}`); } catch (err) { H.toast(err.message); }
  redraw('tickets');
  view.querySelector('[data-ho-find]')?.focus();
}

function onClick(e) {
  const t = (sel) => e.target.closest(sel);
  if (t('[data-ho-overview]')) { H.openTab('overview'); return; }
  if (t('[data-ho-logo-remove]')) { removeLogo(); return; }
  if (t('[data-ho-cmd]')) { richClick(e); return; }
  const person = t('[data-ho-person]');
  if (person) { S.teamOpen = S.teamOpen === person.dataset.hoPerson ? null : person.dataset.hoPerson; redraw('team'); return; }
  if (t('[data-ho-live-fresh]')) { S.live = null; redraw('team'); liveLater(true); return; }
  const add = t('[data-ho-add]');
  if (add) {
    const s = sectionOf(add.dataset.hoAdd);
    const list = (s.data[add.dataset.base] ||= []);
    list.push({ id: rid() });
    redraw(s.id);
    const rows = view.querySelectorAll(`[data-ho-sec="${CSS.escape(s.id)}"] .ho-item[data-ho-row]`);
    rows[rows.length - 1]?.querySelector('input, textarea, select')?.focus();
    return;
  }
  const rm = t('[data-ho-remove]');
  if (rm) {
    const s = sectionOf(rm.dataset.hoRemove);
    const list = s.data[rm.dataset.base] || [];
    const row = list[Number(rm.dataset.i)];
    const hasText = row && Object.entries(row).some(([k, v]) => k !== 'id' && String(v || '').trim());
    if (hasText && !confirm('Remove this line?')) return;
    list.splice(Number(rm.dataset.i), 1);
    touch(s.id); redraw(s.id);
    return;
  }
  const bAdd = t('[data-ho-bullet-add]');
  if (bAdd) {
    const s = sectionOf(bAdd.dataset.hoBulletAdd);
    if (!s.data.list.length) s.data.list = [''];
    s.data.list.push('');
    redraw(s.id);
    view.querySelector(`[data-ho-bullet="${CSS.escape(s.id)}"][data-i="${s.data.list.length - 1}"]`)?.focus();
    return;
  }
  const bX = t('[data-ho-bullet-x]');
  if (bX) {
    const s = sectionOf(bX.dataset.hoBulletX);
    s.data.list.splice(Number(bX.dataset.i), 1);
    touch(s.id); redraw(s.id);
    return;
  }
  const rec = t('[data-ho-recurring-add]');
  if (rec) {
    const g = S.data.pulled.recurring.groups[Number(rec.dataset.hoRecurringAdd)];
    const s = sectionOf('recurring');
    s.data.rows.push({ id: rid(), issue: `${g.term} (${g.count} PSCs: ${g.tickets.slice(0, 6).map((x) => x.key).join(', ')}${g.count > 6 ? '…' : ''})`, solution: '', cause: '' });
    touch(s.id); redraw(s.id);
    return;
  }
  if (t('[data-ho-find-go]')) { find(); return; }
  const pick = t('[data-ho-find-pick]');
  if (pick) {
    const x = S.found.issues[Number(pick.dataset.hoFindPick)];
    const s = sectionOf('tickets');
    if (!s.data.rows.some((r) => r.key === x.key)) s.data.rows.push({ id: rid(), key: x.key, summary: x.summary, status: x.status, type: x.type, why: '' });
    S.found = null; S.finding = '';
    touch(s.id); redraw(s.id);
    const rows = view.querySelectorAll('[data-ho-sec="tickets"] textarea');
    rows[rows.length - 1]?.focus();
    return;
  }
  const clr = t('[data-ho-clear-earlier]');
  if (clr) {
    const s = sectionOf(clr.dataset.hoClearEarlier);
    if (!confirm('Remove the text written here before? Copy anything you need into the fields first.')) return;
    s.earlier = null; s.clearEarlier = true;
    touch(s.id); redraw(s.id);
  }
}

async function flush(id) {
  clearTimeout(S.timers.get(id));
  if (!S.pending.has(id) || S.saving.has(id)) return;
  const s = sectionOf(id);
  if (!s) return;
  if (S.uploading) { S.timers.set(id, setTimeout(() => flush(id), 800)); return; }
  // Typing in a field still: wait for it to stop.
  S.pending.delete(id); S.saving.add(id); setMeta(id);
  const key = S.key;
  const body = { key, section: id };
  if (s.kind === 'rich') body.html = s.html;
  else { body.data = s.data; if (s.clearEarlier) body.html = null; }
  try {
    const r = await H.api('/api/customers/handover/save', { method: 'POST', body: JSON.stringify(body) });
    if (S.key !== key) return;
    const was = s.filled;
    Object.assign(s, { filled: r.filled, updatedBy: r.updatedBy, updatedAt: r.updatedAt });
    if (r.methods) S.data.methods = r.methods;
    s.clearEarlier = false;
    S.data.lastUpdate = r.updatedAt; S.data.stale = false;
    if (s.counted && was !== r.filled) { S.data.progress.filled += r.filled ? 1 : -1; refreshTop(); }
    view.querySelector(`[data-ho-sec="${CSS.escape(id)}"]`)?.classList.toggle('filled', r.filled);
  } catch (err) {
    S.errors.set(id, `Not saved: ${err.message}`);
    S.pending.add(id);
  }
  S.saving.delete(id); setMeta(id);
  if (S.pending.has(id) && !S.errors.has(id)) touch(id);
}

function refreshTop() {
  const p = S.data.progress;
  const top = view.querySelector('.ho-progress');
  if (!top) return;
  const pct = p.total ? Math.round((p.filled / p.total) * 100) : 0;
  top.querySelector('.bar > span').style.width = `${pct}%`;
  top.querySelector('strong').textContent = `${p.filled} of ${p.total} sections filled in`;
}

function toolbar(id) {
  const b = (cmd, label, title, arg = '') => `<button type="button" class="ho-btn" data-ho-cmd="${cmd}"${arg ? ` data-arg="${arg}"` : ''} data-for="${id}" title="${title}" aria-label="${title}">${label}</button>`;
  const sel = (kind, list) => `<select class="ho-sel" data-ho-sel="${kind}" data-for="${id}" aria-label="${list[0][1]}">${list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>`;
  return `<div class="ho-bar" role="toolbar" aria-label="Formatting">
      ${sel('style', STYLES)}${sel('size', SIZES)}${sel('colour', COLOURS)}
      <span class="ho-sep"></span>${b('bold', '<b>B</b>', 'Bold (Ctrl+B)')}${b('italic', '<i>I</i>', 'Italic (Ctrl+I)')}${b('underline', '<u>U</u>', 'Underline (Ctrl+U)')}${b('strikeThrough', '<s>S</s>', 'Strikethrough')}
      <span class="ho-sep"></span>${b('insertUnorderedList', '• List', 'Bulleted list')}${b('insertOrderedList', '1. List', 'Numbered list')}${b('link', 'Link', 'Add a link')}
      <span class="ho-sep"></span>${b('table', 'Table', 'Add a table')}${b('row', '+ Row', 'Add a row below')}${b('col', '+ Column', 'Add a column to the right')}${b('delrow', '− Row', 'Remove this row')}${b('delcol', '− Column', 'Remove this column')}
      <span class="ho-sep"></span><label class="ho-btn ho-pic" title="Add a picture">Picture<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple data-ho-file="${id}" hidden></label>
      ${b('removeFormat', 'Clear', 'Clear formatting')}</div>`;
}

// ---------- formatting ----------

function focusSection(id) {
  const box = view.querySelector(`[data-ho-edit="${CSS.escape(id)}"]`);
  if (!box) return null;
  box.focus();
  if (S.range?.id === id) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(S.range.range); }
  return box;
}
const changed = (box) => box.dispatchEvent(new Event('input', { bubbles: true }));

function cellAtCaret(box) {
  const sel = window.getSelection();
  const n = sel?.anchorNode;
  const el = n ? (n.nodeType === 1 ? n : n.parentElement) : null;
  const cell = el?.closest?.('td, th');
  return cell && box.contains(cell) ? cell : null;
}

function richClick(e) {
  const btn = e.target.closest('[data-ho-cmd]');
  if (!btn) return;
  const id = btn.dataset.for;
  const box = focusSection(id);
  if (!box) return;
  const cmd = btn.dataset.hoCmd;
  if (cmd === 'link') {
    const url = prompt('The link (starting https://)', 'https://');
    if (!url || !/^(https?:\/\/|mailto:)/i.test(url.trim())) return;
    focusSection(id);
    if (window.getSelection().isCollapsed) document.execCommand('insertHTML', false, `<a href="${esc(url.trim())}">${esc(url.trim())}</a>`);
    else document.execCommand('createLink', false, url.trim());
  } else if (cmd === 'table') {
    document.execCommand('insertHTML', false, '<table id="ho-new-table"><thead><tr><th><br></th><th><br></th><th><br></th></tr></thead><tbody><tr><td><br></td><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td><td><br></td></tr></tbody></table><p><br></p>');
    const t = box.querySelector('#ho-new-table');
    if (t) {
      t.removeAttribute('id');
      const r = document.createRange(); r.setStart(t.querySelector('th, td'), 0); r.collapse(true);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    }
  } else if (['row', 'col', 'delrow', 'delcol'].includes(cmd)) {
    const cell = cellAtCaret(box);
    if (!cell) { H.toast('Click in a table cell first.'); return; }
    const tr = cell.parentElement;
    const tableEl = cell.closest('table');
    const index = [...tr.children].indexOf(cell);
    if (cmd === 'row') {
      const row = document.createElement('tr');
      for (let i = 0; i < tr.children.length; i++) { const td = document.createElement('td'); td.innerHTML = '<br>'; row.appendChild(td); }
      if (tr.parentElement.tagName === 'THEAD') { let tb = tableEl.querySelector('tbody'); if (!tb) { tb = document.createElement('tbody'); tableEl.appendChild(tb); } tb.prepend(row); } else tr.after(row);
    } else if (cmd === 'col') {
      for (const r of tableEl.querySelectorAll('tr')) { const ref = r.children[index]; const c = document.createElement(r.parentElement.tagName === 'THEAD' ? 'th' : 'td'); c.innerHTML = '<br>'; if (ref) ref.after(c); else r.appendChild(c); }
    } else if (cmd === 'delrow') {
      if (tableEl.querySelectorAll('tr').length <= 1) tableEl.remove(); else tr.remove();
    } else if (cmd === 'delcol') {
      if (tr.children.length <= 1) tableEl.remove(); else for (const r of tableEl.querySelectorAll('tr')) r.children[index]?.remove();
    }
  } else if (cmd === 'removeFormat') {
    document.execCommand('removeFormat');
  } else {
    document.execCommand(cmd, false, btn.dataset.arg || null);
  }
  changed(box);
}

function richChange(e) {
  const el = e.target;
  if (el.dataset.hoFile) { pictures(el.dataset.hoFile, [...el.files]); el.value = ''; return; }
  const kind = el.dataset.hoSel;
  if (!kind) return;
  const v = el.value; el.value = '';
  if (!v) return;
  const box = focusSection(el.dataset.for);
  if (!box) return;
  if (kind === 'style') document.execCommand('formatBlock', false, `<${v}>`);
  if (kind === 'colour') { document.execCommand('styleWithCSS', false, true); document.execCommand('foreColor', false, v); document.execCommand('styleWithCSS', false, false); }
  if (kind === 'size') {
    document.execCommand('styleWithCSS', false, false);
    document.execCommand('fontSize', false, '7');
    for (const f of box.querySelectorAll('font[size="7"]')) { const span = document.createElement('span'); span.style.fontSize = v; span.innerHTML = f.innerHTML; f.replaceWith(span); }
  }
  changed(box);
}

// ---------- pictures ----------

function onPaste(e) {
  const box = e.target.closest?.('[data-ho-edit]');
  if (!box) return;
  const files = [...(e.clipboardData?.files || [])].filter((f) => /^image\//.test(f.type));
  if (files.length) { e.preventDefault(); pictures(box.dataset.hoEdit, files); }
}
function onDrop(e) {
  const box = e.target.closest?.('[data-ho-edit]');
  if (!box) return;
  const files = [...(e.dataTransfer?.files || [])].filter((f) => /^image\//.test(f.type));
  if (!files.length) return;
  e.preventDefault();
  const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
  if (r) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); S.range = { id: box.dataset.hoEdit, range: r.cloneRange() }; }
  pictures(box.dataset.hoEdit, files);
}

// Big pictures are made smaller before they're kept; small screenshots stay as they are.
async function shrink(file) {
  if (file.size < 350 * 1024 && /png|gif/.test(file.type)) return file;
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob((b) => res(b || file), 'image/jpeg', 0.85));
}

async function pictures(id, files) {
  const key = S.key;
  for (const file of files.slice(0, 10)) {
    S.uploading++;
    const mark = `ho-up-${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    const box = focusSection(id);
    if (!box) { S.uploading--; return; }
    document.execCommand('insertHTML', false, `<span id="${mark}" class="ho-uploading">Adding picture…</span>`);
    try {
      const blob = await shrink(file);
      const res = await fetch(`/api/customers/handover/image?key=${encodeURIComponent(key)}`, { method: 'POST', headers: { 'content-type': blob.type || file.type }, body: blob, credentials: 'include' });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(r.error || `the hub answered ${res.status}`);
      const ph = document.getElementById(mark);
      if (ph) { const img = document.createElement('img'); img.src = r.src; img.alt = ''; ph.replaceWith(img); }
    } catch (err) {
      document.getElementById(mark)?.remove();
      H.toast(`That picture couldn't be added: ${err.message}`);
    }
    S.uploading--;
    const b2 = view.querySelector(`[data-ho-edit="${CSS.escape(id)}"]`);
    if (b2) changed(b2);
  }
}
