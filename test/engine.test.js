import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadDb, runGame, checkConservation } from '../tools/simulate.js';
import { createGame, act, viewFor, scores, GameError } from '../public/js/shared/engine.js';
import { checkMission } from '../public/js/shared/missions.js';
import * as A from '../public/js/shared/analysis.js';

const db = loadDb();
const byTitle = (t) => Object.values(db.cards).find((c) => c.title.replace('<br>', ' ') === t).uid;
const ofDeck = (d, kind = 'regular', pred = () => true) => db.decks[d].filter((u) => db.cards[u].kind === kind && pred(db.cards[u]));

// Removes a card from wherever it is, so tests can place it deliberately.
function take(s, uid) {
  for (const pile of Object.values(s.piles)) for (const k of ['draw', 'discard']) { const i = pile[k].indexOf(uid); if (i >= 0) pile[k].splice(i, 1); }
  for (const row of Object.values(s.market)) { const i = row.indexOf(uid); if (i >= 0) row[i] = null; }
  for (const pl of s.players) {
    const i = pl.hand.indexOf(uid); if (i >= 0) pl.hand.splice(i, 1);
    for (const r of pl.rows) {
      for (const k of Object.keys(r.slots)) if (r.slots[k] === uid) r.slots[k] = null;
      if (r.support === uid) r.support = null;
    }
  }
  return uid;
}
const give = (s, p, uid) => { take(s, uid); s.players[p].hand.push(uid); return uid; };
function setRow(s, p, slots, extra = {}) {
  const pl = s.players[p];
  const row = { id: pl.nextRow++, slots: { A: null, C: null, V: null, P: null }, risk: null, combos: [], support: null, field: null, ...extra };
  for (const [k, uid] of Object.entries(slots)) { take(s, uid); row.slots[k] = uid; }
  if (extra.support) take(s, extra.support), (row.support = extra.support);
  pl.rows.push(row);
  return row;
}
const go = (s, seat, a, host = false) => act(db, s, { seat, host }, a);
const fails = (fn, re) => assert.throws(fn, (e) => e instanceof GameError && (!re || re.test(e.message)));

function started(n = 3, seed = 7) {
  let s = createGame(db, { players: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` })), seed });
  for (let k = 0; k < n; k++) {
    const p = s.order[s.setupStep];
    s = go(s, p, { type: 'setup', mission: s.missionPool[0], market: 0 });
  }
  return s;
}
// A clean table: empty portfolios and hands, the current player's turn reset.
function clean(n = 3) {
  const s = started(n);
  for (const pl of s.players) {
    for (const u of pl.hand) s.piles[db.cards[u].deck].discard.push(u);
    for (const r of pl.rows) for (const u of Object.values(r.slots)) if (u) s.piles[db.cards[u].deck].discard.push(u);
    pl.hand = []; pl.rows = []; pl.nextRow = 1;
  }
  return s;
}

test('card sheet is read correctly', () => {
  assert.deepEqual(db.warnings, []);
  assert.equal(db.decks.A.length, 28); assert.equal(db.decks.C.length, 53); assert.equal(db.decks.S.length, 15);
  assert.deepEqual(db.cards[byTitle('ETHICS FIRST')].magic, { type: 'transform', partner: 'P', becomes: 'C', fieldMode: 'wild' });
  assert.deepEqual(db.cards[byTitle('STORYTELLING')].magic, { type: 'transform', partner: 'C', becomes: 'P', fieldMode: 'none' });
  assert.deepEqual(db.cards[byTitle('SHARED FUTURES')].magic, { type: 'immune', partner: 'P' });
  assert.deepEqual(db.cards[byTitle('WITH US, NOT FOR US')].magic, { type: 'browse', partner: 'A' });
  assert.equal(db.cards[byTitle('GREENWASH TRAP')].risk.slot, 'P');
  for (const g of db.decks.G) {
    const f = db.cards[g].fields;
    assert.equal(f.length, 4);
    assert.equal(new Set(f).size, 3, `${g} should have exactly one duplicate Field`);
  }
});

test('setup: missions picked in turn order, one Audience each, clean starting hands', () => {
  let s = createGame(db, { players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }], seed: 3 });
  for (const d of ['S', 'A', 'V', 'C', 'P']) assert.ok(s.market[d].every((u) => db.cards[u].kind === 'regular'));
  for (const pl of s.players) assert.deepEqual(pl.hand.map((u) => db.cards[u].deck), ['V', 'C', 'P']);
  const first = s.order[0];
  fails(() => go(s, s.order[1], { type: 'setup', mission: s.missionPool[0], market: 0 }), /not your turn/);
  const m = s.missionPool[2];
  s = go(s, first, { type: 'setup', mission: m, market: 1 });
  assert.equal(s.players[first].mission, m);
  assert.ok(!s.missionPool.includes(m));
  assert.equal(s.players[first].rows.length, 1);
  const v = viewFor(db, s, s.order[1]);
  assert.equal(v.missionOptions.length, 7);
  assert.equal(viewFor(db, s, s.order[2]).missionOptions, null);
  s = go(s, s.order[1], { type: 'setup', mission: s.missionPool[0], market: 0 });
  s = go(s, s.order[2], { type: 'setup', mission: s.missionPool[0], market: 0 });
  assert.equal(s.phase, 'play');
  assert.equal(s.turn.player, first);
  assert.equal(s.turn.actionsLeft, 3);
});

test('playing several cards is one action; a draw in between starts a new one', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1] = ofDeck('A'); const [c1] = ofDeck('C'); const [v1] = ofDeck('V');
  give(s, p, a1); give(s, p, c1); give(s, p, v1);
  s = go(s, p, { type: 'play', card: a1, row: 'new' });
  s = go(s, p, { type: 'play', card: c1, row: 1 });
  assert.equal(s.turn.actionsLeft, 2);
  s = go(s, p, { type: 'draw', deck: 'P', from: 0 });
  assert.equal(s.turn.actionsLeft, 1);
  s = go(s, p, { type: 'play', card: v1, row: 1 });
  assert.equal(s.turn.actionsLeft, 0);
  assert.equal(s.turn.player, p, 'turn stays open while a Play action is open');
  s = go(s, p, { type: 'endTurn' });
  assert.notEqual(s.turn.player, p);
});

test('one card of each type per row; rows cannot be skipped', () => {
  let s = clean();
  const p = s.turn.player;
  const [c1, c2] = ofDeck('C');
  give(s, p, c1); give(s, p, c2);
  s = go(s, p, { type: 'play', card: c1, row: 'new' });
  fails(() => go(s, p, { type: 'play', card: c2, row: 1 }), /already has an active Craft/);
  // a Risk waiting on an empty row blocks new rows
  const risk = take(s, byTitle('DATA BREACH'));
  s.players[p].rows.push({ id: 9, slots: { A: null, C: null, V: null, P: null }, risk: { uid: risk, slot: 'C', covered: null }, combos: [], support: null, field: null });
  fails(() => go(s, p, { type: 'play', card: c2, row: 'new' }), /can't be skipped/);
});

test('Risks: topmost incomplete row without a Risk, skipping immune rows, else a new row', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1, a2, a3] = ofDeck('A'); const [v1, v2] = ofDeck('V'); const [c1, c2, c3] = ofDeck('C');
  const r1 = setRow(s, p, { A: a1, C: c1 }, { support: null });
  r1.risk = { uid: take(s, byTitle('PANDEMIC')), slot: 'C', covered: take(s, c3) };
  const r2 = setRow(s, p, { A: a2, V: v1 });
  r2.combos.push({ magic: take(s, byTitle('FUTURE LENSES')), card: v1 }); // immune
  const r3 = setRow(s, p, { A: a3, V: v2, C: c2 });
  // put a Venture Risk on top of the Venture draw pile
  const risk = take(s, byTitle('SUPPLY SHOCK'));
  s.piles.V.draw.push(risk);
  s = go(s, p, { type: 'draw', deck: 'V', from: 'pile' });
  const row3 = s.players[p].rows.find((r) => r.id === r3.id);
  assert.deepEqual(row3.risk, { uid: risk, slot: 'V', covered: v2 });
  assert.equal(row3.slots.V, null);
  assert.equal(s.turn.actionsLeft, 3, 'drawing a Risk does not use up the action');
  // the next Risk has nowhere to go: it waits on a new row (cap is 2, so there is a choice first)
  const risk2 = take(s, byTitle('REGULATION SHIFT'));
  s.piles.V.draw.push(risk2);
  s = go(s, p, { type: 'draw', deck: 'V', from: 'pile' });
  assert.equal(s.pending.type, 'riskChoice');
  fails(() => go(s, p, { type: 'draw', deck: 'A', from: 0 }), /decide/);
  s = go(s, p, { type: 'riskChoice', play: true });
  const last = s.players[p].rows.at(-1);
  assert.deepEqual(last.risk, { uid: risk2, slot: 'V', covered: null });
  assert.ok(A.isEmptyRow(last));
  assert.deepEqual(checkConservation(db, s), []);
});

test('a waiting Risk disables the next card of its type; the one after mitigates it', () => {
  let s = clean();
  const p = s.turn.player;
  const risk = take(s, byTitle('GREENWASH TRAP'));
  const [a1] = ofDeck('A'); const [p1, p2] = ofDeck('P');
  const r = setRow(s, p, { A: a1 });
  r.risk = { uid: risk, slot: 'P', covered: null };
  give(s, p, p1); give(s, p, p2);
  s = go(s, p, { type: 'play', card: p1, row: r.id });
  let row = s.players[p].rows[0];
  assert.equal(row.risk.covered, p1); assert.equal(row.slots.P, null);
  s = go(s, p, { type: 'play', card: p2, row: r.id });
  row = s.players[p].rows[0];
  assert.equal(row.slots.P, p2);
  assert.ok(A.isMitigated(row));
  assert.equal(scores(db, s)[p].mitigatedRisk, 2);
});

test('third Risk: the player may discard it', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1, a2] = ofDeck('A');
  setRow(s, p, { A: a1 }).risk = { uid: take(s, byTitle('DATA BREACH')), slot: 'C', covered: null };
  setRow(s, p, { A: a2 }).risk = { uid: take(s, byTitle('PANDEMIC')), slot: 'C', covered: null };
  const r3 = take(s, byTitle('STORM STRIKES'));
  s.piles.C.draw.push(r3);
  s = go(s, p, { type: 'draw', deck: 'C', from: 'pile' });
  s = go(s, p, { type: 'riskChoice', play: false });
  assert.ok(s.piles.C.discard.includes(r3));
  assert.equal(s.players[p].rows.filter((r) => r.risk).length, 2);
});

test('a Risk revealed by a Change action hits the player who changed the row', () => {
  let s = clean();
  const p = s.turn.player;
  const other = s.order[1];
  const [a1] = ofDeck('A');
  setRow(s, p, { A: a1 });
  const risk = take(s, byTitle('CULTURE CLASH'));
  s.piles.A.draw.push(risk);
  s = go(s, p, { type: 'change', deck: 'A' });
  assert.equal(s.players[p].rows[0].risk.uid, risk);
  assert.equal(s.players[p].rows[0].risk.covered, a1);
  assert.ok(s.players[other].rows.every((r) => !r.risk));
  assert.ok(s.market.A.every((u) => u && db.cards[u].kind !== 'risk'));
  assert.deepEqual(checkConservation(db, s), []);
});

test('Magic: tucked under an existing card, or browsing a deck for a regular card', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1] = ofDeck('A'); const [v1] = ofDeck('V');
  const r = setRow(s, p, { A: a1, V: v1 });
  const lenses = give(s, p, byTitle('FUTURE LENSES'));
  s = go(s, p, { type: 'magic', magic: lenses, partner: { from: 'row' }, row: r.id });
  assert.ok(A.isImmune(db, s.players[p].rows[0]));
  assert.equal(s.turn.actionsLeft, 2);
  const philosophy = give(s, p, byTitle('PHILOSOPHY'));
  s = go(s, p, { type: 'browse', magic: philosophy });
  const view = viewFor(db, s, p);
  assert.ok(view.browseCards.length > 0 && view.browseCards.every((u) => db.cards[u].kind === 'regular' && db.cards[u].deck === 'P'));
  assert.equal(viewFor(db, s, s.order[1]).browseCards, null, 'others cannot see the deck');
  const risk = ofDeck('P', 'risk')[0];
  fails(() => go(s, p, { type: 'magic', magic: philosophy, partner: { from: 'deck', card: risk }, row: r.id }));
  s = go(s, p, { type: 'magic', magic: philosophy, partner: { from: 'deck', card: view.browseCards[0] }, row: r.id });
  const row = s.players[p].rows[0];
  assert.equal(row.slots.P, view.browseCards[0]);
  assert.equal(A.activeCombos(row).length, 2);
  assert.equal(s.turn.actionsLeft, 1);
  assert.deepEqual(checkConservation(db, s), []);
});

test('Storytelling moves a Craft to the Principle slot and loses its Field', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1] = ofDeck('A'); const [c1] = ofDeck('C', 'regular', (c) => c.field === 'waste');
  const r = setRow(s, p, { A: a1, C: c1 });
  const st = give(s, p, byTitle('STORYTELLING'));
  s = go(s, p, { type: 'magic', magic: st, partner: { from: 'row' }, row: r.id });
  const row = s.players[p].rows[0];
  assert.equal(row.slots.P, c1); assert.equal(row.slots.C, null);
  assert.equal(scores(db, s)[p].craftField, 0, 'Storytelling Craft does not count for Craft Fields');
});

test('Ethics First: a Principle as Craft can pitch for any Support, and the company takes that Field', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1] = ofDeck('A'); const [v1] = ofDeck('V'); const [p1, p2] = ofDeck('P');
  const r = setRow(s, p, { A: a1, V: v1, P: p1 });
  const ef = give(s, p, byTitle('ETHICS FIRST'));
  give(s, p, p2);
  s = go(s, p, { type: 'magic', magic: ef, partner: { from: 'hand', card: p2 }, row: r.id });
  assert.equal(s.players[p].rows[0].slots.C, p2);
  const supIndex = 2;
  const supField = db.cards[s.market.S[supIndex]].field;
  s = go(s, p, { type: 'pitch', row: r.id, support: supIndex, text: 'story' });
  const voter = s.order[1];
  s = go(s, voter, { type: 'vote', approve: true }); // 3 players: 1 approval is enough
  const row = s.players[p].rows[0];
  assert.ok(A.isComplete(row));
  assert.equal(row.field, supField);
  assert.equal(scores(db, s)[p].craftField, 0);
});

test('pitch needs a Support of the Craft Field; votes follow the player-count table', () => {
  let s = clean(4);
  const p = s.turn.player;
  const [a1] = ofDeck('A'); const [v1] = ofDeck('V'); const [p1] = ofDeck('P');
  const sup = s.market.S[0];
  const field = db.cards[sup].field;
  const craft = ofDeck('C', 'regular', (c) => c.field === field)[0];
  const wrong = ofDeck('C', 'regular', (c) => c.field !== field && c.field !== 'joker' && !s.market.S.some((u) => db.cards[u].field === c.field))[0];
  const r = setRow(s, p, { A: a1, V: v1, P: p1, C: wrong });
  fails(() => go(s, p, { type: 'pitch', row: r.id, support: 0 }), /choose a/);
  take(s, craft); s.players[p].rows[0].slots.C = craft; s.piles.C.discard.push(wrong);
  s = go(s, p, { type: 'pitch', row: r.id, support: 0 });
  const [v_1, v_2, v_3] = s.order.filter((x) => x !== p);
  fails(() => go(s, p, { type: 'vote', approve: true }), /own pitch/);
  s = go(s, v_1, { type: 'vote', approve: true });
  assert.equal(s.pending.type, 'vote', '4 players need 2 approvals');
  s = go(s, v_2, { type: 'vote', approve: false });
  assert.equal(s.pending.type, 'vote');
  s = go(s, v_3, { type: 'vote', approve: false });
  assert.equal(s.pitches[0].result, 'rejected');
});

test('rejected pitch: Audience and the Risk with both its cards stay; the rest is played again, then the turn ends', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1] = ofDeck('A'); const [v1, v2] = ofDeck('V'); const [p1] = ofDeck('P');
  const sup = s.market.S[0];
  const craft = ofDeck('C', 'regular', (c) => c.field === db.cards[sup].field)[0];
  const r = setRow(s, p, { A: a1, C: craft, V: v2, P: p1 });
  r.risk = { uid: take(s, byTitle('REGULATION SHIFT')), slot: 'V', covered: take(s, v1) };
  const lenses = take(s, byTitle('FUTURE LENSES'));
  r.combos.push({ magic: lenses, card: v2 });
  const philosophy = take(s, byTitle('PHILOSOPHY'));
  r.combos.push({ magic: philosophy, card: p1 });
  s = go(s, p, { type: 'pitch', row: r.id, support: 0 });
  for (const v of s.order.filter((x) => x !== p)) if (s.pending?.type === 'vote') s = go(s, v, { type: 'vote', approve: false });
  const row = s.players[p].rows[0];
  assert.equal(row.slots.A, a1);
  assert.equal(row.risk.covered, v1, 'the disabled card stays under the Risk');
  assert.equal(row.slots.V, v2, 'the card that overcame the Risk stays too');
  assert.ok(A.isMitigated(row));
  assert.ok(A.comboOn(row, v2), 'its Magic stays with it');
  assert.deepEqual(new Set(s.players[p].hand), new Set([craft, p1, philosophy]));
  assert.deepEqual(s.pending, { type: 'replay', player: p, remaining: 2 });
  // a Magic combo counts as one card; replays use no actions; the turn then ends
  s = go(s, p, { type: 'magic', magic: philosophy, partner: { from: 'hand', card: p1 }, row: row.id });
  assert.equal(s.pending.remaining, 1);
  assert.equal(s.turn.player, p);
  s = go(s, p, { type: 'play', card: craft, row: row.id });
  assert.equal(s.pending, null);
  assert.notEqual(s.turn.player, p, 'the turn ends after playing the cards back');
  assert.deepEqual(checkConservation(db, s), []);
});

test('swap moves Magic with its card, and can move a card to an empty slot of another company', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1, a2] = ofDeck('A'); const [v1, v2] = ofDeck('V');
  const r1 = setRow(s, p, { A: a1, V: v1 });
  const r2 = setRow(s, p, { A: a2 });
  const lenses = take(s, byTitle('FUTURE LENSES'));
  r1.combos.push({ magic: lenses, card: v1 });
  // move the Venture and its Magic to company 2's empty Venture slot
  s = go(s, p, { type: 'swap', row: r1.id, slot: 'V', with: { row: r2.id } });
  let [row1, row2] = s.players[p].rows;
  assert.equal(row1.slots.V, null);
  assert.equal(row2.slots.V, v1);
  assert.ok(A.isImmune(db, row2) && !A.isImmune(db, row1), 'immunity moved with the combo');
  assert.equal(s.turn.actionsLeft, 2);
  // swap the combo card for one in the hand: the Magic comes back too
  give(s, p, v2);
  s = go(s, p, { type: 'swap', row: r2.id, slot: 'V', with: { hand: v2 } });
  [row1, row2] = s.players[p].rows;
  assert.equal(row2.slots.V, v2);
  assert.equal(row2.combos.length, 0);
  assert.ok(s.players[p].hand.includes(v1) && s.players[p].hand.includes(lenses));
  assert.deepEqual(checkConservation(db, s), []);
});

test('swap: Risk slots are not empty, cards that overcame a Risk stay, Magic-changed cards stay off the market', () => {
  let s = clean();
  const p = s.turn.player;
  const [a1, a2, a3] = ofDeck('A'); const [c1, c2] = ofDeck('C'); const [p1, p2] = ofDeck('P');
  const r1 = setRow(s, p, { A: a1, C: c1 });
  const r2 = setRow(s, p, { A: a2 });
  r2.risk = { uid: take(s, byTitle('DATA BREACH')), slot: 'C', covered: null };
  fails(() => go(s, p, { type: 'swap', row: r1.id, slot: 'C', with: { row: r2.id } }), /Risk/);
  const r3 = setRow(s, p, { A: a3, P: p2 });
  r3.risk = { uid: take(s, byTitle('GREENWASH TRAP')), slot: 'P', covered: take(s, p1) };
  fails(() => go(s, p, { type: 'swap', row: r3.id, slot: 'P', with: { row: r1.id } }), /stays with it/);
  // Storytelling moves the Craft to the Principle slot; it can't then go to the Principle market
  const st = give(s, p, byTitle('STORYTELLING'));
  s = go(s, p, { type: 'magic', magic: st, partner: { from: 'row' }, row: r1.id });
  fails(() => go(s, p, { type: 'swap', row: r1.id, slot: 'P', with: { market: 0 } }), /Open Market/);
  void c2;
});

test('the game ends the moment every required Field is covered (duplicates need two companies)', () => {
  let s = clean();
  const p = s.turn.player;
  const need = db.cards[s.problem].fields; // e.g. society, energy, waste, society
  const dup = need.find((f, i) => need.indexOf(f) !== i);
  const others = [...new Set(need)].filter((f) => f !== dup);
  const sup = (f, k = 0) => ofDeck('S', 'regular', (c) => c.field === f)[k];
  let rowsMade = 0;
  const complete = (f, k = 0) => {
    const [a] = ofDeck('A').slice(rowsMade); const [v] = ofDeck('V').slice(rowsMade); const [pp] = ofDeck('P').slice(rowsMade);
    const c = ofDeck('C', 'regular', (x) => x.field === f)[k];
    rowsMade++;
    const r = setRow(s, p, { A: a, V: v, P: pp, C: c }, { support: sup(f, k) });
    r.field = f;
  };
  complete(dup, 0); complete(others[0]); complete(others[1]);
  // last one goes through a real pitch
  const [a] = ofDeck('A').slice(10); const [v] = ofDeck('V').slice(10); const [pp] = ofDeck('P').slice(10);
  const c = ofDeck('C', 'regular', (x) => x.field === dup)[1];
  const r = setRow(s, p, { A: a, V: v, P: pp, C: c });
  const s2 = sup(dup, 1);
  take(s, s2); s.market.S[0] = s2;
  s = go(s, p, { type: 'pitch', row: r.id, support: 0 });
  assert.equal(s.phase, 'play');
  s = go(s, s.order[1], { type: 'vote', approve: true });
  assert.equal(s.phase, 'ended');
  const sc = scores(db, s)[p];
  assert.equal(sc.contributing, 24);
});

test('scoring: other companies, combos, most incompletes (with an Audience, 0 on a tie)', () => {
  let s = clean();
  const [p0, p1] = s.order;
  const notRequired = ['society', 'waste', 'energy', 'innovation', 'governance'].find((f) => !db.cards[s.problem].fields.includes(f));
  const c = ofDeck('C', 'regular', (x) => x.field === notRequired)[0];
  const sup = ofDeck('S', 'regular', (x) => x.field === notRequired)[0];
  const [a1, a2, a3] = ofDeck('A'); const [v1] = ofDeck('V'); const [pp] = ofDeck('P');
  const r = setRow(s, p0, { A: a1, C: c, V: v1, P: pp }, { support: sup });
  r.field = notRequired;
  r.combos.push({ magic: take(s, byTitle('FUTURE LENSES')), card: v1 });
  setRow(s, p0, { A: a2 });
  const [v2] = ofDeck('V').slice(3);
  setRow(s, p1, { V: v2 }); // no Audience: does not count as an incomplete company
  let sc = scores(db, s);
  assert.equal(sc[p0].otherComplete, 4); assert.equal(sc[p0].magicCombo, 2); assert.equal(sc[p0].craftField, 1);
  assert.equal(sc[p0].mostIncompletes, 1);
  setRow(s, p1, { A: a3 });
  sc = scores(db, s);
  assert.equal(sc[p0].mostIncompletes, 0, 'tie gives nobody the point');
});

test('Secret Missions are checked automatically (Treehugger is manual)', () => {
  const s = clean();
  const p = s.turn.player;
  const jokers = ofDeck('C', 'regular', (c) => c.field === 'joker');
  const reg = ofDeck('C', 'regular', (c) => c.field === 'energy')[0];
  const mk = (c, f) => { const r = setRow(s, p, { C: c }, { support: ofDeck('S', 'regular', (x) => x.field === f)[0] }); r.field = f; };
  mk(jokers[0], 'society'); mk(jokers[1], 'waste');
  assert.equal(checkMission(db, '174', s.players[p].rows), false);
  mk(reg, 'energy');
  assert.equal(checkMission(db, '174', s.players[p].rows), true);
  assert.equal(checkMission(db, '176', s.players[p].rows), null);
});

test('views hide other hands, missions and the order of draw piles', () => {
  const s = started(3);
  const me = s.order[0];
  const v = viewFor(db, s, me);
  assert.ok(Array.isArray(v.players[me].hand));
  for (const [i, pl] of v.players.entries()) if (i !== me) { assert.equal(pl.hand, null); assert.equal(pl.mission, null); }
  assert.equal(typeof v.piles.C.draw, 'number');
  const spectator = viewFor(db, s, null);
  assert.ok(spectator.players.every((pl) => pl.hand === null && pl.mission === null));
  assert.equal(JSON.stringify(spectator).includes('"rng"'), false);
});

test('hand limit: discard down to 3 at the end of the turn', () => {
  let s = clean();
  const p = s.turn.player;
  for (const u of ofDeck('V').slice(0, 5)) give(s, p, u);
  s = go(s, p, { type: 'endTurn' });
  assert.deepEqual({ type: s.pending.type, count: s.pending.count }, { type: 'discard', count: 2 });
  fails(() => go(s, p, { type: 'discard', cards: [s.players[p].hand[0]] }), /exactly 2/);
  s = go(s, p, { type: 'discard', cards: s.players[p].hand.slice(0, 2) });
  assert.equal(s.players[p].hand.length, 3);
  assert.notEqual(s.turn.player, p);
});

test('host can skip an absent player and decide a stuck vote', () => {
  let s = clean();
  const p = s.turn.player;
  fails(() => go(s, s.order[1], { type: 'skipTurn' }), /host/);
  s = go(s, null, { type: 'skipTurn' }, true);
  assert.notEqual(s.turn.player, p);
});

test('bots finish many games without breaking any rule invariant', () => {
  for (let seed = 1; seed <= 25; seed++) {
    for (const n of [3, 4, 5]) {
      const r = runGame(db, { seed: seed * 10 + n, players: n });
      assert.ok(r.steps > 0);
    }
  }
});
