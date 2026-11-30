// The Performance tile: department scores, Units and Velocity, prices, people and the rewards fund.

let H = null; // helpers from the hub: api, esc, toast, saveFile, me
const view = document.getElementById('view');

const S = {
  country: 'uk', months: 3, live: false, liveAt: null, tab: 'overview', data: null, people: null, person: null, personId: null, deptFilter: '',
  setTab: 'general', set: null, inSettings: false, error: null, busy: false,
};
const TABS = [['overview', 'Overview'], ['projecting', 'Projecting'], ['service', 'Service'], ['condor', 'Condor'], ['operations', 'Operations'], ['sales', 'Sales'], ['workload', 'Workload ahead'], ['people', 'People'], ['fund', 'Rewards fund']];
const SET_TABS = [['general', 'General'], ['departments', 'Departments'], ['scores', 'Scores'], ['fund', 'Rewards fund'], ['xp', 'XP from Velocity'], ['expenses', 'Expenses'], ['revenue', 'Revenue'], ['access', 'Access']];
const DEPTS = ['projecting', 'service', 'condor', 'operations', 'sales'];
const DEPT_NAMES = { projecting: 'Projecting', service: 'Service', condor: 'Condor', operations: 'Operations', sales: 'Sales' };
const COUNTRY_NAMES = { uk: 'UK', sa: 'Africa' };

export function init(helpers) {
  if (H) { H = helpers; return; }
  H = helpers;
  view.addEventListener('click', (e) => { if (!here()) return; if (busy) { e.preventDefault(); return; } onClick(e); });
  view.addEventListener('submit', (e) => { if (here()) onSubmit(e); });
  view.addEventListener('change', (e) => { if (!here()) return; if (busy) { e.preventDefault(); return; } onChange(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
  new MutationObserver(() => { if (here()) labelTables(); }).observe(view, { childList: true, subtree: true });
}
function labelTables() {
  for (const table of view.querySelectorAll('table.st-table:not([data-labelled])')) {
    table.dataset.labelled = '1';
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    for (const tr of table.querySelectorAll('tbody tr')) [...tr.children].forEach((td, i) => { if (heads[i]) td.dataset.l = heads[i]; });
  }
}
const here = () => location.hash.startsWith('#/performance');
const esc = (s) => H.esc(s);
const get = (path) => H.api(`/api/performance/${path}`);
const post = (path, body) => H.api(`/api/performance/${path}`, { method: 'POST', body: JSON.stringify(body || {}) });

// ---------- formatting ----------

const sym = () => (S.country === 'sa' ? 'R' : '£');
const money = (v, dp = 0) => (v == null || !Number.isFinite(v) ? '—' : `${v < 0 ? '−' : ''}${sym()}${Math.abs(v).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`);
const num = (v, dp = 1) => (v == null || !Number.isFinite(v) ? '—' : Number(v).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp }));
const pct = (v, dp = 0) => (v == null || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(dp)}%`);
const fmt = (v, format) => (format === 'pct' ? pct(v) : format === 'x' ? (v == null ? '—' : `${num(v, 2)}×`) : format === 'months' ? (v == null ? '—' : `${num(v, 1)} months`) : format === 'days' ? (v == null ? '—' : `${num(v, 0)} days`) : num(v));
const monthName = (m) => new Date(`${m}-15T12:00:00`).toLocaleDateString('en-GB', { month: 'short' });
const monthLong = (m) => new Date(`${m}-15T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const span = (ms) => (ms.length === 1 ? monthLong(ms[0]) : `${monthName(ms[0])} to ${monthName(ms[ms.length - 1])} ${ms[ms.length - 1].slice(0, 4)}`);
const sunday = (d) => `Sunday ${day(d)}`;
const day = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// A face for a score: five moods from 0 to 100, and a blank one when there's nothing to go on.
const MOODS = [[20, 'Struggling', -1], [40, 'Below par', -0.5], [60, 'Steady', 0], [80, 'Good', 0.5], [101, 'Excellent', 1]];
const moodOf = (score) => (score == null ? ['Not enough data yet', null] : MOODS.find(([top]) => score < top).slice(1));
const colourOf = (score) => (score == null ? 'var(--muted)' : `hsl(${Math.round(score * 1.2)}, 68%, 42%)`);
function face(score, size = 44) {
  const [, curve] = moodOf(score);
  const c = colourOf(score);
  const mouth = curve == null ? '<path d="M15 29h14" />' : `<path d="M14 ${29 - curve * 3}Q22 ${29 + curve * 7} 30 ${29 - curve * 3}" />`;
  const brows = curve != null && curve < 0 ? `<path d="M13 15.5l5 ${-curve * 2}M31 15.5l-5 ${-curve * 2}" />` : '';
  return `<svg class="pf-face" width="${size}" height="${size}" viewBox="0 0 44 44" aria-hidden="true">
    <circle cx="22" cy="22" r="20" fill="${c}" opacity=".14"/><circle cx="22" cy="22" r="20" fill="none" stroke="${c}" stroke-width="2.2"/>
    <g stroke="${c}" stroke-width="2.4" fill="none" stroke-linecap="round">${brows}${mouth}</g>
    <circle cx="16" cy="20" r="2.2" fill="${c}"/><circle cx="28" cy="20" r="2.2" fill="${c}"/></svg>`;
}
function scoreBar(score) {
  return `<div class="pf-bar" role="img" aria-label="${score == null ? 'No score yet' : `Score ${score} out of 100`}">
      <span class="pf-bar-mark" style="left:${score == null ? 0 : score}%;${score == null ? 'display:none' : ''}"></span></div>`;
}
function scoreCard(id, name, score, tip = '') {
  const [mood] = moodOf(score);
  return `<button class="pf-score${S.tab === id ? ' on' : ''}" data-pf-tab="${id}"${tip ? ` data-tip="${esc(tip)}"` : ''}>
      <span class="pf-score-top">${face(score)}<span><b>${esc(name)}</b><small style="color:${colourOf(score)}">${esc(mood)}</small></span></span>
      <span class="pf-score-low">${scoreBar(score)}<span class="pf-score-num" style="color:${colourOf(score)}">${score == null ? '–' : score}</span></span></button>`;
}

// Each part's score and its share of the whole, as the pop-up on a score card.
function scoreTip(title, parts) {
  const live = parts.filter((p) => p.weight > 0 && p.score != null);
  const total = live.reduce((t, p) => t + p.weight, 0);
  return tipOf(title, [...live.sort((a, b) => b.weight - a.weight).map((p) => `${p.name}: ${p.score} of 100, counts ${Math.round((p.weight / total) * 100)}%`),
    ...parts.filter((p) => p.weight > 0 && p.score == null).map((p) => `${p.name}: no figures yet`)]);
}

// ---------- drawing ----------

export async function render() {
  if (S.inSettings) S.inSettings = false;
  await load();
  return html();
}

export async function settingsRender() {
  S.inSettings = true;
  await loadSettings();
  return `<div id="pf-settings-root">${settingsHtml()}</div>`;
}

async function load() {
  try {
    if (S.tab === 'people' || DEPTS.includes(S.tab) || S.personId) S.people = await get(`people?country=${S.country}`);
    if (S.tab === 'workload') S.workload = await get(`workload?country=${S.country}`).catch((err) => ({ error: err.message }));
    if (S.personId) S.person = await get(`person?id=${encodeURIComponent(S.personId)}&country=${S.country}`).catch((err) => { S.personId = null; throw err; });
    S.data = await get(`overview?country=${S.country}&months=${S.months}${S.live ? '&live=1' : ''}`);
    if (S.live) S.data.liveAt = S.liveAt;
  } catch (err) { S.error = err.message; }
}
async function loadSettings() {
  try { S.set = await get(`settings?country=${S.country}`); S.xp = await get('xp'); } catch (err) { S.error = err.message; }
}

function redraw() {
  const root = S.inSettings ? document.getElementById('pf-settings-root') : view;
  if (!root) return;
  const y = window.scrollY;
  root.innerHTML = S.inSettings ? settingsHtml() : html();
  window.scrollTo(0, y);
}
// While a period, person or tab loads, the page shows it's loading and ignores more clicks, so nothing loads twice.
let busy = false;
async function refresh() {
  if (busy) return;
  busy = true;
  const root = S.inSettings ? document.getElementById('pf-settings-root') : view;
  root?.classList.add('pf-loading');
  const pill = document.createElement('div');
  pill.className = 'pf-loading-pill'; pill.setAttribute('role', 'status'); pill.innerHTML = '<span class="pf-spin" aria-hidden="true"></span>Loading…';
  document.body.appendChild(pill);
  try { if (S.inSettings) await loadSettings(); else await load(); }
  finally { busy = false; pill.remove(); root?.classList.remove('pf-loading'); }
  redraw();
}

const errHtml = () => { const e = S.error; S.error = null; return e ? `<div class="card notice"><p style="margin:0">${esc(e)}</p></div>` : ''; };

function countrySwitch() {
  return `<div class="pf-switch" role="group" aria-label="Country">${Object.entries(COUNTRY_NAMES).map(([k, l]) => `<button class="${S.country === k ? 'on' : ''}" data-pf-country="${k}" aria-pressed="${S.country === k}">${l}</button>`).join('')}</div>`;
}

function html() {
  const d = S.data;
  if (!d) return `<div class="pf">${errHtml()}<div class="card"><p>Performance couldn't be loaded.</p></div></div>`;
  const depts = d.departments;
  return `<div class="pf">
    ${errHtml()}
    <div class="pf-head">${countrySwitch()}
      <button class="btn secondary pf-refresh" data-pf-refresh${S.busy ? ' disabled' : ''}>${S.busy ? 'Updating…' : d.live ? 'Update again' : 'Update to now'}</button>
      <label class="pf-period">Looking back over <select data-pf-months>${[1, 3, 6, 12].map((m) => `<option value="${m}"${S.months === m ? ' selected' : ''}>${m === 1 ? 'the last month' : `the last ${m} months`}${S.months === m && d.periodMonths.length ? ` (${esc(span(d.periodMonths))})` : ''}</option>`).join('')}</select></label></div>
    ${d.live ? `<div class="card notice"><p style="margin:0"><strong>Live figures from ${esc(when(d.liveAt || ''))}.</strong> They include this month so far and today's overtime balances, so they'll move as time is logged. <button class="linklike" data-pf-weekly>Back to the weekly figures</button></p></div>` : ''}
    ${d.missing ? `<div class="card notice"><p style="margin:0">${d.missing} ${d.missing === 1 ? 'person has' : 'people have'} no salary entered yet, so they aren't counted. <button class="linklike" data-pf-tab="people">Open People</button></p></div>` : ''}
    <div class="pf-scores">
      ${scoreCard('overview', `${COUNTRY_NAMES[S.country]} overall`, d.overall.score, scoreTip('How Overall is made up', depts.map((x) => ({ name: x.name, score: x.score, weight: x.settings.overallWeight }))))}
      ${depts.map((x) => scoreCard(x.id, x.name, x.score, scoreTip(`How ${x.name}'s score is made up`, x.kpis.map((k) => ({ name: `${k.name} ${fmt(k.value, k.format)}`, score: k.score, weight: k.weight }))))).join('')}
    </div>
    <nav class="st-tabs" aria-label="Performance">${TABS.map(([k, l]) => `<button class="st-tab${S.tab === k ? ' on' : ''}" data-pf-tab="${k}">${l}</button>`).join('')}</nav>
    ${S.personId && S.person ? personHtml() : S.tab === 'overview' ? overviewHtml() : S.tab === 'people' ? peopleHtml() : S.tab === 'fund' ? fundHtml() : S.tab === 'workload' ? workloadHtml() : deptHtml(depts.find((x) => x.id === S.tab))}
  </div>`;
}

// ---------- workload ahead ----------

const wlMonth = (m) => (m ? new Date(`${m}-15T12:00:00`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '—');
const wlHrs = (h) => (h == null || !Number.isFinite(h) ? '—' : `${Math.round(h).toLocaleString('en-GB')} h`);

function workloadHtml() {
  const w = S.workload;
  if (!w) return '<div class="card"><p class="muted" style="margin:0">Loading…</p></div>';
  if (w.error) return `<div class="card notice"><p style="margin:0">${esc(w.error)}</p></div>`;
  const c = w.coverage;
  if (!c.learnedFrom) return `<div class="card"><h2 style="margin-top:0">Workload ahead</h2><p>No finished order could be traced back to a won quote yet, so there's nothing to learn hours from. Orders are matched by the quote number on the order Epic in Jira, and time by the worklogs on its items.</p></div>`;
  const depts = w.departments;
  const cell = (g, d) => g.committed[d] + g.likely[d];
  const rows = depts.map((d) => {
    const cells = w.grid.map((g) => {
      const total = cell(g, d.id), load = d.planned ? total / d.planned : null;
      const cls = load == null ? '' : load > 1.1 ? ' wl-over' : load < 0.6 ? ' wl-under' : ' wl-ok';
      return `<td class="wl-cell${cls}" data-tip="${esc(`${d.name}, ${wlMonth(g.month)}\nWon and running: ${wlHrs(g.committed[d.id])}\nLikely from pending: ${wlHrs(g.likely[d.id])}\nPlanned for customer work: ${wlHrs(d.planned)}`)}" tabindex="0">
        <b>${wlHrs(total)}</b><span class="wl-meter"><i style="width:${Math.min(100, (g.committed[d.id] / (d.planned || total || 1)) * 100)}%"></i><s style="width:${Math.min(100, (total / (d.planned || total || 1)) * 100)}%"></s></span><small>${load == null ? '' : `${pct(load)} of planned`}</small></td>`;
    }).join('');
    return `<tr><th scope="row">${esc(d.name)}<small class="muted">${wlHrs(d.planned)} planned a month</small></th>${cells}</tr>`;
  }).join('');
  const pastRows = depts.map((d) => `<tr><td>${esc(d.name)}</td>${w.past.map((p) => `<td>${wlHrs(p.hours[d.id])}</td>`).join('')}<td>${wlHrs(d.planned)}</td></tr>`).join('');
  return `<div class="card"><h2 style="margin-top:0">Workload ahead</h2>
      <p class="muted small" style="margin-top:0">Hours of work each department can expect, from orders already won and still running, and from pending quotes at their likelihood of being won. Planned is the department's billable hours at its planned utilisation.</p>
      <div class="st-table-wrap"><table class="st-table wl-table"><thead><tr><th></th>${w.grid.map((g) => `<th>${wlMonth(g.month)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
      <p class="wl-key"><span><i></i>Won and running</span><span><s></s>Likely from pending</span><span class="wl-over">Over 110% of planned</span><span class="wl-under">Under 60%</span></p></div>
    <div class="pf-stats">
      ${stat('Left on won orders', wlHrs(w.totals.running), 'still to do on orders won and running')}
      ${stat('Likely from pending', wlHrs(w.totals.pending), `${w.totals.pendingCount} pending quotes, at their likelihood`)}
      ${stat('Hours per 1,000', `${num(w.rates.perThousand, 1)} h`, `learned from ${c.learnedFrom} finished jobs`)}
      ${stat('Won jobs traced', pct(c.wonJobs ? c.withHours / c.wonJobs : null), `${c.withHours} of ${c.wonJobs} won over four months ago have time logged`, `Of ${c.wonJobs} jobs won over four months ago, ${c.withOrder} have an order in Jira with their quote number and ${c.withHours} have time logged on it. The rest are mostly hardware or supply with no engineering, or orders where the quote number wasn't filled in.`)}
    </div>
    <div class="card"><h2 style="margin-top:0">Hours logged on orders</h2>
      <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Department</th>${w.past.map((p) => `<th>${wlMonth(p.month)}</th>`).join('')}<th>Planned a month</th></tr></thead><tbody>${pastRows}</tbody></table></div>
      <p class="muted small">What's actually been logged on customer orders, to set the forecast against.</p></div>
    <div class="card"><h2 style="margin-top:0">Hours per 1,000 quoted, by kind of quote</h2>
      <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Kind</th><th>Finished jobs</th><th>Won value</th><th>Hours logged</th><th>Hours per 1,000 used</th></tr></thead>
      <tbody>${w.rates.kinds.map((k) => `<tr><td>${esc(k.kind)}</td><td>${k.n}</td><td>${money(k.value)}</td><td>${wlHrs(k.hours)}</td><td>${num(k.used, 1)} h</td></tr>`).join('')}</tbody></table></div>
      <p class="muted small">A kind with few finished jobs is held towards the overall ${num(w.rates.perThousand, 1)} h until there's enough history. Of a job's hours, ${w.spread.slice(0, 3).map((x, i) => `${pct(x)} ${['come in the month it is won', 'the month after', 'the month after that'][i]}`).join(', ')}.</p></div>
    <div class="pf-split">
      <div class="card"><h2 style="margin-top:0">Most work left on won orders</h2>
        <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Quote</th><th>Customer</th><th>Expected</th><th>Logged</th><th>Left</th></tr></thead>
        <tbody>${w.running.map((r) => `<tr><td><b>${esc(r.key)}</b>${r.hasOrder ? '' : ' <small class="muted">no order yet</small>'}</td><td>${esc(r.customer || '—')}</td><td>${wlHrs(r.expected)}</td><td>${wlHrs(r.logged)}</td><td>${wlHrs(r.left)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">None</td></tr>'}</tbody></table></div></div>
      <div class="card"><h2 style="margin-top:0">Most likely work from pending quotes</h2>
        <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Quote</th><th>Customer</th><th>If won</th><th>Likelihood</th><th>From</th></tr></thead>
        <tbody>${w.pending.map((r) => `<tr><td><b>${esc(r.number || '—')}</b></td><td>${esc(r.customer || '—')}</td><td>${wlHrs(r.hoursIf)}</td><td>${pct(r.likelihood)}${r.set ? ' <small class="muted">set by sales</small>' : ''}</td><td>${wlMonth(r.start)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">None</td></tr>'}</tbody></table></div></div>
    </div>`;
}

function stat(label, value, sub = '', tip = '') {
  return `<div class="pf-stat"${tip ? ` tabindex="0" data-tip="${esc(tip)}"` : ''}><span>${esc(label)}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
}

function overviewHtml() {
  const d = S.data, o = d.overall;
  const sell = d.departments.filter((x) => x.sellable);
  const f = d.fund;
  return `<div class="card">
      <h2 style="margin-top:0">${esc(COUNTRY_NAMES[S.country])} at a glance</h2>
      <div class="pf-stats">
        ${stat('Revenue', money(o.revenue), `invoiced over ${periodText()}`, tipOf(`Invoiced over ${periodText()}`, d.departments.filter((x) => x.sellable).map((x) => `${x.name}: ${money(x.figures.revenue)}`)))}
        ${stat('Net margin', pct(o.netMargin), 'after every cost, before the rewards fund')}
        ${stat('Revenue per head', money(o.revenuePerHead), 'a year, at this rate')}
        ${stat('Profit per head', money(o.profitPerHead), 'a year, at this rate')}
        ${stat('People counted', num(o.people, 0), 'with a salary entered', tipOf('People counted', d.departments.map((x) => `${x.name}: ${x.counted}${x.missing ? ` (${x.missing} without a salary)` : ''}`)))}
        ${stat('Rewards fund', money(f.cashForPrice), f.basis === 'none' ? 'left out of prices' : f.basis === 'now' ? 'if everyone redeemed today' : 'worst case over a year',
          tipOf(f.basis === 'now' ? 'Cash if everyone redeemed today' : 'Cash in the worst case over a year', f.people.filter((r) => (f.basis === 'now' ? r.now : r.year).cash > 0).map((r) => `${r.name}: ${money((f.basis === 'now' ? r.now : r.year).cash)}`)))}
        ${overtimeStat(d.overtime)}
        ${devStat(d.departments.reduce((t, x) => ({ planned: t.planned + x.development.planned, used: t.used + x.development.used, from: x.development.from }), { planned: 0, used: 0 }), null)}
      </div></div>
    <div class="card"><h2 style="margin-top:0">Prices</h2>
      <p class="muted small" style="margin-top:0">Cost includes each department's share of Sales, Operations${f.inPrice && f.basis !== 'none' ? ' and the rewards fund' : ''}. Price is cost plus the department's margin.</p>
      <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Department</th><th>Cost per Unit</th><th>Price per Unit</th><th>Price per site day</th><th>Price per token</th><th>Units a year</th><th>Units a month</th><th>Break-even Units</th></tr></thead>
      <tbody>${sell.map((x) => `<tr><td><button class="linklike" data-pf-tab="${x.id}">${esc(x.name)}</button></td><td>${money(x.costPerUnit, 2)}</td><td><b>${money(x.pricePerUnit, 2)}</b>${warnPrice(x)}</td>
        <td>${money(x.pricePerSiteDay, 2)}</td><td>${x.id === 'projecting' ? '<span class="muted">—</span>' : money(x.pricePerToken, 2)}</td><td>${num(x.capacity.units, 0)}</td><td>${num(x.capacity.units / 12, 1)}</td><td>${num(x.breakEvenUnits, 0)}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="card"><h2 style="margin-top:0">Costs a year</h2>
      <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Department</th><th>People</th><th>Staff cost</th><th>Overheads</th><th>Direct costs</th><th>Share of Sales and Operations</th><th>Rewards fund</th><th>Full cost</th></tr></thead>
      <tbody>${d.departments.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.counted}${x.missing ? ` <span class="muted small">(+${x.missing} without salary)</span>` : ''}</td><td>${money(x.headcountCost)}</td><td>${money(x.overheads)}</td><td>${money(x.directCosts)}</td>
        <td>${x.sellable ? money(x.sharedShare) : '<span class="muted small">Spread over the selling departments</span>'}</td><td>${x.sellable ? money(x.fundShare) : ''}</td><td><b>${money(x.sellable ? x.fullCost + x.directCosts : x.fullCost)}</b></td></tr>`).join('')}</tbody></table></div></div>`;
}

// A pop-up breakdown: a heading, then one line each, the longest lists cut short.
const tipOf = (title, lines, max = 20) => [title, ...(lines.length > max ? [...lines.slice(0, max), `and ${lines.length - max} more`] : lines.length ? lines : ['Nothing yet'])].join('\n');
const briefIn = (dept) => Object.entries(S.data?.peopleBrief || {}).filter(([, b]) => !dept || b.department === dept);
const periodOf = (id, key) => (S.data?.periodMonths || []).reduce((t, mo) => t + (S.data?.personMonths?.[id]?.[mo]?.[key] || 0), 0);
const periodText = () => (S.data?.months === 1 ? 'the last month' : `the last ${S.data?.months} months`);
const hrs = (h) => `${h < 0 ? '−' : ''}${num(Math.abs(h), 1)} h`;
// Everyone's overtime balance at the end of last week; the pop-up shows who it comes from.
function overtimeStat(o) {
  if (!o) return '';
  const lines = o.people.map((r) => `${r.name}: ${r.paid ? 'paid for overtime' : hrs(r.hours)}`);
  const when = S.data?.live && o.asAt === S.data.today ? 'today' : `at the end of ${sunday(o.asAt)}`;
  const tip = tipOf(`Overtime balances ${when}`, lines);
  const worth = o.units ? `${num(o.units, 1)} billable Units, worth ${money(o.value)} at the Unit price (not counted as revenue). ` : '';
  return stat('Unpaid overtime', `${num(o.hours, 1)} hours`, `Balances ${when}. ${worth}Paying it would cost ${money(o.cost)}`, tip);
}

// Personal development logged to PMB-24 this financial year, against the hours set aside for it.
function devStat(d, dept = undefined) {
  if (!d || !(d.planned || d.used)) return '';
  const tip = dept === undefined ? '' : tipOf(`Professional development since ${day(d.from)}`,
    briefIn(dept).filter(([, b]) => b.devPlanned || b.devUsed).sort((a, b) => b[1].devUsed - a[1].devUsed)
      .map(([, b]) => `${b.name}: ${num(b.devUsed, 1)} / ${num(b.devPlanned, 0)} h${b.devPlanned ? ` (${pct(b.devUsed / b.devPlanned)})` : ''}`));
  return stat('Professional development', `${num(d.used, 1)} of ${num(d.planned, 0)} hours`, `logged to PMB-24 since ${day(d.from)}${d.planned ? `, ${pct(d.used / d.planned)} of the year's budget` : ''}`, tip);
}

function warnPrice(x) {
  if (!x.requiredPrice || !x.pricePerUnit || x.requiredPrice <= x.pricePerUnit) return '';
  return `<small class="pf-warn" title="Revenue target ÷ planned Units">Target needs ${money(x.requiredPrice, 2)}</small>`;
}

function kpiRow(k, totalW) {
  const counts = !(k.weight > 0) ? 'Not counted' : k.score == null ? 'No figures yet' : `${Math.round((k.weight / totalW) * 100)}%`;
  return `<tr class="${k.weight > 0 ? '' : 'pf-off'}"><td><b>${esc(k.name)}</b><small class="muted" style="display:block">${esc(k.about)}</small></td><td class="pf-kv">${fmt(k.value, k.format)}</td>
    <td style="min-width:9rem">${k.score == null ? '<span class="muted small">Not enough data</span>' : `<div class="pf-mini"><span style="width:${k.score}%;background:${colourOf(k.score)}"></span></div><small>${k.score} of 100</small>`}</td>
    <td class="muted small">${fmt(k.bad, k.format)} → ${fmt(k.good, k.format)}</td><td class="muted small">${counts}</td></tr>`;
}

function chart(series, { expected = null, money: isMoney = false, key = 'units', label = 'Units delivered', extra = null } = {}) {
  const vals = series.map((s) => s[key] || 0);
  const top = Math.max(1, ...vals, expected || 0) * 1.1;
  return `<div class="pf-chart" role="img" aria-label="${esc(label)} by month"><div class="pf-plot">
      ${expected ? `<span class="pf-chart-line" style="bottom:${(expected / top) * 100}%"></span>` : ''}
      ${series.map((s) => { const tip = [monthLong(s.month), `${label}: ${isMoney ? money(s[key]) : num(s[key], 1)}`, ...(extra ? extra(s) : []), ...(expected ? [`Planned: ${num(expected, 1)}`] : [])].join('\n');
        return `<div class="pf-col" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip.replace(/\n/g, ', '))}"><span style="height:${((s[key] || 0) / top) * 100}%"></span><small>${monthName(s.month)}</small></div>`; }).join('')}
    </div></div>`;
}

function deptHtml(x) {
  if (!x) return '';
  const fg = x.figures, d = S.data;
  const peopleHere = (S.people?.people || []).filter((p) => p.department === x.id);
  const totalW = x.kpis.reduce((t, k) => t + (k.weight > 0 && k.score != null ? k.weight : 0), 0);
  const list = [...x.kpis.filter((k) => k.weight > 0), ...x.kpis.filter((k) => !(k.weight > 0))];
  const kpis = list.length ? `<div class="st-table-wrap"><table class="st-table"><thead><tr><th>Measure</th><th>Now</th><th>Score</th><th>0 → 100 at</th><th>Counts for</th></tr></thead><tbody>${list.map((k) => kpiRow(k, totalW)).join('')}</tbody></table></div>
    <p class="small" style="margin-bottom:0"><button class="linklike" data-settings="#/performance" data-pf-goto-scores>Change what counts and by how much</button></p>` : '';
  const head = `<div class="card"><div class="pf-dept-head">${face(x.score, 56)}<div><h2 style="margin:0">${esc(x.name)} <span style="color:${colourOf(x.score)}">${x.score == null ? '' : `${x.score} of 100`}</span></h2>
      <p class="muted" style="margin:.2rem 0 0">${esc(moodOf(x.score)[0])}. ${x.counted} ${x.counted === 1 ? 'person' : 'people'} counted${x.missing ? `, ${x.missing} without a salary yet` : ''}.</p></div></div>${kpis}</div>`;
  if (!x.sellable) {
    const extra = x.id === 'sales'
      ? `${stat('Quotes won', num(fg.quotesWon, 0), 'last 12 months')}${stat('Quotes lost', num(fg.quotesLost, 0), 'last 12 months')}${stat('Average order', money(fg.averageJob), 'last 12 months')}${stat('Order book', money(fg.orderBook))}${stat('Work still to do', money(fg.workToDo), 'won, not yet earned')}`
      : `${stat('Invoiced, not yet paid', money(fg.awaiting))}${stat('Sales and Operations a year', money(fg.sharedCost), 'spread over the selling departments')}`;
    const ot = overtimeStat(fg.overtime);
    return `${head}<div class="card"><h2 style="margin-top:0">Figures</h2><div class="pf-stats">${stat('Staff cost a year', money(x.headcountCost))}${stat('Expenses a year', money(x.overheads + x.directCosts))}${extra}${ot}${devStat(x.development, x.id)}</div>
      <p class="muted small">${esc(x.name)} doesn't sell time itself, so its cost is carried by Projecting, Service and Condor in proportion to their billable hours.</p></div>
      ${peopleHidden(x.id) ? '' : peopleTable(peopleHere, true)}`;
  }
  const expectedMonth = (x.capacity.units * x.settings.plannedUtilisation) / 12;
  return `${head}
    <div class="card"><h2 style="margin-top:0">${d.months === 1 ? 'Last month' : `The last ${d.months} months`}</h2>
      <div class="pf-stats">
        ${stat('Units delivered', num(fg.unitsDelivered, 1), `${num(fg.billableHours, 0)} billable hours`,
          tipOf(`Units delivered over ${periodText()}`, briefIn(x.id).map(([id, b]) => [b.name, periodOf(id, 'units'), periodOf(id, 'billable')]).sort((a, b) => b[1] - a[1]).map(([n, u, h]) => `${n}: ${num(u, 1)} Units from ${num(h, 1)} h`)))}
        ${stat('Utilisation', pct(fg.availableHours ? fg.billableHours / fg.availableHours : null), `of ${num(fg.availableHours, 0)} hours available`,
          tipOf(`Billable hours against available, ${periodText()}`, briefIn(x.id).filter(([, b]) => b.counted).map(([id, b]) => { const avail = (b.billableHours * S.data.months) / 12; const used = periodOf(id, 'billable'); return [b.name, used, avail]; })
            .sort((a, b) => (b[2] ? b[1] / b[2] : 0) - (a[2] ? a[1] / a[2] : 0)).map(([n, u, a]) => `${n}: ${num(u, 0)} of ${num(a, 0)} h (${pct(a ? u / a : null)})`)))}
        ${stat('Revenue', money(fg.revenue), fg.revenue == null ? 'none recorded yet' : `${money(fg.revenuePerUnit, 2)} per Unit delivered`,
          tipOf('Invoiced by month', x.series.filter((m) => S.data.periodMonths.includes(m.month)).map((m) => `${monthLong(m.month)}: ${money(m.revenue)}`)))}
        ${stat('Profit', money(fg.profit), `net margin ${pct(fg.netMargin)}`, fg.revenue == null ? '' : tipOf(`Profit over ${periodText()}`, [`Revenue: ${money(fg.revenue)}`,
          `Staff: −${money(x.headcountCost * S.data.months / 12)}`, `Overheads: −${money(x.overheads * S.data.months / 12)}`, `Direct costs: −${money(x.directCosts * S.data.months / 12)}`,
          `Sales and Operations: −${money(x.sharedShare * S.data.months / 12)}`, ...(x.fundShare ? [`Rewards fund: −${money(x.fundShare * S.data.months / 12)}`] : []), `Profit: ${money(fg.profit)}`]))}
        ${stat('Contribution margin', pct(fg.contributionMargin), 'before Sales, Operations and the fund')}
        ${stat('Labour cost', pct(fg.labourCostPct), 'of revenue')}
        ${stat('Revenue per head', money(fg.revenuePerHead), 'a year, at this rate')}
        ${fg.averageJob != null ? stat('Average order', money(fg.averageJob), 'last 12 months') : ''}
        ${overtimeStat(fg.overtime)}
        ${devStat(x.development, x.id)}
      </div>
      <h3>Units delivered each month</h3>${chart(x.series, { expected: expectedMonth, extra: (s) => [`Billable hours: ${num(s.billable, 1)}`, `Other hours: ${num(s.internal, 1)}`] })}
      <p class="muted small">The line is the planned ${pct(x.settings.plannedUtilisation)} of capacity: ${num(expectedMonth, 1)} Units a month.</p>
      ${x.series.some((s) => s.revenue != null) ? `<h3>Invoiced each month</h3>${chart(x.series, { key: 'revenue', money: true, label: 'Revenue' })}` : ''}
    </div>
    <div class="card"><h2 style="margin-top:0">Capacity and prices</h2>
      <div class="pf-stats">
        ${stat('Units a year', num(x.capacity.units, 0), `${num(x.capacity.units / 12, 1)} a month`,
          tipOf('Units a year', briefIn(x.id).filter(([, b]) => b.counted).sort((a, b) => b[1].units - a[1].units).map(([, b]) => `${b.name}: ${num(b.units, 0)} (${num(b.billableHours, 0)} h × ${num(b.velocity, 2)} ÷ ${S.data.settings.unitHours})`)))}
        ${stat('Engineering Units', num(x.capacity.engineeringUnits, 0), `${num(x.capacity.engineeringUnits / 12, 1)} a month, after site days and product Units`)}
        ${stat('Site days', num(x.capacity.siteDays, 0), `${num(x.capacity.siteDays / 12, 1)} a month`)}
        ${x.capacity.productUnits ? stat('Product Units', num(x.capacity.productUnits, 0), `${num(x.capacity.productUnits / 12, 1)} a month`) : ''}
        ${x.id === 'service' ? stat('Tokens', num(x.capacity.tokens, 0), `${num(x.capacity.tokens / 12, 1)} a month, ${S.data.settings.tokenHours} hours each`) : ''}
        ${stat('Billable hours', num(x.billableHours, 0), 'a year')}
      </div>
      <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th></th><th>Cost</th><th>Margin</th><th>Price</th></tr></thead><tbody>
        <tr><td>Per Unit</td><td>${money(x.costPerUnit, 2)}</td><td>${pct(x.settings.margin)}</td><td><b>${money(x.pricePerUnit, 2)}</b>${warnPrice(x)}</td></tr>
        <tr><td>Per site day</td><td>${money(x.costPerSiteDay, 2)}</td><td>${pct(x.settings.siteMargin)}</td><td><b>${money(x.pricePerSiteDay, 2)}</b></td></tr>
        ${x.id === 'projecting' ? '' : `<tr><td>Per token</td><td>${money(x.costPerToken, 2)}</td><td>${pct(x.settings.margin)}</td><td><b>${money(x.pricePerToken, 2)}</b></td></tr>`}
        <tr><td>Per hour (average)</td><td>${money(x.costPerHour, 2)}</td><td></td><td></td></tr>
      </tbody></table></div>
      <p class="muted small">Full cost ${money(x.fullCost)} a year: staff ${money(x.headcountCost)}, overheads ${money(x.overheads)}, Sales and Operations ${money(x.sharedShare)}${x.fundShare ? `, rewards fund ${money(x.fundShare)} (${money(x.fundPerUnit, 2)} per Unit)` : ''}. Direct costs of ${money(x.directCosts)} are left out of the Unit price, as hardware and licences are quoted on their own.
      ${x.requiredPrice ? ` The revenue target of ${money(x.settings.revenueTarget)} over ${num(x.plannedUnits, 0)} planned Units needs ${money(x.requiredPrice, 2)} a Unit.` : ''}
      Break-even is ${num(x.breakEvenUnits, 0)} Units a year.</p>
    </div>
    ${quotedCard(x)}
    ${peopleHidden(x.id) ? '' : peopleTable(peopleHere, false)}`;
}

// Units quoted against Units logged on finished work, and how much of the overrun was unpaid overtime.
function quotedCard(x) {
  const q = x.figures.quoted;
  if (!q) return '';
  const tip = tipOf('Most over their quote', q.worst.map((c) => `${c.key}: ${num(c.logged, 1)} Units logged against ${num(c.quoted, 1)} quoted (+${num(c.over, 1)}${c.overtimeInOver > 0.05 ? `, ${num(c.overtimeInOver, 1)} in overtime` : ''})`));
  return `<div class="card"><h2 style="margin-top:0">Quoted against logged</h2>
      <p class="muted small" style="margin-top:0">${q.categories} ${x.id === 'condor' ? 'Condor Dev tickets' : 'categories'} finished over ${periodText()}. Quotes are in hours for now, so each quoted hour is taken at the average Velocity of 1; logged time is at the Velocity of whoever logged it.</p>
      <div class="pf-stats">
        ${stat('Units quoted', num(q.quoted, 1))}
        ${stat('Units logged', num(q.logged, 1), `${pct(q.quoted ? q.logged / q.quoted : null)} of what was quoted`)}
        ${stat('Over the quote', `${num(q.over, 1)} Units`, `on ${q.overCount} of ${q.categories}, worth ${money(q.overValue)} at the Unit price`, tip)}
        ${stat('Of that, unpaid overtime', `${num(q.overtimeInOver, 1)} Units`, `${pct(q.over ? q.overtimeInOver / q.over : null)} of the overrun was logged as overtime by people not paid for it`)}
        ${stat('Under the quote', `${num(q.under, 1)} Units`, 'where less was logged than quoted')}
      </div>
      ${q.worst.length ? `<div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Most over</th><th>Quoted</th><th>Logged</th><th>Over</th><th>In overtime</th></tr></thead><tbody>
        ${q.worst.map((c) => `<tr><td>${jira(c.key)}<small class="muted" style="display:block">${esc(c.summary || '')}</small></td><td>${num(c.quoted, 1)}</td><td>${num(c.logged, 1)}</td><td>+${num(c.over, 1)}</td><td>${c.overtimeInOver > 0.05 ? num(c.overtimeInOver, 1) : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>`;
}
const jira = (key) => (H.me()?.jiraBaseUrl ? `<a href="${esc(H.me().jiraBaseUrl)}/browse/${esc(key)}" target="_blank" rel="noopener">${esc(key)}</a>` : esc(key));

// A team whose people (and pay) this viewer isn't allowed to see.
const peopleHidden = (dept) => (S.data?.hiddenPeople || S.people?.hidden || []).includes(dept);

function peopleTable(list, overhead) {
  if (!S.people) return '';
  if (!list.length) return '<div class="card"><p class="muted" style="margin:0">Nobody in this department yet. Move people here from People.</p></div>';
  return `<div class="card"><h2 style="margin-top:0">People</h2><div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Name</th><th class="pf-l">Role</th><th>Cost a year</th>${overhead ? '' : '<th>Velocity</th><th>Billable hours</th><th>Units a year</th><th>Units a month</th><th>Cost per Unit</th>'}</tr></thead>
    <tbody>${list.map((p) => `<tr class="${p.counted ? '' : 'pf-off'}"><td><button class="linklike" data-pf-person="${esc(p.account_id)}">${esc(p.name)}</button>${p.counted ? '' : `<small class="muted" style="display:block">${p.included ? 'No salary yet' : 'Not counted'}</small>`}</td><td class="pf-l">${esc(p.role || '')}</td><td>${money(p.cost)}</td>
      ${overhead ? '' : `<td>${num(p.velocity, 2)}</td><td>${num(p.billableHours, 0)}</td><td>${num(p.capacity.units, 0)}</td><td>${num(p.capacity.units / 12, 1)}</td><td>${money(p.costPerUnit, 2)}</td>`}</tr>`).join('')}</tbody></table></div></div>`;
}

function peopleHtml() {
  const P = S.people;
  if (!P) return '<div class="card"><p>Loading people…</p></div>';
  const list = P.people.filter((p) => !S.deptFilter || p.department === S.deptFilter);
  return `<div class="card">
      <div class="pf-row"><h2 style="margin:0">People in ${esc(COUNTRY_NAMES[S.country])}</h2>
        <label class="pf-period">Department <select data-pf-dept><option value="">All</option>${DEPTS.filter((k) => !peopleHidden(k)).map((k) => `<option value="${k}"${S.deptFilter === k ? ' selected' : ''}>${DEPT_NAMES[k]}</option>`).join('')}</select></label></div>
      ${(P.hidden || []).length ? `<p class="muted small">${esc(P.hidden.map((k) => DEPT_NAMES[k]).join(', '))} ${P.hidden.length === 1 ? 'isn\'t' : 'aren\'t'} shown here: their people are only open to the people named for them in the Access settings.</p>` : ''}
      <p class="muted small">Velocity is each person's cost against their department's average. Choose someone to change their pay, time split or department.</p>
      <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Name</th><th>Department</th><th>Cost a year</th><th>Velocity</th><th>Billable hours</th><th>Units a year</th><th>Units a month</th><th>Site days</th><th>Tokens</th><th>Overtime balance</th></tr></thead>
      <tbody>${list.map((p) => `<tr class="${p.counted ? '' : 'pf-off'}"><td><button class="linklike" data-pf-person="${esc(p.account_id)}">${esc(p.name)}</button><small class="muted" style="display:block">${esc([p.role, p.external ? 'Not in the hub' : '', p.counted ? '' : p.included ? 'No salary yet' : 'Not counted'].filter(Boolean).join(' · '))}</small></td>
        <td>${esc(DEPT_NAMES[p.department])}</td><td>${money(p.cost)}</td><td>${num(p.velocity, 2)}</td><td>${num(p.billableHours, 0)}</td><td>${num(p.capacity.units, 0)}</td><td>${num(p.capacity.units / 12, 1)}</td>
        <td>${num(p.capacity.siteDays, 0)}</td><td>${p.department === 'service' ? num(p.capacity.tokens, 0) : ''}</td>
        <td>${p.paidOvertime ? '<span class="muted small">Paid</span>' : S.data?.personOvertime?.[p.account_id] ? hrs(S.data.personOvertime[p.account_id].balance) : ''}</td></tr>`).join('')}</tbody></table></div>
      ${S.data?.overtime ? `<p class="muted small">Overtime balances are as they stood at the end of ${esc(sunday(S.data.overtime.asAt))}, the same balance each person sees on their time logs, and move on once a week.</p>` : ''}
      <form class="pf-inline" data-pf-add-person style="margin-top:1rem"><input name="name" placeholder="Someone who isn't in the hub" maxlength="120" aria-label="Name" required><input name="role" placeholder="Job title" maxlength="80" aria-label="Job title">
        <select name="department" aria-label="Department">${DEPTS.filter((k) => !peopleHidden(k)).map((k) => `<option value="${k}">${DEPT_NAMES[k]}</option>`).join('')}</select><button class="btn" type="submit">Add</button></form>
      <p class="muted small">For people with no hub account, such as outsourced engineers. They count in costs and capacity, but have no time logged.</p>
      ${P.elsewhere ? `<p class="muted small">${P.elsewhere} ${P.elsewhere === 1 ? 'person has' : 'people have'} been moved to ${S.country === 'uk' ? 'Africa' : 'the UK'} and ${P.elsewhere === 1 ? 'is' : 'are'} listed there.</p>` : ''}
    </div>`;
}

const FIELD_GROUPS = [
  ['Cost a year', [['salary', 'Base salary'], ['bonus', 'Bonus provision'], ['employer_tax', 'Employer NI / UIF'], ['pension', 'Pension'], ['training', 'External training'], ['other_cost', 'Other costs (vehicle, equipment)']], 'money'],
  ['Time off (days a year)', [['holidays', 'Holidays'], ['stat_holidays', 'Bank holidays']], 'days'],
  ['Time not billed (hours a year)', [['prof_dev_h', 'Professional development'], ['mentoring_h', 'Mentoring'], ['sales_support_h', 'Sales support'], ['testing_h', 'Testing'], ['management_h', 'Team management']], 'hours'],
  ['Sold time (a year)', [['site_days', 'Site days'], ['product_units', 'Product Units (Condor and StoraWeigh functional Units)']], 'sold'],
];

function personHtml() {
  const { person: p, months, log } = S.person;
  const s = S.people?.settings || S.data.settings;
  const v = p.velocity;
  const unitsOf = (h) => (v && h ? `<span class="muted small">${num((h * v) / s.unitHours, 1)} Units</span>` : '');
  const field = (k, label, kind) => {
    const val = p[k] == null ? '' : p[k];
    const ph = kind === 'days' ? (k === 'holidays' ? s.holidays : s.statHolidays) : '';
    const hint = k === 'prof_dev_h' && p.devUsedH ? `<span class="muted small">${num(p.devUsedH, 1)} logged to PMB-24 since ${day(p.devYearFrom)}</span>` : k === 'holidays' && !p.external ? '<span class="muted small">Shared with their employee details</span>' : kind === 'hours' ? unitsOf(p[k]) : kind === 'sold' && k === 'site_days' && p[k] ? ` <span class="muted small">${num(p[k] * s.siteDayHours, 0)} hours</span>` : '';
    return `<label class="pf-field"><span>${esc(label)}</span><input type="number" step="any" min="0" name="${k}" value="${esc(String(val))}"${ph !== '' ? ` placeholder="${ph}"` : ''} inputmode="decimal">${hint ? `<small>${hint}</small>` : ''}</label>`;
  };
  const vh = (p.velocityHistory || []).slice().reverse();
  return `<div class="card"><button class="linklike" data-pf-back>← Back</button>
      <div class="pf-row" style="margin-top:.5rem"><h2 style="margin:0">${esc(p.name)}</h2><span class="muted">${esc(DEPT_NAMES[p.department])}${p.role ? ` · ${esc(p.role)}` : ''}</span></div>
      <div class="pf-stats" style="margin-top:.75rem">
        ${stat('Cost a year', money(p.cost))}
        ${stat('Velocity', num(v, 2), p.counted && p.sellable ? 'own cost ÷ department average' : p.sellable ? 'once a salary is in' : 'doesn\'t sell time',
          v ? tipOf('Velocity', [`Their cost: ${money(p.cost)}`, `${DEPT_NAMES[p.department]} average: ${money(S.people?.deptPrices?.[p.department]?.avgCost)}`, `${money(p.cost)} ÷ ${money(S.people?.deptPrices?.[p.department]?.avgCost)} = ${num(v, 3)}`]) : '')}
        ${stat('Billable hours', num(p.billableHours, 0), `of ${num(p.workingHours, 0)} working hours`, tipOf('Billable hours a year', [`Working days: ${num(p.days, 1)} (${S.people?.settings?.workDays ?? 260} less holidays and bank holidays)`,
          `Working hours: ${num(p.workingHours, 1)}`, ...[['prof_dev_h', 'Professional development'], ['mentoring_h', 'Mentoring'], ['sales_support_h', 'Sales support'], ['testing_h', 'Testing'], ['management_h', 'Team management']]
            .filter(([k]) => p[k]).map(([k, l]) => `${l}: −${num(p[k], 1)}`), `Billable: ${num(p.billableHours, 1)}`]))}
        ${stat('Units a year', num(p.capacity.units, 0), `${num(p.capacity.units / 12, 1)} a month`, v ? tipOf('Units a year', [`${num(p.billableHours, 1)} billable hours × ${num(v, 3)} Velocity ÷ ${s.unitHours}`,
          ...(p.capacity.siteDays ? [`Site days: ${num(p.capacity.siteDays, 0)}`] : []), ...(p.capacity.productUnits ? [`Product Units: ${num(p.capacity.productUnits, 0)}`] : []),
          p.department === 'service' ? `Tokens: ${num(p.capacity.tokens, 0)}` : `Engineering Units: ${num(p.capacity.engineeringUnits, 1)}`]) : '')}
        ${p.department === 'service' ? stat('Tokens a year', num(p.capacity.tokens, 0), `${num(p.capacity.tokens / 12, 1)} a month`) : stat('Engineering Units', num(p.capacity.engineeringUnits, 0), `${num(p.capacity.engineeringUnits / 12, 1)} a month`)}
        ${stat('Cost per Unit', money(p.costPerUnit, 2))}
        ${devStat({ planned: p.prof_dev_h || 0, used: p.devUsedH || 0, from: p.devYearFrom })}
        ${(() => { const x = S.person.xp; if (!x) return '';
          return stat('XP from Velocity', `×${num(x.week, 2)}`, x.enough ? `Figure now ×${num(x.now, 2)} from ${x.jobs} finished ${x.jobs === 1 ? 'job' : 'jobs'}${x.on ? '' : ' (not in use)'}` : 'Not enough finished, quoted work yet',
            x.list?.length ? tipOf('Units quoted for their part ÷ Units their time took', [...x.list.map((j) => `${j.key}: ${num(j.earned, 1)} ÷ ${num(j.paid, 1)}`), `Altogether: ${num(x.earned, 1)} ÷ ${num(x.paid, 1)} = ${num(x.raw, 3)}`]) : ''); })()}
      ${(() => { const o = S.person.overtime;
        if (p.paidOvertime) return stat('Overtime', 'Paid', 'so it isn\'t counted as unpaid');
        if (!o) return '';
        const worth = o.units ? `${num(o.units, 1)} billable Units, worth ${money(o.value)} (not counted as revenue). ` : '';
        return stat('Overtime balance', hrs(o.balance), o.balance > 0 ? `At the end of ${sunday(o.asAt)}. ${worth}Paying it would cost ${money(o.cost)}` : `At the end of ${sunday(o.asAt)}`); })()}
      </div>
      ${p.capacity.overbooked ? '<p class="pf-warn">Site days and product Units take up more than this person\'s billable time.</p>' : ''}
    </div>
    <form class="card pf-form" data-pf-person-form="${esc(p.account_id)}">
      <h2 style="margin-top:0">Details</h2>
      <div class="pf-grid">
        <label>Department<select name="department">${DEPTS.map((k) => `<option value="${k}"${p.department === k ? ' selected' : ''}>${DEPT_NAMES[k]}</option>`).join('')}</select></label>
        <label>Country<select name="country">${Object.entries(COUNTRY_NAMES).map(([k, l]) => `<option value="${k}"${p.country === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        ${p.external ? `<label>Name<input name="name" value="${esc(p.name)}" maxlength="120" required></label><label>Job title<input name="role" value="${esc(p.role || '')}" maxlength="80"></label>`
          : `<label>Job title<input value="${esc(p.role || '')}" disabled><small class="muted">From their employee details</small></label>`}
        <div class="pf-checks"><label class="pf-check"><input type="checkbox" name="included"${p.included ? ' checked' : ''}> Count in the figures</label>
        <label class="pf-check"><input type="checkbox" name="paidOvertime"${p.paidOvertime ? ' checked' : ''}> Paid for overtime</label></div>
      </div>
      ${FIELD_GROUPS.map(([title, fields, kind]) => `<h3>${esc(title)}${kind === 'money' ? ` <span class="muted small">(${sym()})</span>` : ''}</h3><div class="pf-grid">${fields.map(([k, l]) => field(k, l, kind)).join('')}</div>`).join('')}
      <p class="muted small">Blank holidays use the ${s.holidays} and ${s.statHolidays} days in the settings. Whatever billable time is left after site days and product Units is ${p.department === 'service' ? `tokens of ${s.tokenHours} hours` : 'engineering Units'}.</p>
      <label>Notes<textarea name="notes" rows="2" maxlength="500">${esc(p.notes || '')}</textarea></label>
      <div class="row" style="margin-top:1rem"><button class="btn" type="submit">Save</button>${p.external ? `<button class="btn danger" type="button" data-pf-remove-person="${esc(p.account_id)}">Remove</button>` : ''}${p.updated_at ? `<span class="muted small">Last changed ${esc(when(p.updated_at))}${p.updated_by ? ` by ${esc(p.updated_by)}` : ''}</span>` : ''}</div>
    </form>
    <div class="card"><h2 style="margin-top:0">Units delivered each month</h2>${chart(months, { expected: p.capacity.units / 12, extra: (m) => [`Billable hours: ${num(m.billable, 1)}`, `Other hours: ${num(m.internal, 1)}`] })}
      <p class="muted small">Billable time on customer and service work${p.department === 'condor' ? ' and Condor development' : ''}, at the Velocity in force at the time. The line is a twelfth of a year's capacity.</p>
      <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Month</th><th>Billable hours</th><th>Other hours</th><th>Units</th></tr></thead><tbody>
        ${months.slice().reverse().map((m) => `<tr><td>${esc(monthLong(m.month))}</td><td>${num(m.billable, 1)}</td><td>${num(m.internal, 1)}</td><td>${num(m.units, 1)}</td></tr>`).join('')}</tbody></table></div></div>
    ${S.person.overtime?.weeks?.length ? `<div class="card"><h2 style="margin-top:0">Overtime balance by week</h2>
      <div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Week of</th><th>Change</th><th>Balance at the end</th></tr></thead><tbody>
        ${S.person.overtime.weeks.map((w) => `<tr><td>${esc(day(w.monday))}</td><td>${w.change ? hrs(w.change) : '0'}</td><td>${hrs(w.balance)}</td></tr>`).join('')}</tbody></table></div>
      ${(() => { const h = S.person.overtime.holiday; if (!h?.allowanceSeconds) return ''; const dd = (x) => num(x / h.dailySeconds, 1);
        return `<p class="muted small">Holiday in ${h.year}, to the end of last week: ${dd(h.usedSeconds)} of ${dd(h.allowanceSeconds)} days${h.overSeconds ? `, ${num(h.overSeconds / 3600, 1)} hours over and taken as time off in lieu` : ''}.</p>`; })()}</div>` : ''}
    <div class="card"><h2 style="margin-top:0">Velocity over time</h2>
      ${vh.length ? `<ul class="pf-list">${vh.map((h) => `<li><b>${num(h.velocity, 3)}</b> from ${esc(day(h.from))}</li>`).join('')}</ul>` : '<p class="muted">Recorded once a salary is entered.</p>'}
      <p class="muted small">Time keeps the Velocity it was logged at, so a pay change counts from the day it's made.</p></div>
    ${log.length ? `<div class="card"><h2 style="margin-top:0">Changes</h2><ul class="pf-list">${log.map((l) => `<li><b>${esc(l.action)}</b> by ${esc(l.actor_name || '')} on ${esc(when(l.at))}<small class="muted" style="display:block">${esc(l.changes.map((c) => c.label).join(', '))}</small></li>`).join('')}</ul></div>` : ''}`;
}

function fundHtml() {
  const f = S.data.fund, t = f.totals;
  const picks = (list) => list.map((x) => `${esc(x.name)}${x.times > 1 ? ` ×${x.times}` : ''}`).join(', ') || '—';
  return `<div class="card"><h2 style="margin-top:0">XP rewards fund</h2>
      <p class="muted" style="margin-top:0">What the rewards would cost if everyone took the best they could. Cash is money paid out. Time off costs nothing up front but takes Units out of capacity, shown at what those Units cost to provide.</p>
      <div class="pf-fund">
        <div><h3>If everyone redeemed today</h3><div class="pf-stats">${stat('Cash', money(t.now.cash))}${stat('Time off', `${num(t.now.units, 1)} Units`, `${num(t.now.hours, 0)} hours, worth ${money(t.now.unitValue)} at cost`)}</div></div>
        <div><h3>Worst case over the next 12 months</h3><div class="pf-stats">${stat('Cash', money(t.year.cash))}${stat('Time off', `${num(t.year.units, 1)} Units`, `${num(t.year.hours, 0)} hours, worth ${money(t.year.unitValue)} at cost`)}</div></div>
      </div>
      <p class="small">${f.basis === 'none' ? 'The fund isn\'t added to prices.' : `${f.basis === 'now' ? 'Today\'s' : 'The 12-month'} cash figure of ${money(f.cashForPrice)} is ${f.inPrice ? 'spread over the selling departments\' Units and included in their prices' : 'shown but not added to prices'}.`} Time off is never added to prices, as it's capacity lost rather than money spent.</p>
      <p class="muted small">The 12 months assume each person earns the XP they earned over the last year${S.data.settings.fund.growth !== 1 ? `, times ${S.data.settings.fund.growth}` : ''}, and spends all of it, as well as what they have now. Cash assumes they take the dearest reward they can each time, as often as each reward allows. Time off assumes they take the most days their XP buys, up to ${S.data.settings.fund.maxTimeOffDays} days. Each is worked out as if the XP went only on that kind of reward, so the two together are more than anyone could actually take.
      ${f.unpriced.length ? ` Not priced yet, so not counted: ${esc(f.unpriced.map((u) => u.name).join(', '))}. A value can be set in the settings.` : ''}</p></div>
    <div class="card"><h2 style="margin-top:0">By person</h2><div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Name</th><th>Level</th><th>XP now</th><th>XP a year</th><th>Cash today</th><th>Time off today</th><th>Cash, 12 months</th><th>Time off, 12 months</th></tr></thead>
      <tbody>${f.people.map((r) => `<tr><td>${esc(r.name)}<small class="muted" style="display:block">${esc(DEPT_NAMES[r.department])}${r.year.cashPicks.length || r.year.timePicks.length ? ` · 12 months: ${picks([...r.year.cashPicks, ...r.year.timePicks])}` : ''}</small></td><td>${num(r.level, 0)}</td><td>${num(r.xpNow, 0)}</td><td>${num(r.xpYear, 0)}</td>
        <td>${money(r.now.cash)}</td><td>${num(r.now.units, 1)} Units</td><td>${money(r.year.cash)}</td><td>${num(r.year.units, 1)} Units</td></tr>`).join('')}</tbody></table></div></div>`;
}

// ---------- settings ----------

function settingsHtml() {
  const z = S.set;
  if (!z) return `<div class="pf">${errHtml()}<div class="card"><p>The settings couldn't be loaded.</p></div></div>`;
  return `<div class="pf">${errHtml()}
    <div class="pf-head">${countrySwitch()}<span class="muted small">Settings are kept separately for the UK and Africa. Africa is in rand.</span></div>
    <nav class="st-tabs" aria-label="Performance settings">${SET_TABS.map(([k, l]) => `<button class="st-tab${S.setTab === k ? ' on' : ''}" data-pf-settab="${k}">${l}</button>`).join('')}</nav>
    ${({ general: setGeneral, departments: setDepts, scores: setScores, fund: setFund, xp: setXp, expenses: setExpenses, revenue: setRevenue, access: setAccess })[S.setTab]()}
  </div>`;
}
const inp = (name, value, { step = 'any', min = 0, max = '', suffix = '' } = {}) => `<span class="pf-cell"><input type="number" name="${name}" value="${value == null ? '' : esc(String(value))}" step="${step}" min="${min}"${max !== '' ? ` max="${max}"` : ''} inputmode="decimal">${suffix ? `<span class="muted small"> ${suffix}</span>` : ''}</span>`;

function setGeneral() {
  const s = S.set.settings;
  const row = (name, label, hint) => `<label>${esc(label)}${inp(name, s[name])}<small class="muted" style="display:block">${esc(hint)}</small></label>`;
  return `<form class="card pf-form" data-pf-setform="general"><h2 style="margin-top:0">General</h2><div class="pf-grid">
      ${row('unitHours', 'Hours in a Unit', 'A standard working day.')}
      ${row('siteDayHours', 'Hours in a site day', 'Site days are priced on these hours.')}
      ${row('tokenHours', 'Hours in a service token', 'Tokens are sold in blocks of this many hours.')}
      ${row('workDays', 'Working days in a year', 'Before holidays.')}
      ${row('holidays', 'Holidays', 'Days a year, unless set for the person.')}
      ${row('statHolidays', 'Bank holidays', 'Days a year, unless set for the person.')}
      ${row('overtimePayRate', 'Overtime pay rate', 'What paying overtime would cost, as a multiple of normal pay: 1 for flat rate, 1.5 for time and a half.')}
    </div><div class="row" style="margin-top:1rem"><button class="btn" type="submit">Save</button></div></form>`;
}

function setDepts() {
  const s = S.set.settings;
  return `<form class="card pf-form" data-pf-setform="departments"><h2 style="margin-top:0">Departments</h2>
      <p class="muted small" style="margin-top:0">Margins are the share of the price that's profit: a 69% margin makes the price cost ÷ 0.31. Planned utilisation is the share of capacity expected to be sold. The revenue target is for a year; a price below what the target needs is flagged.</p>
      <div class="st-table-wrap"><table class="st-table"><thead><tr><th>Department</th><th>Margin per Unit and token</th><th>Margin per site day</th><th>Planned utilisation</th><th>Revenue target a year (${sym()})</th><th>Weight in Overall</th></tr></thead><tbody>
      ${S.set.departments.map((d) => { const x = s.departments[d.id]; return `<tr><td>${esc(d.name)}</td>
        <td>${d.sellable ? inp(`${d.id}.margin`, Math.round(x.margin * 1000) / 10, { max: 95, suffix: '%' }) : ''}</td>
        <td>${d.sellable ? inp(`${d.id}.siteMargin`, Math.round(x.siteMargin * 1000) / 10, { max: 95, suffix: '%' }) : ''}</td>
        <td>${d.sellable ? inp(`${d.id}.plannedUtilisation`, Math.round(x.plannedUtilisation * 1000) / 10, { max: 100, suffix: '%' }) : ''}</td>
        <td>${d.sellable ? inp(`${d.id}.revenueTarget`, x.revenueTarget) : ''}</td>
        <td>${inp(`${d.id}.overallWeight`, x.overallWeight, { max: 100 })}</td></tr>`; }).join('')}
      </tbody></table></div><div class="row" style="margin-top:1rem"><button class="btn" type="submit">Save</button></div></form>`;
}

function setScores() {
  const s = S.set.settings, K = S.set.kpis;
  const asShown = (k, v) => (K[k].format === 'pct' ? Math.round(v * 1000) / 10 : v);
  const unit = (k) => (K[k].format === 'pct' ? '%' : K[k].format === 'x' ? '×' : K[k].format);
  return `<form class="card pf-form" data-pf-setform="scores"><h2 style="margin-top:0">Scores</h2>
      <p class="muted small" style="margin-top:0">A department's score is the weighted average of its measures. Give the measures that matter most a bigger weight, and 0 to leave one out. Weights are relative: 30 and 10 means the first counts three times as much. Measures with no figures yet are skipped until they have some.</p>
      ${S.set.departments.map((d) => `<h3>${esc(d.name)}</h3><div class="pf-grid">${Object.keys(s.weights[d.id]).map((k) => `<label>${esc(K[k].name)} weight${inp(`w.${d.id}.${k}`, s.weights[d.id][k], { max: 100 })}</label>`).join('')}</div>`).join('')}
      <h3>Where each measure scores 0 and 100</h3>
      <p class="muted small" style="margin-top:0">Each measure scores 0 at the first figure and 100 at the second, in a straight line between. Set them to the targets the directors want to hit.</p>
      <div class="st-table-wrap"><table class="st-table"><thead><tr><th>Measure</th><th>Scores 0 at</th><th>Scores 100 at</th></tr></thead><tbody>
      ${Object.keys(K).map((k) => { const t = s.thresholds[k] || K[k]; return `<tr><td>${esc(K[k].name)}<small class="muted" style="display:block">${esc(K[k].about)}</small></td>
        <td>${inp(`t.${k}.bad`, asShown(k, t.bad), { min: '', suffix: unit(k) })}</td><td>${inp(`t.${k}.good`, asShown(k, t.good), { min: '', suffix: unit(k) })}</td></tr>`; }).join('')}
      </tbody></table></div><div class="row" style="margin-top:1rem"><button class="btn" type="submit">Save</button></div></form>`;
}

function setFund() {
  const f = S.set.settings.fund;
  return `<form class="card pf-form" data-pf-setform="fund"><h2 style="margin-top:0">Rewards fund</h2>
      <div class="pf-grid">
        <label>Price with<select name="basis"><option value="yearly"${f.basis === 'yearly' ? ' selected' : ''}>The worst case over 12 months</option><option value="now"${f.basis === 'now' ? ' selected' : ''}>Everyone redeeming today</option><option value="none"${f.basis === 'none' ? ' selected' : ''}>Nothing</option></select></label>
        <label class="pf-check"><input type="checkbox" name="inPrice"${f.inPrice ? ' checked' : ''}> Add the cash to the Unit price</label>
        <label>XP over the next year${inp('growth', f.growth, { max: 5, suffix: '× last year\'s' })}</label>
        <label>Most days off a person takes in a year${inp('maxTimeOffDays', f.maxTimeOffDays, { max: 100 })}</label>
      </div>
      <h3>What each money reward costs (${sym()})</h3>
      <p class="muted small" style="margin-top:0">Rewards set to 0 aren't counted, so a pay review or equity award can be left out until there's a figure for it.</p>
      <div class="pf-grid">${S.set.rewards.map((r) => `<label>${esc(r.name)}${inp(`v.${r.id}`, f.values[r.id])}</label>`).join('')}</div>
      <div class="row" style="margin-top:1rem"><button class="btn" type="submit">Save</button></div></form>`;
}

function setExpenses() {
  const z = S.set;
  const deptSel = (v) => `<select name="department">${z.departments.map((d) => `<option value="${d.id}"${v === d.id ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select>`;
  const catSel = (v) => `<select name="category">${z.expenseCategories.map((c) => `<option${v === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
  const total = (id) => z.expenses.filter((e) => e.department === id).reduce((t, e) => t + e.annual, 0);
  return `<div class="card"><h2 style="margin-top:0">Expenses</h2>
      <p class="muted small" style="margin-top:0">Yearly running costs by department. Direct costs (hardware and licences bought for jobs) count towards margins but not the Unit price. Sales and Operations expenses are spread over the selling departments.</p>
      ${z.departments.map((d) => { const list = z.expenses.filter((e) => e.department === d.id); return `<h3>${esc(d.name)} <span class="muted small">${money(total(d.id))} a year</span></h3>
        ${list.length ? `<div class="st-table-wrap"><table class="st-table"><thead><tr><th>Expense</th><th>Category</th><th>A year (${sym()})</th><th></th></tr></thead><tbody>
        ${list.map((e) => `<tr><td colspan="4"><form class="pf-inline" data-pf-expense="${e.id}"><input name="name" value="${esc(e.name)}" maxlength="120" aria-label="Expense">${catSel(e.category)}${deptSel(e.department)}<input type="number" step="any" min="0" name="annual" value="${e.annual}" aria-label="A year"><button class="btn secondary" type="submit">Save</button><button class="btn danger" type="button" data-pf-expense-remove="${e.id}">Remove</button></form></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted small">None yet.</p>'}`; }).join('')}
    </div>
    <form class="card pf-form" data-pf-expense="new"><h2 style="margin-top:0">Add an expense</h2><div class="pf-grid">
      <label>Expense<input name="name" maxlength="120" required></label><label>Category${catSel('Other')}</label><label>Department${deptSel('projecting')}</label><label>A year (${sym()})<input type="number" step="any" min="0" name="annual" required></label>
    </div><div class="row" style="margin-top:1rem"><button class="btn" type="submit">Add</button></div></form>`;
}

function setRevenue() {
  const z = S.set;
  const sell = z.departments.filter((d) => d.sellable);
  return `<div class="card"><h2 style="margin-top:0">Revenue</h2>
      <p class="muted small" style="margin-top:0">A figure added here for a department and month replaces what was invoiced for it that month.</p>
      ${z.revenue.length ? `<div class="st-table-wrap"><table class="st-table"><thead><tr><th>Month</th><th>Department</th><th>Amount (${sym()})</th><th>Note</th><th></th></tr></thead><tbody>
      ${z.revenue.map((r) => `<tr><td>${esc(monthLong(r.month))}</td><td>${esc(DEPT_NAMES[r.department])}</td><td>${money(r.amount, 2)}</td><td>${esc(r.note || '')}</td><td><button class="btn danger" type="button" data-pf-revenue-remove="${r.id}">Remove</button></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted small">Nothing added yet.</p>'}</div>
    <form class="card pf-form" data-pf-revenue="new"><h2 style="margin-top:0">Add revenue</h2><div class="pf-grid">
      <label>Month<input type="month" name="month" required></label>
      <label>Department<select name="department">${sell.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></label>
      <label>Amount (${sym()})<input type="number" step="any" name="amount" required></label><label>Note<input name="note" maxlength="200"></label>
    </div><div class="row" style="margin-top:1rem"><button class="btn" type="submit">Add</button></div></form>`;
}

// XP from Velocity: each person's XP rate follows how their finished work compares with its quotes.
function setXp() {
  const X = S.xp;
  if (!X) return '<div class="card"><p>Loading…</p></div>';
  const st = X.settings;
  const dis = X.isAdmin ? '' : ' disabled';
  const f = (v) => `×${num(v, 2)}`;
  const people = X.people.slice().sort((a, b) => (b.enough - a.enough) || a.name.localeCompare(b.name));
  return `<form class="card pf-form" data-pf-xpform><h2 style="margin-top:0">XP from Velocity</h2>
      <p class="muted small" style="margin-top:0">Each person's XP rate is multiplied by how their finished work has compared with what was quoted for it: the quoted Units of every category finished in the last ${st.months} months, shared between the people who worked on it by their part of the time, divided by the Units their time took (hours at their Velocity). An accepted dispute's estimate counts as the quote, and time covered by an agreed modifier is left out. It's worked out each Monday and held for the week. Time keeps the figure it was logged with, so changes only ever apply from then on, and XP already earned never moves.</p>
      <label class="pf-check"><input type="checkbox" name="on"${st.on ? ' checked' : ''}${dis}> Use it for XP</label>
      <div class="pf-grid">
        <label>Lowest<input type="number" name="floor" step="0.01" min="0.5" max="1" value="${st.floor}"${dis}><small class="muted">The least it can take XP down to.</small></label>
        <label>Highest<input type="number" name="ceiling" step="0.01" min="1" max="2" value="${st.ceiling}"${dis}><small class="muted">The most it can lift XP to.</small></label>
        <label>Months of finished work<input type="number" name="months" step="1" min="1" max="12" value="${st.months}"${dis}></label>
        <label>Hours needed<input type="number" name="minHours" step="1" min="0" value="${st.minHours}"${dis}><small class="muted">On finished, quoted work, before it counts. Until then it's ×1.</small></label>
        <label>Jobs needed<input type="number" name="minJobs" step="1" min="1" value="${st.minJobs}"${dis}></label>
      </div>
      ${X.isAdmin ? '<div class="row" style="margin-top:1rem"><button class="btn" type="submit">Save</button><button class="btn secondary" type="button" data-pf-xp-now>Work this week\'s out again</button></div>' : '<p class="muted small">Only admins can change these.</p>'}
      ${X.weekOf ? `<p class="muted small">This week's figures were worked out for the week of ${esc(day(X.weekOf))}${st.on ? '' : ', but aren\'t being used yet'}.</p>` : ''}
    </form>
    <div class="card"><h2 style="margin-top:0">Everyone's figure</h2>
      ${people.length ? `<div class="st-table-wrap"><table class="st-table pf-num"><thead><tr><th>Name</th><th>Jobs</th><th>Hours</th><th>Units quoted for their part</th><th>Units their time took</th><th>Ratio</th><th>Figure now</th><th>This week's XP</th></tr></thead><tbody>
        ${people.map((p) => `<tr class="${p.enough ? '' : 'pf-off'}"><td><span tabindex="0" data-tip="${esc(tipOf('Finished jobs', p.jobsList.map((j) => `${j.key}: ${num(j.earned, 1)} quoted ÷ ${num(j.paid, 1)} taken`)))}">${esc(p.name)}</span>${p.enough ? '' : '<small class="muted" style="display:block">Not enough yet</small>'}</td>
          <td>${p.jobs}</td><td>${num(p.hours, 0)}</td><td>${num(p.earned, 1)}</td><td>${num(p.paid, 1)}</td><td>${p.raw == null ? '—' : num(p.raw, 2)}</td><td>${f(p.now)}</td><td>${f(p.week)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="muted">Nobody has finished quoted work in the window yet.</p>'}
      <p class="muted small">Units here are in hours at Velocity, so the ratio is the same whatever a Unit's length. Hover over a name for their jobs.</p></div>`;
}

function setAccess() {
  const a = S.set.access;
  const have = new Set(a.people.map((p) => p.id));
  return `<div class="card"><h2 style="margin-top:0">Who can open Performance</h2>
      <p class="muted small" style="margin-top:0">Only the people listed here, and hub admins. Everyone listed can see and change everyone's figures, including pay, and can add or remove others.</p>
      ${a.people.length ? `<ul class="pf-list">${a.people.map((p) => `<li class="pf-row"><span>${esc(p.name)}</span><button class="btn danger" type="button" data-pf-access-remove="${esc(p.id)}">Remove</button></li>`).join('')}</ul>` : '<p class="muted">Nobody yet besides hub admins.</p>'}
      <form class="pf-inline" data-pf-access-add style="margin-top:1rem"><select name="person" aria-label="Person to add"><option value="">Choose someone…</option>${a.everyone.filter((p) => !have.has(p.id)).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select><button class="btn" type="submit">Add</button></form>
    </div>
    ${peopleAccessHtml()}`;
}

// Who sees each team's people: names, pay, Velocity and each person's own page.
function peopleAccessHtml() {
  const pa = S.set.peopleAccess;
  if (!pa) return '';
  const pool = S.set.access.people;
  const rows = [...['all'], ...DEPTS].map((k) => {
    const list = pa.departments[k] || [];
    const have = new Set(list.map((p) => p.id));
    const title = k === 'all' ? 'Every team (directors)' : DEPT_NAMES[k];
    return `<div class="pf-team-access"><h3 style="margin:.8rem 0 .3rem">${esc(title)}</h3>
      ${list.length ? `<ul class="pf-list">${list.map((p) => `<li class="pf-row"><span>${esc(p.name)}</span>${pa.canChange ? `<button class="btn danger" type="button" data-pf-people-remove="${k}|${esc(p.id)}">Remove</button>` : ''}</li>`).join('')}</ul>`
        : `<p class="muted small" style="margin:0">${k === 'all' ? 'Nobody named' : 'Nobody named: only developers and those who see every team'}</p>`}
      ${pa.canChange ? `<form class="pf-inline" data-pf-people-add="${k}" style="margin-top:.4rem"><select name="person" aria-label="Person who can see ${esc(title)} people"><option value="">Choose someone…</option>${pool.filter((p) => !have.has(p.id)).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select><button class="btn" type="submit">Add</button></form>` : ''}</div>`;
  }).join('');
  return `<div class="card"><h2 style="margin-top:0">Who can see each team's people</h2>
      <p class="muted small" style="margin-top:0">Everyone with Performance sees every team's figures. A team's People (names, pay, Velocity and each person's own page) are open only to the people named for that team, those named under Every team (the directors) and developers. Nobody else sees them, hub admins and Management included.${pa.canChange ? '' : ' Only hub admins, developers and directors can change this.'}</p>
      ${rows}</div>`;
}

// ---------- events ----------

async function act(fn, ok) {
  if (S.busy) return;
  S.busy = true;
  try { await fn(); if (ok) H.toast(ok); await refresh(); }
  catch (err) { H.toast(err.message); }
  finally { S.busy = false; }
}

function onClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.pfCountry) { if (S.country === t.dataset.pfCountry) return; S.country = t.dataset.pfCountry; S.personId = null; S.person = null; S.people = null; refresh(); return; }
  if (t.dataset.pfTab) { S.tab = t.dataset.pfTab; S.personId = null; S.person = null; if (((DEPTS.includes(S.tab) || S.tab === 'people') && !S.people) || (S.tab === 'workload' && S.workload?.country !== S.country)) { refresh(); return; } redraw(); return; }
  if (t.dataset.pfPerson) { S.personId = t.dataset.pfPerson; refresh().then(() => window.scrollTo(0, 0)); return; }
  if (t.hasAttribute('data-pf-goto-scores')) { S.setTab = 'scores'; return; }
  if (t.hasAttribute('data-pf-refresh')) {
    if (S.busy) return;
    S.busy = true; redraw();
    post('refresh').then((r) => { S.live = true; S.liveAt = r.at; if (r.timeError || r.wipError) H.toast('Some figures couldn\'t be fetched, so they may be a few minutes old.'); })
      .catch((err) => H.toast(err.message)).finally(async () => { S.busy = false; await refresh(); });
    return;
  }
  if (t.hasAttribute('data-pf-weekly')) { S.live = false; S.liveAt = null; refresh(); return; }
  if (t.dataset.pfRemovePerson) {
    if (!confirmRemove()) return;
    act(async () => { await post('person-remove', { accountId: t.dataset.pfRemovePerson }); S.personId = null; S.person = null; }, 'Removed');
    return;
  }
  if (t.hasAttribute('data-pf-back')) { S.personId = null; S.person = null; redraw(); return; }
  if (t.dataset.pfSettab) { S.setTab = t.dataset.pfSettab; redraw(); return; }
  if (t.hasAttribute('data-pf-xp-now')) { act(() => post('xp-now'), 'Worked out again for this week'); return; }
  if (t.dataset.pfExpenseRemove) { act(() => post('expense-remove', { id: t.dataset.pfExpenseRemove }), 'Removed'); return; }
  if (t.dataset.pfRevenueRemove) { act(() => post('revenue-remove', { id: t.dataset.pfRevenueRemove }), 'Removed'); return; }
  if (t.dataset.pfPeopleRemove) {
    const [k, id] = t.dataset.pfPeopleRemove.split('|');
    const ids = (S.set.peopleAccess.departments[k] || []).map((p) => p.id).filter((x) => x !== id);
    act(() => post('people-access', { departments: { [k]: ids } }), 'Changed');
    return;
  }
  if (t.dataset.pfAccessRemove) {
    const people = S.set.access.people.map((p) => p.id).filter((id) => id !== t.dataset.pfAccessRemove);
    act(() => post('access', { people }), 'Access changed');
  }
}

function confirmRemove() { return window.confirm('Remove this person from Performance?'); }

function onChange(e) {
  if (e.target.matches('[data-pf-months]')) { S.months = Number(e.target.value); refresh(); }
  if (e.target.matches('[data-pf-dept]')) { S.deptFilter = e.target.value; redraw(); }
}
function onInput() { /* nothing live yet */ }

const val = (form, name) => form.elements[name]?.value ?? '';
const n = (v) => (v === '' || v == null ? null : Number(v));
const fromPct = (v) => (v === '' ? null : Number(v) / 100);

function onSubmit(e) {
  const form = e.target;
  if (form.dataset.pfPersonForm) {
    e.preventDefault();
    const body = { accountId: form.dataset.pfPersonForm, department: val(form, 'department'), country: val(form, 'country'), included: form.elements.included.checked,
      paidOvertime: form.elements.paidOvertime.checked, notes: val(form, 'notes') };
    if (form.elements.name) { body.name = val(form, 'name'); body.role = val(form, 'role'); }
    for (const [, fields] of FIELD_GROUPS) for (const [k] of fields) body[k] = n(val(form, k));
    const moved = body.country !== S.country;
    act(async () => { await post('person', body); if (moved) { S.personId = null; S.person = null; } }, moved ? `Saved, and moved to ${COUNTRY_NAMES[body.country]}` : 'Saved');
    return;
  }
  if (form.hasAttribute('data-pf-xpform')) {
    e.preventDefault();
    act(async () => { await post('xp', { on: form.elements.on.checked, floor: val(form, 'floor'), ceiling: val(form, 'ceiling'), months: val(form, 'months'), minHours: val(form, 'minHours'), minJobs: val(form, 'minJobs') }); }, 'Saved');
    return;
  }
  if (form.dataset.pfSetform) {
    e.preventDefault();
    const s = JSON.parse(JSON.stringify(S.set.settings));
    const kind = form.dataset.pfSetform;
    if (kind === 'general') for (const k of ['unitHours', 'siteDayHours', 'tokenHours', 'workDays', 'holidays', 'statHolidays', 'overtimePayRate']) s[k] = n(val(form, k));
    if (kind === 'departments') for (const d of S.set.departments) {
      const x = s.departments[d.id];
      if (d.sellable) { x.margin = fromPct(val(form, `${d.id}.margin`)); x.siteMargin = fromPct(val(form, `${d.id}.siteMargin`)); x.plannedUtilisation = fromPct(val(form, `${d.id}.plannedUtilisation`)); x.revenueTarget = n(val(form, `${d.id}.revenueTarget`)); }
      x.overallWeight = n(val(form, `${d.id}.overallWeight`));
    }
    if (kind === 'scores') {
      for (const d of S.set.departments) for (const k of Object.keys(s.weights[d.id])) s.weights[d.id][k] = n(val(form, `w.${d.id}.${k}`));
      s.thresholds = {};
      for (const k of Object.keys(S.set.kpis)) {
        const conv = S.set.kpis[k].format === 'pct' ? fromPct : n;
        const bad = conv(val(form, `t.${k}.bad`)), good = conv(val(form, `t.${k}.good`));
        const d = S.set.kpis[k];
        if (bad != null && good != null && (Math.abs(bad - d.bad) > 1e-9 || Math.abs(good - d.good) > 1e-9)) s.thresholds[k] = { bad, good };
      }
    }
    if (kind === 'fund') {
      s.fund.basis = val(form, 'basis'); s.fund.inPrice = form.elements.inPrice.checked; s.fund.growth = n(val(form, 'growth')); s.fund.maxTimeOffDays = n(val(form, 'maxTimeOffDays'));
      for (const r of S.set.rewards) s.fund.values[r.id] = n(val(form, `v.${r.id}`)) ?? 0;
    }
    act(() => post('settings', { country: S.country, settings: s }), 'Settings saved');
    return;
  }
  if (form.dataset.pfExpense) {
    e.preventDefault();
    const id = form.dataset.pfExpense === 'new' ? null : form.dataset.pfExpense;
    act(() => post('expense', { id, country: S.country, name: val(form, 'name'), category: val(form, 'category'), department: val(form, 'department'), annual: n(val(form, 'annual')) }), id ? 'Saved' : 'Added');
    return;
  }
  if (form.dataset.pfRevenue) {
    e.preventDefault();
    act(() => post('revenue', { country: S.country, month: val(form, 'month'), department: val(form, 'department'), amount: n(val(form, 'amount')), note: val(form, 'note') }), 'Added');
    return;
  }
  if (form.hasAttribute('data-pf-add-person')) {
    e.preventDefault();
    act(async () => { const r = await post('person-add', { name: val(form, 'name'), role: val(form, 'role'), department: val(form, 'department'), country: S.country }); S.personId = r.id; }, 'Added');
    return;
  }
  if (form.dataset.pfPeopleAdd) {
    e.preventDefault();
    const k = form.dataset.pfPeopleAdd, id = val(form, 'person');
    if (!id) return;
    act(() => post('people-access', { departments: { [k]: [...(S.set.peopleAccess.departments[k] || []).map((p) => p.id), id] } }), 'Changed');
    return;
  }
  if (form.hasAttribute('data-pf-access-add')) {
    e.preventDefault();
    const id = val(form, 'person');
    if (!id) return;
    act(() => post('access', { people: [...S.set.access.people.map((p) => p.id), id] }), 'Access changed');
  }
}
