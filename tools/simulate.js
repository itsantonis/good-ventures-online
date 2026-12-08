// Plays whole games with simple bots, to test the engine and to get a feel
// for game length and scores. Usage:
//   node tools/simulate.js [games=200] [players=4]
// The bots are not smart: they pitch when they can, play cards where they fit,
// and approve most pitches. Treat the numbers as rough.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildCardDb } from '../public/js/shared/cards.js';
import { createGame, act, scores, GameError } from '../public/js/shared/engine.js';
import { ROW_SLOTS, DRAW_DECKS, MARKET_DECKS } from '../public/js/shared/rules.js';
import * as A from '../public/js/shared/analysis.js';

export function loadDb() {
  const csv = readFileSync(new URL('../data/cards.csv', import.meta.url), 'utf8');
  return buildCardDb(csv);
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Every card of the dealt decks must be in exactly one place.
export function checkConservation(db, s) {
  const seen = new Map();
  const add = (u, where) => { if (!u) return; seen.set(u, (seen.get(u) || []).concat(where)); };
  for (const [d, pile] of Object.entries(s.piles)) { pile.draw.forEach((u) => add(u, `draw${d}`)); pile.discard.forEach((u) => add(u, `disc${d}`)); }
  for (const [d, row] of Object.entries(s.market)) row.forEach((u) => add(u, `market${d}`));
  s.players.forEach((pl, i) => {
    pl.hand.forEach((u) => add(u, `hand${i}`));
    for (const r of pl.rows) {
      ROW_SLOTS.forEach((sl) => add(r.slots[sl], `row${i}.${r.id}.${sl}`));
      if (r.risk) { add(r.risk.uid, `risk${i}.${r.id}`); add(r.risk.covered, `covered${i}.${r.id}`); }
      r.combos.forEach((c) => add(c.magic, `magic${i}.${r.id}`));
      add(r.support, `support${i}.${r.id}`);
    }
  });
  if (s.pending?.type === 'riskChoice') s.pending.queue.forEach((u) => add(u, 'riskQueue'));
  const problems = [];
  for (const d of ['A', 'V', 'C', 'P', 'S']) {
    for (const u of db.decks[d]) {
      const w = seen.get(u) || [];
      if (w.length !== 1) problems.push(`${u} is in ${w.length ? w.join(', ') : 'no place'}`);
    }
  }
  // combos must point at cards on the same row
  s.players.forEach((pl) => pl.rows.forEach((r) => r.combos.forEach((c) => {
    const onRow = ROW_SLOTS.some((sl) => r.slots[sl] === c.card) || r.risk?.covered === c.card;
    if (!onRow) problems.push(`combo ${c.magic} points at ${c.card}, which is not on row ${r.id}`);
  })));
  return problems;
}

function botActions(db, s, p, rnd) {
  const pl = s.players[p];
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const out = [];
  const incomplete = pl.rows.filter((r) => !A.isComplete(r));
  // pitch
  for (const r of incomplete) {
    if (!A.hasAllFour(r)) continue;
    const info = A.craftInfo(db, r);
    s.market.S.forEach((u, i) => {
      if (u && (info.kind !== 'regular' || db.cards[u].field === info.field)) out.push({ type: 'pitch', row: r.id, support: i, text: 'bot pitch' });
    });
  }
  // a full row whose Craft Field has no Support left: try another Craft
  const supportsLeft = new Set([...s.market.S, ...s.piles.S.draw, ...s.piles.S.discard].filter(Boolean).map((u) => db.cards[u].field));
  for (const r of incomplete) {
    const info = A.craftInfo(db, r);
    if (!A.hasAllFour(r) || info.kind !== 'regular' || supportsLeft.has(info.field)) continue;
    for (const h of pl.hand.filter((u) => db.cards[u].deck === 'C' && db.cards[u].kind === 'regular')) out.push({ type: 'swap', row: r.id, slot: 'C', with: { hand: h } });
    s.market.C.forEach((u, i) => { if (u && db.cards[u].kind === 'regular') out.push({ type: 'swap', row: r.id, slot: 'C', with: { market: i } }); });
    out.push({ type: 'draw', deck: 'C', from: 'pile' });
  }
  // magic
  for (const m of pl.hand.filter((u) => db.cards[u].kind === 'magic')) {
    const mm = db.cards[m].magic;
    if (s.turn.browse?.magic === m && s.piles[mm.partner].draw.length) {
      const opts = s.piles[mm.partner].draw.filter((u) => db.cards[u].kind === 'regular');
      if (opts.length) out.unshift({ type: 'magic', magic: m, partner: { from: 'deck', card: pick(opts) }, row: pick([...incomplete.map((r) => r.id), 'new']) });
    }
    for (const r of incomplete) out.push({ type: 'magic', magic: m, partner: { from: 'row' }, row: r.id });
    for (const h of pl.hand.filter((u) => db.cards[u].deck === mm.partner && db.cards[u].kind === 'regular')) {
      out.push({ type: 'magic', magic: m, partner: { from: 'hand', card: h }, row: pick([...incomplete.map((r) => r.id), 'new']) });
    }
    if (mm.type === 'browse' && rnd() < 0.3) out.push({ type: 'browse', magic: m });
  }
  // play
  for (const h of pl.hand.filter((u) => db.cards[u].kind === 'regular' && ROW_SLOTS.includes(db.cards[u].deck))) {
    const d = db.cards[h].deck;
    for (const r of incomplete) if (!r.slots[d]) out.push({ type: 'play', card: h, row: r.id });
    if (rnd() < 0.15) out.push({ type: 'play', card: h, row: 'new' });
  }
  // draw what the first incomplete row is missing
  const need = incomplete.length ? ROW_SLOTS.filter((sl) => !incomplete[0].slots[sl]) : [];
  for (const d of need.length ? need : DRAW_DECKS) {
    s.market[d].forEach((u, i) => { if (u) out.push({ type: 'draw', deck: d, from: i }); });
    out.push({ type: 'draw', deck: d, from: 'pile' });
  }
  if (rnd() < 0.1) out.push({ type: 'change', deck: pick(MARKET_DECKS) });
  if (rnd() < 0.05) for (const r of incomplete) for (const c of r.combos) out.push({ type: 'uncombo', row: r.id, card: c.card });
  if (rnd() < 0.08) for (const r of incomplete) for (const sl of ROW_SLOTS) {
    s.market[sl].forEach((u, i) => { if (u) out.push({ type: 'swap', row: r.id, slot: sl, with: { market: i } }); });
    for (const h of pl.hand) out.push({ type: 'swap', row: r.id, slot: sl, with: { hand: h } });
    for (const r2 of incomplete) out.push({ type: 'swap', row: r.id, slot: sl, with: { row: r2.id } });
  }
  out.push({ type: 'endTurn' });
  // light shuffle, keeping pitches first
  return out.map((a, i) => [a.type === 'pitch' ? -2 : (a.type === 'swap' && a.slot === 'C' && i < 40 ? -1 : (a.type === 'endTurn' ? 99 : i * 0.1 + rnd() * 3)), a]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
}

export function runGame(db, { seed = 1, players = 4, missions = true, maxSteps = 6000, strict = true } = {}) {
  const rnd = mulberry(seed * 7919 + 13);
  let s = createGame(db, { players: Array.from({ length: players }, (_, i) => ({ id: `p${i}`, name: `Bot ${i + 1}` })), settings: { missions }, seed });
  let steps = 0, errors = 0, turns = 0;
  const tryAct = (seat, a, host = false) => {
    try { s = act(db, s, { seat, host }, a); return true; } catch (e) {
      if (!(e instanceof GameError)) throw e;
      errors++; return false;
    }
  };
  while (s.phase !== 'ended' && steps < maxSteps) {
    steps++;
    if (s.phase === 'setup') {
      const p = s.order[s.setupStep];
      const opts = s.market.A.map((u, i) => (u ? i : -1)).filter((i) => i >= 0);
      tryAct(p, { type: 'setup', mission: s.missionPool[Math.floor(rnd() * s.missionPool.length)], market: opts[Math.floor(rnd() * opts.length)] });
      continue;
    }
    const pd = s.pending;
    if (pd?.type === 'vote') {
      const pitch = s.pitches.find((x) => x.id === pd.pitch);
      const voter = s.players.findIndex((_, i) => i !== pitch.player && pitch.votes[i] === undefined);
      tryAct(voter, { type: 'vote', approve: rnd() < 0.8 });
      continue;
    }
    if (pd?.type === 'riskChoice') { tryAct(pd.player, { type: 'riskChoice', play: rnd() < 0.5 }); continue; }
    if (pd?.type === 'discard') {
      const hand = [...s.players[pd.player].hand].sort(() => rnd() - 0.5);
      tryAct(pd.player, { type: 'discard', cards: hand.slice(0, pd.count) });
      continue;
    }
    const p = s.turn.player;
    const before = s.turn.number;
    if (pd?.type === 'replay') {
      const acts = botActions(db, s, p, rnd).filter((a) => a.type === 'play' || a.type === 'magic');
      let ok = false;
      for (const a of acts) if (tryAct(p, a)) { ok = true; break; }
      if (!ok && !tryAct(p, { type: 'play', card: s.players[p].hand.find((u) => db.cards[u].kind === 'regular'), row: 'new' })) tryAct(p, { type: 'replayDone' });
      continue;
    }
    if (s.turn.browse) {
      const acts = botActions(db, s, p, rnd).filter((a) => a.type === 'magic' && a.partner.from === 'deck');
      if (!acts.some((a) => tryAct(p, a))) tryAct(p, { type: 'cancelBrowse' });
      continue;
    }
    for (const a of botActions(db, s, p, rnd)) if (tryAct(p, a)) break;
    if (s.turn && s.turn.number !== before) turns++;
    if (strict) {
      const problems = checkConservation(db, s);
      if (problems.length) throw new Error(`seed ${seed} step ${steps}: ${problems.slice(0, 5).join('; ')}`);
    }
  }
  return { state: s, steps, errors, turns, ended: s.phase === 'ended', scores: scores(db, s, { final: true }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const games = Number(process.argv[2] || 200);
  const players = Number(process.argv[3] || 4);
  const db = loadDb();
  if (db.warnings.length) console.log('Card sheet warnings:', db.warnings);
  let ended = 0, turnSum = 0, rowsSum = 0, topSum = 0;
  const parts = {};
  for (let g = 1; g <= games; g++) {
    const r = runGame(db, { seed: g, players });
    if (r.ended) { ended++; turnSum += r.state.turn.number; }
    rowsSum += r.state.players.reduce((n, pl) => n + pl.rows.filter(A.isComplete).length, 0);
    topSum += Math.max(...r.scores.map((x) => x.total));
    for (const sc of r.scores) for (const [k, v] of Object.entries(sc)) if (typeof v === 'number') parts[k] = (parts[k] || 0) + v;
  }
  console.log(`${games} games, ${players} players: ${ended} ended`);
  console.log(`avg turns to end: ${(turnSum / Math.max(ended, 1)).toFixed(1)} (≈ ${(turnSum / Math.max(ended, 1) / players).toFixed(1)} rounds)`);
  console.log(`avg complete companies: ${(rowsSum / games).toFixed(1)}, avg winning score: ${(topSum / games).toFixed(1)}`);
  console.log('avg points per player by source:', Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, +(v / games / players).toFixed(2)])));
}
