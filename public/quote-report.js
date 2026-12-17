// The Quote status report as an Excel workbook, laid out like the sales team's own spreadsheet:
// the quote list, the customer conversion summary, the upcoming pipeline dashboard and the change
// log, then the hub's own insights. Values, not formulas, so it reads the same anywhere it's opened.

import { writeBook } from './xlsx-write.js';
import { BANDS, bandOf, typeOf, percentile, created, isWon } from './quote-likelihood.js';

const STATUS_NAMES = { draft: 'draft', pending: 'pending', accepted: 'accepted', ordered: 'ordered', won: 'won', fulfilled: 'fulfilled', lost: 'lost', expired: 'expired', declined: 'declined' };
const TEAM_NAMES = { projecting: 'Projecting', service: 'Service' };

// The spreadsheet's colours and fonts.
const NAVY = '405F90', INK = '181C1F', GREY = '74777E', CARD = 'F4F7FC', TOTAL = 'ECECF4', AMBER = 'FCE192', LINE = 'D5DBE5';
const DNAVY = '2D618B', DCARD = 'E8F1FF', DLABEL = '0B4973', DTITLE = '1E395F';

export function buildQuoteReport(x) {
  const cur = x.country === 'sa' ? 'R' : '£';
  const M = `"${cur}"#,##0`, M2 = `"${cur}"#,##0.00`;
  const dayOf = (d) => (d ? String(d).slice(0, 10) : null);
  const sum = (rs, f = (r) => r.one_time || 0) => rs.reduce((t, r) => t + f(r), 0);
  const avg = (xs) => { const v = xs.filter((n) => n != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const daysToWin = (r) => (r.won_date && created(r) ? Math.max(0, (Date.parse(r.won_date) - Date.parse(created(r))) / 86_400_000) : null);
  const winRate = (rs) => { const d = rs.filter((r) => isWon(r) || r.status === 'lost'); return d.length ? d.filter(isWon).length / d.length : null; };
  const expected = (rs) => rs.filter((r) => r.status === 'pending').reduce((t, r) => t + (r.one_time || 0) * x.chance(r), 0);
  const group = (rs, key) => { const m = new Map(); for (const r of rs) { const k = key(r) ?? ''; if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
  const monthText = (m) => (m ? new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '');
  const today = new Date().toISOString().slice(0, 10);
  const age = (r) => Math.max(0, Math.round((Date.parse(today) - Date.parse(created(r))) / 86_400_000));
  const rows = x.rows;
  const won = rows.filter(isWon), lost = rows.filter((r) => r.status === 'lost'), pend = rows.filter((r) => r.status === 'pending');
  const period = `${x.countryName} · quotes created: ${x.periodName}${x.owner ? ` · quoted by ${x.owner}` : ''}${x.team ? ` · ${TEAM_NAMES[x.team] || x.team}` : ''} · as of ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`;

  // ---------- Quotes (the spreadsheet's Sheet1) ----------
  const R = { font: 'Roboto', size: 10 };
  const A = { font: 'Arial', size: 10 };
  const head = (fill = NAVY, font = R) => ({ ...font, bold: true, color: 'FFFFFF', fill, align: 'center', valign: 'center', wrap: true, border: 'all', borderColor: LINE });
  const qCols = [
    ['Custom Quote Number', 20, (r) => x.number(r)],
    ['Quoted by', 16, (r) => r.owner_name],
    ['Customer', 34, (r) => r.customer],
    ['Created Date', 13, (r) => created(r) || null, 'date'],
    ['Quote Name', 50, (r) => r.name],
    ['Quoter Status', 11, (r) => STATUS_NAMES[r.status] || r.status],
    ['Won date', 12, (r) => dayOf(r.won_date), 'date'],
    ['One Time Total', 14, (r) => r.one_time, M2],
    ['Monthly Total', 13, (r) => r.monthly, M2],
    ['Confidence of order Acceptance %', 15, (r) => x.chance(r), '0.0%'],
    ['Expected order acceptance Month', 14, (r) => (r.expected_month ? monthText(r.expected_month) : null)],
    ['Milestone allocation eg 70/30 or 50/40/10', 14, (r) => r.milestones],
    ['Milestone 1 Expected Date', 13, (r) => r.milestone1],
    ['Milestone 2 Expected Date', 13, (r) => r.milestone2],
    ['Milestone 3 Expected Date', 13, (r) => r.milestone3],
    ['If lost - feedback from Customer', 30, (r) => r.lost_feedback],
    ['Comments', 40, (r) => r.comments],
    ['Quoter Stage', 16, (r) => r.stage],
    ['Team', 12, (r) => TEAM_NAMES[r.team_now] || ''],
    ['On Order Acknowledgement %', 14, (r) => (r.oa_pct == null ? null : r.oa_pct / 100), '0%'],
    ['On Order Acknowledgement Value', 15, (r) => r.oa_value, M2],
    ['Days to Win', 10, (r) => (daysToWin(r) == null ? null : Math.round(daysToWin(r))), '0'],
    ['Confidence From', 13, (r) => (isWon(r) || r.status === 'lost' ? 'Decided' : r.confidence != null ? 'Sales' : r.status === 'pending' ? 'Hub likelihood' : '')],
    // Quotes in euros: their totals above are in pounds at the hub's euro rate; their euro amount here.
    ['Euros (one time)', 13, (r) => (r.eur ? r.eur_one_time : null), M2],
  ];
  const listed = [...rows].sort((a, b) => created(b).localeCompare(created(a)));
  const quoteRows = [qCols.map(([h]) => ({ v: h, s: head() })),
    ...listed.map((r) => {
      // As on the sheet: a quote pending for over 30 days is highlighted.
      const flag = r.status === 'pending' && age(r) > 30;
      return qCols.map(([, , f, fmt]) => ({ v: f(r) ?? null, s: { ...A, ...(fmt ? { fmt } : {}), ...(flag ? { fill: AMBER } : {}), border: ['bottom'], borderColor: 'E6E9EF' } }));
    })];
  const quotes = { name: 'Quotes', fit: true, rows: quoteRows, widths: qCols.map((c) => c[1]), freeze: true, filter: `A1:${String.fromCharCode(64 + qCols.length)}${Math.max(2, quoteRows.length)}`, heights: { 0: 42 }, selected: true };

  // ---------- Conversion_Report ----------
  const customers = [...group(rows, (r) => r.customer || '—')].map(([name, rs]) => {
    const w = rs.filter(isWon), p = rs.filter((r) => r.status === 'pending'), l = rs.filter((r) => r.status === 'lost');
    const conv = rs.length ? w.length / rs.length : 0;
    const days = avg(w.map(daysToWin));
    const owners = [...new Set(rs.map((r) => r.owner_name).filter(Boolean))].join(', ');
    return { name, n: rs.length, quoted: sum(rs), won: sum(w), projected: sum(rs) * conv, pending: sum(p), nP: p.length, nL: l.length, nW: w.length, conv, months: days == null ? null : days / 30.44, owners, expected: expected(p), rate: winRate(rs) };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const edge = { border: ['left', 'right'], borderColor: 'FFFFFF' };
  const cardL = { ...R, size: 9, bold: true, color: NAVY, fill: CARD, align: 'center', valign: 'center', ...edge };
  const cardV = { ...R, size: 16, bold: true, color: INK, fill: CARD, align: 'center', valign: 'center', ...edge };
  const cardS = { ...R, size: 9, color: GREY, fill: CARD, align: 'center', valign: 'center', ...edge };
  // Four cards across B:M, three columns each.
  const cardRow = (cards, st) => { const out = [null]; for (const c of cards) { out.push(c === null ? null : { v: c.v, s: { ...st, ...(c.fmt ? { fmt: c.fmt } : {}) } }, { v: null, s: st }, { v: null, s: st }); } return out; };
  const kpis = [
    { l: 'TOTAL PIPELINE VALUE', v: sum(rows), fmt: M, s: `Total Quotes: ${rows.length}` },
    { l: 'PENDING PIPELINE', v: sum(pend), fmt: M, s: `Active: ${pend.length} · expected ${cur}${Math.round(expected(pend)).toLocaleString('en-GB')}` },
    { l: 'LOST QUOTES', v: lost.length, fmt: '0', s: `Lost Value: ${cur}${Math.round(sum(lost)).toLocaleString('en-GB')}` },
    { l: 'OVERALL CONVERSION RATE', v: rows.length ? won.length / rows.length : 0, fmt: '0.0%', s: `Won: ${won.length} | Lost: ${lost.length} · win rate ${winRate(rows) == null ? '—' : `${Math.round(winRate(rows) * 1000) / 10}%`}` },
  ];
  const cHead = ['Customer', 'Total Quotes', 'Total Quoted', 'Total Won', 'Projected Customer Spend', 'Pending Pipeline', 'Pending', 'Lost', 'Won', 'Conversion Rate', 'Avg Time to Won (Months)', 'Quoted By', 'Expected From Pending', 'Win Rate (Won ÷ Decided)'];
  const cell = (v, fmt, extra = {}) => ({ v, s: { ...R, color: INK, fill: 'FFFFFF', border: 'all', borderColor: LINE, ...(fmt ? { fmt, align: 'right' } : { align: 'left' }), ...extra } });
  const custLine = (g, extra) => [null, cell(g.name, null, extra), cell(g.n, '0', extra), cell(g.quoted, M, extra), cell(g.won, M, extra), cell(g.projected, M, extra), cell(g.pending, M, extra), cell(g.nP, '0', extra), cell(g.nL, '0', extra), cell(g.nW, '0', extra), cell(g.conv, '0.0%', extra), cell(g.months, '0.0', extra), cell(g.owners, null, extra), cell(g.expected, M, extra), cell(g.rate, '0.0%', extra)];
  const allDays = avg(won.map(daysToWin));
  const totals = { name: 'Total All Customers', n: rows.length, quoted: sum(rows), won: sum(won), projected: customers.reduce((t, g) => t + g.projected, 0), pending: sum(pend), nP: pend.length, nL: lost.length, nW: won.length,
    conv: rows.length ? won.length / rows.length : 0, months: allDays == null ? null : allDays / 30.44, owners: '', expected: expected(pend), rate: winRate(rows) };
  const conversion = {
    name: 'Conversion_Report', fit: true,
    rows: [
      [null, { v: 'Customer Conversion & Confidence Executive Summary', s: { ...R, size: 16, bold: true, color: '1A365D', valign: 'center' } }],
      cardRow(kpis.map((k) => ({ v: k.l })), cardL),
      cardRow(kpis.map((k) => ({ v: k.v, fmt: k.fmt })), cardV),
      cardRow(kpis.map((k) => ({ v: k.s })), cardS),
      [null, { v: period, s: { ...R, size: 9, italic: true, color: GREY } }],
      [null, ...cHead.map((h) => ({ v: h, s: head() }))],
      ...customers.map((g) => custLine(g)),
      custLine(totals, { bold: true, fill: TOTAL }),
    ],
    widths: [3, 40, 9, 14, 14, 15, 14, 9, 8, 8, 12, 12, 24, 15, 14],
    heights: { 0: 30, 1: 20, 2: 34, 3: 20, 5: 36 },
    merges: ['B1:M1', 'B2:D2', 'E2:G2', 'H2:J2', 'K2:M2', 'B3:D3', 'E3:G3', 'H3:J3', 'K3:M3', 'B4:D4', 'E4:G4', 'H4:J4', 'K4:M4', 'B5:M5'],
    freeze: { rows: 6, cols: 0 },
    filter: `B6:O${7 + customers.length - 1}`,
  };

  // ---------- Dashboard ----------
  const G = { font: 'Google Sans' };
  const now = new Date();
  const window3 = [0, 1, 2].map((i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 15)).toISOString().slice(0, 7));
  const upcoming = x.allSent.filter((r) => r.status === 'pending' && window3.includes(r.expected_month))
    .sort((a, b) => a.expected_month.localeCompare(b.expected_month) || (b.one_time || 0) - (a.one_time || 0));
  const dl = { ...G, size: 9, bold: true, color: DLABEL, fill: DCARD, align: 'center', valign: 'center', border: 'all', borderColor: 'C9D8EE' };
  const dv = { ...G, size: 16, bold: true, color: '171C1F', fill: 'FFFFFF', align: 'center', valign: 'center', border: 'all', borderColor: 'C9D8EE' };
  const dh = { ...G, size: 10, bold: true, color: 'FFFFFF', fill: DNAVY, align: 'left', valign: 'center', border: 'all', borderColor: DNAVY };
  const dc = (v, fmt) => ({ v, s: { ...G, size: 9, fill: 'FFFFFF', border: 'all', borderColor: LINE, ...(fmt ? { fmt, align: 'right' } : { align: 'left' }) } });
  const weighted = upcoming.reduce((t, r) => t + (r.one_time || 0) * x.chance(r), 0);
  const dash = [
    [],
    [null, { v: 'EXECUTIVE CONVERSION & UPCOMING PIPELINE DASHBOARD', s: { ...G, size: 14, bold: true, color: DTITLE } }],
    [null, { v: 'UPCOMING PROJECTED REVENUE', s: dl }, { v: 'SCHEDULED DEALS COUNT', s: dl }, { v: null, s: dl }, { v: 'TARGET CLOSING WINDOW', s: dl }, { v: null, s: dl }, { v: 'WEIGHTED BY LIKELIHOOD', s: dl }, { v: null, s: dl }],
    [null, { v: sum(upcoming), s: { ...dv, fmt: M } }, { v: upcoming.length, s: { ...dv, fmt: '0' } }, { v: null, s: dv }, { v: `${monthText(window3[0])} – ${monthText(window3[2])}`, s: dv }, { v: null, s: dv }, { v: weighted, s: { ...dv, fmt: M } }, { v: null, s: dv }],
    [null, ...['Quote Number', 'Customer', 'Quote Name', 'Quoted By', 'Expected Month', 'Status', 'Pipeline Value', 'Likelihood'].map((h) => ({ v: h, s: dh }))],
    ...(upcoming.length ? upcoming.map((r) => [null, dc(x.number(r)), dc(r.customer), dc(r.name), dc(r.owner_name), dc(monthText(r.expected_month)), dc(r.stage || STATUS_NAMES[r.status]), dc(r.one_time, M), dc(x.chance(r), '0%')])
      : [[null, dc('No pending quotes have an expected month in the next three months'), dc(null), dc(null), dc(null), dc(null), dc(null), dc(null), dc(null)]]),
    [],
  ];
  const bandStart = dash.length;
  const winBands = [[`${cur}0 – ${cur}20,000`, 0, 20000], [`${cur}20,000 – ${cur}50,000`, 20000, 50000], [`Over ${cur}50,000`, 50000, Infinity]].map(([l, lo, hi]) => {
    const rs = won.filter((r) => (r.one_time || 0) >= lo && (r.one_time || 0) < hi);
    return [l, avg(rs.map(daysToWin)), rs.length];
  });
  dash.push([null, { v: 'Value Category', s: dh }, { v: 'Average Time to Win (Days)', s: { ...dh, align: 'center' } }, { v: 'Quotes Won', s: { ...dh, align: 'center' } }]);
  for (const [l, d, n] of winBands) dash.push([null, dc(l), dc(d == null ? 0 : Math.round(d * 10) / 10, '0.0'), dc(n, '0')]);
  const dashboard = {
    name: 'Dashboard', fit: true, rows: dash, widths: [3, 30, 30, 40, 18, 16, 18, 16, 12, 4],
    merges: ['B2:I2', 'C3:D3', 'C4:D4', 'E3:F3', 'E4:F4', 'G3:H3', 'G4:H4'], heights: { 1: 26, 2: 20, 3: 34, 4: 20 },
    charts: [{ title: 'Average Time to Win by Deal Value Category', cats: `Dashboard!$B$${bandStart + 2}:$B$${bandStart + 4}`, vals: [{ name: 'Average days', ref: `Dashboard!$C$${bandStart + 2}:$C$${bandStart + 4}`, color: DNAVY }],
      from: [4, bandStart], to: [9, bandStart + 18], labelFmt: '0.0', axisTitle: 'Days' }],
  };

  // ---------- Historical_Log ----------
  const byId = new Map(x.everyRow.map((r) => [r.id, r]));
  const logRows = x.log.filter((l) => byId.has(l.quote_row));
  const lh = { ...R, bold: true, color: 'FFFFFF', fill: NAVY, align: 'center', valign: 'center', wrap: true };
  const lc = (v, fmt) => ({ v, s: { ...A, border: ['bottom'], borderColor: 'E6E9EF', ...(fmt ? { fmt } : {}) } });
  const historical = {
    name: 'Historical_Log', fit: true,
    rows: [['Change ID', 'Timestamp', 'Quote Number', 'Customer', 'Modified Field', 'Previous Value', 'New Value', 'Updated By', 'Comments'].map((h) => ({ v: h, s: lh })),
      ...logRows.map((l) => { const q = byId.get(l.quote_row); return [lc(l.id, '0'), lc(new Date(l.at).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })), lc(x.number(q)), lc(q.customer), lc(l.field), lc(l.before), lc(l.after), lc(l.by_name), lc(l.comment)]; })],
    widths: [10, 18, 18, 32, 22, 28, 28, 20, 40], freeze: true, filter: `A1:I${Math.max(2, logRows.length + 1)}`, heights: { 0: 24 },
  };

  // ---------- Insights (the hub's own figures) ----------
  const I = [];
  const sec = (t) => { I.push([]); I.push([null, { v: t, s: { ...R, size: 12, bold: true, color: '1A365D' } }]); };
  const th = (hs) => I.push([null, ...hs.map((h) => ({ v: h, s: head() }))]);
  const tr = (vals, bold) => I.push([null, ...vals.map(([v, fmt]) => cell(v, fmt, bold ? { bold: true, fill: TOTAL } : {}))]);
  const note = (t) => I.push([null, { v: t, s: { ...R, size: 9, italic: true, color: GREY } }]);
  I.push([null, { v: 'Quote Insights', s: { ...R, size: 16, bold: true, color: '1A365D' } }]);
  I.push([null, { v: period, s: { ...R, size: 9, italic: true, color: GREY } }]);

  const values = rows.map((r) => r.one_time || 0);
  const days = won.map(daysToWin).filter((d) => d != null);
  const monthlyWon = won.filter((r) => r.monthly > 0);
  const custWon = [...group(won, (r) => r.customer || '—')].map(([k, rs]) => [k, sum(rs), rs.length]).sort((a, b) => b[1] - a[1]);
  const wonTotal = sum(won);
  const top5 = custWon.slice(0, 5).reduce((t, c) => t + c[1], 0);
  const nCust = new Set(rows.map((r) => r.customer).filter(Boolean)).size;
  const repeat = [...group(rows, (r) => r.customer || '')].filter(([k, rs]) => k && rs.length > 1).length;
  const noMonth = pend.filter((r) => !r.expected_month);
  const oa = won.filter((r) => r.oa_value != null);
  sec('Headline figures');
  th(['Measure', 'Value', 'Detail']);
  const kv = [
    ['Quotes counted', rows.length, '0', `${x.notSent.length} draft or not sent yet, not counted; ${x.staleCount} pending with no update in ${x.staleMonths} months, left out`],
    ['Total quoted', sum(rows), M, `Average ${cur}${Math.round(rows.length ? sum(rows) / rows.length : 0).toLocaleString('en-GB')} · median ${cur}${Math.round(percentile(values, 0.5) || 0).toLocaleString('en-GB')}`],
    ['Won value', wonTotal, M, `${won.length} won · average won quote ${cur}${Math.round(won.length ? wonTotal / won.length : 0).toLocaleString('en-GB')}`],
    ['Lost value', sum(lost), M, `${lost.length} lost · average ${cur}${Math.round(lost.length ? sum(lost) / lost.length : 0).toLocaleString('en-GB')}`],
    ['Conversion (won ÷ all quotes)', rows.length ? won.length / rows.length : null, '0.0%', 'As on the original sheet'],
    ['Win rate (won ÷ decided)', winRate(rows), '0.0%', 'Pending quotes left out either way'],
    ['Pending pipeline', sum(pend), M, `${pend.length} pending`],
    ['Expected from pending', expected(pend), M, 'Each pending quote’s value × its likelihood'],
    ['Median days to win', days.length ? Math.round(percentile(days, 0.5)) : null, '0', days.length ? `Three in four within ${Math.round(percentile(days, 0.75))} days` : 'No won dates yet'],
    ['Recurring won (a month)', sum(monthlyWon, (r) => r.monthly || 0), M, `From ${monthlyWon.length} won quotes with a monthly total`],
    ['On order acknowledgement (won)', sum(oa, (r) => r.oa_value || 0), M, `From ${oa.length} won quotes with an OA milestone`],
    ['Customers quoted', nCust, '0', `${repeat} quoted more than once · top 5 are ${wonTotal ? Math.round((top5 / wonTotal) * 100) : 0}% of won value`],
    ['Pending with no expected month', noMonth.length, '0', `${cur}${Math.round(sum(noMonth)).toLocaleString('en-GB')} between them`],
    ['Lost quotes with feedback', lost.filter((r) => (r.lost_feedback || '').trim()).length, '0', `of ${lost.length} lost`],
    ['On the sheet but not found in Quoter', x.missingCount, '0', 'Listed under Not found in Quoter on the Quote status tab, apart from the figures'],
  ];
  for (const [l, v, fmt, d] of kv) I.push([null, cell(l), cell(v, fmt), cell(d)]);

  sec('Month by month (by month created)');
  const monthStart = I.length + 1;
  th(['Month', 'Quotes', 'Quoted', 'Won', 'Won Value', 'Win Rate', 'Expected From Pending']);
  const months = [...group(rows, (r) => created(r).slice(0, 7))].filter(([k]) => k).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [k, rs] of months) tr([[monthText(k)], [rs.length, '0'], [sum(rs), M], [rs.filter(isWon).length, '0'], [sum(rs.filter(isWon)), M], [winRate(rs), '0.0%'], [expected(rs), M]]);
  const monthEnd = I.length;
  note('Each quote counts in the month it was created, so recent months fill in as their quotes are decided.');

  const groupTable = (title, first, key, order, label = (k) => k) => {
    sec(title);
    th([first, 'Quotes', 'Quoted', 'Win Rate', 'Won Value', 'Pending', 'Expected From Pending']);
    const g = group(rows, key);
    for (const k of (order || [...g.keys()].sort((a, b) => sum(g.get(b)) - sum(g.get(a)))).filter((k2) => g.has(k2))) {
      const rs = g.get(k);
      tr([[label(k)], [rs.length, '0'], [sum(rs), M], [winRate(rs), '0.0%'], [sum(rs.filter(isWon)), M], [rs.filter((r) => r.status === 'pending').length, '0'], [expected(rs), M]]);
    }
  };
  const bandName = (i) => { const [lo, hi] = BANDS[i] || []; return lo == null ? '—' : hi === Infinity ? `Over ${cur}${lo.toLocaleString('en-GB')}` : lo === 0 ? `Under ${cur}${hi.toLocaleString('en-GB')}` : `${cur}${lo.toLocaleString('en-GB')} to ${cur}${hi.toLocaleString('en-GB')}`; };
  groupTable('By value', 'Value', (r) => bandOf(r.one_time), BANDS.map((_, i) => i), bandName);
  groupTable('By kind of quote', 'Kind', (r) => typeOf(r.name));
  groupTable('By team', 'Team', (r) => TEAM_NAMES[r.team_now] || 'Not set');

  sec('Sales team');
  th(['Quoted By', 'Quotes', 'Pipeline', 'Average Quote', 'Pending', 'Expected From Pending', 'Lost', 'Won', 'Won Value', 'Conversion', 'Win Rate']);
  const people = [...group(rows, (r) => r.owner_name || '—')].sort((a, b) => sum(b[1]) - sum(a[1]));
  for (const [name, rs] of people) {
    const w = rs.filter(isWon);
    tr([[name], [rs.length, '0'], [sum(rs), M], [rs.length ? sum(rs) / rs.length : null, M], [rs.filter((r) => r.status === 'pending').length, '0'], [expected(rs), M], [rs.filter((r) => r.status === 'lost').length, '0'], [w.length, '0'], [sum(w), M], [rs.length ? w.length / rs.length : null, '0.0%'], [winRate(rs), '0.0%']]);
  }

  sec('New and existing customers');
  th(['', 'Quotes', 'Quoted', 'Win Rate', 'Won Value']);
  const first = new Map();
  for (const r of [...x.allSent].sort((a, b) => created(a).localeCompare(created(b)))) if (!first.has(r.customer || '')) first.set(r.customer || '', r.id);
  const isNew = (r) => first.get(r.customer || '') === r.id;
  for (const [l, rs] of [['First quote for the customer', rows.filter(isNew)], ['Customer quoted before', rows.filter((r) => !isNew(r))]]) tr([[l], [rs.length, '0'], [sum(rs), M], [winRate(rs), '0.0%'], [sum(rs.filter(isWon)), M]]);

  sec('Most won customers');
  th(['Customer', 'Won', 'Won Value', 'Share of Won']);
  for (const [k, v, n] of custWon.slice(0, 10)) tr([[k], [n, '0'], [v, M], [wonTotal ? v / wonTotal : null, '0.0%']]);

  sec('Pending quotes by age');
  th(['Pending For', 'Quotes', 'Value', 'Expected', 'Likelihood']);
  for (const [lo, hi, l] of [[0, 30, 'Under 30 days'], [30, 90, '30 to 90 days'], [90, 180, '90 to 180 days'], [180, Infinity, 'Over 180 days']]) {
    const rs = pend.filter((r) => age(r) >= lo && age(r) < hi);
    tr([[l], [rs.length, '0'], [sum(rs), M], [expected(rs), M], [rs.length && sum(rs) ? expected(rs) / sum(rs) : null, '0.0%']]);
  }
  const old = pend.filter((r) => age(r) > 90).sort((a, b) => (b.one_time || 0) - (a.one_time || 0)).slice(0, 15);
  if (old.length) {
    sec('Largest pending for over 90 days');
    th(['Quote', 'Customer', 'Days', 'Likelihood', 'Value']);
    for (const r of old) tr([[x.number(r)], [r.customer], [age(r), '0'], [x.chance(r), '0%'], [r.one_time, M]]);
  }

  const bt = x.model.backtest();
  sec('How reliable the likelihood is');
  th(['Likelihood Given', 'Quotes', 'Average Likelihood', 'Actually Won']);
  for (const b of bt.bins.filter((b2) => b2.n)) tr([[`${Math.round(b.lo * 100)}% to ${Math.round(Math.min(b.hi, 1) * 100)}%`], [b.n, '0'], [b.predicted, '0.0%'], [b.actual, '0.0%']]);
  note(`Each of the ${bt.n} decided quotes for ${x.countryName} was scored as if still pending and compared with what happened: ${Math.round(bt.better * 100)}% less error than giving every quote the same ${Math.round(x.model.p0 * 100)}% chance.`);

  const insights = {
    name: 'Insights', fit: true, rows: I, widths: [3, 34, 16, 16, 14, 16, 14, 18, 10, 14, 12, 12],
    charts: months.length ? [{ title: 'Quoted and won by month created', cats: `Insights!$B$${monthStart + 1}:$B$${monthEnd}`, axisFmt: M, labels: false,
      vals: [{ name: 'Quoted', ref: `Insights!$D$${monthStart + 1}:$D$${monthEnd}`, color: '9DB4D6' }, { name: 'Won', ref: `Insights!$F$${monthStart + 1}:$F$${monthEnd}`, color: DNAVY }],
      from: [13, 1], to: [24, 22] }] : [],
  };

  // ---------- Not sent yet ----------
  const ns = [...x.notSent].sort((a, b) => created(b).localeCompare(created(a)));
  const notSent = {
    name: 'Not_Sent_Yet', fit: true,
    rows: [['Custom Quote Number', 'Quoted by', 'Customer', 'Created Date', 'Quote Name', 'Quoter Stage', 'One Time Total', 'Monthly Total'].map((h) => ({ v: h, s: head() })),
      ...ns.map((r) => [x.number(r), r.owner_name, r.customer, { v: created(r) || null, s: { ...A, fmt: 'date' } }, r.name, r.stage || 'Draft', { v: r.one_time, s: { ...A, fmt: M2 } }, { v: r.monthly, s: { ...A, fmt: M2 } }]
        .map((c) => (c && typeof c === 'object' ? c : { v: c ?? null, s: A })))],
    widths: [20, 16, 34, 13, 50, 14, 14, 13], freeze: true, filter: `A1:H${Math.max(2, ns.length + 1)}`, heights: { 0: 30 },
  };

  return writeBook([quotes, conversion, dashboard, historical, insights, notSent]);
}
