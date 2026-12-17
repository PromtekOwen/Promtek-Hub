// The Condor Products document, as the Condor team change it in the Condor tile: the Condor Ecosystem
// table's tiers and rows, and each section of the document (its headings, text, lists, tables and
// pictures), which can be moved, copied to start a new one, or taken out. Changes are kept in the hub;
// every customer's document is made from them.

import { MARKS, MARK_NAMES } from './condor-products.js';

let H = null; // helpers from the hub: api, esc, toast, saveFile, render, saved
const view = document.getElementById('view');
const E = { tpl: null, doc: null, model: null, dirty: false, open: new Set(), saving: false, busy: null, error: null, pics: new Map(), range: null };

export function init(helpers) {
  if (H) { H = helpers; return; }
  H = helpers;
  view.addEventListener('click', (e) => { if (here()) onClick(e); });
  view.addEventListener('change', (e) => { if (here()) onChange(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
  view.addEventListener('keydown', (e) => { if (here()) onKey(e); });
  view.addEventListener('paste', (e) => { if (here()) onPaste(e); });
  view.addEventListener('mousedown', (e) => { if (here() && e.target.closest('[data-cd-fmt], [data-cd-color]')) e.preventDefault(); });
  // The text chosen in a piece, kept so the toolbar's colour and size can be put on it after they take the focus.
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!sel?.rangeCount || !here()) return;
    const r = sel.getRangeAt(0);
    const box = (r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement)?.closest('[data-cd-rich]');
    if (box) E.range = { id: box.dataset.cdRich, range: r.cloneRange() };
  });
  window.addEventListener('beforeunload', (e) => { if (E.dirty) { e.preventDefault(); e.returnValue = ''; } });
}
const here = () => location.hash.startsWith('#/condor') && view.querySelector('[data-cd-root]');
const esc = (s) => H.esc(s);
const clone = (x) => JSON.parse(JSON.stringify(x));
const D = () => import('./condor-doc.js');
let seq = 0;
const newId = () => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

async function load() {
  E.error = null;
  try {
    const mod = await D();
    E.tpl = await mod.loadTemplate();
    E.doc = await mod.currentModel(H.api, { fresh: true });
    E.model = E.doc.model?.blocks ? clone(E.doc.model) : mod.startingModel(E.tpl);
    E.dirty = false;
    // The pictures, ready to show.
    await Promise.all(E.tpl.elements.filter((e) => e.kind === 'picture' && e.rId).map(async (e) => { E.pics.set(e.rId, await E.tpl.picture(e.rId)); }));
  } catch (err) { E.error = err.message; }
}

const el = (b) => E.tpl.elements[b.src];
const kindOf = (b) => el(b)?.kind || 'fixed';
const textOf = (b) => (Array.isArray(b.runs) ? b.runs.map((r) => r.text).join('') : typeof b.text === 'string' ? b.text : el(b)?.text || '');
// Sections: each starts at a section title, with the heading line, picture and page break just above it.
function sections() {
  const blocks = E.model.blocks;
  const starts = [0];
  blocks.forEach((b, i) => {
    const e = el(b);
    if (!i || !(e?.kind === 'title' || (e?.kind === 'fixed' && e.style === 'Heading2'))) return;
    let s = i;
    while (s - 1 > starts[starts.length - 1]) {
      const p = el(blocks[s - 1]);
      if (!p || !(p.kind === 'kicker' || p.kind === 'break' || p.kind === 'empty' || (p.kind === 'picture' && p.style === 'Heading1'))) break;
      s--;
    }
    starts.push(s);
  });
  return starts.map((start, n) => {
    const end = n + 1 < starts.length ? starts[n + 1] : blocks.length;
    const list = blocks.slice(start, end);
    const t = list.find((b) => kindOf(b) === 'title' || (kindOf(b) === 'fixed' && el(b).style === 'Heading2'));
    return { id: list[0]?.id, start, end, blocks: list, title: n === 0 ? 'Cover and contents' : (t ? textOf(t).replace(/\*/g, '') : 'Section') };
  });
}

// ---------- rich text ----------
// A piece's text as runs: changed in the hub, or as the document has it.
async function runsOf(b) {
  if (Array.isArray(b.runs)) return b.runs;
  const e = el(b);
  if (typeof b.text === 'string' && b.text !== e?.text) return (await D()).runsFromMarkup(b.text);
  return e?.runs || [];
}
const runsHtml = (runs) => runs.map((r) => {
  const st = [r.b ? 'font-weight:700' : '', r.i ? 'font-style:italic' : '', r.u ? 'text-decoration:underline' : '', r.color ? `color:#${r.color}` : '', r.size ? `font-size:${r.size}pt` : ''].filter(Boolean).join(';');
  const text = esc(r.text).replace(/\n/g, '<br>');
  return st ? `<span style="${st}">${text}</span>` : text;
}).join('');
const hex = (c) => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || ''); return m ? m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase() : /^#([0-9a-f]{6})$/i.exec(c || '')?.[1]?.toUpperCase() || null; };
const KEYWORD_PT = { 'xx-small': 7, 'x-small': 7.5, small: 10, medium: 12, large: 13.5, 'x-large': 18, 'xx-large': 24, 'xxx-large': 36 };
const ptOf = (v) => { if (!v) return null; if (/pt$/.test(v)) return Number.parseFloat(v); if (/px$/.test(v)) return Math.round(Number.parseFloat(v) * 0.75 * 2) / 2; return KEYWORD_PT[v] || null; };
// The text in a rich box back as runs: each bit of text with the look of the nearest element that sets it.
function runsFromBox(box) {
  const out = [];
  const add = (text, look) => {
    const prev = out[out.length - 1];
    if (prev && ['b', 'i', 'u', 'color', 'size'].every((k) => prev[k] === look[k])) prev.text += text; else out.push({ text, ...look });
  };
  const lookOf = (node) => {
    const look = {};
    const set = (k, v) => { if (!(k in look) && v !== undefined) look[k] = v; };
    for (let n = node.parentElement; n && n !== box.parentElement; n = n.parentElement) {
      const st = n.style || {};
      if (/^(B|STRONG)$/.test(n.tagName)) set('b', true);
      if (st.fontWeight) set('b', st.fontWeight === 'bold' || Number(st.fontWeight) >= 600);
      if (/^(I|EM)$/.test(n.tagName)) set('i', true);
      if (st.fontStyle) set('i', st.fontStyle === 'italic');
      if (n.tagName === 'U') set('u', true);
      if (st.textDecorationLine || st.textDecoration) set('u', /underline/.test(st.textDecorationLine || st.textDecoration));
      if (n.tagName === 'FONT' && n.getAttribute('color')) set('color', hex(n.getAttribute('color')));
      if (st.color && n !== box) set('color', hex(st.color));
      if (st.fontSize && n !== box) set('size', ptOf(st.fontSize));
      if (n === box) break;
    }
    const clean = {};
    if (look.b) clean.b = true;
    if (look.i) clean.i = true;
    if (look.u) clean.u = true;
    if (look.color) clean.color = look.color;
    if (look.size) clean.size = look.size;
    return clean;
  };
  const walk = (node) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { if (c.data) add(c.data.replace(/\u00a0/g, ' '), lookOf(c)); }
      else if (c.tagName === 'BR') add('\n', lookOf(c));
      else if (c.nodeType === 1) {
        // A new line typed as its own block.
        if (/^(DIV|P)$/.test(c.tagName) && out.length && !out[out.length - 1].text.endsWith('\n')) add('\n', lookOf(c));
        walk(c);
      }
    }
  };
  walk(box);
  const last = out[out.length - 1];
  if (last?.text.endsWith('\n') && !/<br>\s*<br>$/i.test(box.innerHTML)) last.text = last.text.slice(0, -1);
  return out.filter((r) => r.text);
}

// The colours the document uses, and a few more.
const COLOURS = ['000000', '404040', '999999', 'FFFFFF', '008DC6', '1D3557', '4285F4', '34A853', 'E8A317', 'EA4335'];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36];
function toolbarHtml() {
  return `<div class="cd-toolbar" role="toolbar" aria-label="Text">
    <span class="muted small">Text:</span>
    <button class="cd-fmt" data-cd-fmt="bold" title="Bold" aria-label="Bold"><b>B</b></button>
    <button class="cd-fmt" data-cd-fmt="italic" title="Italic" aria-label="Italic"><i>I</i></button>
    <button class="cd-fmt" data-cd-fmt="underline" title="Underline" aria-label="Underline"><u>U</u></button>
    <span class="cd-swatches">${COLOURS.map((c) => `<button class="cd-swatch" data-cd-color="${c}" style="background:#${c}" title="#${c}" aria-label="Colour #${c}"></button>`).join('')}
      <label class="cd-swatch cd-pick" title="Another colour"><input type="color" data-cd-colorpick value="#008DC6" aria-label="Another colour"></label></span>
    <select data-cd-size aria-label="Size"><option value="">Size</option>${SIZES.map((n) => `<option value="${n}">${n} pt</option>`).join('')}</select>
    <button class="cd-fmt" data-cd-fmt="removeFormat" title="Back to the document's own look">Clear</button>
    <span class="muted small">Choose some text in a heading, paragraph or bullet first.</span>
  </div>`;
}

// ---------- showing it ----------
const LABEL = { kicker: 'Heading line', title: 'Section title', subheading: 'Subheading', heading: 'Heading', para: 'Paragraph', bullet: 'Bullet' };
function blockHtml(b) {
  const k = kindOf(b);
  const rich = (single) => `<div class="cd-rich cd-rich-${k}" contenteditable="true" spellcheck="true" data-cd-rich="${b.id}"${single ? ' data-single="1"' : ''} role="textbox" aria-multiline="${single ? 'false' : 'true'}" aria-label="${LABEL[k] || 'Text'}">${runsHtml(E.runs.get(b.id) || [])}</div>`;
  if (k === 'empty') return '';
  const tools = `<span class="cd-tools"><button class="icon-btn" data-cd-up="${b.id}" aria-label="Move up">↑</button><button class="icon-btn" data-cd-down="${b.id}" aria-label="Move down">↓</button><button class="icon-btn" data-cd-del="${b.id}" aria-label="Take out">×</button></span>`;
  if (k === 'kicker' || k === 'title' || k === 'subheading' || k === 'heading') {
    return `<div class="cd-block cd-${k}"><div class="cd-field"><span>${LABEL[k]}</span>${rich(true)}</div>${tools}</div>`;
  }
  if (k === 'para') return `<div class="cd-block cd-para"><div class="cd-field"><span>Paragraph</span>${rich(false)}</div>${tools}</div>`;
  if (k === 'bullet') return `<div class="cd-block cd-bullet"><span class="cd-dot">•</span>${rich(true)}<button class="icon-btn" data-cd-addafter="${b.id}" aria-label="Add a bullet after this one">+</button>${tools}</div>`;
  if (k === 'picture') {
    const src = b.image ? `/api/condor-sites/document/media?id=${encodeURIComponent(b.image)}` : E.pics.get(el(b).rId);
    return `<div class="cd-block cd-picture">${src ? `<img src="${esc(src)}" alt="">` : '<span class="muted">Picture</span>'}
      <label class="btn secondary small">${E.busy === b.id ? 'Adding…' : 'Change picture'}<input type="file" accept="image/png,image/jpeg" data-cd-pic="${b.id}" hidden></label>${tools}</div>`;
  }
  if (k === 'table') {
    const grid = b.cells || el(b).grid;
    return `<div class="cd-block cd-table"><div class="cd-grid" style="grid-template-columns:repeat(${Math.max(...grid.map((r) => r.length))}, minmax(9rem, 1fr))">
      ${grid.map((row, r) => row.map((cell, c) => `<textarea data-cd-cell="${b.id}:${r}:${c}" rows="${Math.min(10, Math.max(1, cell.length))}"${r === 0 ? ' class="cd-head"' : ''}>${esc(cell.join('\n'))}</textarea>`).join('')).join('')}</div>
      <span class="row"><button class="btn secondary small" data-cd-row-add="${b.id}">Add a row</button>${grid.length > 1 ? `<button class="btn secondary small" data-cd-row-del="${b.id}">Take out the last row</button>` : ''}<small class="muted">Each line in a cell is its own paragraph (or bullet).</small></span>${tools}</div>`;
  }
  if (k === 'ecosystem') return `<div class="cd-block cd-note"><span>The Condor Ecosystem table, made from <b>Products in the table</b> above, with the customer's column.</span>${tools}</div>`;
  if (k === 'break') return `<div class="cd-block cd-note cd-break"><span>Page break</span>${tools}</div>`;
  const what = el(b)?.text ? `“${esc(el(b).text.slice(0, 70))}${el(b).text.length > 70 ? '…' : ''}”` : 'A layout piece';
  return `<div class="cd-block cd-note"><span>${what}: kept as it is in the document (the cover, contents or a diagram).</span>${tools}</div>`;
}

function sectionHtml(s, i, all) {
  const open = E.open.has(s.id);
  const count = s.blocks.filter((b) => kindOf(b) !== 'empty').length;
  return `<section class="card cd-section${open ? ' open' : ''}">
    <div class="cd-section-head"><button class="cd-toggle" data-cd-open="${s.id}" aria-expanded="${open}"><span class="cd-caret">${open ? '▾' : '▸'}</span><b>${esc(s.title)}</b><small class="muted">${count} piece${count === 1 ? '' : 's'}</small></button>
      <span class="cd-tools">${i > 0 ? `<button class="icon-btn" data-cd-sup="${s.id}" aria-label="Move section up"${i > 1 ? '' : ' disabled'}>↑</button><button class="icon-btn" data-cd-sdown="${s.id}" aria-label="Move section down"${i < all.length - 1 ? '' : ' disabled'}>↓</button><button class="btn secondary small" data-cd-sdup="${s.id}">Copy as a new section</button><button class="btn secondary small bad" data-cd-sdel="${s.id}">Take out</button>` : ''}</span></div>
    ${open ? `<div class="cd-blocks">${s.blocks.map(blockHtml).join('')}</div>
      <div class="cd-add"><span class="muted">Add at the end:</span>${[['para', 'Paragraph'], ['bullet', 'Bullet'], ['subheading', 'Subheading'], ['picture', 'Picture']].map(([k, l]) => `<button class="btn secondary small" data-cd-add="${s.id}:${k}">${l}</button>`).join('')}</div>` : ''}
  </section>`;
}

function productsHtml() {
  const p = E.model.products;
  const open = E.open.has('products');
  return `<section class="card cd-section${open ? ' open' : ''}">
    <div class="cd-section-head"><button class="cd-toggle" data-cd-open="products" aria-expanded="${open}"><span class="cd-caret">${open ? '▾' : '▸'}</span><b>Products in the table</b><small class="muted">the Condor Ecosystem table: ${p.rows.length} rows</small></button></div>
    ${open ? `<p class="help">The tiers across the top and a row for each feature or add-on, with what each tier has. Customers' columns, and the add-ons the Condor team can tick for them, come from this. Use **bold** and *italic* as in the document.</p>
      <div class="cd-tiers">${p.tiers.map((t) => `<label>Tier<input data-cd-tier="${t.id}" value="${esc(t.name)}" maxlength="60"></label>`).join('')}</div>
      <div class="table-wrap"><table class="cd-rows"><thead><tr><th></th><th>Row</th>${p.tiers.map((t) => `<th>${esc(t.name.replace(/^Condor /, ''))}</th>`).join('')}<th>Add-on</th><th>Hosting</th><th></th></tr></thead><tbody>
      ${p.rows.map((r, i) => `<tr><td class="cd-move"><button class="icon-btn" data-cd-rup="${i}" aria-label="Move up"${i ? '' : ' disabled'}>↑</button><button class="icon-btn" data-cd-rdown="${i}" aria-label="Move down"${i < p.rows.length - 1 ? '' : ' disabled'}>↓</button></td>
        <td><input data-cd-rlabel="${i}" value="${esc(r.label)}"></td>
        ${p.tiers.map((t) => `<td>${r.users ? `<input type="number" min="0" data-cd-rusers="${i}:${t.id}" value="${esc(r.users[t.id] ?? '')}" aria-label="Users for ${esc(t.name)}">`
          : `<select data-cd-rmark="${i}:${t.id}" aria-label="${esc(t.name)}">${Object.entries(MARK_NAMES).map(([k, l]) => `<option value="${k}"${r.marks?.[t.id] === k ? ' selected' : ''}>${MARKS[k]} ${l}</option>`).join('')}</select>`}</td>`).join('')}
        <td>${r.users ? '' : `<input type="checkbox" data-cd-raddon="${i}"${r.addon ? ' checked' : ''} aria-label="An add-on">`}</td>
        <td>${r.users ? '<span class="muted small">Users</span>' : `<select data-cd-rhost="${i}" aria-label="Hosting"><option value="">—</option><option value="cloud"${r.hosting === 'cloud' ? ' selected' : ''}>Cloud</option><option value="onprem"${r.hosting === 'onprem' ? ' selected' : ''}>On premises</option></select>`}</td>
        <td>${r.users ? '' : `<button class="icon-btn" data-cd-rdel="${i}" aria-label="Take the row out">×</button>`}</td></tr>`).join('')}
      </tbody></table></div>
      <button class="btn secondary small" data-cd-radd>Add a row</button>
      <p class="help">Add-on: customers on a tier marked ➕ can have it ticked. Hosting: the row is ✔️ for customers hosted that way.</p>` : ''}
  </section>`;
}

export async function html() {
  if (!E.model) await load();
  if (E.error) return `<div data-cd-root class="card"><p class="bad">${esc(E.error)}</p><button class="btn secondary" data-cd-reload>Try again</button></div>`;
  const all = sections();
  // Each open section's text, as runs, ready to show.
  E.runs = new Map();
  for (const s of all) if (E.open.has(s.id)) for (const b of s.blocks) if (['kicker', 'title', 'subheading', 'heading', 'para', 'bullet'].includes(kindOf(b))) E.runs.set(b.id, await runsOf(b));
  const when = E.doc.updated_at ? new Date(E.doc.updated_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
  return `<div data-cd-root>
    <div class="card cd-bar"><div><h2 style="margin:0">The Condor Products document</h2>
      <p class="muted" style="margin:.2rem 0 0">${E.dirty ? '<b class="cd-unsaved">Changes not saved yet.</b> ' : ''}${when ? `Last saved by ${esc(E.doc.updated_by || 'someone')}, ${esc(when)}.` : 'As the document started; nothing changed yet.'} Each customer's document is made from this.</p></div>
      <div class="row"><button class="btn" data-cd-save${E.saving || !E.dirty ? ' disabled' : ''}>${E.saving ? 'Saving…' : 'Save'}</button>
        <button class="btn secondary" data-cd-check${E.busy === 'check' ? ' disabled' : ''}>${E.busy === 'check' ? 'Making…' : 'Download to check'}</button>
        ${E.dirty ? '<button class="btn secondary" data-cd-undo>Undo changes</button>' : ''}
        ${E.doc.version ? '<button class="linklike bad" data-cd-reset>Put it back as it started</button>' : ''}</div></div>
    ${productsHtml()}
    <h3 class="cc-h">Sections</h3>
    ${toolbarHtml()}
    ${all.map((s, i) => sectionHtml(s, i, all)).join('')}
    <p class="help">Text keeps the document's own font. Bold, italic, underline, colour and size can be changed with the toolbar; Clear puts the chosen text back to the document's own look. In tables, **bold** and *italic* work as in the document. Word updates the contents page when the document is opened.</p>
  </div>`;
}

// ---------- changing it ----------
async function redraw() {
  const y = window.scrollY;
  const a = document.activeElement;
  const key = a && view.contains(a) ? [...a.attributes].map((x) => x.name).find((n) => n.startsWith('data-cd-')) : null;
  const sel = key ? `[${key}="${CSS.escape(a.getAttribute(key))}"]` : null;
  await H.render();
  window.scrollTo(0, y);
  if (sel) view.querySelector(sel)?.focus({ preventScroll: true });
}
const changed = () => { E.dirty = true; };
const at = (id) => E.model.blocks.findIndex((b) => b.id === id);
// The first piece in the document of a kind, to start a new one from.
const sourceFor = (kind) => {
  const want = { para: (e) => e.kind === 'para' && !e.style, bullet: (e) => e.kind === 'bullet', subheading: (e) => e.kind === 'subheading', picture: (e) => e.kind === 'picture' && e.inline }[kind];
  return E.tpl.elements.find(want)?.i;
};

async function addPicture(id, file) {
  E.busy = id; await redraw();
  try {
    const img = await createImageBitmap(file);
    let { width, height } = img;
    const max = 1800;
    const scale = Math.min(1, max / Math.max(width, height));
    let mime = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    let data;
    const encode = async (w, h, type, q) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      const blob = await new Promise((r) => c.toBlob(r, type, q));
      return blob;
    };
    width = Math.round(width * scale); height = Math.round(height * scale);
    let blob = scale < 1 ? await encode(width, height, mime, 0.9) : file;
    if (blob.size > 1_300_000) { mime = 'image/jpeg'; blob = await encode(width, height, mime, 0.85); }
    if (blob.size > 1_300_000) blob = await encode(Math.round(width * 0.7), Math.round(height * 0.7), mime, 0.8);
    data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result)); fr.readAsDataURL(blob); });
    const res = await H.api('/api/condor-sites/document/media', { method: 'POST', body: JSON.stringify({ name: file.name, mime, data, width, height }) });
    E.doc.media = [...(E.doc.media || []), { id: res.id, mime, width, height }];
    const b = E.model.blocks[at(id)];
    if (b) { b.image = res.id; changed(); }
  } catch (err) { H.toast(err.message); }
  E.busy = null; await redraw();
}

async function save() {
  E.saving = true; await redraw();
  try {
    const r = await H.api('/api/condor-sites/document', { method: 'POST', body: JSON.stringify({ model: E.model, base: E.doc.version }) });
    Object.assign(E.doc, { version: r.version, updated_at: r.updated_at, updated_by: r.updated_by, model: clone(E.model) });
    E.model.products = r.products;
    E.dirty = false;
    (await D()).forget();
    await H.saved?.();
    H.toast('Saved');
  } catch (err) { H.toast(err.message); }
  E.saving = false; await redraw();
}

async function onClick(e) {
  const t = (sel) => e.target.closest(sel);
  const m = E.model;
  if (t('[data-cd-reload]')) { E.model = null; return redraw(); }
  if (t('[data-cd-fmt]')) return format(t('[data-cd-fmt]').dataset.cdFmt);
  if (t('[data-cd-color]')) return format('foreColor', `#${t('[data-cd-color]').dataset.cdColor}`);
  if (t('[data-cd-open]')) { const id = t('[data-cd-open]').dataset.cdOpen; if (E.open.has(id)) E.open.delete(id); else E.open.add(id); return redraw(); }
  if (t('[data-cd-save]')) return save();
  if (t('[data-cd-undo]')) { if (!confirm('Undo the changes not saved yet?')) return; E.model = null; return redraw(); }
  if (t('[data-cd-reset]')) {
    if (!confirm('Put the document back as it started? Every change the Condor team made to it, and to the products in its table, goes.')) return;
    try { await H.api('/api/condor-sites/document/reset', { method: 'POST', body: '{}' }); (await D()).forget(); E.model = null; await H.saved?.(); } catch (err) { H.toast(err.message); }
    return redraw();
  }
  if (t('[data-cd-check]')) {
    E.busy = 'check'; await redraw();
    try { const mod = await D(); await H.saveFile(await mod.build({ model: m, media: E.doc.media || [], site: { name: 'Customer' } }), 'Condor_Products_check.docx'); } catch (err) { H.toast(err.message); }
    E.busy = null; return redraw();
  }
  // Pieces.
  const move = (id, d) => { const i = at(id), j = i + d; if (i < 0 || j < 0 || j >= m.blocks.length) return; [m.blocks[i], m.blocks[j]] = [m.blocks[j], m.blocks[i]]; changed(); };
  if (t('[data-cd-up]')) { move(t('[data-cd-up]').dataset.cdUp, -1); return redraw(); }
  if (t('[data-cd-down]')) { move(t('[data-cd-down]').dataset.cdDown, 1); return redraw(); }
  if (t('[data-cd-del]')) { const i = at(t('[data-cd-del]').dataset.cdDel); if (i >= 0) { m.blocks.splice(i, 1); changed(); } return redraw(); }
  if (t('[data-cd-addafter]')) {
    const i = at(t('[data-cd-addafter]').dataset.cdAddafter);
    if (i >= 0) { m.blocks.splice(i + 1, 0, { id: newId(), src: m.blocks[i].src, copy: true, runs: [] }); changed(); await redraw(); view.querySelector(`[data-cd-rich="${m.blocks[i + 1].id}"]`)?.focus(); }
    return;
  }
  if (t('[data-cd-add]')) {
    const [sid, kind] = t('[data-cd-add]').dataset.cdAdd.split(':');
    const s = sections().find((x) => x.id === sid);
    const src = sourceFor(kind);
    if (!s || src == null) return;
    m.blocks.splice(s.end, 0, { id: newId(), src, copy: true, ...(kind === 'picture' ? {} : { runs: kind === 'subheading' ? [{ text: 'New subheading' }] : [] }) });
    changed(); return redraw();
  }
  if (t('[data-cd-row-add]') || t('[data-cd-row-del]')) {
    const id = (t('[data-cd-row-add]') || t('[data-cd-row-del]')).dataset[t('[data-cd-row-add]') ? 'cdRowAdd' : 'cdRowDel'];
    const b = m.blocks[at(id)];
    b.cells = clone(b.cells || el(b).grid);
    if (t('[data-cd-row-add]')) b.cells.push(b.cells[b.cells.length - 1].map(() => ['']));
    else b.cells.pop();
    changed(); return redraw();
  }
  // Sections.
  const sec = (attr) => { const id = t(`[${attr}]`)?.getAttribute(attr); return id ? sections().find((s) => s.id === id) : null; };
  if (t('[data-cd-sup]') || t('[data-cd-sdown]')) {
    const all = sections();
    const s = sec(t('[data-cd-sup]') ? 'data-cd-sup' : 'data-cd-sdown');
    const i = all.indexOf(all.find((x) => x.id === s?.id));
    const j = i + (t('[data-cd-sup]') ? -1 : 1);
    if (i < 1 || j < 1 || j >= all.length) return;
    const [a, b] = i < j ? [all[i], all[j]] : [all[j], all[i]];
    m.blocks.splice(a.start, b.end - a.start, ...b.blocks, ...a.blocks);
    changed(); return redraw();
  }
  if (t('[data-cd-sdup]')) {
    const s = sec('data-cd-sdup');
    if (!s) return;
    const copy = s.blocks.map((b) => ({ ...clone(b), id: newId(), copy: true }));
    m.blocks.splice(s.end, 0, ...copy);
    E.open.add(copy[0].id);
    changed(); return redraw();
  }
  if (t('[data-cd-sdel]')) {
    const s = sec('data-cd-sdel');
    if (!s || !confirm(`Take “${s.title}” out of the document?`)) return;
    m.blocks.splice(s.start, s.end - s.start);
    changed(); return redraw();
  }
  // The products in the table.
  const rows = m.products.rows;
  if (t('[data-cd-rup]') || t('[data-cd-rdown]')) {
    const i = Number((t('[data-cd-rup]') || t('[data-cd-rdown]')).dataset[t('[data-cd-rup]') ? 'cdRup' : 'cdRdown']);
    const j = i + (t('[data-cd-rup]') ? -1 : 1);
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j], rows[i]]; changed(); return redraw();
  }
  if (t('[data-cd-rdel]')) {
    const i = Number(t('[data-cd-rdel]').dataset.cdRdel);
    if (!confirm(`Take “${rows[i].label.replace(/\*/g, '')}” out of the table?`)) return;
    rows.splice(i, 1); changed(); return redraw();
  }
  if (t('[data-cd-radd]')) {
    rows.push({ id: `r_${newId()}`, label: '**New** add-on', marks: Object.fromEntries(m.products.tiers.map((x) => [x.id, 'n'])), addon: true });
    changed(); return redraw();
  }
}

async function onChange(e) {
  const x = e.target;
  const m = E.model;
  if (x.matches('[data-cd-colorpick]')) return format('foreColor', x.value);
  if (x.matches('[data-cd-size]')) { const v = x.value; x.value = ''; if (v) format('fontSize', v); return; }
  if (x.matches('[data-cd-pic]') && x.files?.[0]) return addPicture(x.dataset.cdPic, x.files[0]);
  const rows = m.products.rows;
  if (x.matches('[data-cd-rmark]')) { const [i, tier] = x.dataset.cdRmark.split(':'); rows[Number(i)].marks[tier] = x.value; changed(); return redraw(); }
  if (x.matches('[data-cd-raddon]')) { rows[Number(x.dataset.cdRaddon)].addon = x.checked; changed(); return redraw(); }
  if (x.matches('[data-cd-rhost]')) { const r = rows[Number(x.dataset.cdRhost)]; if (x.value) r.hosting = x.value; else delete r.hosting; changed(); return redraw(); }
}

function onInput(e) {
  const x = e.target;
  const m = E.model;
  const wasDirty = E.dirty;
  if (x.matches('[data-cd-rich]')) { syncBox(x); }
  else if (x.matches('[data-cd-text]')) { const b = m.blocks[at(x.dataset.cdText)]; if (b) { b.text = x.value; changed(); } }
  else if (x.matches('[data-cd-cell]')) {
    const [id, r, c] = x.dataset.cdCell.split(':');
    const b = m.blocks[at(id)];
    if (b) { b.cells = b.cells || clone(el(b).grid); b.cells[Number(r)][Number(c)] = x.value.split('\n'); changed(); }
  } else if (x.matches('[data-cd-tier]')) { const tier = m.products.tiers.find((t) => t.id === x.dataset.cdTier); if (tier) { tier.name = x.value; changed(); } }
  else if (x.matches('[data-cd-rlabel]')) { m.products.rows[Number(x.dataset.cdRlabel)].label = x.value; changed(); }
  else if (x.matches('[data-cd-rusers]')) { const [i, tier] = x.dataset.cdRusers.split(':'); m.products.rows[Number(i)].users[tier] = Number(x.value) || 0; changed(); }
  // The Save button wakes up with the first change.
  if (!wasDirty && E.dirty) { const s = view.querySelector('[data-cd-save]'); if (s) s.disabled = false; const p = view.querySelector('.cd-bar p'); if (p && !p.querySelector('.cd-unsaved')) p.insertAdjacentHTML('afterbegin', '<b class="cd-unsaved">Changes not saved yet.</b> '); }
}

// ---------- the toolbar ----------
function syncBox(box) {
  const b = E.model.blocks[at(box.dataset.cdRich)];
  if (!b) return;
  b.runs = runsFromBox(box);
  delete b.text;
  changed();
  const wake = view.querySelector('[data-cd-save]');
  if (wake) wake.disabled = false;
  const p = view.querySelector('.cd-bar p');
  if (p && !p.querySelector('.cd-unsaved')) p.insertAdjacentHTML('afterbegin', '<b class="cd-unsaved">Changes not saved yet.</b> ');
}

// Bold, italic, underline, a colour or a size on the text chosen in a piece (or Clear to take them off).
function format(cmd, value) {
  const saved = E.range;
  const box = saved && view.querySelector(`[data-cd-rich="${CSS.escape(saved.id)}"]`);
  if (!box || !box.contains(saved.range.commonAncestorContainer)) { H.toast('Choose some text in a heading, paragraph or bullet first.'); return; }
  box.focus({ preventScroll: true });
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(saved.range);
  if (saved.range.collapsed && cmd !== 'bold' && cmd !== 'italic' && cmd !== 'underline') { H.toast('Choose some text first.'); return; }
  document.execCommand('styleWithCSS', false, true);
  if (cmd === 'fontSize') {
    // The browser only knows sizes 1 to 7: the text is marked with 7, then given the size in points.
    document.execCommand('fontSize', false, '7');
    box.querySelectorAll('font[size="7"]').forEach((f) => { const sp = document.createElement('span'); sp.style.fontSize = `${value}pt`; sp.append(...f.childNodes); f.replaceWith(sp); });
    box.querySelectorAll('span').forEach((sp) => { if (sp.style.fontSize === 'xxx-large' || sp.style.fontSize === '-webkit-xxx-large') sp.style.fontSize = `${value}pt`; });
  } else document.execCommand(cmd, false, value ?? null);
  syncBox(box);
  if (sel.rangeCount) E.range = { id: saved.id, range: sel.getRangeAt(0).cloneRange() };
}

function onKey(e) {
  const box = e.target.closest?.('[data-cd-rich]');
  if (!box) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    // Headings and bullets are one line; a paragraph gets a line break.
    if (!box.dataset.single) { document.execCommand('insertLineBreak'); syncBox(box); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u'].includes(e.key.toLowerCase())) {
    e.preventDefault();
    document.execCommand('styleWithCSS', false, true);
    document.execCommand({ b: 'bold', i: 'italic', u: 'underline' }[e.key.toLowerCase()]);
    syncBox(box);
  }
}

// Pasted text comes in plain, taking the look of where it goes.
function onPaste(e) {
  const box = e.target.closest?.('[data-cd-rich]');
  if (!box) return;
  e.preventDefault();
  const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
  document.execCommand('insertText', false, box.dataset.single ? text.replace(/\n+/g, ' ') : text);
  syncBox(box);
}
