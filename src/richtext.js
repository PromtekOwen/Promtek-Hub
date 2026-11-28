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
