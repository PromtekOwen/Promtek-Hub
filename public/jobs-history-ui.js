// The Jobs tile's History tab: the jobs that made progress in a period of the person's choosing (their
// progress changed, time was logged on them, or a category was finished), with the same team, country
// and customer filters as the open jobs. Each opens in Jira, and has its folder in the shared drive,
// which team leads, management and admins can set or change.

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
const S = { from: f0, to: t0, preset: 'month', team: '', country: '', customer: '', search: '', sort: 'progress', data: null, loading: false, error: null, editing: null, saving: false };
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const moved = (j) => (j.progressTo == null ? 0 : (j.progressTo || 0) - (j.progressFrom || 0));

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

// Jira is read a part at a time; while some orders are still to be read, the rest follow on their own.
let reading = false;
async function readMore() {
  if (reading) return;
  reading = true;
  const key = `${S.from}|${S.to}`;
  try {
    for (let i = 0; i < 20 && S.data?.pending > 0 && S.data.key === key; i++) {
      const data = await H.api(`/api/jobs/history?from=${S.from}&to=${S.to}`);
      if (`${S.from}|${S.to}` !== key) break;
      data.key = key; S.data = data;
      if (document.querySelector('.jh-sum') && !S.editing) await redraw();
    }
  } catch { /* the next visit carries on */ }
  reading = false;
}

function shown() {
  const q = S.search.trim().toLowerCase();
  const list = (S.data?.jobs || []).filter((j) => (!S.team || (j.team || 'No team') === S.team) && (!S.country || j.region === S.country)
    && (!S.customer || j.customer === S.customer)
    && (!q || [j.key, j.summary, j.customer, ...j.people].some((x) => String(x || '').toLowerCase().includes(q))));
  const by = { progress: (a, b) => moved(b) - moved(a) || b.hours - a.hours, hours: (a, b) => b.hours - a.hours, last: (a, b) => String(b.last || '').localeCompare(String(a.last || '')), customer: (a, b) => String(a.customer).localeCompare(String(b.customer)), key: (a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }) }[S.sort];
  return list.sort(by);
}

export async function html() {
  if (!S.data || S.data.key !== `${S.from}|${S.to}`) await load();
  if (S.data?.pending > 0) setTimeout(readMore, 50);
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
      <td class="num">${j.progressTo != null ? `${pct(j.progressFrom)} → <b>${pct(j.progressTo)}</b>` : '<span class="muted">—</span>'}</td>
      <td>${j.last ? dayText(j.last) : '—'}${j.done ? `<small class="muted">${j.done} finished</small>` : ''}</td>
      <td>${j.status ? `<span class="cat-status">${esc(j.status)}</span>` : '—'}</td>
      <td class="jh-drive-cell">${S.editing === j.key ? `<span class="jh-drive-edit"><input type="url" data-jh-link value="${esc(j.drive || '')}" placeholder="https://drive.google.com/drive/folders/…" aria-label="Google Drive link for ${esc(j.key)}">
          <button class="btn small" data-jh-link-save="${esc(j.key)}"${S.saving ? ' disabled' : ''}>Save</button><button class="linklike" data-jh-link-cancel>Cancel</button>${j.driveSet ? `<button class="linklike bad" data-jh-link-clear="${esc(j.key)}">Take it off</button>` : ''}</span>`
        : `${j.drive ? `<a href="${esc(j.drive)}" target="_blank" rel="noopener" class="jh-drive">Open folder</a>` : `<a href="${esc(S.data.searchDrive + encodeURIComponent(j.key))}" target="_blank" rel="noopener" class="jh-drive muted">Find in Drive</a>`}
        ${S.data.canSetDrive ? `<button class="linklike small" data-jh-link-edit="${esc(j.key)}">${j.drive ? 'Change' : 'Add link'}</button>` : ''}${j.driveSet && j.driveBy ? `<small class="muted">Set by ${esc(j.driveBy)}</small>` : ''}`}</td>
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
      <label class="con-tier">Sort <select data-jh-sort>${[['progress', 'Most progress'], ['hours', 'Most hours'], ['last', 'Most recent'], ['customer', 'Customer'], ['key', 'Job']].map(([k, l]) => `<option value="${k}"${S.sort === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <input type="search" data-jh-search placeholder="Search jobs, customers or people" value="${esc(S.search)}" aria-label="Search">
      <button class="btn secondary" data-jh-excel${list.length ? '' : ' disabled'}>Download as Excel</button>
    </div>
    ${S.error ? `<div class="card"><p class="bad" style="margin:0">${esc(S.error)}</p></div>` : `
    <p class="muted jh-sum">${list.length.toLocaleString('en-GB')} job${list.length === 1 ? '' : 's'} made progress from ${dayText(S.from)} to ${dayText(S.to)}: ${Math.round(hours).toLocaleString('en-GB')} hours logged.${S.data.pending > 0 ? ` <span class="jh-reading">Reading ${S.data.pending.toLocaleString('en-GB')} more order${S.data.pending === 1 ? '' : 's'} from Jira…</span>` : ''}${S.data.setup ? ' <span class="bad">Progress from Jira needs schema-114.sql run in the D1 console; until then only jobs the WIP holds now are shown.</span>' : ''}${S.data.jiraError ? ' <span class="bad">Jira couldn\'t be read just now, so jobs from earlier in the year may be missing.</span>' : ''}</p>
    <div class="card qs-table-card"><div class="table-wrap"><table class="qs-table jh-table">
      <thead><tr><th>Job</th><th>Customer</th><th>Team</th><th class="num">Hours</th><th>Who</th><th class="num">Progress</th><th>Last worked</th><th>Status now</th><th>Google Drive</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="9" class="muted">No jobs made progress in this period.</td></tr>'}</tbody></table></div>
      <p class="help">Jobs whose progress changed in the period, had time logged on them (or anything under them), or had a category finished. Progress is the job's progress percentage at the start of the period and the end, from its child issues in Jira and when each was done. Click a job to open it in Jira. Google Drive opens the job's folder: the Documentation Drive link in its Epic's Description; where there isn't one, Find in Drive searches for it${S.data.canSetDrive ? ', and Add link or Change sets it (a folder link is where the job\'s attachments are filed from then on)' : ''}.</p></div>`}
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
  const rows = [['Job', 'Title', 'Customer', 'Team', 'Hours', 'Who', 'Progress at the start', 'Progress at the end', 'First worked', 'Last worked', 'Finished in the period', 'Status now', 'Google Drive'].map((v) => ({ v, s: head })),
    ...shown().map((j) => [{ v: j.key, link: `${base}/browse/${j.key}` }, j.summary, j.customer, j.team || '', j.hours, j.people.join(', '),
      j.progressTo != null ? { v: j.progressFrom ?? 0, s: { fmt: 'pct0' } } : '', j.progressTo != null ? { v: j.progressTo, s: { fmt: 'pct0' } } : '',
      j.first ? { v: j.first, s: { fmt: 'date' } } : '', j.last ? { v: j.last, s: { fmt: 'date' } } : '',
      j.done || '', j.status || '', j.drive ? { v: 'Open folder', link: j.drive } : '']),
  ];
  const blob = writeBook([{ name: 'Job history', rows, widths: [14, 46, 28, 12, 8, 36, 11, 11, 12, 12, 10, 16, 14], freeze: { rows: 1, cols: 1 }, filter: `A1:M${rows.length}` }]);
  await H.saveFile(blob, `Job_history_${S.from}_to_${S.to}.xlsx`);
}

async function onClick(e) {
  const t = (sel) => e.target.closest(sel);
  if (t('[data-jh-preset]')) { S.preset = t('[data-jh-preset]').dataset.jhPreset; [S.from, S.to] = preset(S.preset); return redraw(); }
  if (t('[data-jh-excel]')) return excel().catch((err) => H.toast(err.message));
  if (t('[data-jh-link-edit]')) { S.editing = t('[data-jh-link-edit]').dataset.jhLinkEdit; await redraw(); view.querySelector('[data-jh-link]')?.focus(); return; }
  if (t('[data-jh-link-cancel]')) { S.editing = null; return redraw(); }
  if (t('[data-jh-link-save]') || t('[data-jh-link-clear]')) {
    const clear = Boolean(t('[data-jh-link-clear]'));
    const key = (t('[data-jh-link-save]') || t('[data-jh-link-clear]')).dataset[clear ? 'jhLinkClear' : 'jhLinkSave'];
    const link = clear ? '' : view.querySelector('[data-jh-link]')?.value || '';
    S.saving = true;
    t('[data-jh-link-save]')?.setAttribute('disabled', '');
    try {
      const r = await H.api('/api/jobs/history/drive', { method: 'POST', body: JSON.stringify({ key, link }) });
      const j = S.data.jobs.find((x) => x.key === key);
      if (j) { j.drive = r.drive; j.driveSet = Boolean(r.set); j.driveBy = r.set ? 'you' : null; }
      S.editing = null; S.saving = false; H.toast('Saved');
      return redraw();
    } catch (err) { S.saving = false; t('[data-jh-link-save]')?.removeAttribute('disabled'); H.toast(err.message); }
    return;
  }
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
