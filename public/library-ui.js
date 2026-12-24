// A library of files kept in Google Drive, shown as picture tiles: the Content Library and Training Docs are both
// made from this. Anyone can find, preview and download; those who manage it upload, rename, move, make folders,
// and add descriptions and tags. Training Docs also takes suggestions from everyone, held for review.
//
// C: { key, route, api, title, allLabel, topHeading, searchPlaceholder, tagPlaceholder, descPlaceholder,
//      folderLabel, noFolders, review, suggestTitle, suggestNote, settingsKind: 'root' | 'types' }

export function makeLibraryUi(C) {
  let H = null;
  const S = {
    data: null, at: 0, folder: null, q: '', type: '', tag: '', added: '', sort: 'name', view: 'grid',
    open: null, edit: null, upload: null, newFolder: false, picker: null, busy: false, settings: null,
  };
  try { S.view = localStorage.getItem(`${C.key}-view`) === 'list' ? 'list' : 'grid'; } catch { /* storage unavailable */ }

  const KINDS = [
    ['image', 'Images'], ['video', 'Videos'], ['pdf', 'PDFs'], ['doc', 'Documents'], ['slides', 'Presentations'],
    ['sheet', 'Spreadsheets'], ['design', 'Design files'], ['audio', 'Audio'], ['archive', 'Archives'], ['other', 'Other'],
  ];
  const KIND_LABEL = Object.fromEntries(KINDS);
  const MAX_UPLOAD = 100 * 1024 * 1024;
  const maxFor = () => (S.upload?.suggest ? (S.data?.maxSuggestion || 25 * 1024 * 1024) : MAX_UPLOAD);

  const here = () => location.hash === C.route || location.hash.startsWith(`${C.route}?`);
  const esc = (v) => H.esc(v ?? '');
  const get = (p) => H.api(`${C.api}/${p}`);
  const post = (p, body) => H.api(`${C.api}/${p}`, { method: 'POST', body: JSON.stringify(body || {}) });
  const manager = () => Boolean(S.data?.me?.canManage);
  const ext = (name) => (String(name).match(/\.([A-Za-z0-9]{1,6})$/) || [])[1]?.toLowerCase() || '';
  const dateText = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const sizeText = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB` : `${(n / 1073741824).toFixed(1)} GB`);

  function kindOf(item) {
    const m = String(item.mime || '').toLowerCase();
    const e = ext(item.name);
    if (['psd', 'ai', 'eps', 'indd', 'sketch', 'fig', 'xd', 'afdesign', 'cdr'].includes(e) || /photoshop|illustrator|postscript|indesign/.test(m)) return 'design';
    if (m.startsWith('image/') || m === 'application/vnd.google-apps.drawing') return 'image';
    if (m.startsWith('video/')) return 'video';
    if (m.startsWith('audio/')) return 'audio';
    if (m === 'application/pdf') return 'pdf';
    if (/presentation|powerpoint|keynote/.test(m) || ['ppt', 'pptx', 'key', 'odp'].includes(e)) return 'slides';
    if (/spreadsheet|excel|csv/.test(m) || ['xls', 'xlsx', 'csv', 'ods', 'numbers'].includes(e)) return 'sheet';
    if (/document|msword|wordprocessing|text\/|rtf/.test(m) || ['doc', 'docx', 'txt', 'rtf', 'odt', 'pages'].includes(e)) return 'doc';
    if (/zip|rar|7z|tar|gzip/.test(m) || ['zip', 'rar', '7z'].includes(e)) return 'archive';
    return 'other';
  }
  const badge = (item) => (ext(item.name) || ({ doc: 'DOC', slides: 'SLIDES', sheet: 'SHEET', image: 'IMG', video: 'VIDEO', pdf: 'PDF' }[kindOf(item)] || 'FILE')).toUpperCase().slice(0, 6);
  // What can be shown in the page: pictures, videos, sound, PDFs, and Google's own files (as PDFs).
  const previewKind = (item) => {
    const k = kindOf(item);
    const m = String(item.mime || '');
    if (m.startsWith('application/vnd.google-apps.') && m !== 'application/vnd.google-apps.drawing') return 'frame';
    if (k === 'image' && !/tiff|heic|heif/.test(m)) return 'image';
    if (k === 'video') return 'video';
    if (k === 'audio') return 'audio';
    if (k === 'pdf') return 'frame';
    return null;
  };

  function init(helpers) {
    const first = !H;
    H = helpers;
    if (!first) return;
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    document.addEventListener('change', onChange);
    document.addEventListener('submit', onSubmit);
    document.addEventListener('keydown', onKey);
    document.addEventListener('dragover', onDrag);
    document.addEventListener('dragleave', onDrag);
    document.addEventListener('drop', onDrop);
  }

  async function load(force = false) {
    if (!force && S.data && Date.now() - S.at < 60_000) return;
    S.data = await get('list');
    S.at = Date.now();
    index();
  }

  // Quick lookups: each item by id, each folder's children, each item's path.
  let byId = new Map();
  let kids = new Map();
  function index() {
    byId = new Map(S.data.items.map((x) => [x.id, x]));
    kids = new Map();
    for (const x of S.data.items) { if (!x.parent) continue; if (!kids.has(x.parent)) kids.set(x.parent, []); kids.get(x.parent).push(x); }
    if (!S.folder || !byId.has(S.folder)) S.folder = S.data.root;
  }
  function pathOf(id) {
    const out = [];
    let cur = byId.get(id);
    for (let i = 0; i < 40 && cur; i++) { out.unshift(cur); if (cur.id === S.data.root) break; cur = byId.get(cur.parent); }
    return out;
  }
  const pathText = (id) => pathOf(id).slice(1).map((x) => x.name).join(' / ') || C.title;
  function below(folderId) {
    const out = [];
    const stack = [folderId];
    while (stack.length) { const f = stack.pop(); for (const x of kids.get(f) || []) { out.push(x); if (x.folder) stack.push(x.id); } }
    return out;
  }

  async function render() {
    const m = location.hash.match(/[?&](file|folder)=([A-Za-z0-9_-]+)/);
    const wantsReview = /[?&]review=1/.test(location.hash);
    await load(wantsReview);
    if (wantsReview) { S.review = { pick: null }; history.replaceState(null, '', C.route); }
    if (m) {
      const item = byId.get(m[2]);
      if (item) { if (m[1] === 'folder' && item.folder) S.folder = item.id; else if (!item.folder) { S.folder = item.parent || S.data.root; S.open = item.id; } }
      history.replaceState(null, '', C.route);
    }
    return `<div class="cl">${html()}</div>`;
  }
  function redraw() { const root = document.querySelector('.cl'); if (root && here()) root.innerHTML = html(); }

  // ---------- the library ----------

  const filtering = () => Boolean(S.q.trim() || S.type || S.tag || S.added);
  function matches(x) {
    if (x.folder) return false;
    if (S.type && kindOf(x) !== S.type) return false;
    if (S.tag && !x.tags.includes(S.tag)) return false;
    if (S.added && (!x.created || Date.now() - Date.parse(x.created) > Number(S.added) * 86_400_000)) return false;
    const words = S.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) {
      const hay = `${x.name} ${x.description || ''} ${x.tags.join(' ')} ${pathText(x.parent)} ${x.by || ''} ${KIND_LABEL[kindOf(x)]}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  }
  const SORTS = {
    name: (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }),
    newest: (a, b) => String(b.created || '').localeCompare(String(a.created || '')),
    changed: (a, b) => String(b.modified || '').localeCompare(String(a.modified || '')),
    largest: (a, b) => (b.size || 0) - (a.size || 0),
  };

  function html() {
    const d = S.data;
    const folder = byId.get(S.folder);
    const opt = (v, l, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(l)}</option>`;
    const crumbs = pathOf(S.folder).map((f, i, all) => (i === all.length - 1 ? `<span class="cl-crumb on" aria-current="page">${esc(i ? f.name : C.allLabel)}</span>`
      : `<button class="cl-crumb" data-cl-folder="${esc(f.id)}">${esc(i ? f.name : C.allLabel)}</button>`)).join('<span class="cl-sep" aria-hidden="true">›</span>');
    const top = `<div class="cl-bar">
        <span class="cl-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
          <input type="search" id="cl-q" value="${esc(S.q)}" placeholder="${esc(C.searchPlaceholder)}" aria-label="Search ${esc(C.title)}" autocomplete="off"></span>
        <select data-cl-filter="type" aria-label="Kind of file">${opt('', 'Every kind', !S.type)}${KINDS.map(([k, l]) => opt(k, l, S.type === k)).join('')}</select>
        <select data-cl-filter="tag" aria-label="Tag">${opt('', 'Every tag', !S.tag)}${d.allTags.map((t) => opt(t, t, S.tag === t)).join('')}</select>
        <select data-cl-filter="added" aria-label="Added">${opt('', 'Added any time', !S.added)}${[['7', 'In the last week'], ['30', 'In the last month'], ['90', 'In the last 3 months'], ['365', 'In the last year']].map(([v, l]) => opt(v, l, S.added === v)).join('')}</select>
        <select data-cl-filter="sort" aria-label="Order">${[['name', 'Name A to Z'], ['newest', 'Newest first'], ['changed', 'Recently changed'], ['largest', 'Largest first']].map(([v, l]) => opt(v, l, S.sort === v)).join('')}</select>
        <span class="cl-views" role="group" aria-label="Show as"><button class="${S.view === 'grid' ? 'on' : ''}" data-cl-view="grid" aria-pressed="${S.view === 'grid'}" title="Pictures">▦</button><button class="${S.view === 'list' ? 'on' : ''}" data-cl-view="list" aria-pressed="${S.view === 'list'}" title="List">☰</button></span>
      </div>
      <div class="cl-crumbs"><nav aria-label="Folder">${crumbs}</nav>
        <span class="cl-acts">${manager() ? `<button class="btn" data-cl-upload>Upload</button><button class="btn secondary" data-cl-newfolder>New folder</button>` : ''}
          ${reviewButtons()}
          <button class="btn secondary" data-cl-refresh>Refresh</button>
          ${S.folder && S.folder !== d.root ? `<button class="btn secondary" data-cl-copy-folder="${esc(S.folder)}" title="A link that opens this folder in the hub">Copy link</button>` : ''}
          ${folder?.link ? `<a class="linklike" href="${esc(folder.link)}" target="_blank" rel="noopener">Open in Drive</a>` : ''}</span></div>
      ${d.error ? `<p class="cl-note bad">${esc(d.error)}</p>` : ''}
      ${d.reading ? '<p class="cl-note muted">Still reading the rest of the Drive folder; more appears shortly.</p>' : ''}`;
    if (d.virtualTop && !d.items.some((x) => x.parent === d.root)) {
      return `${top}<div class="cl-empty"><p>${esc(C.noFolders)}</p></div>${S.upload ? uploadHtml() : ''}${S.review ? reviewHtml() : ''}${S.mine ? mineHtml() : ''}`;
    }
    let body;
    if (filtering()) {
      const list = below(S.folder).filter(matches).sort(SORTS[S.sort] || SORTS.name);
      body = `<p class="muted small">${list.length} file${list.length === 1 ? '' : 's'} in ${esc(folder?.id === d.root ? `the whole of ${C.title}` : `${folder?.name} and the folders in it`)}
          <button class="linklike" data-cl-clear>Clear search</button></p>
        ${filesHtml(list.slice(0, 300), true)}${list.length > 300 ? '<p class="muted small">The first 300 are shown: narrow the search for the rest.</p>' : ''}`;
    } else {
      const inside = (kids.get(S.folder) || []);
      const folders = inside.filter((x) => x.folder).sort(SORTS.name);
      const files = inside.filter((x) => !x.folder).sort(SORTS[S.sort] || SORTS.name);
      const atTop = S.folder === d.root;
      body = `${folders.length ? `<h2 class="cl-h">${atTop ? esc(C.topHeading) : `In ${esc(folder?.name || '')}`}</h2><div class="cl-cats">${folders.map(folderTile).join('')}</div>` : ''}
        ${files.length ? `${folders.length ? `<h2 class="cl-h">Files <span>${files.length}</span></h2>` : ''}${filesHtml(files, false)}` : folders.length ? '' : `<div class="cl-empty"><p>Nothing here yet.${manager() ? ' Upload files, or drop them on this page.' : canSuggest() ? ' Suggest a document, and it appears once it\'s approved.' : ''}</p></div>`}`;
    }
    return `${top}${body}${S.open ? previewHtml() : ''}${S.upload ? uploadHtml() : ''}${S.newFolder ? newFolderHtml() : ''}${S.picker ? pickerHtml() : ''}${S.review ? reviewHtml() : ''}${S.mine ? mineHtml() : ''}`;
  }

  // ---------- category tiles ----------

  // The picture on a folder's tile: the one chosen for it, or else the newest picture inside it.
  const newest = (a, b) => String(b.modified || b.created || '').localeCompare(String(a.modified || a.created || ''));
  function coverFor(f) {
    if (f.cover && byId.get(f.cover)?.thumb) return byId.get(f.cover);
    const inside = below(f.id).filter((x) => !x.folder && x.thumb);
    return inside.filter((x) => kindOf(x) === 'image').sort(newest)[0] || inside.sort(newest)[0] || null;
  }
  const GRADIENTS = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6'];
  const gradientOf = (name) => GRADIENTS[[...String(name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % GRADIENTS.length];
  const initials = (name) => String(name).replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '•';
  function folderTile(f) {
    const pic = coverFor(f);
    const all = below(f.id);
    const files = all.filter((x) => !x.folder).length;
    const subs = (kids.get(f.id) || []).filter((x) => x.folder).length;
    const count = [files ? `${files} file${files === 1 ? '' : 's'}` : '', subs ? `${subs} folder${subs === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || 'Empty';
    return `<div class="cl-cat">
        <button class="cl-cat-open" data-cl-folder="${esc(f.id)}" aria-label="${esc(f.name)}">
          <span class="cl-cat-pic ${pic ? '' : gradientOf(f.name)}">${pic ? `<img src="${thumbUrl(pic, 600)}" alt="" loading="lazy" data-cl-img>` : ''}<span class="cl-cat-init" aria-hidden="true">${esc(initials(f.name))}</span></span>
          <span class="cl-cat-name">${esc(f.name)}</span><span class="cl-cat-count">${esc(count)}</span>
        </button>
        <button class="cl-cat-link" data-cl-copy-folder="${esc(f.id)}" title="Copy a link to this folder" aria-label="Copy a link to ${esc(f.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg></button>
        ${manager() ? `<button class="cl-cat-edit" data-cl-pick="${esc(f.id)}" title="Change the picture" aria-label="Change the picture for ${esc(f.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="2"/><circle cx="9" cy="10.5" r="1.6"/><path d="M5 17l4.5-4.5 3 3 2.5-2.5L19 17"/></svg></button>` : ''}
      </div>`;
  }

  function pickerHtml() {
    const f = byId.get(S.picker);
    if (!f) { S.picker = null; return ''; }
    const pics = below(f.id).filter((x) => !x.folder && x.thumb).sort(newest).slice(0, 120);
    const current = f.cover && byId.get(f.cover) ? f.cover : null;
    return `<div class="cl-modal" role="dialog" aria-modal="true" aria-label="Picture for ${esc(f.name)}" data-cl-backdrop>
        <div class="cl-panel cl-mid"><header><h2>Picture for ${esc(f.name)}</h2><button class="btn secondary small" data-cl-close aria-label="Close">✕</button></header>
        <div class="cl-pick-body">
          <button class="cl-pick-auto${current ? '' : ' on'}" data-cl-cover="">Use the newest picture in it automatically</button>
          ${pics.length ? `<div class="cl-pick-grid">${pics.map((x) => `<button class="cl-pick${current === x.id ? ' on' : ''}" data-cl-cover="${esc(x.id)}" title="${esc(x.name)}"><img src="${thumbUrl(x, 300)}" alt="${esc(x.name)}" loading="lazy" data-cl-img></button>`).join('')}</div>`
            : '<p class="muted">There are no pictures in this folder yet: upload one, then choose it here.</p>'}
        </div></div></div>`;
  }

  const thumbUrl = (x, size = 400) => `${C.api}/thumb?id=${encodeURIComponent(x.id)}&size=${size}&v=${encodeURIComponent(x.modified || '')}`;
  function filesHtml(list, withPath) {
    if (!list.length) return '<div class="card"><p class="muted" style="margin:0">Nothing matches.</p></div>';
    if (S.view === 'list') {
      return `<div class="table-wrap"><table class="cl-table"><thead><tr><th>Name</th><th>Kind</th><th class="num">Size</th><th>Added</th><th>Tags</th></tr></thead><tbody>
        ${list.map((x) => `<tr data-cl-open="${esc(x.id)}" tabindex="0"><td><span class="cl-badge k-${kindOf(x)}">${esc(badge(x))}</span> <b>${esc(x.name)}</b>${withPath ? `<small class="muted">${esc(pathText(x.parent))}</small>` : ''}</td>
          <td>${esc(KIND_LABEL[kindOf(x)])}</td><td class="num">${esc(sizeText(x.size))}</td><td>${esc(dateText(x.created))}${x.by ? `<small class="muted">${esc(x.by)}</small>` : ''}</td>
          <td>${x.tags.map((t) => `<span class="cl-tag">${esc(t)}</span>`).join('')}</td></tr>`).join('')}</tbody></table></div>`;
    }
    return `<div class="cl-grid">${list.map((x) => `<article class="cl-card" data-cl-open="${esc(x.id)}" tabindex="0" role="button" aria-label="${esc(x.name)}">
        <div class="cl-thumb k-${kindOf(x)}">${x.thumb ? `<img src="${thumbUrl(x)}" alt="" loading="lazy" data-cl-img>` : ''}<span class="cl-badge k-${kindOf(x)}">${esc(badge(x))}</span></div>
        <div class="cl-info"><b title="${esc(x.name)}">${esc(x.name)}</b>
          <small class="muted">${esc([KIND_LABEL[kindOf(x)], sizeText(x.size), dateText(x.created)].filter(Boolean).join(' · '))}</small>
          ${withPath ? `<small class="muted cl-path">${esc(pathText(x.parent))}</small>` : ''}
          ${x.tags.length ? `<span class="cl-tags">${x.tags.slice(0, 3).map((t) => `<span class="cl-tag">${esc(t)}</span>`).join('')}${x.tags.length > 3 ? `<span class="muted small">+${x.tags.length - 3}</span>` : ''}</span>` : ''}</div>
      </article>`).join('')}</div>`;
  }

  // ---------- one file ----------

  function shownList() {
    if (filtering()) return below(S.folder).filter(matches).sort(SORTS[S.sort] || SORTS.name);
    return (kids.get(S.folder) || []).filter((x) => !x.folder).sort(SORTS[S.sort] || SORTS.name);
  }
  // The folders to choose from. A top of the hub's own (Training Docs) isn't in Drive, so it can't be chosen.
  function folderOptions(exclude = null, chosen = null) {
    const out = [];
    const virtual = S.data.virtualTop;
    if (virtual && (!chosen || chosen === S.data.root || !byId.has(chosen))) chosen = (kids.get(S.data.root) || []).filter((x) => x.folder).sort(SORTS.name)[0]?.id || null;
    const walk = (id, depth) => {
      if (exclude && id === exclude) return;
      const f = byId.get(id);
      if (!f) return;
      if (virtual && depth === 0) { for (const k of (kids.get(id) || []).filter((x) => x.folder).sort(SORTS.name)) walk(k.id, 1); return; }
      out.push(`<option value="${esc(id)}"${id === chosen ? ' selected' : ''}>${'  '.repeat(Math.max(0, depth - (virtual ? 1 : 0)))}${esc(depth ? f.name : C.title)}</option>`);
      for (const k of (kids.get(id) || []).filter((x) => x.folder).sort(SORTS.name)) walk(k.id, depth + 1);
    };
    walk(S.data.root, 0);
    return out.join('');
  }

  function previewHtml() {
    const x = byId.get(S.open);
    if (!x) { S.open = null; return ''; }
    const src = `${C.api}/file?id=${encodeURIComponent(x.id)}`;
    const pk = previewKind(x);
    const view = pk === 'image' ? `<img src="${src}" alt="${esc(x.name)}">`
      : pk === 'video' ? `<video src="${src}" controls preload="metadata"></video>`
      : pk === 'audio' ? `<audio src="${src}" controls preload="metadata"></audio>`
      : pk === 'frame' ? `<iframe src="${src}" title="${esc(x.name)}"></iframe>`
      : `<div class="cl-noview">${x.thumb ? `<img src="${thumbUrl(x, 800)}" alt="">` : `<span class="cl-badge big k-${kindOf(x)}">${esc(badge(x))}</span>`}<p class="muted">No preview of this kind of file: download it to open it.</p></div>`;
    const list = shownList();
    const i = list.findIndex((y) => y.id === x.id);
    const e = S.edit;
    const row = (l, v) => (v ? `<div><dt>${esc(l)}</dt><dd>${v}</dd></div>` : '');
    let side;
    if (e?.kind === 'rename') {
      side = `<form data-cl-form="rename"><label>New name<input name="name" value="${esc(x.name)}" required maxlength="200" autocomplete="off"></label>
        <p class="muted small">The file's ending (.${esc(ext(x.name) || '…')}) is kept if you leave it off.</p>
        <div class="row"><button class="btn" type="submit"${S.busy ? ' disabled' : ''}>Rename</button><button class="btn secondary" type="button" data-cl-cancel>Cancel</button></div></form>`;
    } else if (e?.kind === 'move') {
      side = `<form data-cl-form="move"><label>Move to<select name="to">${folderOptions(null, x.parent)}</select></label>
        <div class="row"><button class="btn" type="submit"${S.busy ? ' disabled' : ''}>Move</button><button class="btn secondary" type="button" data-cl-cancel>Cancel</button></div></form>`;
    } else if (e?.kind === 'delete') {
      side = `<div class="cl-del"><p><b>Delete ${esc(x.name)}?</b></p>
        <p class="muted small">It goes to the bin in Drive, where it can be restored for 30 days.</p>
        <div class="row"><button class="btn danger" data-cl-delete${S.busy ? ' disabled' : ''}>Delete</button><button class="btn secondary" type="button" data-cl-cancel>Cancel</button></div></div>`;
    } else if (e?.kind === 'details') {
      side = `<form data-cl-form="details"><label>Description<textarea name="description" rows="4" maxlength="2000" placeholder="${esc(C.descPlaceholder)}">${esc(x.description || '')}</textarea></label>
        <div class="cl-field"><span>Tags</span>${tagBoxHtml(x.tags)}</div>
        <p class="muted small">The description is saved in Drive too.</p>
        <div class="row"><button class="btn" type="submit"${S.busy ? ' disabled' : ''}>Save</button><button class="btn secondary" type="button" data-cl-cancel>Cancel</button></div></form>`;
    } else {
      side = `<dl class="cl-dl">
          ${row('Folder', `<button class="linklike" data-cl-folder="${esc(x.parent)}">${esc(pathText(x.parent))}</button>`)}
          ${row('Kind', esc(`${KIND_LABEL[kindOf(x)]}${ext(x.name) ? ` (.${ext(x.name)})` : ''}`))}
          ${row('Size', esc(sizeText(x.size)))}
          ${row('Added', esc(`${when(x.created)}${x.by ? `, ${x.by}` : ''}`))}
          ${x.modified && x.modified !== x.created ? row('Changed', esc(when(x.modified))) : ''}
          ${row('Description', x.description ? `<span class="cl-desc">${esc(x.description)}</span>` : '')}
          ${row('Tags', x.tags.map((t) => `<button class="cl-tag" data-cl-tagpick="${esc(t)}">${esc(t)}</button>`).join(''))}
        </dl>
        <div class="cl-side-acts">
          <a class="btn" href="${C.api}/file?id=${encodeURIComponent(x.id)}&download=1" download>Download</a>
          ${x.link ? `<a class="btn secondary" href="${esc(x.link)}" target="_blank" rel="noopener">Open in Drive</a>` : ''}
          <button class="btn secondary" data-cl-copy>Copy link</button>
        </div>
        ${manager() ? `<div class="cl-side-acts"><button class="linklike" data-cl-edit="details">${x.description || x.tags.length ? 'Edit description and tags' : 'Add a description and tags'}</button>
          <button class="linklike" data-cl-edit="rename">Rename</button><button class="linklike" data-cl-edit="move">Move</button>
          <button class="linklike danger" data-cl-edit="delete">Delete</button>
          ${x.thumb && x.parent && x.parent !== S.data.root ? `<button class="linklike" data-cl-cover="${esc(x.id)}" data-folder="${esc(x.parent)}">Use as the picture for ${esc(byId.get(x.parent)?.name || 'its folder')}</button>` : ''}</div>` : ''}`;
    }
    return `<div class="cl-modal" role="dialog" aria-modal="true" aria-label="${esc(x.name)}" data-cl-backdrop>
        <div class="cl-panel">
          <header><h2 title="${esc(x.name)}">${esc(x.name)}</h2>
            <span class="cl-nav">${list.length > 1 && i >= 0 ? `<button class="btn secondary small" data-cl-step="-1" aria-label="Previous"${i === 0 ? ' disabled' : ''}>‹</button><span class="muted small">${i + 1} of ${list.length}</span><button class="btn secondary small" data-cl-step="1" aria-label="Next"${i === list.length - 1 ? ' disabled' : ''}>›</button>` : ''}
            <button class="btn secondary small" data-cl-close aria-label="Close">✕</button></span></header>
          <div class="cl-body"><div class="cl-view">${view}</div><aside class="cl-side">${side}</aside></div>
        </div></div>`;
  }

  // ---------- uploading ----------

  function uploadHtml() {
    const u = S.upload;
    const files = u.files || [];
    const max = maxFor();
    const big = files.filter((f) => f.size > max);
    const limit = sizeText(max);
    return `<div class="cl-modal" role="dialog" aria-modal="true" aria-label="Upload" data-cl-backdrop>
        <div class="cl-panel cl-small"><header><h2>${esc(u.suggest ? C.suggestTitle : `Upload to ${C.uploadTo || C.title}`)}</h2><button class="btn secondary small" data-cl-close aria-label="Close">✕</button></header>
        <form data-cl-form="upload" class="cl-upform">
          ${u.suggest ? `<p class="muted small" style="margin:0">${esc(C.suggestNote)}</p>` : ''}
          <label class="cl-drop${u.over ? ' over' : ''}"><input type="file" multiple data-cl-files hidden>
            <span>${files.length ? `<b>${files.length} file${files.length === 1 ? '' : 's'}</b> chosen. Choose again, or drop more here.` : '<b>Choose files</b>, or drop them here'}</span></label>
          ${files.length ? `<ul class="cl-uplist">${files.map((f, i) => `<li class="${f.size > max ? 'bad' : ''}"><span>${esc(f.name)}</span><span class="muted small">${esc(sizeText(f.size))}</span>
            ${u.progress?.[i] != null ? `<progress max="100" value="${u.progress[i]}" data-cl-prog="${i}"></progress>` : ''}${u.errors?.[i] ? `<small class="bad">${esc(u.errors[i])}</small>` : ''}
            ${u.running ? '' : `<button class="linklike" type="button" data-cl-unpick="${i}">Remove</button>`}</li>`).join('')}</ul>` : ''}
          ${big.length ? `<p class="bad small">Files over ${limit} can't be ${u.suggest ? 'suggested' : 'uploaded'} here${u.suggest ? '' : `: put ${big.length === 1 ? 'it' : 'them'} straight into Drive`}.</p>` : ''}
          <label>${esc(C.folderLabel)}<select name="folder" required>${folderOptions(null, u.folder)}</select></label>
          <label>Description<textarea name="description" rows="3" maxlength="2000" placeholder="${esc(C.descPlaceholder)} (given to every file chosen)">${esc(u.description || '')}</textarea></label>
          <div class="cl-field"><span>Tags</span>${tagBoxHtml(splitTags(u.tags))}</div>
          <div class="row"><button class="btn" type="submit"${!files.length || u.running || big.length === files.length ? ' disabled' : ''}>${u.running ? (u.suggest ? 'Sending…' : 'Uploading…') : (u.suggest ? 'Send for review' : 'Upload')}</button>
            <button class="btn secondary" type="button" data-cl-close>Cancel</button></div>
        </form></div></div>`;
  }

  function newFolderHtml() {
    return `<div class="cl-modal" role="dialog" aria-modal="true" aria-label="New folder" data-cl-backdrop>
        <div class="cl-panel cl-small"><header><h2>New folder</h2><button class="btn secondary small" data-cl-close aria-label="Close">✕</button></header>
        <form data-cl-form="folder"><label>In<select name="parent">${folderOptions(null, S.folder)}</select></label>
          <label>Name<input name="name" required maxlength="200" autocomplete="off"></label>
          <div class="row"><button class="btn" type="submit"${S.busy ? ' disabled' : ''}>Make the folder</button><button class="btn secondary" type="button" data-cl-close>Cancel</button></div></form></div></div>`;
  }

  function sendFile(file, params, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${C.api}/${S.upload?.suggest ? 'suggest' : 'upload'}?${new URLSearchParams(params)}`);
      xhr.setRequestHeader('content-type', file.type || 'application/octet-stream');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data); else reject(new Error(data.error || `The upload didn't work (${xhr.status}).`));
      };
      xhr.onerror = () => reject(new Error('The upload was cut off. Check the connection and try again.'));
      xhr.send(file);
    });
  }

  async function runUpload(form) {
    const u = S.upload;
    const fd = new FormData(form);
    const folder = String(fd.get('folder') || S.folder);
    const description = String(fd.get('description') || '').trim();
    const tags = String(fd.get('tags') || '').trim();
    Object.assign(u, { folder, description, tags, running: true, progress: {}, errors: {} });
    redraw();
    let done = 0;
    for (const [i, f] of u.files.entries()) {
      if (f.size > maxFor()) { u.errors[i] = `Over ${sizeText(maxFor())}`; continue; }
      try {
        u.progress[i] = 0; redraw();
        await sendFile(f, { folder, name: f.name, description, tags }, (p) => { u.progress[i] = p; const bar = document.querySelector(`[data-cl-prog="${i}"]`); if (bar) bar.value = p; });
        u.progress[i] = 100; done++;
      } catch (err) { u.errors[i] = err.message; }
      redraw();
    }
    u.running = false;
    await load(true);
    S.folder = folder;
    const verb = u.suggest ? 'sent for review' : 'uploaded';
    if (!Object.keys(u.errors).length) { S.upload = null; H.toast(u.suggest ? `${done} file${done === 1 ? '' : 's'} sent for review: ${done === 1 ? 'it appears' : 'they appear'} once approved` : `${done} file${done === 1 ? '' : 's'} uploaded`); }
    else { u.files = u.files.filter((_, i) => u.errors[i]); const errs = Object.values(u.errors); u.errors = Object.fromEntries(errs.map((m, i) => [i, m])); u.progress = {}; H.toast(`${done} ${verb}; ${errs.length} didn't go`); }
    redraw();
  }

  // ---------- tags: chosen ones as bubbles, with suggestions from the tags already used ----------

  const splitTags = (v) => String(v || '').split(',').map((t) => t.trim()).filter(Boolean);
  const chipHtml = (t) => `<span class="cl-chip" data-tag="${esc(t)}">${esc(t)}<button type="button" data-cl-untag aria-label="Remove ${esc(t)}">×</button></span>`;
  function tagBoxHtml(tags = []) {
    return `<div class="cl-tagbox" data-cl-tagbox>
        ${tags.map(chipHtml).join('')}
        <input class="cl-tagin" type="text" placeholder="${tags.length ? 'Add another' : esc(C.tagPlaceholder)}" autocomplete="off" aria-label="Add a tag" role="combobox" aria-autocomplete="list" aria-expanded="false">
        <input type="hidden" name="tags" value="${esc(tags.join(', '))}">
        <ul class="cl-tagsug" role="listbox" hidden></ul>
      </div>`;
  }
  const boxTags = (box) => [...box.querySelectorAll('.cl-chip')].map((c) => c.dataset.tag);
  function syncBox(box) {
    const tags = boxTags(box);
    box.querySelector('input[name="tags"]').value = tags.join(', ');
    box.querySelector('.cl-tagin').placeholder = tags.length ? 'Add another' : C.tagPlaceholder;
  }
  function addTag(box, text) {
    let t = String(text || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    const input = box.querySelector('.cl-tagin');
    input.value = '';
    if (t) {
      // An existing tag keeps the way it's written, whatever the case typed.
      t = S.data.allTags.find((x) => x.toLowerCase() === t.toLowerCase()) || t;
      if (!boxTags(box).some((x) => x.toLowerCase() === t.toLowerCase())) input.insertAdjacentHTML('beforebegin', chipHtml(t));
    }
    syncBox(box);
  }
  function showSuggestions(box) {
    const input = box.querySelector('.cl-tagin');
    const list = box.querySelector('.cl-tagsug');
    const q = input.value.trim().toLowerCase();
    const have = new Set(boxTags(box).map((t) => t.toLowerCase()));
    const found = S.data.allTags.filter((t) => !have.has(t.toLowerCase()) && (!q || t.toLowerCase().includes(q)))
      .sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q)) || a.localeCompare(b)).slice(0, 8);
    const typed = q && !found.some((t) => t.toLowerCase() === q) && !have.has(q) ? input.value.trim() : null;
    const items = [...found.map((t) => ({ value: t, label: esc(t) })), ...(typed ? [{ value: typed, label: `Add <b>${esc(typed)}</b> as a new tag` }] : [])];
    list.innerHTML = items.map((x, i) => `<li role="option" data-value="${esc(x.value)}" class="${i === 0 ? 'on' : ''}" aria-selected="${i === 0}">${x.label}</li>`).join('');
    list.hidden = !items.length;
    input.setAttribute('aria-expanded', String(!list.hidden));
  }
  function hideSuggestions(box) { const list = box.querySelector('.cl-tagsug'); list.hidden = true; box.querySelector('.cl-tagin').setAttribute('aria-expanded', 'false'); }
  function tagKey(e) {
    const input = e.target;
    const box = input.closest('[data-cl-tagbox]');
    const list = box.querySelector('.cl-tagsug');
    const items = [...list.querySelectorAll('li')];
    const on = items.findIndex((li) => li.classList.contains('on'));
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !list.hidden && items.length) {
      e.preventDefault();
      const next = (on + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((li, i) => { li.classList.toggle('on', i === next); li.setAttribute('aria-selected', String(i === next)); });
      items[next].scrollIntoView({ block: 'nearest' });
      return true;
    }
    if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && input.value.trim())) {
      if (e.key === 'Enter' || e.key === ',' || input.value.trim()) e.preventDefault();
      const pick = !list.hidden && on >= 0 ? items[on].dataset.value : input.value;
      if (String(pick || '').trim()) { addTag(box, pick); showSuggestions(box); }
      return true;
    }
    if (e.key === 'Backspace' && !input.value) {
      const chips = box.querySelectorAll('.cl-chip');
      if (chips.length) { chips[chips.length - 1].remove(); syncBox(box); showSuggestions(box); }
      return true;
    }
    if (e.key === 'Escape' && !list.hidden) { e.stopPropagation(); hideSuggestions(box); return true; }
    return false;
  }
  document.addEventListener('focusin', (e) => { if (here() && S.data && e.target.matches?.('.cl-tagin')) showSuggestions(e.target.closest('[data-cl-tagbox]')); });
  // Leaving the box: a moment later, so a button clicked below it doesn't move out from under the pointer.
  // Whatever was typed and not yet added becomes a tag, so it isn't lost.
  document.addEventListener('focusout', (e) => {
    if (!here() || !S.data || !e.target.matches?.('.cl-tagin')) return;
    const input = e.target;
    setTimeout(() => {
      if (document.activeElement === input || !input.isConnected) return;
      const box = input.closest('[data-cl-tagbox]');
      if (input.value.trim()) addTag(box, input.value);
      hideSuggestions(box);
    }, 250);
  });
  function commitTags(form) { form.querySelectorAll('.cl-tagin').forEach((input) => { if (input.value.trim()) addTag(input.closest('[data-cl-tagbox]'), input.value); }); }
  // Choosing a suggestion: on mousedown, so the box doesn't lose focus first.
  document.addEventListener('mousedown', (e) => {
    if (!here() || !S.data) return;
    // Removing a bubble keeps the typing box focused, so nothing shifts under the pointer.
    if (e.target.closest?.('[data-cl-untag]')) { e.preventDefault(); return; }
    const li = e.target.closest?.('.cl-tagsug li');
    if (!li) return;
    e.preventDefault();
    const box = li.closest('[data-cl-tagbox]');
    addTag(box, li.dataset.value);
    showSuggestions(box);
  });

  // ---------- events ----------

  function onDrag(e) {
    if (!here() || !(manager() || canSuggest()) || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    const over = e.type === 'dragover';
    if (S.upload) { if (S.upload.over !== over) { S.upload.over = over; const z = document.querySelector('.cl-drop'); z?.classList.toggle('over', over); } }
  }
  function onDrop(e) {
    if (!here() || !(manager() || canSuggest()) || !e.dataTransfer?.files?.length || S.review) return;
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (S.upload?.running) return;
    S.upload = { folder: S.upload?.folder || S.folder, files: [...(S.upload?.files || []), ...files], over: false, suggest: S.upload ? S.upload.suggest : !manager() };
    S.open = null;
    redraw();
  }

  async function onClick(e) {
    if (!here()) return;
    const t = (sel) => e.target.closest(sel);
    let b;
    if (t('#cl-settings-root')) return settingsClick(e);
    if (!S.data || !t('.cl')) return;
    if ((b = t('[data-cl-close]')) || (e.target.matches?.('[data-cl-backdrop]') && !S.upload?.running)) {
      if (S.upload?.running) return;
      S.open = null; S.edit = null; S.upload = null; S.newFolder = false; S.picker = null; S.review = null; S.mine = false; redraw(); return;
    }
    if (await reviewClick(e, t)) return;
    if ((b = t('[data-cl-untag]'))) {
      const box = b.closest('[data-cl-tagbox]'); const input = box.querySelector('.cl-tagin');
      b.closest('.cl-chip').remove(); syncBox(box);
      if (document.activeElement === input) showSuggestions(box); else input.focus();
      return;
    }
    if ((b = t('[data-cl-tagbox]'))) { if (!e.target.matches('input')) b.querySelector('.cl-tagin').focus(); return; }
    if ((b = t('[data-cl-pick]'))) { S.picker = b.dataset.clPick; redraw(); return; }
    if ((b = t('[data-cl-cover]'))) {
      const folder = b.dataset.folder || S.picker;
      try {
        await post('cover', { folder, file: b.dataset.clCover || null });
        await load(true);
        H.toast(b.dataset.clCover ? `Picture set for ${byId.get(folder)?.name || 'the folder'}` : 'The newest picture is used');
      } catch (err) { H.toast(err.message); }
      S.picker = null; redraw(); return;
    }
    if ((b = t('[data-cl-folder]'))) { S.folder = b.dataset.clFolder; S.open = null; S.edit = null; S.q = ''; redraw(); window.scrollTo(0, 0); return; }
    if ((b = t('[data-cl-open]'))) { S.open = b.dataset.clOpen; S.edit = null; redraw(); return; }
    if ((b = t('[data-cl-step]'))) {
      const list = shownList();
      const i = list.findIndex((y) => y.id === S.open) + Number(b.dataset.clStep);
      if (list[i]) { S.open = list[i].id; S.edit = null; redraw(); }
      return;
    }
    if ((b = t('[data-cl-view]'))) { S.view = b.dataset.clView; try { localStorage.setItem(`${C.key}-view`, S.view); } catch { /* storage unavailable */ } redraw(); return; }
    if (t('[data-cl-clear]')) { S.q = ''; S.type = ''; S.tag = ''; S.added = ''; redraw(); return; }
    if ((b = t('[data-cl-tagpick]'))) { S.tag = b.dataset.clTagpick; S.open = null; S.folder = S.data.root; redraw(); return; }
    if ((b = t('[data-cl-edit]'))) { S.edit = { kind: b.dataset.clEdit }; redraw(); document.querySelector('.cl-side input, .cl-side select, .cl-side textarea')?.focus(); return; }
    if (t('[data-cl-cancel]')) { S.edit = null; redraw(); return; }
    if ((b = t('[data-cl-delete]'))) {
      const list = shownList();
      const i = list.findIndex((y) => y.id === S.open);
      S.busy = true; b.disabled = true;
      try {
        const r = await post('delete', { id: S.open });
        H.toast(`${r.name} deleted: it's in Drive's bin for 30 days`);
        // On to the next file, if there is one.
        const next = list[i + 1] || list[i - 1] || null;
        S.open = next ? next.id : null; S.edit = null;
        await load(true);
        if (S.open && !byId.has(S.open)) S.open = null;
      } catch (err) { H.toast(err.message); }
      S.busy = false; redraw(); return;
    }
    const cf = t('[data-cl-copy-folder]');
    if (cf) {
      const link = `${location.origin}/${C.route}?folder=${cf.dataset.clCopyFolder}`;
      const name = byId.get(cf.dataset.clCopyFolder)?.name || 'this folder';
      try { await navigator.clipboard.writeText(link); H.toast(`Link copied: it opens ${name} in the hub`); } catch { H.toast(link); }
      return;
    }
    if (t('[data-cl-copy]')) {
      const link = `${location.origin}/${C.route}?file=${S.open}`;
      try { await navigator.clipboard.writeText(link); H.toast('Link copied: it opens this file in the hub'); } catch { H.toast(link); }
      return;
    }
    if (t('[data-cl-upload]')) { S.upload = { folder: S.folder, files: [] }; redraw(); return; }
    if (t('[data-cl-suggest]')) { S.upload = { folder: S.folder, files: [], suggest: true }; redraw(); return; }
    if ((b = t('[data-cl-unpick]'))) { S.upload.files.splice(Number(b.dataset.clUnpick), 1); redraw(); return; }
    if (t('[data-cl-newfolder]')) { S.newFolder = true; redraw(); document.querySelector('[data-cl-form="folder"] input[name="name"]')?.focus(); return; }
    if ((b = t('[data-cl-refresh]'))) {
      b.disabled = true; b.textContent = 'Reading Drive…';
      try { S.data = await post('refresh'); S.at = Date.now(); index(); H.toast(S.data.more ? 'Read most of it; the rest follows shortly' : 'Up to date with Drive'); } catch (err) { H.toast(err.message); }
      redraw();
    }
  }

  function onInput(e) {
    if (!here() || !S.data) return;
    if (e.target.matches('.cl-tagin')) {
      const box = e.target.closest('[data-cl-tagbox]');
      // A comma typed or pasted: what's before it becomes a tag.
      if (e.target.value.includes(',')) { const parts = e.target.value.split(','); const rest = parts.pop(); parts.forEach((p) => addTag(box, p)); e.target.value = rest.trimStart(); }
      showSuggestions(box);
      return;
    }
    if (e.target.id !== 'cl-q') return;
    S.q = e.target.value;
    const pos = e.target.selectionStart;
    redraw();
    const q = document.getElementById('cl-q');
    if (q) { q.focus(); q.setSelectionRange(pos, pos); }
  }

  function onChange(e) {
    if (!here() || !S.data) return;
    const el = e.target;
    if (el.matches('[data-cl-filter]')) { S[el.dataset.clFilter] = el.value; redraw(); return; }
    if (el.matches('[data-cl-files]')) {
      const form = document.querySelector('[data-cl-form="upload"]');
      if (form) { commitTags(form); const fd = new FormData(form); Object.assign(S.upload, { folder: fd.get('folder') || S.upload.folder, description: fd.get('description') || '', tags: fd.get('tags') || '' }); }
      S.upload.files = [...(S.upload.files || []), ...el.files];
      redraw();
    }
  }

  async function onSubmit(e) {
    const form = e.target.closest?.('[data-cl-form]');
    if (!form || !here()) return;
    e.preventDefault();
    const kind = form.dataset.clForm;
    commitTags(form);
    if (kind === 'upload') return runUpload(form);
    if (kind === 'root' || kind === 'types') return settingsSubmit(form);
    if (kind === 'review') return reviewSubmit(form, e.submitter);
    const fd = Object.fromEntries(new FormData(form).entries());
    S.busy = true;
    try {
      if (kind === 'rename') { const r = await post('rename', { id: S.open, ...fd }); H.toast(`Renamed to ${r.name}`); }
      if (kind === 'move') { const r = await post('move', { id: S.open, to: fd.to }); H.toast(r.unchanged ? 'It\'s already there' : `Moved to ${r.to}`); }
      if (kind === 'details') { await post('details', { id: S.open, description: fd.description, tags: fd.tags }); H.toast('Saved'); }
      if (kind === 'folder') { const r = await post('folder', fd); S.newFolder = false; S.folder = r.id; H.toast(`Folder ${r.name} made`); }
      S.edit = null;
      await load(true);
    } catch (err) { H.toast(err.message); }
    S.busy = false;
    redraw();
  }

  function onKey(e) {
    if (!here() || !S.data) return;
    if (e.target.matches?.('.cl-tagin') && tagKey(e)) return;
    if (e.key === 'Escape' && (S.open || S.upload || S.newFolder || S.picker || S.review || S.mine) && !S.upload?.running) {
      if (S.edit) S.edit = null; else if (S.review?.declining) S.review.declining = false; else if (S.review?.pick) S.review.pick = null; else { S.open = null; S.upload = null; S.newFolder = false; S.picker = null; S.review = null; S.mine = false; }
      redraw(); return;
    }
    if (S.open && !S.edit && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.target.closest?.('input, textarea, select, video, audio')) {
      document.querySelector(`[data-cl-step="${e.key === 'ArrowRight' ? 1 : -1}"]`)?.click(); return;
    }
    const card = e.target.closest?.('[data-cl-open]');
    if (card && (e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); card.click(); }
  }

  // A picture Drive couldn't give: the file's kind shows instead.
  document.addEventListener('error', (e) => { if (e.target.matches?.('img[data-cl-img]')) e.target.remove(); }, true);


  // ---------- suggestions held for review (Training Docs) ----------

  function canSuggest() { return Boolean(C.review && S.data?.me?.canSuggest && !manager()); }
  const waiting = () => (S.data?.suggestions || []).filter((s) => s.status === 'waiting');
  function reviewButtons() {
    if (!C.review || !S.data) return '';
    if (manager()) {
      const n = waiting().length;
      return `<button class="btn ${n ? '' : 'secondary'}" data-cl-review>Waiting for review${n ? ` <span class="cl-count">${n}</span>` : ''}</button>`;
    }
    const mine = (S.data.suggestions || []).filter((s) => s.mine);
    return `<button class="btn" data-cl-suggest>Suggest a document</button>${mine.length ? `<button class="btn secondary" data-cl-mine>Your suggestions <span class="cl-count">${mine.length}</span></button>` : ''}`;
  }
  const STATUS = { waiting: ['Waiting for review', 'warn'], sending: ['Being added', 'info'], approved: ['Approved', 'good'], declined: ['Turned down', 'bad'] };
  const statusChip = (s) => `<span class="cl-status ${STATUS[s.status]?.[1] || ''}">${esc(STATUS[s.status]?.[0] || s.status)}</span>`;
  const folderName = (id) => (byId.get(id) ? pathText(id) : 'a folder no longer in the list');
  const suggestionUrl = (s, download = false) => `${C.api}/suggestion?id=${encodeURIComponent(s.id)}${download ? '&download=1' : ''}`;

  function reviewHtml() {
    const list = S.data.suggestions || [];
    const s = S.review.pick ? list.find((x) => x.id === S.review.pick) : null;
    let inner;
    if (s && s.status === 'waiting') {
      const pk = previewKind(s);
      const src = suggestionUrl(s);
      const view = pk === 'image' ? `<img src="${src}" alt="${esc(s.name)}">`
        : pk === 'video' ? `<video src="${src}" controls preload="metadata"></video>`
        : pk === 'audio' ? `<audio src="${src}" controls preload="metadata"></audio>`
        : pk === 'frame' ? `<iframe src="${src}" title="${esc(s.name)}"></iframe>`
        : `<div class="cl-noview"><span class="cl-badge big k-${kindOf(s)}">${esc(badge(s))}</span><p class="muted">No preview of this kind of file.</p><a class="btn secondary" href="${suggestionUrl(s, true)}" download>Download it to check</a></div>`;
      inner = `<div class="cl-body"><div class="cl-view">${view}</div><aside class="cl-side">
          <p class="small" style="margin-top:0">Suggested by <b>${esc(s.by || 'someone')}</b>, ${esc(when(s.at))}. ${esc(sizeText(s.size))}.</p>
          <form data-cl-form="review">
            <label>Name<input name="name" value="${esc(s.name)}" maxlength="200" required autocomplete="off"></label>
            <label>${esc(C.folderLabel)}<select name="folder" required>${folderOptions(null, s.folder)}</select></label>
            <label>Description<textarea name="description" rows="3" maxlength="2000" placeholder="${esc(C.descPlaceholder)}">${esc(s.description || '')}</textarea></label>
            <div class="cl-field"><span>Tags</span>${tagBoxHtml(s.tags || [])}</div>
            ${S.review.declining ? `<label>Why it's turned down <small class="muted">(seen by ${esc(s.by || 'whoever suggested it')})</small><textarea name="reason" rows="3" maxlength="1000" placeholder="Out of date, already in the library…"></textarea></label>
              <div class="row"><button class="btn danger" type="submit" value="decline"${S.busy ? ' disabled' : ''}>Turn it down</button><button class="btn secondary" type="button" data-cl-decline>Back</button></div>`
            : `<div class="row"><button class="btn" type="submit" value="approve"${S.busy ? ' disabled' : ''}>${S.busy ? 'Adding…' : 'Approve and add to Drive'}</button><button class="btn secondary" type="button" data-cl-decline>Turn down…</button></div>`}
          </form>
          <p class="small"><button class="linklike" data-cl-review-back>‹ Everything waiting</button></p>
        </aside></div>`;
    } else {
      const wait = waiting();
      const done = list.filter((x) => x.status !== 'waiting').sort((a, b) => String(b.decidedAt || '').localeCompare(String(a.decidedAt || '')));
      inner = `<div class="cl-pick-body">
          ${wait.length ? `<ul class="cl-sugs">${wait.map((x) => `<li><button class="cl-sug" data-cl-review-pick="${esc(x.id)}">
              <span class="cl-badge k-${kindOf(x)}">${esc(badge(x))}</span>
              <span class="cl-sug-main"><b>${esc(x.name)}</b><small class="muted">${esc(folderName(x.folder))} · ${esc(x.by || '')} · ${esc(when(x.at))} · ${esc(sizeText(x.size))}</small>${x.description ? `<small>${esc(x.description)}</small>` : ''}</span>
              <span class="cl-sug-go">Review ›</span></button></li>`).join('')}</ul>` : '<div class="cl-empty"><p>Nothing is waiting for review.</p></div>'}
          ${done.length ? `<h3 class="cl-h" style="margin-top:1.2rem">Decided in the last 30 days</h3><ul class="cl-sugs done">${done.map((x) => `<li><div class="cl-sug">
              <span class="cl-sug-main"><b>${esc(x.name)}</b><small class="muted">${esc(x.by || '')} · ${esc(x.decidedBy || '')}, ${esc(when(x.decidedAt))}</small>${x.reason ? `<small>${esc(x.reason)}</small>` : ''}</span>${statusChip(x)}</div></li>`).join('')}</ul>` : ''}
        </div>`;
    }
    return `<div class="cl-modal" role="dialog" aria-modal="true" aria-label="Waiting for review" data-cl-backdrop>
        <div class="cl-panel${s ? '' : ' cl-mid'}"><header><h2>${s ? esc(s.name) : 'Waiting for review'}</h2><button class="btn secondary small" data-cl-close aria-label="Close">✕</button></header>${inner}</div></div>`;
  }

  function mineHtml() {
    const mine = (S.data.suggestions || []).filter((s) => s.mine).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return `<div class="cl-modal" role="dialog" aria-modal="true" aria-label="Your suggestions" data-cl-backdrop>
        <div class="cl-panel cl-mid"><header><h2>Your suggestions</h2><button class="btn secondary small" data-cl-close aria-label="Close">✕</button></header>
        <div class="cl-pick-body">
          <p class="muted small" style="margin-top:0">${esc(C.suggestNote)}</p>
          ${mine.length ? `<ul class="cl-sugs done">${mine.map((x) => `<li><div class="cl-sug">
            <span class="cl-badge k-${kindOf(x)}">${esc(badge(x))}</span>
            <span class="cl-sug-main"><b>${esc(x.name)}</b><small class="muted">${esc(folderName(x.folder))} · sent ${esc(when(x.at))}${x.decidedAt && x.status !== 'waiting' ? ` · ${x.status === 'approved' ? 'approved' : 'turned down'} by ${esc(x.decidedBy || '')}` : ''}</small>
              ${x.status === 'declined' && x.reason ? `<small><b>Why:</b> ${esc(x.reason)}</small>` : ''}</span>
            ${statusChip(x)}
            ${x.status === 'waiting' ? `<button class="linklike" data-cl-withdraw="${esc(x.id)}">Take back</button>` : ''}
            ${x.status === 'approved' && x.driveId && byId.has(x.driveId) ? `<button class="linklike" data-cl-open-approved="${esc(x.driveId)}">Open</button>` : ''}
          </div></li>`).join('')}</ul>` : '<div class="cl-empty"><p>Nothing suggested in the last 30 days.</p></div>'}
        </div></div></div>`;
  }

  async function reviewClick(e, t) {
    if (!C.review) return false;
    let b;
    if (t('[data-cl-review]')) { S.review = { pick: null }; S.open = null; redraw(); return true; }
    if ((b = t('[data-cl-review-pick]'))) { S.review = { pick: Number(b.dataset.clReviewPick), declining: false }; redraw(); return true; }
    if (t('[data-cl-review-back]')) { S.review = { pick: null }; redraw(); return true; }
    if (t('[data-cl-decline]')) {
      // Keep what's been typed in the form while switching.
      keepReviewForm();
      S.review.declining = !S.review.declining; redraw();
      document.querySelector('[data-cl-form="review"] textarea[name="reason"]')?.focus();
      return true;
    }
    if (t('[data-cl-mine]')) { S.mine = true; redraw(); return true; }
    if ((b = t('[data-cl-withdraw]'))) {
      b.disabled = true;
      try { const r = await post('withdraw', { id: Number(b.dataset.clWithdraw) }); H.toast(`${r.name} taken back`); await load(true); } catch (err) { H.toast(err.message); }
      if (!(S.data.suggestions || []).some((s) => s.mine)) S.mine = false;
      redraw(); return true;
    }
    if ((b = t('[data-cl-open-approved]'))) {
      const item = byId.get(b.dataset.clOpenApproved);
      S.mine = false;
      if (item) { S.folder = item.parent; S.open = item.id; }
      redraw(); return true;
    }
    return false;
  }

  // The review form, as typed, so switching to turning it down (and back) loses nothing.
  function keepReviewForm() {
    const form = document.querySelector('[data-cl-form="review"]');
    const s = (S.data.suggestions || []).find((x) => x.id === S.review?.pick);
    if (!form || !s) return;
    commitTags(form);
    const fd = new FormData(form);
    Object.assign(s, { name: String(fd.get('name') || s.name), folder: String(fd.get('folder') || s.folder), description: String(fd.get('description') || ''), tags: splitTags(fd.get('tags')) });
  }

  async function reviewSubmit(form, submitter) {
    const s = (S.data.suggestions || []).find((x) => x.id === S.review?.pick);
    if (!s) return;
    const action = submitter?.value || (S.review.declining ? 'decline' : 'approve');
    const fd = new FormData(form);
    S.busy = true; redraw();
    try {
      const r = await post('review', { id: s.id, action, folder: fd.get('folder'), name: fd.get('name'), description: fd.get('description') ?? '', tags: fd.get('tags') ?? '', reason: fd.get('reason') || '' });
      H.toast(r.declined ? `${r.name} turned down` : `${r.name} added to ${r.folder}`);
      S.review = { pick: null };
      await load(true);
    } catch (err) { H.toast(err.message); }
    S.busy = false;
    redraw();
  }

  // ---------- settings ----------

  async function settingsRender() {
    S.settings = await get('settings').catch((err) => ({ error: err.message }));
    if (C.settingsKind === 'types') S.typeRows = (S.settings.types || []).map((t) => ({ name: t.name, link: `https://drive.google.com/drive/folders/${t.id}`, place: t.place }));
    return `<div id="cl-settings-root" class="cl">${settingsHtml()}</div>`;
  }
  const placeHtml = (place) => (place ? (place.error ? `<span class="bad">Couldn't check where the folder is: ${esc(place.error)}</span>`
    : place.shared ? `✓ In the shared drive${place.drive ? ` <b>${esc(place.drive)}</b>` : ''}, so files can go into it.`
    : `<span class="bad">In ${esc(place.owner ? `${place.owner}'s` : 'someone\'s')} own My Drive, not a shared drive: files can't be added to it until it's moved into a shared drive.</span>`) : '');
  function settingsHtml() {
    const s = S.settings;
    if (s.error && s.readAt === undefined && !s.root && !s.types) return `<div class="card notice error"><p>${esc(s.error)}</p></div>`;
    const account = `${s.configured ? '' : '<p class="bad">The hub has no Google account set up (GOOGLE_SERVICE_ACCOUNT).</p>'}
        ${s.account ? `<p class="small">The hub's Google account: <b class="cl-acct">${esc(s.account)}</b>. Add it as a member of the shared drive (Content manager or Manager).</p>` : ''}`;
    const state = `<p class="small">${s.readAt ? `${s.files} file${s.files === 1 ? '' : 's'} in ${s.folders} folder${s.folders === 1 ? '' : 's'}, read from Drive ${when(new Date(s.readAt).toISOString())}.` : 'Not read from Drive yet.'}${s.reading ? ' Still reading the rest.' : ''}</p>
        ${s.error ? `<p class="bad small">${esc(s.error)}</p>` : ''}
        <button class="btn secondary small" data-cl-sync>Read from Drive now</button>`;
    if (C.settingsKind === 'types') {
      const rows = S.typeRows || [];
      return `<section class="card"><h3 style="margin-top:0">Kinds of training</h3>
        <p class="muted small">Each kind of training is a category on the tile, showing its Drive folder and everything in it. Share each folder's shared drive with the hub's Google account first.</p>
        ${account}
        <form data-cl-form="types" class="cl-types">
          ${rows.length ? rows.map((r, i) => `<div class="cl-type-row" data-type-row>
              <label>Name<input name="name" value="${esc(r.name)}" maxlength="80" placeholder="Health and safety" autocomplete="off"></label>
              <label>Drive folder link<input name="link" value="${esc(r.link)}" placeholder="https://drive.google.com/drive/folders/…" autocomplete="off"></label>
              <button class="btn secondary small" type="button" data-cl-type-remove="${i}" aria-label="Remove ${esc(r.name || 'this one')}">Remove</button>
              ${r.place ? `<p class="small cl-type-place">${placeHtml(r.place)}</p>` : ''}
            </div>`).join('') : '<p class="muted">None yet.</p>'}
          <div class="row"><button class="btn secondary small" type="button" data-cl-type-add>Add a kind of training</button><button class="btn small" type="submit">Save</button></div>
        </form>
        ${state}</section>`;
    }
    return `<section class="card"><h3 style="margin-top:0">Drive folder</h3>
        <p class="muted small">${esc(C.title)} shows this folder and everything in it, laid out as it is in Drive. Share the folder with the hub's Google account (as an editor, for uploads, renames and moves) before setting it here.</p>
        ${account}
        <form data-cl-form="root" class="cl-root"><label>Folder link or ID<input name="root" value="${esc(s.root)}" autocomplete="off"></label>
          <div class="row"><button class="btn secondary small" type="submit">Save</button></div></form>
        ${s.place ? `<p class="small">${placeHtml(s.place)}</p>` : ''}
        ${state}</section>`;
  }
  function keepTypeRows() {
    S.typeRows = [...document.querySelectorAll('#cl-settings-root [data-type-row]')].map((row, i) => ({
      name: row.querySelector('input[name="name"]').value, link: row.querySelector('input[name="link"]').value, place: S.typeRows?.[i]?.place }));
  }
  async function settingsClick(e) {
    const root = document.getElementById('cl-settings-root');
    let b;
    if (e.target.closest('[data-cl-type-add]')) { keepTypeRows(); S.typeRows.push({ name: '', link: '' }); root.innerHTML = settingsHtml(); root.querySelectorAll('[data-type-row] input[name="name"]')[S.typeRows.length - 1]?.focus(); return; }
    if ((b = e.target.closest('[data-cl-type-remove]'))) { keepTypeRows(); S.typeRows.splice(Number(b.dataset.clTypeRemove), 1); root.innerHTML = settingsHtml(); return; }
    b = e.target.closest('[data-cl-sync]');
    if (!b) return;
    b.disabled = true; b.textContent = 'Reading…';
    try { await post('refresh'); S.settings = await get('settings'); S.at = 0; H.toast('Read from Drive'); } catch (err) { H.toast(err.message); }
    root.innerHTML = settingsHtml();
  }
  async function settingsSubmit(form) {
    form.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    try {
      if (C.settingsKind === 'types') {
        keepTypeRows();
        S.settings = await post('settings', { types: S.typeRows.map((r) => ({ name: r.name, link: r.link })) });
        S.typeRows = (S.settings.types || []).map((t) => ({ name: t.name, link: `https://drive.google.com/drive/folders/${t.id}`, place: t.place }));
        H.toast('Saved');
      } else {
        S.settings = await post('settings', { root: new FormData(form).get('root') });
        H.toast(`Showing ${S.settings.name}`);
      }
      S.at = 0; S.folder = null;
    } catch (err) { H.toast(err.message); }
    document.getElementById('cl-settings-root').innerHTML = settingsHtml();
  }

  return { init, render, settingsRender, kindOf };
}
