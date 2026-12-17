// The Jobs tile's History tab: the jobs that had work done on them in a period of the person's choosing
// (time logged on them, or a category finished), with the same team, country and customer filters as
// the open jobs. Each opens in Jira, and has its folder in the shared drive.

let H = null; // helpers from the hub: api, esc, toast, render, saveFile, jiraBase
const view = document.getElementById('view');
const iso = (d) => d.toISOString().slice(0, 10);
const today = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/London' }));
function preset(id) {
  const t = today();
  const y = t.getFullYear(), m = t.getMonth(), wd = (t.getDay() + 6) % 7;
  const monday = new Date(y, m, t.getDate() - wd);
  const at = (yy, mm, dd) => iso(new Date(Date.UTC(yy, mm, dd)));
  switch (id) {
    case 'week': return [at(y, m, t.getDate() - wd), at(y, m, t.getDate())];
    case 'lastweek': return [at(y, m, monday.getDate() - 7), at(y, m, monday.getDate() - 1)];
    case 'month': return [at(y, m, 1), at(y, m, t.getDate())];
    case 'lastmonth': return [at(y, m - 1, 1), at(y, m, 0)];
    case '3months': return [at(y, m - 2, 1), at(y, m, t.getDate())];
    case 'fy': { const start = m >= 4 ? y : y - 1; return [at(start, 4, 1), at(y, m, t.getDate())]; }
    case 'year': return [at(y, 0, 1), at(y, m, t.getDate())];
    default: return null;
  }
}
const PRESETS = [['week', 'This week'], ['lastweek', 'Last week'], ['month', 'This month'], ['lastmonth', 'Last month'], ['3months', 'Last 3 months'], ['fy', 'This financial year'], ['year', 'This year']];
const [f0, t0] = preset('month');
const S = { from: f0, to: t0, preset: 'month', team: '', country: '', customer: '', search: '', sort: 'hours', data: null, loading: false, error: null };

export function init(helpers) {
  if (H) { H = helpers; return; }
  H = helpers;
  view.addEventListener('click', (e) => { if (here()) onClick(e); });
  view.addEventListener('change', (e) => { if (here()) onChange(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
}
const here = () => location.hash.startsWith('#/jobs') && view.querySelector('[data-jh-root]');
const esc = (s) => H.esc(s);
const dayText = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

async function load() {
  S.loading = true; S.error = null;
  try { S.data = await H.api(`/api/jobs/history?from=${S.from}&to=${S.to}`); S.data.key = `${S.from}|${S.to}`; } catch (err) { S.error = err.message; }
  S.loading = false;
}

function shown() {
  const q = S.search.trim().toLowerCase();
  const list = (S.data?.jobs || []).filter((j) => (!S.team || (j.team || 'No team') === S.team) && (!S.country || j.region === S.country)
    && (!S.customer || j.customer === S.customer)
    && (!q || [j.key, j.summary, j.customer, ...j.people].some((x) => String(x || '').toLowerCase().includes(q))));
  const by = { hours: (a, b) => b.hours - a.hours, last: (a, b) => String(b.last || '').localeCompare(String(a.last || '')), customer: (a, b) => String(a.customer).localeCompare(String(b.customer)), key: (a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }) }[S.sort];
  return list.sort(by);
}

export async function html() {
  if (!S.data || S.data.key !== `${S.from}|${S.to}`) await load();
  const jobs = S.data?.jobs || [];
  const teams = [...new Set(jobs.map((j) => j.team || 'No team'))].sort();
  const regions = [...new Set(jobs.map((j) => j.region).filter(Boolean))];
  const customers = [...new Set(jobs.map((j) => j.customer).filter(Boolean))].sort();
  if (S.team && !teams.includes(S.team)) S.team = '';
  if (S.customer && !customers.includes(S.customer)) S.customer = '';
  const list = shown();
  const hours = list.reduce((t, j) => t + j.hours, 0);
  const sel = (key, label, all, opts) => `<label class="con-tier">${label} <select data-jh-filter="${key}"><option value="">${all}</option>${opts.map(([v, l]) => `<option value="${esc(v)}"${S[key] === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const base = H.jiraBase();
  const rows = list.map((j) => `<tr class="qs-row jh-row" data-jh-open="${esc(j.key)}" tabindex="0" title="Open ${esc(j.key)} in Jira">
      <td><a href="${esc(base)}/browse/${esc(j.key)}" target="_blank" rel="noopener"><b>${esc(j.key)}</b></a><small class="muted">${esc(j.summary)}</small></td>
      <td>${esc(j.customer || '—')}</td><td>${esc(j.team || '—')}</td>
      <td class="num">${j.hours ? `${j.hours.toLocaleString('en-GB')} h` : '—'}</td>
      <td>${j.people.length ? `${esc(j.people.slice(0, 3).join(', '))}${j.people.length > 3 ? ` <span class="muted">+${j.people.length - 3}</span>` : ''}` : '—'}</td>
      <td>${j.last ? dayText(j.last) : '—'}${j.done ? `<small class="muted">${j.done} finished</small>` : ''}</td>
      <td>${j.status ? `<span class="cat-status">${esc(j.status)}</span>` : '—'}</td>
      <td>${j.drive ? `<a href="${esc(j.drive)}" target="_blank" rel="noopener" class="jh-drive">Open folder</a>` : `<a href="${esc(S.data.searchDrive + encodeURIComponent(j.key))}" target="_blank" rel="noopener" class="jh-drive muted">Find in Drive</a>`}</td>
    </tr>`).join('');
  return `<div data-jh-root>
    <div class="row jobs-tools jh-period">
      <span class="segment jh-presets" role="group" aria-label="Period">${PRESETS.map(([k, l]) => `<button class="seg${S.preset === k ? ' on' : ''}" data-jh-preset="${k}">${l}</button>`).join('')}</span>
      <label class="con-tier">From <input type="date" data-jh-from value="${esc(S.from)}" max="${esc(S.to)}"></label>
      <label class="con-tier">To <input type="date" data-jh-to value="${esc(S.to)}" min="${esc(S.from)}"></label>
    </div>
    <div class="row jobs-tools">
      ${regions.length > 1 ? sel('country', 'Country', 'UK and South Africa', [['uk', 'UK'], ['sa', 'South Africa']].filter(([k]) => regions.includes(k))) : ''}
      ${sel('team', 'Team', 'Every team', teams.map((x) => [x, x]))}
      ${sel('customer', 'Customer', 'All customers', customers.map((c) => [c, c]))}
      <label class="con-tier">Sort <select data-jh-sort>${[['hours', 'Most hours'], ['last', 'Most recent'], ['customer', 'Customer'], ['key', 'Job']].map(([k, l]) => `<option value="${k}"${S.sort === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <input type="search" data-jh-search placeholder="Search jobs, customers or people" value="${esc(S.search)}" aria-label="Search">
      <button class="btn secondary" data-jh-excel${list.length ? '' : ' disabled'}>Download as Excel</button>
    </div>
    ${S.error ? `<div class="card"><p class="bad" style="margin:0">${esc(S.error)}</p></div>` : `
    <p class="muted jh-sum">${list.length.toLocaleString('en-GB')} job${list.length === 1 ? '' : 's'} with work done from ${dayText(S.from)} to ${dayText(S.to)}: ${Math.round(hours).toLocaleString('en-GB')} hours logged.</p>
    <div class="card qs-table-card"><div class="table-wrap"><table class="qs-table jh-table">
      <thead><tr><th>Job</th><th>Customer</th><th>Team</th><th class="num">Hours</th><th>Who</th><th>Last worked</th><th>Status now</th><th>Google Drive</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="8" class="muted">No jobs had work done in this period.</td></tr>'}</tbody></table></div>
      <p class="help">Jobs with time logged on them (or anything under them) in the period, or a category finished in it. Click a job to open it in Jira. Google Drive opens the job's folder in the shared drive; where the hub hasn't found it yet, Find in Drive searches for it.</p></div>`}
  </div>`;
}

async function redraw() {
  const y = window.scrollY;
  await H.render();
  window.scrollTo(0, y);
}

async function excel() {
  const { writeBook } = await import('./xlsx-write.js');
  const head = { bold: true, fill: '1D3557', color: 'FFFFFF' };
  const base = H.jiraBase();
  const rows = [['Job', 'Title', 'Customer', 'Team', 'Hours', 'Who', 'First worked', 'Last worked', 'Finished in the period', 'Status now', 'Google Drive'].map((v) => ({ v, s: head })),
    ...shown().map((j) => [{ v: j.key, link: `${base}/browse/${j.key}` }, j.summary, j.customer, j.team || '', j.hours, j.people.join(', '), j.first ? { v: j.first, s: { fmt: 'date' } } : '', j.last ? { v: j.last, s: { fmt: 'date' } } : '',
      j.done || '', j.status || '', j.drive ? { v: 'Open folder', link: j.drive } : '']),
  ];
  const blob = writeBook([{ name: 'Job history', rows, widths: [14, 46, 28, 12, 8, 36, 12, 12, 10, 16, 14], freeze: { rows: 1, cols: 1 }, filter: `A1:K${rows.length}` }]);
  await H.saveFile(blob, `Job_history_${S.from}_to_${S.to}.xlsx`);
}

async function onClick(e) {
  const t = (sel) => e.target.closest(sel);
  if (t('[data-jh-preset]')) { S.preset = t('[data-jh-preset]').dataset.jhPreset; [S.from, S.to] = preset(S.preset); return redraw(); }
  if (t('[data-jh-excel]')) return excel().catch((err) => H.toast(err.message));
  const row = t('[data-jh-open]');
  if (row && !t('a, button, input, select')) window.open(`${H.jiraBase()}/browse/${encodeURIComponent(row.dataset.jhOpen)}`, '_blank', 'noopener');
}

async function onChange(e) {
  const el = e.target;
  if (el.matches('[data-jh-from], [data-jh-to]')) {
    const v = el.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    if (el.matches('[data-jh-from]')) S.from = v; else S.to = v;
    if (S.from > S.to) { if (el.matches('[data-jh-from]')) S.to = S.from; else S.from = S.to; }
    S.preset = '';
    return redraw();
  }
  if (el.matches('[data-jh-filter]')) { S[el.dataset.jhFilter] = el.value; return redraw(); }
  if (el.matches('[data-jh-sort]')) { S.sort = el.value; return redraw(); }
}

function onInput(e) {
  const el = e.target;
  if (!el.matches('[data-jh-search]')) return;
  S.search = el.value;
  clearTimeout(onInput.t);
  onInput.t = setTimeout(async () => { const pos = el.selectionStart; await redraw(); const box = view.querySelector('[data-jh-search]'); if (box) { box.focus(); box.setSelectionRange(pos, pos); } }, 200);
}
