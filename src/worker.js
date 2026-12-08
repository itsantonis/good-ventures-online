// The Good Ventures Online — server.
// One Cloudflare Worker serves the web app (from /public) and the API.
// Each game room is a Durable Object: a tiny server that exists only while the
// room is in use, holds the real game state (so hands stay private) and is
// deleted after the room has been idle for ROOM_IDLE_HOURS.

import { DurableObject } from 'cloudflare:workers';
import { buildCardDb } from '../public/js/shared/cards.js';
import { createGame, act, viewFor, GameError } from '../public/js/shared/engine.js';
import { RULES } from '../public/js/shared/rules.js';
import bundledCards from '../data/cards.csv';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0 or 1
const CODE_LENGTH = 5;
const MAX_MESSAGE = 8 * 1024;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('');
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

// ---------------------------------------------------------------- card data

let cardCache = null; // { csv, source, at }

// Card data comes from the published Google Sheet (CARDS_CSV_URL) when set,
// cached for 5 minutes; otherwise, or if the sheet can't be read, from the
// copy bundled with the code (data/cards.csv).
async function loadCards(env) {
  const url = (env.CARDS_CSV_URL || '').trim();
  if (url) {
    if (cardCache && Date.now() - cardCache.at < 5 * 60 * 1000) return cardCache;
    try {
      const res = await fetch(url, { cf: { cacheTtl: 300 } });
      if (res.ok) {
        const csv = await res.text();
        const db = buildCardDb(csv); // throws if the sheet is unusable
        if (db.decks.G.length && db.decks.A.length) {
          cardCache = { csv, source: 'sheet', at: Date.now(), warnings: db.warnings };
          return cardCache;
        }
      }
    } catch (e) { console.warn('Card sheet could not be read, using the bundled copy:', e?.message); }
  }
  return { csv: bundledCards, source: 'bundled', at: Date.now(), warnings: buildCardDb(bundledCards).warnings };
}

function publicConfig(env) {
  return {
    imageBase: (env.IMAGE_BASE_URL || '').trim(),
    imageFront: env.IMAGE_FRONT || '{id}.jpg',
    imageBack: env.IMAGE_BACK || 'back-{deck}.jpg',
    sourceUrl: (env.SOURCE_URL || '').trim(),
    minPlayers: RULES.minPlayers,
    maxPlayers: RULES.maxPlayers,
  };
}

// ---------------------------------------------------------------- Worker

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/config') return json(publicConfig(env));

    if (path === '/api/cards') {
      const { csv, source, warnings } = await loadCards(env);
      const db = buildCardDb(csv);
      return json({ source, warnings, counts: Object.fromEntries(Object.entries(db.decks).map(([d, l]) => [d, l.length])), cards: db.cards, decks: db.decks });
    }

    if (path === '/api/rooms' && request.method === 'POST') {
      for (let tries = 0; tries < 8; tries++) {
        const code = newCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch('https://room/init', { method: 'POST', body: JSON.stringify({ code }) });
        if (res.ok) return json({ code });
      }
      return json({ error: 'Could not create a room, please try again' }, 503);
    }

    const m = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4,8})\/ws$/);
    if (m) {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
      const stub = env.ROOMS.get(env.ROOMS.idFromName(m[1].toUpperCase()));
      return stub.fetch(request);
    }

    if (path.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};

// ---------------------------------------------------------------- Room

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.loaded = false;
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)');
  }

  get idleMs() { return Math.max(1, Number(this.env.ROOM_IDLE_HOURS) || 12) * 3600 * 1000; }

  read(k) {
    const row = this.ctx.storage.sql.exec('SELECT v FROM kv WHERE k = ?', k).toArray()[0];
    return row ? JSON.parse(row.v) : null;
  }
  write(k, v) { this.ctx.storage.sql.exec('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', k, JSON.stringify(v)); }

  load() {
    if (this.loaded) return;
    this.meta = this.read('meta');
    this.game = this.read('game');
    const csv = this.read('cardsCsv');
    this.db = csv ? buildCardDb(csv) : null;
    this.loaded = true;
  }

  async save() {
    this.meta.lastActive = Date.now();
    this.write('meta', this.meta);
    this.write('game', this.game);
    await this.ctx.storage.setAlarm(Date.now() + this.idleMs);
  }

  async fetch(request) {
    this.load();
    const url = new URL(request.url);
    if (url.pathname === '/init') {
      if (this.meta) return new Response('Room exists', { status: 409 });
      const { code } = await request.json();
      const cards = await loadCards(this.env);
      this.meta = {
        code, createdAt: Date.now(), lastActive: Date.now(), cardSource: cards.source,
        seats: [], hostId: null, settings: { missions: true, problem: null }, nextSeat: 1,
      };
      this.game = null;
      this.write('cardsCsv', cards.csv); // the room keeps its own copy: sheet edits don't change a running game
      this.db = buildCardDb(cards.csv);
      await this.save();
      return new Response('ok');
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ token: null });
    if (!this.meta) {
      server.send(JSON.stringify({ type: 'error', fatal: true, message: 'There is no room with that code. Check the code, or create a new room.' }));
      server.close(4004, 'Room not found');
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    this.load();
    if (!this.meta) return;
    if (Date.now() - this.meta.lastActive < this.idleMs) {
      await this.ctx.storage.setAlarm(this.meta.lastActive + this.idleMs);
      return;
    }
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(4000, 'Room closed after being idle'); } catch {} }
    await this.ctx.storage.deleteAll();
    this.loaded = false;
  }

  // ------------------------------------------------ seats and presence

  seatOf(ws) {
    const att = ws.deserializeAttachment() || {};
    return att.token ? this.meta.seats.find((s) => s.token === att.token) || null : null;
  }
  connectedIds(exclude = null) {
    const ids = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude || ws.readyState > 1) continue;
      const seat = this.seatOf(ws);
      if (seat) ids.add(seat.id);
    }
    return ids;
  }
  playerIndex(seat) {
    if (!seat || !this.game) return null;
    const i = this.game.players.findIndex((p) => p.id === seat.id);
    return i >= 0 ? i : null;
  }

  lobbyView(seat, exclude = null) {
    const online = this.connectedIds(exclude);
    return {
      code: this.meta.code,
      settings: this.meta.settings,
      started: !!this.game,
      hostId: this.meta.hostId,
      you: seat?.id || null,
      isHost: !!seat && seat.id === this.meta.hostId,
      cardSource: this.meta.cardSource,
      seats: this.meta.seats.map((s) => ({ id: s.id, name: s.name, role: s.role, connected: online.has(s.id) })),
    };
  }

  send(ws, msg) { try { ws.send(JSON.stringify(msg)); } catch {} }

  broadcast(exclude = null) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const seat = this.seatOf(ws);
      if (!seat) continue;
      const game = this.game ? viewFor(this.db, this.game, this.playerIndex(seat)) : null;
      this.send(ws, { type: 'state', lobby: this.lobbyView(seat, exclude), game });
    }
  }

  // ------------------------------------------------ messages

  async webSocketMessage(ws, raw) {
    this.load();
    if (!this.meta) return;
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    try {
      const changed = await this.handle(ws, msg);
      if (changed) { await this.save(); this.broadcast(); }
    } catch (e) {
      if (e instanceof GameError) this.send(ws, { type: 'error', message: e.message });
      else { console.error(e); this.send(ws, { type: 'error', message: 'Something went wrong on the server.' }); }
    }
  }

  async handle(ws, msg) {
    const m = this.meta;
    if (msg.type === 'ping') { this.send(ws, { type: 'pong' }); return false; }

    if (msg.type === 'hello') {
      let seat = msg.token ? m.seats.find((s) => s.token === msg.token) : null;
      if (!seat) {
        const name = String(msg.name || '').trim().slice(0, 24);
        if (!name) throw new GameError('Please enter your name');
        let role = msg.role === 'spectator' ? 'spectator' : 'player';
        if (this.game) role = 'spectator'; // the game has started: newcomers watch
        if (role === 'player' && m.seats.filter((s) => s.role === 'player').length >= RULES.maxPlayers) {
          throw new GameError(`This room already has ${RULES.maxPlayers} players. You can join as a spectator.`);
        }
        seat = { id: `s${m.nextSeat++}`, token: randomToken(), name, role, joinedAt: Date.now() };
        m.seats.push(seat);
        if (!m.hostId) m.hostId = seat.id;
      }
      ws.serializeAttachment({ token: seat.token });
      this.send(ws, { type: 'welcome', token: seat.token, seatId: seat.id, code: m.code, cards: { cards: this.db.cards, decks: this.db.decks }, config: publicConfig(this.env) });
      return true;
    }

    const seat = this.seatOf(ws);
    if (!seat) throw new GameError('Join the room first');
    const isHost = seat.id === m.hostId;
    const needHost = () => { if (!isHost) throw new GameError('Only the host can do that'); };
    const needLobby = () => { if (this.game) throw new GameError('The game has already started'); };

    switch (msg.type) {
      case 'settings': {
        needHost(); needLobby();
        if (typeof msg.missions === 'boolean') m.settings.missions = msg.missions;
        if ('problem' in msg) m.settings.problem = msg.problem && this.db.decks.G.includes(msg.problem) ? msg.problem : null;
        return true;
      }
      case 'role': {
        needLobby();
        const role = msg.role === 'spectator' ? 'spectator' : 'player';
        if (role === 'player' && seat.role !== 'player' && m.seats.filter((s) => s.role === 'player').length >= RULES.maxPlayers) {
          throw new GameError('The table is full');
        }
        seat.role = role;
        return true;
      }
      case 'rename': {
        const name = String(msg.name || '').trim().slice(0, 24);
        if (!name) throw new GameError('Please enter a name');
        seat.name = name;
        if (this.game) { const i = this.playerIndex(seat); if (i !== null) this.game.players[i].name = name; }
        return true;
      }
      case 'kick': {
        needHost(); needLobby();
        const target = m.seats.find((s) => s.id === msg.seatId);
        if (!target || target.id === seat.id) throw new GameError('You cannot remove that seat');
        m.seats = m.seats.filter((s) => s !== target);
        for (const w of this.ctx.getWebSockets()) if (this.seatOf(w) === null && (w.deserializeAttachment() || {}).token === target.token) {
          this.send(w, { type: 'error', fatal: true, message: 'The host removed you from the room.' });
          try { w.close(4001, 'Removed'); } catch {}
        }
        return true;
      }
      case 'leave': {
        needLobby();
        m.seats = m.seats.filter((s) => s !== seat);
        if (m.hostId === seat.id) m.hostId = m.seats[0]?.id || null;
        ws.serializeAttachment({ token: null });
        try { ws.close(1000, 'Left'); } catch {}
        return true;
      }
      case 'claimHost': {
        if (this.connectedIds().has(m.hostId)) throw new GameError('The host is still connected');
        m.hostId = seat.id;
        return true;
      }
      case 'start': {
        needHost(); needLobby();
        const players = m.seats.filter((s) => s.role === 'player');
        if (players.length < RULES.minPlayers || players.length > RULES.maxPlayers) {
          throw new GameError(`You need ${RULES.minPlayers}–${RULES.maxPlayers} players to start`);
        }
        this.game = createGame(this.db, { players: players.map((s) => ({ id: s.id, name: s.name })), settings: m.settings, seed: randomSeed() });
        return true;
      }
      case 'newGame': {
        needHost();
        if (this.game && this.game.phase !== 'ended') throw new GameError('Finish the current game first');
        if (this.game) {
          m.archive = (m.archive || []).slice(-4);
          m.archive.push({ endedAt: Date.now(), pitches: this.game.pitches });
        }
        this.game = null;
        // refresh card data for the next game
        const cards = await loadCards(this.env);
        this.write('cardsCsv', cards.csv);
        this.db = buildCardDb(cards.csv);
        m.cardSource = cards.source;
        return true;
      }
      case 'action': {
        if (!this.game) throw new GameError('The game has not started');
        const actor = { seat: this.playerIndex(seat), host: isHost };
        this.game = act(this.db, this.game, actor, msg.action || {});
        return true;
      }
      default:
        throw new GameError('Unknown message');
    }
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, 'Closing'); } catch {}
    this.load();
    if (this.meta) this.broadcast(ws);
  }

  async webSocketError(ws) {
    this.load();
    if (this.meta) this.broadcast(ws);
  }
}
