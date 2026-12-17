// Makes the Condor Products document: the hub's copy of the document (condor/condor-products.docx), with
// the Condor team's changes kept in the hub (sections moved, added or taken out, text, lists, tables and
// pictures changed, and the product range), and a customer's column in its "Condor Ecosystem" table.
// A .docx is a ZIP of XML files. The document's text is rebuilt from its own pieces, each one as Word
// had it unless it was changed, so the fonts, colours, headers, footers and layout stay as they are.
// The table of contents is brought up to date by Word when the document is opened.

import { MARKS, DEFAULT_TIERS, DEFAULT_ROWS, products } from './condor-products.js';

const TEMPLATE = '/condor/condor-products.docx';
let tplPromise = null;

// ---------- the ZIP ----------
const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const put16 = (b, i, v) => { b[i] = v & 0xFF; b[i + 1] = (v >>> 8) & 0xFF; };
const put32 = (b, i, v) => { b[i] = v & 0xFF; b[i + 1] = (v >>> 8) & 0xFF; b[i + 2] = (v >>> 16) & 0xFF; b[i + 3] = (v >>> 24) & 0xFF; };
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
const enc = new TextEncoder(), dec = new TextDecoder();

function entries(bytes) {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) if (u32(bytes, i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('The Condor Products document the hub has isn\'t a Word file.');
  const count = u16(bytes, end + 10), cdStart = u32(bytes, end + 16);
  const list = [];
  let at = cdStart;
  for (let n = 0; n < count; n++) {
    if (u32(bytes, at) !== 0x02014b50) throw new Error('The Condor Products document the hub has is damaged.');
    const len = 46 + u16(bytes, at + 28) + u16(bytes, at + 30) + u16(bytes, at + 32);
    list.push({ name: dec.decode(bytes.subarray(at + 46, at + 46 + u16(bytes, at + 28))), central: bytes.slice(at, at + len), local: u32(bytes, at + 42) });
    at += len;
  }
  const starts = [...list.map((e) => e.local), cdStart].sort((a, b) => a - b);
  for (const e of list) e.until = starts.find((s) => s > e.local);
  return { list, end };
}

async function readEntry(bytes, e) {
  const method = u16(bytes, e.local + 8);
  const size = u32(e.central, 20);
  const start = e.local + 30 + u16(bytes, e.local + 26) + u16(bytes, e.local + 28);
  const data = bytes.subarray(start, start + size);
  if (method === 0) return data;
  if (method !== 8) throw new Error('The Condor Products document is saved in a way the hub can\'t open.');
  return pipe(data, new DecompressionStream('deflate-raw'));
}

async function packed(plain) {
  if (typeof CompressionStream === 'function') return { data: await pipe(plain, new CompressionStream('deflate-raw')), method: 8 };
  return { data: plain, method: 0 };
}

// The same ZIP with some entries' contents replaced and new ones added at the end.
async function rebuild(bytes, { list, end }, replace, add = []) {
  const parts = [], central = [];
  let offset = 0;
  const fresh = async (name, plain) => {
    const { data, method } = await packed(plain);
    const nm = enc.encode(name), crc = crc32(plain);
    const head = new Uint8Array(30);
    put32(head, 0, 0x04034b50); put16(head, 4, 20); put16(head, 6, 0x0800); put16(head, 8, method); put16(head, 10, 0); put16(head, 12, 0x21);
    put32(head, 14, crc); put32(head, 18, data.length); put32(head, 22, plain.length); put16(head, 26, nm.length); put16(head, 28, 0);
    const cd = new Uint8Array(46);
    put32(cd, 0, 0x02014b50); put16(cd, 4, 20); put16(cd, 6, 20); put16(cd, 8, 0x0800); put16(cd, 10, method); put16(cd, 12, 0); put16(cd, 14, 0x21);
    put32(cd, 16, crc); put32(cd, 20, data.length); put32(cd, 24, plain.length); put16(cd, 28, nm.length); put32(cd, 42, offset);
    parts.push(head, nm, data);
    central.push(cd, nm);
    offset += 30 + nm.length + data.length;
  };
  for (const e of list) {
    if (replace.has(e.name)) { await fresh(e.name, replace.get(e.name)); continue; }
    const cd = e.central.slice();
    const chunk = bytes.subarray(e.local, e.until);
    put32(cd, 42, offset);
    parts.push(chunk);
    central.push(cd);
    offset += chunk.length;
  }
  for (const f of add) await fresh(f.name, f.data);
  const cdSize = central.reduce((t, c) => t + c.length, 0);
  const eocd = bytes.slice(end, end + 22);
  const count = list.length + add.length;
  put16(eocd, 8, count); put16(eocd, 10, count); put32(eocd, 12, cdSize); put32(eocd, 16, offset); put16(eocd, 20, 0);
  return new Blob([...parts, ...central, eocd], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

// ---------- the document's pieces ----------
// Each top-level paragraph or table of the document, whole, nested ones and all.
function split(body) {
  const out = [];
  const open = /<(w:p|w:tbl|w:sectPr)(?=[\s>/])/g;
  let m;
  while ((m = open.exec(body))) {
    const tag = m[1], start = m.index;
    const re = new RegExp(`<${tag}(?=[\\s>/])[^>]*?(/?)>|</${tag}>`, 'g');
    re.lastIndex = start;
    let depth = 0, stop = -1, t;
    while ((t = re.exec(body))) {
      if (t[0].startsWith('</')) depth--;
      else if (!t[1]) depth++;
      if (depth === 0) { stop = re.lastIndex; break; }
    }
    if (stop < 0) break;
    out.push({ tag: tag.slice(2), xml: body.slice(start, stop) });
    open.lastIndex = stop;
  }
  return out;
}

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const escXml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const RUN = /<w:r(?=[\s>])[^>]*>[\s\S]*?<\/w:r>/g;
const flag = (rPr, tag) => { const m = new RegExp(`<w:${tag}(\\s[^>]*)?/>`).exec(rPr || ''); return Boolean(m) && !/w:val="(0|false|off)"/.test(m[1] || ''); };

// A paragraph's text with **bold** and *italic*, line breaks as new lines and tabs as tabs.
export function toMarkup(p) {
  let out = '';
  for (const r of p.match(RUN) || []) {
    const rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(r)?.[0] || '';
    let text = '';
    for (const t of r.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>|<w:br(?:\s[^>]*)?\/>|<w:tab\/>/g) || []) {
      if (t.startsWith('<w:br')) { if (!/w:type="page"/.test(t)) text += '\n'; }
      else if (t === '<w:tab/>') text += '\t';
      else text += unxml(t.replace(/<[^>]+>/g, ''));
    }
    if (!text) continue;
    const b = flag(rPr, 'b'), i = flag(rPr, 'i');
    const lead = text.match(/^\s*/)[0], trail = text.slice(lead.length).match(/\s*$/)[0], core = text.slice(lead.length, text.length - trail.length);
    out += core ? `${lead}${b ? '**' : ''}${i ? '*' : ''}${core}${i ? '*' : ''}${b ? '**' : ''}${trail}` : text;
  }
  return out.replace(/\*\*\*\*/g, '');
}

// Markup back into a paragraph, keeping the paragraph's own settings and the look of its first run.
function setMarkup(p, markup) {
  const runs = p.match(RUN) || [];
  const first = runs.find((r) => /<w:t[\s>]/.test(r)) || runs[0] || '';
  let rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(first)?.[0] || '<w:rPr></w:rPr>';
  rPr = rPr.replace(/<w:(b|bCs|i|iCs)(\s[^>]*)?\/>/g, '');
  const pageBreak = /<w:br\s[^>]*w:type="page"/.test(p);
  const segs = [];
  let bold = false, ital = false, buf = '';
  const s = String(markup ?? '');
  const push = () => { if (buf) segs.push({ text: buf, bold, ital }); buf = ''; };
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '*' && s[k + 1] === '*') { push(); bold = !bold; k++; continue; }
    if (s[k] === '*') { push(); ital = !ital; continue; }
    buf += s[k];
  }
  push();
  const look = (seg) => {
    const add = `${seg.bold ? '<w:b/><w:bCs/>' : ''}${seg.ital ? '<w:i/><w:iCs/>' : ''}`;
    if (!add) return rPr === '<w:rPr></w:rPr>' ? '' : rPr;
    return /<w:rFonts[^>]*\/>/.test(rPr) ? rPr.replace(/(<w:rFonts[^>]*\/>)/, `$1${add}`) : rPr.replace('<w:rPr>', `<w:rPr>${add}`);
  };
  const body = segs.map((seg) => `<w:r>${look(seg)}${seg.text.split('\n').map((line, n) => `${n ? '<w:br/>' : ''}${line.split('\t').map((x, j) => `${j ? '<w:tab/>' : ''}${x ? `<w:t xml:space="preserve">${escXml(x)}</w:t>` : ''}`).join('')}`).join('')}</w:r>`).join('');
  const tail = pageBreak ? '<w:r><w:br w:type="page"/></w:r>' : '';
  const head = /^<w:p(?:\s[^>]*)?>(?:\s*<w:pPr>[\s\S]*?<\/w:pPr>)?/.exec(p)?.[0] || '<w:p>';
  return `${head}${body}${tail}</w:p>`;
}

// ---------- rich text: runs with their bold, italic, underline, colour and size ----------
// A run is { text, b, i, u, color ('RRGGBB'), size (points) }; colour and size only when set on the run.
const RPR_ORDER = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid',
  'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];
const rPrParts = (rPr) => (/^<w:rPr>([\s\S]*)<\/w:rPr>$/.exec(rPr || '')?.[1].match(/<w:\w+(?:\s[^>]*)?\/>|<w:(\w+)(?:\s[^>]*)?>[\s\S]*?<\/w:\1>/g) || []);
const nameOf = (part) => /^<w:(\w+)/.exec(part)[1];
export function toRuns(p) {
  const out = [];
  for (const r of p.match(RUN) || []) {
    const rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(r)?.[0] || '';
    let text = '';
    for (const t of r.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>|<w:br(?:\s[^>]*)?\/>|<w:tab\/>/g) || []) {
      if (t.startsWith('<w:br')) { if (!/w:type="page"/.test(t)) text += '\n'; }
      else if (t === '<w:tab/>') text += '\t';
      else text += unxml(t.replace(/<[^>]+>/g, ''));
    }
    if (!text) continue;
    const run = { text };
    if (flag(rPr, 'b')) run.b = true;
    if (flag(rPr, 'i')) run.i = true;
    const u = /<w:u\s[^>]*w:val="([^"]+)"/.exec(rPr)?.[1];
    if (u && u !== 'none') run.u = true;
    const color = /<w:color\s[^>]*w:val="([0-9A-Fa-f]{6})"/.exec(rPr)?.[1];
    if (color) run.color = color.toUpperCase();
    const sz = Number(/<w:sz\s[^>]*w:val="(\d+)"/.exec(rPr)?.[1]);
    if (sz) run.size = sz / 2;
    const prev = out[out.length - 1];
    if (prev && ['b', 'i', 'u', 'color', 'size'].every((k) => prev[k] === run[k])) prev.text += text; else out.push(run);
  }
  return out;
}
// Markup (**bold**, *italic*) as runs, for pieces changed before the hub had rich text.
export function runsFromMarkup(markup) {
  const segs = [];
  let bold = false, ital = false, buf = '';
  const s = String(markup ?? '');
  const push = () => { if (buf) segs.push({ text: buf, ...(bold ? { b: true } : {}), ...(ital ? { i: true } : {}) }); buf = ''; };
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '*' && s[k + 1] === '*') { push(); bold = !bold; k++; continue; }
    if (s[k] === '*') { push(); ital = !ital; continue; }
    buf += s[k];
  }
  push();
  return segs;
}
// Runs back into a paragraph: the paragraph's own settings, the look of its first run, and each run's own.
export function setRuns(p, runs) {
  const all = p.match(RUN) || [];
  const first = all.find((r) => /<w:t[\s>]/.test(r)) || all[0] || '';
  const base = rPrParts(/<w:rPr>[\s\S]*?<\/w:rPr>/.exec(first)?.[0]).filter((x) => !['b', 'bCs', 'i', 'iCs', 'u', 'color', 'sz', 'szCs'].includes(nameOf(x)));
  const pageBreak = /<w:br\s[^>]*w:type="page"/.test(p);
  const look = (r) => {
    const parts = [...base];
    if (r.b) parts.push('<w:b/>', '<w:bCs/>');
    if (r.i) parts.push('<w:i/>', '<w:iCs/>');
    if (r.u) parts.push('<w:u w:val="single"/>');
    if (/^[0-9A-F]{6}$/i.test(r.color || '')) parts.push(`<w:color w:val="${r.color.toUpperCase()}"/>`);
    if (Number(r.size) > 0) { const hp = Math.round(Number(r.size) * 2); parts.push(`<w:sz w:val="${hp}"/>`, `<w:szCs w:val="${hp}"/>`); }
    parts.sort((a, b) => ((RPR_ORDER.indexOf(nameOf(a)) + 1) || 99) - ((RPR_ORDER.indexOf(nameOf(b)) + 1) || 99));
    return parts.length ? `<w:rPr>${parts.join('')}</w:rPr>` : '';
  };
  const body = (runs || []).filter((r) => r.text).map((r) => `<w:r>${look(r)}${String(r.text).split('\n').map((line, n) => `${n ? '<w:br/>' : ''}${line.split('\t').map((x, j) => `${j ? '<w:tab/>' : ''}${x ? `<w:t xml:space="preserve">${escXml(x)}</w:t>` : ''}`).join('')}`).join('')}</w:r>`).join('');
  const tail = pageBreak ? '<w:r><w:br w:type="page"/></w:r>' : '';
  const head = /^<w:p(?:\s[^>]*)?>(?:\s*<w:pPr>[\s\S]*?<\/w:pPr>)?/.exec(p)?.[0] || '<w:p>';
  return `${head}${body}${tail}</w:p>`;
}

// What a piece is, for showing and changing it in the hub.
function describe(el) {
  const x = el.xml;
  if (el.tag === 'sectPr') return { kind: 'end' };
  if (el.tag === 'tbl') {
    if (/SENSE dashboards/.test(x)) return { kind: 'ecosystem' };
    return { kind: 'table', grid: tableGrid(x) };
  }
  const style = /<w:pStyle w:val="([^"]+)"/.exec(x)?.[1] || '';
  const text = toMarkup(x);
  const plain = text.replace(/\*/g, '').trim();
  const picture = /<a:blip\s/.test(x);
  if (/<w:fldChar|<w:instrText|<w:fldSimple/.test(x) || (picture && plain) || (x.match(/<a:blip\s/g) || []).length > 1 || /<w:txbxContent/.test(x)) return { kind: 'fixed', style, text: plain };
  if (picture) return { kind: 'picture', style, rId: /<a:blip\s[^>]*r:embed="([^"]+)"/.exec(x)?.[1] || null, inline: /<wp:inline/.test(x) };
  if (!plain) return { kind: /w:type="page"/.test(x) ? 'break' : 'empty', style };
  if (/<w:numPr>/.test(x)) return { kind: 'bullet', style, text, runs: toRuns(x) };
  const kind = { Heading1: 'kicker', Heading2: 'title', Heading3: 'subheading', Heading4: 'subheading', Heading5: 'subheading', Title: 'heading' }[style] || 'para';
  return { kind, style, text, runs: toRuns(x) };
}

const ROW = /<w:tr(?=[\s>])[\s\S]*?<\/w:tr>/g;
const CELL = /<w:tc(?=[\s>])[\s\S]*?<\/w:tc>/g;
const PARA = /<w:p(?=[\s>])[\s\S]*?<\/w:p>/g;
// A table's text: rows of cells, each cell its paragraphs' text.
function tableGrid(x) {
  return (x.match(ROW) || []).map((tr) => (tr.match(CELL) || []).map((tc) => (tc.match(PARA) || []).map(toMarkup)));
}
// A cell with new lines of text: each line in a paragraph like the one it replaces (or the last one).
function setCellLines(tc, lines) {
  const paras = tc.match(PARA) || [];
  if (!paras.length) return tc;
  const head = tc.slice(0, tc.indexOf(paras[0]));
  const out = (lines.length ? lines : ['']).map((line, i) => {
    const src = paras[Math.min(i, paras.length - 1)];
    return toMarkup(src) === line ? src : setMarkup(src, line);
  }).join('');
  return `${head}${out}</w:tc>`;
}
function tableWith(x, grid) {
  const rows = x.match(ROW) || [];
  if (!rows.length) return x;
  const start = x.indexOf(rows[0]), stop = x.lastIndexOf(rows[rows.length - 1]) + rows[rows.length - 1].length;
  const built = grid.map((cells, r) => {
    const tr = rows[Math.min(r, rows.length - 1)];
    let n = 0;
    return tr.replace(CELL, (tc) => { const lines = cells[n++]; return lines ? setCellLines(tc, lines) : tc; });
  }).join('');
  return x.slice(0, start) + built + x.slice(stop);
}

// The Condor Ecosystem table, from the product range, with the customer's column on the right.
function ecosystemTable(x, range, site) {
  const rows = x.match(ROW) || [];
  const start = x.indexOf(rows[0]), stop = x.lastIndexOf(rows[rows.length - 1]) + rows[rows.length - 1].length;
  const cellsOf = (tr) => tr.match(CELL) || [];
  const setCells = (tr, texts) => { let n = 0; return tr.replace(CELL, (tc) => { const t = texts[n++]; return t == null ? tc : setCellLines(tc, [t]); }); };
  const tiers = range.tiers;
  // The heading row: the tiers' names (as they were, unless renamed) and the customer.
  const head = rows[0];
  const headCells = cellsOf(head);
  const headTexts = [null, ...tiers.map((t, i) => {
    const d = DEFAULT_TIERS.find((x) => x.id === t.id);
    return d && d.name === t.name && headCells[i + 1] ? null : t.name;
  }), site ? (site.short_name || site.name || 'Customer') : 'Customer'];
  const out = [setCells(head, headTexts)];
  const col = site ? range.columnFor(site) : null;
  const plainRow = rows[5] || rows[1], boldRow = rows[11] || plainRow;
  for (const row of range.rows) {
    const orig = Number.isInteger(row.src) ? rows[row.src] : null;
    const origDefault = DEFAULT_ROWS.find((d) => d.src === row.src && d.src != null);
    const sameLabel = orig && origDefault && origDefault.label === row.label;
    const tr = orig || (/\*\*/.test(row.label) ? boldRow : plainRow);
    const marks = tiers.map((t) => (row.users ? String(row.users[t.id] ?? '') : MARKS[row.marks?.[t.id]] || MARKS.n));
    const mine = col ? col.find((c) => c.row.id === row.id) : null;
    const theirs = !mine ? '' : row.users ? mine.value : MARKS[mine.value];
    out.push(setCells(tr, [sameLabel ? null : row.label, ...marks, theirs]));
  }
  return x.slice(0, start) + out.join('') + x.slice(stop);
}

// ---------- the template ----------
export function loadTemplate() {
  tplPromise ||= (async () => {
    const res = await fetch(TEMPLATE, { cache: 'no-cache' });
    if (!res.ok) throw new Error('The hub couldn\'t fetch its copy of the Condor Products document.');
    const bytes = new Uint8Array(await res.arrayBuffer());
    const zip = entries(bytes);
    const read = async (name) => { const e = zip.list.find((x) => x.name === name); return e ? dec.decode(await readEntry(bytes, e)) : null; };
    const xml = await read('word/document.xml');
    if (!xml) throw new Error('The Condor Products document the hub has isn\'t a Word file.');
    const bodyStart = xml.indexOf('<w:body>') + '<w:body>'.length, bodyEnd = xml.lastIndexOf('</w:body>');
    const elements = split(xml.slice(bodyStart, bodyEnd)).map((el, i) => ({ ...el, i, ...describe(el) }));
    const relsXml = await read('word/_rels/document.xml.rels');
    const rels = new Map([...relsXml.matchAll(/<Relationship\s[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"[^>]*\/>/g)].map((m) => [m[1], m[2]]));
    for (const m of relsXml.matchAll(/<Relationship\s[^>]*?Target="([^"]+)"[^>]*?Id="([^"]+)"[^>]*\/>/g)) if (!rels.has(m[2])) rels.set(m[2], m[1]);
    const pictures = new Map();
    // A picture in the document, as a blob URL, for showing it in the hub.
    const picture = async (rId) => {
      if (pictures.has(rId)) return pictures.get(rId);
      const target = rels.get(rId);
      const e = target && zip.list.find((x) => x.name === `word/${target.replace(/^\.?\//, '')}`);
      const url = e ? URL.createObjectURL(new Blob([await readEntry(bytes, e)], { type: /\.jpe?g$/i.test(target) ? 'image/jpeg' : 'image/png' })) : null;
      pictures.set(rId, url);
      return url;
    };
    return { bytes, zip, xml, bodyStart, bodyEnd, elements, relsXml, read, picture };
  })();
  tplPromise.catch(() => { tplPromise = null; });
  return tplPromise;
}

// The document as it started: each piece in order, and the product range as it was.
export function startingModel(tpl) {
  return {
    blocks: tpl.elements.filter((e) => e.kind !== 'end').map((e) => ({ id: `b${e.i}`, src: e.i })),
    products: { tiers: DEFAULT_TIERS.map((t) => ({ ...t })), rows: DEFAULT_ROWS.map((r) => JSON.parse(JSON.stringify(r))) },
  };
}

// A piece as the Condor team left it.
function blockXml(tpl, b, ctx) {
  const el = tpl.elements[b.src];
  if (!el) return '';
  let x = el.xml;
  if (el.kind === 'ecosystem') x = ecosystemTable(x, ctx.range, ctx.site);
  else if (el.kind === 'table' && Array.isArray(b.cells)) x = tableWith(x, b.cells);
  else if (['para', 'bullet', 'kicker', 'title', 'subheading', 'heading'].includes(el.kind)) {
    if (Array.isArray(b.runs)) x = setRuns(x, b.runs);
    else if (typeof b.text === 'string' && b.text !== el.text) x = setMarkup(x, b.text);
  }
  if (b.image && el.kind === 'picture') x = ctx.swapPicture(x, b.image);
  // A copy of a piece: no bookmarks (the contents' links) or paragraph ids that would clash with the original.
  if (b.copy) x = x.replace(/<w:bookmark(Start|End)\b[^>]*\/>/g, '').replace(/\s+w14:(paraId|textId)="[^"]*"/g, '');
  return x;
}

// ---------- the whole document ----------
let modelCache = null;
export async function currentModel(api, { fresh = false } = {}) {
  if (!fresh && modelCache && Date.now() - modelCache.at < 60_000) return modelCache.data;
  const data = await api('/api/condor-sites/document');
  modelCache = { at: Date.now(), data };
  return data;
}
export const forget = () => { modelCache = null; };

export async function build({ model, media = [], site = null }) {
  const tpl = await loadTemplate();
  const m = model?.blocks ? model : startingModel(tpl);
  const range = products(m.products);
  const add = [];
  let relsXml = tpl.relsXml;
  let n = 0;
  const known = new Map(media.map((x) => [x.id, x]));
  const used = new Map();
  // A picture the Condor team put in: added to the document once, and each piece showing it points to it.
  const swapPicture = (x, id) => {
    const pic = known.get(id);
    if (!pic) return x;
    let rId = used.get(id);
    if (!rId) {
      rId = `rIdHub${++n}`;
      used.set(id, rId);
      const ext = pic.mime === 'image/jpeg' ? 'jpg' : 'png';
      add.push({ name: `word/media/hub-${id}.${ext}`, id });
      relsXml = relsXml.replace('</Relationships>', `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/hub-${id}.${ext}"/></Relationships>`);
    }
    let out = x.replace(/(<a:blip\s[^>]*r:embed=")[^"]+(")/, `$1${rId}$2`).replace(/<a:srcRect[^>]*\/>/, '');
    // The same width, and the height the new picture's shape gives.
    if (pic.width && pic.height) {
      const cx = Number(/<wp:extent cx="(\d+)"/.exec(out)?.[1]);
      if (cx) {
        const cy = Math.round((cx * pic.height) / pic.width);
        out = out.replace(/(<wp:extent cx="\d+" cy=")\d+(")/, `$1${cy}$2`).replace(/(<a:ext cx="\d+" cy=")\d+(")/, `$1${cy}$2`);
      }
    }
    return out;
  };
  const ctx = { range, site, swapPicture };
  let body = m.blocks.map((b) => blockXml(tpl, b, ctx)).join('');
  // Every drawing has its own number.
  let id = 1000;
  body = body.replace(/(<wp:docPr\s+id=")\d+(")/g, (_, a, b) => `${a}${id++}${b}`);
  const end = tpl.elements.find((e) => e.kind === 'end')?.xml || '';
  const xml = tpl.xml.slice(0, tpl.bodyStart) + body + end + tpl.xml.slice(tpl.bodyEnd);
  // Word brings the table of contents up to date when it opens the document.
  const settings = await tpl.read('word/settings.xml');
  const settingsNew = /<w:updateFields/.test(settings) ? settings : settings.replace(/<w:compat>|<w:compat\s/, (s) => `<w:updateFields w:val="true"/>${s}`);
  const files = [];
  for (const a of add) {
    const res = await fetch(`/api/condor-sites/document/media?id=${encodeURIComponent(a.id)}`, { credentials: 'include' });
    if (!res.ok) throw new Error('A picture in the document couldn\'t be fetched from the hub.');
    files.push({ name: a.name, data: new Uint8Array(await res.arrayBuffer()) });
  }
  return rebuild(tpl.bytes, tpl.zip, new Map([['word/document.xml', enc.encode(xml)], ['word/settings.xml', enc.encode(settingsNew)], ['word/_rels/document.xml.rels', enc.encode(relsXml)]]), files);
}

export const fileName = (site) => `Condor_Products_${String(site?.name || 'Customer').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}.docx`;

// A customer's Condor Products document, as the Condor team keep it.
export async function productsDocument(site, api) {
  const doc = api ? await currentModel(api) : { model: null, media: [] };
  return build({ model: doc.model, media: doc.media || [], site });
}

// For the hub's own checks.
export const _test = { toMarkup, setMarkup, toRuns, setRuns, runsFromMarkup, split, describe, tableGrid, tableWith, ecosystemTable };
