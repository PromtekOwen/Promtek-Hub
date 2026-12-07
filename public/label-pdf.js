// Stock labels as a PDF: one page a label, at the labels' size (the workshop's WAGO printer: 44 mm across
// the roll, 97 mm long, so the label reads along its length and the page is turned to feed narrow side first), with its Code 128 barcode drawn as bars, so it prints
// at the right size on a label printer from any PDF reader, or can be sent to someone else to print.

const MM = 72 / 25.4;
// The label's own shape, read along its longer side.
let W = 97 * MM;
let H = 44 * MM;

// Code 128 (set B) bar widths for each symbol, then the stop pattern.
const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];

// The bars of a Code 128 barcode as [start, width] in modules, and the whole width with a quiet zone of 10 each side.
export function code128Bars(text) {
  const s = String(text).replace(/[^\x20-\x7E]/g, '');
  const codes = [104, ...[...s].map((ch) => ch.charCodeAt(0) - 32)];
  const check = codes.reduce((sum, c, i) => sum + c * (i || 1), 0) % 103;
  const pattern = [...codes, check, 106].map((c) => C128[c]).join('');
  let x = 10;
  const bars = [];
  [...pattern].forEach((w, i) => { const n = Number(w); if (i % 2 === 0) bars.push([x, n]); x += n; });
  return { bars, width: x + 10 };
}

// Helvetica's character widths (thousandths of the font size) for printable ASCII, to wrap and trim text.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HELVB = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
const widthOf = (text, size, bold) => [...text].reduce((t, ch) => t + ((bold ? HELVB : HELV)[ch.charCodeAt(0) - 32] ?? 556), 0) * size / 1000;

// Text as the PDF's WinAnsi bytes: £, · and dashes kept, anything else outside it shown as ?.
const WIN = { '£': 0xA3, '·': 0xB7, '–': 0x96, '—': 0x97, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '…': 0x85, '°': 0xB0, 'µ': 0xB5, '×': 0xD7, '±': 0xB1, 'é': 0xE9, 'è': 0xE8, 'ü': 0xFC, 'ö': 0xF6, 'ä': 0xE4 };
const winText = (s) => [...String(s ?? '')].map((ch) => (ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) < 127 ? ch : WIN[ch] ? String.fromCharCode(WIN[ch]) : '?')).join('');
const pdfStr = (s) => `(${winText(s).replace(/[\\()]/g, (m) => `\\${m}`)})`;
// Widths for the WinAnsi extras count as an average letter.
const measure = (s, size, bold) => widthOf([...winText(s)].map((c) => (c.charCodeAt(0) > 126 ? 'n' : c)).join(''), size, bold);

// Cut to fit a width, with an ellipsis if anything was cut.
function fit(text, size, bold, max) {
  if (measure(text, size, bold) <= max) return text;
  let t = text;
  while (t.length && measure(`${t}…`, size, bold) > max) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

// Up to two lines, broken between words, the second cut to fit.
function twoLines(text, size, bold, max) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  let first = '';
  while (words.length && measure(first ? `${first} ${words[0]}` : words[0], size, bold) <= max) first = first ? `${first} ${words.shift()}` : words.shift();
  if (!first && words.length) return [fit(words.join(' '), size, bold, max)];
  return words.length ? [first, fit(words.join(' '), size, bold, max)] : [first];
}

const n = (v) => Number(v.toFixed(2));

// Sizes in points: the title big enough to read from a step away, the code under the bars, a detail line at the foot.
let T = 14; let TL = 15.5; let C = 11; let D = 9;
// One label laid out in points, from the bottom left: its text and its bars.
function layout(label) {
  const padX = 3 * MM; const padY = 2.5 * MM;
  const inner = W - padX * 2;
  const texts = [];
  const text = (s, font, size, x, y, grey) => texts.push({ s, font, size, x, y, grey });
  // The title, at the top in bold, on up to two lines.
  const title = twoLines(label.title, T, true, inner);
  const first = H - padY - T * 0.75;
  title.forEach((line, i) => text(line, 'F2', T, padX, first - i * TL));
  // The detail line at the foot, and the code above it.
  const detail = (label.lines || []).filter(Boolean).join(' · ');
  const detailBase = padY + 1;
  const codeBase = detailBase + D + 5;
  // The barcode between them, as wide as the label allows and no taller than 18 mm.
  const { bars, width } = code128Bars(label.code);
  const module = inner / width;
  const barTop = first - (title.length - 1) * TL - T * 0.3 - 4;
  const barBottom = Math.max(codeBase + C, barTop - 18 * MM);
  const rects = bars.map(([x, w]) => [padX + x * module, barBottom, w * module, barTop - barBottom]);
  const code = String(label.code);
  text(code, 'F2', C, (W - measure(code, C, true)) / 2, codeBase);
  if (detail) text(fit(detail, D, false, inner), 'F1', D, padX, detailBase);
  // A test label's frame, 1 mm inside the edge, to show how the print sits on the label.
  if (label.frame) { const i = 1 * MM; const t = 0.35 * MM; rects.push([i, i, W - 2 * i, t], [i, H - i - t, W - 2 * i, t], [i, i, t, H - 2 * i], [W - i - t, i, t, H - 2 * i]); }
  return { texts, rects };
}

function pageContent(label) {
  const { texts, rects } = layout(label);
  const out = ['0 g'];
  for (const [x, y, w, h] of rects) out.push(`${n(x)} ${n(y)} ${n(w)} ${n(h)} re`);
  out.push('f');
  for (const t of texts) out.push(`${t.grey ? '0.2 g ' : ''}BT /${t.font} ${t.size} Tf ${n(t.x)} ${n(t.y)} Td ${pdfStr(t.s)} Tj ET`);
  return out.join('\n');
}

// Sets the label's size and the type in proportion to it; says whether the print is turned onto the page.
// Nudging the print to sit right on the label: right and down (mm, as the label reads) and its size (%).
let SHIFT = { x: 0, y: 0, k: 1 };
function sizeUp(size) {
  SHIFT = { x: (Number(size?.shiftX) || 0) * MM, y: (Number(size?.shiftY) || 0) * MM, k: (Number(size?.scale) || 100) / 100 };
  const across = Number(size?.across) || 44; const along = Number(size?.length) || 97;
  W = Math.max(across, along) * MM; H = Math.min(across, along) * MM;
  // Type in proportion to the label's height; 40 mm tall is the size it was drawn for.
  const k = Math.max(0.55, Math.min(1.6, H / (40 * MM)));
  T = Math.round(14 * k * 10) / 10; TL = Math.round(15.5 * k * 10) / 10; C = Math.round(11 * k * 10) / 10; D = Math.round(9 * k * 10) / 10;
  // Narrower across the roll than along it: the page is the label as it feeds, and the print is turned onto it.
  return { across, along, turned: across < along };
}

const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const FONTS = { F1: 'font-family="Helvetica, Arial, sans-serif"', F2: 'font-family="Helvetica, Arial, sans-serif" font-weight="700"', F3: 'font-family="Courier New, Courier, monospace"' };

// The labels as a web page to print, a page per label at the label's size: the same drawing as the PDF.
export function labelsHtml(labels, size = { across: 44, length: 97 }) {
  const { across, along, turned } = sizeUp(size);
  const pageWmm = turned ? across : along; const pageHmm = turned ? along : across;
  const pageW = turned ? H : W; const pageH = turned ? W : H;
  const pages = labels.map((label) => {
    const { texts, rects } = layout(label);
    const body = [
      `<path d="${rects.map(([x, y, w, h]) => `M${n(x)} ${n(H - y - h)}h${n(w)}v${n(h)}h${n(-w)}z`).join('')}" fill="#000"/>`,
      ...texts.map((t) => `<text x="${n(t.x)}" y="${n(H - t.y)}" font-size="${t.size}" ${FONTS[t.font]} fill="${t.grey ? '#333' : '#000'}">${xml(t.s)}</text>`),
    ].join('');
    const k = SHIFT.k;
    const adj = `<g transform="translate(${n(SHIFT.x + (W * (1 - k)) / 2)} ${n(SHIFT.y + (H * (1 - k)) / 2)}) scale(${k})">${body}</g>`;
    const g = turned ? `<g transform="translate(${n(H)} 0) rotate(90)">${adj}</g>` : adj;
    return `<div class="pg"><svg xmlns="http://www.w3.org/2000/svg" width="${pageWmm}mm" height="${pageHmm}mm" viewBox="0 0 ${n(pageW)} ${n(pageH)}">${g}</svg></div>`;
  });
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Labels</title><style>@page{size:${pageWmm}mm ${pageHmm}mm;margin:0}html,body{margin:0;padding:0}.pg{width:${pageWmm}mm;height:${pageHmm}mm;overflow:hidden;break-after:page;page-break-after:always}.pg:last-child{break-after:auto;page-break-after:auto}svg{display:block}</style></head><body>${pages.join('')}</body></html>`;
}

// The labels as a PDF file, at a size given as across the roll × along it (mm).
export function labelsPdf(labels, size = { across: 44, length: 97 }) {
  const { turned } = sizeUp(size);
  const pageW = turned ? H : W; const pageH = turned ? W : H;
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalog = add(null);
  const pagesId = add(null);
  const fonts = [add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'),
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>')];
  const kids = [];
  for (const l of labels) {
    const k = SHIFT.k;
    const adj = `q ${k} 0 0 ${k} ${n(SHIFT.x + (W * (1 - k)) / 2)} ${n(-SHIFT.y + (H * (1 - k)) / 2)} cm\n${pageContent(l)}\nQ`;
    const content = turned ? `q 0 -1 1 0 0 ${n(pageH)} cm\n${adj}\nQ` : adj;
    const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${n(pageW)} ${n(pageH)}] /Resources << /Font << /F1 ${fonts[0]} 0 R /F2 ${fonts[1]} 0 R /F3 ${fonts[2]} 0 R >> >> /Contents ${contentId} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R /ViewerPreferences << /PrintScaling /None >> >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Every character is a single byte (WinAnsi), so the file is the string's char codes.
  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xFF;
  return new Blob([bytes], { type: 'application/pdf' });
}
