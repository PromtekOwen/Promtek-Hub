// Writes an Excel file (.xlsx) in the browser: sheets of numbers, text, money,
// percentages and dates, with fills, fonts and borders, drop-down lists, links,
// highlighting rules, frozen rows and columns and filters. An .xlsx is a ZIP of
// XML files; this one is stored without compression, which Excel and Google
// Sheets both open.

const enc = new TextEncoder();
const escXml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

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

function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const u16 = (v) => [v & 0xFF, (v >>> 8) & 0xFF];
  const u32 = (v) => [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const head = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21),
      ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)]);
    parts.push(head, name, data);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21),
      ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(0), ...u32(offset)]), name);
    offset += head.length + name.length + data.length;
  }
  const size = central.reduce((t, p) => t + p.length, 0);
  const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(size), ...u32(offset), ...u16(0)]);
  return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const colName = (i) => { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
const serial = (iso) => { const ms = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`); return Number.isNaN(ms) ? null : ms / 86_400_000 + 25569; };
export { colName };

// Number formats by name; anything else is taken as a format code.
const FORMATS = {
  money: '_([$£-809]* #,##0.00_);_([$£-809]* \\(#,##0.00\\);_([$£-809]* "-"??_);_(@_)',
  pct: '0.00%', pct0: '0%', date: 'dd/mm/yyyy', int: '0', number: '#,##0.00',
};
// The old style names, as style objects.
const NAMED = {
  text: {}, bold: { bold: true }, money: { fmt: '#,##0.00' }, pct: { fmt: 'pct0' }, date: { fmt: 'date' },
  boldMoney: { bold: true, fmt: '#,##0.00' }, boldPct: { bold: true, fmt: 'pct0' }, int: { fmt: 'int' }, boldInt: { bold: true, fmt: 'int' },
};

// The fonts, fills, borders and formats used, each kept once, and the cell styles made of them.
function registry() {
  const fonts = ['<font><sz val="11"/><name val="Calibri"/></font>'];
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  const fmts = [];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const dxfs = [];
  const seen = new Map([['{}', 0]]);
  const add = (list, xml) => { const at = list.indexOf(xml); if (at >= 0) return at; list.push(xml); return list.length - 1; };
  const fontXml = (st) => `<font>${st.bold ? '<b/>' : ''}${st.italic ? '<i/>' : ''}${st.underline ? '<u/>' : ''}<sz val="${st.size || 11}"/>${st.color ? `<color rgb="FF${st.color}"/>` : ''}<name val="${escXml(st.font || 'Calibri')}"/></font>`;
  const fillXml = (rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor rgb="FF${rgb}"/></patternFill></fill>`;
  const borderXml = (b, rgb = '000000') => {
    const side = (on) => (on ? ` style="thin"><color rgb="FF${rgb}"/></` : '/><');
    const all = b === 'all' || b === true;
    const has = (k) => all || (Array.isArray(b) ? b.includes(k) : b === k);
    return `<border><left${side(has('left'))}left><right${side(has('right'))}right><top${side(has('top'))}top><bottom${side(has('bottom'))}bottom><diagonal/></border>`.replace(/<(\w+)\/><\1>/g, '<$1/>');
  };
  const fmtId = (f) => {
    if (!f) return 0;
    const code = FORMATS[f] || f;
    if (code === '0') return 1;
    const at = fmts.indexOf(code);
    if (at >= 0) return 164 + at;
    fmts.push(code);
    return 164 + fmts.length - 1;
  };
  return {
    style(st) {
      if (!st) return 0;
      if (typeof st === 'string') st = NAMED[st] || {};
      const key = JSON.stringify(st);
      if (seen.has(key)) return seen.get(key);
      const fontId = st.bold || st.italic || st.underline || st.color || st.size || st.font ? add(fonts, fontXml(st)) : 0;
      const fillId = st.fill ? add(fills, fillXml(st.fill)) : 0;
      const borderId = st.border ? add(borders, borderXml(st.border, st.borderColor)) : 0;
      const numFmtId = fmtId(st.fmt);
      const align = st.align || st.wrap || st.valign ? `<alignment${st.align ? ` horizontal="${st.align}"` : ''}${st.valign ? ` vertical="${st.valign}"` : ''}${st.wrap ? ' wrapText="1"' : ''}/>` : '';
      xfs.push(`<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ''}${fontId ? ' applyFont="1"' : ''}${fillId ? ' applyFill="1"' : ''}${borderId ? ' applyBorder="1"' : ''}${align ? ' applyAlignment="1">' + align + '</xf>' : '/>'}`);
      seen.set(key, xfs.length - 1);
      return xfs.length - 1;
    },
    dxf({ fill, color, bold }) {
      dxfs.push(`<dxf>${color || bold ? `<font>${bold ? '<b/>' : ''}${color ? `<color rgb="FF${color}"/>` : ''}</font>` : ''}${fill ? `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor rgb="FF${fill}"/></patternFill></fill>` : ''}</dxf>`);
      return dxfs.length - 1;
    },
    xml() {
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${fmts.length ? `<numFmts count="${fmts.length}">${fmts.map((c, i) => `<numFmt numFmtId="${164 + i}" formatCode="${escXml(c)}"/>`).join('')}</numFmts>` : ''}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="${dxfs.length}">${dxfs.join('')}</dxfs></styleSheet>`;
    },
  };
}

function cellXml(ref, cell, reg, base) {
  const c = cell !== null && typeof cell === 'object' ? cell : { v: cell };
  const st = c.s === undefined ? base : typeof c.s === 'string' && NAMED[c.s] ? { ...base, ...NAMED[c.s] } : base ? { ...base, ...c.s } : c.s;
  const style = reg.style(st && Object.keys(st).length ? st : null);
  const sAttr = style ? ` s="${style}"` : '';
  let v = c.v;
  if ((c.s === 'date' || st?.fmt === 'date') && typeof v === 'string') v = serial(v);
  const empty = v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v));
  if (empty) return style ? `<c r="${ref}"${sAttr}/>` : '';
  if (typeof v === 'number') return `<c r="${ref}"${sAttr}><v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}" t="b"${sAttr}><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}" t="inlineStr"${sAttr}><is><t xml:space="preserve">${escXml(v)}</t></is></c>`;
}

// A bar chart (clustered columns) for a sheet: { title, cats: 'Sheet!$B$2:$B$5', vals: [{ name, ref, color }], from: [col, row], to: [col, row] } (0-based cells).
function chartXml(c) {
  const ser = (c.vals || []).map((v, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${escXml(v.name || '')}</c:v></c:tx><c:spPr><a:solidFill><a:srgbClr val="${v.color || '2D618B'}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/><c:cat><c:strRef><c:f>${escXml(c.cats)}</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>${escXml(v.ref)}</c:f></c:numRef></c:val></c:ser>`).join('');
  const txt = (sz, bold) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}"${bold ? ' b="1"' : ''}><a:solidFill><a:srgbClr val="595959"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-GB"/></a:p></c:txPr>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:roundedCorners val="0"/><c:chart>${c.title ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200" b="1"/></a:pPr><a:r><a:rPr lang="en-GB" sz="1200" b="1"><a:solidFill><a:srgbClr val="1E395F"/></a:solidFill></a:rPr><a:t>${escXml(c.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` : ''}<c:autoTitleDeleted val="${c.title ? 0 : 1}"/><c:plotArea><c:layout/><c:barChart><c:barDir val="${c.horizontal ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${ser}${c.labels === false ? '' : `<c:dLbls><c:numFmt formatCode="${escXml(c.labelFmt || '0')}" sourceLinked="0"/><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`}<c:gapWidth val="80"/><c:axId val="1001"/><c:axId val="1002"/></c:barChart><c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="${c.horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${c.horizontal ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:ln></c:spPr>${txt(900)}<c:crossAx val="1002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx><c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${c.horizontal ? 'b' : 'l'}"/><c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="E5E5E5"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>${c.axisTitle ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-GB" sz="900"/><a:t>${escXml(c.axisTitle)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` : ''}<c:numFmt formatCode="${escXml(c.axisFmt || 'General')}" sourceLinked="0"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txt(900)}<c:crossAx val="1001"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx></c:plotArea>${(c.vals || []).length > 1 ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/>${txt(900)}</c:legend>` : ''}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr></c:chartSpace>`;
}
function drawingXml(charts, firstNo) {
  const anchor = (c, i) => `<xdr:twoCellAnchor><xdr:from><xdr:col>${c.from[0]}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${c.from[1]}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c.to[0]}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${c.to[1]}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
  return {
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${charts.map(anchor).join('')}</xdr:wsDr>`,
    rels: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${charts.map((c, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${firstNo + i}.xml"/>`).join('')}</Relationships>`,
  };
}

// sheet: { name, rows: [[cell]], widths: [number], freeze: true | { rows, cols }, rowStyle: (r) => style for every cell in the row,
//   fit: true (prints landscape, one page wide), merges: ['B1:K1'], charts: [chart] (see chartXml), cols: how many columns rowStyle covers, validations: [{ ref, list }], highlight: [{ ref, equals, fill, color }], filter: 'A1:U40' }
// A cell is a value, or { v, s, link } with s a style ({ bold, italic, color, fill, fmt, border, align, wrap, size }) or one of the old names.
function sheetXml(sheet, reg) {
  const widths = sheet.widths || [];
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const links = [];
  const span = sheet.cols || 0;
  const rows = (sheet.rows || []).map((row, r) => {
    const base = sheet.rowStyle ? sheet.rowStyle(r, row) : null;
    const n = Math.max((row || []).length, base ? span : 0);
    let cells = '';
    for (let c = 0; c < n; c++) {
      const cell = (row || [])[c];
      const ref = `${colName(c)}${r + 1}`;
      if (cell && typeof cell === 'object' && cell.link) links.push({ ref, url: cell.link });
      cells += cellXml(ref, cell ?? null, reg, base);
    }
    const height = sheet.heights?.[r] ? ` ht="${sheet.heights[r]}" customHeight="1"` : '';
    return cells || height ? `<row r="${r + 1}"${height}>${cells}</row>` : '';
  }).join('');
  const fz = sheet.freeze === true ? { rows: 1, cols: 0 } : sheet.freeze || null;
  const top = fz ? `${colName(fz.cols || 0)}${(fz.rows || 0) + 1}` : '';
  const pane = fz ? `<pane${fz.cols ? ` xSplit="${fz.cols}"` : ''}${fz.rows ? ` ySplit="${fz.rows}"` : ''} topLeftCell="${top}" activePane="${fz.cols && fz.rows ? 'bottomRight' : fz.cols ? 'topRight' : 'bottomLeft'}" state="frozen"/>` : '';
  const views = `<sheetViews><sheetView workbookViewId="0"${sheet.selected ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews>`;
  const filter = sheet.filter ? `<autoFilter ref="${sheet.filter}"/>` : '';
  const highlight = (sheet.highlight || []).map((h, i) => `<conditionalFormatting sqref="${h.ref}"><cfRule type="cellIs" dxfId="${reg.dxf(h)}" priority="${i + 1}" operator="equal"><formula>"${escXml(String(h.equals).replace(/"/g, '""'))}"</formula></cfRule></conditionalFormatting>`).join('');
  const lists = (sheet.validations || []).filter((v) => v.list?.length);
  // A list in the rule itself is limited to 255 characters; a longer one goes on a hidden column of the sheet instead.
  const validations = lists.length ? `<dataValidations count="${lists.length}">${lists.map((v) => `<dataValidation type="list" allowBlank="1" showErrorMessage="0" sqref="${v.ref}"><formula1>${v.source ? escXml(v.source) : `"${escXml(v.list.map((x) => String(x).replace(/[",]/g, ' ')).join(','))}"`}</formula1></dataValidation>`).join('')}</dataValidations>` : '';
  const merges = sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
  const drawing = sheet.charts?.length ? `<drawing r:id="rId${links.length + 1}"/>` : '';
  const hyper = links.length ? `<hyperlinks>${links.map((l, i) => `<hyperlink ref="${l.ref}" r:id="rId${i + 1}"/>`).join('')}</hyperlinks>` : '';
  return {
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${sheet.fit ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : ''}${views}<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rows}</sheetData>${filter}${merges}${highlight}${validations}${hyper}${sheet.fit ? '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' : ''}${drawing}</worksheet>`,
    rels: links.length || drawing ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${links.map((l, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escXml(l.url)}" TargetMode="External"/>`).join('')}${drawing ? `<Relationship Id="rId${links.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${sheet.drawingNo}.xml"/>` : ''}</Relationships>` : null,
  };
}

export function writeBook(sheets) {
  const safe = sheets.map((s, i) => ({ ...s, name: String(s.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) }));
  const reg = registry();
  let drawingNo = 0, chartNo = 0;
  const drawings = [];
  for (const s of safe) if (s.charts?.length) { s.drawingNo = ++drawingNo; drawings.push({ no: drawingNo, ...drawingXml(s.charts, chartNo + 1), charts: s.charts.map((c) => ({ no: ++chartNo, xml: chartXml(c) })) }); }
  const built = safe.map((s) => sheetXml(s, reg));
  const filters = safe.map((s, i) => (s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${escXml(s.name.replace(/'/g, "''"))}'!${s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>` : '')).join('');
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${safe.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}${drawings.map((d) => `<Override PartName="/xl/drawings/drawing${d.no}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>${d.charts.map((c) => `<Override PartName="/xl/charts/chart${c.no}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join('')}`).join('')}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${safe.map((s, i) => `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${filters ? `<definedNames>${filters}</definedNames>` : ''}</workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${safe.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${safe.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    ...built.flatMap((b, i) => [{ name: `xl/worksheets/sheet${i + 1}.xml`, data: b.xml }, ...(b.rels ? [{ name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`, data: b.rels }] : [])]),
    ...drawings.flatMap((d) => [{ name: `xl/drawings/drawing${d.no}.xml`, data: d.xml }, { name: `xl/drawings/_rels/drawing${d.no}.xml.rels`, data: d.rels }, ...d.charts.map((c) => ({ name: `xl/charts/chart${c.no}.xml`, data: c.xml }))]),
    { name: 'xl/styles.xml', data: reg.xml() },
  ];
  return zip(files);
}
