// Stock for the walkthrough: example jobs, stock, a delivery due in and shelves, kept in the browser.
// Nothing reaches the hub's stock, Jira or the label printer.

const iso = (d) => d.toISOString();
const dayOf = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toISOString().slice(0, 10); };

let W = null;
let next = 500;
const id = () => ++next;

function world() {
  if (W) return W;
  const items = [
    { id: 1, code: 'I00001', name: 'Siemens contactor 3RT2016 24V DC', mode: 'serial', unit: 'each', supplier: 'RS', supplier_part: '123-4567', manufacturer: 'Siemens', mpn: '3RT2016-1BB41', category: 'Contactors', usual_location: 11, two_bin: 0, weight: 'light' },
    { id: 2, code: 'I00002', name: 'Cable gland M20', mode: 'batch', unit: 'each', supplier: 'CEF', supplier_part: 'GL-M20', manufacturer: 'Lapp', mpn: '53111020', category: 'Glands', usual_location: 13, two_bin: 0, weight: 'light' },
    { id: 3, code: 'I00003', name: 'DIN rail end stop', mode: 'bin', unit: 'each', supplier: 'RS', manufacturer: 'Phoenix Contact', category: 'DIN rail', usual_location: 21, two_bin: 0, weight: 'light' },
  ];
  const locations = [
    { id: 11, code: 'WR1-S1', area: 'Workshop Rack 1', kind: 'shelf' }, { id: 12, code: 'WR1-S2', area: 'Workshop Rack 1', kind: 'shelf' },
    { id: 13, code: 'WR1-S3', area: 'Workshop Rack 1', kind: 'shelf' }, { id: 21, code: 'WB1', area: 'Workshop bins', kind: 'bin', bin_item: 3 },
  ];
  const units = [
    { id: 101, code: 'S000101', item_id: 1, serial: 'SN-40211', qty: 1, status: 'reserved', order_id: 1, location_id: 11 },
    { id: 102, code: 'S000102', item_id: 1, serial: 'SN-40212', qty: 1, status: 'available', order_id: null, location_id: 11 },
    { id: 103, code: 'S000103', item_id: 2, serial: null, qty: 40, status: 'available', order_id: null, location_id: 13, lot: 'B260930-02' },
    { id: 104, code: 'S000104', item_id: 3, serial: null, qty: 120, status: 'available', order_id: null, location_id: 21 },
  ];
  const orders = [
    { id: 1, key: 'NGB-124', epicKey: 'NGB-120', customer: 'Northgate Bakery', summary: 'Line 3 control panel', orderSummary: 'Line 3 control panel', team: 'Projecting', priority: 'High', auto: 'High', status: 'open', neededBy: dayOf(9), start: dayOf(2), end: dayOf(20), kind: 'jira' },
    { id: 2, key: 'HBM-211', epicKey: 'HBM-205', customer: 'Hartley Brewing', summary: 'Packing line upgrade', orderSummary: 'Packing line upgrade', team: 'Service', priority: 'Standard', auto: 'Standard', status: 'open', neededBy: dayOf(21), start: dayOf(14), end: dayOf(30), kind: 'jira' },
  ];
  const needs = [
    { needId: 1, order: 1, item: 1, qty: 3, source: 'jira', text: 'Contactor 3RT2016' },
    { needId: 2, order: 1, item: 2, qty: 8, source: 'jira', text: 'M20 glands' },
    { needId: 3, order: 1, item: 3, qty: 6, source: 'jira', text: 'End stops' },
    { needId: 4, order: 2, item: 2, qty: 4, source: 'jira', text: 'M20 glands' },
  ];
  const expected = [
    { id: 1, item_id: 1, item_name: items[0].name, qty: 2, received_qty: 0, issue_qty: 0, order_key: 'NGB-124', po_ref: 'PO-4471', supplier: 'RS', expected_date: dayOf(0) },
  ];
  W = { items, locations, units, orders, needs, expected, moves: [], printed: new Set(), lists: { supplier: ['CEF', 'Farnell', 'RS'], manufacturer: ['Lapp', 'Omron', 'Phoenix Contact', 'Schneider', 'Siemens'], category: ['Cable', 'Contactors', 'DIN rail', 'Glands', 'PLCs'] } };
  return W;
}

const itemOf = (i) => W.items.find((x) => x.id === i);
const locOf = (i) => W.locations.find((x) => x.id === i) || null;
const brief = (i) => ({ id: i.id, code: i.code, name: i.name, mode: i.mode, unit: i.unit, supplier: i.supplier, two_bin: i.two_bin, usual_location: i.usual_location });
const inStock = (u) => ['available', 'reserved'].includes(u.status);

function lineFor(n) {
  const it = itemOf(n.item);
  const mine = W.units.filter((u) => u.item_id === it.id);
  const sum = (f) => mine.filter(f).reduce((t, u) => t + u.qty, 0);
  const picked = sum((u) => u.status === 'picked' && u.order_id === n.order);
  const consumed = sum((u) => u.status === 'consumed' && u.order_id === n.order);
  const reserved = sum((u) => u.status === 'reserved' && u.order_id === n.order);
  const free = sum((u) => u.status === 'available' && !u.order_id);
  const onWay = W.expected.filter((e) => e.item_id === it.id && e.order_key === W.orders.find((o) => o.id === n.order).key).reduce((t, e) => t + e.qty - e.received_qty, 0);
  const have = it.mode === 'bin' ? free + picked + consumed : reserved + picked + consumed;
  const short = Math.max(0, n.qty - have);
  const toOrder = Math.max(0, short - onWay);
  const state = short <= 0 ? 'in' : toOrder > 0 ? 'order' : 'transit';
  return { needId: n.needId, item: brief(it), source: n.source, text: n.text, qty: n.qty, picked, consumed, reserved, free, onWay, toOrder, state, merged: false };
}

function orderOut(o) {
  const lines = W.needs.filter((n) => n.order === o.id).map(lineFor);
  const state = lines.some((l) => l.state === 'order') ? 'order' : lines.some((l) => l.state === 'transit') ? 'transit' : 'in';
  const ready = lines.every((l) => l.picked + l.consumed >= l.qty);
  return { ...o, state, ready, lines };
}

// Holding free stock for the jobs that need it, most urgent first.
function allocate() {
  for (const o of W.orders) {
    for (const n of W.needs.filter((x) => x.order === o.id)) {
      const it = itemOf(n.item);
      if (it.mode === 'bin') continue;
      let held = W.units.filter((u) => u.item_id === it.id && u.order_id === o.id && ['reserved', 'picked', 'consumed'].includes(u.status)).reduce((t, u) => t + u.qty, 0);
      for (const u of W.units.filter((x) => x.item_id === it.id && x.status === 'available' && !x.order_id && x.location_id)) {
        if (held >= n.qty) break;
        if (it.mode === 'serial') { u.status = 'reserved'; u.order_id = o.id; held += 1; }
      }
    }
  }
}

function suggestions(itemId) {
  const it = itemOf(itemId);
  const out = [];
  if (it.usual_location) out.push({ code: locOf(it.usual_location).code, why: 'Where it usually goes' });
  const with_ = [...new Set(W.units.filter((u) => u.item_id === itemId && u.location_id && inStock(u)).map((u) => u.location_id))].filter((l) => l !== it.usual_location);
  for (const l of with_) out.push({ code: locOf(l).code, why: 'More of it is here' });
  if (out.length < 3) out.push({ code: 'WR1-S2', why: 'Has room, near the bench' });
  return { suggestions: out.slice(0, 3) };
}

function unitView(u) {
  return { id: u.id, code: u.code, qty: u.qty, serial: u.serial, lot: u.lot || null, status: u.status, item: brief(itemOf(u.item_id)), location: u.location_id ? { code: locOf(u.location_id).code, area: locOf(u.location_id).area } : null };
}

function resolve(code) {
  const c = String(code || '').trim().toUpperCase();
  const loc = W.locations.find((l) => l.code === c);
  if (loc) {
    const there = W.units.filter((u) => u.location_id === loc.id && inStock(u));
    const it = itemOf(there[0]?.item_id || loc.bin_item);
    if (!it) throw new Error(`${loc.code} is empty. Scan the stock's own label.`);
    return { item: it, units: there, loc, byLabel: false };
  }
  const units = W.units.filter((u) => (u.code === c || (u.serial || '').toUpperCase() === c) && inStock(u));
  if (units.length) return { item: itemOf(units[0].item_id), units, loc: null, byLabel: true };
  const gone = W.units.find((u) => u.code === c);
  if (gone) throw new Error(`That label's stock is already ${gone.status === 'picked' ? 'out on a job' : 'used'}.`);
  const it = W.items.find((i) => i.code === c || (i.mpn || '').toUpperCase() === c || i.gtin === c);
  if (!it) throw Object.assign(new Error(`${code} isn't a label, barcode or location on record.`), { status: 404 });
  return { item: it, units: W.units.filter((u) => u.item_id === it.id && inStock(u)), loc: null, byLabel: false };
}

function take(u, q, change) {
  if (q >= u.qty) { Object.assign(u, change); return u; }
  u.qty -= q;
  const part = { ...u, ...change, id: id(), qty: q, code: u.code };
  W.units.push(part);
  return part;
}

export function stockAnswer(p, q, post, body, me) {
  world();
  const lead = Boolean(me?.user?.isLead || me?.user?.isAdmin);
  const path = p.replace('/api/stock/', '');
  if (path === 'settings') return { canManage: lead, canLead: lead, labelSize: { across: 44, length: 97 }, station: { online: true, at: iso(new Date()) }, jiraMoves: false };
  if (path === 'orders') {
    const list = W.orders.filter((o) => (q.get('status') || 'open') === 'open' ? o.status === 'open' : o.status !== 'open').map(orderOut).map(({ lines, ...o }) => o);
    return { orders: list, lastSync: iso(new Date(Date.now() - 6 * 60000)), synced: {} };
  }
  if (path === 'order') {
    const o = orderOut(W.orders.find((x) => x.id === Number(q.get('id'))));
    const pick = W.units.filter((u) => u.status === 'reserved' && u.order_id === o.id).map(unitView);
    const bins = o.lines.filter((l) => l.item.mode === 'bin' && l.qty > l.picked + l.consumed).map((l) => ({ item: l.item, qty: l.qty - l.picked - l.consumed, locations: W.locations.filter((x) => x.bin_item === l.item.id).map((x) => ({ code: x.code })) }));
    const out = W.units.filter((u) => ['picked', 'consumed'].includes(u.status) && u.order_id === o.id).map((u) => ({ ...unitView(u), pickedAt: u.pickedAt, pickedBy: u.pickedBy }));
    return { order: { ...o, subtasks: [{ key: `${o.key.split('-')[0]}-${Number(o.key.split('-')[1]) + 1}`, summary: 'Build', status: 'To Do', cat: 'new' }] }, lines: o.lines, pick, bins, out, panels: [], canLead: lead, jiraMoves: false,
      poText: o.id === 1 ? '3 x Siemens 3RT2016 contactor\n8 x M20 gland\n6 x DIN rail end stop' : '' };
  }
  if (path === 'expected') return { expected: W.expected.filter((e) => e.qty > e.received_qty).map((e) => ({ ...e, due: e.qty - e.received_qty })) };
  if (path === 'waiting') {
    const groups = new Map();
    for (const u of W.units.filter((x) => !x.location_id && inStock(x))) {
      const k = `${u.item_id}|${u.received_at}`;
      if (!groups.has(k)) groups.set(k, { itemId: u.item_id, item: itemOf(u.item_id).name, unit: itemOf(u.item_id).unit, receivedAt: u.received_at, receivedBy: me?.name, units: [] });
      groups.get(k).units.push({ id: u.id, code: u.code, qty: u.qty, serial: u.serial });
    }
    return { waiting: [...groups.values()] };
  }
  if (path.startsWith('items')) {
    const s = String(q.get('q') || '').toLowerCase();
    return { items: W.items.filter((i) => !s || `${i.name} ${i.code} ${i.supplier} ${i.mpn}`.toLowerCase().includes(s)).map((i) => {
      const mine = W.units.filter((u) => u.item_id === i.id);
      const sum = (st) => mine.filter((u) => u.status === st).reduce((t, u) => t + u.qty, 0);
      return { ...i, aliases: [], total: sum('available') + sum('reserved') + sum('picked'), available: sum('available'), reserved: sum('reserved'), picked: sum('picked'), quarantine: 0,
        transit: W.expected.filter((e) => e.item_id === i.id).reduce((t, e) => t + e.qty - e.received_qty, 0), toOrder: 0, low: false, learnedLead: 4 };
    }) };
  }
  if (path === 'trace') return { units: W.units.filter((u) => u.item_id === Number(q.get('itemId'))).map(unitView) };
  if (path === 'putaway') return suggestions(Number(q.get('item')));
  if (path === 'lists') return W.lists;
  if (path === 'list-add') { const v = String(body.value || '').trim(); if (!W.lists[body.kind].includes(v)) W.lists[body.kind].push(v); return { value: v, lists: W.lists }; }
  if (path === 'lookup') {
    const c = String(q.get('code') || '').trim();
    // The barcode on the box from RS: the contactors due in for NGB-124.
    if (c === '5012345678900') return { type: 'item', item: W.items[0], expected: W.expected.filter((e) => e.item_id === 1 && e.qty > e.received_qty), label: null };
    try {
      const r = resolve(c);
      if (r.byLabel) return { type: 'unit', units: r.units.map(unitView) };
      return { type: 'item', item: r.item, expected: W.expected.filter((e) => e.item_id === r.item.id), label: null };
    } catch { return { type: 'unknown', code: c }; }
  }
  if (path === 'alias') return { ok: true };
  if (path === 'intake' && post) {
    const it = itemOf(Number(body.itemId));
    const at = iso(new Date());
    const serials = Array.isArray(body.serials) ? body.serials : [];
    const made = [];
    const n = it.mode === 'serial' ? Math.max(1, Number(body.qty) || serials.length || 1) : 1;
    for (let k = 0; k < n; k++) {
      const u = { id: id(), code: `S000${next}`, item_id: it.id, serial: serials[k] || (it.mode === 'serial' ? `SN-4${next}` : null), qty: it.mode === 'serial' ? 1 : Number(body.qty) || 1, status: 'available', order_id: null, location_id: null, received_at: at };
      W.units.push(u); made.push(u);
    }
    const e = W.expected.find((x) => x.id === Number(body.expectedId));
    if (e) e.received_qty += made.reduce((t, u) => t + u.qty, 0);
    return { ok: true, later: true, units: made.map((u) => ({ id: u.id, code: u.code, qty: u.qty, serial: u.serial, status: u.status })), item: brief(it), location: null };
  }
  if (path === 'print' && post) {
    const count = ['units', 'items', 'locations'].reduce((t, k) => t + String(body[k] || '').split(',').filter(Boolean).length, 0) || 1;
    const job = id(); W.printed.add(`${job}:${count}`);
    return { queued: true, id: job, count };
  }
  if (path.startsWith('print-job')) {
    const job = Number(q.get('id'));
    const count = Number([...W.printed].find((x) => x.startsWith(`${job}:`))?.split(':')[1]) || 1;
    return { id: job, status: 'printed', count };
  }
  if (path === 'put-in') {
    const c = String(post ? body.code : q.get('code') || '').trim().toUpperCase();
    const u = W.units.find((x) => x.code === c && inStock(x));
    if (!u) throw new Error(`${c} isn't a label on stock waiting to go away.`);
    const it = itemOf(u.item_id);
    const others = W.units.filter((x) => x !== u && x.item_id === u.item_id && x.received_at === u.received_at && !x.location_id && inStock(x));
    if (!post) return { unit: { id: u.id, code: u.code, qty: u.qty, serial: u.serial }, item: brief(it), others: others.map((x) => ({ id: x.id, code: x.code, qty: x.qty, serial: x.serial })), already: null, putaway: suggestions(it.id) };
    const loc = W.locations.find((l) => l.code === String(body.location || '').trim().toUpperCase());
    if (!loc) throw new Error(`${body.location || 'That'} isn't a location on record. Scan the shelf or bin label.`);
    const list = [u, ...(body.all ? others : [])];
    for (const x of list) x.location_id = loc.id;
    allocate();
    return { ok: true, count: list.length, qty: list.reduce((t, x) => t + x.qty, 0), item: brief(it), location: loc.code };
  }
  if (path === 'scan-info') {
    const r = resolve(q.get('code'));
    const single = r.byLabel && r.units.length === 1 && r.item.mode === 'serial';
    const orders = W.orders.filter((o) => o.status === 'open').map((o) => {
      const n = W.needs.find((x) => x.order === o.id && x.item === r.item.id);
      const l = n ? lineFor(n) : null;
      return { id: o.id, key: o.key, summary: o.summary, customer: o.customer, team: o.team, priority: o.priority, needs: l ? Math.max(0, l.qty - l.picked - l.consumed) : null, onList: Boolean(l) };
    }).sort((a, b) => (b.needs > 0) - (a.needs > 0));
    const free = r.units.filter((u) => u.status === 'available' && !u.order_id).reduce((t, u) => t + u.qty, 0);
    const held = r.units.filter((u) => u.order_id).reduce((t, u) => t + u.qty, 0);
    return { code: q.get('code'), item: brief(r.item), single, label: r.byLabel ? r.units[0].code : null, location: r.loc?.code || null, free, held, waiting: r.byLabel && r.units.some((u) => !u.location_id), orders };
  }
  if (path === 'pick' && post) {
    const o = W.orders.find((x) => x.id === Number(body.orderId));
    const r = resolve(body.code);
    let n = W.needs.find((x) => x.order === o.id && x.item === r.item.id);
    if (!n && !body.addLine) throw new Error(`${r.item.name} isn't on this work order. Add it to the requirements first if it's needed.`);
    if (!n) { n = { needId: id(), order: o.id, item: r.item.id, qty: Number(body.qty) || 1, source: 'scan', text: `${r.item.name} (scanned out)` }; W.needs.push(n); }
    const l = lineFor(n);
    const left = l.qty - l.picked - l.consumed;
    const unit = r.units.find((u) => u.order_id === o.id) || r.units.find((u) => !u.order_id) || r.units[0];
    if (!unit) throw new Error('None of it is in.');
    if ((r.item.mode === 'bin' || (r.item.mode === 'batch' && unit.qty > 1)) && body.qty == null) {
      return { bin: true, box: r.item.mode === 'batch', action: 'take', item: brief(r.item), location: r.item.mode === 'batch' ? unit.code : r.loc?.code, boxQty: unit.qty, suggested: Math.max(0, Math.min(left, unit.qty)) };
    }
    const qn = Math.min(unit.qty, body.qty != null ? Number(body.qty) : unit.qty);
    take(unit, qn, { status: 'picked', order_id: o.id, pickedAt: iso(new Date()), pickedBy: me?.name });
    allocate();
    return { ok: true, picked: { qty: qn, unit: r.item.unit, item: r.item.name }, remaining: Math.max(0, left - qn) };
  }
  if (path === 'internal' && post) {
    const r = resolve(body.code);
    const single = r.byLabel && r.units.length === 1 && r.item.mode === 'serial';
    const free = r.units.filter((u) => !u.order_id);
    if ((!single && body.qty == null) || body.note === undefined) return { ok: true, ask: true, askQty: !single, item: brief(r.item), free: free.reduce((t, u) => t + u.qty, 0), held: 0, location: r.loc?.code || null, label: single ? r.units[0].code : null };
    if (!String(body.note || '').trim()) throw new Error('Say what it\'s for.');
    const qn = single ? 1 : Number(body.qty);
    let left = qn;
    for (const u of free) { if (left <= 0) break; const t = Math.min(left, u.qty); take(u, t, { status: 'consumed', order_id: null }); left -= t; }
    return { ok: true, taken: { item: r.item.name, qty: qn, unit: r.item.unit } };
  }
  if (path === 'dashboard') return { cards: [] };
  return post ? { ok: true } : {};
}

export function resetStock() { W = null; }
