// A customer's Handover tab: what an engineer taking the customer over needs to know. Each section is
// rich text, saved by itself a moment after typing stops. What the hub already holds (sites, contacts,
// what they do, Condor) is shown from where it lives, in place of the sections that would repeat it.

let H = null;           // the hub's helpers: api, esc, toast, render, jiraBase, fullDate, timeOf, agoText, contactHtml, openTab
const view = document.getElementById('view');
const S = { key: null, data: null, timers: new Map(), saving: new Set(), pending: new Set(), errors: new Map(), range: null, milesRun: null, uploading: 0 };
const esc = (s) => H.esc(s);

const COLOURS = [['', 'Text colour'], ['#1f2933', 'Black'], ['#c62828', 'Red'], ['#e65100', 'Orange'], ['#2e7d32', 'Green'], ['#0277bd', 'Blue'], ['#6a1b9a', 'Purple'], ['#6b7785', 'Grey']];
const SIZES = [['', 'Size'], ['small', 'Small'], ['medium', 'Normal'], ['large', 'Large'], ['x-large', 'Larger']];
const STYLES = [['', 'Style'], ['p', 'Normal text'], ['h2', 'Heading'], ['h3', 'Subheading'], ['h4', 'Small heading'], ['blockquote', 'Quote']];

export function init(helpers) {
  const first = !H;
  H = helpers;
  if (!first) return;
  view.addEventListener('click', (e) => { if (here()) onClick(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
  view.addEventListener('change', (e) => { if (here()) onChange(e); });
  view.addEventListener('paste', (e) => { if (here()) onPaste(e); });
  view.addEventListener('drop', (e) => { if (here()) onDrop(e); });
  view.addEventListener('focusout', (e) => { if (here() && e.target.matches?.('[data-ho-edit]')) flush(e.target.dataset.hoEdit); });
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

// Before the customer page is drawn again: anything typed is kept in the data, and saved.
export function keep() {
  for (const el of view.querySelectorAll('[data-ho-edit]')) {
    const s = sectionOf(el.dataset.hoEdit);
    if (s && s.html !== el.innerHTML && S.pending.has(s.id)) s.html = el.innerHTML;
  }
  for (const id of [...S.pending]) flush(id);
}

export function forget() { S.key = null; S.data = null; }

const sectionOf = (id) => S.data?.sections.find((s) => s.id === id) || null;

export async function html(d) {
  if (S.key !== d.key || !S.data) {
    S.data = await H.api(`/api/customers/handover?key=${encodeURIComponent(d.key)}`);
    S.key = d.key;
  }
  const x = S.data;
  setTimeout(milesLater, 50);
  const p = x.progress;
  const pct = p.total ? Math.round((p.filled / p.total) * 100) : 0;
  const top = `<section class="card ho-top">
      <div class="ho-progress"><span class="bar"><span style="width:${pct}%"></span></span>
        <strong>${p.filled} of ${p.total} sections filled in</strong></div>
      <p class="muted" style="margin:.4rem 0 0">${x.lastUpdate ? `Last updated ${esc(H.timeOf(x.lastUpdate))}.` : 'Nothing has been written yet.'}
        Everything saves by itself a moment after you stop typing. Paste or drop pictures straight in.</p>
      ${x.stale ? `<p class="notice-line" style="margin:.5rem 0 0">Nobody has updated this handover in over six months. Check it's still right.</p>` : ''}
    </section>`;
  const body = x.groups.map((g) => {
    const pulled = pulledFor(g.id, x);
    const secs = x.sections.filter((s) => s.group === g.id);
    if (!pulled && !secs.length) return '';
    return `<h2 class="ho-group">${esc(g.title)}</h2>${pulled}${secs.map(sectionHtml).join('')}`;
  }).join('');
  return `<div data-ho-root>${top}${body}</div>`;
}

// ---------- what's already on the customer page ----------

const fromOverview = (title, inner, note = 'From the Overview tab') => `<section class="card ho-sec ho-pulled">
    <div class="ho-sec-head"><h3>${esc(title)}</h3><span class="ho-from">${esc(note)} <button class="linklike" data-ho-overview>Change it there</button></span></div>
    <div class="ho-pulled-body">${inner}</div></section>`;

function pulledFor(group, x) {
  const p = x.pulled;
  if (group === 'glance') {
    const jira = `<a href="${esc(H.jiraBase())}/browse/${esc(x.key)}" target="_blank" rel="noopener">${esc(x.key)}</a>`;
    const facts = `<dl class="ho-facts"><div><dt>Jira project</dt><dd>${jira} · <a href="${esc(H.jiraBase())}/jira/core/projects/${esc(x.key)}/list" target="_blank" rel="noopener">Open the list</a></dd></div>
      <div><dt>Customer since</dt><dd>${p.customerSince ? `${esc(H.fullDate(p.customerSince.slice(0, 10)))} <small class="muted">(their first item in Jira)</small>` : '<span class="muted">Not known</span>'}</dd></div></dl>`;
    const a = p.about;
    const about = a ? fromOverview('About them', `<dl class="ho-facts">${[['What they do', a.business], ['Sector', a.sector], ['Size', a.size], ['Sites', a.sites], ['Notes', a.notes]]
      .filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`) : '';
    const sites = fromOverview('Sites and distance', p.sites.length ? `<ul class="ho-sites">${p.sites.map((s) => `<li><span>${s.label ? `<strong>${esc(s.label)}</strong><br>` : ''}${esc(s.address)}</span>
        <span class="ho-miles" data-ho-miles="${s.id}">${milesText(s.miles)}</span></li>`).join('')}</ul>` : '<p class="muted" style="margin:0">No site addresses yet.</p>');
    const prim = fromOverview('Primary contacts', p.primaries.length ? `<ul class="ho-people">${p.primaries.map((c) => `<li>${c.primaryFor ? `<small class="cust-primary-for">${esc(c.primaryFor)}</small>` : ''}${H.contactHtml(c)}</li>`).join('')}</ul>`
      : '<p class="muted" style="margin:0">No primary contact chosen yet.</p>');
    return `<section class="card ho-sec ho-pulled">${facts}</section>${about}${sites}${prim}`;
  }
  if (group === 'comms' && p.contacts.length) {
    return fromOverview('Their contacts', `<ul class="ho-people">${p.contacts.map((c) => `<li>${H.contactHtml(c)}${c.isPrimary ? ' <span class="psc-chip plain">Primary</span>' : ''}</li>`).join('')}</ul>`);
  }
  if (group === 'software' && p.condor.length) {
    return fromOverview('Condor', `<table class="ho-table"><thead><tr><th>Site</th><th>Version</th><th>Hosting</th><th>Tier</th><th>Add-ons</th></tr></thead><tbody>${p.condor.map((c) =>
      `<tr><td>${esc(c.name)}</td><td>${esc(c.version || '—')}</td><td>${esc(c.hosting || '—')}</td><td>${esc(c.tier || '—')}</td><td>${esc((c.addons || []).join(', ') || '—')}</td></tr>`).join('')}</tbody></table>`, 'From the Condor tile');
  }
  return '';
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

// ---------- the sections ----------

const metaText = (s) => (S.errors.get(s.id) ? `<span class="bad">${esc(S.errors.get(s.id))}</span>`
  : S.saving.has(s.id) ? 'Saving…' : S.pending.has(s.id) ? 'Not saved yet'
    : s.updatedAt ? `Updated by ${esc(s.updatedBy || 'someone')} ${esc(H.agoText(s.updatedAt))}` : 'Not filled in yet');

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

function sectionHtml(s) {
  return `<section class="card ho-sec${s.filled ? ' filled' : ''}" data-ho-sec="${esc(s.id)}">
      <div class="ho-sec-head"><h3>${esc(s.title)}</h3><span class="ho-meta" data-ho-meta="${esc(s.id)}">${metaText(s)}</span></div>
      ${s.hint ? `<p class="help ho-hint">${esc(s.hint)}</p>` : ''}
      ${toolbar(esc(s.id))}
      <div class="ho-edit rich-doc" contenteditable="true" data-ho-edit="${esc(s.id)}" role="textbox" aria-multiline="true" aria-label="${esc(s.title)}"
        data-placeholder="Write here">${s.html || ''}</div>
    </section>`;
}

function setMeta(id) {
  const s = sectionOf(id);
  const el = view.querySelector(`[data-ho-meta="${CSS.escape(id)}"]`);
  if (s && el) el.innerHTML = metaText(s);
}

function onInput(e) {
  const box = e.target.closest?.('[data-ho-edit]');
  if (!box) return;
  const id = box.dataset.hoEdit;
  const s = sectionOf(id);
  if (!s) return;
  s.html = box.innerHTML;
  S.pending.add(id); S.errors.delete(id);
  setMeta(id);
  clearTimeout(S.timers.get(id));
  S.timers.set(id, setTimeout(() => flush(id), 1500));
}

async function flush(id) {
  clearTimeout(S.timers.get(id));
  if (!S.pending.has(id) || S.saving.has(id)) return;
  const s = sectionOf(id);
  if (!s) return;
  if (S.uploading) { S.timers.set(id, setTimeout(() => flush(id), 800)); return; }
  S.pending.delete(id); S.saving.add(id); setMeta(id);
  const key = S.key;
  const sent = s.html;
  try {
    const r = await H.api('/api/customers/handover/save', { method: 'POST', body: JSON.stringify({ key, section: id, html: sent }) });
    if (S.key !== key) return;
    const was = s.filled;
    Object.assign(s, { filled: r.filled, updatedBy: r.updatedBy, updatedAt: r.updatedAt });
    if (!S.pending.has(id)) s.html = s.html === sent ? r.html : s.html;
    S.data.lastUpdate = r.updatedAt; S.data.stale = false;
    if (was !== r.filled) { S.data.progress.filled += r.filled ? 1 : -1; refreshTop(); }
    view.querySelector(`[data-ho-sec="${CSS.escape(id)}"]`)?.classList.toggle('filled', r.filled);
  } catch (err) {
    S.errors.set(id, `Not saved: ${err.message}`);
    S.pending.add(id);
  }
  S.saving.delete(id); setMeta(id);
  if (S.pending.has(id) && !S.errors.has(id)) flush(id);
}

function refreshTop() {
  const p = S.data.progress;
  const top = view.querySelector('.ho-progress');
  if (!top) return;
  const pct = p.total ? Math.round((p.filled / p.total) * 100) : 0;
  top.querySelector('.bar > span').style.width = `${pct}%`;
  top.querySelector('strong').textContent = `${p.filled} of ${p.total} sections filled in`;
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

function onClick(e) {
  if (e.target.closest('[data-ho-overview]')) { H.openTab('overview'); return; }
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

function onChange(e) {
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
