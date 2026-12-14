import { h, icon, iconBtn, keepOnScreen } from './dom.js';
import { actions } from '../core/actions.js';
import { bus } from '../core/bus.js';

export const menuItem = (id, after) => {
  const a = actions.get(id);
  if (id === '-' || !a) return h('hr');
  const on = a.checked?.();
  // a checked item shows its tick in the icon column, so its shortcut stays readable
  return h('button.menu-item', { type: 'button', className: on ? 'checked' : '', disabled: a.enabled?.() === false, onclick: () => { after?.(); actions.run(id); } },
    on ? icon('check') : a.icon ? icon(a.icon) : h('span.ic'), h('span.mi-label', {}, a.label), h('span.kbd', {}, actions.key(id)));
};

let current = null;
export const closeMenus = () => { current?.remove(); current = null; document.querySelectorAll('.menu.open').forEach(m => m.classList.remove('open')); };

// Floating action list anchored under `anchor` (menubar dropdowns and small popup menus).
export function popMenu(anchor, ids) {
  closeMenus();
  const r = anchor.getBoundingClientRect();
  current = h('div.menu-drop', { style: { left: `${Math.min(r.left, innerWidth - 270)}px`, top: `${r.bottom + 2}px` } },
    (typeof ids === 'function' ? ids() : ids).map(id => menuItem(id, closeMenus)));
  document.body.append(current);
  keepOnScreen(current, 8, r.bottom + 2);
  return current;
}

// The same rainbow wordmark the Pixel editor uses: handle blues for "Pixel", bristle rainbow for "Paint".
export const wordmark = () => h('div.brand', { 'aria-label': 'PixelPaint' },
  [...'Pixel'].map(c => h('em', {}, c)), h('b', {}, [...'Paint'].map(c => h('i', {}, c))));

export function menubar(el, menus, right) {
  const open = (m, btn) => { popMenu(btn, m.items); m.classList.add('open'); };
  // Phones: one button lists the menus; picking one shows its items in the same spot, under a
  // "‹ Menus" row that goes back to the list. Like every bar's menu button (Notes, Focus) it's the
  // last one, after undo / redo.
  const sub = (ic, label, kbd, onclick) => h('button.menu-item.menu-sub', { type: 'button', onclick }, icon(ic), h('span.mi-label', {}, label), h('span.kbd', {}, kbd));
  const list = () => popMenu(burger, []).append(...menus.map(([title, ic, items]) => sub(ic, title, '›', () =>
    popMenu(burger, items).prepend(sub('chevronLeft', 'Menus', '', list), h('hr')))));
  const burger = h('button.ibtn.menu-burger', { type: 'button', 'aria-label': 'Menu', onclick: list }, icon('menu'));
  const nav = h('nav.menus', {}, menus.map(([title, ic, items]) => {
      const m = h('div.menu');
      m.items = items;
      const btn = h('button.menu-title', {
        type: 'button', 'aria-label': title,
        onclick: () => (m.classList.contains('open') ? closeMenus() : open(m, btn)),
        onpointerenter: () => document.querySelector('.menu.open') && !m.classList.contains('open') && open(m, btn),
      }, icon(ic), h('span', {}, title));
      m.append(btn);
      return m;
    }));
  el.append(
    wordmark(), nav,
    h('div.spacer'), right,
    h('div.group', {},
      iconBtn('undo', 'Undo', () => actions.run('edit.undo'), { 'data-action': 'edit.undo' }),
      iconBtn('redo', 'Redo', () => actions.run('edit.redo'), { 'data-action': 'edit.redo' })),
    burger);
  // Menus never get cut off: labels drop to icons when space runs short, then fold into the burger;
  // if the bar still runs off the side (a narrow phone), the wordmark and the theme / focus buttons
  // (both also in View) give way, so the page never scrolls sideways.
  // A hidden nav (Notes hides the menus) measures 0 wide and would wrongly undo the fold, so it's
  // skipped, and the fit is redone when the mode changes (the bar may keep its size, so no resize fires).
  const fit = () => {
    const over = () => nav.scrollWidth > nav.clientWidth + 1, was = el.className;
    el.classList.remove('menus-icons', 'menus-burger', 'menus-tight');
    if (!nav.offsetParent) { el.className = was; return; }
    if (over()) el.classList.add('menus-icons');
    if (over()) el.classList.add('menus-burger');
    if (el.scrollWidth > el.clientWidth + 1) el.classList.add('menus-tight');
  };
  const ro = new ResizeObserver(fit);
  ro.observe(el); ro.observe(right);   // the right-hand buttons change with the mode and theme
  bus.on('mode', () => requestAnimationFrame(fit));
  addEventListener('pointerdown', e => !e.target.closest('.menu, .menu-drop') && closeMenus());
  addEventListener('keydown', e => e.key === 'Escape' && closeMenus());
}
