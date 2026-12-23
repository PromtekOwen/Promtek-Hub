// The Business Case's formatting: bold, italic, underline, headings, bulleted and numbered lists.
// Kept as a small, safe set of HTML tags, turned into plain text for the rest of the hub and into
// Jira's own document format for the Quote's description. Quoter takes the HTML as it is.

const ALLOWED = new Set(['p', 'br', 'strong', 'em', 'u', 'ul', 'ol', 'li', 'h2', 'h3']);
const RENAME = { b: 'strong', i: 'em', div: 'p', h1: 'h2', h4: 'h3', h5: 'h3', h6: 'h3' };
const MAX = 40000;

const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const encode = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Only the allowed tags, with no attributes, properly closed. Anything else is dropped, keeping its text.
export function sanitize(html) {
  const src = String(html || '').slice(0, MAX * 2).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head|title)[\s\S]*?<\/\1\s*>/gi, '');
  const out = [];
  const open = [];
  const re = /<\s*(\/?)\s*([a-z][a-z0-9]*)[^>]*?(\/?)\s*>|([^<]+)|(<)/gi;
  let m;
  while ((m = re.exec(src))) {
    if (m[4] != null || m[5] != null) { out.push(encode(decode(m[4] ?? '<'))); continue; }
    let tag = m[2].toLowerCase();
    tag = RENAME[tag] || tag;
    if (!ALLOWED.has(tag)) continue;
    if (tag === 'br') { out.push('<br>'); continue; }
    if (m[1]) {
      const at = open.lastIndexOf(tag);
      if (at < 0) continue;
      while (open.length > at) out.push(`</${open.pop()}>`);
    } else {
      // A new block closes an open paragraph or heading rather than nesting inside it.
      if (['p', 'h2', 'h3', 'ul', 'ol'].includes(tag)) {
        while (open.length && ['p', 'h2', 'h3'].includes(open[open.length - 1])) out.push(`</${open.pop()}>`);
      }
      out.push(`<${tag}>`);
      open.push(tag);
    }
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join('').replace(/<(p|h2|h3|li|strong|em|u)>\s*<\/\1>/g, '').trim().slice(0, MAX);
}

export const looksLikeHtml = (s) => /<\s*(p|br|strong|b|em|i|u|ul|ol|li|h[1-6]|div)\b/i.test(String(s || ''));

// Plain text written in the hub before formatting existed: blank lines between paragraphs.
export function fromPlain(text) {
  return String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p>${encode(p).replace(/\n/g, '<br>')}</p>`).join('');
}

export const toHtml = (value) => (looksLikeHtml(value) ? sanitize(value) : fromPlain(value));

// Plain text, for search, prospects and anywhere formatting can't show.
export function toText(html) {
  const lists = String(html || '')
    .replace(/<ol>([\s\S]*?)<\/ol>/gi, (x, inner) => { let n = 0; return `\n${inner.replace(/<li>/gi, () => `${++n}. `)}\n`; })
    .replace(/<ul>([\s\S]*?)<\/ul>/gi, (x, inner) => `\n${inner.replace(/<li>/gi, '• ')}\n`);
  return decode(lists.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|h2|h3)>/gi, '\n\n').replace(/<\/li>/gi, '\n').replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Jira's document format, for the Quote's description.
export function toAdf(html) {
  const content = [];
  const markOf = { strong: { type: 'strong' }, em: { type: 'em' }, u: { type: 'underline' } };
  const inline = (s) => {
    const out = [];
    const stack = [];
    const re = /<(\/?)(strong|em|u|br)\s*\/?>|([^<]+)/gi;
    let m;
    while ((m = re.exec(s))) {
      if (m[3] != null) { const t = decode(m[3]); if (t) out.push({ type: 'text', text: t, ...(stack.length ? { marks: stack.map((x) => markOf[x]) } : {}) }); continue; }
      const tag = m[2].toLowerCase();
      if (tag === 'br') { out.push({ type: 'hardBreak' }); continue; }
      if (m[1]) { const at = stack.lastIndexOf(tag); if (at >= 0) stack.splice(at, 1); } else if (!stack.includes(tag)) stack.push(tag);
    }
    return out;
  };
  const blocks = /<(p|h2|h3)>([\s\S]*?)<\/\1>|<(ul|ol)>([\s\S]*?)<\/\3>/gi;
  let m;
  while ((m = blocks.exec(sanitize(html)))) {
    if (m[1]) {
      const kids = inline(m[2]);
      if (!kids.length) continue;
      content.push(m[1] === 'p' ? { type: 'paragraph', content: kids } : { type: 'heading', attrs: { level: m[1] === 'h2' ? 2 : 3 }, content: kids });
    } else {
      const items = [...m[4].matchAll(/<li>([\s\S]*?)<\/li>/gi)].map((li) => {
        const kids = inline(li[1]);
        return { type: 'listItem', content: [{ type: 'paragraph', content: kids.length ? kids : [{ type: 'text', text: ' ' }] }] };
      });
      if (items.length) content.push({ type: m[3] === 'ul' ? 'bulletList' : 'orderedList', content: items });
    }
  }
  return { type: 'doc', version: 1, content };
}

// A Business Case template pasted as plain text from Quoter: blank lines between paragraphs,
// lines of nothing but spaces only there for spacing (dropped, as paragraphs are spaced already),
// and a short line on its own at the top of a block, like "Price Summary", made a heading.
export function templateToHtml(text) {
  if (looksLikeHtml(text)) return String(text);
  return String(text || '').replace(/\r\n/g, '\n').split(/\n\s*\n/).map((b) => b.replace(/ /g, ' ').trim()).filter(Boolean).map((b) => {
    const lines = b.split('\n').map((l) => l.trim()).filter(Boolean);
    const head = lines.length > 1 && lines[0].length <= 60 && !/[.,:;!?]$/.test(lines[0]) && !/^dear\b/i.test(lines[0]);
    const rest = head ? lines.slice(1) : lines;
    return `${head ? `<h2>${encode(lines[0])}</h2>` : ''}${rest.length ? `<p>${rest.map(encode).join('<br>')}</p>` : ''}`;
  }).join('');
}

// ---------- richer text: the customer handover ----------
// Headings, bold, italic, underline, strike, colour and size, lists, links, tables and pictures held
// in the hub. Only these tags and attributes survive; everything else is dropped, keeping its text.
const RICH_TAGS = new Set(['p', 'br', 'strong', 'em', 'u', 's', 'ul', 'ol', 'li', 'h2', 'h3', 'h4', 'a', 'span', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'blockquote', 'hr', 'sub', 'sup']);
const RICH_RENAME = { b: 'strong', i: 'em', strike: 's', del: 's', div: 'p', h1: 'h2', h5: 'h4', h6: 'h4' };
const VOID = new Set(['br', 'img', 'hr']);
const COLOUR = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*[\d.]+\s*)?\))$/i;
const SIZE = /^(\d{1,2}(\.\d)?(px|pt|em|rem)|small|medium|large|x-large|xx-large|smaller|larger)$/i;
const ALIGN = /^(left|right|center|justify)$/i;

function attrsOf(raw) {
  const out = {};
  const re = /([a-z][a-z0-9-]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
  let m;
  while ((m = re.exec(raw || ''))) out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '');
  return out;
}
const attr = (k, v) => ` ${k}="${encode(String(v)).replace(/"/g, '&quot;')}"`;

function styleOf(raw, keep) {
  const parts = [];
  for (const piece of String(raw || '').split(';')) {
    const [k, ...rest] = piece.split(':');
    const key = String(k || '').trim().toLowerCase(); const v = rest.join(':').trim();
    if (!keep.includes(key) || !v) continue;
    if ((key === 'color' || key === 'background-color') && COLOUR.test(v)) parts.push(`${key}: ${v}`);
    else if (key === 'font-size' && SIZE.test(v)) parts.push(`${key}: ${v}`);
    else if (key === 'text-align' && ALIGN.test(v)) parts.push(`${key}: ${v.toLowerCase()}`);
    else if (key === 'width' && /^\d{1,4}(px|%)$/.test(v)) parts.push(`${key}: ${v}`);
  }
  return parts.join('; ');
}

export function sanitizeRich(html, { imageOk = () => false, max = 200000 } = {}) {
  const src = String(html || '').slice(0, max * 2).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head|title|template|svg|math)[\s\S]*?<\/\1\s*>/gi, '');
  const out = []; const open = [];
  const re = /<\s*(\/?)\s*([a-z][a-z0-9]*)([^>]*?)(\/?)\s*>|([^<]+)|(<)/gi;
  let m;
  while ((m = re.exec(src))) {
    if (m[5] != null || m[6] != null) { out.push(encode(decode(m[5] ?? '<'))); continue; }
    let tag = m[2].toLowerCase();
    tag = RICH_RENAME[tag] || tag;
    if (tag === 'font') tag = 'span';
    if (!RICH_TAGS.has(tag)) continue;
    if (m[1]) {
      if (VOID.has(tag)) continue;
      const at = tag === 'span' ? Math.max(open.lastIndexOf('span'), open.lastIndexOf('__skip')) : open.lastIndexOf(tag);
      if (at < 0) continue;
      while (open.length > at) { const t = open.pop(); if (t !== '__skip') out.push(`</${t}>`); }
      continue;
    }
    const a = attrsOf(m[3]);
    let extra = '';
    if (tag === 'a') {
      const href = String(a.href || '').trim();
      if (!/^(https?:|mailto:|tel:)/i.test(href)) continue;
      extra = `${attr('href', href)} target="_blank" rel="noopener noreferrer"`;
    } else if (tag === 'img') {
      const s = String(a.src || '').trim();
      if (!imageOk(s)) continue;
      const w = /^\d{1,4}$/.test(a.width || '') ? attr('width', a.width) : '';
      const st = styleOf(a.style, ['width']);
      out.push(`<img${attr('src', s)}${a.alt ? attr('alt', a.alt.slice(0, 200)) : ' alt=""'}${w}${st ? attr('style', st) : ''}>`);
      continue;
    } else if (tag === 'td' || tag === 'th') {
      for (const k of ['colspan', 'rowspan']) if (/^\d{1,2}$/.test(a[k] || '')) extra += attr(k, a[k]);
      const st = styleOf(a.style, ['background-color', 'text-align', 'width']);
      if (st) extra += attr('style', st);
    } else if (tag === 'span') {
      let st = styleOf(a.style, ['color', 'background-color', 'font-size']);
      if (m[2].toLowerCase() === 'font') {
        const bits = [];
        if (a.color && COLOUR.test(a.color)) bits.push(`color: ${a.color}`);
        const sz = { 1: 'x-small', 2: 'small', 3: 'medium', 4: 'large', 5: 'x-large', 6: 'xx-large', 7: 'xx-large' }[a.size];
        if (sz) bits.push(`font-size: ${sz}`);
        st = [st, ...bits].filter(Boolean).join('; ');
      }
      if (!st) { open.push('__skip'); continue; }
      extra = attr('style', st);
    } else if (['strong', 'em', 'u', 's', 'sub', 'sup'].includes(tag)) {
      const st = styleOf(a.style, ['color', 'background-color', 'font-size']);
      if (st) extra = attr('style', st);
    } else if (['p', 'h2', 'h3', 'h4', 'li'].includes(tag)) {
      const st = styleOf(a.style, ['text-align']);
      if (st) extra = attr('style', st);
    }
    if (VOID.has(tag)) { out.push(`<${tag}>`); continue; }
    if (['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'table', 'blockquote'].includes(tag)) {
      while (open.length && ['p', 'h2', 'h3', 'h4', '__skip'].includes(open[open.length - 1])) { const t = open.pop(); if (t !== '__skip') out.push(`</${t}>`); }
    }
    out.push(`<${tag}${extra}>`);
    open.push(tag);
  }
  while (open.length) { const t = open.pop(); if (t !== '__skip') out.push(`</${t}>`); }
  // Closing tags for spans that kept no style ("__skip") have no opening tag: take them out again.
  let html2 = out.join('');
  html2 = balanceSpans(html2);
  return html2.replace(/<(p|h2|h3|h4|strong|em|u|s|span)(\s[^>]*)?>\s*<\/\1>/g, '').trim().slice(0, max);
}

// Drops </span> tags with no open <span> before them.
function balanceSpans(html) {
  let depth = 0;
  return html.replace(/<span\b[^>]*>|<\/span>/g, (t) => {
    if (t.startsWith('</')) { if (!depth) return ''; depth--; return t; }
    depth++; return t;
  });
}
