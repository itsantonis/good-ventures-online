// The Good Ventures Online — interface.
// Plain JavaScript, no framework: the whole screen is redrawn from the latest
// game state, and clicks are handled through data-act attributes.

import { RemoteConnection, LocalConnection, store, tokenKey } from './net.js';
import {
  cardHTML, backHTML, emptySlotHTML, esc, icon, fieldChip, fieldName, setArtConfig, hasArt, plainTitle, effectText, richText,
} from './cardview.js';
import { RULES, DECKS, ROW_SLOTS, MARKET_DECKS } from './shared/rules.js';
import * as A from './shared/analysis.js';
import { buildCardDb } from './shared/cards.js';

const root = document.getElementById('app');
const DEMO = !!globalThis.TGV_CSV; // single-file demo: pass-and-play only

const freshUi = () => ({
  sel: null, modal: null, discard: new Set(), pitch: { row: null, support: null, text: '' },
  setup: { mission: null, market: null }, browse: null, logOpen: false, voteHidden: false, endHidden: false,
});

const S = {
  screen: 'home', conn: null, local: false, code: null, seatId: null,
  db: null, lobby: null, game: null, status: 'idle', fatal: null, toast: null, follow: true,
  config: { imageBase: '' },
  home: { name: store.get('tgv.name') || '', code: '', roleCreate: 'player', roleJoin: 'player', error: '', busy: false, localPlayers: 3 },
  prefs: { art: store.get('tgv.art') !== 'off' },
  ui: freshUi(),
};

// ------------------------------------------------------------ helpers

const C = (uid) => S.db?.cards[uid];
const title = (uid) => plainTitle(C(uid)?.title);
const meIdx = () => (S.game ? S.game.me : null);
const meP = () => (meIdx() !== null ? S.game.players[meIdx()] : null);
const pend = () => S.game?.pending || null;
const myPend = (t) => pend()?.type === t && pend().player === meIdx();
const myTurn = () => S.game?.phase === 'play' && S.game.turn?.player === meIdx() && meIdx() !== null;
const canAct = () => myTurn() && (!pend() || myPend('replay')) && !S.game.turn.browse;
const actionsLeft = () => S.game?.turn?.actionsLeft ?? 0;
const nameOf = (i) => S.game?.players[i]?.name || '';
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const costText = () => (myPend('replay') ? 'free while playing back' : '1 action');
const seatOnline = (id) => S.lobby?.seats.find((s) => s.id === id)?.connected !== false;
const isHost = () => !!S.lobby?.isHost;
const rowArg = (v) => (v === 'new' ? 'new' : Number(v));
const myRow = (id) => meP()?.rows.find((r) => r.id === id);
const waiting = (r, slot) => !!(r.risk && r.risk.slot === slot && !r.risk.covered);

// Swap can move any active card of an unfinished company, Magic included,
// except a card that overcame a Risk (it stays with the Risk).
function swappable(r, slot) {
  const u = r.slots[slot];
  return !!u && !A.isComplete(r) && !A.isMitigator(r, u);
}

function toast(text) {
  S.toast = { text, id: Math.random() };
  const id = S.toast.id;
  setTimeout(() => { if (S.toast?.id === id) { S.toast = null; render(); } }, 4200);
}

function send(msg) {
  if (!S.conn) return;
  if (!S.conn.send(msg)) toast('Not connected right now. Reconnecting…');
}
function doAction(action) {
  S.ui.sel = null;
  send({ type: 'action', action });
}

// ------------------------------------------------------------ connection

function onMessage(m) {
  if (m.type === 'welcome') {
    S.seatId = m.seatId;
    S.code = m.code;
    if (m.cards) S.db = m.cards;
    if (m.config) { Object.assign(S.config, m.config); setArtConfig({ ...S.config, art: S.prefs.art }); }
    S.screen = 'room';
    if (!m.local) { try { history.replaceState(null, '', `#${m.code}`); } catch {} }
  } else if (m.type === 'state') {
    const prev = S.game;
    S.lobby = m.lobby;
    S.game = m.game;
    reconcile(prev, S.game);
    if (S.local) setTimeout(followSeat, 0);
  } else if (m.type === 'error') {
    if (m.fatal) {
      S.fatal = m.message;
      S.screen = 'home';
      S.home.error = m.message;
      S.home.busy = false;
    } else toast(m.message);
  }
  render();
}

function onStatus(st) { S.status = st; render(); }

function reconcile(prev, g) {
  if (!g) { S.ui = { ...freshUi(), logOpen: S.ui.logOpen }; return; }
  const ui = S.ui;
  if (!prev || prev.turn?.number !== g.turn?.number || prev.phase !== g.phase) { ui.sel = null; ui.discard.clear(); }
  if (prev?.pending?.pitch !== g.pending?.pitch) ui.voteHidden = false;
  if (prev?.phase !== 'ended' && g.phase === 'ended') ui.endHidden = false;
  if (ui.modal?.type === 'pitch' && (g.pending?.type === 'vote' || !myRow(ui.modal.row))) ui.modal = null;
  if (g.phase !== 'setup') ui.setup = { mission: null, market: null };
  if (!g.turn?.browse) ui.browse = null;
  const hand = meP()?.hand || [];
  if (ui.sel?.kind === 'hand' && !hand.includes(ui.sel.uid)) ui.sel = null;
  if (ui.sel?.kind === 'magic' && (!hand.includes(ui.sel.magic) || (ui.sel.partner && !hand.includes(ui.sel.partner)))) ui.sel = null;
  for (const u of [...ui.discard]) if (!hand.includes(u)) ui.discard.delete(u);
}

// Pass-and-play: switch to whoever has to act next.
function followSeat() {
  const g = S.game;
  if (!S.local || !S.follow || !g) return;
  let target = null;
  if (g.phase === 'setup') target = g.setupPlayer;
  else if (g.phase === 'play') {
    const pd = g.pending;
    if (pd?.type === 'vote') {
      const pitch = g.pitches.find((p) => p.id === pd.pitch);
      target = g.players.findIndex((_, i) => i !== pitch.player && pitch.votes[i] === undefined);
    } else if (pd) target = pd.player;
    else target = g.turn.player;
  }
  if (target !== null && target >= 0 && target !== g.me) S.conn.setSeat(target);
}

async function createRoom() {
  const h = S.home;
  if (!h.name.trim()) { h.error = 'Enter your name first.'; return render(); }
  h.busy = true; h.error = ''; render();
  try {
    const res = await fetch('api/rooms', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not create a room');
    connect(data.code, { type: 'hello', name: h.name.trim(), role: h.roleCreate });
  } catch (e) {
    h.busy = false; h.error = `${e.message}. Check your connection and try again.`; render();
  }
}

function joinRoom() {
  const h = S.home;
  const code = h.code.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,8}$/.test(code)) { h.error = 'Enter the 5-letter room code.'; return render(); }
  if (!h.name.trim() && !store.get(tokenKey(code))) { h.error = 'Enter your name first.'; return render(); }
  h.busy = true; h.error = ''; render();
  connect(code, { type: 'hello', name: h.name.trim(), role: h.roleJoin });
}

function connect(code, hello) {
  store.set('tgv.name', S.home.name.trim());
  S.conn?.stop();
  S.local = false;
  S.fatal = null;
  S.conn = new RemoteConnection({ code, onMessage, onStatus });
  S.conn.start(hello);
}

async function startLocal(players) {
  S.home.busy = true; render();
  try {
    let db;
    if (DEMO) db = buildCardDb(globalThis.TGV_CSV);
    else {
      const res = await fetch('api/cards');
      const data = await res.json();
      db = { cards: data.cards, decks: data.decks };
    }
    S.conn?.stop();
    S.local = true;
    S.ui = freshUi();
    S.conn = new LocalConnection({ db, onMessage, players });
    S.conn.start();
    if (new URLSearchParams(location.search).has('debug')) globalThis.tgvLocal = S.conn; // for testing only
  } catch (e) {
    S.home.error = `Could not load the cards: ${e.message}`;
  }
  S.home.busy = false;
  render();
}

function goHome() {
  S.conn?.stop();
  S.conn = null; S.local = false; S.game = null; S.lobby = null; S.screen = 'home'; S.ui = freshUi();
  S.home.busy = false;
  try { history.replaceState(null, '', location.pathname + location.search); } catch {}
  render();
}

// ------------------------------------------------------------ targets

function targets() {
  const t = { place: new Set(), move: new Set(), newRow: false, tuck: new Set(), swapHand: new Set(), swapRow: new Set(), swapMarket: new Set(), hand: new Set() };
  const pl = meP();
  const sel = S.ui.sel;
  if (!pl || !sel || !canAct()) return t;
  const rows = pl.rows.filter((r) => !A.isComplete(r));
  const noEmpty = !pl.rows.some(A.isEmptyRow);
  const replay = myPend('replay');
  if (sel.kind === 'hand') {
    const d = C(sel.uid).deck;
    for (const r of rows) {
      if (!r.slots[d]) t.place.add(`${r.id}:${d}`);
      else if (!replay && swappable(r, d)) t.swapHand.add(`${r.id}:${d}`);
    }
    t.newRow = noEmpty;
  } else if (sel.kind === 'magic') {
    const m = C(sel.magic).magic;
    if (!m) return t;
    if (!sel.partner) {
      for (const r of rows) {
        const u = r.slots[m.partner];
        if (!u || C(u).deck !== m.partner || A.comboOn(r, u)) continue;
        if (m.type === 'transform' && (A.isMitigator(r, u) || r.slots[m.becomes] || waiting(r, m.becomes))) continue;
        t.tuck.add(`${r.id}:${m.partner}`);
      }
      for (const u of pl.hand) if (C(u).kind === 'regular' && C(u).deck === m.partner) t.hand.add(u);
    } else {
      const slot = m.type === 'transform' ? m.becomes : m.partner;
      for (const r of rows) if (!r.slots[slot] && !waiting(r, slot)) t.place.add(`${r.id}:${slot}`);
      t.newRow = noEmpty;
    }
  } else if (sel.kind === 'rowcard' && !replay) {
    const r0 = rows.find((r) => r.id === sel.row);
    if (r0 && swappable(r0, sel.slot)) {
      const native = C(r0.slots[sel.slot]).deck === sel.slot;
      for (const u of pl.hand) if (C(u).kind === 'regular' && C(u).deck === sel.slot) t.hand.add(u);
      if (native) (S.game.market[sel.slot] || []).forEach((u, i) => { if (u && C(u).kind === 'regular') t.swapMarket.add(i); });
      for (const r of rows) {
        if (r.id === sel.row) continue;
        if (r.slots[sel.slot]) { if (swappable(r, sel.slot)) t.swapRow.add(`${r.id}:${sel.slot}`); }
        else if (!(r.risk && r.risk.slot === sel.slot)) t.move.add(`${r.id}:${sel.slot}`);
      }
    }
  }
  return t;
}

// ------------------------------------------------------------ click handling

function clickHand(uid) {
  const c = C(uid);
  const ui = S.ui;
  if (myPend('discard')) { if (ui.discard.has(uid)) ui.discard.delete(uid); else ui.discard.add(uid); return; }
  if (!canAct()) { ui.modal = { type: 'zoom', uid }; return; }
  const sel = ui.sel;
  if (sel?.kind === 'rowcard' && c.kind === 'regular' && c.deck === sel.slot && !myPend('replay')) {
    return doAction({ type: 'swap', row: sel.row, slot: sel.slot, with: { hand: uid } });
  }
  if (sel?.kind === 'magic' && !sel.partner && uid !== sel.magic) {
    const m = C(sel.magic).magic;
    if (c.kind === 'regular' && c.deck === m?.partner) { sel.partner = uid; return; }
  }
  if ((sel?.kind === 'hand' && sel.uid === uid) || (sel?.kind === 'magic' && sel.magic === uid)) { ui.sel = null; return; }
  if (c.kind === 'magic') ui.sel = { kind: 'magic', magic: uid, partner: null };
  else ui.sel = { kind: 'hand', uid };
}

function clickPlace(row) {
  const sel = S.ui.sel;
  if (sel?.kind === 'hand') doAction({ type: 'play', card: sel.uid, row });
  else if (sel?.kind === 'magic' && sel.partner) doAction({ type: 'magic', magic: sel.magic, partner: { from: 'hand', card: sel.partner }, row });
}

function clickRowCard(row, slot) {
  const sel = S.ui.sel;
  const key = `${row}:${slot}`;
  const t = targets();
  if (sel?.kind === 'magic' && !sel.partner && t.tuck.has(key)) return doAction({ type: 'magic', magic: sel.magic, partner: { from: 'row' }, row });
  if (sel?.kind === 'hand' && t.swapHand.has(key)) return doAction({ type: 'swap', row, slot, with: { hand: sel.uid } });
  if (sel?.kind === 'rowcard' && t.swapRow.has(key)) return doAction({ type: 'swap', row: sel.row, slot, with: { row } });
  if (sel?.kind === 'rowcard' && sel.row === row && sel.slot === slot) { S.ui.sel = null; return; }
  const uid = myRow(row)?.slots[slot];
  if (!canAct() || myPend('replay')) { if (uid) S.ui.modal = { type: 'zoom', uid }; return; }
  S.ui.sel = { kind: 'rowcard', row, slot };
}

function clickMarket(deck, i) {
  const g = S.game;
  const uid = g.market[deck][i];
  if (!uid) return;
  if (g.phase === 'setup') {
    if (deck === 'A' && g.setupPlayer === meIdx()) S.ui.setup.market = i;
    else S.ui.modal = { type: 'zoom', uid };
    return;
  }
  const sel = S.ui.sel;
  if (sel?.kind === 'rowcard' && sel.slot === deck && targets().swapMarket.has(i)) {
    return doAction({ type: 'swap', row: sel.row, slot: sel.slot, with: { market: i } });
  }
  if (!canAct() || myPend('replay') || deck === 'S') { S.ui.modal = { type: 'zoom', uid }; return; }
  S.ui.sel = { kind: 'market', deck, i };
}

const HANDLERS = {
  local: (d) => startLocal(Number(d.n) || 3),
  home: () => goHome(),
  hand: (d) => clickHand(d.uid),
  place: (d) => clickPlace(rowArg(d.row)),
  newrow: () => clickPlace('new'),
  move: (d) => { const sel = S.ui.sel; if (sel?.kind === 'rowcard') doAction({ type: 'swap', row: sel.row, slot: sel.slot, with: { row: Number(d.row) } }); },
  rowcard: (d) => clickRowCard(Number(d.row), d.slot),
  market: (d) => clickMarket(d.deck, Number(d.i)),
  pile: (d) => { if (canAct() && !myPend('replay')) S.ui.sel = { kind: 'pile', deck: d.deck }; },
  change: (d) => { if (canAct() && !myPend('replay')) S.ui.sel = { kind: 'change', deck: d.deck }; },
  cancel: () => { S.ui.sel = null; },
  take: () => doAction({ type: 'draw', deck: S.ui.sel.deck, from: S.ui.sel.i }),
  draw: () => doAction({ type: 'draw', deck: S.ui.sel.deck, from: 'pile' }),
  'change-go': () => doAction({ type: 'change', deck: S.ui.sel.deck }),
  'end-turn': () => doAction({ type: 'endTurn' }),
  browse: () => doAction({ type: 'browse', magic: S.ui.sel.magic }),
  uncombo: () => { const s = S.ui.sel; doAction({ type: 'uncombo', row: s.row, card: myRow(s.row).slots[s.slot] }); },
  'pitch-open': (d) => {
    const row = Number(d.row);
    const keep = S.ui.pitch.row === row ? S.ui.pitch.text : '';
    S.ui.pitch = { row, support: firstMatchingSupport(myRow(row)), text: keep };
    S.ui.modal = { type: 'pitch', row };
  },
  'pitch-support': (d) => { S.ui.pitch.support = Number(d.i); },
  'pitch-send': () => {
    const p = S.ui.pitch;
    S.ui.modal = null;
    doAction({ type: 'pitch', row: p.row, support: p.support, text: p.text });
  },
  vote: (d) => doAction({ type: 'vote', approve: d.v === '1' }),
  'force-vote': (d) => doAction({ type: 'forceVote', approve: d.v === '1' }),
  'hide-vote': () => { S.ui.voteHidden = true; },
  'show-vote': () => { S.ui.voteHidden = false; },
  risk: (d) => doAction({ type: 'riskChoice', play: d.v === 'play' }),
  'discard-go': () => { const cards = [...S.ui.discard]; S.ui.discard.clear(); doAction({ type: 'discard', cards }); },
  'replay-done': () => doAction({ type: 'replayDone' }),
  'setup-mission': (d) => { S.ui.setup.mission = d.uid; },
  'setup-market': (d) => { S.ui.setup.market = Number(d.i); },
  'setup-go': () => doAction({ type: 'setup', mission: S.ui.setup.mission, market: S.ui.setup.market }),
  'browse-pick': (d) => { S.ui.browse = d.uid; },
  'browse-row': (d) => doAction({ type: 'magic', magic: S.game.turn.browse.magic, partner: { from: 'deck', card: S.ui.browse }, row: rowArg(d.row) }),
  'browse-cancel': () => doAction({ type: 'cancelBrowse' }),
  claim: (d) => doAction({ type: 'claimMission', value: d.v === '1' }),
  'show-end': () => { S.ui.endHidden = false; },
  'hide-end': () => { S.ui.endHidden = true; },
  'download-pitches': () => downloadPitches(),
  'new-game': () => send({ type: 'newGame' }),
  rules: () => { S.ui.modal = { type: 'rules' }; },
  zoom: (d) => { S.ui.modal = { type: 'zoom', uid: d.uid }; },
  'close-modal': () => { S.ui.modal = null; },
  'toggle-log': () => { S.ui.logOpen = !S.ui.logOpen; },
  'toggle-art': () => { S.prefs.art = !S.prefs.art; store.set('tgv.art', S.prefs.art ? 'on' : 'off'); setArtConfig({ art: S.prefs.art }); },
  'skip-turn': () => { S.ui.modal = { type: 'confirm-skip' }; },
  'skip-go': () => { S.ui.modal = null; doAction({ type: 'skipTurn' }); },
  'claim-host': () => send({ type: 'claimHost' }),
  'copy-code': () => copy(S.code, 'Room code copied'),
  'copy-link': () => copy(`${location.origin}${location.pathname}#${S.code}`, 'Invite link copied'),
  'set-role': (d) => send({ type: 'role', role: d.role }),
  kick: (d) => send({ type: 'kick', seatId: d.seat }),
  start: () => send({ type: 'start' }),
  leave: () => { S.conn?.leave?.(); goHome(); },
  'scroll-to': (d) => document.getElementById(d.target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
};

function firstMatchingSupport(row) {
  if (!row) return null;
  const info = A.craftInfo(S.db, row);
  const i = S.game.market.S.findIndex((u) => u && (info.kind !== 'regular' || C(u).field === info.field));
  return i >= 0 ? i : null;
}

async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast(done); } catch { toast(text); }
    ta.remove();
  }
  render();
}

function downloadPitches() {
  const g = S.game;
  const lines = [`# The Good Ventures: pitches`, '', `Global Problem: ${title(g.problem)}`, ''];
  for (const p of g.pitches) {
    if (p.result === 'cancelled') continue;
    const cards = ROW_SLOTS.map((s) => p.cards[s] && `${DECKS[s].name}: ${title(p.cards[s])}`).filter(Boolean);
    lines.push(`## ${nameOf(p.player)}, company ${p.row} (${p.result})`, '');
    lines.push(...cards.map((c) => `- ${c}`));
    if (p.combos?.length) lines.push(`- Magic: ${p.combos.map(title).join(', ')}`);
    if (p.risk) lines.push(`- Risk faced: ${title(p.risk)}`);
    lines.push(`- Support: ${title(p.support)} (${fieldName(p.field)})`, '');
    if (p.text) lines.push(...p.text.split('\n').map((l) => `> ${l}`), '');
  }
  if (DEMO) { copy(lines.join('\n'), 'Pitches copied as text'); return; } // the preview frame blocks downloads
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `good-ventures-pitches-${S.code || 'game'}.md`;
  document.body.appendChild(a); a.click(); a.remove();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
  const fn = HANDLERS[el.dataset.act];
  if (!fn) return;
  const out = fn(el.dataset);
  if (!(out instanceof Promise)) render();
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target.dataset.form;
  if (form === 'create') createRoom();
  if (form === 'join') joinRoom();
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'h-name') S.home.name = t.value;
  else if (t.id === 'h-code') { t.value = t.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); S.home.code = t.value; }
  else if (t.id === 'pitch-text') S.ui.pitch.text = t.value;
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.name === 'role-create') S.home.roleCreate = t.value;
  else if (t.name === 'role-join') S.home.roleJoin = t.value;
  else if (t.id === 'set-missions') send({ type: 'settings', missions: t.checked });
  else if (t.id === 'set-problem') send({ type: 'settings', problem: t.value || null });
  else if (t.id === 'local-seat') { S.follow = false; S.conn.setSeat(Number(t.value)); }
  else if (t.id === 'local-follow') { S.follow = t.checked; followSeat(); }
  else return;
  render();
});

const zoomFromEvent = (e) => {
  const el = e.target.closest('[data-uid]');
  if (!el || !S.db || !C(el.dataset.uid) || el.closest('.modal')) return false;
  e.preventDefault();
  S.ui.modal = { type: 'zoom', uid: el.dataset.uid };
  render();
  return true;
};
document.addEventListener('contextmenu', zoomFromEvent);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (S.ui.modal) S.ui.modal = null;
  else S.ui.sel = null;
  render();
});

// ------------------------------------------------------------ rendering

function render() {
  const focus = document.activeElement;
  const fid = focus?.id;
  const sel = fid && 'selectionStart' in focus ? [focus.selectionStart, focus.selectionEnd] : null;
  const scroller = document.querySelector('.modal-body');
  const modalScroll = scroller ? scroller.scrollTop : 0;

  let html;
  if (S.screen === 'home' || !S.lobby) html = homeHTML();
  else if (S.game) html = gameHTML();
  else html = lobbyHTML();
  root.innerHTML = html + modalHTML() + toastHTML();

  if (fid) {
    const el = document.getElementById(fid);
    if (el) { el.focus({ preventScroll: true }); if (sel) try { el.setSelectionRange(...sel); } catch {} }
  }
  const scroller2 = document.querySelector('.modal-body');
  if (scroller2 && modalScroll) scroller2.scrollTop = modalScroll;
}

const btn = (label, act, opts = {}) =>
  `<button type="button" class="btn ${opts.cls || ''}" data-act="${act}" ${opts.data || ''} ${opts.disabled ? 'disabled' : ''}>${label}</button>`;

function toastHTML() {
  return S.toast ? `<div class="toast" role="status">${esc(S.toast.text)}</div>` : '';
}

// ---------------- home

function homeHTML() {
  const h = S.home;
  const busy = h.busy ? 'disabled' : '';
  const roles = (name, value) => `
    <div class="seg" role="radiogroup">
      <label><input type="radio" name="${name}" value="player" ${value === 'player' ? 'checked' : ''}> I'm playing</label>
      <label><input type="radio" name="${name}" value="spectator" ${value === 'spectator' ? 'checked' : ''}> I'm facilitating</label>
    </div>`;
  const online = DEMO ? `
      <section class="home-demo">
        <h2>Test it on one screen</h2>
        <p>This preview runs the whole game in your browser. Each seat takes its turn on this screen, and the view switches to whoever acts next. Online rooms with codes work once the game is deployed to Cloudflare.</p>
      </section>` : `
      <form class="home-panel" data-form="create">
        <h2>Start a room</h2>
        <p>You'll get a short code for the others to join with.</p>
        ${roles('role-create', h.roleCreate)}
        <button class="btn primary" ${busy}>Create a room</button>
      </form>
      <form class="home-panel" data-form="join">
        <h2>Join a room</h2>
        <label class="field">Room code<input id="h-code" value="${esc(h.code)}" maxlength="8" autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text" placeholder="ABCDE"></label>
        ${roles('role-join', h.roleJoin)}
        <button class="btn primary" ${busy}>Join room</button>
      </form>`;
  return `<main class="home">
    <header class="home-hero">
      <h1 class="wordmark"><span>The Good</span><span>Ventures</span></h1>
      <p class="tagline">Found companies that put people and the planet first. Pitch them to the table, tackle a Global Problem together, and see who becomes the top Regenerative Entrepreneur.</p>
      <p class="facts">For 3 to 5 players, about 90 minutes. Talk over your own video call while you play here.</p>
    </header>
    <section class="home-main">
      ${DEMO ? '' : `<label class="field name-field">Your name<input id="h-name" value="${esc(h.name)}" maxlength="24" autocomplete="nickname" placeholder="How the table will see you"></label>`}
      ${h.error ? `<p class="form-error" role="alert">${esc(h.error)}</p>` : ''}
      <div class="home-panels">${online}</div>
      <div class="home-local">
        <span>${DEMO ? 'Start a test game with' : 'Try it alone first, all seats on this screen:'}</span>
        ${[3, 4, 5].map((n) => btn(`${n} players`, 'local', { data: `data-n="${n}"`, cls: DEMO ? 'primary' : '' })).join('')}
      </div>
    </section>
    <footer class="home-foot">
      <p>The Good Ventures © 2025 Antonios Triantafyllakis, Vivien Farkas, Ireneusz Głuski. A Gamification Global game, licensed CC BY-NC-SA 4.0. The online version is open source under AGPL-3.0${S.config.sourceUrl ? `: <a href="${esc(S.config.sourceUrl)}" target="_blank" rel="noopener">source code</a>` : ''}.</p>
    </footer>
  </main>`;
}

// ---------------- lobby

function lobbyHTML() {
  const L = S.lobby;
  const players = L.seats.filter((s) => s.role === 'player');
  const watchers = L.seats.filter((s) => s.role === 'spectator');
  const me = L.seats.find((s) => s.id === L.you);
  const seatLi = (s) => `<li>
      <span class="dot ${s.connected ? 'on' : 'off'}" title="${s.connected ? 'Connected' : 'Disconnected'}"></span>
      <span class="sname">${esc(s.name)}${s.id === L.you ? ' (you)' : ''}</span>
      ${s.id === L.hostId ? '<span class="tag">Host</span>' : ''}
      ${isHost() && s.id !== L.you ? btn('Remove', 'kick', { cls: 'small ghost', data: `data-seat="${s.id}"` }) : ''}
    </li>`;
  const problems = (S.db?.decks.G || []).map((u) => `<option value="${u}" ${L.settings.problem === u ? 'selected' : ''}>${esc(title(u))}</option>`).join('');
  const n = players.length;
  const ready = n >= RULES.minPlayers && n <= RULES.maxPlayers;
  const settings = isHost() ? `
      <label class="check"><input type="checkbox" id="set-missions" ${L.settings.missions ? 'checked' : ''}> Play with Secret Missions <small>Leave them out for your first few games.</small></label>
      <label class="field">Global Problem
        <select id="set-problem"><option value="">Draw one at random</option>${problems}</select>
      </label>
      ${btn(ready ? 'Start the game' : `Waiting for ${RULES.minPlayers}–${RULES.maxPlayers} players`, 'start', { cls: 'primary big', disabled: !ready })}`
    : `<p>Secret Missions: ${L.settings.missions ? 'on' : 'off'}. Global Problem: ${L.settings.problem ? esc(title(L.settings.problem)) : 'drawn at random'}.</p>
       <p class="muted">The host starts the game once ${RULES.minPlayers}–${RULES.maxPlayers} players have joined.</p>`;
  const hostAway = L.hostId && !L.seats.find((s) => s.id === L.hostId)?.connected;
  return `<main class="lobby">
    ${statusBanner()}
    <header class="lobby-top">
      <span class="wordmark small"><span>The Good</span><span>Ventures</span></span>
      ${btn('Leave room', 'leave', { cls: 'ghost' })}
    </header>
    <section class="lobby-code">
      <h1>Room <span class="code">${esc(L.code)}</span></h1>
      <p>Others join from the game page with this code. Talk on your own video call while you play.</p>
      <div class="btn-row">${btn('Copy code', 'copy-code')}${btn('Copy invite link', 'copy-link')}</div>
    </section>
    <section class="lobby-grid">
      <div class="lobby-box">
        <h2>Players <span class="muted">${n} of ${RULES.maxPlayers}</span></h2>
        <ul class="seats">${players.map(seatLi).join('') || '<li class="muted">Nobody yet</li>'}</ul>
        <h2>Watching</h2>
        <ul class="seats">${watchers.map(seatLi).join('') || '<li class="muted">Nobody is watching</li>'}</ul>
        ${me ? `<p>${me.role === 'player' ? btn('Watch instead of playing', 'set-role', { cls: 'ghost', data: 'data-role="spectator"' }) : btn('Play instead of watching', 'set-role', { cls: 'ghost', data: 'data-role="player"' })}</p>` : ''}
      </div>
      <div class="lobby-box">
        <h2>Game settings</h2>
        ${settings}
        ${hostAway && !isHost() ? `<p class="muted">The host has disconnected. ${btn('Become the host', 'claim-host', { cls: 'small' })}</p>` : ''}
      </div>
    </section>
  </main>`;
}

function statusBanner() {
  if (S.local || S.status === 'online' || S.status === 'idle') return '';
  const text = S.status === 'closed' ? 'Disconnected from the room.' : 'Connection lost. Reconnecting…';
  return `<div class="banner" role="status">${text}</div>`;
}

// ---------------- game

function turnText() {
  const g = S.game;
  if (g.phase === 'setup') return g.setupPlayer === meIdx() ? 'Your setup' : `${esc(nameOf(g.setupPlayer))} is setting up`;
  if (g.phase === 'ended') return 'Game over';
  const p = g.turn.player;
  const left = plural(g.turn.actionsLeft, 'action');
  return p === meIdx() ? `Your turn: ${left} left` : `${esc(nameOf(p))}'s turn: ${left} left`;
}

function gameHTML() {
  const g = S.game;
  const order = g.order.length ? g.order : g.players.map((_, i) => i);
  const mine = meIdx();
  const others = order.filter((i) => i !== mine);
  const localBar = S.local ? `
    <label class="localseat">Seat
      <select id="local-seat">${g.players.map((p, i) => `<option value="${i}" ${i === mine ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
    </label>
    <label class="check small" title="Switch seats automatically to whoever acts next"><input type="checkbox" id="local-follow" ${S.follow ? 'checked' : ''}> Follow turns</label>` : '';
  const hostTools = isHost() && g.phase === 'play' && !S.local ? btn('Skip turn', 'skip-turn', { cls: 'small ghost' }) : '';
  const hostAway = S.lobby.hostId && !seatOnline(S.lobby.hostId) && !isHost() && !S.local ? btn('Become host', 'claim-host', { cls: 'small ghost' }) : '';
  return `<div class="game ${hasArt() ? 'with-art' : ''} ${mine === null ? 'spectating' : ''}">
    ${statusBanner()}
    <header class="topbar">
      <span class="wordmark small"><span>The Good</span><span>Ventures</span></span>
      <span class="room">${S.local ? 'Pass-and-play test' : `Room ${esc(S.code)}`}</span>
      <span class="turnpill ${myTurn() ? 'mine' : ''}">${turnText()}</span>
      <span class="spacer"></span>
      ${localBar}
      ${hostTools}${hostAway}
      ${S.config.imageBase ? btn(S.prefs.art ? 'Card art on' : 'Card art off', 'toggle-art', { cls: 'small ghost' }) : ''}
      ${btn(S.ui.logOpen ? 'Hide log' : 'Log', 'toggle-log', { cls: 'small ghost' })}
      ${btn('Rules', 'rules', { cls: 'small ghost' })}
      ${S.local ? btn('Quit', 'home', { cls: 'small ghost' }) : ''}
    </header>
    <div class="table ${mine === null ? 'no-mine' : ''}">
      <aside class="side">${problemHTML()}${playersHTML(order)}</aside>
      ${marketHTML()}
      ${mine !== null ? portfolioHTML(mine, true) : `<div class="spec-pfs">${others.map((i) => portfolioHTML(i, false)).join('')}</div>`}
    </div>
    ${mine !== null ? `<div class="portfolios">${others.map((i) => portfolioHTML(i, false)).join('')}</div>` : ''}
    ${S.ui.logOpen ? logHTML() : ''}
    ${dockHTML()}
  </div>`;
}

function problemHTML() {
  const g = S.game;
  const gp = C(g.problem);
  const { have } = g.problemStatus;
  const seen = {};
  const tokens = (gp.fields || []).map((f) => {
    seen[f] = (seen[f] || 0) + 1;
    const met = (have[f] || 0) >= seen[f];
    return `<li class="${met ? 'met' : ''}">${fieldChip(f)}<span class="state">${met ? 'Covered' : 'Open'}</span></li>`;
  }).join('');
  return `<section class="problem" aria-label="Global Problem">
    <h2>Global Problem</h2>
    ${cardHTML(gp, { cls: 'big', tag: 'button', attrs: `data-act="zoom" data-uid="${gp.uid}"` })}
    <ul class="needs">${tokens}</ul>
    <p class="muted small">The game ends the moment each Field above has its own complete company, whoever built it.</p>
  </section>`;
}

function marketHTML() {
  const g = S.game;
  const t = targets();
  const sel = S.ui.sel;
  const act = canAct() && !myPend('replay');
  const rows = MARKET_DECKS.map((d) => {
    const pile = g.piles[d];
    const drawable = d !== 'S';
    const pileSel = sel?.kind === 'pile' && sel.deck === d;
    const pileEl = backHTML(d, pile.draw, {
      tag: drawable && act ? 'button' : 'div',
      cls: `pile ${pileSel ? 'sel' : ''}`,
      attrs: drawable && act ? `data-act="pile" data-deck="${d}"` : '',
    });
    const cards = g.market[d].map((u, i) => {
      if (!u) return emptySlotHTML('Empty', { cls: 'mslot' });
      const isSel = sel?.kind === 'market' && sel.deck === d && sel.i === i;
      const swapT = sel?.kind === 'rowcard' && sel.slot === d && t.swapMarket.has(i);
      const setupT = g.phase === 'setup' && d === 'A' && g.setupPlayer === meIdx();
      const setupSel = setupT && S.ui.setup.market === i;
      return cardHTML(C(u), {
        tag: 'button',
        cls: `mslot ${isSel || setupSel ? 'sel' : ''} ${swapT || (setupT && !setupSel) ? 'target' : ''}`,
        attrs: `data-act="market" data-deck="${d}" data-i="${i}"`,
      });
    }).join('');
    const disc = pile.discardTop ? `<div class="discard" title="Discard pile: ${pile.discard} cards">${cardHTML(C(pile.discardTop), { cls: 'faded' })}<span class="b-count">${pile.discard}</span></div>`
      : `<div class="discard empty-disc" title="Discard pile"><span>Discard</span></div>`;
    const changeSel = sel?.kind === 'change' && sel.deck === d;
    return `<div class="mrow d-${d}">
      <span class="mrow-name">${DECKS[d].name}${d === 'S' ? '<small>Earned by pitching</small>' : ''}</span>
      ${pileEl}
      <div class="mcards">${cards}</div>
      ${disc}
      ${act ? `<button type="button" class="mchange ${changeSel ? 'sel' : ''}" data-act="change" data-deck="${d}" title="Replace this row with new cards">Change</button>` : '<span class="mchange-sp"></span>'}
    </div>`;
  }).join('');
  return `<section class="board" aria-label="Open Market"><h2>Open Market</h2>${rows}</section>`;
}

function playersHTML(order) {
  const g = S.game;
  const items = order.map((i) => {
    const pl = g.players[i];
    const turn = g.phase === 'play' && g.turn.player === i;
    const sc = pl.score;
    const breakdown = `For the Problem ${sc.contributing}, other companies ${sc.otherComplete}, Craft Fields ${sc.craftField}, Risks overcome ${sc.mitigatedRisk}, Magic ${sc.magicCombo}, most incompletes ${sc.mostIncompletes}${g.phase === 'ended' || i === meIdx() ? `, Secret Mission ${sc.mission}` : ''}`;
    const done = pl.rows.filter(A.isComplete).length;
    return `<li class="${turn ? 'turn' : ''}">
      <span class="dot ${seatOnline(pl.id) ? 'on' : 'off'}"></span>
      <button type="button" class="pname" data-act="scroll-to" data-target="pf-${i}">${esc(pl.name)}${i === meIdx() ? ' (you)' : ''}</button>
      <span class="pmeta">${plural(done, 'company', 'companies')} complete, ${plural(pl.handCount, 'card')} in hand</span>
      <span class="pscore" title="${esc(breakdown)}">${sc.total}<small>pts</small></span>
    </li>`;
  }).join('');
  const spectators = S.lobby.seats.filter((s) => s.role === 'spectator');
  return `<section class="players" aria-label="Players">
    <h2>Players</h2>
    <ol class="plist">${items}</ol>
    ${spectators.length ? `<p class="muted small">Watching: ${spectators.map((s) => esc(s.name)).join(', ')}</p>` : ''}
    ${g.settings.missions ? '<p class="muted small">Scores shown without Secret Missions, which are revealed at the end.</p>' : ''}
  </section>`;
}

function portfolioHTML(i, mine) {
  const g = S.game;
  const pl = g.players[i];
  const t = mine ? targets() : null;
  const done = pl.rows.filter(A.isComplete).length;
  let mission = '';
  if (mine && pl.mission) {
    const st = pl.score.missionDone;
    const status = st === null ? 'the table judges it at the end' : st ? 'accomplished so far' : 'not yet';
    mission = `<button type="button" class="mission-pill" data-act="zoom" data-uid="${pl.mission}">${icon('mission')}Secret Mission: ${esc(title(pl.mission))} <span>(${status})</span></button>`;
  }
  const rows = pl.rows.map((r) => rowHTML(r, mine, t)).join('');
  const newRow = mine && t?.newRow
    ? `<button type="button" class="crow newrow target" data-act="newrow">Start a new company here</button>` : '';
  const empty = !pl.rows.length && !newRow ? '<p class="muted">No companies yet.</p>' : '';
  return `<section class="pf ${mine ? 'mine' : ''}" id="pf-${i}">
    <header class="pf-head">
      <h2>${mine ? 'Your companies' : `${esc(pl.name)}'s companies`}</h2>
      <span class="muted">${done} complete of ${pl.rows.length}</span>
      ${mission}
    </header>
    <div class="crows">${rows}${newRow}${empty}</div>
  </section>`;
}

function rowHTML(r, mine, t) {
  const g = S.game;
  const complete = A.isComplete(r);
  const ready = !complete && A.hasAllFour(r);
  const immune = A.isImmune(S.db, r);
  const info = A.craftInfo(S.db, r);
  let status = '';
  if (complete) status = `${fieldChip(r.field)}<span class="ok">Complete</span>`;
  else if (ready) status = '<span class="ready">Ready to pitch</span>';
  if (immune) status += '<span class="immune">Immune to Risk</span>';
  if (!complete && info.kind === 'joker') status += '<span class="hint">Joker Craft: pitch for any Support</span>';
  if (!complete && info.kind === 'wild') status += '<span class="hint">Principle as Craft: any Support</span>';
  const pitchBtn = mine && ready && canAct() && !myPend('replay') && actionsLeft() > 0
    ? btn('Pitch this company', 'pitch-open', { cls: 'primary small', data: `data-row="${r.id}"` }) : '';
  const slots = ROW_SLOTS.map((slot) => slotHTML(r, slot, mine, t)).join('');
  const sup = r.support
    ? `<div class="slot">${cardHTML(C(r.support), { tag: 'button', attrs: `data-act="zoom" data-uid="${r.support}"` })}</div>`
    : `<div class="slot">${emptySlotHTML(ready ? 'Pitch to earn' : 'Support', { cls: 'sup' })}</div>`;
  return `<div class="crow ${complete ? 'complete' : ''} ${ready ? 'ready' : ''}">
    <div class="crow-head"><span class="crow-n">Company ${r.id}</span>${status}<span class="spacer"></span>${pitchBtn}</div>
    <div class="crow-cards">${slots}<span class="plus" aria-hidden="true"></span>${sup}</div>
  </div>`;
}

function slotHTML(r, slot, mine, t) {
  const risk = r.risk && r.risk.slot === slot ? r.risk : null;
  const active = r.slots[slot];
  const key = `${r.id}:${slot}`;
  const sel = S.ui.sel;
  const layers = [];
  let note = '';
  if (risk) {
    if (risk.covered) layers.push(cardHTML(C(risk.covered), { cls: 'layer covered' }));
    layers.push(cardHTML(C(risk.uid), { cls: 'layer riskcard', tag: 'button', attrs: `data-act="zoom" data-uid="${risk.uid}"` }));
    if (!risk.covered && !active) note = `Waiting: disables the next ${DECKS[slot].name}`;
    else if (!active) note = `Needs a new ${DECKS[slot].name}`;
    else note = 'Risk overcome';
  }
  if (active) {
    const clickable = mine && !A.isComplete(r) && canAct();
    const isSel = sel?.kind === 'rowcard' && sel.row === r.id && sel.slot === slot;
    const target = t && (t.tuck.has(key) || t.swapHand.has(key) || t.swapRow.has(key));
    layers.push(cardHTML(C(active), {
      tag: 'button',
      cls: `layer top ${isSel ? 'sel' : ''} ${target ? 'target' : ''}`,
      attrs: clickable ? `data-act="rowcard" data-row="${r.id}" data-slot="${slot}"` : `data-act="zoom" data-uid="${active}"`,
    }));
  }
  if (!layers.length) layers.push(emptySlotHTML(DECKS[slot].name));
  const combo = active ? A.comboOn(r, active) : null;
  const tuck = combo ? `<span class="tuck" title="${esc(`${title(combo.magic)}: ${effectText(C(combo.magic))}`)}">${icon('magic')}<span>${esc(title(combo.magic))}</span></span>` : '';
  let place = '';
  if (t?.place.has(key)) {
    place = `<button type="button" class="slot-hit" data-act="place" data-row="${r.id}" aria-label="Play here as ${DECKS[slot].name}"><span>${waiting(r, slot) ? 'Play here (the Risk disables it)' : 'Play here'}</span></button>`;
  } else if (t?.move.has(key)) {
    place = `<button type="button" class="slot-hit" data-act="move" data-row="${r.id}" aria-label="Move the card here"><span>Move here</span></button>`;
  }
  return `<div class="slot ${risk ? 'has-risk' : ''} ${risk?.covered ? 'stack2' : ''} ${tuck ? 'has-tuck' : ''}" data-slot="${slot}">
    <div class="stack">${layers.join('')}</div>${tuck}${place}
    ${note ? `<span class="slot-note">${note}</span>` : ''}
  </div>`;
}

function logHTML() {
  const items = [...S.game.log].reverse().map((l) => `<li>${esc(l.text)}</li>`).join('');
  return `<aside class="logpanel" aria-label="Game log"><header><h2>What happened</h2>${btn('Close', 'toggle-log', { cls: 'small ghost' })}</header><ol>${items}</ol></aside>`;
}

// ---------------- dock: hand + contextual bar

function dockHTML() {
  const g = S.game;
  const pl = meP();
  if (!pl) {
    return `<footer class="dock spectator"><div class="bar"><p>You are watching. ${turnText()}.</p></div></footer>`;
  }
  const t = targets();
  const sel = S.ui.sel;
  const discarding = myPend('discard');
  const hand = pl.hand.map((u) => {
    const c = C(u);
    const isSel = (sel?.kind === 'hand' && sel.uid === u) || (sel?.kind === 'magic' && (sel.magic === u || sel.partner === u));
    const cls = [isSel ? 'sel' : '', t.hand.has(u) ? 'target' : '', discarding && S.ui.discard.has(u) ? 'discarding' : ''].join(' ');
    return cardHTML(c, { tag: 'button', cls, attrs: `data-act="hand" data-uid="${u}"` });
  }).join('') || '<p class="muted">Your hand is empty.</p>';
  const over = pl.hand.length > RULES.handLimit ? ' over' : '';
  return `<footer class="dock">
    <div class="hand">
      <h2>Your hand <span class="muted${over}">${plural(pl.hand.length, 'card')}, keep ${RULES.handLimit} at the end of your turn</span></h2>
      <div class="hand-cards">${hand}</div>
    </div>
    <div class="bar">${barHTML(t)}</div>
  </footer>`;
}

function selDetail(uid) {
  const c = C(uid);
  if (!c) return '';
  const fx = effectText(c);
  const more = c.details ? btn('Read more', 'zoom', { cls: 'small ghost', data: `data-uid="${esc(uid)}"` }) : '';
  return `<div class="detail"><strong>${esc(plainTitle(c.title))}</strong>${c.field ? ` ${fieldChip(c.field)}` : ''}<span>${esc(c.flavour)}</span>${fx ? `<em>${esc(fx)}</em>` : ''}${more}</div>`;
}

function barHTML(t) {
  const g = S.game;
  const pd = g.pending;
  const sel = S.ui.sel;
  const out = (text, buttons = '', extra = '') => `${extra}<p class="bar-text">${text}</p><div class="btn-row">${buttons}</div>`;

  if (g.phase === 'setup') {
    return g.setupPlayer === meIdx()
      ? out('Set up your first company in the window above.')
      : out(`${esc(nameOf(g.setupPlayer))} is choosing ${g.settings.missions ? 'a Secret Mission and ' : ''}an Audience. Your starting hand is below.`);
  }
  if (g.phase === 'ended') return out('The game is over.', btn('Show the results', 'show-end', { cls: 'primary' }));
  if (pd?.type === 'vote') {
    const pitch = g.pitches.find((p) => p.id === pd.pitch);
    const voted = pitch.votes[meIdx()] !== undefined;
    const who = pitch.player === meIdx() ? 'Your pitch is being voted on.' : `${esc(nameOf(pitch.player))} is pitching${voted ? '. You have voted.' : '. Vote when they are done.'}`;
    return out(who, S.ui.voteHidden ? btn('Show the pitch', 'show-vote', { cls: 'primary' }) : '');
  }
  if (pd?.type === 'discard') {
    if (pd.player !== meIdx()) return out(`${esc(nameOf(pd.player))} is discarding down to ${RULES.handLimit} cards.`);
    const n = S.ui.discard.size;
    return out(`Your turn is over. Choose ${plural(pd.count, 'card')} in your hand to discard.`,
      btn(`Discard ${n} of ${pd.count}`, 'discard-go', { cls: 'primary', disabled: n !== pd.count }));
  }
  if (pd?.type === 'riskChoice') {
    return pd.player === meIdx() ? out('Decide what to do with the Risk.') : out(`${esc(nameOf(pd.player))} is deciding what to do with a Risk.`);
  }
  if (pd?.type === 'replay' && pd.player !== meIdx()) return out(`${esc(nameOf(pd.player))}'s pitch was rejected. They are playing ${plural(pd.remaining, 'card')} back.`);
  if (!myTurn()) return out(`${turnText()}.`);
  if (g.turn.browse) return out('Pick a card from the deck you are browsing.');

  const replay = myPend('replay');
  const cancel = btn('Cancel', 'cancel', { cls: 'ghost' });
  const endBtn = replay ? '' : btn('End turn', 'end-turn', { cls: (g.turn.playOpen || actionsLeft() === 0) ? 'primary' : '' });

  if (!sel) {
    if (replay) {
      const canPlay = meP().hand.some((u) => C(u).kind === 'regular');
      return out(`Your pitch was rejected. Play ${plural(pd.remaining, 'card')} back onto your companies, from any in your hand. A Magic combo counts as one card. No actions are used.${RULES.rejectedPitchEndsTurn ? ' Your turn ends after that.' : ''}`,
        canPlay ? '' : btn('I have no cards to play', 'replay-done'));
    }
    const playing = g.turn.playOpen ? ' Your Play action is still open: more cards from your hand go down for free.' : '';
    return out(`${plural(actionsLeft(), 'action')} left. Pick a card in your hand, a card in the Open Market or a draw pile.${playing}`, endBtn);
  }
  if (sel.kind === 'hand') {
    const c = C(sel.uid);
    const free = replay ? 'No action used.' : g.turn.playOpen ? 'Still part of your open Play action: free.' : 'Playing uses 1 action, then more cards go down free.';
    const where = t.place.size || t.newRow ? `Click a highlighted ${DECKS[c.deck].name} slot${t.newRow ? ' or start a new company' : ''}.` : 'There is no free slot for it right now.';
    const swap = t.swapHand.size ? ' Or click a glowing card of the same type on a company to swap them (1 action).' : '';
    return out(`${where} ${free}${swap}`, cancel, selDetail(sel.uid));
  }
  if (sel.kind === 'magic') {
    const c = C(sel.magic);
    const m = c.magic;
    if (sel.partner) {
      const slot = m.type === 'transform' ? m.becomes : m.partner;
      return out(`Now click where ${esc(title(sel.partner))} goes (as a ${DECKS[slot].name}). The combo uses ${costText()}.`, cancel, selDetail(sel.magic));
    }
    const ways = [];
    if (t.hand.size) ways.push(`a ${DECKS[m.partner].name} in your hand`);
    if (t.tuck.size) ways.push(`a ${DECKS[m.partner].name} on your companies`);
    let text = ways.length ? `Magic plays in a combo. Click ${ways.join(' or ')}.` : `Magic plays in a combo with a ${DECKS[m.partner].name}. You have none to use right now.`;
    if (m.type === 'browse') text += ` Or browse the ${DECKS[m.partner].name} deck for any card.`;
    const browse = m.type === 'browse' ? btn(`Browse the ${DECKS[m.partner].name} deck (${costText()})`, 'browse', { cls: 'primary', disabled: !replay && actionsLeft() < 1 }) : '';
    return out(text, browse + cancel, selDetail(sel.magic));
  }
  if (sel.kind === 'market') {
    const uid = g.market[sel.deck][sel.i];
    return out(`Take ${esc(title(uid))} into your hand. Uses 1 action.`, btn('Take it', 'take', { cls: 'primary', disabled: actionsLeft() < 1 }) + cancel, selDetail(uid));
  }
  if (sel.kind === 'pile') {
    return out(`Draw the top ${DECKS[sel.deck].name} card without seeing it first. Uses 1 action. If it's a Risk, it hits your topmost open company at once and you keep the action.`,
      btn(`Draw a ${DECKS[sel.deck].name}`, 'draw', { cls: 'primary', disabled: actionsLeft() < 1 }) + cancel);
  }
  if (sel.kind === 'change') {
    return out(`Replace all three ${DECKS[sel.deck].name} cards in the Open Market with new ones. Uses 1 action. Any Risk revealed hits you.`,
      btn('Change the row', 'change-go', { cls: 'primary', disabled: actionsLeft() < 1 }) + cancel);
  }
  if (sel.kind === 'rowcard') {
    const r = myRow(sel.row);
    const uid = r?.slots[sel.slot];
    if (!uid) return out('', cancel);
    const combo = A.comboOn(r, uid);
    const parts = [];
    if (swappable(r, sel.slot)) {
      const where = [`a ${DECKS[sel.slot].name} in your hand`];
      if (t.swapMarket.size) where.push('in the Open Market');
      where.push('on another company, or an empty slot there to move it');
      parts.push(`To swap it (1 action), click ${where.join(', ')}.`);
      if (combo) parts.push(`Its Magic, ${esc(title(combo.magic))}, moves with it: to another company, or back to your hand.`);
    } else parts.push('This card overcame a Risk, so it stays with the Risk.');
    const unc = combo ? btn('Take back the Magic and this card (1 action)', 'uncombo', { disabled: actionsLeft() < 1 }) : '';
    return out(parts.join(' '), unc + cancel, selDetail(uid));
  }
  return out('', cancel);
}

// ---------------- modals

function modalHTML() {
  if (!S.game || S.screen !== 'room') return S.ui.modal?.type === 'rules' ? modal(rulesBody(), { title: 'How to play' }) : '';
  const g = S.game;
  const m = S.ui.modal;
  if (m?.type === 'zoom') return zoomModal(m.uid);
  if (m?.type === 'rules') return modal(rulesBody(), { title: 'How to play' });
  if (m?.type === 'confirm-skip') {
    return modal(`<p>Skip ${esc(nameOf(g.turn.player))}'s turn? Use this when a player has dropped out. Anything they were in the middle of is cancelled, and extra cards in their hand are discarded at random.</p>`,
      { title: 'Skip this turn?', buttons: btn('Skip the turn', 'skip-go', { cls: 'primary' }) + btn('Keep waiting', 'close-modal', { cls: 'ghost' }) });
  }
  if (g.phase === 'setup' && g.setupPlayer === meIdx()) return setupModal();
  if (myPend('riskChoice')) return riskModal();
  if (g.pending?.type === 'vote' && !S.ui.voteHidden) return voteModal();
  if (m?.type === 'pitch') return pitchModal(m.row);
  if (g.turn?.browse && myTurn()) return browseModal();
  if (g.phase === 'ended' && !S.ui.endHidden) return endModal();
  return '';
}

function modal(body, { title: heading, buttons = '', cls = '', close = true } = {}) {
  return `<div class="modal-wrap"><div class="modal ${cls}" role="dialog" aria-modal="true" aria-label="${esc(heading)}">
    <header class="modal-head"><h2>${esc(heading)}</h2>${close ? btn('Close', 'close-modal', { cls: 'small ghost' }) : ''}</header>
    <div class="modal-body">${body}</div>
    ${buttons ? `<footer class="modal-foot">${buttons}</footer>` : ''}
  </div></div>`;
}

function zoomModal(uid) {
  const c = C(uid);
  if (!c) return '';
  const fx = effectText(c);
  const field = c.field ? `<p>${fieldChip(c.field)}</p>` : '';
  const gp = c.fields ? `<p>Required Fields: ${c.fields.map((f) => fieldChip(f)).join(' ')}</p>` : '';
  // The Details column, when filled in, replaces the short card text here.
  const text = c.details
    ? `<div class="details">${richText(c.details)}</div>`
    : `<p>${esc(c.flavour)}</p>${fx ? `<p><strong>${esc(fx)}</strong></p>` : ''}`;
  return modal(`<div class="zoom">${cardHTML(c, { cls: 'xl' })}<div class="zoom-text">
      <h3>${esc(plainTitle(c.title))}</h3>${text}${field}${gp}
    </div></div>`, { title: c.kind === 'regular' ? DECKS[c.deck].name : c.kind === 'magic' ? 'Magic' : 'Risk' });
}

function setupModal() {
  const g = S.game;
  const su = S.ui.setup;
  const missions = g.settings.missions ? `
    <h3>Choose a Secret Mission</h3>
    <p class="muted">Keep it to yourself. It is worth ${RULES.scoring.mission} points if you accomplish it.</p>
    <div class="pick">${(g.missionOptions || []).map((u) => cardHTML(C(u), { tag: 'button', cls: su.mission === u ? 'sel' : '', attrs: `data-act="setup-mission" data-uid="${u}"` })).join('')}</div>
    ${su.mission && C(su.mission)?.details ? `<div class="details boxed"><strong>${esc(title(su.mission))}</strong>${richText(C(su.mission).details)}</div>` : ''}` : '';
  const auds = g.market.A.map((u, i) => (u ? cardHTML(C(u), { tag: 'button', cls: su.market === i ? 'sel' : '', attrs: `data-act="setup-market" data-i="${i}"` }) : '')).join('');
  const ready = su.market !== null && (!g.settings.missions || su.mission);
  return modal(`${missions}
    <h3>Choose an Audience from the Open Market</h3>
    <p class="muted">It starts your first company: who will it serve?</p>
    <div class="pick">${auds}</div>
    <h3>Your starting hand</h3>
    <div class="pick small">${meP().hand.map((u) => cardHTML(C(u))).join('')}</div>`,
  { title: 'Set up your first company', close: false, buttons: btn('Start my company', 'setup-go', { cls: 'primary', disabled: !ready }) });
}

function riskModal() {
  const pd = S.game.pending;
  const uid = pd.queue[0];
  const count = meP().rows.filter((r) => r.risk).length;
  return modal(`<div class="zoom">${cardHTML(C(uid), { cls: 'xl' })}<div class="zoom-text">
      <p>You already have ${plural(count, 'Risk')} in your companies. You can play this one too: it goes on your topmost open company, and overcoming it later is worth ${RULES.scoring.mitigatedRisk} points. Or you can discard it.</p>
    </div></div>`,
  { title: 'A third Risk', close: false, buttons: btn('Play the Risk', 'risk', { cls: 'primary', data: 'data-v="play"' }) + btn('Discard it', 'risk', { data: 'data-v="discard"' }) });
}

function rowCardsHTML(cards, combos = []) {
  return `<div class="pitch-row">${ROW_SLOTS.map((s) => (cards[s] ? cardHTML(C(cards[s]), { tag: 'button', attrs: `data-act="zoom" data-uid="${cards[s]}"` }) : '')).join('')}
    ${combos.map((u) => `<span class="tuck inline">${icon('magic')}<span>${esc(title(u))}</span></span>`).join('')}</div>`;
}

function pitchModal(rowId) {
  const g = S.game;
  const r = myRow(rowId);
  if (!r) return '';
  const info = A.craftInfo(S.db, r);
  const p = S.ui.pitch;
  const supports = g.market.S.map((u, i) => {
    if (!u) return '';
    const ok = info.kind !== 'regular' || C(u).field === info.field;
    return cardHTML(C(u), { tag: 'button', cls: `${p.support === i ? 'sel' : ''} ${ok ? '' : 'nope'}`, attrs: ok ? `data-act="pitch-support" data-i="${i}"` : 'disabled' });
  }).join('');
  const need = info.kind === 'regular'
    ? `Your Craft is ${fieldChip(info.field)}, so you need a ${esc(fieldName(info.field))} Support.`
    : 'Your Craft counts as any Field: choose any Support. The company takes its Field.';
  const none = !g.market.S.some((u) => u && (info.kind !== 'regular' || C(u).field === info.field));
  const prompts = [
    'Who is your Audience? Who does your company serve or benefit?',
    'What is your Craft? What product or service are you selling?',
    'How does your Venture earn money?',
    'Which Principle makes it good for people and the planet?',
    `How does it help solve ${plainTitle(C(g.problem).title)}?`,
  ];
  if (r.risk) prompts.push(`What did you intend, how did ${plainTitle(C(r.risk.uid).title)} disrupt it, and how did you respond?`);
  return modal(`
    ${rowCardsHTML(r.slots, r.combos.filter((c) => A.isActive(r, c.card)).map((c) => c.magic))}
    <h3>Tell your story</h3>
    <ul class="prompts">${prompts.map((q) => `<li>${esc(q)}</li>`).join('')}</ul>
    <label class="field">Write it down too (optional). The table sees it, and it is kept for the debrief.
      <textarea id="pitch-text" rows="5" maxlength="2000" placeholder="Our Audience is…">${esc(p.text)}</textarea>
    </label>
    <h3>Pitch for a Support</h3>
    <p>${need}</p>
    ${none ? '<p class="form-error">There is no matching Support in the Open Market. Close this and use Change on the Support row first (1 action).</p>' : ''}
    <div class="pick">${supports}</div>`,
  { title: `Pitch company ${rowId}`, buttons: btn('Pitch to the table (1 action)', 'pitch-send', { cls: 'primary', disabled: p.support === null || none }) + btn('Not yet', 'close-modal', { cls: 'ghost' }) });
}

function voteModal() {
  const g = S.game;
  const pitch = g.pitches.find((p) => p.id === g.pending.pitch);
  const me = meIdx();
  const voters = g.players.map((pl, i) => i).filter((i) => i !== pitch.player);
  const yes = Object.values(pitch.votes).filter(Boolean).length;
  const votes = voters.map((i) => {
    const v = pitch.votes[i];
    return `<li><span class="dot ${seatOnline(g.players[i].id) ? 'on' : 'off'}"></span>${esc(nameOf(i))}<span class="vote ${v === undefined ? '' : v ? 'yes' : 'no'}">${v === undefined ? 'thinking' : v ? 'approves' : 'rejects'}</span></li>`;
  }).join('');
  let buttons = '';
  if (me !== null && me !== pitch.player && pitch.votes[me] === undefined) {
    buttons = btn('Approve the pitch', 'vote', { cls: 'primary', data: 'data-v="1"' }) + btn('Reject it', 'vote', { data: 'data-v="0"' });
  }
  if (isHost() && !S.local) buttons += `<span class="host-tools">${btn('Approve for the table', 'force-vote', { cls: 'small ghost', data: 'data-v="1"' })}${btn('Reject for the table', 'force-vote', { cls: 'small ghost', data: 'data-v="0"' })}</span>`;
  buttons += btn('Look at the table', 'hide-vote', { cls: 'ghost' });
  const lead = pitch.player === me
    ? '<p>Tell your story to the table on your call. The others vote when you are done.</p>'
    : `<p>Listen to ${esc(nameOf(pitch.player))}'s story, then vote. Does the company make sense, and does it help with the Global Problem?</p>`;
  return modal(`${lead}
    ${rowCardsHTML(pitch.cards, pitch.combos)}
    <p>Pitching for ${esc(title(pitch.support))} ${fieldChip(pitch.field)}</p>
    ${pitch.text ? `<blockquote class="pitch-text">${esc(pitch.text).replace(/\n/g, '<br>')}</blockquote>` : ''}
    <p>Approvals: <strong>${yes} of ${pitch.needed}</strong> needed.</p>
    <ul class="votes">${votes}</ul>`,
  { title: `${pitch.player === me ? 'Your pitch' : `${nameOf(pitch.player)} is pitching`}`, close: false, buttons });
}

function browseModal() {
  const g = S.game;
  const b = g.turn.browse;
  const m = C(b.magic).magic;
  const slot = m.partner;
  const cards = (g.browseCards || []).map((u) => cardHTML(C(u), { tag: 'button', cls: S.ui.browse === u ? 'sel' : '', attrs: `data-act="browse-pick" data-uid="${u}"` })).join('');
  let rows = '';
  if (S.ui.browse) {
    const pl = meP();
    const options = pl.rows.filter((r) => !A.isComplete(r) && !r.slots[slot] && !waiting(r, slot))
      .map((r) => btn(`Company ${r.id}`, 'browse-row', { data: `data-row="${r.id}"`, cls: 'primary' }));
    if (!pl.rows.some(A.isEmptyRow)) options.push(btn('A new company', 'browse-row', { data: 'data-row="new"', cls: 'primary' }));
    rows = `<h3>Where does it go?</h3><div class="btn-row">${options.join('') || '<span class="muted">No company has a free slot for it.</span>'}</div>`;
  }
  return modal(`<p>${esc(title(b.magic))} lets you pick any ${DECKS[slot].name} from the draw pile and play it straight onto a company, in combo with the Magic. The deck is shuffled afterwards.</p>
    <div class="pick browse">${cards || '<p class="muted">The draw pile is empty.</p>'}</div>${rows}`,
  { title: `Browse the ${DECKS[slot].name} deck`, close: false, buttons: btn('Stop browsing (the action is still used)', 'browse-cancel', { cls: 'ghost' }) });
}

function endModal() {
  const g = S.game;
  const sc = g.players.map((pl, i) => ({ i, pl, s: pl.score }));
  const top = Math.max(...sc.map((x) => x.s.total));
  const winners = sc.filter((x) => x.s.total === top).map((x) => x.pl.name);
  const sorted = [...sc].sort((a, b) => b.s.total - a.s.total);
  const P = RULES.scoring;
  const cols = [
    ['contributing', `For the Problem (+${P.contributing} each)`], ['otherComplete', `Other companies (+${P.otherComplete})`],
    ['craftField', `Craft Fields (+${P.craftField})`], ['mitigatedRisk', `Risks overcome (+${P.mitigatedRisk})`],
    ['magicCombo', `Magic combos (+${P.magicCombo})`], ['mission', `Secret Mission (+${P.mission})`], ['mostIncompletes', `Most incompletes (+${P.mostIncompletes})`],
  ];
  const table = `<div class="table-wrap"><table class="scores">
    <thead><tr><th>Player</th>${cols.map(([, l]) => `<th>${esc(l)}</th>`).join('')}<th>Total</th></tr></thead>
    <tbody>${sorted.map(({ pl, s }) => `<tr class="${s.total === top ? 'win' : ''}"><th>${esc(pl.name)}</th>${cols.map(([k]) => `<td>${s[k]}</td>`).join('')}<td><strong>${s.total}</strong></td></tr>`).join('')}</tbody>
  </table></div>`;
  const missions = g.settings.missions ? `<h3>Secret Missions</h3><ul class="missions">${g.players.map((pl, i) => {
    if (!pl.mission) return '';
    const s = pl.score;
    let state;
    if (s.manualMission && s.missionDone === null) {
      state = i === meIdx() ? `<span>Did you accomplish it?</span>${btn('Yes', 'claim', { cls: 'small primary', data: 'data-v="1"' })}${btn('No', 'claim', { cls: 'small', data: 'data-v="0"' })}` : '<span class="muted">waiting for their answer</span>';
    } else state = s.missionDone ? '<span class="ok">Accomplished</span>' : '<span class="muted">Not accomplished</span>';
    return `<li><strong>${esc(pl.name)}</strong>: ${esc(title(pl.mission))} <span class="muted">${esc(C(pl.mission).flavour)}</span> ${state}</li>`;
  }).join('')}</ul>` : '';
  const pitches = g.pitches.filter((p) => p.result !== 'cancelled').length;
  const buttons = btn(`${DEMO ? 'Copy' : 'Download'} the pitches (${pitches})`, 'download-pitches', { disabled: !pitches })
    + (isHost() || S.local ? btn('Play again in this room', 'new-game', { cls: 'primary' }) : '')
    + btn('Look at the table', 'hide-end', { cls: 'ghost' })
    + (S.local ? btn('Quit', 'home', { cls: 'ghost' }) : '');
  return modal(`<p class="winner">${winners.length > 1 ? `${winners.map(esc).join(' and ')} share the win` : `${esc(winners[0])} wins`} with ${top} points.</p>
    ${table}${missions}
    <p class="muted">For the debrief: which company stories inspired you most, and which felt actually feasible?</p>`,
  { title: 'The game is over', close: false, buttons, cls: 'wide' });
}

function rulesBody() {
  const P = RULES.scoring;
  return `<div class="rules">
    <p>Build companies that solve the Global Problem. A company row needs an <b class="t-A">Audience</b>, a <b class="t-C">Craft</b>, a <b class="t-V">Venture</b> and a <b class="t-P">Principle</b>. Pitch it to the table, and if most of the other players approve, take a <b class="t-S">Support</b> of the same Field as your Craft. The company is then complete.</p>
    <h3>Your turn: ${RULES.actionsPerTurn} actions, in any mix</h3>
    <ul>
      <li><b>Draw</b> one Audience, Venture, Craft or Principle, from a draw pile (unseen) or from the Open Market.</li>
      <li><b>Play</b> any number of cards from your hand onto your companies. One card of each type per company.</li>
      <li><b>Swap</b> a card on an unfinished company with one from your hand, the Open Market or another unfinished company, or move it to an empty slot of another unfinished company. Magic moves with its card (back to your hand if the card leaves your companies). A card that overcame a Risk stays with it.</li>
      <li><b>Change</b> a whole row of the Open Market.</li>
      <li><b>Pitch</b> a company that has all four cards, if a Support of its Field is in the Open Market.</li>
    </ul>
    <p>At the end of your turn, discard down to ${RULES.handLimit} cards.</p>
    <p>If a pitch is rejected, the Audience and any Risk (with its cards) stay. Take the other cards back and play the same number of cards again right away, from any in your hand. A Magic combo counts as one card.${RULES.rejectedPitchEndsTurn ? ' Then your turn ends.' : ''}</p>
    <h3>Risks and Magic</h3>
    <p>A Risk you reveal hits your topmost unfinished company at once and disables its card of the same type. ${RULES.drawnRiskKeepsAction ? 'Drawing one from a pile does not use up your action. ' : ''}Play a new card of that type to overcome it. If you already have ${RULES.riskChoiceFrom} Risks, you may discard a new one instead.</p>
    <p>Magic is played in a combo with another card (from your hand, on your company, or from the deck for browse Magic). Each combo is one action.</p>
    <h3>Scoring</h3>
    <ul>
      <li>+${P.contributing} for each complete company in a Field the Global Problem needs, +${P.otherComplete} for any other complete company.</li>
      <li>+${P.craftField} for each different Craft Field in your companies (Jokers and Magic-changed cards don't count).</li>
      <li>+${P.mitigatedRisk} for each Risk overcome, +${P.magicCombo} for each active Magic combo.</li>
      <li>+${P.mission} for your Secret Mission, +${P.mostIncompletes} for the single player with the most unfinished companies that have an Audience.</li>
    </ul>
    <p class="muted">Tip: right-click or long-press any card to read it in full. The log shows everything that happened.</p>
    ${S.config.sourceUrl ? `<p class="muted small">This online version is open source (AGPL-3.0): <a href="${esc(S.config.sourceUrl)}" target="_blank" rel="noopener">source code</a>.</p>` : ''}
  </div>`;
}

// ------------------------------------------------------------ start

(async function init() {
  const fromHash = (location.hash || '').replace('#', '').toUpperCase();
  const params = new URLSearchParams(location.search);
  const code = (params.get('room') || fromHash).toUpperCase();
  if (DEMO) { render(); return; }
  try {
    const cfg = await (await fetch('api/config')).json();
    Object.assign(S.config, cfg);
    setArtConfig({ ...cfg, art: S.prefs.art });
  } catch {}
  if (/^[A-Z0-9]{4,8}$/.test(code)) {
    S.home.code = code;
    if (store.get(tokenKey(code))) { connect(code, { type: 'hello' }); return render(); }
  }
  if (params.get('local')) return startLocal(Number(params.get('local')) || 3);
  render();
}());
