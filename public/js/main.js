import { $, el, store, coarse, narrowMq, statusOf, STATUS, paneTitle } from './util.js';
import { Rpc } from './rpc.js';
import { wm } from './wm.js';
import { AgentsView } from './agents.js';
import { SessionView } from './session.js';
import { PaneView } from './paneview.js';

const rpc = new Rpc();
const state = { snap: null, herdrUp: false, hello: null, prev: new Map(), first: true };
const panes = new Map(); // pane id -> PaneView

const iconAgents = () => el('i', { class: 'ico ico-agents', style: 'width:16px;height:16px' });
const iconTerm = () => el('i', { class: 'ico ico-term', style: 'width:16px;height:16px' });

// ---------------------------------------------------------------- windows
const agentsWin = wm.create({ id: 'agents', title: 'Agents', icon: iconAgents, docked: true, closable: false, onShow: () => agents.focus() });
const agents = new AgentsView(agentsWin, { onOpen: openPane, onShowInSession: showInSession, isOpen: (id) => panes.has(id) });
agentsWin.onFocus = () => { if (!coarse) agents.focus(); };

const sessionWin = wm.create({ id: 'session', title: 'Session — herdr', icon: iconTerm, closable: false, onShow: () => session.show() });
const session = new SessionView(sessionWin);
sessionWin.onFocus = () => session.show();

function openPane(id) {
  if (panes.has(id)) return wm.focus('pane:' + id);
  const win = wm.create({ id: 'pane:' + id, title: id, icon: iconTerm, onClose: () => { panes.get(id)?.destroy(); panes.delete(id); refreshAgents(); } });
  const view = new PaneView(win, id, { rpc, onShowInSession: showInSession });
  win.onFocus = () => view.focusInput();
  win.onShow = () => view.relayout();
  panes.set(id, view);
  updatePaneWin(id);
  wm.focus(win.id);
  refreshAgents();
}

function updatePaneWin(id) {
  const view = panes.get(id); if (!view) return;
  const pane = state.snap?.panes.find((p) => p.pane_id === id);
  const r = view.update(pane, state.snap);
  if (!r) { wm.setTitle('pane:' + id, `${id} (closed)`); wm.setStatus('pane:' + id, null, 'closed'); return; }
  wm.setTitle('pane:' + id, r.title);
  wm.setStatus('pane:' + id, r.st, STATUS[r.st].label);
}

async function showInSession(paneId) {
  const pane = state.snap?.panes.find((p) => p.pane_id === paneId);
  if (!pane) return;
  try { await rpc.call('focus', { tab: pane.tab_id }); } catch (e) { balloon({ title: 'Could not switch tab', text: e.message }); }
  wm.focus('session');
}

const refreshAgents = () => { if (state.snap) agents.update(state.snap); };

// ---------------------------------------------------------------- snapshot & attention
rpc.on('snap', ({ s }) => {
  state.snap = s;
  agents.update(s);
  for (const id of panes.keys()) updatePaneWin(id);

  let attention = 0;
  for (const p of s.panes) {
    const st = statusOf(p), before = state.prev.get(p.pane_id);
    if (st === 'blocked' || st === 'done') attention++;
    if (!state.first && before && before !== st && (st === 'blocked' || (st === 'done' && before === 'working'))) notify(p, st);
    state.prev.set(p.pane_id, st);
  }
  state.first = false;
  const alert = $('#tray-alert');
  alert.hidden = !attention; alert.textContent = attention ? `${attention}` : '';
  alert.title = `${attention} agent${attention === 1 ? '' : 's'} need${attention === 1 ? 's' : ''} attention`;
  document.title = attention ? `(${attention}) herdr` : 'herdr';
  agents.setInfo(`${s.workspaces.length} workspace${s.workspaces.length === 1 ? '' : 's'} · herdr ${s.version}`);
});
$('#tray-alert').onclick = () => {
  const p = state.snap?.panes.find((x) => statusOf(x) === 'blocked') || state.snap?.panes.find((x) => statusOf(x) === 'done');
  if (p) openPane(p.pane_id); else wm.focus('agents');
};

function notify(p, st) {
  const title = st === 'blocked' ? `${p.agent || 'Agent'} needs input` : `${p.agent || 'Agent'} finished`;
  const text = paneTitle(p, state.snap);
  balloon({ title, text, kind: st, onclick: () => openPane(p.pane_id) });
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(title, { body: text, tag: p.pane_id, icon: '/icon.svg' });
    n.onclick = () => { window.focus(); openPane(p.pane_id); n.close(); };
  }
}

function balloon({ title, text, kind, onclick, ttl = 9000 }) {
  const box = $('#balloons');
  const b = el('div', { class: 'balloon', role: 'status' },
    el('b', {}, kind ? el('span', { class: `bi ${kind}`, text: kind === 'blocked' ? '!' : '✓' }) : null, title),
    el('div', { text }),
    el('button', { class: 'x', 'aria-label': 'Dismiss', text: '✕', onclick: (e) => { e.stopPropagation(); b.remove(); } }));
  if (onclick) { b.style.cursor = 'pointer'; b.addEventListener('click', () => { onclick(); b.remove(); }); }
  box.append(b);
  while (box.childElementCount > 3) box.firstElementChild.remove();
  setTimeout(() => b.remove(), ttl);
}

// ---------------------------------------------------------------- connection & tray
function renderNet() {
  const n = $('#tray-net');
  n.className = 'tray-icon ' + (rpc.online ? (state.herdrUp ? 'ok' : 'warn') : '');
  n.title = !rpc.online ? 'Disconnected from herdr-web' : state.herdrUp ? 'Connected' : 'herdr server is not running';
  if (!rpc.online) agents.setInfo('Disconnected — reconnecting…');
  else if (!state.herdrUp) agents.setInfo('herdr server is not running');
}
rpc.on('online', renderNet);
rpc.on('herdr', ({ up }) => { state.herdrUp = up; renderNet(); });
rpc.on('hello', (h) => {
  state.hello = h;
  $('#sm-user').textContent = h.user === 'lan' ? `LAN · ${h.host}` : h.user;
  agents.setInfo(agents.status.textContent, `${h.host} · ${h.session}`);
});
rpc.on('reauth', async () => {
  try {
    const r = await fetch('/', { redirect: 'manual', cache: 'no-store' });
    if (r.type === 'opaqueredirect' || r.status === 401 || r.status === 403) location.reload();
  } catch {}
});

const clock = $('#clock');
const tick = () => { clock.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
tick(); setInterval(tick, 10000);

// ---------------------------------------------------------------- start menu
const startBtn = $('#start'), menu = $('#startmenu');
function toggleMenu(open = menu.hidden) {
  menu.hidden = !open; startBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    const recent = $('#sm-recent');
    const order = { blocked: 0, done: 1, working: 2, idle: 3, unknown: 4 };
    const list = (state.snap?.panes || []).filter((p) => p.agent).sort((a, b) => order[statusOf(a)] - order[statusOf(b)]).slice(0, 6);
    recent.replaceChildren(...list.map((p) => {
      const st = statusOf(p);
      return el('button', { role: 'menuitem', dataset: { pane: p.pane_id } },
        el('span', { class: `st st-${st}`, text: STATUS[st].glyph }), el('span', { class: 't', text: `${p.agent} — ${paneTitle(p, state.snap)}` }));
    }));
    menu.querySelector('[data-cmd="tile"]').setAttribute('aria-checked', String(wm.tiled));
    menu.querySelector('button')?.focus();
  }
}
startBtn.onclick = (e) => { e.stopPropagation(); toggleMenu(); };
document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== startBtn && !startBtn.contains(e.target)) toggleMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { toggleMenu(false); startBtn.focus(); } });

function setFont(delta) {
  const n = Math.max(8, Math.min(22, store.get('fontSize', coarse ? 11 : 13) + delta));
  store.set('fontSize', n);
  session.setFontSize(n);
  for (const v of panes.values()) v.setFontSize(n);
}

const commands = {
  agents: () => wm.focus('agents'),
  session: () => wm.focus('session'),
  tile: () => wm.toggleTile(),
  bigger: () => setFont(1),
  smaller: () => setFont(-1),
  notify: async () => {
    if (!('Notification' in window)) return balloon({ title: 'Notifications', text: 'This browser does not support notifications.' });
    if (!window.isSecureContext) return balloon({ title: 'Notifications', text: 'Desktop notifications need HTTPS. Open herdr through your Cloudflare address.' });
    const r = await Notification.requestPermission();
    balloon({ title: 'Notifications', text: r === 'granted' ? 'You will be notified when an agent finishes or needs input.' : 'Notifications are blocked for this site.' });
  },
  about: showAbout,
  logoff: () => { location.href = state.hello?.via === 'tunnel' ? '/cdn-cgi/access/logout' : '/logout'; },
};
menu.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  toggleMenu(false);
  if (b.dataset.pane) openPane(b.dataset.pane);
  else commands[b.dataset.cmd]?.();
});

function showAbout() {
  if (wm.get('about')) return wm.focus('about');
  const w = wm.create({ id: 'about', title: 'Connection & security', className: 'dialog' });
  const h = state.hello || {};
  const tunnel = h.via === 'tunnel';
  const row = (k, v, cls) => [el('dt', { text: k }), el('dd', { class: cls, text: v })];
  w.body.append(
    el('dl', { class: 'props' },
      row('Signed in as', h.user === 'lan' ? '(LAN token)' : h.user || '?'),
      row('Route', tunnel ? 'Cloudflare Tunnel → Access → this PC' : 'Local network (plain HTTP)', tunnel ? 'good' : 'warn'),
      row('Encryption', location.protocol === 'https:' ? 'TLS (HTTPS)' : 'none: anyone on this network can read traffic', location.protocol === 'https:' ? 'good' : 'warn'),
      row('Host', h.host || '?'),
      row('herdr session', h.session || '?'),
      row('herdr server', state.herdrUp ? 'running' : 'not reachable', state.herdrUp ? 'good' : 'warn')),
    el('p', { class: 'note', text: tunnel
      ? 'Every request is checked by Cloudflare Access, and then the server re-verifies the signed Access token itself. Nothing on your PC listens on the network for this route.'
      : 'You are on the LAN listener. Prefer the Cloudflare address, and turn the LAN listener off in config.json once the tunnel works.' }));
  wm.focus('about');
}

// ---------------------------------------------------------------- start
function initialLayout() {
  if (narrowMq.matches) { wm.minimize('session'); wm.focus('agents'); }
  else { wm.focus('session'); wm.focus('agents'); }
}
initialLayout();
renderNet();
rpc.connect();
