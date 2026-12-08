// Connections. RemoteConnection talks to a room on the server over a
// WebSocket and reconnects by itself. LocalConnection runs the whole game in
// this browser, for trying the game on one screen (pass-and-play).

import { createGame, act, viewFor, GameError } from './shared/engine.js';

const memory = new Map();
export const store = {
  get(k) { try { return localStorage.getItem(k) ?? memory.get(k) ?? null; } catch { return memory.get(k) ?? null; } },
  set(k, v) { memory.set(k, v); try { localStorage.setItem(k, v); } catch {} },
  del(k) { memory.delete(k); try { localStorage.removeItem(k); } catch {} },
};
export const tokenKey = (code) => `tgv.token.${code}`;

export class RemoteConnection {
  constructor({ code, onMessage, onStatus }) {
    this.code = code;
    this.onMessage = onMessage;
    this.onStatus = onStatus || (() => {});
    this.retry = 0;
    this.stopped = false;
  }

  start(hello) {
    this.hello = hello;
    this.open();
  }

  open() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/api/rooms/${encodeURIComponent(this.code)}/ws`);
    this.ws = ws;
    this.onStatus(this.retry ? 'reconnecting' : 'connecting');
    ws.onopen = () => {
      const token = store.get(tokenKey(this.code));
      ws.send(JSON.stringify(token ? { type: 'hello', token } : this.hello));
      this.onStatus('online');
      clearInterval(this.ping);
      this.ping = setInterval(() => this.send({ type: 'ping' }), 25000);
    };
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'welcome') { store.set(tokenKey(this.code), m.token); this.retry = 0; }
      if (m.type === 'error' && m.fatal) {
        this.stopped = true;
        if (/removed|no room/i.test(m.message)) store.del(tokenKey(this.code));
      }
      if (m.type !== 'pong') this.onMessage(m);
    };
    ws.onclose = () => {
      clearInterval(this.ping);
      if (this.stopped) { this.onStatus('closed'); return; }
      this.retry++;
      this.onStatus('reconnecting');
      setTimeout(() => { if (!this.stopped) this.open(); }, Math.min(10000, 600 * 2 ** Math.min(this.retry, 4)));
    };
  }

  send(msg) {
    if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify(msg)); return true; }
    return false;
  }

  leave() {
    this.send({ type: 'leave' });
    store.del(tokenKey(this.code));
    this.stop();
  }

  stop() { this.stopped = true; clearInterval(this.ping); try { this.ws?.close(); } catch {} }
}

// Pass-and-play: every seat on this screen. The game logic is the same file
// the server uses, so this is also a quick way to test rule changes.
export class LocalConnection {
  constructor({ db, onMessage, players = 3, settings = {} }) {
    this.db = db;
    this.onMessage = onMessage;
    this.count = players;
    this.settings = { missions: true, ...settings };
    this.seat = 0;
  }

  newGame() {
    const players = Array.from({ length: this.count }, (_, i) => ({ id: `local${i}`, name: `Player ${i + 1}` }));
    this.game = createGame(this.db, { players, settings: this.settings, seed: (Math.random() * 2 ** 32) >>> 0 });
  }

  start() {
    this.newGame();
    this.onMessage({ type: 'welcome', local: true, seatId: 'local0', code: 'LOCAL', cards: { cards: this.db.cards, decks: this.db.decks }, config: {} });
    this.emit();
  }

  setSeat(i) { if (i !== this.seat) { this.seat = i; this.emit(); } }

  emit() {
    const seats = this.game.players.map((p) => ({ id: p.id, name: p.name, role: 'player', connected: true }));
    this.onMessage({
      type: 'state',
      lobby: { code: 'LOCAL', local: true, settings: this.settings, started: true, hostId: seats[this.seat].id, you: seats[this.seat].id, isHost: true, seats },
      game: viewFor(this.db, this.game, this.seat),
    });
  }

  send(msg) {
    try {
      if (msg.type === 'action') this.game = act(this.db, this.game, { seat: this.seat, host: true }, msg.action);
      else if (msg.type === 'newGame') this.newGame();
      else return true;
      this.emit();
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e);
      this.onMessage({ type: 'error', message: e.message });
    }
    return true;
  }

  stop() {}
}
