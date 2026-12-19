export const $ = (s, root = document) => root.querySelector(s);

export function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c);
  return n;
}

export const store = {
  get(k, d) { try { const v = localStorage.getItem('hw.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('hw.' + k, JSON.stringify(v)); } catch {} },
};

export const coarse = matchMedia('(pointer: coarse)').matches;
export const narrowMq = matchMedia('(max-width: 899px)');

export const STATUS = {
  working: { glyph: '◐', label: 'working' },
  blocked: { glyph: '!', label: 'needs input' },
  done: { glyph: '✓', label: 'done' },
  idle: { glyph: '·', label: 'idle' },
  unknown: { glyph: '○', label: 'shell' },
};
const SPIN = ['◐', '◓', '◑', '◒'];
let spinIdx = 0;
setInterval(() => {
  spinIdx = (spinIdx + 1) % SPIN.length;
  for (const n of document.querySelectorAll('.st-working')) n.textContent = SPIN[spinIdx];
}, 180);

export function statusOf(pane) {
  const s = pane?.agent_status;
  if (!pane?.agent && (s === 'unknown' || !s)) return 'unknown';
  return STATUS[s] ? s : 'unknown';
}

export const glyph = (st) => el('span', { class: `st st-${st}`, 'aria-label': STATUS[st].label, text: st === 'working' ? SPIN[spinIdx] : STATUS[st].glyph });

export function basename(p) { return String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p; }

export function paneTitle(pane, snap) {
  const tab = snap?.tabs.find((t) => t.tab_id === pane.tab_id);
  return pane.terminal_title_stripped || tab?.label || pane.pane_id;
}

// Navy terminal palette. herdr draws its own chrome in truecolor, this covers everything else.
export const termTheme = {
  background: '#070f29', foreground: '#d6def5', cursor: '#8fb4ff', cursorAccent: '#070f29',
  selectionBackground: '#2a4a9a', selectionInactiveBackground: '#1c3170',
  black: '#1a2547', red: '#ff6b6b', green: '#7fe27f', yellow: '#f2cc60', blue: '#6ea8ff', magenta: '#d2a8ff', cyan: '#76e4f7', white: '#d6def5',
  brightBlack: '#56648f', brightRed: '#ff8f8f', brightGreen: '#a6f0a6', brightYellow: '#ffe08a', brightBlue: '#9cc4ff', brightMagenta: '#e3c4ff', brightCyan: '#a8f0ff', brightWhite: '#ffffff',
};
export const MONO = '"Cascadia Mono", Consolas, "Lucida Console", "DejaVu Sans Mono", monospace';

export function makeTerm(opts = {}) {
  const term = new Terminal({
    fontFamily: MONO, fontSize: store.get('fontSize', coarse ? 11 : 13), theme: termTheme,
    allowProposedApi: true, macOptionIsMeta: true, cursorBlink: false, scrollback: 0, ...opts,
  });
  term.loadAddon(new WebLinksAddon.WebLinksAddon((e, uri) => { if (/^https?:\/\//.test(uri)) window.open(uri, '_blank', 'noopener'); }));
  return term;
}

export function enableWebgl(term) {
  try { const gl = new WebglAddon.WebglAddon(); gl.onContextLoss(() => gl.dispose()); term.loadAddon(gl); } catch {}
}

// Raw byte sequences for the on-screen keys.
export const KEYS = {
  esc: '\x1b', enter: '\r', tab: '\t', stab: '\x1b[Z', bksp: '\x7f',
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D',
  pgup: '\x1b[5~', pgdn: '\x1b[6~', home: '\x1b[H', end: '\x1b[F',
  ctrlc: '\x03', prefix: '\x02',
};
