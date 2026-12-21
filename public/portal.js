// The customer portal page: a customer's jobs, invoicing milestones, documents, support requests, quotes
// and service contract, read from /c/<link>/data. View-only, apart from raising a support request (PSC)
// and asking for a quote.
(() => {
  const root = document.getElementById('portal');
  const base = root.dataset.base;
  const main = root.querySelector('.pt-main');
  let data = null;
  let open = null;            // 'psc' | 'quote' | null: the form showing
  let sent = null;            // what was just sent, to say so
  let busy = false;
  let pscType = null;
  let tab = location.hash === '#documentation' ? 'docs' : 'overview';
  const docOpen = (() => { try { return new Set(JSON.parse(localStorage.getItem('promtek-portal-docs-open') || '[]')); } catch { return new Set(); } })();
  const keepDocOpen = () => { try { localStorage.setItem('promtek-portal-docs-open', JSON.stringify([...docOpen].slice(-200))); } catch { /* not kept */ } };

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const day = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const ago = (iso) => {
    if (!iso) return '';
    const d = (Date.now() - Date.parse(iso)) / 86_400_000;
    if (d < 1) return 'today';
    if (d < 2) return 'yesterday';
    if (d < 14) return `${Math.floor(d)} days ago`;
    return day(iso);
  };
  const bar = (p, cls = '') => `<span class="pt-bar ${cls}" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100"><span data-w="${Math.max(0, Math.min(100, p))}"></span></span>`;
  // Widths are set here: the page's security rules don't allow them written into the HTML.
  const widths = () => { for (const el of main.querySelectorAll('[data-w]')) el.style.width = `${el.dataset.w}%`; };
  const remembered = () => { try { return JSON.parse(localStorage.getItem('promtek-portal-contact') || '{}'); } catch { return {}; } };
  const remember = (c) => { try { localStorage.setItem('promtek-portal-contact', JSON.stringify(c)); } catch { /* not kept */ } };
  const section = (title, body, { sub = '', id = '' } = {}) => `<section class="pt-section"${id ? ` id="${id}"` : ''}><h2>${title}</h2>${sub ? `<p class="pt-sub">${sub}</p>` : ''}${body}</section>`;
  // Sections that fold away, remembered on this device.
  const folded = (() => { try { return new Set(JSON.parse(localStorage.getItem('promtek-portal-folded') || '[]')); } catch { return new Set(); } })();
  const fold = (id, title, count, body, { startShut = false } = {}) => `<details class="pt-section pt-fold" data-fold="${id}"${folded.has(id) || (startShut && !folded.has(`${id}:open`)) ? '' : ' open'}>
      <summary><h2>${title}</h2>${count === null ? '' : `<span class="pt-count">${count}</span>`}</summary>${body}</details>`;
  const STATE_WORD = { done: 'Done', doing: 'In progress', todo: 'To do' };
  const taskList = (tasks, cls = '') => (tasks.length ? `<ul class="pt-tasks ${cls}">${tasks.map((t) => `<li class="${t.state}"><span class="pt-task-dot" aria-hidden="true"></span><span class="pt-task-name">${esc(t.title || t.key)}</span><span class="pt-task-status">${esc(t.status || STATE_WORD[t.state])}</span>
      ${t.tasks?.length ? taskList(t.tasks, 'sub') : ''}</li>`).join('')}</ul>` : '');

  async function load() {
    try {
      const res = await fetch(`${base}/data`, { headers: { Accept: 'application/json' } });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'This page can\'t be shown just now.');
      data = body;
      document.title = `${data.customer} | Promtek`;
      draw();
    } catch (err) {
      main.innerHTML = `<section class="pt-card pt-gone"><h1>This page can't be shown just now</h1><p>${esc(err.message)}</p></section>`;
    }
  }

  // ---------- the dashboard ----------

  function docsHtml(list) {
    if (!list.length) return '';
    return `<ul class="pt-docs">${list.map((d) => `<li><span class="pt-doc-name">${esc(d.name)}${d.version > 1 ? ` <small>issue ${d.version}</small>` : ''}${d.part ? ` <small>${esc(d.part)}</small>` : ''}${d.file ? ` <small>${esc(d.file)}</small>` : ''}</span>
      <span class="pt-doc-files">${d.date ? `<small>${esc(day(d.date))}</small>` : ''}${d.files.map((f) => `<a class="pt-link" href="${base}/${esc(f.path)}" download>${esc(f.kind)}</a>`).join('')}</span></li>`).join('')}</ul>`;
  }

  // The Documentation tab: each job (in progress, or finished in the last year) with its documents.
  function documentationHtml(d) {
    const jobs = d.documentation || [];
    if (!jobs.length) return section('Documentation', '<p class="pt-empty">No documents yet. Documents for your jobs appear here as they\'re issued.</p>');
    // Each job folds away, shut to start with, so the list is short; those opened stay open on this device.
    const job = (j) => `<details class="pt-card pt-job pt-doc-job${j.done ? ' done' : ''}" data-doc-job="${esc(j.key)}"${docOpen.has(j.key) ? ' open' : ''}>
        <summary class="pt-job-head"><div><h3>${esc(j.title || j.key)}</h3><p class="pt-sub">${esc(j.key)}${j.started ? `, ordered ${esc(day(j.started))}` : ''}${j.finished ? `, finished ${esc(day(j.finished))}` : ''}</p></div>
        <span class="pt-doc-job-side"><span class="pt-count">${j.documents.length} document${j.documents.length === 1 ? '' : 's'}</span><span class="pt-chip stage">${j.done ? 'Complete' : 'In progress'}</span></span></summary>
        ${docsHtml(j.documents)}</details>`;
    const active = jobs.filter((j) => !j.done);
    const done = jobs.filter((j) => j.done);
    const tools = jobs.length > 1 ? `<div class="pt-doc-tools"><button class="pt-link" data-doc-all="open">Open all</button><button class="pt-link" data-doc-all="shut">Close all</button></div>` : '';
    return `${tools}${active.length ? section('Jobs in progress', active.map(job).join('')) : ''}${done.length ? section('Finished in the last year', done.map(job).join('')) : ''}`;
  }

  function jobHtml(j) {
    const s = data.sections;
    const parts = s.jobs && j.parts.length ? `<div class="pt-parts">${j.parts.map((p) => `<details class="pt-part"${p.state === 'doing' ? ' open' : ''}>
        <summary><span class="pt-part-name">${esc(p.name)}${p.title && p.title.toLowerCase() !== p.name.toLowerCase() ? ` <small>${esc(p.title)}</small>` : ''}</span><span class="pt-part-status ${p.state}">${esc(p.status)}</span></summary>
        ${p.tasks.length ? taskList(p.tasks) : '<p class="pt-empty pt-small">No tasks listed yet.</p>'}</details>`).join('')}</div>` : '';
    const tasks = s.jobs && j.tasks.length ? `<details class="pt-part pt-legacy" open><summary><span class="pt-part-name">Tasks</span><span></span></summary>${taskList(j.tasks)}</details>` : '';
    const inv = j.invoicing;
    const invoicing = s.invoicing && inv && inv.milestones.length ? `<div class="pt-inv"><h4>Invoicing</h4>
        <p class="pt-sub">${inv.invoiced}% invoiced, ${inv.paid}% paid</p>
        <ol class="pt-miles">${inv.milestones.map((m) => `<li class="${m.state}"><span class="pt-mile-name">${esc(m.name)}</span>${m.percent != null ? `<span class="pt-mile-pct">${m.percent}%</span>` : ''}<span class="pt-chip ${m.state}">${esc(m.label)}${m.date ? `, ${esc(day(m.date))}` : ''}</span></li>`).join('')}</ol></div>` : '';
    return `<article class="pt-card pt-job${j.done ? ' done' : ''}">
      <div class="pt-job-head"><div><h3>${esc(j.title || j.key)}</h3><p class="pt-sub">${esc(j.key)}${j.started ? `, ordered ${esc(day(j.started))}` : ''}${j.finished ? `, finished ${esc(day(j.finished))}` : ''}</p></div><span class="pt-chip stage">${esc(j.stage)}</span></div>
      ${parts}${tasks}${invoicing}
    </article>`;
  }

  function tokensHtml(t) {
    if (!t) return '';
    const uses = t.uses || [];
    return `<div class="pt-tokens">
        <div class="pt-token-counts">
          <div><b>${t.available ?? '—'}</b><span>available</span></div>
          <div><b>${t.used ?? '—'}</b><span>used</span></div>
          ${t.overdraft ? `<div class="over"><b>${t.overdraft}</b><span>overdraft</span></div>` : ''}
        </div>
        <p class="pt-sub">Each token covers ${t.hoursEach} hours of support time.</p>
        ${uses.length ? `<details class="pt-fold-inline"><summary>What used them (${uses.length})</summary><ul class="pt-token-uses">${uses.map((u) => `<li>
          <span class="pt-token-what"><span class="pt-chip ${u.kind === 'order' ? 'order' : 'service'}">${u.kind === 'order' ? 'Order' : 'Service request'}</span>
            <span>${u.key ? `<span class="pt-key">${esc(u.key)}</span> ` : ''}${esc(u.title || (u.kind === 'order' ? 'An order\'s token cost' : 'Support time'))}${u.note ? ` <small>${esc(u.note)}</small>` : ''}</span></span>
          <span class="pt-token-side">${u.overdraft ? '<span class="pt-chip overdue">Overdraft</span>' : ''}${u.date ? `<small>${esc(day(u.date))}</small>` : ''}</span></li>`).join('')}</ul></details>` : ''}
      </div>`;
  }

  function pscHtml(p) {
    return `<li><div><span class="pt-key">${esc(p.key)}</span> ${esc(p.title)}<small>${esc(p.type)}, raised ${esc(day(p.raised))}${p.resolved ? `, resolved ${esc(day(p.resolved))}` : p.updated ? `, updated ${esc(ago(p.updated))}` : ''}</small></div>
      <span class="pt-chip ${p.open ? 'open' : 'paid'}">${esc(p.status)}</span></li>`;
  }

  function draw() {
    const d = data;
    const s = d.sections;
    const active = d.jobs.filter((j) => !j.done);
    const finished = d.jobs.filter((j) => j.done);
    const openPscs = d.pscs.filter((p) => p.open);
    const closedPscs = d.pscs.filter((p) => !p.open);
    const stat = (n, label) => `<div class="pt-stat"><b>${n}</b><span>${label}</span></div>`;
    const actions = (s.raisePsc || s.raiseCondor || s.requestQuote) ? `<div class="pt-actions">
        ${s.raisePsc || s.raiseCondor ? `<button class="pt-btn" data-open="psc"${open === 'psc' ? ' aria-pressed="true"' : ''}>Raise a support request</button>` : ''}
        ${s.requestQuote ? `<button class="pt-btn alt" data-open="quote"${open === 'quote' ? ' aria-pressed="true"' : ''}>Ask for a quote</button>` : ''}</div>` : '';
    main.innerHTML = `
      <section class="pt-hello"><h1>${esc(d.customer)}</h1><p>Your work with Promtek, kept up to date. ${d.live === false ? 'Our systems couldn\'t be reached just now, so this is as of our last check' : 'Checked'} ${esc(new Date(d.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}.</p>
        <div class="pt-stats">${s.jobs || s.invoicing ? stat(active.length, active.length === 1 ? 'job in progress' : 'jobs in progress') : ''}${s.pscs ? stat(openPscs.length, openPscs.length === 1 ? 'open support request' : 'open support requests') : ''}${s.quotes ? stat(d.quotes.length, d.quotes.length === 1 ? 'quote in hand' : 'quotes in hand') : ''}${s.contract && d.contracts.length ? `<div class="pt-stat"><b>${d.contracts.length === 1 ? esc(d.contracts[0].tier || 'Active') : d.contracts.length}</b><span>${d.contracts.length === 1 ? 'service contract' : 'service contracts'}</span></div>` : ''}</div>
        ${actions}</section>
      ${sent ? `<section class="pt-card pt-sent" role="status"><h3>${esc(sent.title)}</h3><p>${esc(sent.text)}</p><button class="pt-link" data-done>OK</button></section>` : ''}
      ${open === 'psc' ? pscForm() : open === 'quote' ? quoteForm() : ''}
      ${s.documents ? `<nav class="pt-tabs" role="tablist"><button role="tab" class="pt-tab" data-tab="overview" aria-selected="${tab !== 'docs'}">Overview</button><button role="tab" class="pt-tab" data-tab="docs" aria-selected="${tab === 'docs'}">Documentation${(d.documentation || []).length ? ` <span class="pt-count">${d.documentation.reduce((n, j) => n + j.documents.length, 0)}</span>` : ''}</button></nav>` : ''}
      ${s.documents && tab === 'docs' ? documentationHtml(d) : `
      ${s.jobs || s.invoicing ? fold('jobs', 'Jobs in progress', active.length, active.length ? active.map(jobHtml).join('') : '<p class="pt-empty">Nothing in progress just now.</p>') : ''}
      ${(s.jobs || s.invoicing) && finished.length ? fold('finished', 'Recently finished', finished.length, finished.map(jobHtml).join(''), { startShut: true }) : ''}
      ${s.pscs ? fold('pscs', 'Support requests', openPscs.length, `${openPscs.length ? `<ul class="pt-list">${openPscs.map(pscHtml).join('')}</ul>` : '<p class="pt-empty">No open support requests.</p>'}
          ${closedPscs.length ? `<details class="pt-fold-inline"><summary>Resolved in the last two months (${closedPscs.length})</summary><ul class="pt-list">${closedPscs.map(pscHtml).join('')}</ul></details>` : ''}`) : ''}
      ${s.quotes ? fold('quotes', 'Quotes', d.quotes.length, d.quotes.length ? `<ul class="pt-list">${d.quotes.map((q) => `<li><div><span class="pt-key">${esc(q.key)}</span> ${esc(q.title)}<small>Asked for ${esc(day(q.asked))}</small></div><span class="pt-chip open">${esc(q.status)}</span></li>`).join('')}</ul>` : '<p class="pt-empty">No quotes in hand.</p>') : ''}
      ${s.contract && d.contracts.length ? section(d.contracts.length === 1 ? 'Service contract' : 'Service contracts', d.contracts.map((c) => `<div class="pt-card pt-contract">
          ${d.contracts.length > 1 && c.title ? `<h3>${esc(c.title)}</h3>` : ''}${tokensHtml(c.tokens)}<dl>
          <div><dt>Level</dt><dd>${esc(c.tier || 'Active')}</dd></div>${c.start ? `<div><dt>Started</dt><dd>${esc(day(c.start))}</dd></div>` : ''}
          ${c.renewal ? `<div><dt>Renewal</dt><dd>${esc(day(c.renewal))}${c.renewalDue ? ' <span class="pt-chip ready">Due for renewal</span>' : ''}</dd></div>` : ''}${c.end ? `<div><dt>Ends</dt><dd>${esc(day(c.end))}</dd></div>` : ''}</dl></div>`).join('')) : ''}
      `}
      <footer class="pt-foot"><p>This page is for ${esc(d.customer)} only. Please keep the link within your company.</p></footer>`;
    widths();
  }

  // ---------- raising things ----------

  const contactFields = () => {
    const c = remembered();
    return `<fieldset class="pt-contact"><legend>Your details</legend><p class="pt-sub">So we know who to reply to.</p>
      <div class="pt-row"><label>Name<input name="name" required maxlength="120" autocomplete="name" value="${esc(c.name || '')}"></label>
      <label>Email<input name="email" type="email" required maxlength="160" autocomplete="email" value="${esc(c.email || '')}"></label>
      <label>Phone<input name="phone" type="tel" maxlength="40" autocomplete="tel" value="${esc(c.phone || '')}"></label></div>
      <label class="pt-hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label></fieldset>`;
  };

  function pscForm() {
    const choices = data.pscChoices;
    return `<form class="pt-card pt-form" data-form="psc"><h2>Raise a support request</h2>
      <fieldset><legend>What kind of request is it?</legend><div class="pt-types">${choices.map((c) => `<label class="pt-type${c.condor ? ' condor' : ''}${pscType === c.type ? ' on' : ''}"><input type="radio" name="type" value="${esc(c.type)}"${pscType === c.type ? ' checked' : ''} required><b>${esc(c.label)}</b><span>${esc(c.about)}</span></label>`).join('')}</div></fieldset>
      <label>Summary<input name="summary" required maxlength="250" placeholder="A few words, such as: Line 2 checkweigher rejecting good packs"></label>
      <label>Details<textarea name="description" rows="5" maxlength="20000" placeholder="What's happening, where, since when, and anything you've tried"></textarea></label>
      <label>Pictures, up to 5<input name="files" type="file" accept="image/*" multiple></label>
      ${contactFields()}
      <div class="pt-actions"><button class="pt-btn" type="submit"${busy ? ' disabled' : ''}>${busy ? 'Sending…' : 'Send to Promtek'}</button><button class="pt-link" type="button" data-close>Cancel</button></div></form>`;
  }

  function quoteForm() {
    return `<form class="pt-card pt-form" data-form="quote"><h2>Ask for a quote</h2>
      <label>What's it for?<input name="title" required maxlength="200" placeholder="A few words, such as: Second checkweigher for line 3"></label>
      <label>What you need<textarea name="description" rows="6" required maxlength="20000" placeholder="What you'd like, where, any deadline, and anything we should know"></textarea></label>
      <fieldset><legend>Which areas?</legend><p class="pt-sub">Choose any, or none if you're not sure.</p><div class="pt-checks">${data.quoteAreas.map((a) => `<label class="pt-check"><input type="checkbox" name="areas" value="${esc(a.id)}"> ${esc(a.label)}</label>`).join('')}</div></fieldset>
      ${contactFields()}
      <div class="pt-actions"><button class="pt-btn" type="submit"${busy ? ' disabled' : ''}>${busy ? 'Sending…' : 'Send to Promtek'}</button><button class="pt-link" type="button" data-close>Cancel</button></div></form>`;
  }

  function showError(form, message) {
    let box = form.querySelector('.pt-error');
    if (!box) { box = document.createElement('p'); box.className = 'pt-error'; box.setAttribute('role', 'alert'); form.querySelector('.pt-actions').before(box); }
    box.textContent = message;
  }

  async function submit(form) {
    if (busy) return;
    const kind = form.dataset.form;
    const fd = new FormData(form);
    const contact = { name: String(fd.get('name') || '').trim(), email: String(fd.get('email') || '').trim(), phone: String(fd.get('phone') || '').trim() };
    busy = true;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      let res;
      if (kind === 'psc') res = await fetch(`${base}/psc`, { method: 'POST', body: fd });
      else {
        const body = { title: fd.get('title'), description: fd.get('description'), areas: fd.getAll('areas'), ...contact, website: fd.get('website') };
        res = await fetch(`${base}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      }
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'That couldn\'t be sent. Try again shortly.');
      remember(contact);
      sent = kind === 'psc'
        ? { title: `Thanks, we've got it${out.key ? `: ${out.key}` : ''}`, text: `${out.condor ? 'Our Condor team' : 'Our support team'} will pick it up and reply to ${contact.email}.${out.pictureProblem ? ` ${out.pictureProblem}` : ''}` }
        : { title: `Thanks, we've got your request${out.key ? `: ${out.key}` : ''}`, text: `Our sales team will be in touch at ${contact.email}.` };
      open = null; pscType = null;
      busy = false;
      await load();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      busy = false;
      btn.disabled = false; btn.textContent = 'Send to Promtek';
      showError(form, err.message);
    }
  }

  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d.matches?.('[data-doc-job]')) return;
    if (d.open) docOpen.add(d.dataset.docJob); else docOpen.delete(d.dataset.docJob);
    keepDocOpen();
  }, true);
  document.addEventListener('click', (e) => {
    const all = e.target.closest('[data-doc-all]');
    if (all) {
      const open = all.dataset.docAll === 'open';
      for (const d of main.querySelectorAll('[data-doc-job]')) d.open = open;
      return;
    }
    const t = e.target.closest('[data-tab]');
    if (t) {
      tab = t.dataset.tab === 'docs' ? 'docs' : 'overview';
      try { history.replaceState(null, '', tab === 'docs' ? '#documentation' : location.pathname); } catch { /* fine */ }
      draw();
      return;
    }
    const b = e.target.closest('[data-open], [data-close], [data-done]');
    if (!b) return;
    if (b.dataset.open) { open = open === b.dataset.open ? null : b.dataset.open; sent = null; draw(); main.querySelector('form [name]')?.focus(); main.querySelector('form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    else if (b.hasAttribute('data-close')) { open = null; pscType = null; draw(); }
    else if (b.hasAttribute('data-done')) { sent = null; draw(); }
  });
  document.addEventListener('change', (e) => {
    if (e.target.name === 'type' && e.target.closest('[data-form=psc]')) {
      pscType = e.target.value;
      for (const l of main.querySelectorAll('.pt-type')) l.classList.toggle('on', l.querySelector('input').checked);
    }
  });
  document.addEventListener('toggle', (e) => {
    const d = e.target.closest?.('[data-fold]');
    if (!d || e.target !== d) return;
    const id = d.dataset.fold;
    folded.delete(id); folded.delete(`${id}:open`);
    if (!d.open) folded.add(id); else if (id === 'finished') folded.add(`${id}:open`);
    try { localStorage.setItem('promtek-portal-folded', JSON.stringify([...folded])); } catch { /* not kept */ }
  }, true);
  document.addEventListener('submit', (e) => {
    const form = e.target.closest('form[data-form]');
    if (!form) return;
    e.preventDefault();
    submit(form);
  });

  load();
})();
