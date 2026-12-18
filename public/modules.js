// Dashboard tiles. To add a tool: put its files in public/apps/<id>/ (or give it
// a page in app.js) and add an entry here.
//   route:        a page inside the hub, e.g. '#/xp'
//   href:         a separate app, e.g. '/apps/obsolescence/'
//   construction: true shows a greyed-out "Under construction" tile
//   needs:        a permission from src/permissions.js, e.g. 'oversight', 'shop', 'admin'
//   whenLocked:   'construction' shows it greyed out to people without it, rather than hiding it
//   teams:        e.g. ['Condor'] shows the tile to those teams, team leads, management and admins
//   everyone:     true opens the tile to everyone, whatever Admin's rule for it says; the tile decides what each person sees
//   detail(me):   optional live line of text under the name (may return HTML)

const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const fmt = (v) => Number(v || 0).toLocaleString('en-GB');
const hours = (s) => {
  const m = Math.round((s || 0) / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60 ? `${m % 60}m` : ''}`.trim() : `${m}m`;
};

export const MODULES = [
  {
    id: 'xp',
    name: 'XP & rank',
    route: '#/xp',
    icon: icon('<path d="M12 3l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.8z"/>'),
    detail: (me) => me.linked
      ? `Level <b>${fmt(me.employee.progress.level)}</b>, ${fmt(me.employee.progress.xpToNextLevel)} XP to go`
      : 'See your level, title and ELO rank',
  },
  {
    id: 'time',
    name: 'My time',
    route: '#/time',
    icon: icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
    detail: (me) => me.linked ? `<b>${hours(me.employee.week.seconds)}</b> logged this week` : 'Your Tempo time logs',
  },
  {
    id: 'condor',
    name: 'Condor',
    route: '#/condor',
    // Open to everyone: the Condor team get their own view, everyone else Condor customers' versions and products.
    everyone: true,
    icon: icon('<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>'),
    detail: (me) => (me.user.isAdmin || me.user.tiles?.condor ? 'Condor jobs, estimates, planning and releases' : 'Which version and products each customer has'),
  },
  {
    id: 'quotes',
    name: 'Sales',
    route: '#/quotes',
    icon: icon('<path d="M6 3.5h9l3 3V20.5H6z"/><path d="M9 10h6M9 13.5h6M9 17h3.5"/>'),
    detail: (me) => (me.user.can?.quotes ? 'Prospects, and quotes built from what the job involves' : 'Estimates you have been asked for'),
  },
  {
    id: 'jobs',
    name: 'Jobs',
    route: '#/jobs',
    icon: icon('<path d="M4 8.5h16v10.5H4z"/><path d="M9 8.5V6a1.5 1.5 0 011.5-1.5h3A1.5 1.5 0 0115 6v2.5"/><path d="M4 13h16"/>'),
    detail: () => 'Difficulty and time on your open jobs',
  },
  {
    id: 'obsolescence',
    name: 'Obsolescence',
    route: '#/obs',
    icon: icon('<path d="M5 3.5h9l5 5V20.5H5z"/><path d="M14 3.5v5h5"/><path d="M8.5 13h7M8.5 16.5h4.5"/>'),
    detail: (me) => ((me.user.teams || []).includes('Sales') ? 'Survey a site, or read one and quote' : 'Survey a site and file the report'),
  },
  {
    id: 'pow',
    name: 'Point of work',
    route: '#/pow',
    icon: icon('<path d="M12 3l7.5 3.5v5c0 4.4-3.2 8.2-7.5 9.2-4.3-1-7.5-4.8-7.5-9.2v-5z"/><path d="M9 12l2 2 4-4"/>'),
    detail: () => 'Risk assessment before you start on site',
  },
  {
    id: 'customers',
    name: 'Customers',
    route: '#/customers',
    icon: icon('<path d="M4 20.5V7.5l8-4 8 4v13"/><path d="M9 20.5v-5h6v5"/><path d="M8 10.5h.01M12 10.5h.01M16 10.5h.01"/>'),
    detail: () => 'Every customer: what\'s open, their contract and who to call',
  },
  {
    id: 'custfeedback',
    name: 'Customer Feedback',
    route: '#/custfeedback',
    icon: icon('<path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0112 7.6a4.3 4.3 0 017.5 2.7c0 5.6-7.5 10.2-7.5 10.2z"/>'),
    detail: () => 'What customers say after a visit',
  },
  {
    id: 'assets',
    name: 'Assets',
    route: '#/assets',
    icon: icon('<rect x="3.5" y="4.5" width="17" height="11" rx="1.5"/><path d="M8.5 19.5h7M12 15.5v4"/><path d="M7 8.5h4M7 11.5h7"/>'),
    detail: () => 'Every asset we own: who has it, where it is, and its life from registered to disposed of.',
  },
  {
    id: 'content',
    name: 'Content Library',
    route: '#/content',
    icon: icon('<path d="M3.5 6.5a1 1 0 011-1h4.6l1.8 2h8.6a1 1 0 011 1v10a1 1 0 01-1 1h-15a1 1 0 01-1-1z"/><path d="M8 16.5l2.8-3.2 2 2.2 1.6-1.7 2.6 2.7"/><circle cx="9.3" cy="11" r="1"/>'),
    detail: () => 'Marketing content from the shared Drive: brochures, photos, videos and more',
  },
  {
    id: 'trainingdocs',
    name: 'Training Docs',
    route: '#/trainingdocs',
    icon: icon('<path d="M4.5 5.5h6a2 2 0 012 2v12a1.5 1.5 0 00-1.5-1.5h-6.5z"/><path d="M19.5 5.5h-6a2 2 0 00-2 2v12a1.5 1.5 0 011.5-1.5h6.5z"/><path d="M15 9.5h2.5M15 12.5h2.5M7 9.5h2.5"/>'),
    detail: () => 'Training documents for each kind of training: find them, preview and download, and suggest new ones',
  },
  {
    id: 'stock',
    name: 'Stock',
    route: '#/stock',
    icon: icon('<path d="M3.5 8l8.5-4.5L20.5 8v8.5L12 21l-8.5-4.5z"/><path d="M3.5 8L12 12.5 20.5 8M12 12.5V21"/>'),
    detail: () => 'Parts for each job, intake, picking and stock checks',
  },
  {
    id: 'performance',
    name: 'Performance',
    route: '#/performance',
    icon: icon('<path d="M4 18.5a8 8 0 1116 0"/><path d="M12 18.5l4-6"/><path d="M7.2 14.5h.01M9 11.2h.01M12 10h.01M16.8 14.5h.01"/>'),
    detail: () => 'Units, Velocity, pricing and how each department is doing',
  },
  {
    id: 'coshh',
    name: 'COSHH',
    route: '#/coshh',
    icon: icon('<path d="M9 3.5h6M10 3.5v5.2L5.2 17.6A2 2 0 007 20.5h10a2 2 0 001.8-2.9L14 8.7V3.5"/><path d="M7.5 14.5h9"/>'),
    detail: () => 'Assessments for what we keep, and their reviews',
  },
  {
    id: 'nearmiss',
    name: 'Near misses',
    route: '#/nearmiss',
    icon: icon('<path d="M12 3.5l9 16H3z"/><path d="M12 10v4.5M12 17h.01"/>'),
    detail: (me) => (me.user.can?.nearMissReview ? 'Report a near miss, or read the reports' : 'Report a near miss, so it doesn\'t happen again'),
  },
  {
    id: 'psc',
    name: 'PSC',
    route: '#/psc',
    teams: ['Service'],
    icon: icon('<path d="M4 6.5A2.5 2.5 0 016.5 4h11A2.5 2.5 0 0120 6.5v8a2.5 2.5 0 01-2.5 2.5H10l-4.5 3.5V17h0A2.5 2.5 0 014 14.5z"/><path d="M12 7.5v4M12 14h.01"/>'),
    detail: () => 'Support requests, triage and response times',
  },
  {
    id: 'contracts',
    name: 'Service contracts',
    route: '#/contracts',
    teams: ['Service'],
    icon: icon('<path d="M6 3.5h9l3 3V20.5H6z"/><path d="M9 9.5h6M9 13h3"/><circle cx="15" cy="16.5" r="2.5"/><path d="M13.6 18.6l-.6 2.4 2-1 2 1-.6-2.4"/>'),
    detail: () => 'Contracts, visits and tokens',
  },
  {
    id: 'capacity',
    name: 'Capacity',
    route: '#/capacity',
    needs: 'oversight',
    icon: icon('<circle cx="8" cy="8" r="3"/><circle cx="16.5" cy="9.5" r="2.5"/><path d="M3 19c0-3 2.2-5 5-5s5 2 5 5"/><path d="M13.5 18.5c.3-2.4 1.6-4 3.5-4 2.2 0 3.5 1.8 3.5 4.5"/>'),
    detail: () => 'Who has what on, and who has room',
  },
  {
    id: 'ims',
    name: 'IMS',
    route: '#/ims',
    icon: icon('<path d="M12 3.5l7.5 3v5.5c0 4.2-3.1 7.5-7.5 8.5-4.4-1-7.5-4.3-7.5-8.5V6.5z"/><path d="M8.5 12l2.4 2.4 4.6-4.9"/>'),
    detail: () => 'Internal management: items, meetings, training and policies, and how each area is doing',
  },
  {
    id: 'training',
    name: 'Training & Policy',
    route: '#/training',
    icon: icon('<path d="M3 8.5L12 4l9 4.5-9 4.5z"/><path d="M7 10.5v4.2c0 1.6 2.2 3 5 3s5-1.4 5-3v-4.2"/><path d="M21 8.5v5"/>'),
    detail: () => 'Tool box talks coming up, and talks and policies to acknowledge',
  },
  {
    id: 'wip',
    name: 'WIP',
    route: '#/wip',
    needs: 'wip',
    icon: icon('<path d="M4 19.5h16"/><path d="M6.5 16V11M10.5 16V7M14.5 16v-6M18.5 16V5"/>'),
    detail: () => 'Orders, progress and contract income',
  },
  {
    id: 'invoicing',
    name: 'Invoicing',
    route: '#/invoicing',
    needs: 'wip',
    icon: icon('<path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4z"/><path d="M9 8h6M9 11.5h6M9 15h3.5"/>'),
    detail: () => 'Invoices due, waiting and paid, and payments expected',
  },
  {
    id: 'calls',
    name: '8x8 calls',
    route: '#/calls',
    icon: icon('<path d="M6.5 4h3l1.5 4-2 1.5a12 12 0 005.5 5.5L16 13l4 1.5v3a2 2 0 01-2.2 2A15.5 15.5 0 014.5 6.2 2 2 0 016.5 4z"/>'),
    detail: () => 'Log the calls you took',
  },
  {
    id: 'it',
    name: 'IT support',
    route: '#/it',
    icon: icon('<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 20h8M12 17v3"/>'),
    detail: () => 'Report a problem or ask for kit',
  },
  {
    id: 'requests',
    name: 'Requests',
    route: '#/requests',
    icon: icon('<path d="M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3zM9.5 19h5M10.5 21.5h3"/>'),
    detail: (me) => (me.requestsUnread ? `<b>${fmt(me.requestsUnread)}</b> new ${me.requestsUnread === 1 ? 'message' : 'messages'} on requests`
      : me.user.can?.developer || me.user.isAdmin ? 'Ideas and problems people have sent' : 'Ask for a new tile, a change, or report a problem'),
  },
  {
    id: 'feedback',
    name: 'Feedback',
    route: '#/feedback',
    icon: icon('<path d="M4 5.5A1.5 1.5 0 015.5 4h13A1.5 1.5 0 0120 5.5v9a1.5 1.5 0 01-1.5 1.5H10l-4.5 3.5V16h0A1.5 1.5 0 014 14.5z"/><path d="M8.5 9h7M8.5 12h4.5"/>'),
    detail: (me) => (me.feedbackUnread ? `<b>${fmt(me.feedbackUnread)}</b> new on your feedback` : 'Share feedback or an idea, anonymously'),
  },
  {
    id: 'vehicles',
    name: 'Vehicles',
    route: '#/vehicles',
    icon: icon('<path d="M4 16.5v-4l2-5h12l2 5v4"/><path d="M4 16.5h16M7 16.5v2H4v-2M20 16.5v2h-3v-2"/><path d="M7.5 12.5h9"/>'),
    detail: () => 'Book one, check it over, report faults',
  },
  {
    id: 'eotq',
    name: 'Employee of the Quarter',
    route: '#/eotq',
    icon: icon('<path d="M8 4h8v5a4 4 0 01-8 0z"/><path d="M8 5.5H5v1.5a3 3 0 003 3M16 5.5h3v1.5a3 3 0 01-3 3"/><path d="M12 13v3.5M8.5 20h7M9.5 20l.5-3.5h4l.5 3.5"/>'),
    detail: () => 'Nominate someone who has gone above and beyond',
  },
  {
    id: 'shop',
    name: 'XP shop',
    route: '#/shop',
    needs: 'shop',
    whenLocked: 'construction',
    icon: icon('<path d="M4.5 8.5h15l-1.2 11.5H5.7z"/><path d="M9 8.5V7a3 3 0 016 0v1.5"/>'),
    detail: () => 'Rewards for levels, demonstration only',
  },
  {
    id: 'org',
    name: 'Company chart',
    route: '#/org',
    icon: icon('<rect x="9" y="3" width="6" height="5" rx="1.5"/><rect x="3" y="15" width="6" height="5" rx="1.5"/><rect x="15" y="15" width="6" height="5" rx="1.5"/><path d="M12 8v4M6 15v-3h12v3"/>'),
    detail: () => 'Who reports to whom, ready to download',
  },
  {
    id: 'reports',
    name: 'Reports',
    route: '#/reports',
    needs: 'oversight',
    icon: icon('<path d="M4 19.5V4.5M4 19.5h16"/><path d="M8 16V11M12.5 16V7M17 16v-3"/>'),
    detail: () => 'Effort and progress, week by week',
  },
  {
    id: 'admin',
    name: 'Admin',
    route: '#/admin',
    needs: ['admin', 'developer'],
    icon: icon('<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 00-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 00-2-1.2L14.2 3h-4.4l-.4 2.6a7 7 0 00-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 000 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 002 1.2l.4 2.6h4.4l.4-2.6a7 7 0 002-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z"/>'),
    detail: () => 'Sync, profiles and accounts',
  },
];
