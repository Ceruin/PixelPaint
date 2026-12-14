import { h, icon, iconBtn } from './dom.js';
import { actions } from '../core/actions.js';

// Two workspaces: Draw (painting and pixel art — pixel tools, sprite sheets and frames live there) and
// Notes. Focus (full screen, what Zen used to be) and the theme (Dark / Light / E-ink) are toggles.
// Sprite Studio, the old separate pixel editor, is part of Draw now (the Pixel Art workspace).
export const MODES = [['paint', 'Draw', 'brush', 'Alt+1'], ['notes', 'Notes', 'note', 'Alt+2']];
export const THEMES = [['dark', 'Dark', 'moon'], ['light', 'Light', 'sun'], ['paper', 'E-ink', 'paper']];
// Old saved modes → workspace + toggle.
export const LEGACY = { zen: { mode: 'paint', focus: true }, paper: { mode: 'paint', theme: 'paper' } };

// The Draw | Notes tabs on their own (Notes shows them in its notebook bar too).
export const modeTabs = current => h('div.mode-switch', { role: 'tablist' }, MODES.map(([id, label, ic]) =>
  h('button.mode-btn', { type: 'button', role: 'tab', className: id === current ? 'on' : '', 'data-tip': `${label} workspace`, 'data-action': `mode.${id}`, onclick: () => actions.run(`mode.${id}`) },
    icon(ic), h('span', {}, label))));

// Focus + theme toggles on their own (an open notebook shows them in its own bar).
export function modeToggles(current, { focus, theme }) {
  const [, tLabel, tIcon] = THEMES.find(t => t[0] === theme) ?? THEMES[0];
  return [
    current !== 'pixel' && iconBtn('expand', 'Focus: full-screen canvas', () => actions.run('view.focus'), { className: `ibtn${focus ? ' on' : ''}`, 'data-action': 'view.focus' }),
    iconBtn(tIcon, `Theme: ${tLabel} (click for the next)`, () => actions.run('view.theme'), { 'data-action': 'view.theme' })].filter(Boolean);
}

export function modeSwitch(current, opts) {
  return h('div.mode-bar', {},
    modeTabs(current),
    // always there (Notes hides it but keeps its room, so the tabs don't move when the mode changes)
    iconBtn('folder', 'My Art: your saved drawings', () => actions.run('file.library'), { 'data-action': 'file.library' }),
    ...modeToggles(current, opts));
}
