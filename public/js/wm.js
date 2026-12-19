// Window manager: XP-style windows, a taskbar, docked Agents on wide screens, one-at-a-time on phones.
import { $, el, store, narrowMq, STATUS } from './util.js';

const ICON_SVG = {
  min: '<svg viewBox="0 0 10 10"><path d="M1 8.5h6"/></svg>',
  max: '<svg viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8"/><path d="M1 2.5h8"/></svg>',
  close: '<svg viewBox="0 0 10 10"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7"/></svg>',
};

class Wm {
  constructor() {
    this.wins = new Map();   // id -> win record, in taskbar order
    this.active = null;      // id of the focused window
    this.mainActive = null;  // last focused window in #main
    this.tiled = store.get('tiled', false);
    this.dock = $('#dock'); this.main = $('#main'); this.tasks = $('#tasks');
    narrowMq.addEventListener('change', () => this.layout());
  }

  create({ id, title, icon, docked = false, closable = true, onClose, onShow, className }) {
    const capMin = el('button', { class: 'cap', 'aria-label': 'Minimize', title: 'Minimize' });
    capMin.innerHTML = ICON_SVG.min;
    const capMax = el('button', { class: 'cap', 'aria-label': 'Tile windows', title: 'Tile / untile' });
    capMax.innerHTML = ICON_SVG.max;
    const capClose = el('button', { class: 'cap close', 'aria-label': closable ? 'Close' : 'Minimize', title: closable ? 'Close' : 'Minimize' });
    capClose.innerHTML = ICON_SVG.close;
    const ttext = el('span', { class: 'ttext', text: title });
    const tstatus = el('span', { class: 'tstatus', hidden: true });
    const bar = el('div', { class: 'titlebar' }, icon ? el('span', { class: 'ticon' }, icon()) : null, ttext, tstatus, capMin, docked ? null : capMax, capClose);
    const body = el('div', { class: 'winbody' });
    const node = el('section', { class: `win ${className || ''}`, 'aria-label': title }, bar, body);

    const taskSt = el('span', { class: 'st' });
    const taskLabel = el('span', { class: 'tl', text: title });
    const task = el('button', { class: 'task', role: 'tab', title }, icon ? icon() : null, taskSt, taskLabel);

    const w = { id, node, body, docked, closable, onClose, onShow, minimized: false, ttext, tstatus, task, taskLabel, taskSt };
    this.wins.set(id, w);
    (docked ? this.dock : this.main).append(node);
    this.tasks.append(task);

    node.addEventListener('pointerdown', () => { if (this.active !== id) this.focus(id); }, true);
    bar.addEventListener('dblclick', (e) => { if (!e.target.closest('.cap') && !docked) this.toggleTile(); });
    capMin.onclick = () => this.minimize(id);
    capMax.onclick = () => this.toggleTile();
    capClose.onclick = () => (closable ? this.close(id) : this.minimize(id));
    task.onclick = () => {
      const visible = !w.minimized && this.isVisible(id);
      if (visible && this.active === id) this.minimize(id); else this.focus(id);
    };
    return w;
  }

  get(id) { return this.wins.get(id); }

  setTitle(id, title) {
    const w = this.wins.get(id); if (!w) return;
    w.ttext.textContent = title; w.taskLabel.textContent = title; w.task.title = title; w.node.setAttribute('aria-label', title);
  }

  // st: a key of STATUS (shown as a glyph on the task button) plus optional text for the title badge.
  setStatus(id, st, label) {
    const w = this.wins.get(id); if (!w) return;
    w.taskSt.className = st ? `st st-${st}` : 'st';
    w.taskSt.textContent = st ? STATUS[st].glyph : '';
    w.tstatus.hidden = !label; w.tstatus.textContent = label || '';
    w.tstatus.className = `tstatus ${st ? 'st-' + st : ''}`;
    w.task.classList.toggle('flash', st === 'blocked' && this.active !== id);
  }

  isVisible(id) {
    const w = this.wins.get(id);
    if (!w || w.minimized) return false;
    if (narrowMq.matches) return this.active === id;
    if (w.docked) return true;
    return this.tiled || this.mainActive === id;
  }

  focus(id) {
    const w = this.wins.get(id); if (!w) return;
    const wasVisible = this.isVisible(id);
    w.minimized = false;
    this.active = id;
    if (!w.docked) this.mainActive = id;
    this.layout();
    if (!wasVisible) w.onShow?.();
    w.onFocus?.();
  }

  minimize(id) {
    const w = this.wins.get(id); if (!w) return;
    w.minimized = true;
    if (this.mainActive === id) this.mainActive = this._lastOpen((x) => !x.docked && x.id !== id);
    if (this.active === id) this.active = this.mainActive || this._lastOpen((x) => x.id !== id);
    this.layout();
  }

  close(id) {
    const w = this.wins.get(id); if (!w) return;
    this.minimize(id);
    this.wins.delete(id);
    w.node.remove(); w.task.remove();
    w.onClose?.();
    this.layout();
  }

  _lastOpen(pred) {
    const list = [...this.wins.values()].filter((x) => !x.minimized && pred(x));
    return list.length ? list[list.length - 1].id : null;
  }

  toggleTile(force) {
    this.tiled = force ?? !this.tiled;
    store.set('tiled', this.tiled);
    this.layout();
    for (const w of this.wins.values()) if (this.isVisible(w.id)) w.onShow?.();
    document.dispatchEvent(new CustomEvent('wm:tile', { detail: this.tiled }));
  }

  layout() {
    const narrow = narrowMq.matches;
    this.main.classList.toggle('tiled', this.tiled);
    for (const w of this.wins.values()) {
      w.node.classList.toggle('minimized', w.minimized);
      w.node.classList.toggle('active', narrow ? this.active === w.id : (w.docked || this.mainActive === w.id));
      w.node.classList.toggle('inactive', this.active !== w.id);
      w.task.classList.toggle('active', this.active === w.id && !w.minimized);
      w.task.setAttribute('aria-selected', String(this.active === w.id));
    }
    const activeWin = this.wins.get(this.active);
    if (narrow) {
      this.dock.classList.toggle('hidden', !activeWin?.docked);
      this.main.classList.toggle('hidden', !!activeWin?.docked);
    } else {
      this.dock.classList.toggle('hidden', [...this.wins.values()].every((w) => !w.docked || w.minimized));
      this.main.classList.remove('hidden');
    }
    // xterm needs a nudge after its container changes size.
    requestAnimationFrame(() => window.dispatchEvent(new Event('wm:layout')));
  }
}

export const wm = new Wm();
