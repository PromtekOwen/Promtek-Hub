// Barcode scanners type a code far faster than anyone can. A burst like that into a scan box is taken as a
// scan: Enter is pressed for it (for scanners set up without one), and the field is marked as scanned, so a
// location can be required to come from its label rather than being typed or picked.

const SCAN_BOXES = '[data-st-scanbox], [data-station-scan] input, #st-scan-sout, #st-each-scan, [data-st-mustscan]';
const GAP = 60;      // ms between a scanner's characters, at most
const QUIET = 110;   // ms with nothing more: the scan has finished
const MIN = 4;       // characters in a scan, at least

const runs = new WeakMap();

function finish(el) {
  const r = runs.get(el);
  if (!r) return;
  runs.delete(el);
  const gaps = r.times.slice(1).map((t, i) => t - r.times[i]);
  const scanned = r.times.length >= MIN && gaps.length > 0 && Math.max(...gaps) <= GAP && gaps.reduce((a, b) => a + b, 0) / gaps.length <= 35;
  if (!scanned) { delete el.dataset.scanned; return; }
  el.dataset.scanned = '1';
  el.dispatchEvent(new CustomEvent('hub-scanned', { bubbles: true }));
  // The scanner sent its own Enter: nothing more to do.
  if (r.enter || !el.matches(SCAN_BOXES) || !el.value.trim()) return;
  const ev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true });
  el.dispatchEvent(ev);
  if (!ev.defaultPrevented && el.form && document.contains(el)) el.form.requestSubmit();
}

export function installScanEnter() {
  if (window.__hubScanEnter) return;
  window.__hubScanEnter = true;
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!e.isTrusted || !(el instanceof HTMLInputElement)) return;
    const r = runs.get(el);
    if (e.key === 'Enter') {
      if (r) { r.enter = true; clearTimeout(r.timer); finish(el); }
      return;
    }
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
    const now = performance.now();
    if (!r || now - r.times[r.times.length - 1] > GAP) {
      // A fresh start: typed by hand until it proves to be a scan.
      if (r) clearTimeout(r.timer);
      delete el.dataset.scanned;
      runs.set(el, { times: [now], enter: false, timer: setTimeout(() => finish(el), QUIET) });
      return;
    }
    r.times.push(now);
    clearTimeout(r.timer);
    r.timer = setTimeout(() => finish(el), QUIET);
  }, true);
  // Pasted or edited by hand afterwards: no longer a scan.
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || runs.has(el)) return;
    if (e.inputType && e.inputType !== 'insertText') delete el.dataset.scanned;
  }, true);
}
