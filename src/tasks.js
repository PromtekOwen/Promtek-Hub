// Quick tasks on the home screen: things a person can fill in straight away, without going into a tile.
//   targetEnd       order invoice milestones still New with no Target End (leads, for their teams; management, all)
//   expectedMonth   pending quotes with no expected acceptance month (leads, for their teams; sales and developers, all)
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
  return out;
}
