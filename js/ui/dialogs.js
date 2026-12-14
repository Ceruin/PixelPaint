import { h } from './dom.js';

// Promise-based modal: resolves with the clicked button's value (null on cancel / Esc).
// Enter runs the primary button unless a button or link has focus (then that one runs, as it would
// anywhere); Tab stays inside; focus goes back where it was when it closes.
let uid = 0;
export function modal(title, body, buttons = [['Cancel', null], ['OK', 'ok', true]], cls = '') {
  return new Promise(res => {
    const was = document.activeElement, id = `modal-t${++uid}`;
    const done = v => { back.remove(); removeEventListener('keydown', key, true); was?.isConnected && was.focus?.({ preventScroll: true }); res(v); };
    const key = e => {
      // only the dialog on top answers (one can open over another)
      if (document.querySelector('.capturing') || [...document.querySelectorAll('.modal-back')].at(-1) !== back) return;
      if (e.key === 'Escape') { e.preventDefault(); done(null); }
      else if (e.key === 'Enter' && !e.target.closest('textarea, .capture, button, a')) { const p = buttons.find(b => b[2]); if (p) { e.preventDefault(); done(p[1]); } }
      else if (e.key === 'Tab') {
        const f = [...back.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter(n => !n.disabled && n.offsetParent);
        const i = f.indexOf(document.activeElement), n = f[(i < 0 ? 0 : i + (e.shiftKey ? f.length - 1 : 1)) % f.length];
        if (n && (i < 0 || (e.shiftKey ? i === 0 : i === f.length - 1))) { e.preventDefault(); n.focus(); }
      }
    };
    const back = h('div.modal-back', { onpointerdown: e => e.target === back && done(null) },
      h(`div.modal${cls ? '.' + cls : ''}`, { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id },
        h('h3', { id }, title),
        h('div.modal-body', {}, body),
        h('div.modal-foot', {}, buttons.map(([label, v, primary]) => h('button.btn', { type: 'button', className: primary === 'danger' ? 'primary danger' : primary ? 'primary' : '', onclick: () => done(v) }, label)))));
    addEventListener('keydown', key, true);
    document.body.append(back);
    // a risky choice (Delete, Clear) starts on Cancel; otherwise the first field, else the primary button
    const foot = back.querySelector('.modal-foot'), danger = buttons.some(b => b[2] === 'danger');
    (danger ? foot.firstChild : back.querySelector('input, select') ?? foot.querySelector('.primary'))?.focus();
  });
}

// fields: [{ id, label, type: number|text|select|checkbox, value, min, max, step, options, oninput, init }]
// (init: also run oninput once when the form opens, e.g. to hide fields that do not apply yet)
export async function form(title, fields, ok = 'OK') {
  const inputs = {};
  const body = fields.map(f => {
    const i = f.type === 'select'
      ? h('select', {}, f.options.map(([v, l]) => h('option', { value: v }, l)))
      : h('input', { type: f.type ?? 'number', min: f.min, max: f.max, step: f.step });
    if (f.type === 'checkbox') i.checked = f.value; else i.value = f.value;
    if (f.oninput) i.addEventListener('input', () => f.oninput(i, inputs));
    inputs[f.id] = i;
    return h(`label.field${f.type === 'checkbox' ? '.check' : ''}`, {}, h('span', {}, f.label), i);
  });
  fields.forEach(f => f.init && f.oninput?.(inputs[f.id], inputs));
  if (!await modal(title, body, [['Cancel', null], [ok, 'ok', true]])) return null;
  return Object.fromEntries(fields.map(f => {
    const i = inputs[f.id];
    if (f.type === 'checkbox' || ['select', 'text', 'color'].includes(f.type)) return [f.id, f.type === 'checkbox' ? i.checked : i.value];
    // a number left empty (or unreadable) keeps what it was; one out of range is brought in, and says so
    const n = i.value.trim() === '' || !Number.isFinite(+i.value) ? +f.value : +i.value;
    const c = Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, n));
    if (c !== n) toast(`${f.label.replace(/ \(.*/, '')}: ${n > c ? 'largest' : 'smallest'} is ${c}`);
    return [f.id, c];
  }));
}

let toastEl, toastTimer;
// A short message; with an action ({ label, run }) it carries a button and stays up a little longer.
export function toast(msg, action = msg?.action) {
  if (typeof msg === 'object') msg = msg.msg;
  toastEl ??= document.body.appendChild(h('div.toast'));
  toastEl.replaceChildren(msg, action ? h('button.btn.sm.toast-act', { type: 'button', onclick: () => { toastEl.classList.remove('show'); action.run(); } }, action.label) : '');
  toastEl.classList.toggle('acts', !!action);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), action ? 6000 : 2400);
}
