import { toolCursor } from '../ui/cursors.js';
import { TAU, Rect } from '../core/util.js';
import { regionMask, sampleSource, getFillWorker, floodInWorker } from './misc.js';

const modeOf = (app, e) => (e.shiftKey ? 'add' : e.altKey ? 'sub' : app.opts.selMode);

class DragSelect {
  constructor(app, id) { Object.assign(this, { app, id, cursor: toolCursor(id) }); }
  down(p, e) { this.mode = modeOf(this.app, e); this.start(p); this.app.view.overlays.add(this); return true; }
  move(pts) { pts.forEach(p => this.add(p)); this.app.view.redraw(); }
  up() {
    const { doc, view } = this.app;
    view.overlays.delete(this);
    if (this.tiny()) { if (this.mode === 'replace') doc.selection.none(); }
    else doc.selection.apply(this.label, this.mode, c => { c.beginPath(); this.shape(c); c.fill(); });
    view.redraw();
  }
  cancel() { this.app.view.overlays.delete(this); }
  draw(ctx, view) { const p = new Path2D(); this.shape(p); view.strokeDoc(ctx, p); }
}

export class MarqueeTool extends DragSelect {
  constructor(app, id, ellipse) { super(app, id); this.ellipse = ellipse; this.label = ellipse ? 'Ellipse Select' : 'Rectangle Select'; }
  start(p) { this.a = this.b = p; }
  add(p) { this.b = p; }
  rect() {
    const { a, b } = this, x = Math.round(Math.min(a.x, b.x)), y = Math.round(Math.min(a.y, b.y));
    return { x, y, w: Math.round(Math.max(a.x, b.x)) - x, h: Math.round(Math.max(a.y, b.y)) - y };
  }
  tiny() { const r = this.rect(); return r.w < 2 && r.h < 2; }
  shape(c) {
    const r = this.rect();
    if (this.ellipse) c.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, TAU);
    else c.rect(r.x, r.y, r.w, r.h);
  }
}

export class LassoTool extends DragSelect {
  constructor(app) { super(app, 'lasso'); this.label = 'Lasso Select'; }
  start(p) { this.pts = [p]; }
  add(p) { const l = this.pts.at(-1); if (Math.hypot(p.x - l.x, p.y - l.y) > 0.75) this.pts.push(p); }
  tiny() { return this.pts.length < 3; }
  shape(c) { this.pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.closePath(); }
}

export class WandTool {
  constructor(app) { Object.assign(this, { app, id: 'wand', cursor: toolCursor('wand') }); }
  down(p, e) {
    const { app } = this, { doc } = app, mode = modeOf(app, e), x = Math.floor(p.x), y = Math.floor(p.y), worker = getFillWorker();
    if (!worker) { const m = regionMask(app, p); if (m) doc.selection.apply('Magic Wand', mode, c => c.drawImage(m, 0, 0)); return false; }
    if (x < 0 || y < 0 || x >= doc.w || y >= doc.h) return false;
    // flooded in the fill worker, so a big canvas doesn't freeze while every pixel is read back
    // kept so scripts (the API) can wait for the selection to land, as with the fill bucket
    this.pending = createImageBitmap(sampleSource(app)).then(src => floodInWorker(worker, { w: doc.w, h: doc.h, x, y, rgba: 0xffffffff, tolerance: app.opts.tolerance, contiguous: app.opts.contiguous, wand: true, src }, [src])).then(r => {
      if (r.error || !r.fill || app.doc !== doc) { r.fill?.bmp.close(); if (r.error) console.warn('wand failed', r.error); return; }
      doc.selection.apply('Magic Wand', mode, c => c.drawImage(r.fill.bmp, r.fill.bounds.x, r.fill.bounds.y));
      r.fill.bmp.close();
    });
    return false;
  }
}

// Marching ants around the current selection (animated only while one exists, and never in
// Paper theme, where a still outline suits e-ink screens). Each step repaints just the ants.
export function selectionOverlay(app) {
  let dash = 0, timer = 0;
  const o = {
    bounds(view) {
      const b = app.doc?.selection?.active && app.doc.selection.bounds;
      if (!b) return null;
      const pts = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(([x, y]) => view.toScreen(x, y));
      return Rect.fromPoints(pts, 2);
    },
    draw(ctx, view) {
      const sel = app.doc?.selection, still = app.settings.theme === 'paper';
      if (!sel?.active || still) { clearInterval(timer); timer = 0; }
      if (!sel?.active) return;
      if (!still) timer ||= setInterval(() => { dash = (dash + 1) % 8; view.redrawOverlays(o); }, 120);
      view.strokeDoc(ctx, sel.path, dash);
    },
  };
  return o;
}
