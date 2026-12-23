// Quick tasks on the home screen: things a person can fill in straight away, without going into a tile.
//   targetEnd       order invoice milestones still New with no Target End (leads, for their teams; management, all)
//   expectedMonth   pending quotes with no expected acceptance month (leads, for their teams; sales and developers, all)
//   difficulty      open job categories with no difficulty set (Service's lead, Service jobs; Projecting's lead, Projecting and Condor jobs)
import { canTile } from './permissions.js';

const teamOfDivision = (d) => (/service/i.test(d || '') ? 'Service' : /condor/i.test(d || '') ? 'Condor' : 'Projecting');

export async function quickTasks(env, viewer) {
  const all = Boolean(viewer.isAdmin || (viewer.groups || []).includes('management'));
  const leads = viewer.leads || [];
  const out = { targetEnd: [], expectedMonth: [] };
  const canDates = Boolean(viewer.isAdmin || viewer.can?.invoiceUpdate || viewer.can?.invoiceDates);
  if (canDates && (all || leads.length) && canTile(viewer, 'invoicing')) {
    const Wip = await import('./wip.js');
    const first = await Wip.invoicing(env, viewer, {}).catch(() => null);
    const lists = first ? [first] : [];
    if (first && !first.regionLocked) for (const k of Object.keys(first.regions || {})) if (k !== first.region) lists.push(await Wip.invoicing(env, viewer, { region: k }).catch(() => null));
    for (const d of lists.filter(Boolean)) {
      for (const i of d.invoices) {
        if (i.kind !== 'order' || i.token || i.stage !== 'upcoming' || i.targetEnd) continue;
        const o = d.orders[i.order] || {};
        const team = teamOfDivision(o.division);
        if (!all && !leads.includes(team) && !(team === 'Condor' && leads.includes('Projecting'))) continue;
        out.targetEnd.push({ key: i.key, order: i.order, org: i.org, title: o.title || '', terms: i.terms, value: i.value, region: d.region, team, created: i.created || null });
      }
    }
    out.targetEnd.sort((a, b) => (b.value || 0) - (a.value || 0));
  }
  if (leads.length || (viewer.groups || []).some((g) => g === 'sales' || g === 'developer')) {
    try { const n = await (await import('./quotestatus.js')).needingMonth(env, viewer); out.expectedMonth = n.quotes; out.expectedTeams = n.teams; } catch { out.expectedMonth = []; }
  }
  if (leads.length) {
    try { out.difficulty = await unscoredJobs(env, viewer, leads); } catch (err) { console.warn('Quick tasks, difficulty:', err.message); out.difficulty = []; }
  }
  // XP bonuses waiting for approval: a team lead's own team's, or everyone's for Management and admins.
  if (leads.length || all) {
    try { out.bonus = await (await import('./xp-modifiers.js')).pendingFor(env, viewer); } catch (err) { console.warn('Quick tasks, bonuses:', err.message); out.bonus = []; }
  }
  return out;
}

// Open categories quoted without a difficulty and not given one since, for the leads of their team.
async function unscoredJobs(env, viewer, leads) {
  const D = await import('./disputes.js');
  const { categories } = await D.activeJobs(env);
  const open = categories.filter((c) => !c.done && c.job_elo == null && c.weighted_score == null);
  if (!open.length) return [];
  const set = new Set();
  for (let i = 0; i < open.length; i += 90) {
    const part = open.slice(i, i + 90).map((c) => String(c.issue_id));
    const { results } = await env.DB.prepare(`SELECT category_id FROM job_overrides WHERE category_id IN (${part.map(() => '?').join(',')})
      UNION SELECT category_id FROM job_disputes WHERE status = 'pending' AND category_id IN (${part.map(() => '?').join(',')})`).bind(...part, ...part).all();
    for (const r of results) set.add(String(r.category_id));
  }
  const { scopeFor } = await import('./country.js');
  const country = await scopeFor(env, viewer, 'jobs');
  // Condor's are Projecting's; an order with no team is shown to both leads, so it isn't missed.
  const teamOf = (t) => (/service/i.test(t || '') ? 'Service' : /projecting|condor/i.test(t || '') ? 'Projecting' : null);
  return open.filter((c) => !set.has(String(c.issue_id)) && (!teamOf(c.team) || leads.includes(teamOf(c.team))) && country.sees({ project: c.epic_key, keys: [c.epic_key, c.issue_key] }))
    .map((c) => ({ id: String(c.issue_id), key: c.issue_key, discipline: c.discipline, summary: c.summary, order: c.epic_key, title: c.order_summary || '', customer: c.project_name || '',
      team: teamOf(c.team), region: country.regionOf(c.epic_key) || 'uk', logged: c.actual_seconds || 0, estimate: c.estimate_seconds || null }))
    .sort((a, b) => String(a.order).localeCompare(String(b.order), 'en', { numeric: true }) || String(a.key).localeCompare(String(b.key), 'en', { numeric: true }));
}
