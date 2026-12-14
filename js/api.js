// A small, stable scripting interface for AI agents and automation: window.pixelpaint.api (also
// window.PixelPaintAPI). Everything works in picture coordinates (0,0 = top-left pixel) and goes
// through the same tools, layers and undo history a person uses, so every step can be undone.
// /llms.txt describes it for agents that open the site.
import { actions } from './core/actions.js';
import { bus } from './core/bus.js';
import { Doc } from './engine/document.js';
import { flatten } from './engine/compositor.js';
import { BLEND_MODES } from './engine/blend.js';
import { PRESETS } from './engine/presets.js';
import { TOOL_META } from './tools/index.js';
import { applyPreset, userBrushes } from './ui/brushPanel.js';
import { makeCanvas, toBlob, download } from './core/util.js';
import { SHAPES, shapePath } from './tools/shape.js';
import { FONTS } from './tools/text.js';
import { SYMMETRY } from './engine/symmetry.js';
import { DIRECTIONS, exportAnimation } from './engine/animation.js';

// The tool options setOption() takes, as the options bar offers them: a list of choices
// ([value, label]: either is accepted), a number range, or true/false.
const B = { type: 'boolean' }, N = (min, max) => ({ type: 'number', min, max }), C = list => ({ type: 'choice', choices: list });
const OPTIONS = {
  shape: C(SHAPES.map(([v, l]) => [v, l.replace(/ \(.*/, '')])), shapeWidth: N(1, 60), shapeStroke: B, shapeFill: B,
  font: C(FONTS.map(([v, l]) => [v, l])), fontSize: N(8, 400), bold: B,
  tolerance: N(0, 100), fillGap: N(0, 8), contiguous: B, sampleAll: B, useRef: B,
  selMode: C([['replace', 'New'], ['add', 'Add'], ['sub', 'Subtract']]),
  symmetry: C(SYMMETRY.map(([v, l]) => [v, l])), radial: N(2, 16), wrap: B, snapAssist: B, showAssist: B, assistKind: C([['ruler', 'Ruler'], ['vanish', 'Vanishing point']]),
  pixelSize: N(1, 16), pixelPerfect: B, pixelErase: B, pixelFill: B, pixelDither: B, pixelGrid: B, grid: B, gridSize: N(2, 1024),
  transformMode: C([['free', 'Free'], ['warp', 'Warp']]), uniform: B, panelClip: B,
  onion: B, onionPrev: N(0, 3), onionNext: N(0, 3), onionAlpha: N(0, 1), playDir: C(DIRECTIONS.map(([v, l]) => [v, l])),
};
const INTEGER = new Set(['shapeWidth', 'fontSize', 'fillGap', 'radial', 'pixelSize', 'gridSize', 'onionPrev', 'onionNext']);

// 2: shape(), pixels(), importImage(), paint calls that throw on a locked/hidden layer, click/drag that wait for the wand and bucket
export const API_VERSION = 2;
// the tools that paint on the active layer (and so need one that is unlocked and visible)
const PAINTS = new Set(['brush', 'pencil', 'pxshape', 'eraser', 'smudge', 'fill', 'shape']);

// The dialog on top (a form, a filter's sliders, a question), or null; its fields are the labelled inputs.
const topDialog = () => [...document.querySelectorAll('.modal-back')].at(-1)?.querySelector('.modal') ?? null;
const fieldsOf = m => [...m.querySelectorAll('.modal-body label')].filter(l => !l.hidden && l.querySelector('input, select'))
  .map(l => ({ label: (l.querySelector('span')?.textContent ?? l.textContent).trim(), el: l.querySelector('input, select') }));
const tick = () => new Promise(r => setTimeout(r, 0));

export function initApi(app, project) {
  const doc = () => app.doc;
  const fail = msg => { throw new Error(`PixelPaint API: ${msg}`); };
  const hex = c => (/^#[0-9a-f]{6}$/i.test(c ?? '') ? c.toLowerCase() : /^#[0-9a-f]{3}$/i.test(c ?? '') ? `#${[...c.slice(1)].map(x => x + x).join('')}`.toLowerCase() : fail(`colours are '#rrggbb', not ${JSON.stringify(c)}`));
  const blendOf = b => (BLEND_MODES.find(([k, l]) => k === b || l.toLowerCase() === String(b).toLowerCase())?.[0] ?? fail(`unknown blend ${JSON.stringify(b)}; one of ${BLEND_MODES.map(m => m[1]).join(', ')}`));
  const layerOf = which => {
    const ls = doc().layers;
    const l = which == null ? doc().activeLayer : typeof which === 'number' ? ls[which] : ls.find(x => x.name === which);
    return l ?? fail(`no layer ${JSON.stringify(which)}`);
  };
  const done = () => { app.view.redraw(); return api.state(); };
  // a frame index (0-based) that exists, or the current frame when none is given
  const frameOf = (f = doc().frame) => (Number.isInteger(f) && f >= 0 && f < doc().frames.length ? f : fail(`frames are 0–${doc().frames.length - 1}, not ${JSON.stringify(f)}`));
  const tagOf = t => { const ts = doc().tags, i = typeof t === 'number' ? t : ts.findIndex(x => x.name === t); return ts[i] ? i : fail(`no tag ${JSON.stringify(t)}; see api.frames().tags`); };
  const dirOf = v => DIRECTIONS.find(([k, l]) => k === v || l.toLowerCase() === String(v).toLowerCase())?.[0] ?? fail(`direction is one of ${DIRECTIONS.map(([k]) => k).join(', ')}, not ${JSON.stringify(v)}`);
  // a finite number, clamped to lo–hi
  const num = (k, v0, lo, hi) => { const v = typeof v0 === 'string' && v0.trim() ? +v0 : v0; if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${k} must be a number, not ${typeof v0 === 'number' ? v0 : JSON.stringify(v0)}`); return Math.max(lo, Math.min(hi, v)); };
  const unit = (k, v) => num(k, v, 0, 100) / (v > 1 ? 100 : 1);   // 0–1, or 0–100 as a percentage
  const finite = (what, ...vs) => { if (!vs.every(Number.isFinite)) fail(`${what} must be finite numbers, not ${JSON.stringify(vs)}`); };
  // points as [[x, y], …], [[x, y, pressure], …] or [{ x, y, pressure }, …] → [[x, y, p?], …]
  const pointsOf = (pts, min = 1) => {
    if (!Array.isArray(pts) || pts.length < min) fail(`${min > 1 ? `${min} or more ` : ''}points are needed: [[x, y], …] or [[x, y, pressure], …]`);
    return pts.map(p => {
      const pr = p?.pressure ?? p?.p, q = Array.isArray(p) ? p : p && typeof p === 'object' ? (pr == null ? [p.x, p.y] : [p.x, p.y, pr]) : null;
      if (!q || !Number.isFinite(q[0]) || !Number.isFinite(q[1]) || (q.length > 2 && !Number.isFinite(q[2]))) fail(`points are [[x, y], …] or [[x, y, pressure], …] with finite numbers, not ${JSON.stringify(p)}`);
      return q.length > 2 ? [q[0], q[1], Math.max(0, Math.min(1, q[2]))] : [q[0], q[1]];
    });
  };
  // the active layer, when it can be painted on; else a message saying how to make it so
  const paintable = () => {
    const l = doc().activeLayer;
    if (!l) fail('the active item is a group or filter layer, not a layer: setLayer(nameOrIndex) to pick one');
    if (l.locked) fail(`layer ${JSON.stringify(l.name)} is locked: setLayer(${JSON.stringify(l.name)}, { locked: false })`);
    if (!l.visible) fail(`layer ${JSON.stringify(l.name)} is hidden: setLayer(${JSON.stringify(l.name)}, { visible: true })`);
    return l;
  };
  const inside = (x, y) => { if (!(x >= 0 && y >= 0 && x < doc().w && y < doc().h)) fail(`${x}, ${y} is outside the ${doc().w}×${doc().h} canvas`); };
  // the finished picture, kept until the next change, so many pixel() reads cost one flatten
  let flat = null;
  const drop = () => { flat = null; };
  bus.on('dirty', drop); bus.on('layers', drop); bus.on('history', drop); bus.on('doc', drop);
  // one layer's own drawing at a frame (a blank one where it has none)
  const layerCtx = (which, f) => { const l = layerOf(which), c = l.view?.(frameOf(f)); return (c ?? makeCanvas(doc().w, doc().h)).getContext('2d'); };
  const flatOf = f => (flat?.doc === doc() && flat.frame === f && flat.ver === doc().history.done.length ? flat : (flat = { doc: doc(), frame: f, ver: doc().history.done.length, ctx: flatten(doc(), f).getContext('2d', { willReadFrequently: true }) })).ctx;

  // a gesture through the active tool, as if drawn with a mouse (or pen, when pressures are given)
  const gesture = pts => {
    pts = pointsOf(pts);
    const pen = pts.some(p => p.length > 2);
    const pt = ([x, y, p = 1]) => { const s = app.view.toScreen(x, y); return { x, y, p: pen ? p : 1, sx: s.x, sy: s.y, tiltX: 0, tiltY: 0 }; };
    const ev = { button: 0, buttons: 1, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, pointerType: pen ? 'pen' : 'mouse', pointerId: 99, timeStamp: performance.now(), preventDefault() {}, stopPropagation() {} };
    if (app.tool.down(pt(pts[0]), ev) === false) return;
    // recording a timelapse: pictures along the way, so the stroke is seen being drawn (about every 40px)
    const rec = app.timelapse?.recording();
    let travel = 0;
    for (let i = 1; i < pts.length; i++) {
      if (!rec) { app.tool.move([pt(pts[i])], ev); continue; }
      // long straight segments are walked in 40px steps (the same line), a picture at each
      const [x0, y0, p0 = 1] = pts[i - 1], [x1, y1, p1 = 1] = pts[i], n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 40));
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        app.tool.move([pt([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, p0 + (p1 - p0) * t])], ev);
        travel += Math.hypot(x1 - x0, y1 - y0) / n;
        if (travel >= 40 && (i < pts.length - 1 || k < n)) { travel = 0; app.tool.flush?.(); app.timelapse.live(); }
      }
    }
    app.tool.up(pt(pts.at(-1)), ev);
    doc().strokeClip = null;
  };
  const withOpts = (o = {}) => {
    if (o == null || typeof o !== 'object') fail(`options are an object such as { color: '#ff0000', size: 8 }, not ${JSON.stringify(o)}`);
    // checked before anything changes, so a bad value leaves the brush as it was
    const v = {};
    if (o.size != null) v.size = num('size', o.size, 1, 1000);
    for (const k of ['opacity', 'flow', 'smoothing']) if (o[k] != null) v[k] = unit(k, o[k]);
    if (o.color) v.color = hex(o.color);
    if (o.tool) api.setTool(o.tool);
    if (o.brush) api.setBrush(o.brush);
    if (v.color) app.setColor(v.color);
    // the pixel tools draw whole pixels at their own Pixel size (1–16), not the brush size
    if (v.size != null && (doc().pixelArt || ['pencil', 'pxshape'].includes(app.tool.id))) app.setOpt('pixelSize', Math.max(1, Math.min(16, Math.round(v.size))));
    for (const k of ['size', 'opacity', 'flow', 'smoothing']) if (v[k] != null) app.brush[k] = v[k];
    if (v.size != null || v.opacity != null || v.flow != null || v.smoothing != null) app.brushChanged();
  };

  const api = {
    version: API_VERSION,
    // a short guide and every call's name, for a console with no access to /llms.txt
    help: () => `PixelPaint API v${API_VERSION}. Full guide: https://pixelpaint.net/llms.txt. Coordinates are picture pixels (0, 0 = top-left); colours '#rrggbb'; every change is one step api.undo() reverses; bad arguments throw.
Calls: ${Object.keys(api).filter(k => typeof api[k] === 'function').join(', ')}.
Workspaces: api.notes (${Object.keys(api.notes ?? {}).filter(k => typeof api.notes[k] === 'function').join(', ')}), api.pyxl (${Object.keys(api.pyxl ?? {}).filter(k => typeof api.pyxl[k] === 'function').join(', ')}).`,

    // ---- reading
    state() {
      const d = doc(), b = app.brush;
      return {
        mode: app.mode,   // 'paint' (Draw: these calls) or 'notes' (notebooks: api.notes)
        name: d.name, width: d.w, height: d.h, pixelArt: !!d.pixelArt, background: d.bg,
        frame: d.frame, frames: d.frames.length,
        tool: app.tool.id, color: app.color.fg, secondColor: app.color.bg,
        brush: { name: b.name, size: b.size, opacity: b.opacity, flow: b.flow },
        // the pixel tools draw at their own size, not the brush's
        ...(d.pixelArt || ['pencil', 'pxshape'].includes(app.tool.id) ? { pixel: { size: app.opts.pixelSize ?? 1, perfect: !!app.opts.pixelPerfect, dither: !!app.opts.pixelDither } } : {}),
        playing: !!app.player?.playing,
        layers: d.layers.map((l, i) => ({ index: i, name: l.name, blend: BLEND_MODES.find(m => m[0] === l.blend)?.[1] ?? l.blend, opacity: l.opacity, visible: l.visible, locked: !!l.locked, active: l === d.active })),
        // symmetry and wrap mirror or repeat every stroke: setOption('symmetry', 'none') if you didn't ask for it
        symmetry: app.opts.symmetry ?? 'none', wrap: !!app.opts.wrap,
        selection: d.selection.active, selectionBounds: d.selection.active && d.selection.bounds ? { ...d.selection.bounds } : null, undo: d.history.done.at(-1)?.label ?? null, redo: d.history.undone.at(-1)?.label ?? null,
        recordingTimelapse: !!app.timelapse?.recording(),
        // a dialog waiting for an answer (its title): see dialog() / answer(); keys and menus wait for it too
        dialog: topDialog()?.querySelector('h3')?.textContent ?? null,
        tabs: app.docs.length,
      };
    },
    tools: () => TOOL_META.map(([id, label, key]) => ({ id, label, key })),
    // brush names, or with { detail: true } [{ name, category, size, opacity, flow }]
    brushes: ({ detail = false } = {}) => [...PRESETS, ...userBrushes()].map(p => (detail ? { name: p.name, category: p.cat ?? 'Mine', size: p.size, opacity: p.opacity ?? 1, flow: p.flow ?? 1 } : p.name)),
    blendModes: () => BLEND_MODES.map(m => m[1]),
    actions: () => actions.all().filter(a => a.label).map(a => ({ id: a.id, label: a.label, key: actions.key?.(a.id) ?? a.key ?? null, enabled: a.enabled?.() !== false, ...(a.checked ? { checked: !!a.checked() } : {}) })),
    // the picture as a PNG data URL; `scale` shrinks or enlarges it (pixel art stays crisp)
    snapshot({ scale = 1, maxSize, type = 'image/png', frame } = {}) {
      scale = num('scale', scale, 0, 64); if (!(scale > 0)) fail('scale must be above 0');
      if (maxSize != null && !(num('maxSize', maxSize, 0, 1e5) >= 1)) fail('maxSize must be 1 or more');
      const d = doc(), src = flatten(d, frameOf(frame));
      const k = maxSize ? Math.min(scale, maxSize / Math.max(d.w, d.h)) : scale;
      if (k === 1) return src.toDataURL(type);
      const c = makeCanvas(Math.max(1, Math.round(d.w * k)), Math.max(1, Math.round(d.h * k))), x = c.getContext('2d');
      x.imageSmoothingEnabled = !d.pixelArt; x.drawImage(src, 0, 0, c.width, c.height);
      return c.toDataURL(type);
    },
    exportBlob: (type = 'image/png') => toBlob(flatten(doc()), type),
    // the colour at a pixel, as the picture shows it
    // (pass { layer } for one layer's own pixels; outside the canvas reads as transparent)
    pixel(x, y, { frame, layer } = {}) {
      finite('pixel x, y', x, y);
      const d = (layer == null ? flatOf(frameOf(frame)) : layerCtx(layer, frame)).getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
      return { color: `#${[d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('')}`, alpha: d[3] / 255 };
    },
    // a block of pixels in one read: { x, y, width, height, data } with data [r, g, b, a, …] (0–255) row by row
    pixels(x = 0, y = 0, w = doc().w - x, h = doc().h - y, { frame, layer } = {}) {
      finite('pixels x, y, width, height', x, y, w, h);
      [x, y, w, h] = [x, y, w, h].map(Math.floor);
      if (w < 1 || h < 1 || w * h > 4e6) fail(`a block is 1 to 4,000,000 pixels, not ${w}×${h}`);
      const c = layer == null ? flatOf(frameOf(frame)) : layerCtx(layer, frame);
      return { x, y, width: w, height: h, data: Array.from(c.getImageData(x, y, w, h).data) };
    },

    // ---- documents
    // { replace: true } closes the current tab, so test runs don't pile up tabs
    newCanvas(width, height, { background = 'white', pixelArt = false, name, replace = false } = {}) {
      const w = Math.round(+width), h = Math.round(+height);   // rounded first: 0.4 would make a 0×0 canvas
      if (!(w >= 1 && h >= 1 && w <= 16384 && h <= 16384)) fail(`width and height must be 1–16384, not ${JSON.stringify(width)}×${JSON.stringify(height)}`);
      const bg = background === 'transparent' || background == null ? null : background === 'white' ? '#ffffff' : hex(background);
      const d = new Doc(w, h, { bg }), old = app.doc;
      d.pixelArt = !!pixelArt; if (name) d.name = String(name);
      app.setDoc(d);
      if (replace && old && old !== d) app.closeDoc(old);
      if (pixelArt) app.setTool('pencil');
      else if (['pencil', 'pxshape'].includes(app.tool.id)) app.setTool(app.tool.id === 'pxshape' ? 'shape' : 'brush');   // a painting canvas paints
      return done();
    },
    // Runs a menu command. One that asks something first (Image Size, most filters, New Canvas…) leaves
    // its dialog open: state().dialog names it; answer() fills it in and closes it, closeDialog() cancels.
    run(id) {
      const a = actions.get(id) ?? fail(`no action ${JSON.stringify(id)}; see api.actions()`);
      if (a.enabled?.() === false) fail(`${id} is not available right now (see enabled in api.actions())`);
      actions.run(id); return api.state();
    },

    // ---- dialogs
    // the open dialog: { title, fields: [{ label, type, value, min, max, options }], buttons }, or null
    dialog() {
      const m = topDialog();
      if (!m) return null;
      return { title: m.querySelector('h3')?.textContent ?? '',
        fields: fieldsOf(m).map(({ label, el }) => ({ label, type: el.tagName === 'SELECT' ? 'select' : el.type,
          value: el.type === 'checkbox' ? el.checked : el.type === 'range' || el.type === 'number' ? +el.value : el.value,
          ...(el.min !== '' && el.min != null ? { min: +el.min } : {}), ...(el.max !== '' && el.max != null ? { max: +el.max } : {}),
          ...(el.tagName === 'SELECT' ? { options: [...el.options].map(o => ({ value: o.value, label: o.textContent })) } : {}) })),
        buttons: [...m.querySelectorAll('.modal-foot button')].map(b => b.textContent) };
    },
    // fills the open dialog ({ label: value }: labels as dialog() lists them, or the start of one, any case)
    // and presses a button (its primary one by default). Resolves to state() once the command has run.
    async answer(values = {}, button) {
      const m = topDialog() ?? fail('no dialog is open; run() an action that asks something first'), fields = fieldsOf(m);
      for (const [k, v] of Object.entries(values)) {
        const key = k.toLowerCase(), f = fields.find(x => x.label.toLowerCase() === key) ?? fields.find(x => x.label.toLowerCase().startsWith(key))
          ?? fail(`the dialog has no field ${JSON.stringify(k)}; it has ${fields.map(x => JSON.stringify(x.label)).join(', ')}`);
        const el = f.el;
        if (el.type === 'checkbox') el.checked = !!v;
        else if (el.tagName === 'SELECT') {
          const o = [...el.options].find(o => o.value === String(v) || o.textContent.toLowerCase() === String(v).toLowerCase()) ?? fail(`${f.label} is one of ${[...el.options].map(o => JSON.stringify(o.value)).join(', ')}`);
          el.value = o.value;
        } else el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const bs = [...m.querySelectorAll('.modal-foot button')];
      const b = button == null ? m.querySelector('.modal-foot .primary') ?? bs.at(-1) : bs.find(x => x.textContent.toLowerCase() === String(button).toLowerCase()) ?? fail(`no button ${JSON.stringify(button)}; one of ${bs.map(x => JSON.stringify(x.textContent)).join(', ')}`);
      b.click();
      await tick(); await tick();
      return done();
    },
    // cancels the open dialog (as Escape does); nothing happens when none is open
    closeDialog() { const m = topDialog(); if (m) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return api.state(); },

    // ---- open drawings (tabs) and My Art (drawings kept in this browser)
    docs: () => app.docs.map((d, i) => ({ index: i, name: d.name || 'Untitled', width: d.w, height: d.h, pixelArt: !!d.pixelArt, frames: d.frames.length, active: d === app.doc, saved: !!d.libId })),
    // switch to an open drawing, by index or name
    useDoc(which) { app.setDoc(docOf(which)); return done(); },
    // close an open drawing (the current one when none is given); the last one becomes a blank canvas
    closeDoc(which) { app.closeDoc(which == null ? app.doc : docOf(which), () => Object.assign(new Doc(1920, 1080), { fresh: true })); return done(); },
    // keeps the current drawing in My Art under a name (again: updates it); resolves to its id
    saveToLibrary: name => project.library.save(name == null ? app.doc.name : String(name)),
    // what My Art holds, newest first: [{ id, name, width, height, date }]
    library: async () => (await project.library.list()).map(it => ({ id: it.id, name: it.name, width: it.w, height: it.h, date: new Date(it.date).toISOString(), ...(it.fav ? { favorite: true } : {}) })),
    // opens a drawing from My Art (by id or name) as a tab, or goes to it if it is open
    async openFromLibrary(which) {
      const all = await project.library.list(), it = all.find(x => x.id === which) ?? all.find(x => x.name === which) ?? fail(`My Art has no ${JSON.stringify(which)}; see api.library()`);
      await project.library.open(it.id); return done();
    },
    undo: () => { actions.run('edit.undo'); return done(); },
    redo: () => { actions.run('edit.redo'); return done(); },

    // ---- tools, colour, brush
    setTool(id) {   // an id, or its label in any case ('Eyedropper' → picker)
      const key = app.tools[id] ? id : TOOL_META.find(([, label]) => label.toLowerCase() === String(id).toLowerCase())?.[0];
      if (!key || !app.tools[key]) fail(`no tool ${JSON.stringify(id)}; one of ${TOOL_META.map(t => t[0]).join(', ')}`);
      app.setTool(key); return api.state();
    },
    setColor(c, which = 'fg') {
      if (!['fg', 'bg', 'second'].includes(which)) fail(`which colour is 'fg' or 'bg' (also 'second'), not ${JSON.stringify(which)}`);
      app.setColor(hex(c), which === 'fg' ? 'fg' : 'bg'); return api.state();
    },
    setBrush(nameOrProps) {
      if (typeof nameOrProps !== 'string' && (nameOrProps == null || typeof nameOrProps !== 'object')) fail(`setBrush takes a brush name (see api.brushes()) or { size, opacity, flow, smoothing }, not ${JSON.stringify(nameOrProps)}`);
      if (typeof nameOrProps === 'string') {
        const p = [...PRESETS, ...userBrushes()].find(b => b.name.toLowerCase() === nameOrProps.toLowerCase()) ?? fail(`no brush ${JSON.stringify(nameOrProps)}; see api.brushes()`);
        applyPreset(app, p);
      } else withOpts(nameOrProps);
      return api.state();
    },
    // tool options: see options() for each key's value and what it takes. A key the app keeps
    // but this list doesn't describe is accepted when the value has the same type as the current one.
    setOption(key, value) {
      if (typeof key !== 'string') fail(`setOption(key, value) takes an option name; one of ${Object.keys(OPTIONS).join(', ')}`);
      const o = OPTIONS[key], cur = app.opts[key];
      if (!o) {
        if (!(key in app.opts)) fail(`no option ${JSON.stringify(key)}; one of ${Object.keys(OPTIONS).join(', ')}`);
        if (typeof value !== typeof cur) fail(`option ${key} takes a ${typeof cur}, not ${JSON.stringify(value)}`);
      } else if (o.type === 'boolean') { if (typeof value !== 'boolean') fail(`option ${key} takes true or false, not ${JSON.stringify(value)}`); }
      else if (o.type === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < o.min || value > o.max) fail(`option ${key} takes a number ${o.min}–${o.max}, not ${JSON.stringify(value)}`);
        if (INTEGER.has(key)) value = Math.round(value);
      } else {
        const c = o.choices.find(([v, l]) => v === value || String(l).toLowerCase() === String(value).toLowerCase());
        if (!c) fail(`option ${key} is one of ${o.choices.map(([v]) => JSON.stringify(v)).join(', ')}, not ${JSON.stringify(value)}`);
        value = c[0];
      }
      app.setOpt(key, value);
      if (key === 'fontSize') app.setOpt('fontSizeSet', true);
      return api.state();
    },
    // every tool option: { key: { value, type, choices | min/max } }
    options: () => Object.fromEntries(Object.entries(OPTIONS).map(([k, o]) => [k, { value: app.opts[k] ?? null, ...o, ...(o.choices ? { choices: o.choices.map(([v, l]) => ({ value: v, label: l })) } : {}) }])),

    // ---- drawing
    // points: [[x, y], …] or [[x, y, pressure 0–1], …]; options: { tool, brush, color, size, opacity, flow }
    stroke(points, o = {}) {
      withOpts(o);
      if (!o.tool && !['brush', 'eraser', 'smudge', 'pencil'].includes(app.tool.id)) app.setTool(doc().pixelArt ? 'pencil' : 'brush');
      else if (!o.tool && app.tool.id === 'pencil' && !doc().pixelArt) app.setTool('brush');   // a painting canvas paints (ask for { tool: 'pencil' } for hard pixels)
      const pts = pointsOf(points);
      if (PAINTS.has(app.tool.id)) paintable();
      gesture(pts);
      return done();
    },
    // a tap with any tool (fill bucket, eyedropper…; for text use text()). With the fill bucket or magic
    // wand it returns a Promise of state() (await it): they work in the background.
    click(x, y, o = {}) {
      finite('click x, y', x, y); withOpts(o);
      if (app.tool.id === 'fill') inside(x, y);
      return use([[x, y]]);
    },
    // a drag with any tool (a shape, a selection, a transform move: then run('tool.commit')…)
    drag(x0, y0, x1, y1, o = {}) {
      finite('drag x0, y0, x1, y1', x0, y0, x1, y1); withOpts(o);
      return use([[x0, y0], [(x0 + x1) / 2, (y0 + y1) / 2], [x1, y1]]);
    },
    // a shape drawn straight onto the active layer, from corner (x0, y0) to (x1, y1) (a line: end to end).
    // kind: rect, ellipse, line, bubble (speech) or thought; stroke / fill: '#rrggbb' or null. The stroke
    // is the current colour unless only a fill is given. Leaves the colours and tool options as they were.
    shape(kind, x0, y0, x1, y1, { stroke, fill, width } = {}) {
      const k = SHAPES.find(([v, l]) => v === kind || l.toLowerCase() === String(kind).toLowerCase())?.[0];
      if (!k || k === 'panel') fail(`shape is one of ${SHAPES.filter(([v]) => v !== 'panel').map(([v]) => v).join(', ')}, not ${JSON.stringify(kind)}`);
      finite('shape x0, y0, x1, y1', x0, y0, x1, y1);
      const comic = k === 'bubble' || k === 'thought';
      const sc = stroke === undefined ? (fill && !comic ? null : app.color.fg) : stroke && hex(stroke);
      const fc = k === 'line' ? null : fill === undefined ? (comic ? '#ffffff' : null) : fill && hex(fill);
      if (!sc && !fc) fail('a shape needs a stroke or a fill colour');
      const lw = num('width', width ?? app.opts.shapeWidth ?? 4, 1, 500), l = paintable(), d = doc();
      const t = makeCanvas(d.w, d.h), c = t.getContext('2d'), path = shapePath(k, { x: x0, y: y0 }, { x: x1, y: y1 });
      c.lineJoin = c.lineCap = 'round'; c.lineWidth = lw;
      if (fc) { c.fillStyle = fc; c.fill(path); }
      if (sc) { c.strokeStyle = sc; c.stroke(path); }
      if (d.selection.active) { c.globalCompositeOperation = 'destination-in'; c.drawImage(d.selection.mask, 0, 0); }
      // the undo box, as the Shape tool's: puffs bulge past the corners, a bubble's tail hangs below
      const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0), pad = lw + 8, ex = w * 0.15, ey = h * 0.15;
      d.editPixels('Shape', l, { x: Math.floor(x - pad - ex), y: Math.floor(y - pad - ey), w: Math.ceil(w + (pad + ex) * 2) + 1, h: Math.ceil(h * 1.55 + pad * 2) + 1 }, (ctx, b) => {
        ctx.save(); ctx.beginPath(); ctx.rect(b.x, b.y, b.w, b.h); ctx.clip();
        ctx.globalCompositeOperation = l.alphaLock ? 'source-atop' : 'source-over';
        ctx.drawImage(t, 0, 0); ctx.restore();
      });
      return done();
    },
    // an image (a data: or https URL, or a Blob) as a new layer. Placed at { x, y } and sized { width, height }
    // (one of them keeps its shape), else centred and shrunk to fit. Resolves to state() (await it).
    async importImage(src, { name = 'Imported', x, y, width, height } = {}) {
      const blob = src instanceof Blob ? src : typeof src === 'string' ? await fetch(src).then(r => (r.ok ? r.blob() : fail(`could not load the image (${r.status})`)), e => fail(`could not load the image: ${e.message}`)) : fail('importImage takes a data URL, an image URL or a Blob');
      const img = await createImageBitmap(blob).catch(() => fail('that is not an image PixelPaint can read (PNG, JPEG, GIF, WebP…)'));
      const d = doc(), [px, py, pw, ph] = [x ?? 0, y ?? 0, width ?? 1, height ?? 1];
      finite('importImage x, y, width, height', px, py, pw, ph);
      let w = width ?? (height ? img.width * height / img.height : img.width), h = height ?? (width ? img.height * width / img.width : img.height);
      if (x == null && y == null && width == null && height == null) { const k = Math.min(1, d.w / w, d.h / h); w *= k; h *= k; }
      if (!(w > 0 && h > 0)) fail('width and height must be above 0');
      const l = d.addLayer(String(name).replace(/\.\w+$/, ''));
      l.ctx.imageSmoothingEnabled = !d.pixelArt;   // pixel canvases keep hard pixels
      l.ctx.drawImage(img, x ?? (d.w - w) / 2, y ?? (d.h - h) / 2, w, h);
      img.close(); d.touch(l); bus.emit('layers');
      return done();
    },
    // text on a new layer, its top-left at (x, y); \n starts a new line. font: Pixel, Sans, Serif, Mono or Comic.
    // Returns a Promise (await it): the font may have to load first.
    text(x, y, string, { font, size, bold, color } = {}) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) fail('text needs a finite x and y');
      const str = String(string ?? '').replace(/\s+$/, '');
      if (!str) fail('text needs some text');
      if (font != null) api.setOption('font', font);
      if (size != null) api.setOption('fontSize', size);
      if (bold != null) api.setOption('bold', !!bold);
      if (color) app.setColor(hex(color));
      app.tool.interrupt?.();
      // the web font may still be loading: wait for it, so the text isn't set in a fallback face
      const t = app.tools.text, ready = document.fonts?.load(t.font(), str).catch(() => {}) ?? Promise.resolve();
      return ready.then(() => { t.write({ x, y }, str); return done(); });
    },
    fill(x, y, { color, tolerance, contiguous } = {}) {
      finite('fill x, y', x, y); inside(x, y); paintable();
      if (color) app.setColor(hex(color));
      if (tolerance != null) api.setOption('tolerance', tolerance);
      if (contiguous != null) api.setOption('contiguous', !!contiguous);
      app.setTool('fill'); app.tools.fill.pending = null; gesture([[x, y]]);
      return Promise.resolve(app.tools.fill.pending).then(done);
    },

    // ---- selections (mode: 'replace' | 'add' | 'subtract')
    selectRect(x, y, w, h, mode = 'replace') { finite('selectRect x, y, w, h', x, y, w, h); modeOf(mode); doc().selection.apply('Rectangle Select', modeOf(mode), c => c.fillRect(x, y, w, h)); return done(); },
    selectEllipse(cx, cy, rx, ry, mode = 'replace') { finite('selectEllipse cx, cy, rx, ry', cx, cy, rx, ry); modeOf(mode); rx = Math.abs(rx); ry = Math.abs(ry); doc().selection.apply('Ellipse Select', modeOf(mode), c => { c.beginPath(); c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); c.fill(); }); return done(); },
    selectPolygon(points, mode = 'replace') { points = pointsOf(points, 3); modeOf(mode); doc().selection.apply('Lasso', modeOf(mode), c => { c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.closePath(); c.fill(); }); return done(); },
    selectAll: () => { actions.run('sel.all'); return done(); },
    deselect: () => { actions.run('sel.none'); return done(); },
    // fills the selection (or the whole layer) with a colour; clearSelection erases it
    fillSelection(color) { const c = color && hex(color); paintable(); if (c) app.setColor(c); actions.run('edit.fill'); return done(); },
    clearSelection: () => { paintable(); actions.run('edit.clear'); return done(); },

    // ---- layers
    addLayer(name, { blend, opacity, visible } = {}) {
      const props = layerProps({ blend, opacity, visible });   // checked first, then set on this new layer: one undo step
      Object.assign(doc().addLayer(name == null ? undefined : String(name)), props);
      doc().changed(); return done();
    },
    // pick the layer to draw on (by name or index) and optionally change it
    setLayer(which, { name, blend, opacity, visible, locked } = {}) {
      const l = layerOf(which), props = layerProps({ name, blend, opacity, visible, locked });
      doc().setActive(l);
      if (Object.keys(props).length) doc().editProps('Layer Properties', l, props);
      bus.emit('layers'); return done();
    },
    deleteLayer(which) {
      const l = layerOf(which), p = doc().parentOf(l);
      if (p === doc().root && p.children.length === 1) fail('a picture keeps at least one layer: clearSelection() or run(\'edit.clearCanvas\') to empty it');
      doc().setActive(l); actions.run('layer.del'); return done(); },

    // ---- animation: frames are 0-based; each layer has a drawing (cel) per frame, and a frame a
    // layer has no drawing in holds (shows) the one before. Every change is one undo step.
    frames() {
      const d = doc();
      return { frame: d.frame, playing: !!app.player.playing, frames: d.frames.map((f, i) => ({ index: i, duration: f.duration })),
        tags: d.tags.map((t, i) => ({ index: i, name: t.name, from: t.from, to: t.to, direction: t.dir })) };
    },
    // go to a frame: what strokes, fills and pixel() then work on
    setFrame(f) { app.player.stop(); doc().setFrame(frameOf(f)); return done(); },
    // a new frame after the current one (empty on the active layer, the rest held), or a copy of it; it becomes current
    addFrame({ duplicate = false } = {}) { actions.run(duplicate ? 'anim.dupFrame' : 'anim.newFrame'); return done(); },   // (opens the timeline, as the menu does)
    deleteFrame(f) { const i = frameOf(f); if (doc().frames.length < 2) fail('an animation keeps at least one frame'); app.player.stop(); doc().deleteFrame(i); return done(); },
    moveFrame(from, to) { const a = frameOf(from), b = frameOf(to); app.player.stop(); doc().moveFrame(a, b); return done(); },
    // how long a frame shows, 10–10000 ms: the current one, { frame }, or { all: true }
    setDuration(ms, { all = false, frame } = {}) {
      if (!Number.isFinite(ms) || ms < 10 || ms > 10000) fail(`a duration is 10–10000 ms, not ${JSON.stringify(ms)}`);
      if (frame != null) doc().setFrame(frameOf(frame));
      doc().setDuration(Math.round(ms), !!all); return done();
    },
    // a named range of frames (from..to inclusive) to loop or export; direction: forward, reverse or pingpong
    addTag(from, to, { name, direction, color } = {}) {
      const a = frameOf(from), b = frameOf(to), props = {};
      if (name != null) props.name = String(name);
      if (direction != null) props.dir = dirOf(direction);
      if (color != null) props.color = hex(color);
      doc().addTag(Math.min(a, b), Math.max(a, b), props); return done();
    },
    deleteTag(t) { const i = tagOf(t); if (app.player.tag === i) app.player.tag = -1; else if (app.player.tag > i) app.player.tag--; doc().removeTag(i); return done(); },
    // plays in the page (all frames, or looping one tag); stop() ends it
    play({ tag } = {}) { app.player.stop(); app.player.tag = tag == null ? -1 : tagOf(tag); app.player.play(); return api.state(); },
    stop() { app.player.stop(); return api.state(); },
    // the animation as a file, no dialog: format 'gif', 'sheet' (PNG + Aseprite JSON, zipped), 'seq' (PNGs, zipped)
    // or 'video' (real time); frames: { tag } (name or index) or { from, to }, else all. Resolves to a Blob;
    // { download: true } also saves it.
    async exportAnimation({ format = 'gif', scale = 1, tag, from, to, layout = 'horizontal', loops = 1, download: save = false } = {}) {
      if (!['gif', 'sheet', 'seq', 'png-seq', 'video'].includes(format)) fail(`format is 'gif', 'sheet', 'seq' or 'video', not ${JSON.stringify(format)}`);
      if (!['horizontal', 'vertical', 'grid'].includes(layout)) fail(`layout is 'horizontal', 'vertical' or 'grid', not ${JSON.stringify(layout)}`);
      if (!(+scale > 0 && +scale <= 16)) fail(`scale is a number above 0 and up to 16, not ${JSON.stringify(scale)}`);
      const r = await exportAnimation(doc(), { format, scale: +scale, tag: tag == null ? -1 : tagOf(tag), from: from == null ? undefined : frameOf(from), to: to == null ? undefined : frameOf(to), layout, loops });
      if (save) download(r.blob, r.file);
      return r.blob;
    },
  };
  const docOf = w => (typeof w === 'number' ? app.docs[w] : app.docs.find(d => (d.name || 'Untitled') === w)) ?? fail(`no open drawing ${JSON.stringify(w)}; see api.docs()`);
  // a click or drag through the active tool; the bucket and wand finish in the background, so those return a Promise
  const use = pts => {
    const t = app.tool, later = t.id === 'fill' || t.id === 'wand';
    if (PAINTS.has(t.id)) paintable();
    if (later) t.pending = null;
    gesture(pts);
    return later && t.pending ? Promise.resolve(t.pending).then(done) : done();
  };
  const layerProps = ({ name, blend, opacity, visible, locked }) => {
    const props = {};
    if (name != null) props.name = String(name);
    if (blend != null) props.blend = blendOf(blend);
    if (opacity != null) props.opacity = unit('opacity', opacity);
    if (visible != null) props.visible = !!visible;
    if (locked != null) props.locked = !!locked;
    return props;
  };
  const modeOf = m => (m === 'add' ? 'add' : m === 'subtract' || m === 'sub' ? 'sub' : m === 'replace' ? 'replace' : fail(`selection mode is 'replace', 'add' or 'subtract'`));
  return api;
}
