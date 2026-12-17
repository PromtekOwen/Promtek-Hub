// Makes a customer's Condor Products document: the hub's copy of the document (condor/condor-products.docx),
// with the last column of its "Condor Ecosystem" table filled in for that customer. A .docx is a ZIP of
// XML files; everything in it is copied as it is apart from the document's text, so the pictures, fonts,
// headers and footers stay just as they are in Word.

import { ROWS, MARKS, columnFor } from './condor-products.js';

const TEMPLATE = '/condor/condor-products.docx';
let template = null;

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

// The entries of a ZIP, from its central directory.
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
    list.push({ name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + u16(bytes, at + 28))), central: bytes.slice(at, at + len), local: u32(bytes, at + 42) });
    at += len;
  }
  // Each entry's local part runs up to the next one (or the central directory), data descriptor and all.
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

// A ZIP the same as the old one, with some entries' contents replaced.
async function rebuild(bytes, { list, end }, replace) {
  const parts = [], central = [];
  let offset = 0;
  for (const e of list) {
    const cd = e.central.slice();
    if (replace.has(e.name)) {
      const plain = replace.get(e.name);
      let data = plain, method = 0;
      if (typeof CompressionStream === 'function') { data = await pipe(plain, new CompressionStream('deflate-raw')); method = 8; }
      const crc = crc32(plain);
      const name = bytes.subarray(e.local + 30, e.local + 30 + u16(bytes, e.local + 26));
      const head = new Uint8Array(30);
      put32(head, 0, 0x04034b50); put16(head, 4, 20); put16(head, 6, u16(bytes, e.local + 6) & 0x0800); put16(head, 8, method);
      put16(head, 10, u16(bytes, e.local + 10)); put16(head, 12, u16(bytes, e.local + 12));
      put32(head, 14, crc); put32(head, 18, data.length); put32(head, 22, plain.length); put16(head, 26, name.length); put16(head, 28, 0);
      put16(cd, 8, u16(cd, 8) & 0x0800); put16(cd, 10, method); put32(cd, 16, crc); put32(cd, 20, data.length); put32(cd, 24, plain.length);
      put32(cd, 42, offset);
      parts.push(head, name, data);
      offset += 30 + name.length + data.length;
    } else {
      const chunk = bytes.subarray(e.local, e.until);
      put32(cd, 42, offset);
      parts.push(chunk);
      offset += chunk.length;
    }
    central.push(cd);
  }
  const cdSize = central.reduce((t, c) => t + c.length, 0);
  const eocd = bytes.slice(end, end + 22);
  put32(eocd, 12, cdSize); put32(eocd, 16, offset); put16(eocd, 20, 0);
  return new Blob([...parts, ...central, eocd], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

const escXml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const textOf = (xml) => (xml.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

// One cell's text set, keeping its paragraph and the look of its first run.
function setCell(cell, text) {
  const p = cell.match(/<w:p[ >][\s\S]*?<\/w:p>/);
  if (!p) return cell;
  const run = p[0].match(/<w:r[ >][\s\S]*?<\/w:r>/);
  const rPr = run?.[0].match(/<w:rPr>[\s\S]*?<\/w:rPr>/)?.[0] || '';
  const bare = p[0].replace(/<w:r[ >][\s\S]*?<\/w:r>/g, '').replace(/<w:hyperlink[\s\S]*?<\/w:hyperlink>/g, '');
  const para = bare.replace(/<\/w:p>$/, `<w:r>${rPr}<w:t xml:space="preserve">${escXml(text)}</w:t></w:r></w:p>`);
  const head = cell.slice(0, p.index);
  return `${head}${para}</w:tc>`;
}

// The document's text with the customer's column filled in: their name at the top, then a mark on each row.
export function fillDocument(xml, site) {
  const at = xml.indexOf('SENSE dashboards');
  if (at < 0) throw new Error('The Condor Products document has no Condor Ecosystem table to fill in.');
  const start = xml.lastIndexOf('<w:tbl>', at), stop = xml.indexOf('</w:tbl>', at) + '</w:tbl>'.length;
  const table = xml.slice(start, stop);
  const col = columnFor(site);
  let filled = 0, rowNo = 0;
  const out = table.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (tr) => {
    const first = rowNo++ === 0;
    const cells = tr.match(/<w:tc>[\s\S]*?<\/w:tc>/g);
    if (!cells || cells.length < 2) return tr;
    const last = cells[cells.length - 1];
    const lastAt = tr.lastIndexOf(last);
    const label = textOf(cells[0]).toLowerCase();
    let text = null;
    if (first) text = site.short_name || site.name;
    else {
      const c = col.find((x) => label.startsWith(x.row.match) || label.replace(/^\W+/, '').startsWith(x.row.match));
      if (c) { text = c.row.users ? c.value : MARKS[c.value]; filled++; }
    }
    return text == null ? tr : tr.slice(0, lastAt) + setCell(last, text) + tr.slice(lastAt + last.length);
  });
  if (filled < ROWS.length - 2) throw new Error('The Condor Ecosystem table in the Condor Products document doesn\'t match the rows the hub knows.');
  return xml.slice(0, start) + out + xml.slice(stop);
}

export const fileName = (site) => `Condor_Products_${String(site.name || 'Customer').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}.docx`;

export async function productsDocument(site) {
  if (!template) {
    const res = await fetch(TEMPLATE, { cache: 'no-cache' });
    if (!res.ok) throw new Error('The hub couldn\'t fetch its copy of the Condor Products document.');
    template = new Uint8Array(await res.arrayBuffer());
  }
  const zip = entries(template);
  const doc = zip.list.find((e) => e.name === 'word/document.xml');
  if (!doc) throw new Error('The Condor Products document the hub has isn\'t a Word file.');
  const xml = new TextDecoder().decode(await readEntry(template, doc));
  const filled = new TextEncoder().encode(fillDocument(xml, site));
  return rebuild(template, zip, new Map([['word/document.xml', filled]]));
}
