// The Agents window: a TUI-style list of every pane, grouped by workspace.
import { el, glyph, statusOf, STATUS, basename, paneTitle, coarse } from './util.js';

const ORDER = { blocked: 0, done: 1, working: 2, idle: 3, unknown: 4 };

export class AgentsView {
  constructor(win, { onOpen, onShowInSession, isOpen }) {
    this.win = win; this.onOpen = onOpen; this.onShowInSession = onShowInSession; this.isOpen = isOpen;
    this.snap = null; this.sel = null; this.rows = [];
    this.list = el('div', { class: 'agents', tabindex: '0', role: 'listbox', 'aria-label': 'Panes' });
    const toolbar = el('div', { class: 'toolbar' },
      el('button', { class: 'tb', title: 'Open selected pane (Enter)', onclick: () => this.sel && this.onOpen(this.sel) }, el('span', { class: 'glyph', text: '▶' }), 'Open'),
      el('button', { class: 'tb', title: 'Switch the Session window to this tab (s)', onclick: () => this.sel && this.onShowInSession(this.sel) }, el('span', { class: 'glyph', text: '⤢' }), 'Show in Session'),
      el('span', { class: 'tb-spacer' }),
      this.count = el('span', { class: 'tb-note' }),
    );
    this.status = el('span', { text: 'Connecting…' });
    this.statusHost = el('span');
    win.body.append(toolbar, this.list, el('div', { class: 'statusline' }, this.status, this.statusHost));
    this.list.addEventListener('keydown', (e) => this.key(e));
  }

  setInfo(text, host) { this.status.textContent = text; if (host !== undefined) this.statusHost.textContent = host; }

  update(snap) {
    this.snap = snap;
    const tabs = new Map(snap.tabs.map((t) => [t.tab_id, t]));
    const panes = [...snap.panes].sort((a, b) => (tabs.get(a.tab_id)?.number ?? 0) - (tabs.get(b.tab_id)?.number ?? 0));
    const counts = { blocked: 0, done: 0, working: 0, idle: 0 };
    for (const p of panes) { const s = statusOf(p); if (s in counts) counts[s]++; }

    const frag = document.createDocumentFragment();
    const summary = el('div', { class: 'summary' });
    for (const s of ['blocked', 'done', 'working', 'idle']) {
      if (counts[s]) summary.append(el('span', {}, glyph(s), ' ', el('b', { class: `st-${s}`, text: `${counts[s]} ${STATUS[s].label}` })));
    }
    if (!summary.childElementCount) summary.append(el('span', { text: panes.length ? 'no agents running' : '' }));
    frag.append(summary);

    this.rows = [];
    for (const ws of [...snap.workspaces].sort((a, b) => a.number - b.number)) {
      const wsPanes = panes.filter((p) => p.workspace_id === ws.workspace_id);
      if (!wsPanes.length) continue;
      frag.append(el('div', { class: 'ws-head' }, el('span', { class: 'n', text: `${ws.number}` }), el('span', { text: ws.label || ws.workspace_id })));
      for (const p of wsPanes) frag.append(this.row(p, tabs.get(p.tab_id)));
    }
    if (!panes.length) frag.append(el('div', { class: 'empty', text: 'No panes.\nStart something in herdr and it shows up here.' }));
    if (!coarse) frag.append(el('div', { class: 'hint', text: '↑↓ select · Enter open · s show in Session' }));

    const scroll = this.list.scrollTop;
    this.list.replaceChildren(frag);
    this.list.scrollTop = scroll;
    if (this.sel && !this.rows.some((r) => r.dataset.pane === this.sel)) this.sel = null;
    this.highlight();
    const agents = panes.filter((p) => p.agent).length;
    this.count.textContent = `${agents} agent${agents === 1 ? '' : 's'} · ${panes.length} panes`;
  }

  row(p, tab) {
    const st = statusOf(p);
    const title = paneTitle(p, this.snap);
    const where = [tab ? `tab ${tab.number}${tab.label && tab.label !== String(tab.number) ? ' ' + tab.label : ''}` : '', basename(p.cwd)].filter(Boolean).join(' · ');
    const r = el('button', {
      class: `row ${p.agent ? '' : 'shell'} ${st} ${this.isOpen(p.pane_id) ? 'open' : ''}`, role: 'option',
      dataset: { pane: p.pane_id }, title: `${title}\n${p.pane_id} · ${p.cwd || ''}`,
      onclick: () => { this.select(p.pane_id); this.onOpen(p.pane_id); },
    }, glyph(st), el('span', { class: 'title', text: title }), el('span', { class: 'kind', text: p.agent || 'shell' }),
    el('span', {}), el('span', { class: 'meta', text: `${STATUS[st].label} · ${where}` }));
    r.tabIndex = -1;
    this.rows.push(r);
    return r;
  }

  select(id) { this.sel = id; this.highlight(); }

  highlight() {
    for (const r of this.rows) {
      const on = r.dataset.pane === this.sel;
      r.classList.toggle('sel', on); r.setAttribute('aria-selected', String(on));
      if (on) r.scrollIntoView({ block: 'nearest' });
    }
  }

  key(e) {
    const i = this.rows.findIndex((r) => r.dataset.pane === this.sel);
    const go = (n) => { const r = this.rows[Math.max(0, Math.min(this.rows.length - 1, n))]; if (r) this.select(r.dataset.pane); };
    switch (e.key) {
      case 'ArrowDown': case 'j': go(i + 1); break;
      case 'ArrowUp': case 'k': go(i < 0 ? 0 : i - 1); break;
      case 'Home': case 'g': go(0); break;
      case 'End': case 'G': go(this.rows.length - 1); break;
      case 'Enter': case 'l': if (this.sel) this.onOpen(this.sel); break;
      case 's': if (this.sel) this.onShowInSession(this.sel); break;
      default: return;
    }
    e.preventDefault();
  }

  focus() { this.list.focus({ preventScroll: true }); if (!this.sel && this.rows[0]) this.select(this.rows[0].dataset.pane); }
}
