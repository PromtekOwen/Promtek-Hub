// The Condor product range, as in the Condor Products document's "Condor Ecosystem" table: the tiers,
// the rows (features and add-ons), and what each tier has of each. The Condor team can change the
// rows and the tiers' names in the Condor tile (they're kept with the document); these are the ones the
// document started with. A customer's column in that table comes from their tier, the add-ons they have
// and how they're hosted, unless the Condor team set a row by hand.
// Used by the hub (server and browser) and when the document is made for a customer.

export const DEFAULT_TIERS = [
  { id: 'sense', name: 'Condor SENSE', short: 'SENSE' },
  { id: 'essentials', name: 'Condor Essentials', short: 'Essentials' },
  { id: 'production', name: 'Condor Production', short: 'Production' },
  { id: 'enterprise', name: 'Condor Enterprise', short: 'Enterprise' },
];

// marks, by tier: y included, a optional add-on, n not available, r read-only. users: a number by tier.
// label may use **bold** and *italic*. src is the row of the document's table it started as.
const R = (id, label, marks, extra = {}) => ({ id, label, marks: Object.fromEntries(DEFAULT_TIERS.map((t, i) => [t.id, marks[i]])), ...extra });
export const DEFAULT_ROWS = [
  R('sense_dash', 'SENSE dashboards', 'yaaa', { addon: true, src: 1 }),
  R('sense_hubs', 'SENSE hubs and devices', 'aaaa', { addon: true, src: 2 }),
  R('cloud', 'Cloud hosting', 'yyyy', { hosting: 'cloud', src: 3 }),
  R('onprem', 'On premises hosting', 'yyyy', { hosting: 'onprem', src: 4 }),
  R('storaweigh', 'StoraWeigh integration', 'yyyy', { src: 5 }),
  R('reporting', 'Reporting', 'nyyy', { src: 6 }),
  R('formula', 'Formula data', 'nryy', { src: 7 }),
  R('stock', 'Stock data', 'nryy', { src: 8 }),
  R('mes', 'Full MES', 'nnyy', { src: 9 }),
  { id: 'users', label: 'Users included (additional users can be purchased at every tier)', users: { sense: 1, essentials: 5, production: 5, enterprise: 5 }, src: 10 },
  R('microman', '**MicroMan** add-on', 'nnaa', { addon: true, src: 11 }),
  R('weighbridge', '**Weighbridge** add-on', 'nnaa', { addon: true, src: 12 }),
  R('time', '**Time in Motion & Energy** add-on', 'nnaa', { addon: true, src: 13 }),
  R('qc', '**Quality Control** add-on (IPT)', 'nnaa', { addon: true, src: 14 }),
  R('erp', '**ERP Integration** add-on (Sage, SAP, D365, BestMix, Format)', 'nnaa', { addon: true, src: 15 }),
  R('multisite', 'Multi-site management', 'nnny', { src: 16 }),
  R('sso', 'Enterprise SSO (Single sign on)', 'nnny', { src: 17 }),
];

export const MARKS = { y: '✔️', a: '➕', n: '❌', r: '➿' };
export const MARK_NAMES = { y: 'Included', a: 'Optional add-on', n: 'Not available', r: 'Read-only' };
export const HOSTING = { cloud: 'Cloud', onprem: 'On premises' };
export const plainLabel = (label) => String(label || '').replace(/\*\*|\*/g, '').replace(/\s+/g, ' ').trim();
// A row's name in a few words: "MicroMan" for "**MicroMan** add-on".
export const shortLabel = (row) => plainLabel(String(row.label || '').replace(/\s*\(.*$/, '')).replace(/ add-on.*$/i, '');

const parse = (v, fallback) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v || '') ?? fallback; } catch { return fallback; } };

// The product range from the Condor team's version (or the one the document started with).
export function products(config) {
  const tiers = Array.isArray(config?.tiers) && config.tiers.length ? config.tiers : DEFAULT_TIERS;
  const rows = Array.isArray(config?.rows) && config.rows.length ? config.rows : DEFAULT_ROWS;
  const tierIds = tiers.map((t) => t.id);
  const addons = rows.filter((r) => r.addon);

  // A customer's mark for each row ('y', 'a', 'n' or 'r'; users is a number or 'N/A'), and whether it was set by hand.
  function columnFor(site) {
    const tier = tierIds.includes(site?.tier) ? site.tier : null;
    const own = new Set(parse(site?.addons, []));
    const overrides = parse(site?.overrides, {}) || {};
    return rows.map((row) => {
      let value;
      if (row.users) value = !tier ? 'N/A' : String(Number(site?.users) > 0 ? Number(site.users) : row.users[tier] ?? '');
      else if (!tier) value = 'n';
      else {
        const t = row.marks?.[tier] || 'n';
        if (row.hosting) value = site?.hosting ? (site.hosting === row.hosting && t !== 'n' ? 'y' : 'n') : t;
        else if (t === 'a') value = own.has(row.id) ? 'y' : 'a';
        else value = t;
      }
      const set = !row.users && overrides[row.id] && MARKS[overrides[row.id]];
      return { row, value: set ? overrides[row.id] : value, byHand: Boolean(set) };
    });
  }

  // What a customer has, in a few words: "Condor Production, with MicroMan and Weighbridge".
  function productsText(site) {
    const t = tiers.find((x) => x.id === site?.tier);
    if (!t) return '';
    const extras = columnFor(site).filter((c) => c.row.addon && c.value === 'y' && c.row.marks?.[t.id] === 'a').map((c) => shortLabel(c.row));
    return `${t.name}${extras.length ? `, with ${extras.join(', ').replace(/, ([^,]*)$/, ' and $1')}` : ''}`;
  }

  return { tiers, rows, tierIds, addons, addonIds: addons.map((r) => r.id), rowIds: rows.map((r) => r.id), columnFor, productsText };
}

// The range as the document started, for code that doesn't need the Condor team's changes.
const base = products(null);
export const TIERS = base.tiers;
export const ROWS = base.rows;
export const TIER_IDS = base.tierIds;
export const ADDONS = base.addons;
export const ADDON_IDS = base.addonIds;
export const ROW_IDS = base.rowIds;
export const columnFor = base.columnFor;
export const productsText = base.productsText;

// A row as it was first matched in the document, for documents made before the rows were editable.
export const matchOf = (row) => plainLabel(row.label).toLowerCase().split(/\s*\(/)[0].replace(/ add-on$/, '').slice(0, 18);

// Statuses for customers without Condor, and what's said for each.
export const STATUSES = [
  { id: 'not_approached', name: 'Not approached' },
  { id: 'not_interested', name: 'Not interested' },
  { id: 'interested', name: 'Interested' },
  { id: 'quoted', name: 'Quoted' },
  { id: 'ordered', name: 'Ordered' },
];
export const STATUS_IDS = STATUSES.map((s) => s.id);
