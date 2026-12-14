import { bus } from './core/bus.js';
import { local } from './core/storage.js';
import { rgbToHex } from './core/color.js';
import { Viewport } from './engine/viewport.js';
import { symmetryFns } from './engine/symmetry.js';
import { preset } from './engine/presets.js';
import { createTools } from './tools/index.js';
import { CanvasInput } from './input/pointer.js';
import { haptics } from './input/haptics.js';
import { assistOverlay } from './tools/assist.js';
import { gridOverlay } from './tools/grid.js';
import { selectionOverlay } from './tools/select.js';
import { Player } from './engine/animation.js';
import { prewarm } from './engine/compositor.js';

// Application state + controller. UI modules read from it and call its methods; the engine
// never touches the DOM outside the view canvas.
export class App {
  constructor(canvas) {
    this.docs = [];   // the open drawings (tabs)
    this.color = local.get('pp.color', { fg: '#1b1d23', bg: '#ffffff' });
    this.opts = {
      selMode: 'replace', tolerance: 24, fillGap: 3, contiguous: true, sampleAll: true, transformMode: 'free', uniform: true,
      symmetry: 'none', radial: 6, wrap: false, grid: false, gridSize: 16, pixelGrid: true, pixelSize: 1, pixelPerfect: true, pixelErase: false, pixelFill: false, pixelDither: false, onion: false, onionPrev: 1, onionNext: 1, onionAlpha: 0.5, playDir: 'forward', snapAssist: false, showAssist: true, assistKind: 'ruler',
      shape: 'rect', shapeWidth: 4, shapeFill: false, shapeStroke: true, font: "'Pixelify Sans'", fontSize: 48, bold: false,
      ...local.get('pp.opts', {}),
    };
    this.brushes = { brush: preset('Round'), eraser: preset('Soft Eraser'), smudge: preset('Smudge'), ...local.get('pp.brushes', {}) };
    this.settings = { haptics: true, fingerDraw: true, ...local.get('pp.settings', {}) };
    haptics.enabled = this.settings.haptics;
    this.profile = {};
    this.keys = {};
    this.mode = 'paint';
    this.view = new Viewport(canvas);
    this.tools = createTools(this);
    this.tool = this.tools.brush;
    this.input = new CanvasInput(this, canvas);
    this.view.busy = () => this.input.active != null || this.input.pointers.size > 0;   // the viewport waits to shrink its canvas
    this.tool.activate();
    this.view.overlays.add(gridOverlay(this));
    this.view.overlays.add(assistOverlay(this));
    this.view.overlays.add(selectionOverlay(this));
    bus.on('selection', () => this.view.redraw());
    this.view.wrap = this.opts.wrap;
    this.player = new Player(this);
    this.syncOnion();
    bus.on('play', on => { this.view.onion = on ? null : this.onionCfg(); });
    bus.on('brush', () => local.set('pp.brushes', this.brushes));
  }

  // Every open drawing is a tab (this.docs). Opening or making one adds a tab next to the current one,
  // except over the untouched canvas the app starts with, which it replaces. Each keeps its own view.
  setDoc(doc) {
    this.tool.interrupt?.();
    this.player?.stop();
    if (this.player) this.player.tag = -1;
    const cur = this.doc, at = this.docs.indexOf(cur);
    if (cur && cur !== doc) {
      const v = this.view;
      cur.viewState = { zoom: v.zoom, rot: v.rot, x: v.x, y: v.y, flip: v.flip, flipV: v.flipV };
      bus.emit('docLeave', cur);
    }
    if (!this.docs.includes(doc)) {
      const untouched = cur?.fresh && !cur.history.done.length && !cur.history.undone.length;
      if (at >= 0 && untouched) this.docs[at] = doc; else this.docs.splice(at + 1, 0, doc);
    }
    this.doc = doc;
    if (this.settings.historyMB) doc.history.maxBytes = this.settings.historyMB * 2 ** 20;
    this.view.setDoc(doc);
    if (doc.viewState) { Object.assign(this.view, doc.viewState); this.view.changed(); }
    bus.emit('doc', doc);
    bus.emit('layers');
    bus.emit('selection');
    bus.emit('history', doc.history);
    bus.emit('tabs', this.docs);
    const warm = () => prewarm(doc.w, doc.h);   // stroke scratch canvases, off the critical path
    window.requestIdleCallback ? requestIdleCallback(warm, { timeout: 2000 }) : setTimeout(warm, 500);
  }

  // Closes a tab (its work was kept in My Art when it was last left or saved); the last one left
  // becomes a fresh blank canvas.
  closeDoc(doc = this.doc, blank) {
    const i = this.docs.indexOf(doc);
    if (i < 0) return;
    bus.emit('docLeave', doc);
    this.docs.splice(i, 1);
    if (doc !== this.doc) return bus.emit('tabs', this.docs);
    const next = this.docs[Math.min(i, this.docs.length - 1)] ?? blank();
    this.doc = null;
    this.setDoc(next);
  }

  setTool(id) {
    if (this.tool.id === id || !this.tools[id]) return;
    if (id === 'picker') this.pickReturn = this.tool.id;
    this.lastTool = this.tool.id;   // e.g. where clicking away from a transform goes back to
    this.tool.deactivate?.();
    this.tool = this.tools[id];
    this.tool.activate?.();
    haptics.pulse(12);
    bus.emit('tool', this.tool);
    this.view.redraw();
  }

  // The brush settings the UI edits: the current paint tool's, else the main brush.
  get brush() { return this.brushes[this.tool.id] ?? this.brushes.brush; }
  brushChanged() { bus.emit('brush', this.brush); this.view.redraw(); }

  setColor(hex, which = 'fg') {
    if (this.color[which] === hex) return;
    this.color[which] = hex;
    local.set('pp.color', this.color);
    bus.emit('color', this.color);
  }
  swapColors() { const { fg, bg } = this.color; this.setColor(bg, 'fg'); this.setColor(fg, 'bg'); }

  setOpt(k, v) {
    this.opts[k] = v;
    local.set('pp.opts', this.opts);
    if (k === 'wrap') this.view.setWrap(v);
    if (k.startsWith('onion')) this.syncOnion();
    bus.emit('opts', this.opts);
    this.view.redraw();
  }
  onionCfg() { const o = this.opts; return o.onion ? { prev: o.onionPrev, next: o.onionNext, alpha: o.onionAlpha } : null; }
  syncOnion() { this.view.onion = this.onionCfg(); this.view.redraw(); }
  setSetting(k, v) { this.settings[k] = v; local.set('pp.settings', this.settings); haptics.enabled = this.settings.haptics; }
  // Simple (default) or Advanced: advanced-only controls carry .adv-only and show with body[data-advanced].
  setAdvanced(on) { this.setSetting('advanced', !!on); document.body.toggleAttribute('data-advanced', !!on); bus.emit('opts'); }

  symmetry() { return symmetryFns(this.opts.symmetry, this.doc.w / 2, this.doc.h / 2, this.opts.radial); }

  // The one pixel is copied to a small canvas kept for reading back, so a pick drag doesn't read the big one.
  pickColor(x, y) {
    if (x < 0 || y < 0 || x >= this.doc.w || y >= this.doc.h) return;
    this.view.compose();
    const px = this.pickPx ??= (c => c.getContext('2d', { willReadFrequently: true }))(Object.assign(document.createElement('canvas'), { width: 1, height: 1 }));
    px.clearRect(0, 0, 1, 1); px.drawImage(this.view.comp, x | 0, y | 0, 1, 1, 0, 0, 1, 1);
    const d = px.getImageData(0, 0, 1, 1).data;
    if (d[3]) this.setColor(rgbToHex(d[0], d[1], d[2]));
  }

  // Undo with a stroke or transform still in hand only drops that (pending() = uncommitted work; the bucket and wand keep a Promise there instead).
  undo() { if (typeof this.tool.pending === 'function' && this.tool.pending()) return this.tool.interrupt?.(); this.tool.interrupt?.(); if (this.doc.history.undo()) haptics.pulse(10); }
  redo() { this.tool.interrupt?.(); if (this.doc.history.redo()) haptics.pulse(10); }

  toast(msg, action) { bus.emit('toast', action ? { msg, action } : msg); }
}
