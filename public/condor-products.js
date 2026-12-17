// The Condor product range, as in the Condor Products document's "Condor Ecosystem" table: the tiers,
// the add-ons, and what each tier includes. A customer's column in that table comes from their tier,
// the add-ons they have and how they're hosted, unless the Condor team set a row by hand.
// Used by the hub (server and browser) and when the document is made for a customer.

export const TIERS = [
  { id: 'sense', name: 'Condor SENSE', short: 'SENSE' },
  { id: 'essentials', name: 'Condor Essentials', short: 'Essentials' },
  { id: 'production', name: 'Condor Production', short: 'Production' },
  { id: 'enterprise', name: 'Condor Enterprise', short: 'Enterprise' },
];
export const TIER_IDS = TIERS.map((t) => t.id);

// y included, a optional add-on, n not available, r read-only; users is a number.
// match: how the row starts in the document, to find it.
export const ROWS = [
  { id: 'sense_dash', label: 'SENSE dashboards', match: 'sense dashboards', tiers: ['y', 'a', 'a', 'a'], addon: true },
  { id: 'sense_hubs', label: 'SENSE hubs and devices', match: 'sense hubs', tiers: ['a', 'a', 'a', 'a'], addon: true },
  { id: 'cloud', label: 'Cloud hosting', match: 'cloud hosting', tiers: ['y', 'y', 'y', 'y'], hosting: 'cloud' },
  { id: 'onprem', label: 'On premises hosting', match: 'on premises hosting', tiers: ['y', 'y', 'y', 'y'], hosting: 'onprem' },
  { id: 'storaweigh', label: 'StoraWeigh integration', match: 'storaweigh', tiers: ['y', 'y', 'y', 'y'] },
  { id: 'reporting', label: 'Reporting', match: 'reporting', tiers: ['n', 'y', 'y', 'y'] },
  { id: 'formula', label: 'Formula data', match: 'formula data', tiers: ['n', 'r', 'y', 'y'] },
  { id: 'stock', label: 'Stock data', match: 'stock data', tiers: ['n', 'r', 'y', 'y'] },
  { id: 'mes', label: 'Full MES', match: 'full mes', tiers: ['n', 'n', 'y', 'y'] },
  { id: 'users', label: 'Users included', match: 'users included', users: [1, 5, 5, 5] },
  { id: 'microman', label: 'MicroMan add-on', match: 'microman', tiers: ['n', 'n', 'a', 'a'], addon: true },
  { id: 'weighbridge', label: 'Weighbridge add-on', match: 'weighbridge', tiers: ['n', 'n', 'a', 'a'], addon: true },
  { id: 'time', label: 'Time in Motion & Energy add-on', match: 'time in motion', tiers: ['n', 'n', 'a', 'a'], addon: true },
  { id: 'qc', label: 'Quality Control add-on (IPT)', match: 'quality control', tiers: ['n', 'n', 'a', 'a'], addon: true },
  { id: 'erp', label: 'ERP Integration add-on', match: 'erp integration', tiers: ['n', 'n', 'a', 'a'], addon: true },
  { id: 'multisite', label: 'Multi-site management', match: 'multi-site', tiers: ['n', 'n', 'n', 'y'] },
  { id: 'sso', label: 'Enterprise SSO (Single sign on)', match: 'enterprise sso', tiers: ['n', 'n', 'n', 'y'] },
];
export const ADDONS = ROWS.filter((r) => r.addon);
export const ADDON_IDS = ADDONS.map((r) => r.id);
export const ROW_IDS = ROWS.map((r) => r.id);

export const MARKS = { y: '✔️', a: '➕', n: '❌', r: '➿' };
export const MARK_NAMES = { y: 'Included', a: 'Optional add-on', n: 'Not available', r: 'Read-only' };
export const HOSTING = { cloud: 'Cloud', onprem: 'On premises' };

const parse = (v, fallback) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v || '') ?? fallback; } catch { return fallback; } };

// A customer's mark for each row ('y', 'a', 'n' or 'r'; users is a number or 'N/A'), and whether it was set by hand.
export function columnFor(site) {
  const tierAt = TIER_IDS.indexOf(site?.tier);
  const addons = new Set(parse(site?.addons, []));
  const overrides = parse(site?.overrides, {}) || {};
  return ROWS.map((row) => {
    let value;
    if (row.users) value = tierAt < 0 ? 'N/A' : String(Number(site?.users) > 0 ? Number(site.users) : row.users[tierAt]);
    else if (tierAt < 0) value = 'n';
    else {
      const t = row.tiers[tierAt];
      if (row.hosting) value = site?.hosting ? (site.hosting === row.hosting ? 'y' : 'n') : t;
      else if (t === 'a') value = addons.has(row.id) ? 'y' : 'a';
      else value = t;
    }
    const set = !row.users && overrides[row.id] && MARKS[overrides[row.id]];
    return { row, value: set ? overrides[row.id] : value, byHand: Boolean(set) };
  });
}

// What a customer has, in a few words: "Condor Production, with MicroMan and Weighbridge".
export function productsText(site) {
  const tier = TIERS.find((t) => t.id === site?.tier);
  if (!tier) return '';
  const col = columnFor(site);
  const extras = col.filter((c) => c.row.addon && c.value === 'y' && c.row.tiers[TIER_IDS.indexOf(site.tier)] === 'a')
    .map((c) => c.row.label.replace(/ add-on.*$/, ''));
  return `${tier.name}${extras.length ? `, with ${extras.join(', ').replace(/, ([^,]*)$/, ' and $1')}` : ''}`;
}
