// The Order Acknowledgement for an accepted service contract, laid out as the controlled templates:
// MD11 for Promtek Limited (UK) and MD12 for Promtek Africa (SA).
import { Pdf, A4, wrap, widthOf } from './pdf.js';
import { UK_BANNER, SA_BANNER } from './oa-banners.js';

const INK = [0.13, 0.16, 0.2];
const MUTED = [0.35, 0.38, 0.42];
const LINE = [0.8, 0.82, 0.85];
const HEAD = [0.95, 0.955, 0.96];
const RED = [0.85, 0.1, 0.1];
const WHITE = [1, 1, 1];

export const COMPANIES = {
  uk: {
    banner: UK_BANNER, name: 'Promtek Limited', address: ['Fisher Street', 'Brindley Ford', 'Stoke on Trent', 'ST8 7QJ'], document: 'MD11/V1/15.01.26',
    closing: ['Thank you, your order has been received,'],
    footer: [['promtek.com', 'Registered in England & Wales Company Registration No: 2275192 VAT Number GB 290012302'],
      ['01782 375600', 'Registered Office Fisher Street, Brindley Ford, Stoke-on-Trent, Staffordshire, ST8 7QJ, United Kingdom']],
    symbol: '£',
  },
  sa: {
    banner: SA_BANNER, name: 'Promtek Africa (Pty) Ltd', address: ['Bauhinia Street,', 'Riversdale,', 'Western Cape,', '6670'], document: 'MD12/V1/15.01.26',
    closing: ['Thank you, your order has been received, our engineers are working tirelessly to try and get this with', 'you as soon as possible.'],
    footer: [['www.promtek.co.za', 'Registered in the Republic of South Africa Company Registration 2017/175423/07 VAT Registration 4080277843'],
      ['+27 (087) 550 9066', 'Registered Office 29 Bauhinia Street, Riversdale, Western Cape 6670, Republic of South Africa']],
    symbol: 'R ',
  },
};
// Asked for on every service contract's acknowledgement.
const NOTE = ['Please note that this document serves as an acknowledgement of your request and specifications.',
  'To ensure your project stays on schedule, hardware procurement will begin as soon as the deposit payment',
  'is received. We kindly advise that lead times will be calculated from the date the payment clears'];

const longDate = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '');
export const money = (v, symbol) => `${symbol}${Number(v || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// oa: { country, date, jiraKey, customer, salesContact, contact, address, phone, email, po, quoteNumber,
//       description, total, terms: [lines], invoices: [{ summary, due, amount }], signature }
export async function orderAcknowledgement(oa) {
  const co = COMPANIES[oa.country === 'sa' ? 'sa' : 'uk'];
  const doc = new Pdf({ title: `${oa.quoteNumber || oa.jiraKey} Order Acknowledgement`, margin: 42 });
  doc.addJpeg('Banner', co.banner);
  const M = doc.margin, W = doc.contentWidth, H = A4.height;
  const bannerH = (A4.width * co.banner.height) / co.banner.width;

  const banner = () => {
    doc.image('Banner', 0, H - bannerH, A4.width, bannerH);
    doc.text('Order Acknowledgement', A4.width * 0.225, H - bannerH / 2 - 6, { size: 19, bold: true, colour: WHITE });
  };
  banner();

  // Date and order number.
  let y = H - bannerH - 30;
  doc.text(longDate(oa.date), M, y, { size: 12, bold: true, colour: INK });
  doc.text('Promtek\'s Order Number:', M, y, { size: 12, bold: true, colour: INK, align: 'right', width: W });
  doc.text(oa.jiraKey || '', M, y - 16, { size: 12, bold: true, colour: INK, align: 'right', width: W });
  y -= 42;

  // Two columns of details, each a label and a value with a rule beneath.
  const colW = (W - 24) / 2;
  const column = (x, rows, top) => {
    let cy = top;
    for (const [label, value, bold] of rows) {
      const lines = String(value || '').split('\n').flatMap((l) => wrap(l, 8.5, colW - 88, bold)).filter((l, i, a) => l || a.length === 1);
      const labelLines = wrap(label, 8, 70);
      const h = Math.max(lines.length, labelLines.length) * 11 + 9;
      labelLines.forEach((l, i) => doc.text(l, x + 2, cy - 11 - i * 11, { size: 8, colour: MUTED }));
      lines.forEach((l, i) => doc.text(l, x + 88, cy - 11 - i * 11, { size: 8.5, bold, colour: INK }));
      cy -= h;
      doc.line(x, cy, x + colW, cy, { colour: LINE, lineWidth: 0.5 });
    }
    return cy;
  };
  doc.line(M, y, M + colW, y, { colour: LINE, lineWidth: 0.5 });
  doc.line(M + colW + 24, y, M + W, y, { colour: LINE, lineWidth: 0.5 });
  const leftEnd = column(M, [['Supplier:', co.name, true], ['Sales Contact:', oa.salesContact, true], ['Supplier address:', co.address.join('\n'), true]], y);
  const rightTop = column(M + colW + 24, [['Customer Name:', oa.customer, true], ['Customer Contact:', oa.contact, true], ['Delivery Address:', oa.address, true]], y);
  const rightEnd = column(M + colW + 24, [['Phone:', oa.phone, true], ['Email:', oa.email, true], ['PO Number:', oa.po, true]], rightTop - 12);
  y = Math.min(leftEnd, rightEnd) - 30;

  // The quote line.
  const c1 = 70, c3 = 120, c2 = W - c1 - c3;
  doc.rect(M, y - 22, W, 22, { fill: HEAD });
  doc.text('Quote number', M + 6, y - 14, { size: 8.5, bold: true, colour: INK });
  doc.text('Description', M + c1 + 6, y - 14, { size: 8.5, bold: true, colour: INK });
  doc.text('Total', M + c1 + c2 + 6, y - 14, { size: 8.5, bold: true, colour: INK });
  const desc = wrap(oa.description || '', 8.5, c2 - 12);
  const qn = wrap(oa.quoteNumber || '', 8.5, c1 - 10, true);
  const rowH = Math.max(desc.length, qn.length) * 11 + 12;
  qn.forEach((l, i) => doc.text(l, M + 6, y - 34 - i * 11, { size: 8.5, bold: true, colour: INK }));
  desc.forEach((l, i) => doc.text(l, M + c1 + 6, y - 34 - i * 11, { size: 8.5, colour: INK }));
  doc.text(money(oa.total, co.symbol), M, y - 34, { size: 8.5, colour: INK, align: 'right', width: W - 6 });
  [M + c1, M + c1 + c2].forEach((x) => doc.line(x, y, x, y - 22 - rowH, { colour: LINE, lineWidth: 0.5 }));
  doc.line(M, y - 22 - rowH, M + W, y - 22 - rowH, { colour: LINE, lineWidth: 0.5 });
  y -= 22 + rowH + 28;

  // Invoice terms.
  doc.rect(M, y - 20, W, 20, { fill: HEAD });
  doc.text('Invoice Terms are as follows:', M + 6, y - 13, { size: 8.5, bold: true, colour: INK });
  y -= 20;
  const termLines = [...(oa.terms || []), ...(oa.invoices || []).map((i) => `${i.summary}: ${longDate(i.due)}${i.amount != null ? `  -  ${money(i.amount, co.symbol)}` : ''}`)];
  for (const t of termLines) {
    if (y - 18 < 70) { doc.newPage(); y = H - 60; }
    doc.text(t, M + 6, y - 13, { size: 8.5, colour: INK });
    y -= 18;
    doc.line(M, y, M + W, y, { colour: LINE, lineWidth: 0.5 });
  }

  // Closing, the contract note, and the signature.
  const closing = co.closing.length + NOTE.length;
  if (y - (closing * 12 + 120) < 70) { doc.newPage(); y = H - 60; } else y -= 26;
  co.closing.forEach((l) => { doc.text(l, M, y, { size: 8.5, bold: true, colour: INK }); y -= 12; });
  NOTE.forEach((l) => { doc.text(l, M, y, { size: 8.5, bold: true, italic: true, colour: INK }); y -= 12; });
  y -= 22;
  doc.text(oa.signature || '', M, y, { size: 11, colour: INK });
  doc.line(M, y - 4, M + 230, y - 4, { colour: MUTED, lineWidth: 0.5 });
  doc.text('Signature', M, y - 13, { size: 6.5, colour: MUTED });
  y -= 34;
  doc.text(longDate(oa.date), M, y, { size: 11, colour: INK });
  doc.line(M, y - 4, M + 230, y - 4, { colour: MUTED, lineWidth: 0.5 });
  doc.text('Date', M, y - 13, { size: 6.5, colour: MUTED });
  doc.text(`Controlled Document ${co.document}`, M, y - 30, { size: 9, bold: true, colour: RED });

  // Footer on every page, with its page number.
  const pages = doc.pages.length;
  doc.pages.forEach((ops, i) => {
    doc.ops = ops;
    co.footer.forEach(([a, b], r) => {
      doc.text(a, M, 30 - r * 9, { size: 6.5, bold: true, colour: INK });
      doc.text(b, M + 80, 30 - r * 9, { size: 6.5, colour: INK });
    });
    doc.text('Page', M, 30, { size: 6.5, colour: INK, align: 'right', width: W });
    doc.text(`${i + 1} of ${pages}`, M, 21, { size: 6.5, colour: INK, align: 'right', width: W });
  });
  return doc.toBytes();
}

// Splits a total across invoices to the penny, any remainder on the last.
export function split(total, count) {
  const each = Math.floor((Number(total || 0) * 100) / count) / 100;
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? Math.round((Number(total || 0) - each * (count - 1)) * 100) / 100 : each));
}
export { widthOf };
