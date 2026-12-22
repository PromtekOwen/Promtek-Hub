// Service contracts' Contract builder: contracts being put together (new ones and renewals), what to enter
// in Quoter for each, and the accepted contracts the hub has set up in Jira from Quoter.

import * as P from './contract-plan.js';

let H = null; // helpers from the hub: api, esc, toast, render
const view = document.getElementById('view');
const S = { data: null, error: null, open: null, spec: null, draftId: null, quoteNumber: '', renewalOf: null, renewalFrom: null, dirty: false, settings: null, setCountry: 'uk', busy: false };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
const ROLE_NAMES = { contract: 'Service contract', invoice: 'Invoices', visit: 'Service visits', calibration: 'Calibration visits', token: 'Service tokens', obsolescence: 'Obsolescence report' };
const SETUP_STATUS = { queued: 'Waiting to start', working: 'Setting up', done: 'Set up in Jira', failed: 'Stopped', 'needs-project': 'Choose the customer' };

export function init(helpers) {
  if (H) { H = helpers; return; }
  H = helpers;
  view.addEventListener('click', (e) => { if (here()) onClick(e); });
  view.addEventListener('change', (e) => { if (here()) onChange(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
}
const here = () => location.hash.startsWith('#/contracts') && view.querySelector('[data-cb-root]');
const esc = (s) => H.esc(s);
const post = (path, body) => H.api(`/api/contracts/builder/${path}`, { method: 'POST', body: JSON.stringify(body || {}) });
const sym = (c) => (c === 'sa' ? 'R' : '£');
const money = (v, c) => `${sym(c)}${Number(v || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dayText = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const ukDate = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');
const whenText = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const draftOf = () => S.data?.drafts?.find((x) => x.id === S.draftId) || null;
const prices = () => S.data?.prices?.[S.spec?.country || 'uk'] || P.defaultPrices(S.spec?.country);

// Called by the contract page's Renew button.
export async function startRenewal(key) {
  S.error = null;
  try {
    const r = await H.api(`/api/contracts/builder/renewal?key=${encodeURIComponent(key)}`);
    S.open = 'edit'; S.spec = r.spec; S.draftId = null; S.quoteNumber = ''; S.renewalOf = r.renewalOf; S.renewalFrom = r.from; S.dirty = true;
  } catch (err) { H.toast(err.message); }
}
export function forget() { S.data = null; }

export async function html() {
  if (!S.data) {
    try { S.data = await H.api('/api/contracts/builder'); S.error = null; } catch (err) { S.error = err.message; }
  }
  if (S.error) return `<div class="card notice error" data-cb-root><p>${esc(S.error)}</p></div>`;
  if (S.open === 'settings') return `<div data-cb-root>${settingsHtml()}</div>`;
  if (S.open === 'edit' && S.spec) return `<div data-cb-root>${editorHtml()}</div>`;
  return `<div data-cb-root>${listHtml()}</div>`;
}

// ---------- the list ----------

function listHtml() {
  const d = S.data;
  const setups = d.setups.filter((s) => s.status !== 'done' || Date.now() - Date.parse(s.updatedAt) < 21 * 86_400_000);
  const proj = (k) => d.projects.find((p) => p.key === k)?.name || k;
  const setupRow = (s) => {
    const cls = { done: 'good', failed: 'bad', 'needs-project': 'warn' }[s.status] || '';
    const sp = s.spec || {};
    return `<li class="cb-setup">
      <div class="cb-setup-head"><strong>${esc(s.customer || 'Customer not known')}</strong> <span class="muted">quote ${esc(s.quoteNumber || '—')} · accepted ${dayText(s.acceptedOn)}</span>
        <span class="cb-chip ${cls}">${esc(SETUP_STATUS[s.status] || s.status)}</span></div>
      <p class="muted small">${esc(sp.tier || '')} · ${dayText(sp.start)} to ${dayText(sp.end)} · ${sp.tokens || 0} tokens · ${sp.service?.visits || 0} service and ${sp.calibration?.visits || 0} calibration visits</p>
      ${s.contractKey ? `<p class="small">Contract <a href="https://promtek.atlassian.net/browse/${esc(s.contractKey)}" target="_blank" rel="noopener">${esc(s.contractKey)}</a>${s.steps?.items?.count ? `, with ${s.steps.items.count} items under it` : ''}${s.steps?.quotePdf && String(s.steps.quotePdf).startsWith('skipped') ? '. The quote PDF couldn\'t be fetched from Quoter, so attach it by hand.' : ''}
        · <a href="/api/contracts/builder/oa?setup=${s.id}" target="_blank" rel="noopener">Order Acknowledgement</a></p>` : ''}
      ${s.status === 'failed' ? `<div class="notice error small"><p>${esc(s.error || 'It stopped.')}</p></div><p><button class="btn secondary" data-cb-retry="${s.id}">Retry</button></p>` : ''}
      ${s.status === 'needs-project' ? `<p class="small">The hub couldn't tell which Jira customer this is for.</p>
        <p class="row"><select data-cb-project-for="${s.id}"><option value="">Choose the customer…</option>${d.projects.filter((p) => p.country === s.country).map((p) => `<option value="${esc(p.key)}">${esc(p.name)} (${esc(p.key)})</option>`).join('')}</select>
        <button class="btn" data-cb-set-project="${s.id}">Set it up</button></p>` : ''}
    </li>`;
  };
  const draftRow = (x) => `<li class="cb-draft" data-cb-open="${x.id}" tabindex="0" role="button">
      <span><strong>${esc(x.customer || 'No customer yet')}</strong>${x.renewalOf ? ` <span class="cb-chip">Renewal of ${esc(x.renewalOf)}</span>` : ''}
        <small class="muted">${esc(x.spec?.tier || '')} · ${dayText(x.spec?.start)} to ${dayText(x.spec?.end)} · ${x.status === 'done' ? 'set up in Jira' : x.quoteNumber ? `in Quoter as ${esc(x.quoteNumber)}` : 'not in Quoter yet'} · changed ${whenText(x.updatedAt)}${x.updatedBy ? ` by ${esc(x.updatedBy)}` : ''}</small></span>
      <span class="num">${money(x.total, x.country)}</span></li>`;
  const open = d.drafts.filter((x) => x.status !== 'done');
  return `<div class="row cb-top"><button class="btn" data-cb-new="1">New contract</button>${d.canSet ? '<button class="btn secondary" data-cb-settings="1">Prices and people</button>' : ''}</div>
    ${setups.length ? `<section class="card"><h2 style="margin-top:0">Accepted contracts</h2><ul class="plain cb-setups">${setups.map(setupRow).join('')}</ul>
      <p class="help">When Quoter says a contract quote has been accepted, the contract is made in Jira with every invoice, visit and token under it, the Order Acknowledgement attached, and moved to Contract Confirmed.</p></section>` : ''}
    <section class="card"><h2 style="margin-top:0">Contracts being put together</h2>
      ${open.length ? `<ul class="plain cb-drafts">${open.map(draftRow).join('')}</ul>` : '<p class="muted">None at the moment. Start a new one, or choose Renew on a contract.</p>'}
      <p class="help">Make the quote in Quoter from what the builder lists, then type its quote number into the draft so the hub knows which contract it is when it's accepted.</p></section>`;
}

// ---------- the editor ----------

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
function field(label, inner, hint = '') { return `<label class="cb-field"><span>${label}</span>${inner}${hint ? `<small class="muted">${hint}</small>` : ''}</label>`; }
const input = (path, value, type = 'text', extra = '') => `<input type="${type}" data-cb-f="${path}" value="${esc(value ?? '')}" ${extra}>`;
const check = (path, value, label) => `<label class="switch cb-switch"><input type="checkbox" data-cb-f="${path}"${value ? ' checked' : ''}><span></span>${label}</label>`;

// What's been typed for equipment and weighers on other contracts, for the fields' drop-downs: this
// customer's first, then everyone else's, each once.
const PAST = [['equipment', 'name'], ['equipment', 'location'], ['weighers', 'ref'], ['weighers', 'size'], ['weighers', 'amplifier']];
function pastSpecs() {
  const d = S.data || {};
  if (Array.isArray(d.past)) return d.past.filter((x) => !S.draftId || x.draftId !== S.draftId);
  return [...(d.drafts || []).filter((x) => x.id !== S.draftId).map((x) => x.spec), ...(d.setups || []).map((x) => x.spec)].filter(Boolean);
}
function pastValues(list, key) {
  const mine = S.spec?.projectKey;
  const specs = pastSpecs();
  // This contract's own rows first (so a second line can reuse the first), then this customer's, then everyone's.
  const ordered = [S.spec || {}, ...specs.filter((x) => mine && x.projectKey === mine), ...specs.filter((x) => !mine || x.projectKey !== mine)];
  const seen = new Map();
  for (const sp of ordered) for (const row of sp[list] || []) {
    const v = String(row?.[key] ?? '').trim();
    if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  }
  return [...seen.values()].slice(0, 300);
}
const pastListsHtml = () => PAST.map(([list, key]) => `<datalist id="cb-dl-${list}-${key}">${pastValues(list, key).map((v) => `<option value="${esc(v)}"></option>`).join('')}</datalist>`).join('');
const dl = (list, key) => `list="cb-dl-${list}-${key}" autocomplete="off"`;
// Where a piece of equipment was last put, at this customer first: filled in when its name is picked.
function pastLocation(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return '';
  const mine = S.spec?.projectKey;
  const specs = pastSpecs();
  for (const sp of [...specs.filter((x) => mine && x.projectKey === mine), ...specs]) {
    const hit = (sp.equipment || []).find((e) => String(e.name || '').trim().toLowerCase() === n && String(e.location || '').trim());
    if (hit) return String(hit.location).trim();
  }
  return '';
}
// A weigher's size and amplifier from the last time that weigher (at this customer) was on a contract.
function pastWeigher(ref) {
  const r = String(ref || '').trim().toLowerCase();
  const mine = S.spec?.projectKey;
  if (!r || !mine) return null;
  for (const sp of pastSpecs().filter((x) => x.projectKey === mine)) {
    const hit = (sp.weighers || []).find((w) => String(w.ref || '').trim().toLowerCase() === r);
    if (hit) return hit;
  }
  return null;
}

function editorHtml() {
  const s = S.spec, d = S.data;
  const t = prices().tiers[s.tier] || {};
  const visitRow = (k, label) => `<div class="cb-visits"><strong>${label}</strong>
      ${field('Visits', input(`${k}.visits`, s[k].visits, 'number', 'min="0" max="52"'))}
      ${field('Engineers', input(`${k}.engineers`, s[k].engineers, 'number', 'min="1" max="6"'))}
      ${field('Days each', input(`${k}.days`, s[k].days, 'number', 'min="1" max="10"'))}</div>`;
  const equipment = (s.equipment || []).map((e, i) => `<div class="cb-row">${input(`equipment.${i}.name`, e.name, 'text', `placeholder="Equipment" ${dl('equipment', 'name')}`)}${input(`equipment.${i}.location`, e.location, 'text', `placeholder="Location" ${dl('equipment', 'location')}`)}<button class="btn secondary" data-cb-remove="equipment.${i}" aria-label="Remove">×</button></div>`).join('');
  const weighers = (s.weighers || []).map((w, i) => `<div class="cb-row">${input(`weighers.${i}.ref`, w.ref, 'text', `placeholder="Weigher / meter ref" ${dl('weighers', 'ref')}`)}${input(`weighers.${i}.size`, w.size, 'text', `placeholder="Size (kg)" ${dl('weighers', 'size')}`)}${input(`weighers.${i}.amplifier`, w.amplifier, 'text', `placeholder="Amplifier" ${dl('weighers', 'amplifier')}`)}<button class="btn secondary" data-cb-remove="weighers.${i}" aria-label="Remove">×</button></div>`).join('');
  return `<div class="row cb-top"><button class="btn secondary" data-cb-back="1">All contracts</button>
      <span class="cb-saved muted small" data-cb-saved>${S.dirty ? 'Not saved' : S.draftId ? 'Saved' : ''}</span></div>
    <div class="cb-layout">
    <div class="cb-main">
    <section class="card">
      <h2 style="margin-top:0">${S.renewalOf ? `Renewal of ${esc(S.renewalOf)}` : S.draftId ? 'Contract' : 'New contract'}</h2>
      ${S.renewalFrom ? `<p class="muted small">The current contract runs ${dayText(S.renewalFrom.start)} to ${dayText(S.renewalFrom.end)}${S.renewalFrom.tier ? `, ${esc(S.renewalFrom.tier)}` : ''}. Its details are filled in below; change anything that's different this time.</p>` : ''}
      ${field('Customer', `<select data-cb-f="projectKey"><option value="">Choose the customer…</option>${d.projects.map((p) => `<option value="${esc(p.key)}"${p.key === s.projectKey ? ' selected' : ''}>${esc(p.name)} (${esc(p.key)})${d.projects.some((x) => x.country !== p.country) ? ` · ${p.country === 'sa' ? 'SA' : 'UK'}` : ''}</option>`).join('')}</select>`)}
      <div class="cb-field"><span>Tier</span><span class="segment">${P.TIERS.map((x) => `<button class="seg${s.tier === x ? ' on' : ''}" data-cb-tier="${x}">${x}</button>`).join('')}</span></div>
      <p class="muted small cb-tier-note">${esc(t.response || '')} callouts · ${esc(t.cover || '')} · ${money(t.hourly, s.country)} an hour, ${money(t.mileage, s.country)} a mile · ${t.rollover ? 'token rollover' : 'no rollover'}${t.serviceItems ? ', service items included' : ''}</p>
      <div class="cb-grid3">
        ${field('Start', input('start', s.start, 'date'))}
        ${field('End', input('end', s.end, 'date'))}
        ${field('Renewal chase-up', input('chase', s.chase, 'date'), 'Alerts the Service lead and the tile\'s admins')}
      </div>
      <div class="cb-grid3">
        ${field('Service tokens', input('tokens', s.tokens, 'number', 'min="0" max="500"'))}
        ${field('Invoicing', `<select data-cb-f="invoicing">${d.invoicing.map(([k, l]) => `<option value="${k}"${s.invoicing === k ? ' selected' : ''}>${l}</option>`).join('')}</select>`)}
        ${field('PO number', input('po', s.po), 'If you have it already')}
      </div>
      ${visitRow('service', 'Service visits')}
      ${visitRow('calibration', 'Calibration visits')}
      <div class="cb-switches">${check('phone', s.phone, 'Phone support')}${check('bankHoliday', s.bankHoliday, 'Bank holiday cover')}${check('obsolescence', s.obsolescence, 'Obsolescence report')}${check('hotel', s.hotel, 'Hotel nights')}</div>
    </section>
    <section class="card"><h2 style="margin-top:0">Customer contact</h2>
      <div class="cb-grid3">${field('Name', input('contact.name', s.contact?.name))}${field('Email', input('contact.email', s.contact?.email, 'email'))}${field('Phone', input('contact.phone', s.contact?.phone))}</div>
      ${field('Site address', `<textarea rows="3" data-cb-f="address">${esc(s.address || '')}</textarea>`)}
      <div class="row cb-miles">${field('Miles each way', input('milesEachWay', s.milesEachWay, 'number', 'min="0" step="0.1"'))}<button class="btn secondary" data-cb-miles="1">Work out from the address</button></div>
    </section>
    <section class="card"><h2 style="margin-top:0">Covered by the contract</h2>${pastListsHtml()}
      <p class="help">Equipment and weighers entered on any contract are offered in these fields' drop-downs from then on, this customer's first.</p>
      <h3>Equipment</h3>${equipment}<p><button class="btn secondary" data-cb-add="equipment">Add equipment</button></p>
      <h3>Weighers</h3>${weighers}<p><button class="btn secondary" data-cb-add="weighers">Add a weigher</button></p>
      <h3>Service and calibration schedule</h3>
      <div class="cb-sched">${MONTHS.map((m, i) => { const tags = s.schedule?.[i + 1] || []; return `<div><span>${m}</span>
        <button class="cb-tag${tags.includes('SER') ? ' on' : ''}" data-cb-sched="${i + 1}" data-tag="SER">SER</button><button class="cb-tag${tags.includes('CAL') ? ' on' : ''}" data-cb-sched="${i + 1}" data-tag="CAL">CAL</button></div>`; }).join('')}</div>
      <p><button class="btn secondary" data-cb-suggest="1">Spread the visits evenly</button></p>
    </section>
    </div>
    <aside class="cb-side">
      <section class="card cb-price" data-cb-price>${priceHtml()}</section>
      <section class="card"><h2 style="margin-top:0">In Quoter</h2>
        ${draftOf()?.quoterId
    ? field('Quoter quote number', `<input type="text" value="${esc(S.quoteNumber || '')}" placeholder="Given when it's published in Quoter" readonly>`, S.quoteNumber ? 'From Quoter' : 'Quoter numbers the quote when it\'s published; it appears here by itself')
    : field('Quoter quote number', `<input type="text" data-cb-qn value="${esc(S.quoteNumber || '')}" placeholder="Once it's made in Quoter">`, 'So the hub knows this is the contract when it\'s accepted')}
        <div data-cb-quoter>${quoterHtml()}</div>
        <p class="row"><button class="btn secondary" data-cb-copy="1">Copy for Quoter</button>${S.data.quoterOn && S.draftId && (!draftOf()?.quoterId || draftOf()?.quoterBusy) ? `<button class="btn" data-cb-quoter-send="1"${S.sending ? ' disabled' : ''}>${S.sending ? esc(S.sending) : draftOf()?.quoterBusy ? 'Carry on in Quoter' : 'Make it in Quoter'}</button>` : ''}</p>
        ${draftOf()?.quoterId && !draftOf()?.quoterBusy ? `<p class="muted small">In Quoter${draftOf().quoteNumber ? ` as ${esc(draftOf().quoteNumber)}` : ' as a draft'}: group the visit lines into their bundles there if wanted, then publish it.</p>` : ''}
        ${S.data.canRemake && S.data.quoterOn && draftOf()?.quoterId ? `<p class="row"><button class="btn secondary" data-cb-quoter-remake="1">Make it again in Quoter (developers)</button></p>` : ''}
        ${draftOf()?.quoterError ? `<div class="notice error small"><p>${esc(draftOf().quoterError)}</p></div>` : ''}</section>
      <div class="row cb-actions"><button class="btn" data-cb-save="1">Save</button>${S.draftId ? `<a class="btn secondary" href="/api/contracts/builder/oa?draft=${S.draftId}" target="_blank" rel="noopener">Order Acknowledgement</a><button class="btn secondary danger" data-cb-delete="1">Delete</button>` : ''}</div>
    </aside></div>`;
}

function priceHtml() {
  const s = S.spec;
  const p = P.price(s, prices());
  const rows = p.lines.filter((l) => !l.parent || l.qty).map((l) => `<tr class="${l.bundle ? 'cb-bundle' : l.parent ? 'cb-sub' : ''}"><td>${esc(l.item)}</td><td class="num">${l.qty}</td><td class="num">${l.bundle || !l.parent ? money(l.total, s.country) : ''}</td></tr>`).join('');
  return `<h2 style="margin-top:0">Price</h2>
    <table class="cb-lines"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Total</th></tr></thead><tbody>${rows}</tbody></table>
    <dl class="cb-cats">${Object.entries(p.cats).filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${money(v, s.country)}</dd></div>`).join('')}</dl>
    <p class="cb-total"><span>Total</span><strong>${money(p.total, s.country)}</strong></p>
    ${s.start && s.end ? `<p class="muted small">${esc(P.invoicingText(s.invoicing, s.start, s.end))}${s.invoicing !== 'upfront' ? `, about ${money(p.total / Math.max(1, P.invoices({ invoicing: s.invoicing, start: s.start, end: s.end, accepted: s.start }).length), s.country)} each` : ''}</p>` : ''}`;
}

// What to put into Quoter, line for line.
function quoterText() {
  const s = S.spec, t = prices().tiers[s.tier] || {};
  const p = P.price(s, prices());
  const yes = (b) => (b ? 'Included' : 'Not included');
  const lines = [
    `${s.tier} Maintenance Contract for ${s.customer || '(customer)'}`, '',
    'Configuration:',
    `Contract Type: ${s.tier}`, `Callout Hourly Rates: ${money(t.hourly, s.country)} / hour`, `Callout Mileage Rates: ${money(t.mileage, s.country)} / mile`,
    `Callout Response Times: ${t.response || ''}`, `Invoice payment terms: ${t.terms || ''}`,
    `Service Visit: ${s.service.visits ? `Included (${s.service.engineers} engineer${s.service.engineers > 1 ? 's' : ''} for ${s.service.visits * s.service.days} separate day${s.service.visits * s.service.days > 1 ? 's' : ''} on site)` : 'Not included'}`,
    `Obsolescence Report: ${yes(s.obsolescence)}`, `Support Cover: ${t.cover || ''}`, `Service Tokens: ${s.tokens} tokens`,
    `Calibration Visit: ${s.calibration.visits ? `Included (${s.calibration.engineers} engineers for ${s.calibration.visits * s.calibration.days} separate days on site)` : 'Not included'}`,
    `Dedicated service line: ${yes(t.serviceLine)}`, `Support portal access: ${yes(t.portal)}`, `Token rollover: ${yes(t.rollover)}`, `Service items: ${yes(t.serviceItems)}`,
    `Contract Start Date: ${ukDate(s.start)}`, `Contract End Date: ${ukDate(s.end)}`, '',
    'Line items (quantity):',
    ...p.lines.filter((l) => l.qty || l.bundle).map((l) => `${l.parent ? '    ' : ''}${l.item}: ${l.qty}`),
    '', 'Invoice Schedule:', `Service Contract Invoicing Schedule: ${s.start && s.end ? P.invoicingText(s.invoicing, s.start, s.end) : ''}`, '',
    `Total: ${money(p.total, s.country)}`,
  ];
  if (s.equipment?.length) lines.push('', 'Equipment covered:', ...s.equipment.map((e) => `${e.name}${e.location ? ` - ${e.location}` : ''}`));
  if (s.weighers?.length) lines.push('', 'Weighers covered:', ...s.weighers.map((w) => [w.ref, w.size, w.amplifier].filter(Boolean).join(' - ')));
  const sched = Object.entries(s.schedule || {}).filter(([, v]) => v?.length);
  if (sched.length) lines.push('', 'Schedule:', ...sched.sort((a, b) => a[0] - b[0]).map(([m, v]) => `${MONTHS[m - 1]}: ${v.join(', ')}`));
  return lines.join('\n');
}
function quoterHtml() {
  const s = S.spec;
  const p = P.price(s, prices());
  return `<ul class="plain cb-quoter">${p.lines.filter((l) => l.qty || l.bundle).map((l) => `<li class="${l.parent ? 'cb-sub' : ''}"><span>${esc(l.item)}</span><strong>${l.qty}</strong></li>`).join('')}
    <li><span>Invoicing schedule option</span><strong>${s.start && s.end ? esc(P.invoicingText(s.invoicing, s.start, s.end)) : '—'}</strong></li></ul>`;
}

function refreshSide() {
  const price = view.querySelector('[data-cb-price]'); if (price) price.innerHTML = priceHtml();
  const q = view.querySelector('[data-cb-quoter]'); if (q) q.innerHTML = quoterHtml();
  const saved = view.querySelector('[data-cb-saved]'); if (saved) saved.textContent = S.dirty ? 'Not saved' : 'Saved';
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { const k = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i]; o[k] ??= {}; o = o[k]; }
  o[parts.at(-1)] = value;
}

function applyField(el) {
  const path = el.dataset.cbF;
  const s = S.spec;
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (el.type === 'number') v = el.value === '' ? 0 : num(el.value);
  setPath(s, path, v);
  if (path === 'start' && P.isDate(v)) { s.end = P.yearEnd(v); s.chase = P.chaseDate(s.end); const e = view.querySelector('[data-cb-f="end"]'); if (e) e.value = s.end; const c = view.querySelector('[data-cb-f="chase"]'); if (c) c.value = s.chase; }
  if (path === 'end' && P.isDate(v)) { s.chase = P.chaseDate(v); const c = view.querySelector('[data-cb-f="chase"]'); if (c) c.value = s.chase; }
  if (path === 'projectKey') {
    const p = S.data.projects.find((x) => x.key === v);
    s.customer = p?.name || ''; s.country = p?.country || s.country;
    return true;   // the currency and prices may change, so it's drawn again
  }
  S.dirty = true;
  return false;
}

function onInput(e) {
  const el = e.target;
  if (el.matches('[data-cb-qn]')) { S.quoteNumber = el.value; S.dirty = true; refreshSide(); return; }
  if (el.matches('[data-cb-f]') && el.tagName !== 'SELECT' && el.type !== 'checkbox') { applyField(el); refreshSide(); }
  if (el.matches('[data-cb-price-f]')) setPath(S.settings, el.dataset.cbPriceF, el.type === 'number' ? num(el.value) : el.value);
}
function onChange(e) {
  const el = e.target;
  // Picking equipment or a weigher used before fills in the rest of its row, where that's still empty.
  const m = el.matches('[data-cb-f]') && /^(equipment|weighers)\.(\d+)\.(name|ref)$/.exec(el.dataset.cbF);
  if (m) {
    const row = S.spec[m[1]]?.[Number(m[2])];
    const fill = (key, value) => {
      if (!row || !value || String(row[key] || '').trim()) return;
      row[key] = value; S.dirty = true;
      const box = view.querySelector(`[data-cb-f="${m[1]}.${m[2]}.${key}"]`);
      if (box) box.value = value;
    };
    if (m[1] === 'equipment') fill('location', pastLocation(el.value));
    else { const w = pastWeigher(el.value); if (w) { fill('size', String(w.size || '').trim()); fill('amplifier', String(w.amplifier || '').trim()); } }
    refreshSide();
  }
  if (el.matches('[data-cb-f]') && (el.tagName === 'SELECT' || el.type === 'checkbox')) { if (applyField(el)) { S.dirty = true; H.render(); } else refreshSide(); }
  if (el.matches('[data-cb-assign]')) S.settings.assignees[el.dataset.cbAssign] = el.value;
  if (el.matches('[data-cb-price-f][type="checkbox"]')) setPath(S.settings, el.dataset.cbPriceF, el.checked);
  if (el.matches('[data-cb-set-country]')) { S.setCountry = el.value; S.settings = JSON.parse(JSON.stringify(S.data.settings[S.setCountry])); H.render(); }
}

async function onClick(e) {
  const t = (sel) => e.target.closest(sel);
  if (t('a')) return;
  if (t('[data-cb-new]')) { S.open = 'edit'; S.spec = { ...P.blankSpec({ tier: 'Gold', country: S.data.projects[0]?.country || 'uk', start: null, prices: prices() }) }; S.draftId = null; S.quoteNumber = ''; S.renewalOf = null; S.renewalFrom = null; S.dirty = false; return H.render(); }
  if (t('[data-cb-back]')) { if (S.dirty && !confirmLeave()) return; S.open = null; S.data = null; return H.render(); }
  const openD = t('[data-cb-open]');
  if (openD) {
    const d = S.data.drafts.find((x) => String(x.id) === openD.dataset.cbOpen);
    if (!d) return;
    S.open = 'edit'; S.spec = JSON.parse(JSON.stringify(d.spec)); S.draftId = d.id; S.quoteNumber = d.quoteNumber || ''; S.renewalOf = d.renewalOf; S.renewalFrom = null; S.dirty = false;
    H.render();
    // Made in Quoter and not numbered yet: Quoter is asked whether it's been published.
    if (d.quoterId && !d.quoteNumber && !d.quoterBusy) {
      post('quoter-number', { id: d.id }).then((r) => {
        if (r.gone && S.draftId === d.id) H.toast(`This draft's quote is no longer in Quoter${S.data.canRemake ? ': Make it again in Quoter to start it afresh' : ''}.`);
        if (r.number && S.draftId === d.id && !S.quoteNumber) { S.quoteNumber = r.number; d.quoteNumber = r.number; H.render(); }
      }).catch(() => {});
    }
    return;
  }
  const tier = t('[data-cb-tier]');
  if (tier) {
    const was = S.spec.tier; S.spec.tier = tier.dataset.cbTier;
    // A new tier brings its own tokens and visits, unless they've been changed from the old tier's.
    const old = prices().tiers[was] || {}, nw = prices().tiers[S.spec.tier] || {};
    if (S.spec.tokens === old.tokens) S.spec.tokens = nw.tokens;
    if (S.spec.service.visits === old.serviceVisits) S.spec.service.visits = nw.serviceVisits;
    if (S.spec.calibration.visits === old.calibrationVisits) S.spec.calibration.visits = nw.calibrationVisits;
    S.dirty = true; return H.render();
  }
  const sched = t('[data-cb-sched]');
  if (sched) {
    const m = sched.dataset.cbSched, tag = sched.dataset.tag;
    const list = new Set(S.spec.schedule?.[m] || []);
    list.has(tag) ? list.delete(tag) : list.add(tag);
    S.spec.schedule = { ...(S.spec.schedule || {}), [m]: [...list] };
    S.dirty = true; return H.render();
  }
  if (t('[data-cb-suggest]')) { S.spec.schedule = P.suggestSchedule(S.spec); S.dirty = true; return H.render(); }
  const add = t('[data-cb-add]');
  if (add) { const k = add.dataset.cbAdd; S.spec[k] = [...(S.spec[k] || []), k === 'equipment' ? { name: '', location: '' } : { ref: '', size: '', amplifier: '' }]; S.dirty = true; return H.render(); }
  const rem = t('[data-cb-remove]');
  if (rem) { const [k, i] = rem.dataset.cbRemove.split('.'); S.spec[k].splice(Number(i), 1); S.dirty = true; return H.render(); }
  if (t('[data-cb-miles]')) {
    try { const r = await post('miles', { address: S.spec.address, country: S.spec.country }); S.spec.milesEachWay = r.milesEachWay; S.dirty = true; H.toast(`${r.milesEachWay} miles each way`); return H.render(); }
    catch (err) { return H.toast(err.message); }
  }
  if (t('[data-cb-copy]')) {
    try { await navigator.clipboard.writeText(quoterText()); H.toast('Copied'); } catch { H.toast('Your browser didn\'t allow copying'); }
    return;
  }
  if (t('[data-cb-save]')) return save();
  if (t('[data-cb-quoter-send]')) {
    if (S.sending) return;
    if (S.dirty) await save();
    // Made in steps: sent again until it's finished.
    S.sending = 'Making it in Quoter…'; H.render();
    try {
      let r = null;
      for (let i = 0; i < 10; i++) {
        r = await post('quoter', { id: S.draftId });
        if (r.done) break;
        S.sending = r.progress?.of ? `Making it in Quoter… ${r.progress.sent} of ${r.progress.of} lines` : 'Making it in Quoter…'; H.render();
      }
      if (r?.done) { H.toast(r.notes?.length ? `Made in Quoter, with notes below` : 'Made in Quoter as a draft'); if (r.number) S.quoteNumber = r.number; }
      else H.toast('Still going: press Carry on in Quoter to finish it');
    } catch (err) { H.toast(err.message); }
    S.sending = null;
    S.data = await H.api('/api/contracts/builder'); return H.render();
  }
  if (t('[data-cb-quoter-remake]')) {
    if (!window.confirm('Make this quote again in Quoter? The hub forgets the one already there, which stays in Quoter until it\'s deleted there.')) return;
    try { await post('quoter-remake', { id: S.draftId }); H.toast('Ready to make again: press Make it in Quoter'); } catch (err) { return H.toast(err.message); }
    S.data = await H.api('/api/contracts/builder'); return H.render();
  }
  if (t('[data-cb-delete]')) {
    if (!window.confirm('Delete this contract draft?')) return;
    try { await post('delete', { id: S.draftId }); S.open = null; S.data = null; S.dirty = false; H.toast('Deleted'); return H.render(); } catch (err) { return H.toast(err.message); }
  }
  const retry = t('[data-cb-retry]');
  if (retry) {
    retry.disabled = true;
    try { const r = await post('retry', { id: Number(retry.dataset.cbRetry) }); H.toast(r.status === 'done' ? `Set up as ${r.contractKey}` : r.error || 'Still not finished'); } catch (err) { H.toast(err.message); }
    S.data = null; return H.render();
  }
  const setP = t('[data-cb-set-project]');
  if (setP) {
    const sel = view.querySelector(`[data-cb-project-for="${setP.dataset.cbSetProject}"]`);
    if (!sel?.value) return H.toast('Choose the customer first');
    setP.disabled = true;
    try { const r = await post('project', { id: Number(setP.dataset.cbSetProject), projectKey: sel.value }); H.toast(r.status === 'done' ? `Set up as ${r.contractKey}` : r.error || 'Started'); } catch (err) { H.toast(err.message); }
    S.data = null; return H.render();
  }
  if (t('[data-cb-settings]')) { S.open = 'settings'; S.setCountry = Object.keys(S.data.settings)[0]; S.settings = JSON.parse(JSON.stringify(S.data.settings[S.setCountry])); return H.render(); }
  if (t('[data-cb-settings-save]')) {
    try { await post('settings', { country: S.setCountry, prices: S.settings.prices, assignees: S.settings.assignees, signature: S.settings.signature, tiersImage: S.settings.tiersImage || '' }); H.toast('Saved'); S.data = null; S.open = null; return H.render(); }
    catch (err) { return H.toast(err.message); }
  }
}

const confirmLeave = () => window.confirm('Leave without saving this contract?');

async function save() {
  if (S.busy) return;
  S.busy = true;
  try {
    const r = await post('draft', { id: S.draftId, spec: { ...S.spec, renewalOf: S.renewalOf }, quoteNumber: S.quoteNumber, status: S.quoteNumber ? 'sent' : 'draft' });
    S.draftId = r.id; S.dirty = false;
    H.toast('Saved');
    const fresh = await H.api('/api/contracts/builder'); S.data = fresh;
    const d = fresh.drafts.find((x) => x.id === r.id); if (d) S.spec = JSON.parse(JSON.stringify(d.spec));
    H.render();
  } catch (err) { H.toast(err.message); }
  finally { S.busy = false; }
}

// ---------- prices and people ----------

function settingsHtml() {
  const d = S.data, st = S.settings, c = S.setCountry;
  const pf = (path, value, type = 'number', step = '0.01') => `<input type="${type}" ${type === 'number' ? `step="${step}"` : ''} data-cb-price-f="${path}" value="${esc(value ?? '')}">`;
  const tierRows = [['token', 'Token price'], ['hourly', 'Engineer an hour'], ['mileage', 'A mile'], ['phone', 'Phone support'], ['tokens', 'Tokens included', '1'],
    ['serviceVisits', 'Service visits', '1'], ['calibrationVisits', 'Calibration visits', '1'], ['response', 'Callout response', 'text'], ['terms', 'Payment terms', 'text'], ['cover', 'Support cover', 'text']];
  // This country's people, then admins from the other country, who can be given anything.
  const people = [...d.people.filter((p) => p.country === c), ...d.people.filter((p) => p.country !== c && p.admin).map((p) => ({ ...p, name: `${p.name} (${p.country === 'sa' ? 'South Africa' : 'UK'})` }))];
  return `<div class="row cb-top"><button class="btn secondary" data-cb-back="1">All contracts</button>
      ${Object.keys(d.settings).length > 1 ? `<select data-cb-set-country>${Object.keys(d.settings).map((k) => `<option value="${k}"${k === c ? ' selected' : ''}>${k === 'sa' ? 'South Africa' : 'UK'}</option>`).join('')}</select>` : ''}</div>
    <section class="card"><h2 style="margin-top:0">Prices (${c === 'sa' ? 'rand' : 'pounds'})</h2>
      <div class="table-wrap"><table class="cb-prices"><thead><tr><th></th>${P.TIERS.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>
        ${tierRows.map(([k, l, step]) => `<tr><th scope="row">${l}</th>${P.TIERS.map((x) => `<td>${pf(`prices.tiers.${x}.${k}`, st.prices.tiers[x][k], step === 'text' ? 'text' : 'number', step || '0.01')}</td>`).join('')}</tr>`).join('')}
        ${[['rollover', 'Token rollover'], ['serviceItems', 'Service items'], ['serviceLine', 'Dedicated line'], ['portal', 'Support portal']].map(([k, l]) => `<tr><th scope="row">${l}</th>${P.TIERS.map((x) => `<td><input type="checkbox" data-cb-price-f="prices.tiers.${x}.${k}"${st.prices.tiers[x][k] ? ' checked' : ''}></td>`).join('')}</tr>`).join('')}
      </tbody></table></div>
      <div class="cb-grid4">${[['bankHoliday', 'Bank holiday cover'], ['obsolescence', 'Obsolescence report'], ['sundries', 'Service sundries, a visit'], ['expenses', 'Expenses, an engineer a day'], ['hotel', 'Hotel, a night'], ['weightHire', 'Weight hire, a day'], ['apprentice', 'Second engineer an hour'], ['hoursPerDay', 'Hours charged a day']]
        .map(([k, l]) => field(l, pf(`prices.${k}`, st.prices[k]))).join('')}</div>
      <p class="help">These price the builder's contracts the way Quoter prices them. The tokens and visits are where each tier starts; they can be changed on any contract.</p></section>
    <section class="card"><h2 style="margin-top:0">Who items are assigned to</h2>
      <div class="cb-grid3">${Object.entries(ROLE_NAMES).map(([k, l]) => field(l, `<select data-cb-assign="${k}"><option value="">Nobody</option>${people.map((p) => `<option value="${esc(p.accountId)}"${st.assignees[k] === p.accountId ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`)).join('')}</div>
      ${field('Signed on the Order Acknowledgement by', `<input type="text" data-cb-price-f="signature" value="${esc(st.signature || '')}">`)}
      ${field('Tier comparison picture (its address in Quoter)', `<input type="url" data-cb-price-f="tiersImage" value="${esc(st.tiersImage || '')}" placeholder="${S.setCountry === 'sa' ? 'https://… (none until one is set)' : 'Blank: the UK picture already in Quoter'}">`,
    'Goes at the top of each tier\'s Maintenance Contract Configuration block, above the configuration. In Quoter, open one of those content blocks, right-click the picture, choose Copy image address and paste it here.')}
    </section>
    <p class="row"><button class="btn" data-cb-settings-save="1">Save</button></p>`;
}
