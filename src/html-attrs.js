// Rich text for ScalePad when it turns inline styles away: the same look as plain HTML attributes.

// The same rich text with its inline styles turned into plain HTML attributes (table borders and padding,
// cell shading and alignment, heading colours, picture width), for when ScalePad turns styled HTML away.
export function asAttributes(html, keepPicture = true) {
  const styleOf = (attrs) => { const m = /\sstyle="([^"]*)"/i.exec(attrs); return m ? m[1] : ''; };
  const prop = (style, name) => { const m = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(style); return m ? m[1].trim() : ''; };
  const bare = (attrs) => attrs.replace(/\s(style|class|alt)="[^"]*"/gi, '');
  let h = String(html || '');
  h = keepPicture
    ? h.replace(/<img([^>]*?)\s*\/?>/gi, (_, a) => { const w = parseInt(prop(styleOf(a), 'width'), 10); return `<img${bare(a)}${w && !/\swidth="/i.test(a) ? ` width="${w}"` : ''}>`; })
    : h.replace(/<p>\s*<img[^>]*>\s*<\/p>/gi, '').replace(/<img[^>]*>/gi, '');
  h = h.replace(/<table([^>]*)>/gi, (_, a) => { const st = styleOf(a); return `<table${bare(a)}${/100%/.test(prop(st, 'width')) ? ' width="100%"' : ''} border="1" cellspacing="0" cellpadding="6" bordercolor="#dddddd">`; });
  h = h.replace(/<(t[hd])([^>]*)>/gi, (_, tag, a) => {
    const st = styleOf(a); const bg = prop(st, 'background(?:-color)?'); const al = prop(st, 'text-align'); const ht = parseInt(prop(st, 'height'), 10);
    return `<${tag}${bare(a)}${bg ? ` bgcolor="${bg}"` : ''}${al ? ` align="${al}"` : ''}${ht ? ` height="${ht}"` : ''}>`;
  });
  h = h.replace(/<(h[1-6])([^>]*)>([\s\S]*?)<\/\1>/gi, (_, tag, a, inner) => { const c = prop(styleOf(a), 'color'); return `<${tag}${bare(a)}>${c ? `<font color="${c}">${inner}</font>` : inner}</${tag}>`; });
  return h.replace(/\s(style|class)="[^"]*"/gi, '');
}
