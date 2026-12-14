import { h, icon, iconBtn } from './dom.js';
import { idb, local } from '../core/storage.js';
import { modal, form, toast } from './dialogs.js';
import { debounce, download, toBlob } from '../core/util.js';
import { modeTabs } from './modes.js';
import { bus } from '../core/bus.js';
import { actions } from '../core/actions.js';

// Notes, after reMarkable's Paper Pro: a library of notebooks (list or thumbnails, sort, search,
// favourites, tags, trash) and a calm paper page to write on with a few pens, an eraser, a lasso
// and undo. Pages keep their strokes as vectors, so they redraw crisply at any size.
const PW = 1404, PH = 1872;   // page size (reMarkable's 3:4)
const TEMPLATES = [['blank', 'Blank'], ['lined', 'Lined'], ['checklist', 'Checklist'], ['grid', 'Grid'], ['dots', 'Dots'], ['cornell', 'Cornell']];
const PENS = [['fineliner', 'Fineliner'], ['ballpoint', 'Ballpoint'], ['pencil', 'Pencil'], ['marker', 'Marker'], ['highlighter', 'Highlighter'], ['calligraphy', 'Calligraphy']];
const SIZES = [['thin', 'Thin', 1], ['medium', 'Medium', 2], ['thick', 'Thick', 3.6]];
const INKS = [['#1b1d23', 'Black'], ['#8c8f97', 'Gray'], ['#ffffff', 'White'], ['#4a57b8', 'Blue'], ['#c8505e', 'Red'], ['#4f9a6e', 'Green'], ['#e8c547', 'Yellow'], ['#3fa7c9', 'Cyan'], ['#c84f9a', 'Magenta']];
const SORTS = [['modified', 'Last modified'], ['name', 'Alphabetical (A–Z)'], ['created', 'Date created']];
const uid = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ---- paper and ink ----
function drawTemplate(ctx, kind, s = 1) {
  ctx.fillStyle = '#fbfaf6'; ctx.fillRect(0, 0, PW * s, PH * s);
  ctx.strokeStyle = '#c9c7c0'; ctx.fillStyle = '#b4b2ab'; ctx.lineWidth = Math.max(1, 1.5 * s);
  const hl = y => { ctx.beginPath(); ctx.moveTo(90 * s, y * s); ctx.lineTo((PW - 90) * s, y * s); ctx.stroke(); };
  if (kind === 'lined' || kind === 'checklist' || kind === 'cornell') for (let y = 240; y < PH - 80; y += 70) hl(y);
  if (kind === 'checklist') for (let y = 240; y < PH - 80; y += 70) ctx.strokeRect(100 * s, (y - 50) * s, 38 * s, 38 * s);
  if (kind === 'cornell') { ctx.beginPath(); ctx.moveTo(430 * s, 170 * s); ctx.lineTo(430 * s, (PH - 380) * s); ctx.moveTo(90 * s, (PH - 380) * s); ctx.lineTo((PW - 90) * s, (PH - 380) * s); ctx.stroke(); }
  if (kind === 'grid') { ctx.globalAlpha = 0.7; for (let x = 72; x < PW; x += 72) { ctx.beginPath(); ctx.moveTo(x * s, 0); ctx.lineTo(x * s, PH * s); ctx.stroke(); } for (let y = 72; y < PH; y += 72) { ctx.beginPath(); ctx.moveTo(0, y * s); ctx.lineTo(PW * s, y * s); ctx.stroke(); } ctx.globalAlpha = 1; }
  if (kind === 'dots') for (let y = 72; y < PH; y += 72) for (let x = 72; x < PW; x += 72) { ctx.beginPath(); ctx.arc(x * s, y * s, 2.6 * s, 0, 7); ctx.fill(); }
}
const PEN_STYLE = {
  fineliner: { w: 3, press: 0.45, alpha: 1 }, ballpoint: { w: 3.2, press: 0.6, alpha: 0.92 }, pencil: { w: 3.6, press: 0.8, alpha: 0.55 },
  marker: { w: 9, press: 0.5, alpha: 1 }, highlighter: { w: 30, press: 0, alpha: 0.35, flat: true }, calligraphy: { w: 7, press: 0.8, alpha: 1, nib: true },
};
function drawStroke(ctx, st, s = 1) {
  const P = PEN_STYLE[st.pen] ?? PEN_STYLE.fineliner, p = st.pts, base = P.w * st.size * s;
  if (!p.length) return;
  ctx.save();
  ctx.globalAlpha = P.alpha; ctx.strokeStyle = ctx.fillStyle = st.color; ctx.lineCap = P.flat ? 'butt' : 'round'; ctx.lineJoin = 'round';
  if (st.pen === 'highlighter') { ctx.globalCompositeOperation = 'multiply'; chiselSweep(ctx, p, s, base); ctx.restore(); return; }
  if (p.length <= 3) { ctx.beginPath(); ctx.arc(p[0] * s, p[1] * s, base / 2, 0, 7); ctx.fill(); ctx.restore(); return; }
  if (!P.press && !P.nib) {   // even width: one smooth path
    ctx.lineWidth = base; ctx.beginPath(); ctx.moveTo(p[0] * s, p[1] * s);
    for (let i = 3; i < p.length - 3; i += 3) ctx.quadraticCurveTo(p[i] * s, p[i + 1] * s, (p[i] + p[i + 3]) / 2 * s, (p[i + 1] + p[i + 4]) / 2 * s);
    ctx.lineTo(p.at(-3) * s, p.at(-2) * s); ctx.stroke();
  } else ribbon(ctx, p, s, base, P);   // width follows pressure (and the nib's angle)
  ctx.restore();
}
// Highlighter: the shape a chisel tip sweeps out. The tip is a flat bar held at a fixed slight tilt,
// so a sideways swipe is full height with angled ends and a stroke up or down comes out thinner,
// like the real pen. Hand wobble is smoothed out, and every piece is gathered into ONE path (all
// hulls wound the same way) and filled once, so overlapping parts never darken each other.
function chiselSweep(ctx, p, s, base) {
  let c = smoothPts(p);
  if (c.length > 9) {   // extra positional smoothing over ~a third of the tip's height: swipes read as steady
    let len = 0; for (let i = 3; i < c.length; i += 3) len += Math.hypot(c[i] - c[i - 3], c[i + 1] - c[i - 2]);
    const step = len / (c.length / 3 - 1) || 1, K = Math.min(40, Math.max(2, Math.round(base / s * 0.33 / step)));
    const o = c.slice();
    for (let i = 3; i < c.length - 3; i += 3) { let x = 0, y = 0, n = 0;
      const k0 = Math.min(K, i / 3, (c.length - 3 - i) / 3);   // shrink the window near the ends so they stay put
      for (let k = -k0; k <= k0; k++) { const j = i + k * 3; x += c[j]; y += c[j + 1]; n++; }
      o[i] = x / n; o[i + 1] = y / n; }
    c = o;
  }
  const tilt = 12 * Math.PI / 180, half = base / 2, thick = base * 0.14;
  const vx = Math.sin(tilt) * half, vy = -Math.cos(tilt) * half;       // along the tip (near vertical)
  const ux = Math.cos(tilt) * thick / 2, uy = Math.sin(tilt) * thick / 2; // across the tip
  const corners = (x, y) => [[x - vx - ux, y - vy - uy], [x - vx + ux, y - vy + uy], [x + vx + ux, y + vy + uy], [x + vx - ux, y + vy - uy]];
  const hull = pts => {   // monotone chain; always the same winding, so the union fills cleanly
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], up = [];
    for (const q of pts) { while (lo.length > 1 && cr(lo.at(-2), lo.at(-1), q) <= 0) lo.pop(); lo.push(q); }
    for (let i = pts.length - 1; i >= 0; i--) { const q = pts[i]; while (up.length > 1 && cr(up.at(-2), up.at(-1), q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  };
  ctx.beginPath();
  const add = poly => { ctx.moveTo(poly[0][0], poly[0][1]); for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]); ctx.closePath(); };
  if (c.length < 6) add(hull(corners(c[0] * s, c[1] * s)));
  for (let i = 3; i < c.length; i += 3) add(hull([...corners(c[i - 3] * s, c[i - 2] * s), ...corners(c[i] * s, c[i + 1] * s)]));
  ctx.fill('nonzero');
}
// Pressure strokes: the sampled points are smoothed (Chaikin corner-cutting) and drawn as short
// round-capped segments whose width eases from point to point — round joins keep sharp turns clean.
// See-through pens (pencil, ballpoint) would darken wherever segments overlap (beads), so they're
// drawn opaque on a scratch layer and laid onto the page once at the pen's opacity.
function smoothPts(p) {
  let c = [];
  for (let i = 0; i < p.length; i += 3) { const n = c.length; if (!n || (p[i] - c[n - 3]) ** 2 + (p[i + 1] - c[n - 2]) ** 2 > 0.25) c.push(p[i], p[i + 1], p[i + 2]); }
  for (let pass = 0; pass < 2 && c.length > 6; pass++) {
    const o = [c[0], c[1], c[2]];
    for (let i = 0; i < c.length - 3; i += 3) for (const t of [0.25, 0.75]) o.push(c[i] + (c[i + 3] - c[i]) * t, c[i + 1] + (c[i + 4] - c[i + 1]) * t, c[i + 2] + (c[i + 5] - c[i + 2]) * t);
    o.push(c.at(-3), c.at(-2), c.at(-1)); c = o;
  }
  return c;
}
function pressureSegments(x, c, s, base, P) {
  const w = [];
  for (let i = 0; i < c.length; i += 3) {
    const j = Math.min(i + 3, c.length - 3), k = Math.max(i - 3, 0), dx = c[j] - c[k], dy = c[j + 1] - c[k + 1];
    const nib = P.nib ? 0.3 + 0.7 * Math.abs(Math.sin(Math.atan2(dy, dx) - Math.PI / 4)) : 1;
    w.push(Math.max(0.7, base * nib * (1 - P.press + P.press * 2 * c[i + 2])));
  }
  for (let i = 1; i < w.length - 1; i++) w[i] = (w[i - 1] + 2 * w[i] + w[i + 1]) / 4;   // no sudden jumps
  if (c.length < 6) { x.beginPath(); x.arc(c[0] * s, c[1] * s, w[0] / 2, 0, 7); x.fill(); return; }
  for (let i = 3, n = 1; i < c.length; i += 3, n++) {
    x.lineWidth = (w[n - 1] + w[n]) / 2;
    x.beginPath(); x.moveTo(c[i - 3] * s, c[i - 2] * s); x.lineTo(c[i] * s, c[i + 1] * s); x.stroke();
  }
}
let scratch = null;
function ribbon(ctx, p, s, base, P) {
  const c = smoothPts(p);
  if (P.alpha >= 1) return pressureSegments(ctx, c, s, base, P);
  // device-space box around the stroke, so the scratch layer only touches (and copies) that much
  const T = ctx.getTransform(), W = ctx.canvas.width, H = ctx.canvas.height, pad = base + 2;
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (let i = 0; i < c.length; i += 3) { x0 = Math.min(x0, c[i]); x1 = Math.max(x1, c[i]); y0 = Math.min(y0, c[i + 1]); y1 = Math.max(y1, c[i + 1]); }
  let rx0 = 1e9, ry0 = 1e9, rx1 = -1e9, ry1 = -1e9;
  for (const [px, py] of [[x0 * s - pad, y0 * s - pad], [x1 * s + pad, y0 * s - pad], [x0 * s - pad, y1 * s + pad], [x1 * s + pad, y1 * s + pad]]) {
    const q = T.transformPoint(new DOMPoint(px, py)); rx0 = Math.min(rx0, q.x); rx1 = Math.max(rx1, q.x); ry0 = Math.min(ry0, q.y); ry1 = Math.max(ry1, q.y);
  }
  rx0 = Math.max(0, Math.floor(rx0)); ry0 = Math.max(0, Math.floor(ry0)); rx1 = Math.min(W, Math.ceil(rx1)); ry1 = Math.min(H, Math.ceil(ry1));
  if (rx1 <= rx0 || ry1 <= ry0) return;   // off screen
  scratch ??= document.createElement('canvas');
  if (scratch.width < W || scratch.height < H) Object.assign(scratch, { width: Math.max(W, scratch.width), height: Math.max(H, scratch.height) });
  const x = scratch.getContext('2d');
  x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(rx0, ry0, rx1 - rx0, ry1 - ry0);
  x.setTransform(T); x.globalAlpha = 1; x.strokeStyle = x.fillStyle = ctx.strokeStyle; x.lineCap = x.lineJoin = 'round';
  pressureSegments(x, c, s, base, P);
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);   // the clip (device space) still applies
  ctx.drawImage(scratch, rx0, ry0, rx1 - rx0, ry1 - ry0, rx0, ry0, rx1 - rx0, ry1 - ry0);
  ctx.restore();
}
function renderPage(ctx, page, template, s = 1, skip) {
  drawTemplate(ctx, template, s);
  for (const st of page.strokes) if (!skip?.has(st)) drawStroke(ctx, st, s);
}
// a stroke's box, padded by half its drawn width so thick pens sit inside the selection outline
const bbox = st => { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let i = 0; i < st.pts.length; i += 3) { x0 = Math.min(x0, st.pts[i]); x1 = Math.max(x1, st.pts[i]); y0 = Math.min(y0, st.pts[i + 1]); y1 = Math.max(y1, st.pts[i + 1]); } const w = (PEN_STYLE[st.pen] ?? PEN_STYLE.fineliner).w * st.size / 2; return { x0: x0 - w, y0: y0 - w, x1: x1 + w, y1: y1 + w }; };
const inPoly = (x, y, poly) => { let c = false; for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) if ((poly[i + 1] > y) !== (poly[j + 1] > y) && x < (poly[j] - poly[i]) * (y - poly[i + 1]) / (poly[j + 1] - poly[i + 1]) + poly[i]) c = !c; return c; };

export function initNotes(app, sendToCanvas, toDraw) {
  const root = document.getElementById('notes');
  const slot = h('div.board-slot');
  let lib = { notebooks: [] }, view = 'library', book = null, pageIx = 0;
  // Saves settle 400ms after the last change, and are flushed at once when the tab hides. A closing
  // page can drop that last write, so the notebooks changed since the last save are also put in
  // localStorage then (written at once) and merged back on the next load: a stroke drawn just before
  // a reload isn't lost.
  let dirty = false;
  const changed = new Set();
  const saveNow = () => { if (dirty) { dirty = false; changed.clear(); idb.set('notebooks', lib); } };
  const later = debounce(saveNow, 400), save = () => { dirty = true; later(); };
  addEventListener('pagehide', () => { if (dirty) local.set('pp.nbRescue', [...changed].filter(b => lib.notebooks.includes(b))); saveNow(); });
  document.addEventListener('visibilitychange', () => document.hidden && saveNow());
  const opts = { sort: local.get('pp.nbSort', 'modified'), grid: local.get('pp.nbGrid', true), filter: 'all', tag: null, q: '' };
  const pen = { pen: 'fineliner', size: 'medium', color: '#1b1d23', ...local.get('pp.nbPen', {}) };

  // ================= library =================
  const thumbs = new Map();   // id → { modified, url }: one per notebook, redrawn when it changes
  const thumbOf = b => {
    let t = thumbs.get(b.id);
    if (t?.modified !== b.modified) { const c = h('canvas', { width: 156, height: 208 }); renderPage(c.getContext('2d'), b.pages[0], b.template, 156 / PW); thumbs.set(b.id, t = { modified: b.modified, url: c.toDataURL() }); }
    return t.url;
  };
  const listed = (q = opts.q) => {
    let l = lib.notebooks.filter(b => (opts.filter === 'trash' ? b.trashed : !b.trashed) && (opts.filter !== 'favs' || b.fav) && (!opts.tag || b.tags?.includes(opts.tag)) && (!q || b.name.toLowerCase().includes(q.toLowerCase())));
    const by = { name: (a, b) => a.name.localeCompare(b.name), created: (a, b) => b.created - a.created, modified: (a, b) => b.modified - a.modified }[opts.sort];
    return l.sort(by);
  };
  const libEl = h('div.nb-lib'), drawer = h('div.nb-drawer');
  // phones: the drawer slides over the list; tapping the scrim beside it closes it
  const scrim = h('div.nb-scrim', { onpointerdown: () => drawer.classList.remove('open') }), shell = h('div.nb-shell', {}, drawer, scrim, libEl);
  const renderLibrary = () => {
    const items = listed(), title = opts.filter === 'trash' ? 'Trash' : opts.filter === 'favs' ? 'Favorites' : opts.tag ? `#${opts.tag}` : 'My files';
    const search = h('input.nb-search', { type: 'search', placeholder: 'Search notebooks', value: opts.q, hidden: !opts.searching, oninput: e => { opts.q = e.target.value; renderItems(); },
      onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); opts.searching = false; opts.q = ''; renderLibrary(); } } });
    const count = h('span');
    const list = h('div', { className: opts.grid ? 'nb-grid' : 'nb-list' });
    const fresh = !lib.notebooks.some(b => !b.trashed) && opts.filter === 'all' && !opts.tag;
    const renderItems = () => {
      const l = listed();
      count.textContent = opts.q ? `${l.length} of ${listed('').length}` : `${l.length} item${l.length === 1 ? '' : 's'}`;
      list.replaceChildren(...(l.length ? l.map(item) : fresh ? [] : [h('p.nb-empty', {}, opts.filter === 'trash' ? 'Trash is empty.' : 'Nothing here.')]));
    };
    libEl.replaceChildren(
      h('header.nb-head', {},
        iconBtn('menu', 'Menu', () => drawer.classList.toggle('open'), { className: 'ibtn nb-menu' }),
        h('h2', {}, title),
        h('select.nb-sort', { 'aria-label': 'Sort', onchange: e => { opts.sort = e.target.value; local.set('pp.nbSort', opts.sort); renderLibrary(); } }, SORTS.map(([v, l]) => h('option', { value: v, selected: v === opts.sort }, l))),
        // in the header, not a floating pill at the bottom: a tablet's taskbar can sit over the page's
        // bottom edge without reporting it, which hid the pill in landscape
        h('div.nb-acts-top', {},
          iconBtn('zoom', 'Search', () => { opts.searching = !opts.searching; if (!opts.searching) opts.q = ''; renderLibrary(); if (opts.searching) libEl.querySelector('.nb-search').focus(); }, { className: `ibtn${opts.searching ? ' on' : ''}` }),
          iconBtn(opts.grid ? 'menu' : 'grid', opts.grid ? 'List view' : 'Thumbnails', () => { opts.grid = !opts.grid; local.set('pp.nbGrid', opts.grid); renderLibrary(); }),
          opts.filter !== 'trash' && iconBtn('plus', 'New notebook', newNotebook, { className: 'ibtn nb-add' }),
          opts.filter === 'trash' && items.length > 0 && iconBtn('trash', 'Empty trash', emptyTrash))),
      h('div.nb-sub', {}, count, search),
      fresh ? startPanel() : list);
    renderItems();
    renderDrawer();
  };
  // first visit: pick a template and start writing, right here
  const startPanel = () => h('div.nb-start', {},
    h('h3', {}, 'Start a notebook'),
    h('p', {}, 'Pick a page to write on. Notebooks are saved in this browser and kept here, ready to find again.'),
    h('div.nb-templates', {}, TEMPLATES.map(([id, label]) => {
      const c = h('canvas', { width: 96, height: 128 }); drawTemplate(c.getContext('2d'), id, 96 / PW);
      return h('button.nb-tpl', { type: 'button', onclick: () => createBook(id, `${label} notes`) }, c, h('span', {}, label));
    })));
  const ago = t => { const d = (Date.now() - t) / 1000; return d < 60 ? 'just now' : d < 3600 ? `${Math.floor(d / 60)} min ago` : d < 86400 ? `${Math.floor(d / 3600)} h ago` : new Date(t).toLocaleDateString(); };
  const item = b => h('div.nb-item', {},
    h('button.nb-open', { type: 'button', onclick: () => (b.trashed ? null : openBook(b)) },
      h('img.nb-thumb', { src: thumbOf(b), alt: '' }),
      h('span.nb-meta', {}, h('b', {}, b.name), h('small', {}, `Page ${Math.min(b.last ?? 1, b.pages.length)} of ${b.pages.length} · ${ago(b.modified)}`), b.tags?.length ? h('small.nb-tags', {}, b.tags.map(t => `#${t}`).join(' ')) : null)),
    h('div.nb-acts', {},
      b.trashed ? [iconBtn('undo', 'Restore', () => { b.trashed = false; touch(b, true); toast(`Restored “${b.name}”`); }), iconBtn('trash', 'Delete forever', async () => { if (await modal('Delete forever?', h('p', {}, `“${b.name}” can’t be recovered.`), [['Cancel', null], ['Delete', 'ok', 'danger']])) { lib.notebooks = lib.notebooks.filter(x => x !== b); save(); renderLibrary(); } })]
        : [iconBtn(b.fav ? 'star' : 'star', b.fav ? 'Unfavorite' : 'Favorite', () => { b.fav = !b.fav; touch(b, true); }, { className: `ibtn${b.fav ? ' on' : ''}` }),
          iconBtn('text', 'Rename', async () => { const v = await form('Rename', [{ id: 'n', label: 'Name', type: 'text', value: b.name }], 'Rename'); if (v?.n?.trim()) { b.name = v.n.trim(); touch(b, true); } }),
          iconBtn('tag', 'Tags', async () => { const v = await form('Tags', [{ id: 't', label: 'Tags (comma separated)', type: 'text', value: (b.tags ?? []).join(', ') }], 'Save'); if (v) { b.tags = [...new Set(v.t.split(',').map(s => s.trim()).filter(Boolean))]; touch(b, true); } }),
          iconBtn('trash', 'Move to trash', () => { b.trashed = true; touch(b, true); toast({ msg: `Moved “${b.name}” to Trash`, action: { label: 'Undo', run: () => { if (lib.notebooks.includes(b)) { b.trashed = false; touch(b, true); } } } }); })]));
  const emptyTrash = async () => {
    const n = lib.notebooks.filter(b => b.trashed).length;
    if (!await modal('Empty trash?', h('p', {}, `${n} notebook${n === 1 ? '' : 's'} will be deleted for good.`), [['Cancel', null], ['Empty trash', 'ok', 'danger']])) return;
    lib.notebooks = lib.notebooks.filter(b => !b.trashed); save(); renderLibrary();
  };
  const renderDrawer = () => {
    const tags = [...new Set(lib.notebooks.filter(b => !b.trashed).flatMap(b => b.tags ?? []))].sort();
    const go = (filter, tag = null) => { Object.assign(opts, { filter, tag }); drawer.classList.remove('open'); renderLibrary(); };
    const row = (ic, label, on, fn) => h('button.nb-drow', { type: 'button', className: on ? 'on' : '', onclick: fn }, icon(ic), h('span', {}, label));
    drawer.replaceChildren(...[
      row('brush', 'Draw', false, () => { drawer.classList.remove('open'); toDraw(); }),
      row('folder', 'My files', opts.filter === 'all' && !opts.tag, () => go('all')),
      row('star', 'Favorites', opts.filter === 'favs', () => go('favs')),
      tags.length ? h('div.nb-dlabel', {}, 'Tags') : null, ...tags.map(t => row('tag', t, opts.tag === t, () => go('all', t))),
      h('span.nb-dspace'),
      row('trash', 'Trash', opts.filter === 'trash', () => go('trash'))].filter(Boolean));
  };
  const touch = (b, rerender) => { b.modified = Date.now(); changed.add(b); save(); if (rerender) renderLibrary(); };

  async function newNotebook() {
    let pick = 'lined';
    const tiles = h('div.nb-templates', {}, TEMPLATES.map(([id, label]) => {
      const c = h('canvas', { width: 96, height: 128 }); drawTemplate(c.getContext('2d'), id, 96 / PW);
      return h('button.nb-tpl', { type: 'button', className: id === pick ? 'on' : '', dataset: { id }, onclick: e => { pick = id; tiles.querySelectorAll('.nb-tpl').forEach(t => t.classList.toggle('on', t.dataset.id === id)); } }, c, h('span', {}, label));
    }));
    const name = h('input.nb-name', { type: 'text', value: `Notebook ${lib.notebooks.length + 1}`, 'aria-label': 'Name' });
    const ok = await modal('New notebook', h('div.nb-new', {}, name, h('div.sub-label', {}, 'Template'), tiles), [['Cancel', null], ['Create', 'ok', true]], 'wide');
    if (!ok) return;
    createBook(pick, name.value.trim() || 'Notebook');
  }
  function createBook(template, name) {
    const now = Date.now(), b = { id: uid(), name, template, created: now, modified: now, pages: [{ strokes: [] }], tags: [], fav: false };
    lib.notebooks.push(b); save(); openBook(b);
  }

  // ================= editor =================
  // The canvas covers the stage at screen resolution and draws the page through the view, so a
  // zoomed-in page costs no more to draw than a fitted one. The sheet under it only casts the
  // page's shadow (moved by CSS).
  const cv = h('canvas.nb-page'), ctx = cv.getContext('2d'), sheet = h('div.nb-sheet'), wrap = h('div.nb-paper', {}, sheet, cv);
  const pageLabel = h('span.nb-pageno');
  let hist = [], redo = [], sel = null, scale = 1, cache = null, cached = null, css = 1, dpr = 1, frame = 0;
  // the view: the page's offset from the middle (CSS px), zoom and rotation — pinch, twist and drag with two fingers
  const vw = { x: 0, y: 0, z: 1, r: 0 };
  const zoomLabel = h('button.nb-zoom', { type: 'button', 'data-tip': 'Fit the page', onclick: () => { Object.assign(vw, { x: 0, y: 0, z: 1, r: 0 }); applyView(true); } }, '100%');
  const applyView = (settle) => {
    // panning stops once only KEEP px of the page is left on screen, so it can't be lost off the edge
    const r = wrap.getBoundingClientRect(), c = Math.abs(Math.cos(vw.r)), s = Math.abs(Math.sin(vw.r));
    const hw = PW * css * vw.z / 2, hh = PH * css * vw.z / 2, KEEP = 80;
    const mx = Math.max(0, c * hw + s * hh + r.width / 2 - KEEP), my = Math.max(0, s * hw + c * hh + r.height / 2 - KEEP);
    vw.x = Math.max(-mx, Math.min(mx, vw.x)); vw.y = Math.max(-my, Math.min(my, vw.y));
    sheet.style.transform = `translate(${vw.x}px, ${vw.y}px) rotate(${vw.r}rad) scale(${vw.z})`;
    scale = css * vw.z * dpr;
    zoomLabel.textContent = `${Math.round(vw.z * 100)}%${vw.r ? ` · ${Math.round(vw.r * 180 / Math.PI)}°` : ''}`;
    syncBar();
    // mid-gesture the last render just moves along; the page is drawn afresh once the gesture ends
    if (settle) redraw(); else frame ||= requestAnimationFrame(() => { frame = 0; paint(); });
  };
  const page = () => book.pages[pageIx];
  const fit = () => {
    const r = wrap.getBoundingClientRect();
    if (!r.width) return;
    dpr = devicePixelRatio || 1;
    css = Math.min((r.width - 24) / PW, (r.height - 24) / PH);
    Object.assign(cv, { width: Math.round(r.width * dpr), height: Math.round(r.height * dpr) });
    Object.assign(sheet.style, { width: `${PW * css}px`, height: `${PH * css}px`, marginLeft: `${-PW * css / 2}px`, marginTop: `${-PH * css / 2}px` });
    applyView(); redraw();
  };
  // page units ↔ screen, through the view
  const centre = () => { const r = wrap.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r]; };
  const toPage = (cx, cy) => { const [mx, my] = centre(), dx = cx - mx - vw.x, dy = cy - my - vw.y, c = Math.cos(-vw.r), s2 = Math.sin(-vw.r); return [PW / 2 + (dx * c - dy * s2) / vw.z / css, PH / 2 + (dx * s2 + dy * c) / vw.z / css]; };
  const toScreen = (x, y) => { const [mx, my] = centre(), qx = (x - PW / 2) * css * vw.z, qy = (y - PH / 2) * css * vw.z, c = Math.cos(vw.r), s2 = Math.sin(vw.r); return [mx + vw.x + qx * c - qy * s2, my + vw.y + qx * s2 + qy * c]; };
  // page units already multiplied by `s` (drawTemplate / drawStroke scale themselves) → canvas pixels
  const pageAt = (v, s) => new DOMMatrix().translate(cv.width / 2 + v.x * dpr, cv.height / 2 + v.y * dpr).rotate(v.r * 180 / Math.PI).translate(-PW / 2 * s, -PH / 2 * s);
  const clipPage = (c, s) => { c.beginPath(); c.rect(0, 0, PW * s, PH * s); c.clip(); };
  new ResizeObserver(() => view === 'editor' && fit()).observe(wrap);
  // the finished strokes are cached on a canvas; the live stroke / lasso draw over it
  const redraw = () => {
    cache ??= document.createElement('canvas');
    Object.assign(cache, { width: cv.width, height: cv.height });
    const c = cache.getContext('2d');
    c.setTransform(pageAt(vw, scale)); clipPage(c, scale);
    renderPage(c, page(), book.template, scale, sel?.moving ? new Set(sel.strokes) : null);
    cached = { ...vw, s: scale };
    paint();
  };
  const paint = () => {
    if (!cached) return;   // nothing rendered yet (the page had no size)
    const m = pageAt(vw, scale);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
    if (cached.x === vw.x && cached.y === vw.y && cached.z === vw.z && cached.r === vw.r) ctx.drawImage(cache, 0, 0);
    else {   // the view moved since the last render: fresh paper and lines, the old render carried along
      ctx.setTransform(m); drawTemplate(ctx, book.template, scale);
      ctx.setTransform(m.scale(scale / cached.s).multiply(pageAt(cached, cached.s).inverse())); ctx.drawImage(cache, 0, 0);
    }
    ctx.save(); ctx.setTransform(m); clipPage(ctx, scale);
    if (live) drawStroke(ctx, live, scale);
    if (sel) {
      const d = sel.moving ? sel.d : [0, 0];
      if (sel.moving) { ctx.save(); ctx.translate(d[0] * scale, d[1] * scale); sel.strokes.forEach(st => drawStroke(ctx, st, scale)); ctx.restore(); }
      if (sel.box) { const b = sel.box; ctx.save(); ctx.setLineDash([8, 6]); ctx.strokeStyle = '#4a57b8'; ctx.lineWidth = 2; ctx.strokeRect((b.x0 + d[0] - 10) * scale, (b.y0 + d[1] - 10) * scale, (b.x1 - b.x0 + 20) * scale, (b.y1 - b.y0 + 20) * scale); ctx.restore(); }
    }
    if (lasso) { ctx.save(); ctx.setLineDash([6, 6]); ctx.strokeStyle = '#4a57b8'; ctx.lineWidth = 2; ctx.beginPath(); for (let i = 0; i < lasso.length; i += 2) ctx.lineTo(lasso[i] * scale, lasso[i + 1] * scale); ctx.stroke(); ctx.restore(); }
    ctx.restore();
  };
  const commit = () => { redo = []; book.last = pageIx + 1; touch(book); redraw(); syncBar(); };
  // undo steps hold the page itself, not its number, so adding, duplicating or deleting pages never
  // sends an undo to the wrong page (a deleted page's steps are dropped with it)
  const snap = () => { hist.push({ pg: page(), strokes: page().strokes.slice() }); if (hist.length > 100) hist.shift(); };
  const swap = (from, to) => { const s = from.pop(); if (!s) return; to.push({ pg: s.pg, strokes: s.pg.strokes.slice() }); s.pg.strokes = s.strokes; go(book.pages.indexOf(s.pg)); touch(book); };
  const undo = () => swap(hist, redo), redoIt = () => swap(redo, hist);
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.dataset.theme === 'paper';
  const go = ix => {
    const was = pageIx;
    pageIx = Math.max(0, Math.min(book.pages.length - 1, ix)); sel = null; pageLabel.textContent = `Page ${pageIx + 1} of ${book.pages.length}`; book.last = pageIx + 1; redraw(); syncBar();
    // a page turn slides in a touch from the side it came from
    if (pageIx !== was && view === 'editor' && !calm()) wrap.animate([{ transform: `translateX(${pageIx > was ? 24 : -24}px)`, opacity: 0.6 }, { transform: 'none', opacity: 1 }], { duration: 160, easing: 'ease-out' });
  };

  // ---- pen input ----
  let tool = 'pen', live = null, lasso = null, drag = null, eraseHit = false, erasing = false;   // erasing: with the eraser, or a stylus's eraser end
  const at = e => [...toPage(e.clientX, e.clientY), e.pointerType === 'pen' ? Math.max(0.05, e.pressure) : 0.5];
  const hits = (st, x, y, rad) => { for (let i = 0; i < st.pts.length; i += 3) if ((st.pts[i] - x) ** 2 + (st.pts[i + 1] - y) ** 2 < rad * rad) return true; return false; };
  // ---- fingers: pinch to zoom, twist to turn, drag to move (one finger pans once a pen has been used) ----
  const touches = new Map();
  let gest = null;
  const twoOf = () => { const [a, b = a] = [...touches.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(b.x - a.x, b.y - a.y) || 1, a: Math.atan2(b.y - a.y, b.x - a.x) }; };
  const startGesture = () => {
    if (live) live = null; if (lasso) lasso = null; if (drag) { drag = null; sel.moving = false; }
    const g = twoOf(), [mx, my] = centre();
    // the page point under the fingers stays under them
    const dx = g.x - mx - vw.x, dy = g.y - my - vw.y, c = Math.cos(-vw.r), s2 = Math.sin(-vw.r);
    gest = { g, v: { ...vw }, q: [(dx * c - dy * s2) / vw.z, (dx * s2 + dy * c) / vw.z], n: touches.size };
    paint();
  };
  const moveGesture = () => {
    const g = twoOf(), [mx, my] = centre(), v = gest.v, two = touches.size > 1 && gest.n > 1;
    vw.z = two ? Math.max(0.25, Math.min(8, v.z * g.d / gest.g.d)) : v.z;
    let r = two ? v.r + (g.a - gest.g.a) : v.r;
    r = Math.atan2(Math.sin(r), Math.cos(r)); if (Math.abs(r) < 0.07) r = 0;   // snaps straight near 0°
    vw.r = r;
    const [qx, qy] = gest.q, c = Math.cos(r), s2 = Math.sin(r);
    vw.x = g.x - mx - (qx * c - qy * s2) * vw.z; vw.y = g.y - my - (qx * s2 + qy * c) * vw.z;
    applyView();
  };
  // A resting hand never draws or moves anything: with a pen, touches near pen activity or with a
  // palm-sized contact are ignored, and a single finger does nothing (two fingers move the view).
  let penAt = 0;
  const palm = e => e.pointerType === 'touch' && (Date.now() - penAt < 600 || e.width * e.height > 1600);
  addEventListener('pointermove', e => { if (e.pointerType === 'pen') penAt = Date.now(); }, { passive: true, capture: true });
  wrap.addEventListener('pointerdown', e => {
    if (e.pointerType === 'pen') penAt = Date.now();
    if (e.pointerType !== 'touch') return;
    if (palm(e)) { e.stopPropagation(); e.preventDefault(); return; }
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); wrap.setPointerCapture(e.pointerId);
    if (touches.size > 1) { e.stopPropagation(); e.preventDefault(); startGesture(); }
    else if (penSeen) { e.stopPropagation(); e.preventDefault(); }   // one finger with a pen around: a resting hand
  }, true);
  wrap.addEventListener('pointermove', e => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gest) { e.stopPropagation(); moveGesture(); }
  }, true);
  const lift = e => {
    if (!touches.delete(e.pointerId)) return;
    if (!gest) return;
    e.stopPropagation();
    if (touches.size) startGesture(); else { gest = null; applyView(true); }
  };
  wrap.addEventListener('pointerup', lift, true); wrap.addEventListener('pointercancel', lift, true);
  wrap.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {   // zoom at the cursor (and trackpad pinch)
      const [mx, my] = centre(), k = Math.exp(-e.deltaY * 0.01), z = Math.max(0.25, Math.min(8, vw.z * k)), f = z / vw.z;
      vw.x = e.clientX - mx - (e.clientX - mx - vw.x) * f; vw.y = e.clientY - my - (e.clientY - my - vw.y) * f; vw.z = z;
    } else { vw.x -= e.deltaX; vw.y -= e.deltaY; }
    applyView(); clearTimeout(wrap.t); wrap.t = setTimeout(() => applyView(true), 200);
  }, { passive: false });
  cv.addEventListener('pointerdown', e => {
    if (gest || e.button !== 0 && e.button !== 5 && e.pointerType !== 'touch' || (e.pointerType === 'touch' && penSeen)) return;
    const [x, y, p] = at(e), eraser = tool === 'eraser' || e.button === 5;
    if (x < 0 || y < 0 || x > PW || y > PH) return;   // the canvas spans the stage; only the page takes ink
    e.preventDefault(); cv.setPointerCapture(e.pointerId);
    if (sel?.box && x > sel.box.x0 - 14 && x < sel.box.x1 + 14 && y > sel.box.y0 - 14 && y < sel.box.y1 + 14) { drag = [x, y]; sel.moving = true; sel.d = [0, 0]; redraw(); return; }
    if (sel) { sel = null; syncBar(); }
    if (tool === 'select') { lasso = [x, y]; paint(); return; }
    if (eraser) { snap(); eraseHit = false; erasing = true; eraseAt(x, y); return; }
    live = { pen: pen.pen, size: SIZES.find(s => s[0] === pen.size)[2], color: pen.color, pts: [x, y, p] };
    paint();
  });
  let penSeen = false;
  cv.addEventListener('pointermove', e => {
    if (e.pointerType === 'pen') penSeen = true;
    if (gest || !cv.hasPointerCapture(e.pointerId)) return;
    const evs = e.getCoalescedEvents?.() ?? [e];
    for (const ev of evs.length ? evs : [e]) {
      const [x, y, p] = at(ev);
      if (drag) { sel.d = [x - drag[0], y - drag[1]]; }
      else if (lasso) lasso.push(x, y);
      else if (erasing) eraseAt(x, y);
      else if (live) { const q = live.pts; if ((q.at(-3) - x) ** 2 + (q.at(-2) - y) ** 2 > 2) q.push(x, y, p); }
    }
    paint();
  });
  const eraseAt = (x, y) => {
    const st = page().strokes, keep = st.filter(s => !hits(s, x, y, 16));
    if (keep.length !== st.length) { page().strokes = keep; eraseHit = true; redraw(); }
  };
  const end = () => {
    if (gest) return;
    if (drag) {
      const [dx, dy] = sel.d; drag = null; sel.moving = false;
      if (dx || dy) { snap(); sel.strokes.forEach(st => { for (let i = 0; i < st.pts.length; i += 3) { st.pts[i] += dx; st.pts[i + 1] += dy; } }); sel.box = unionBox(sel.strokes); commit(); } else redraw();
      return;
    }
    if (lasso) {
      const strokes = page().strokes.filter(st => { let n = 0, inside = 0; for (let i = 0; i < st.pts.length; i += 3) { n++; if (inPoly(st.pts[i], st.pts[i + 1], lasso)) inside++; } return inside / n > 0.5; });
      lasso = null; sel = strokes.length ? { strokes, box: unionBox(strokes) } : null; paint(); syncBar(); return;
    }
    if (erasing) { erasing = false; if (eraseHit) commit(); else hist.pop(); return; }
    if (live) { snap(); page().strokes.push(live); live = null; commit(); bus.emit('drew', 'notes'); }
  };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  const unionBox = sts => sts.map(bbox).reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }));

  // ---- selection actions ----
  // clip: copied strokes, the page they came from and how often they've been pasted there, so each
  // paste onto that page lands a step further down and right instead of exactly over the original
  let clip = null;
  const clone = sts => sts.map(st => ({ ...st, pts: st.pts.slice() }));
  const shift = (sts, d) => sts.forEach(st => { for (let i = 0; i < st.pts.length; i += 3) { st.pts[i] += d; st.pts[i + 1] += d; } });
  const plural = n => `${n} stroke${n === 1 ? '' : 's'}`;
  const dropSel = () => { snap(); page().strokes = page().strokes.filter(s => !sel.strokes.includes(s)); sel = null; commit(); };
  const copySel = () => { clip = { strokes: clone(sel.strokes), pg: page(), n: 0 }; toast(`Copied ${plural(clip.strokes.length)}`); };
  const cutSel = () => { clip = { strokes: clone(sel.strokes), pg: null, n: 0 }; dropSel(); };   // pastes back where it was
  const dupSel = () => { snap(); const c = clone(sel.strokes); shift(c, 40); page().strokes.push(...c); sel = { strokes: c, box: unionBox(c) }; commit(); };
  const selBtn = (ic, label, tip, fn) => h('button', { type: 'button', 'data-tip': tip, onclick: fn }, icon(ic), h('span', {}, label));
  const selBar = h('div.nb-selbar', { hidden: true },
    selBtn('copy', 'Copy', 'Copy (Ctrl+C)', copySel), selBtn('scissors', 'Cut', 'Cut (Ctrl+X)', cutSel),
    selBtn('layers', 'Duplicate', 'Duplicate (Ctrl+D)', dupSel), selBtn('trash', 'Delete', 'Delete (Del)', dropSel));
  const paste = () => {
    if (!clip) return toast('Nothing to paste: select strokes and copy them first');
    snap(); const c = clone(clip.strokes);
    if (clip.pg === page()) shift(c, 40 * ++clip.n);
    page().strokes.push(...c); sel = { strokes: c, box: unionBox(c) }; commit();
  };
  const syncBar = () => {
    selBar.hidden = !sel?.box;
    if (sel?.box) { const wr = wrap.getBoundingClientRect(), b = sel.box, pts = [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]].map(([x, y]) => toScreen(x, y)); Object.assign(selBar.style, { left: `${pts.reduce((a, p) => a + p[0], 0) / 4 - wr.left}px`, top: `${Math.max(8, Math.min(...pts.map(p => p[1])) - wr.top - 58)}px` }); }
    undoB.disabled = !hist.length; redoB.disabled = !redo.length;
  };

  // ---- toolbar ----
  let popEl = null;
  const closePop = () => { popEl?.remove(); popEl = null; };
  const pop = (anchor, ...kids) => {
    const again = popEl?.anchor === anchor; closePop(); if (again) return;
    popEl = h('div.nb-pop', {}, ...kids); popEl.anchor = anchor; root.append(popEl);
    const r = anchor.getBoundingClientRect(), rr = root.getBoundingClientRect();
    Object.assign(popEl.style, { left: `${Math.max(8, Math.min(rr.width - popEl.offsetWidth - 8, r.left - rr.left))}px`, top: `${r.bottom - rr.top + 6}px` });
  };
  addEventListener('pointerdown', e => { if (popEl && !popEl.contains(e.target) && !popEl.anchor.contains(e.target)) closePop(); }, true);
  const setTool = t => { tool = t; sel = null; closePop(); paint(); syncTools(); syncBar(); };
  const choice = (list, cur, fn, render) => h('div.nb-choices', {}, list.map(it => h('button.nb-choice', { type: 'button', className: it[0] === cur ? 'on' : '', onclick: () => { fn(it[0]); local.set('pp.nbPen', pen); penPop(); syncTools(); } }, render(it))));
  // Picker previews: one smooth wave per swatch, each pen at a width that fits the 64x28 swatch
  // (drawn at 2x so it stays sharp). Thickness previews draw the current pen at each size.
  const PREVIEW_W = { fineliner: 2.6, ballpoint: 2.6, pencil: 3, marker: 6, highlighter: 11, calligraphy: 5.5 };
  const MEDIUM = SIZES.find(z => z[0] === 'medium')[2];
  const darkInk = c => { const n = parseInt(c.slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < 150; };
  const swatch = (id, mult) => {
    const c = h('canvas', { width: 128, height: 56 }), x = c.getContext('2d'); x.scale(2, 2);
    x.fillStyle = '#fbfaf6'; x.fillRect(0, 0, 64, 28);
    const P = PEN_STYLE[id] ?? PEN_STYLE.fineliner, width = PREVIEW_W[id] * mult / MEDIUM;
    const hl = id === 'highlighter', color = hl && darkInk(pen.color) ? '#e8c547' : pen.color;
    if (hl) { x.fillStyle = '#8c8f97'; x.fillRect(12, 13, 40, 2); }   // a line of "text" to highlight
    const amp = hl ? 1.2 : Math.max(1.5, Math.min(6, (28 - width) / 2 - 3)), pts = [];
    for (let px = 9; px <= 55; px += 1.5) { const t = (px - 9) / 46; pts.push(px, 14 + amp * Math.sin(t * Math.PI * 2.2 - 0.6), 0.35 + 0.6 * Math.sin(t * Math.PI)); }
    drawStroke(x, { pen: id, size: width / P.w, color, pts }, 1);
    return c;
  };
  const penDot = id => swatch(id, MEDIUM);
  const thickDot = mult => swatch(pen.pen, mult);
  const penPop = () => { const a = penB; if (popEl?.anchor === a) closePop(); pop(a,
    h('div.nb-plabel', {}, 'Pen'), choice(PENS, pen.pen, v => { pen.pen = v; if (v === 'highlighter' && ['#1b1d23', '#8c8f97'].includes(pen.color)) pen.color = '#e8c547'; }, ([id, l]) => [penDot(id), h('span', {}, l)]),
    h('div.nb-plabel', {}, 'Thickness'), choice(SIZES, pen.size, v => { pen.size = v; }, ([, l, w]) => [thickDot(w), h('span', {}, l)]),
    h('div.nb-plabel', {}, 'Color'), choice(INKS, pen.color, v => { pen.color = v; }, ([c, l]) => [h('i.nb-ink', { style: { background: c } }), h('span', {}, l)])); };
  const penB = h('button.ibtn.nb-tool', { type: 'button', 'data-tip': 'Pens', onclick: () => { if (tool !== 'pen') setTool('pen'); else penPop(); } }, icon('pen'));
  const eraseB = iconBtn('eraser', 'Eraser (erases whole strokes)', () => setTool('eraser'), { className: 'ibtn nb-tool' });
  const selB = iconBtn('lasso', 'Select (lasso strokes, then drag, copy or delete)', () => setTool('select'), { className: 'ibtn nb-tool' });
  const undoB = iconBtn('undo', 'Undo', undo), redoB = iconBtn('redo', 'Redo', redoIt);
  const syncTools = () => { penB.classList.toggle('on', tool === 'pen'); eraseB.classList.toggle('on', tool === 'eraser'); selB.classList.toggle('on', tool === 'select'); penB.style.setProperty('--pen-ink', pen.color); };
  const menuItem = (ic, label, fn, disabled = false) => h('button.nb-mitem', { type: 'button', disabled, onclick: () => { closePop(); fn(); } }, icon(ic), h('span', {}, label));
  const exportPage = async () => { const c = h('canvas', { width: PW, height: PH }); renderPage(c.getContext('2d'), page(), book.template); download(await toBlob(c, 'image/png'), `${book.name} p${pageIx + 1}.png`); };
  const pageToDraw = () => { const c = h('canvas', { width: PW, height: PH }), x = c.getContext('2d'); page().strokes.forEach(st => drawStroke(x, st)); sendToCanvas(c); };
  const addPage = (strokes = []) => { book.pages.splice(pageIx + 1, 0, { strokes }); touch(book); go(pageIx + 1); };
  // a page's undo steps go with it; the page is held before the dialog, so keys pressed meanwhile can't change which one
  const deletePage = pg => { const ix = book.pages.indexOf(pg); if (ix < 0) return; book.pages.splice(ix, 1); hist = hist.filter(s => s.pg !== pg); redo = redo.filter(s => s.pg !== pg); touch(book); go(Math.min(ix, book.pages.length - 1)); };
  const moreB = iconBtn('menu', 'Page menu', e => pop(e.currentTarget,
    menuItem('plus', 'New page after this', () => addPage()),
    menuItem('copy', 'Duplicate page', () => addPage(clone(page().strokes))),
    menuItem('paste', 'Paste', paste, !clip),
    menuItem('grid', 'Change template…', changeTemplate),
    menuItem('image', 'Export page as PNG', exportPage),
    menuItem('brush', 'Send page to Draw as a layer', pageToDraw),
    menuItem('trash', 'Delete page', async () => { const pg = page(); if (book.pages.length === 1) { snap(); pg.strokes = []; return commit(); } if (await modal('Delete this page?', h('p', {}, 'Its writing goes with it.'), [['Cancel', null], ['Delete', 'ok', 'danger']])) deletePage(pg); })));
  async function changeTemplate() {
    const v = await form('Template', [{ id: 't', label: 'Template', type: 'select', options: TEMPLATES, value: book.template }], 'Apply');
    if (v) { book.template = v.t; touch(book); redraw(); }
  }
  // Focus + theme live here while a notebook is open (the app's top bar steps aside); main.js fills it.
  const toggles = h('span.nb-toggles', {});
  // same order as Draw's and Focus's bars: tools, then the workspace tabs, undo / redo, and the menu last
  const bar = h('header.nb-bar', {},
    iconBtn('chevronLeft', 'Close notebook: back to My files', () => showLibrary()),
    penB, eraseB, selB,
    h('span.nb-title', {}),
    modeTabs('notes'),
    toggles,
    undoB, redoB,
    moreB);
  // Next on the last page adds one, unless that page is still blank (the page number shakes instead)
  const next = () => {
    if (pageIx < book.pages.length - 1) return go(pageIx + 1);
    if (!page().strokes.length) return calm() || pageLabel.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-5px)' }, { transform: 'translateX(5px)' }, { transform: 'translateX(0)' }], { duration: 220 });
    book.pages.push({ strokes: [] }); touch(book); go(pageIx + 1);
  };
  const nav = h('div.nb-nav', {},
    iconBtn('chevronLeft', 'Previous page', () => go(pageIx - 1)), pageLabel,
    iconBtn('chevronRight', 'Next page (adds one at the end)', next), zoomLabel);
  // phones: undo / redo move down beside the page arrows, so the top bar fits without scrolling sideways
  const narrow = matchMedia('(max-width: 560px)');
  const placeUndo = () => (narrow.matches ? nav.prepend(undoB, redoB) : moreB.before(undoB, redoB));
  narrow.addEventListener('change', placeUndo); placeUndo();
  const editor = h('div.nb-editor', {}, bar, h('div.nb-stage', {}, wrap, selBar), nav);
  addEventListener('keydown', e => {
    // a dialog (Delete this page?, Rename…) has the keys until it closes
    if (view !== 'editor' || root.hidden || e.target.closest?.('input, textarea') || document.querySelector('.modal-back')) return;
    const k = (e.ctrlKey || e.metaKey) && e.key.toLowerCase(), stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'z') { stop(); e.shiftKey ? redoIt() : undo(); }
    else if (k === 'y') { stop(); redoIt(); }
    else if (k === 'v') { stop(); paste(); }
    else if (sel && k === 'c') { stop(); copySel(); }
    else if (sel && k === 'x') { stop(); cutSel(); }
    else if (sel && k === 'd') { stop(); dupSel(); }   // and not the browser's bookmark dialog
    else if (e.key === 'Escape' && (popEl || sel)) { stop(); if (popEl) closePop(); else { sel = null; paint(); syncBar(); } }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); dropSel(); }
    else if (e.key === 'PageDown' || e.key === 'ArrowRight' && !sel) go(pageIx + 1);
    else if (e.key === 'PageUp' || e.key === 'ArrowLeft' && !sel) go(pageIx - 1);
  }, true);

  // the open notebook is remembered, so a reload comes back to it
  function openBook(b) {
    book = b; view = 'editor'; pageIx = Math.max(0, Math.min(b.pages.length - 1, (b.last ?? 1) - 1)); hist = []; redo = []; sel = null; tool = 'pen'; Object.assign(vw, { x: 0, y: 0, z: 1, r: 0 });
    bar.querySelector('.nb-title').textContent = b.name;
    root.replaceChildren(editor, slot); document.body.toggleAttribute('data-notebook', true); local.set('pp.nbOpen', b.id);
    go(pageIx);   // right away, so a script can draw at once; fit() redraws at the page's real size next frame
    requestAnimationFrame(() => { if (book === b) { fit(); go(pageIx); syncTools(); } });
  }
  function showLibrary() { closePop(); view = 'library'; book = null; document.body.toggleAttribute('data-notebook', false); local.set('pp.nbOpen', null); root.replaceChildren(shell, slot); renderLibrary(); }

  let loaded = false;
  const ready = idb.get('notebooks').then(s => {
    if (s?.notebooks) lib = s;
    const rescue = local.get('pp.nbRescue', null);
    if (rescue?.length) {   // newer than what was saved: the page closed before its last save landed
      for (const r of rescue) { const i = lib.notebooks.findIndex(b => b.id === r.id); if (i < 0) lib.notebooks.push(r); else if (r.modified > lib.notebooks[i].modified) lib.notebooks[i] = r; }
      local.set('pp.nbRescue', null); save();
    }
    loaded = true; const last = lib.notebooks.find(b => b.id === local.get('pp.nbOpen', null) && !b.trashed);
    showLibrary(); if (last) openBook(last);
  }).catch(() => { loaded = true; showLibrary(); });
  root.classList.add('nb');

  // ---- scripting: PixelPaintAPI.notes (see /llms.txt). Page units: (0, 0) is the page's top-left,
  // (PW, PH) its bottom-right, whatever the zoom. Changes go through the same undo steps as the pen. ----
  const fail = m => { throw new Error(m); };
  const info = b => ({ id: b.id, name: b.name, template: b.template, pages: b.pages.length, tags: [...(b.tags ?? [])], favorite: !!b.fav, trashed: !!b.trashed, created: b.created, modified: b.modified, open: b === book });
  const need = () => { if (!loaded) fail('notes are still loading: await PixelPaintAPI.notes.ready'); };
  const open = () => { need(); return book ?? fail('no notebook is open: call notes.open(idOrName) or notes.create(name)'); };
  const find = w => { need(); return lib.notebooks.find(b => b.id === w) ?? lib.notebooks.find(b => b.name === w) ?? fail(`no notebook ${JSON.stringify(w)}; see notes.list()`); };
  const oneOf = (v, list, what) => (list.some(x => x[0] === v) ? v : fail(`${what} is ${list.map(x => `'${x[0]}'`).join(', ')}, not ${JSON.stringify(v)}`));
  const ink = c => (/^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : fail(`color is '#rrggbb', not ${JSON.stringify(c)}`));
  const pageNo = i => (Number.isInteger(i) && i >= 0 && i < book.pages.length ? i : fail(`page is 0–${book.pages.length - 1} (0-based), not ${JSON.stringify(i)}`));
  const toNotes = () => app.mode !== 'notes' && actions.run('mode.notes');
  const api = {
    ready, width: PW, height: PH,
    options: () => ({ templates: TEMPLATES.map(t => t[0]), pens: PENS.map(p => p[0]), sizes: SIZES.map(s => s[0]), colors: INKS.map(([color, name]) => ({ color, name })) }),
    state: () => ({ view: book ? 'notebook' : 'library', notebook: book && { ...info(book), page: pageIx, strokes: page().strokes.length, undo: hist.length, redo: redo.length }, tool, pen: { ...pen } }),
    list: ({ trashed = false } = {}) => { need(); return lib.notebooks.filter(b => !!b.trashed === !!trashed).map(info); },
    create(name = `Notebook ${lib.notebooks.length + 1}`, { template = 'lined' } = {}) { need(); oneOf(template, TEMPLATES, 'template'); toNotes(); createBook(template, String(name).trim() || 'Notebook'); return api.state(); },
    open(idOrName) { const b = find(idOrName); if (b.trashed) fail(`“${b.name}” is in the Trash`); toNotes(); if (b !== book) openBook(b); return api.state(); },
    close: () => { if (book) showLibrary(); return api.state(); },
    page: i => { open(); go(pageNo(i)); return api.state(); },
    addPage: ({ duplicate = false } = {}) => { open(); addPage(duplicate ? clone(page().strokes) : []); return api.state(); },
    deletePage: (i = pageIx) => { open(); if (book.pages.length === 1) fail('a notebook keeps at least one page: clearPage() empties it'); deletePage(book.pages[pageNo(i)]); return api.state(); },
    setPen: ({ pen: p = pen.pen, size = pen.size, color = pen.color } = {}) => { Object.assign(pen, { pen: oneOf(p, PENS, 'pen'), size: oneOf(size, SIZES, 'size'), color: ink(color) }); local.set('pp.nbPen', pen); syncTools(); return api.state(); },
    // points [[x, y, pressure?], …] in page units; pressure 0–1 (0.5 if left out) thickens the pressure pens
    stroke(points, { pen: p = pen.pen, size = pen.size, color = pen.color } = {}) {
      open(); oneOf(p, PENS, 'pen'); oneOf(size, SIZES, 'size'); ink(color);
      if (!Array.isArray(points) || !points.length || !points.every(q => Array.isArray(q) && q.length >= 2 && q.slice(0, 3).every(Number.isFinite))) fail('points is [[x, y], …] or [[x, y, pressure], …] in page units');
      const pts = points.flatMap(([x, y, q = 0.5]) => [x, y, Math.max(0.05, Math.min(1, q))]);
      snap(); page().strokes.push({ pen: p, size: SIZES.find(s => s[0] === size)[2], color: color.toLowerCase(), pts }); commit();
      return api.state();
    },
    clearPage: () => { open(); snap(); page().strokes = []; commit(); return api.state(); },
    undo: () => { open(); undo(); return api.state(); },
    redo: () => { open(); redoIt(); return api.state(); },
    // the page as an image (PNG data URL); scale 1 is full size (1404 x 1872)
    snapshot({ scale = 0.5, page: i = pageIx, type = 'image/png' } = {}) {
      open(); if (!(+scale > 0 && +scale <= 2)) fail(`scale is above 0 and up to 2, not ${JSON.stringify(scale)}`);
      const c = h('canvas', { width: Math.round(PW * scale), height: Math.round(PH * scale) });
      renderPage(c.getContext('2d'), book.pages[pageNo(i)], book.template, +scale); return c.toDataURL(type);
    },
    rename: name => { const b = open(); if (!String(name ?? '').trim()) fail('name is a non-empty string'); b.name = String(name).trim(); bar.querySelector('.nb-title').textContent = b.name; touch(b); return api.state(); },
    setTemplate: t => { const b = open(); b.template = oneOf(t, TEMPLATES, 'template'); touch(b); redraw(); return api.state(); },
    setTags: tags => { const b = open(); if (!Array.isArray(tags)) fail("tags is an array of strings, e.g. ['work', 'ideas']"); b.tags = [...new Set(tags.map(t => String(t).trim()).filter(Boolean))]; touch(b); return api.state(); },
    // the current page's ink (no paper) as a new layer in Draw; switches to Draw
    sendToDraw: () => { open(); pageToDraw(); return api.state(); },
  };
  return { slot, toggles, api, show: on => { root.hidden = !on; if (on && view === 'editor') requestAnimationFrame(fit); } };
}
