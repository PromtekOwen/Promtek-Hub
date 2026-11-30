// On a phone, a table too wide for the screen reads as a card per row: each cell is given its column's name, and
// tables that suit it are marked to be shown that way (see table.stack in styles.css). Tables that fit stay as
// they are. Calendars and grids, and tables marked data-keep-table, keep their columns and scroll within their card.
const PHONE = matchMedia('(max-width: 640px)');
const KEEP = '[data-keep-table], .psc-weeks, .cb-sched table, .wip-gantt, .sched-grid';
function headersOf(table) {
  const row = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!row) return null;
  const out = [];
  for (const th of row.cells) for (let i = 0; i < (th.colSpan || 1); i++) out.push((th.getAttribute('aria-label') || th.textContent || '').trim().replace(/\s+/g, ' '));
  return out;
}
export function labelTables(root = document) {
  for (const table of root.querySelectorAll('main table')) {
    if (table.matches(KEEP) || table.closest('[data-keep-table]')) continue;
    const heads = headersOf(table);
    if (!heads || heads.length < 3 || heads.length > 16 || table.querySelector('[rowspan]')) continue;
    let ok = true;
    for (const tr of [...(table.tBodies[0] ? [...table.tBodies].flatMap((b) => [...b.rows]) : []), ...(table.tFoot ? table.tFoot.rows : [])]) {
      let col = 0;
      for (const cell of tr.cells) {
        if (cell.tagName === 'TD' && cell.dataset.label === undefined) cell.dataset.label = heads[col] || '';
        col += cell.colSpan || 1;
      }
      if (col > heads.length + 1) ok = false;
    }
    if (!ok) { table.classList.remove('stack'); continue; }
    // Measured with its columns: only a table wider than its space becomes cards.
    table.classList.remove('stack');
    const room = (table.parentElement?.clientWidth || innerWidth) + 2;
    if (PHONE.matches && table.scrollWidth > room) table.classList.add('stack');
  }
}
let queued = false;
const run = () => { queued = false; try { labelTables(); } catch { /* a table it can't read keeps its columns */ } };
new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(run); } }).observe(document.documentElement, { childList: true, subtree: true });
PHONE.addEventListener('change', run);
let resized = null;
addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(run, 200); });
run();
