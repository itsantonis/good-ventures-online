// End-to-end check of the room server. Start the server first (`npm run dev`),
// then run: node test/server.e2e.mjs [http://127.0.0.1:8787]
import assert from 'node:assert/strict';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const WS = BASE.replace(/^http/, 'ws');

class Client {
  constructor(name, code) { this.name = name; this.code = code; this.msgs = []; this.waiters = []; }
  open(hello) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${WS}/api/rooms/${this.code}/ws`);
      this.ws.onopen = () => { this.ws.send(JSON.stringify(hello)); resolve(); };
      this.ws.onerror = reject;
      this.ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'welcome') this.welcome = m;
        if (m.type === 'state') this.state = m;
        if (m.type === 'error') this.lastError = m;
        this.msgs.push(m);
        this.waiters = this.waiters.filter((w) => !w(m));
      };
    });
  }
  next(pred, ms = 4000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${this.name}: timed out waiting`)), ms);
      this.waiters.push((m) => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; });
    });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  async act(action) {
    const p = this.next((m) => m.type === 'state' || m.type === 'error');
    this.send({ type: 'action', action });
    return p;
  }
  close() { this.ws.close(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // wrong code
  const ghost = new Client('ghost', 'ZZZZZ');
  const ghostErr = ghost.next((m) => m.type === 'error');
  await ghost.open({ type: 'hello', name: 'Ghost' });
  assert.match((await ghostErr).message, /no room/);

  const { code } = await (await fetch(`${BASE}/api/rooms`, { method: 'POST' })).json();
  assert.match(code, /^[A-Z2-9]{5}$/);
  const names = ['Ana', 'Ben', 'Cleo'];
  const players = names.map((n) => new Client(n, code));
  for (const c of players) {
    const w = c.next((m) => m.type === 'welcome');
    await c.open({ type: 'hello', name: c.name, role: 'player' });
    await w;
  }
  const spec = new Client('Facilitator', code);
  await spec.open({ type: 'hello', name: 'Facilitator', role: 'spectator' });
  await spec.next((m) => m.type === 'welcome');
  await sleep(150);
  const host = players[0];
  assert.equal(host.state.lobby.isHost, true);
  assert.equal(host.state.lobby.seats.length, 4);
  assert.ok(Object.keys(host.welcome.cards.cards).length > 150, 'card data delivered');

  // non-host cannot start
  players[1].send({ type: 'start' });
  await players[1].next((m) => m.type === 'error');
  host.send({ type: 'settings', missions: true });
  await host.next((m) => m.type === 'state');
  host.send({ type: 'start' });
  await host.next((m) => m.type === 'state' && m.game);
  await sleep(150);

  const bySeat = Object.fromEntries(players.map((c) => [c.welcome.seatId, c]));
  const clientFor = (game, idx) => bySeat[game.players[idx].id];

  // setup in turn order
  for (let k = 0; k < 3; k++) {
    const g = host.state.game;
    const c = clientFor(g, g.setupPlayer);
    const mine = c.state.game;
    assert.ok(Array.isArray(mine.missionOptions), 'setup player sees mission options');
    const r = await c.act({ type: 'setup', mission: mine.missionOptions[0], market: 0 });
    assert.equal(r.type, 'state', r.message);
    await sleep(100);
  }
  let g = host.state.game;
  assert.equal(g.phase, 'play');

  // hidden information
  for (const c of players) {
    const v = c.state.game;
    v.players.forEach((pl, i) => {
      if (pl.id === c.welcome.seatId) { assert.ok(Array.isArray(pl.hand)); assert.ok(pl.mission); }
      else { assert.equal(pl.hand, null); assert.equal(pl.mission, null); }
    });
  }
  assert.ok(spec.state.game.players.every((pl) => pl.hand === null && pl.mission === null), 'spectator sees no hands');
  assert.equal(JSON.stringify(spec.state).includes('"draw":['), false, 'draw piles are not revealed');

  // the wrong player cannot act
  const notTurn = players.find((c) => c.welcome.seatId !== g.players[g.turn.player].id);
  const err = await notTurn.act({ type: 'draw', deck: 'A', from: 0 });
  assert.equal(err.type, 'error');
  assert.match(err.message, /not your turn/);

  // play some turns: take a market card each action, then end the turn
  for (let t = 0; t < 6; t++) {
    g = host.state.game;
    const c = clientFor(g, g.turn.player);
    const turn = g.turn.number;
    for (let a = 0; a < 3 && host.state.game.turn.number === turn; a++) {
      const v = c.state.game;
      if (v.pending) break;
      const deck = ['A', 'V', 'C', 'P'][a];
      const idx = v.market[deck].findIndex(Boolean);
      const r = await c.act({ type: 'draw', deck, from: idx });
      assert.equal(r.type, 'state', r.message);
    }
    await sleep(80);
    let v = c.state.game;
    if (v.pending?.type === 'riskChoice') { await c.act({ type: 'riskChoice', play: true }); await sleep(50); v = c.state.game; }
    if (v.pending?.type === 'discard') {
      const me = v.players.find((pl) => pl.id === c.welcome.seatId);
      const r = await c.act({ type: 'discard', cards: me.hand.slice(0, v.pending.count) });
      assert.equal(r.type, 'state', r.message);
    }
    await sleep(80);
    assert.notEqual(host.state.game.turn.number, turn, 'turn advanced');
  }

  // reconnect with the same token: same seat, same hand
  const ben = players[1];
  const token = ben.welcome.token;
  const handBefore = ben.state.game.players.find((pl) => pl.id === ben.welcome.seatId).hand;
  ben.close();
  await sleep(200);
  assert.equal(host.state.lobby.seats.find((s) => s.id === ben.welcome.seatId).connected, false, 'presence updates on disconnect');
  const ben2 = new Client('Ben again', code);
  const w = ben2.next((m) => m.type === 'state');
  await ben2.open({ type: 'hello', token });
  await w;
  assert.equal(ben2.welcome.seatId, ben.welcome.seatId);
  assert.deepEqual(ben2.state.game.players.find((pl) => pl.id === ben2.welcome.seatId).hand, handBefore);
  await sleep(100);
  assert.equal(host.state.lobby.seats.find((s) => s.id === ben.welcome.seatId).connected, true);

  // a late joiner becomes a spectator
  const late = new Client('Late', code);
  const lw = late.next((m) => m.type === 'state');
  await late.open({ type: 'hello', name: 'Late', role: 'player' });
  const ls = await lw;
  assert.equal(ls.lobby.seats.find((s) => s.id === late.welcome.seatId).role, 'spectator');

  // host can skip a turn
  const before = host.state.game.turn.number;
  await sleep(150);
  host.send({ type: 'action', action: { type: 'skipTurn' } });
  await host.next((m) => m.type === 'state' && m.game.turn.number === before + 1);

  for (const c of [...players, spec, ben2, late]) { try { c.close(); } catch {} }
  console.log('Server end-to-end checks passed for room', code);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
