// The Jobs tile's timeline for a team: each open order's categories as bars across the weeks, from their
// estimates (a working day being 7.5 hours of one person's time), with each category split into its
// stages by their estimates. Dates come from Jira: a due date always wins, then a start date, on the
// category or else its order. Hardware, Software and Condor run alongside each other; the Site visit
// (commissioning) comes after all three. Along the top, how many jobs are running at once, so overlaps
// and gaps show.

const DAY_HOURS = 7.5;
const DAY = 86_400_000;
const NAMES = { software: 'Software', hardware: 'Hardware', engineering: 'Site visit', condor: 'Condor' };
const PARALLEL = ['hardware', 'software', 'condor'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Dates as whole days (UTC midnight), stepping over weekends.
const dayOf = (iso) => { if (!iso) return null; const t = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`); return Number.isFinite(t) ? t : null; };
const weekend = (t) => { const d = new Date(t).getUTCDay(); return d === 0 || d === 6; };
const toWorkday = (t, dir = 1) => { let x = t; while (weekend(x)) x += dir * DAY; return x; };
// n working days on from a start; the result is the day after the last one worked.
function addWork(start, n) { let t = toWorkday(start); let left = n; while (left > 0) { if (!weekend(t)) left--; t += DAY; } return t; }
// The first day of n working days that finish by an end (the day after the last one worked).
function backWork(end, n) { let t = end; let left = n; while (left > 0) { t -= DAY; if (!weekend(t)) left--; } return t; }
const fmt = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtEnd = (t) => fmt(t - DAY);

const daysFor = (seconds) => (seconds ? Math.max(1, Math.ceil(seconds / 3600 / DAY_HOURS)) : null);

const todayDay = () => dayOf(new Date().toISOString());

// Each order's categories placed in time, with how each was placed. Then kept live: anything that should
// have started by today and isn't done runs from today for what's left of its estimate, and anything past
// when it was meant to finish is overdue.
export function schedule(order, today = todayDay()) {
  const cats = (order.categories || []).filter((c) => !c.legacy && NAMES[c.discipline]);
  const items = cats.map((c) => {
    const days = daysFor(c.estimateSeconds);
    return { c, days: days || 1, noEstimate: !days, start: null, end: null, how: null };
  });
  const fix = (it) => {
    const due = dayOf(it.c.due); const start = dayOf(it.c.start);
    if (due) { it.end = due + DAY; it.start = backWork(it.end, it.days); it.how = 'its due date'; }
    else if (start) { it.start = toWorkday(start); it.end = addWork(it.start, it.days); it.how = 'its start date'; }
  };
  items.forEach(fix);
  const par = items.filter((i) => PARALLEL.includes(i.c.discipline));
  const comm = items.filter((i) => i.c.discipline === 'engineering');
  const oDue = dayOf(order.due); const oStart = dayOf(order.start);
  const parEnd = () => (par.some((i) => i.end) ? Math.max(...par.filter((i) => i.end).map((i) => i.end)) : null);
  const commStart = () => (comm.some((i) => i.start) ? Math.min(...comm.filter((i) => i.start).map((i) => i.start)) : null);
  // The order's due date: commissioning finishes then, and everything before it finishes in time for it.
  if (oDue) {
    for (const i of comm.filter((x) => !x.end)) { i.end = oDue + DAY; i.start = backWork(i.end, i.days); i.how = "the order's due date"; }
    const by = commStart() ?? oDue + DAY;
    for (const i of par.filter((x) => !x.end)) { i.end = by; i.start = backWork(by, i.days); i.how = comm.length ? 'finishing before the site visit' : "the order's due date"; }
  }
  // Otherwise from the order's start date, or a dated site visit: the three together, then the site visit.
  const cs = commStart();
  for (const i of par.filter((x) => !x.end)) {
    if (cs) { i.end = cs; i.start = backWork(cs, i.days); i.how = 'finishing before the site visit'; }
    else if (oStart) { i.start = toWorkday(oStart); i.end = addWork(i.start, i.days); i.how = "the order's start date"; }
  }
  let pe = parEnd();
  for (const i of comm.filter((x) => !x.end)) {
    if (pe) { i.start = toWorkday(pe); i.end = addWork(i.start, i.days); i.how = 'after Hardware, Software and Condor'; }
    else if (oStart) { i.start = toWorkday(oStart); i.end = addWork(i.start, i.days); i.how = "the order's start date"; }
  }
  // Live: what's left of each unfinished item, from today if it should have started already.
  const live = (i) => {
    if (i.start == null || i.c.done) return;
    i.planEnd = i.end;
    if (i.start >= today) return;
    const left = Math.max(1, daysFor(Math.max(0, (i.c.estimateSeconds || 0) - (i.c.loggedSeconds || 0))) || 1);
    const end = addWork(today, left);
    i.leftDays = left;
    i.overdue = i.planEnd <= today;
    if (end > i.end) { i.end = end; i.moved = true; }
  };
  par.forEach(live);
  // A site visit placed after the other work moves with it.
  const pe2 = parEnd();
  for (const i of comm.filter((x) => x.how === 'after Hardware, Software and Condor' && pe2 && x.start < pe2 && !x.c.done)) {
    const shift = pe2; i.start = toWorkday(shift); i.end = addWork(i.start, i.days); i.moved = true;
  }
  comm.forEach(live);
  // A site visit set to start before the work it needs is finished.
  const pe3 = parEnd();
  const late = comm.some((i) => !i.c.done && i.start && pe3 && i.start < pe3);
  return { items, late, dated: items.filter((i) => i.start != null), undated: items.filter((i) => i.start == null) };
}

// The bars of one category, split into its stages in order, each by its estimate (or its share).
function stagesOf(it, subs, weights) {
  const list = subs || [];
  if (!list.length) return [];
  const table = weights?.[it.c.discipline] || {};
  const w = list.map((s) => s.estimateSeconds || (table[s.type] ?? 1) * 3600);
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  return list.map((s, k) => ({ name: (s.type || s.summary || '').replace(/^New /, ''), share: w[k] / sum, done: s.statusCat === 'done', key: s.key }));
}

// An order with no dates: a due date to work back from, or a start date to work forward from.
function setDateHtml(o, items, jiraBase) {
  return `<li class="jt-setdate"><div><a href="${esc(jiraBase)}/browse/${esc(o.key)}" target="_blank" rel="noopener"><strong>${esc(o.key)}</strong></a> ${esc(o.summary || '')} <span class="muted">· ${esc(o.customer || '')} · ${items.map((i) => esc(NAMES[i.c.discipline])).join(', ')}</span></div>
    <div class="row jt-setdate-row"><label>Date <input type="date" data-jt-date="${esc(o.key)}"></label>
      <button class="btn secondary small" data-jt-setdate="${esc(o.key)}" data-field="due">Set as due date</button><button class="btn secondary small" data-jt-setdate="${esc(o.key)}" data-field="start">Set as start date</button></div></li>`;
}

// The box a bar opens: its key (to Jira), its start and due dates to change, and how it's placed now.
export function barBoxHtml(c, it, { jiraBase = '', canSetDates = false } = {}) {
  const day = (t) => (t == null ? '' : new Date(t).toISOString().slice(0, 10));
  return `<div class="jt-box" role="dialog" aria-label="${esc(NAMES[c.discipline])} ${esc(c.key)}">
    <p class="jt-box-head"><a href="${esc(jiraBase)}/browse/${esc(c.key)}" target="_blank" rel="noopener"><strong>${esc(c.key)}</strong></a> ${esc(NAMES[c.discipline])} <button type="button" class="linklike jt-box-x" data-jt-close aria-label="Close">×</button></p>
    <p class="small muted" style="margin:.2rem 0 .5rem">${it?.start != null ? `${fmt(it.start)} to ${fmtEnd(it.end)}` : 'Not placed yet'}${it?.overdue ? ` · <span class="bad">overdue since ${fmtEnd(it.planEnd)}</span>` : ''}${it?.leftDays ? ` · ${it.leftDays} working day${it.leftDays === 1 ? '' : 's'} left of its estimate` : ''}</p>
    ${canSetDates ? `<div class="jt-box-dates"><label>Start date <input type="date" data-jt-boxdate="start" value="${esc(String(c.start || '').slice(0, 10))}"></label>
      <label>Due date <input type="date" data-jt-boxdate="due" value="${esc(String(c.due || '').slice(0, 10))}"></label></div>
      <p class="help" style="margin:.3rem 0">A due date sets when it finishes; with only a start date it runs on from then. Clear a date to go by the order's.</p>
      <div class="row" style="margin:.3rem 0 0"><button class="btn small" data-jt-boxsave="${esc(c.key)}">Save in Jira</button><button class="linklike" data-jt-close>Cancel</button></div>`
      : `<p class="small" style="margin:0">Start ${c.start ? fmt(dayOf(c.start)) : 'not set'}, due ${c.due ? fmt(dayOf(c.due)) : 'not set'}. Team leads set these.</p>`}
  </div>`;
}

export function timelineHtml(orders, { subs = new Map(), weights = null, zoom = 'weeks', team = '', jiraBase = '', canSetDates = false } = {}) {
  const planned = orders.filter((o) => !o.legacy).map((o) => ({ o, s: schedule(o) })).filter((x) => x.s.items.length);
  const dated = planned.filter((x) => x.s.dated.length);
  const undated = planned.flatMap((x) => x.s.undated.map((i) => ({ o: x.o, i })));
  if (!planned.length) return '';
  const today = dayOf(new Date().toISOString());
  const undatedHtml = (open) => {
    if (!undated.length) return '';
    const byOrder = [...new Map(undated.map(({ o }) => [o.key, o])).values()];
    const list = canSetDates
      ? `<p class="help">Give an order a due date to work back from (the site visit finishing then, the rest before it) or a start date to work forward from. It's set on the order in Jira.</p><ul class="list plain">${byOrder.map((o) => setDateHtml(o, undated.filter((u) => u.o === o).map((u) => u.i), jiraBase)).join('')}</ul>`
      : `<ul class="list plain">${undated.map(({ o, i }) => `<li><a href="${esc(jiraBase)}/browse/${esc(i.c.key)}" target="_blank" rel="noopener">${esc(i.c.key)}</a> ${esc(NAMES[i.c.discipline])} <span class="muted">· ${esc(o.key)} ${esc(o.customer || '')}</span></li>`).join('')}</ul>`;
    return `<details class="jt-undated"${open ? ' open' : ''}><summary>Not on the timeline (${byOrder.length} order${byOrder.length === 1 ? '' : 's'}): no start or due date on the categories or the order</summary>${list}</details>`;
  };
  if (!dated.length) {
    return `<section class="card jt-card"><h3 style="margin-top:0">${esc(team)} timeline</h3><p class="muted">None of these orders or their categories has a start or due date in Jira yet, so there's nothing to place.</p>${undatedHtml(true)}</section>`;
  }
  const starts = dated.flatMap((x) => x.s.dated.map((i) => i.start));
  const ends = dated.flatMap((x) => x.s.dated.map((i) => i.end));
  // From the Monday of the first week to the Sunday of the last, and always including today.
  let from = Math.min(...starts, today); from -= ((new Date(from).getUTCDay() + 6) % 7) * DAY;
  let to = Math.max(...ends, today + DAY); to += ((7 - new Date(to).getUTCDay()) % 7) * DAY + DAY;
  const px = zoom === 'months' ? 4 : 14;
  const width = Math.round(((to - from) / DAY) * px);
  const x = (t) => Math.round(((t - from) / DAY) * px);

  // Jobs running on each working day: an order counts while any of its categories is running.
  const load = [];
  for (let t = from; t < to; t += DAY) {
    if (weekend(t)) { load.push(null); continue; }
    load.push(dated.filter((d) => d.s.dated.some((i) => !i.c.done && i.start <= t && t < i.end)).length);
  }
  const peak = Math.max(1, ...load.filter((v) => v != null));
  const loadBars = load.map((v, k) => (v == null ? '' : `<span class="jt-load-day ${v === 0 ? 'gap' : v === 1 ? 'one' : v === 2 ? 'two' : 'many'}" style="left:${k * px}px;width:${px}px;height:${v === 0 ? 100 : Math.round((v / peak) * 100)}%" title="${fmt(from + k * DAY)}: ${v === 0 ? 'nothing running' : `${v} job${v === 1 ? '' : 's'} running`}"></span>`)).join('');

  // Month and week marks along the top.
  const marks = [];
  for (let t = from; t < to; t += DAY) {
    const d = new Date(t);
    // A month's name where it starts (and at the very start, unless a month begins within the week); the year with January and the first.
    const first = t === from && new Date(from + 7 * DAY).getUTCMonth() === d.getUTCMonth();
    if (d.getUTCDate() === 1 || first) marks.push(`<span class="jt-month" style="left:${x(t)}px">${d.toLocaleDateString('en-GB', { month: 'short', year: d.getUTCMonth() === 0 || t === from || first ? 'numeric' : undefined, timeZone: 'UTC' })}</span>`);
    if (zoom !== 'months' && d.getUTCDay() === 1) marks.push(`<span class="jt-week" style="left:${x(t)}px">${d.getUTCDate()}</span>`);
  }
  // Weekends shaded, by a background repeating every 7 days from the first Monday.
  const grid = zoom === 'months' ? '' : `background-size:${7 * px}px 100%;background-image:linear-gradient(to right, transparent ${5 * px}px, var(--jt-weekend) ${5 * px}px, var(--jt-weekend) ${7 * px}px);`;
  const todayLine = `<span class="jt-today" style="left:${x(today) + Math.round(px / 2)}px" title="Today"></span>`;

  const rows = dated.map(({ o, s }) => {
    const span = [Math.min(...s.dated.map((i) => i.start)), Math.max(...s.dated.map((i) => i.end))];
    const head = `<div class="jt-row jt-order${s.late ? ' late' : ''}"><div class="jt-label"><a href="${esc(jiraBase)}/browse/${esc(o.key)}" target="_blank" rel="noopener">${esc(o.key)}</a> <span class="muted">${esc(o.customer || '')}</span></div>
      <div class="jt-track" style="width:${width}px;${grid}">${todayLine}<span class="jt-span" style="left:${x(span[0])}px;width:${Math.max(px, x(span[1]) - x(span[0]))}px" title="${esc(o.summary)}: ${fmt(span[0])} to ${fmtEnd(span[1])}${o.due ? `, due ${fmt(dayOf(o.due))}` : ''}"></span>
      ${o.due ? `<span class="jt-due" style="left:${x(dayOf(o.due) + DAY)}px" title="Order due ${fmt(dayOf(o.due))}"></span>` : ''}</div></div>`;
    const cats = s.items.map((it) => {
      const label = `<div class="jt-label jt-cat"><span class="jt-dot d-${esc(it.c.discipline)}"></span>${esc(NAMES[it.c.discipline])}${it.c.done ? ' <span class="muted">done</span>' : ''}</div>`;
      if (it.start == null) return `<div class="jt-row"><div class="jt-label jt-cat"><span class="jt-dot d-${esc(it.c.discipline)}"></span>${esc(NAMES[it.c.discipline])}</div><div class="jt-track" style="width:${width}px;${grid}">${todayLine}<span class="jt-nodate">No date to place it by</span></div></div>`;
      const w = Math.max(px, x(it.end) - x(it.start));
      // Overdue: a red line from when it was due to today.
      const slips = !it.overdue && it.planEnd && it.end > it.planEnd ? `<span class="jt-duemark" style="left:${x(it.planEnd)}px" title="Due ${fmtEnd(it.planEnd)}: what's left won't be done by then"></span>` : '';
      const overdueLine = !it.overdue ? slips : `<span class="jt-overdue" style="left:${x(it.planEnd)}px;width:${Math.max(2, x(today) - x(it.planEnd))}px" title="Due ${fmtEnd(it.planEnd)}"></span><span class="jt-duemark" style="left:${x(it.planEnd)}px" title="Due ${fmtEnd(it.planEnd)}"></span>`;
      // The part already behind it, up to today, shown paler.
      const past = it.start < today && !it.c.done ? Math.min(100, ((x(today) - x(it.start)) / w) * 100) : 0;
      const stages = stagesOf(it, subs.get(it.c.key), weights);
      const inner = stages.length > 1 ? stages.map((g) => `<span class="jt-stage${g.done ? ' done' : ''}" style="width:${(g.share * 100).toFixed(2)}%" title="${esc(g.name)}: about ${Math.max(1, Math.round(g.share * it.days * 10) / 10)} day${g.share * it.days > 1 ? 's' : ''}">${w * g.share > 60 ? esc(g.name) : ''}</span>`).join('') : '';
      const late = it.c.discipline === 'engineering' && s.late;
      const tip = `${NAMES[it.c.discipline]} ${it.c.key}: ${fmt(it.start)} to ${fmtEnd(it.end)}${it.leftDays ? `, ${it.leftDays} working day${it.leftDays === 1 ? '' : 's'} left from today` : `, ${it.days} working day${it.days === 1 ? '' : 's'}`}${it.noEstimate ? ' (no estimate, shown as one)' : ` from its ${Math.round((it.c.estimateSeconds || 0) / 360) / 10}h estimate`}; placed by ${it.how}${it.overdue ? `. Overdue: it was due ${fmtEnd(it.planEnd)}` : ''}${late ? '. It starts before the work it needs is due to finish' : ''}`;
      return `<div class="jt-row">${label}<div class="jt-track" style="width:${width}px;${grid}">${todayLine}${overdueLine}
        <button type="button" class="jt-bar d-${esc(it.c.discipline)}${it.c.done ? ' done' : ''}${it.noEstimate ? ' noest' : ''}${late ? ' late' : ''}${it.overdue ? ' overdue' : ''}" data-jt-bar="${esc(it.c.key)}" style="left:${x(it.start)}px;width:${w}px" title="${esc(tip)}">${past ? `<span class="jt-past" style="width:${past.toFixed(1)}%"></span>` : ''}${inner || (w > 70 ? `<span class="jt-bar-text">${it.leftDays ? `${it.leftDays}d left` : `${it.days}d`}</span>` : '')}</button></div></div>`;
    }).join('');
    return head + cats;
  }).join('');

  const gaps = load.filter((v) => v === 0).length;
  const busy = load.filter((v) => v > 1).length;
  return `<section class="card jt-card">
    <div class="jt-head"><h3 style="margin:0">${esc(team)} timeline</h3>
      <span class="segment"><button class="seg${zoom !== 'months' ? ' on' : ''}" data-jt-zoom="weeks">Weeks</button><button class="seg${zoom === 'months' ? ' on' : ''}" data-jt-zoom="months">Months</button></span></div>
    <p class="help">Each category's bar is its estimate in working days (7.5 hours of one person's time a day), split into its stages; anything that should have started runs from today for what's left of its estimate, and anything past its due date is red, with a line back to when it was due. Tap a bar to change its dates or open it in Jira. A due date always sets when it finishes, then a start date: the category's own, or else its order's. Hardware, Software and Condor run alongside each other, and the Site visit comes after all three. Along the top, how many of these jobs are running each day${gaps ? `: <span class="jt-key gap"></span> ${gaps} working day${gaps === 1 ? '' : 's'} with nothing running` : ''}${busy ? `${gaps ? ',' : ':'} <span class="jt-key many"></span> ${busy} with more than one at once` : ''}.</p>
    <div class="jt-scroll" data-jt-scroll>
      <div class="jt-row jt-axis"><div class="jt-label"></div><div class="jt-track" style="width:${width}px">${marks.join('')}</div></div>
      <div class="jt-row jt-loadrow"><div class="jt-label muted small">Jobs at once</div><div class="jt-track jt-load" style="width:${width}px">${loadBars}${todayLine}</div></div>
      ${rows}
    </div>
    ${undatedHtml(false)}
  </section>`;
}

// Scrolled so today is in view.
export function scrollToToday(root) {
  const box = root.querySelector('[data-jt-scroll]');
  const line = box?.querySelector('.jt-today');
  if (box && line) box.scrollLeft = Math.max(0, parseFloat(line.style.left) - box.clientWidth / 3);
}
