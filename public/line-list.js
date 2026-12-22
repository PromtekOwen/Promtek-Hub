// Settings kept as one entry a line (checklists, item options, supplier websites), shown as a list with Edit and
// Delete on each entry, and Add at the bottom. The text itself stays in a hidden box, so saving reads it as before.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v, sym) => (v === '' || v == null ? '' : `${sym}${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const checklist = (noun) => ({
  noun,
  fields: [
    { k: 'kind', label: 'Kind', options: [['item', 'Item'], ['heading', 'Heading']] },
    { k: 'name', label: 'Name', wide: true, required: true, list: 'qr-all-items' },
  ],
  parse: (line) => (/^##/.test(line) ? { kind: 'heading', name: line.replace(/^#+\s*/, '') } : { kind: 'item', name: line }),
  format: (v) => (v.kind === 'heading' ? `## ${v.name}` : v.name),
  show: (v) => (v.kind === 'heading' ? `<strong class="ll-heading">${esc(v.name)}</strong>` : esc(v.name)),
  adds: [['item', `Add ${noun}`], ['heading', 'Add heading']],
});

// One name a line (the quote builder's conditions and kinds of visit).
const names = (noun, label) => ({
  noun,
  fields: [{ k: 'name', label, wide: true, required: true }],
  parse: (line) => ({ name: line }),
  format: (v) => v.name,
  show: (v) => esc(v.name),
  adds: [[null, `Add ${noun}`]],
});
// A short name made from a label: "Number of PLCs" → "plcs", kept short and plain.
const shortName = (label) => {
  const w = String(label || '').toLowerCase().replace(/\b(number|no|of|the|a|an|and|count|how|many)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  return (w.length ? w.slice(0, 3).map((x, i) => (i ? x[0].toUpperCase() + x.slice(1) : x)).join('') : 'count').slice(0, 24);
};

export const LISTS = {
  conditions: names('condition', 'Condition'),
  visits: names('kind of visit', 'Kind of visit'),
  // A count the quote builder asks for: its label, and the short name quotes keep it under.
  counts: {
    noun: 'count',
    fields: [
      { k: 'label', label: 'What it asks for', wide: true, required: true },
      { k: 'key', label: 'Short name (made for you if left empty; keep it the same once quotes use it)' },
    ],
    parse: (line) => { const i = line.indexOf(':'); return i > 0 ? { key: line.slice(0, i).trim(), label: line.slice(i + 1).trim() } : { key: '', label: line.trim() }; },
    format: (v) => `${(v.key || shortName(v.label)).replace(/[^A-Za-z0-9_]/g, '')}: ${v.label}`,
    show: (v) => `<span>${esc(v.label)}</span> <small class="muted">${esc(v.key)}</small>`,
    adds: [[null, 'Add count']],
  },
  condor: checklist('item'),
  spares: checklist('spare'),
  options: {
    noun: 'option',
    fields: [
      { k: 'item', label: 'Item', required: true, wide: true, list: 'qr-all-items' },
      { k: 'group', label: 'Option group', required: true },
      { k: 'option', label: 'Option', required: true },
      { k: 'sku', label: 'SKU' },
      { k: 'cost', label: 'Cost (£)', type: 'number' },
      { k: 'price', label: 'Price (£)', type: 'number' },
      { k: 'zarCost', label: 'Cost (R), optional', type: 'number' },
      { k: 'zarPrice', label: 'Price (R), optional', type: 'number' },
    ],
    parse: (line) => {
      const [path = '', sku = '', cost = '', price = '', zarCost = '', zarPrice = ''] = line.split('|').map((x) => x.trim());
      const [item = '', group = '', option = ''] = path.split('>').map((x) => x.trim());
      return { item, group, option, sku, cost, price, zarCost, zarPrice };
    },
    format: (v) => {
      const parts = [`${v.item} > ${v.group} > ${v.option}`, v.sku || '', v.cost || '0', v.price || '0'];
      if (v.zarCost !== '' || v.zarPrice !== '') parts.push(v.zarCost || '', v.zarPrice || '');
      return parts.join(' | ');
    },
    show: (v) => `<span>${esc(v.item)} <span class="muted">›</span> ${esc(v.group)} <span class="muted">›</span> <strong>${esc(v.option)}</strong></span>
      <small class="muted">${[v.sku, `${money(v.cost || 0, '£')} cost, ${money(v.price || 0, '£')} price`, v.zarCost !== '' || v.zarPrice !== '' ? `${money(v.zarCost || 0, 'R')} cost, ${money(v.zarPrice || 0, 'R')} price` : ''].filter(Boolean).map(esc).join(' · ')}</small>`,
    adds: [[null, 'Add option']],
  },
  sites: {
    noun: 'supplier',
    fields: [
      { k: 'name', label: 'Supplier', required: true },
      { k: 'url', label: 'Search address, with {part} where the part number goes', wide: true, required: true, type: 'url' },
      { k: 'vat', label: 'Prices shown', options: [['ex VAT', 'ex VAT'], ['inc VAT', 'inc VAT']] },
    ],
    parse: (line) => { const [name = '', url = '', vat = 'ex VAT'] = line.split('|').map((x) => x.trim()); return { name, url, vat: /inc/i.test(vat) ? 'inc VAT' : 'ex VAT' }; },
    format: (v) => `${v.name} | ${v.url} | ${v.vat || 'ex VAT'}`,
    show: (v) => `<span><strong>${esc(v.name)}</strong> <small class="muted">${esc(v.vat)}</small></span><small class="muted ll-url">${esc(v.url)}</small>`,
    adds: [[null, 'Add supplier']],
  },
};

const linesOf = (text) => String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);

// The list, with its hidden box carrying `attr` for saving.
export function listEditorHtml(name, attr, text) {
  return `<div class="ll" data-ll="${name}"><textarea ${attr} hidden>${esc(text || '')}</textarea><div class="ll-body">${bodyHtml(name, text, null)}</div></div>`;
}

function formHtml(spec, v, i) {
  return `<div class="ll-form" data-ll-form="${i}">${spec.fields.map((f) => `<label${f.wide ? ' class="wide"' : ''}>${esc(f.label)}${f.options
    ? `<select data-ll-field="${f.k}">${f.options.map(([val, l]) => `<option value="${esc(val)}"${String(v[f.k] ?? '') === val ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`
    : `<input data-ll-field="${f.k}" ${f.type === 'number' ? 'type="number" step="any" min="0"' : f.type === 'url' ? 'type="url"' : 'type="text"'}${f.list ? ` list="${f.list}"` : ''} value="${esc(v[f.k] ?? '')}">`}</label>`).join('')}
    <div class="row ll-form-actions"><button type="button" class="btn" data-ll-ok>${i === 'new' ? 'Add' : 'Done'}</button><button type="button" class="linklike" data-ll-cancel>Cancel</button></div>
    <p class="bad ll-error" role="alert" hidden></p></div>`;
}

function bodyHtml(name, text, editing, addKind) {
  const spec = LISTS[name];
  const lines = linesOf(text);
  const rows = lines.map((line, i) => {
    const v = spec.parse(line);
    if (editing === i) return `<li class="ll-row editing">${formHtml(spec, v, i)}</li>`;
    return `<li class="ll-row${v.kind === 'heading' ? ' ll-head' : ''}"><span class="ll-text">${spec.show(v)}</span>
      <span class="ll-acts"><button type="button" class="icon-btn" data-ll-move="-1" data-i="${i}" aria-label="Move up"${i === 0 ? ' disabled' : ''}>↑</button><button type="button" class="icon-btn" data-ll-move="1" data-i="${i}" aria-label="Move down"${i === lines.length - 1 ? ' disabled' : ''}>↓</button>
      <button type="button" class="btn secondary" data-ll-edit="${i}">Edit</button><button type="button" class="btn danger-outline" data-ll-del="${i}">Delete</button></span></li>`;
  }).join('');
  const adding = editing === 'new' ? `<li class="ll-row editing">${formHtml(spec, spec.parse(addKind === 'heading' ? '## ' : ''), 'new')}</li>` : '';
  return `<ul class="ll-list">${rows || (adding ? '' : `<li class="ll-row muted">None yet.</li>`)}${adding}</ul>
    ${editing === null ? `<div class="row">${spec.adds.map(([kind, l]) => `<button type="button" class="btn secondary" data-ll-add="${kind || ''}">${esc(l)}</button>`).join('')}</div>` : ''}`;
}

const state = new WeakMap(); // the list's element → { editing, addKind, dirty }

function draw(root) {
  const name = root.dataset.ll;
  const box = root.querySelector('textarea');
  const s = state.get(root) || { editing: null };
  root.querySelector('.ll-body').innerHTML = bodyHtml(name, box.value, s.editing, s.addKind)
    + (s.dirty ? '<p class="help ll-unsaved">Changed: press Save at the bottom to keep it.</p>' : '');
  root.querySelector('.ll-form input, .ll-form select')?.focus();
}

// Clicks inside a list; true when it dealt with one.
export function listEditorClick(event) {
  const root = event.target.closest?.('[data-ll]');
  if (!root) return false;
  const btn = event.target.closest('button');
  if (!btn) return false;
  const spec = LISTS[root.dataset.ll];
  const box = root.querySelector('textarea');
  const s = state.get(root) || { editing: null };
  state.set(root, s);
  const lines = linesOf(box.value);
  const commit = (next) => { box.value = next.join('\n'); s.dirty = true; box.dispatchEvent(new Event('input', { bubbles: true })); };
  if (btn.matches('[data-ll-edit]')) { s.editing = Number(btn.dataset.llEdit); draw(root); return true; }
  if (btn.matches('[data-ll-add]')) { s.editing = 'new'; s.addKind = btn.dataset.llAdd || null; draw(root); return true; }
  if (btn.matches('[data-ll-cancel]')) { s.editing = null; draw(root); return true; }
  if (btn.matches('[data-ll-del]')) {
    const i = Number(btn.dataset.llDel);
    const v = spec.parse(lines[i]);
    if (!confirm(`Delete ${v.name || v.label || v.option || 'this'}?`)) return true;
    lines.splice(i, 1); commit(lines); s.editing = null; draw(root); return true;
  }
  if (btn.matches('[data-ll-move]')) {
    const i = Number(btn.dataset.i); const j = i + Number(btn.dataset.llMove);
    if (j < 0 || j >= lines.length) return true;
    [lines[i], lines[j]] = [lines[j], lines[i]]; commit(lines); draw(root); return true;
  }
  if (btn.matches('[data-ll-ok]')) {
    const form = btn.closest('[data-ll-form]');
    const v = Object.fromEntries([...form.querySelectorAll('[data-ll-field]')].map((el) => [el.dataset.llField, el.value.replace(/[|\n>]/g, ' ').replace(/\s+/g, ' ').trim()]));
    if (spec === LISTS.sites) v.url = form.querySelector('[data-ll-field="url"]').value.trim();
    if (spec === LISTS.counts) {
      v.key = (v.key || '').replace(/[^A-Za-z0-9_]/g, '');
      // A short name already used by another count on the list gets a number on the end.
      const taken = new Set(lines.map((l) => spec.parse(l).key).filter((k, i) => String(i) !== form.dataset.llForm));
      let key = v.key || shortName(v.label);
      for (let n = 2; taken.has(key); n++) key = `${(v.key || shortName(v.label)).replace(/\d+$/, '')}${n}`;
      v.key = key;
    }
    const missing = spec.fields.find((f) => f.required && !v[f.k]);
    const err = form.querySelector('.ll-error');
    if (missing) { err.textContent = `Fill in ${missing.label.split(',')[0].toLowerCase()}.`; err.hidden = false; return true; }
    if (spec === LISTS.sites && !/^https?:\/\/\S+$/i.test(v.url)) { err.textContent = 'The search address needs to start https://'; err.hidden = false; return true; }
    const line = spec.format(v);
    if (form.dataset.llForm === 'new') lines.push(line); else lines[Number(form.dataset.llForm)] = line;
    commit(lines); s.editing = null; draw(root); return true;
  }
  return false;
}
