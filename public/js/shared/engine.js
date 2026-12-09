// The Good Ventures — rules engine.
// Pure JavaScript with no dependencies. The server runs it to decide what
// happens; the browser runs the same file for the local test mode.
//
//   createGame(db, { players, settings, seed })  -> state
//   act(db, state, actor, action)                -> new state (throws GameError if not allowed)
//   viewFor(db, state, seat)                     -> what one player (or a spectator) may see
//   scores(db, state, { final })                 -> points per player

import { RULES, DECKS, ROW_SLOTS, DRAW_DECKS, MARKET_DECKS, FIELDS } from './rules.js';
import * as A from './analysis.js';
import { checkMission, isManualMission } from './missions.js';
import { cleanText } from './cards.js';

export class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

// ---------------------------------------------------------------- utilities

function rand(s) { // mulberry32, seeded, so a game can be replayed exactly
  let t = (s.rng = (s.rng + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffle(s, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand(s) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
const removeOne = (arr, x) => { const i = arr.indexOf(x); if (i >= 0) arr.splice(i, 1); return i >= 0; };
const title = (db, uid) => cleanText(db.cards[uid]?.title).replace(/\n/g, ' ');
const deckName = (d) => DECKS[d]?.name || d;
const fieldName = (f) => FIELDS[f]?.name || f;

function log(s, text, p = null) {
  s.log.push({ n: ++s.logSeq, text, p });
  if (s.log.length > 300) s.log.splice(0, s.log.length - 300);
}
const who = (s, p) => s.players[p].name;

function drawFrom(s, d) {
  const pile = s.piles[d];
  if (!pile.draw.length && pile.discard.length) {
    pile.draw = shuffle(s, pile.discard);
    pile.discard = [];
    log(s, `The ${deckName(d)} discard pile was shuffled into a new draw pile.`);
  }
  return pile.draw.pop() || null;
}

// During setup, Risks and Magic go back into the deck at a random position.
function setupDraw(db, s, d) {
  for (let tries = 0; tries < 300; tries++) {
    const uid = drawFrom(s, d);
    if (!uid) return null;
    if (db.cards[uid].kind === 'regular') return uid;
    const pile = s.piles[d].draw;
    pile.splice(Math.floor(rand(s) * (pile.length + 1)), 0, uid);
  }
  return null;
}

function newRow(pl) {
  const row = { id: pl.nextRow++, slots: { A: null, C: null, V: null, P: null }, risk: null, combos: [], support: null, field: null };
  pl.rows.push(row);
  return row;
}

// ---------------------------------------------------------------- setup

export function createGame(db, { players, settings = {}, seed = Date.now() }) {
  const n = players.length;
  if (n < RULES.minPlayers || n > RULES.maxPlayers) fail(`The game needs ${RULES.minPlayers}–${RULES.maxPlayers} players`);
  const s = {
    version: 1, phase: 'setup', rng: seed >>> 0,
    settings: { missions: settings.missions !== false, problem: settings.problem || null },
    players: players.map((p) => ({ id: p.id, name: p.name, hand: [], mission: null, missionClaim: null, rows: [], nextRow: 1 })),
    piles: {}, market: {}, problem: null, missionPool: [], order: [], setupStep: 0,
    turn: null, pending: null, log: [], logSeq: 0, pitches: [],
  };
  for (const d of [...DRAW_DECKS, 'S']) s.piles[d] = { draw: shuffle(s, [...db.decks[d]]), discard: [] };
  const problems = db.decks.G;
  s.problem = problems.includes(s.settings.problem) ? s.settings.problem : problems[Math.floor(rand(s) * problems.length)];
  if (s.settings.missions) {
    s.missionPool = [...db.decks.M];
    if (s.missionPool.length < n) s.settings.missions = false;
  }
  for (const d of MARKET_DECKS) {
    s.market[d] = [];
    for (let i = 0; i < RULES.marketSize; i++) s.market[d].push(setupDraw(db, s, d));
  }
  for (const pl of s.players) for (const d of ['V', 'C', 'P']) { const u = setupDraw(db, s, d); if (u) pl.hand.push(u); }
  const start = Math.floor(rand(s) * n);
  s.order = Array.from({ length: n }, (_, i) => (start + i) % n);
  log(s, `The Global Problem is ${title(db, s.problem)}. ${who(s, s.order[0])} sets up first.`);
  return s;
}

function actSetup(db, s, p, a) {
  if (p !== s.order[s.setupStep]) fail("It's not your turn to set up");
  const pl = s.players[p];
  if (s.settings.missions) {
    if (!s.missionPool.includes(a.mission)) fail('Choose a Secret Mission');
    removeOne(s.missionPool, a.mission);
    pl.mission = a.mission;
  }
  const uid = s.market.A[a.market];
  if (!uid) fail('Choose an Audience from the Open Market');
  const row = newRow(pl);
  row.slots.A = uid;
  s.market.A[a.market] = setupDraw(db, s, 'A');
  log(s, `${who(s, p)} starts a company with ${title(db, uid)}.`, p);
  s.setupStep++;
  if (s.setupStep >= s.players.length) {
    s.phase = 'play';
    startTurn(s, s.order[0]);
  }
}

function autoSetup(db, s) {
  const p = s.order[s.setupStep];
  const mission = s.settings.missions ? s.missionPool[Math.floor(rand(s) * s.missionPool.length)] : null;
  const choices = s.market.A.map((u, i) => (u ? i : -1)).filter((i) => i >= 0);
  log(s, `The host made ${who(s, p)}'s setup choices.`);
  actSetup(db, s, p, { mission, market: choices[Math.floor(rand(s) * choices.length)] });
}

// ---------------------------------------------------------------- turns

function startTurn(s, p) {
  s.turn = { player: p, actionsLeft: RULES.actionsPerTurn, playOpen: false, browse: null, number: (s.turn?.number || 0) + 1 };
  log(s, `${who(s, p)}'s turn.`, p);
}

function nextTurn(s) {
  const i = s.order.indexOf(s.turn.player);
  startTurn(s, s.order[(i + 1) % s.order.length]);
}

function endTurn(s) {
  const pl = s.players[s.turn.player];
  const extra = pl.hand.length - RULES.handLimit;
  if (extra > 0) s.pending = { type: 'discard', player: s.turn.player, count: extra };
  else nextTurn(s);
}

function inReplay(s) { return s.pending?.type === 'replay'; }

function spend(s) {
  if (inReplay(s)) {
    if (s.pending.remaining < 1) fail('You have already played back all your cards');
    s.pending.remaining--;
    return;
  }
  if (s.turn.actionsLeft < 1) fail('No actions left this turn');
  s.turn.actionsLeft--;
}

function ownRow(pl, rowId) {
  const row = pl.rows.find((r) => r.id === rowId);
  if (!row) fail('That row does not exist');
  if (A.isComplete(row)) fail('That company is complete and can no longer change');
  return row;
}

// Resolves a target row for placing a card: an existing incomplete row, or 'new'.
function targetRow(pl, rowId) {
  if (rowId === 'new') {
    if (pl.rows.some(A.isEmptyRow)) fail("Build on your empty row first — rows can't be skipped");
    return newRow(pl);
  }
  return ownRow(pl, rowId);
}

// Puts a card into a row slot. Returns 'covered' when a waiting Risk disables it.
function placeInto(row, uid, slot) {
  if (row.slots[slot]) fail(`That row already has an active ${deckName(slot)}`);
  if (row.risk && row.risk.slot === slot && !row.risk.covered) {
    row.risk.covered = uid;
    return 'covered';
  }
  row.slots[slot] = uid;
  return 'active';
}

// ---------------------------------------------------------------- Risks

function incomingRisk(db, s, p, uid) {
  const pl = s.players[p];
  const count = pl.rows.filter((r) => r.risk).length;
  if (count >= RULES.riskChoiceFrom) {
    if (s.pending?.type === 'riskChoice') s.pending.queue.push(uid);
    else s.pending = { type: 'riskChoice', player: p, queue: [uid] };
    log(s, `${who(s, p)} revealed ${title(db, uid)} and already has ${count} Risks: they choose to play or discard it.`, p);
    return;
  }
  placeRisk(db, s, p, uid);
}

function placeRisk(db, s, p, uid) {
  const pl = s.players[p];
  const slot = db.cards[uid].risk.slot;
  let row = pl.rows.find((r) => !A.isComplete(r) && !r.risk && !A.isImmune(db, r));
  const fresh = !row;
  if (!row) row = newRow(pl);
  const covered = row.slots[slot] || null;
  row.slots[slot] = null;
  row.risk = { uid, slot, covered };
  const where = fresh ? 'a new row (it will disable the next card played there)' : `row ${row.id}`;
  log(s, `Risk! ${title(db, uid)} hits ${who(s, p)}'s ${where}${covered ? `, disabling ${title(db, covered)}` : ''}.`, p);
}

function refillSlot(db, s, d, i, p) {
  for (let guard = 0; guard < 200; guard++) {
    const uid = drawFrom(s, d);
    if (!uid) { s.market[d][i] = null; return; }
    if (db.cards[uid].kind === 'risk') { incomingRisk(db, s, p, uid); continue; }
    s.market[d][i] = uid;
    return;
  }
}

// ---------------------------------------------------------------- actions

function actDraw(db, s, p, a) {
  const d = a.deck;
  if (!DRAW_DECKS.includes(d)) fail('You can draw Audience, Venture, Craft or Principle cards');
  const pl = s.players[p];
  if (a.from === 'pile') {
    if (!s.piles[d].draw.length && !s.piles[d].discard.length) fail(`The ${deckName(d)} deck is empty`);
    spend(s);
    const uid = drawFrom(s, d);
    if (db.cards[uid].kind === 'risk') {
      if (RULES.drawnRiskKeepsAction) s.turn.actionsLeft++;
      log(s, `${who(s, p)} drew from the ${deckName(d)} pile and revealed a Risk${RULES.drawnRiskKeepsAction ? ' (the action is not used up)' : ''}.`, p);
      incomingRisk(db, s, p, uid);
    } else {
      pl.hand.push(uid);
      log(s, `${who(s, p)} drew a ${deckName(d)} card from the pile.`, p);
    }
  } else {
    const i = Number(a.from);
    const uid = s.market[d]?.[i];
    if (!uid) fail('There is no card there');
    spend(s);
    s.market[d][i] = null;
    pl.hand.push(uid);
    log(s, `${who(s, p)} took ${title(db, uid)} from the Open Market.`, p);
    refillSlot(db, s, d, i, p);
  }
}

function actPlay(db, s, p, a) {
  const pl = s.players[p];
  const uid = a.card;
  if (!pl.hand.includes(uid)) fail('That card is not in your hand');
  const c = db.cards[uid];
  if (c.kind === 'magic') fail('Magic can only be played in a combo');
  if (c.kind !== 'regular' || !ROW_SLOTS.includes(c.deck)) fail('That card cannot be played onto a row');
  if (a.row !== 'new') {
    const row = ownRow(pl, a.row);
    if (row.slots[c.deck]) fail(`That row already has an active ${deckName(c.deck)} (use Swap to replace it)`);
  }
  if (inReplay(s) || !s.turn.playOpen) spend(s);
  const row = targetRow(pl, a.row);
  removeOne(pl.hand, uid);
  const outcome = placeInto(row, uid, c.deck);
  if (!inReplay(s)) s.turn.playOpen = true;
  log(s, outcome === 'covered'
    ? `${who(s, p)} played ${title(db, uid)} on row ${row.id}; the waiting Risk disabled it.`
    : `${who(s, p)} played ${title(db, uid)} on row ${row.id}.`, p);
}

function actBrowse(db, s, p, a) {
  const pl = s.players[p];
  const m = db.cards[a.magic]?.magic;
  if (!pl.hand.includes(a.magic) || !m) fail('That Magic is not in your hand');
  if (m.type !== 'browse') fail('That Magic does not let you browse a deck');
  spend(s);
  s.turn.playOpen = false;
  s.turn.browse = { magic: a.magic, deck: m.partner };
  log(s, `${who(s, p)} plays ${title(db, a.magic)} and browses the ${deckName(m.partner)} deck.`, p);
}

function actMagic(db, s, p, a) {
  const pl = s.players[p];
  const muid = a.magic;
  if (!pl.hand.includes(muid)) fail('That Magic is not in your hand');
  const m = db.cards[muid].magic;
  if (!m) fail('This Magic card has no readable effect');
  const pt = a.partner || {};
  let row, partner, outcomeText;

  if (pt.from === 'row') {
    row = ownRow(pl, a.row);
    partner = row.slots[m.partner];
    if (!partner || db.cards[partner].deck !== m.partner) fail(`That row has no active ${deckName(m.partner)} to tuck it under`);
    if (A.comboOn(row, partner)) fail('That card already has a Magic');
    if (m.type === 'transform') {
      if (A.isMitigator(row, partner)) fail('That card is holding off a Risk and cannot move');
      if (row.slots[m.becomes]) fail(`That row already has an active ${deckName(m.becomes)}`);
      if (row.risk && row.risk.slot === m.becomes && !row.risk.covered) fail(`A waiting Risk would disable it as a ${deckName(m.becomes)}`);
    }
    if (s.turn.browse) fail('Choose a card from the deck you are browsing');
    spend(s);
    if (m.type === 'transform') { row.slots[m.partner] = null; row.slots[m.becomes] = partner; }
    outcomeText = `tucked under ${title(db, partner)} on row ${row.id}`;
  } else if (pt.from === 'hand' || pt.from === 'deck') {
    partner = pt.card;
    const pc = db.cards[partner];
    if (!pc || pc.kind !== 'regular' || pc.deck !== m.partner) fail(`This Magic combos with a ${deckName(m.partner)} card`);
    if (pt.from === 'hand') {
      if (!pl.hand.includes(partner) || partner === muid) fail('That card is not in your hand');
      if (s.turn.browse) fail('Choose a card from the deck you are browsing');
    } else {
      if (m.type !== 'browse') fail('Only browse-deck Magic can take a card from the deck');
      if (s.turn.browse?.magic !== muid) fail('Browse the deck first');
      if (!s.piles[m.partner].draw.includes(partner)) fail('That card is not in the draw pile');
    }
    const slot = m.type === 'transform' ? m.becomes : m.partner;
    if (a.row !== 'new') {
      const r = ownRow(pl, a.row);
      if (r.slots[slot]) fail(`That row already has an active ${deckName(slot)}`);
      if (r.risk && r.risk.slot === slot && !r.risk.covered) fail('A waiting Risk would disable that card: play a regular card there first');
    }
    if (pt.from === 'hand') spend(s);
    row = targetRow(pl, a.row);
    if (pt.from === 'hand') removeOne(pl.hand, partner);
    else { removeOne(s.piles[m.partner].draw, partner); shuffle(s, s.piles[m.partner].draw); s.turn.browse = null; }
    placeInto(row, partner, slot);
    outcomeText = `with ${title(db, partner)}${pt.from === 'deck' ? ' from the deck' : ''} on row ${row.id}`;
  } else fail('Choose a card to combo the Magic with');

  removeOne(pl.hand, muid);
  row.combos.push({ magic: muid, card: partner });
  if (!inReplay(s)) s.turn.playOpen = false;
  log(s, `${who(s, p)} played the Magic ${title(db, muid)} ${outcomeText}.`, p);
}

// A card on a company that Swap may move. Magic tucked under it moves with it.
// The cards that belong to a Risk (the one it disabled and the one that
// overcame it) stay with the Risk.
function movable(row, slot) {
  const uid = row.slots[slot];
  if (!uid) fail(`That company has no active ${deckName(slot)} to swap`);
  if (A.isMitigator(row, uid)) fail('That card overcame a Risk and stays with it');
  return uid;
}

function detachCombo(row, uid) {
  const combo = A.comboOn(row, uid);
  if (combo) row.combos = row.combos.filter((c) => c !== combo);
  return combo;
}

// Rows left with nothing on them disappear.
function dropIfEmpty(pl, row) {
  if (A.isEmptyRow(row) && !row.risk) pl.rows = pl.rows.filter((r) => r !== row);
}

function actSwap(db, s, p, a) {
  const pl = s.players[p];
  const slot = a.slot;
  if (!ROW_SLOTS.includes(slot)) fail('Choose a card on one of your companies');
  const r1 = ownRow(pl, a.row);
  const u1 = movable(r1, slot);
  const magicNote = (combo, where) => (combo ? `, and ${title(db, combo.magic)} ${where}` : '');
  const w = a.with || {};
  if (w.hand) {
    const c = db.cards[w.hand];
    if (!pl.hand.includes(w.hand) || c.kind !== 'regular' || c.deck !== slot) fail(`Swap with a ${deckName(slot)} card from your hand`);
    spend(s);
    const combo = detachCombo(r1, u1);
    pl.hand[pl.hand.indexOf(w.hand)] = u1;
    if (combo) pl.hand.push(combo.magic);
    r1.slots[slot] = w.hand;
    log(s, `${who(s, p)} swapped ${title(db, u1)} for ${title(db, w.hand)} from their hand${magicNote(combo, 'went back to their hand with it')}.`, p);
  } else if (w.market !== undefined && w.market !== null) {
    const u2 = s.market[slot]?.[w.market];
    if (!u2 || db.cards[u2].kind !== 'regular') fail(`Swap with a ${deckName(slot)} card in the Open Market`);
    if (db.cards[u1].deck !== slot) fail('A card changed by Magic cannot go to the Open Market');
    spend(s);
    const combo = detachCombo(r1, u1);
    if (combo) pl.hand.push(combo.magic);
    s.market[slot][w.market] = u1;
    r1.slots[slot] = u2;
    log(s, `${who(s, p)} swapped ${title(db, u1)} with ${title(db, u2)} from the Open Market${magicNote(combo, 'went back to their hand')}.`, p);
  } else if (w.row !== undefined && w.row !== null) {
    const r2 = ownRow(pl, w.row);
    if (r2 === r1) fail('Choose a different company');
    if (r2.slots[slot]) {
      const u2 = movable(r2, slot);
      spend(s);
      const c1 = detachCombo(r1, u1);
      const c2 = detachCombo(r2, u2);
      r1.slots[slot] = u2;
      r2.slots[slot] = u1;
      if (c1) r2.combos.push(c1);
      if (c2) r1.combos.push(c2);
      log(s, `${who(s, p)} swapped the ${deckName(slot)} cards of companies ${r1.id} and ${r2.id}.`, p);
    } else {
      if (r2.risk && r2.risk.slot === slot) fail(`Company ${r2.id} has a Risk on its ${deckName(slot)}: overcome it with a new card from your hand`);
      spend(s);
      const combo = detachCombo(r1, u1);
      r1.slots[slot] = null;
      r2.slots[slot] = u1;
      if (combo) r2.combos.push(combo);
      log(s, `${who(s, p)} moved ${title(db, u1)} from company ${r1.id} to company ${r2.id}${magicNote(combo, 'moved with it')}.`, p);
      dropIfEmpty(pl, r1);
    }
  } else fail('Choose what to swap with');
  s.turn.playOpen = false;
}

function actChange(db, s, p, a) {
  const d = a.deck;
  if (!MARKET_DECKS.includes(d)) fail('Choose an Open Market row');
  spend(s);
  s.turn.playOpen = false;
  log(s, `${who(s, p)} changed the ${deckName(d)} row of the Open Market.`, p);
  for (let i = 0; i < s.market[d].length; i++) {
    const uid = s.market[d][i];
    if (uid) s.piles[db.cards[uid].deck].discard.push(uid);
    s.market[d][i] = null;
  }
  for (let i = 0; i < s.market[d].length; i++) refillSlot(db, s, d, i, p);
}

function actUncombo(db, s, p, a) {
  const pl = s.players[p];
  const row = ownRow(pl, a.row);
  const combo = A.comboOn(row, a.card);
  if (!combo || !A.isActive(row, a.card)) fail('There is no active Magic combo on that card');
  spend(s);
  s.turn.playOpen = false;
  for (const slot of ROW_SLOTS) if (row.slots[slot] === combo.card) row.slots[slot] = null;
  row.combos = row.combos.filter((c) => c !== combo);
  pl.hand.push(combo.magic, combo.card);
  if (A.isEmptyRow(row) && !row.risk) pl.rows = pl.rows.filter((r) => r !== row);
  log(s, `${who(s, p)} took ${title(db, combo.magic)} and ${title(db, combo.card)} back into their hand.`, p);
}

// ---------------------------------------------------------------- pitching

function actPitch(db, s, p, a) {
  const pl = s.players[p];
  const row = ownRow(pl, a.row);
  if (!A.hasAllFour(row)) fail('To pitch, the company needs an active Audience, Craft, Venture and Principle');
  const info = A.craftInfo(db, row);
  const sup = s.market.S[a.support];
  if (!sup) fail('Choose a Support from the Open Market');
  const sf = db.cards[sup].field;
  if (info.kind === 'regular' && sf !== info.field) fail(`This company's Craft is ${fieldName(info.field)}: choose a ${fieldName(info.field)} Support`);
  spend(s);
  s.turn.playOpen = false;
  const n = s.players.length;
  const needed = RULES.approvalsNeeded[n] ?? Math.floor((n - 1) / 2) + 1;
  const pitch = {
    id: s.pitches.length + 1, player: p, row: row.id, support: sup, field: sf,
    text: String(a.text || '').slice(0, 2000), cards: { ...row.slots }, combos: row.combos.map((c) => c.magic),
    risk: row.risk?.uid || null, problem: s.problem, votes: {}, needed, result: null, turn: s.turn.number,
  };
  s.pitches.push(pitch);
  s.pending = { type: 'vote', pitch: pitch.id, player: p };
  log(s, `${who(s, p)} pitches row ${row.id} for ${title(db, sup)} (${fieldName(sf)}).`, p);
  if (needed <= 0) resolveVote(db, s, true);
}

function actVote(db, s, p, a) {
  if (s.pending?.type !== 'vote') fail('There is no pitch to vote on');
  const pitch = s.pitches.find((x) => x.id === s.pending.pitch);
  if (p === pitch.player) fail("You can't vote on your own pitch");
  if (p === null || p === undefined || !s.players[p]) fail('Only players can vote');
  if (pitch.votes[p] !== undefined) fail('You have already voted');
  pitch.votes[p] = !!a.approve;
  const voters = s.players.length - 1;
  const yes = Object.values(pitch.votes).filter((v) => v).length;
  const no = Object.values(pitch.votes).filter((v) => !v).length;
  if (yes >= pitch.needed) resolveVote(db, s, true);
  else if (no > voters - pitch.needed) resolveVote(db, s, false);
}

function resolveVote(db, s, approved) {
  const pitch = s.pitches.find((x) => x.id === s.pending.pitch);
  const p = pitch.player;
  const pl = s.players[p];
  const row = pl.rows.find((r) => r.id === pitch.row);
  s.pending = null;
  pitch.result = approved ? 'approved' : 'rejected';
  if (approved) {
    const i = s.market.S.indexOf(pitch.support);
    s.market.S[i] = null;
    row.support = pitch.support;
    row.field = pitch.field;
    log(s, `Pitch approved! ${who(s, p)}'s row ${row.id} is a complete ${fieldName(row.field)} company.`, p);
    refillSlot(db, s, 'S', i, p);
    checkEnd(db, s);
    return;
  }
  // Rejected: the Audience and any Risk, with the cards that belong to it
  // (the one it disabled and the one that overcame it), stay on the row.
  let returned = 0;
  for (const slot of ['C', 'V', 'P']) {
    const uid = row.slots[slot];
    if (!uid || (row.risk && row.risk.slot === slot)) continue;
    row.slots[slot] = null;
    pl.hand.push(uid);
    returned++;
    const combo = A.comboOn(row, uid);
    if (combo) { row.combos = row.combos.filter((c) => c !== combo); pl.hand.push(combo.magic); }
  }
  log(s, `Pitch rejected. ${who(s, p)} takes ${returned} card(s) back and must play the same number again.`, p);
  if (returned > 0) s.pending = { type: 'replay', player: p, remaining: returned };
  else finishReplay(s, p);
}

// After a rejected pitch's cards are played back. Depending on the setting,
// the turn then ends (discarding down to the hand limit) or continues.
function finishReplay(s, p) {
  if (s.pending?.type === 'replay') s.pending = null;
  if (RULES.rejectedPitchEndsTurn && s.turn.player === p && s.phase === 'play') {
    log(s, `${who(s, p)}'s turn ends after the rejected pitch.`, p);
    endTurn(s);
  }
}

function checkEnd(db, s) {
  const need = A.requiredCounts(db, s.problem);
  const have = {};
  for (const pl of s.players) for (const r of pl.rows) if (A.isComplete(r)) have[r.field] = (have[r.field] || 0) + 1;
  if (Object.entries(need).every(([f, n]) => (have[f] || 0) >= n)) {
    s.phase = 'ended';
    s.pending = null;
    log(s, `Every Field of ${title(db, s.problem)} is covered. The game is over!`);
  }
}

// ---------------------------------------------------------------- dispatcher

const TURN_ACTIONS = { draw: actDraw, play: actPlay, browse: actBrowse, magic: actMagic, swap: actSwap, change: actChange, uncombo: actUncombo, pitch: actPitch };
const REPLAY_OK = new Set(['play', 'magic', 'browse', 'cancelBrowse']);

function pendingMessage(s) {
  const pd = s.pending;
  if (pd.type === 'vote') return 'Waiting for the vote on the pitch';
  if (pd.type === 'riskChoice') return `${who(s, pd.player)} must decide what to do with a Risk`;
  if (pd.type === 'replay') return `${who(s, pd.player)} must play back ${pd.remaining} card(s)`;
  if (pd.type === 'discard') return `${who(s, pd.player)} must discard ${pd.count} card(s)`;
  return 'Waiting';
}

export function act(db, state, actor, action) {
  const s = structuredClone(state);
  const p = actor.seat;
  const type = action?.type;
  const isHost = !!actor.host;

  if (s.phase === 'ended') {
    if (type !== 'claimMission') fail('The game is over');
    const pl = s.players[p];
    if (!pl?.mission || !isManualMission(pl.mission)) fail('Your mission is checked automatically');
    pl.missionClaim = !!action.value;
    log(s, `${who(s, p)} says their Secret Mission ${title(db, pl.mission)} was ${pl.missionClaim ? '' : 'not '}accomplished.`, p);
    return s;
  }

  if (s.phase === 'setup') {
    if (type === 'setup') actSetup(db, s, p, action);
    else if (type === 'skipTurn' && isHost) autoSetup(db, s);
    else fail('Setup is still in progress');
    return s;
  }

  const pd = s.pending;
  switch (type) {
    case 'vote': actVote(db, s, p, action); break;
    case 'forceVote':
      if (!isHost) fail('Only the host can decide a vote');
      if (pd?.type !== 'vote') fail('There is no pitch to decide');
      log(s, `The host ${action.approve ? 'approved' : 'rejected'} the pitch.`);
      resolveVote(db, s, !!action.approve);
      break;
    case 'riskChoice': {
      if (pd?.type !== 'riskChoice' || pd.player !== p) fail('There is no Risk for you to decide on');
      const uid = pd.queue.shift();
      if (!pd.queue.length) s.pending = null;
      if (action.play) placeRisk(db, s, p, uid);
      else { s.piles[db.cards[uid].deck].discard.push(uid); log(s, `${who(s, p)} discarded the Risk ${title(db, uid)}.`, p); }
      break;
    }
    case 'discard': {
      if (pd?.type !== 'discard' || pd.player !== p) fail('You have nothing to discard');
      const cards = [...new Set(action.cards || [])];
      const pl = s.players[p];
      if (cards.length !== pd.count || !cards.every((u) => pl.hand.includes(u))) fail(`Choose exactly ${pd.count} card(s) from your hand`);
      for (const u of cards) { removeOne(pl.hand, u); s.piles[db.cards[u].deck].discard.push(u); }
      log(s, `${who(s, p)} discarded ${cards.length} card(s).`, p);
      s.pending = null;
      nextTurn(s);
      break;
    }
    case 'replayDone': {
      if (pd?.type !== 'replay' || pd.player !== p) fail('Nothing to finish');
      const canPlay = s.players[p].hand.some((u) => db.cards[u].kind === 'regular' && ROW_SLOTS.includes(db.cards[u].deck));
      if (canPlay && pd.remaining > 0) fail(`Play ${pd.remaining} more card(s) first`);
      if (s.turn.browse) fail('Choose a card from the deck you are browsing (or cancel)');
      finishReplay(s, p);
      break;
    }
    case 'skipTurn': {
      if (!isHost) fail('Only the host can skip a turn');
      const cur = s.turn.player;
      if (pd?.type === 'vote') {
        const pitch = s.pitches.find((x) => x.id === pd.pitch);
        pitch.result = 'cancelled';
      }
      if (pd?.type === 'riskChoice') for (const u of pd.queue) s.piles[db.cards[u].deck].discard.push(u);
      s.pending = null;
      if (s.turn.browse) s.turn.browse = null;
      const pl = s.players[cur];
      while (pl.hand.length > RULES.handLimit) {
        const u = pl.hand.splice(Math.floor(rand(s) * pl.hand.length), 1)[0];
        s.piles[db.cards[u].deck].discard.push(u);
      }
      log(s, `The host skipped ${who(s, cur)}'s turn.`);
      nextTurn(s);
      break;
    }
    case 'endTurn':
      if (p !== s.turn.player) fail("It's not your turn");
      if (pd) fail(pendingMessage(s));
      if (s.turn.browse) fail('Choose a card from the deck you are browsing (or cancel)');
      endTurn(s);
      break;
    case 'cancelBrowse':
      if (p !== s.turn.player || !s.turn.browse) fail('You are not browsing a deck');
      log(s, `${who(s, p)} stopped browsing (the action is used).`, p);
      s.turn.browse = null;
      break;
    default: {
      const fn = TURN_ACTIONS[type];
      if (!fn) fail('Unknown action');
      if (p !== s.turn.player) fail("It's not your turn");
      if (pd && !(pd.type === 'replay' && REPLAY_OK.has(type))) fail(pendingMessage(s));
      if (s.turn.browse && type !== 'magic') fail('Choose a card from the deck you are browsing (or cancel)');
      if (type !== 'play') s.turn.playOpen = false; // any other action ends an ongoing Play
      fn(db, s, p, action);
    }
  }

  // All cards played back after a rejected pitch (and no deck being browsed).
  if (s.pending?.type === 'replay' && s.pending.remaining === 0 && !s.turn.browse) finishReplay(s, s.pending.player);

  // Finish the turn automatically once nothing more can happen in it.
  if (s.phase === 'play' && !s.pending && s.turn.actionsLeft === 0 && !s.turn.playOpen && !s.turn.browse) endTurn(s);
  return s;
}

// ---------------------------------------------------------------- scoring

export function scores(db, s, { final = s.phase === 'ended' } = {}) {
  const S = RULES.scoring;
  const req = new Set(Object.keys(A.requiredCounts(db, s.problem)));
  const incompletes = s.players.map((pl) => pl.rows.filter((r) => !A.isComplete(r) && A.hasAudience(r)).length);
  const most = Math.max(0, ...incompletes);
  const leaders = incompletes.filter((x) => x === most).length;
  return s.players.map((pl, i) => {
    const b = { contributing: 0, otherComplete: 0, craftField: 0, mitigatedRisk: 0, magicCombo: 0, mission: 0, mostIncompletes: 0 };
    const fields = new Set();
    for (const r of pl.rows) {
      if (A.isComplete(r)) {
        if (req.has(r.field)) b.contributing += S.contributing; else b.otherComplete += S.otherComplete;
      }
      if (A.isMitigated(r)) b.mitigatedRisk += S.mitigatedRisk;
      b.magicCombo += A.activeCombos(r).length * S.magicCombo;
      const info = A.craftInfo(db, r);
      if (info.kind === 'regular') fields.add(info.field);
    }
    b.craftField = fields.size * S.craftField;
    if (most > 0 && leaders === 1 && incompletes[i] === most) b.mostIncompletes = S.mostIncompletes;
    let missionDone = null;
    if (pl.mission) {
      const auto = checkMission(db, pl.mission, pl.rows, s.problem);
      missionDone = auto === null ? (pl.missionClaim === null ? null : pl.missionClaim) : auto;
      if (final && missionDone) b.mission = S.mission;
    }
    const total = Object.values(b).reduce((x, y) => x + y, 0);
    return { ...b, total, missionDone, manualMission: pl.mission ? isManualMission(pl.mission) : false };
  });
}

// ---------------------------------------------------------------- views

export function problemStatus(db, s) {
  const need = A.requiredCounts(db, s.problem);
  const have = {};
  for (const pl of s.players) for (const r of pl.rows) if (A.isComplete(r)) have[r.field] = (have[r.field] || 0) + 1;
  return { need, have };
}

// What one seat may see. seat = player index, or null for spectators.
export function viewFor(db, s, seat) {
  const me = Number.isInteger(seat) && s.players[seat] ? seat : null;
  const ended = s.phase === 'ended';
  const sc = scores(db, s, { final: ended });
  const setupPlayer = s.phase === 'setup' ? s.order[s.setupStep] : null;
  const browse = s.turn?.browse;
  return {
    phase: s.phase,
    settings: s.settings,
    problem: s.problem,
    problemStatus: problemStatus(db, s),
    order: s.order,
    setupPlayer,
    missionOptions: s.phase === 'setup' && me !== null && me === setupPlayer && s.settings.missions ? [...s.missionPool] : null,
    turn: s.turn,
    browseCards: browse && me === s.turn.player
      ? s.piles[browse.deck].draw.filter((u) => db.cards[u].kind === 'regular').sort()
      : null,
    pending: s.pending,
    market: s.market,
    piles: Object.fromEntries(Object.entries(s.piles).map(([d, pile]) => [d, {
      draw: pile.draw.length, discard: pile.discard.length, discardTop: pile.discard[pile.discard.length - 1] || null,
    }])),
    players: s.players.map((pl, i) => {
      const own = i === me;
      const score = sc[i];
      return {
        id: pl.id, name: pl.name, handCount: pl.hand.length,
        hand: own ? pl.hand : null,
        rows: pl.rows,
        hasMission: !!pl.mission,
        mission: own || ended ? pl.mission : null,
        missionClaim: own || ended ? pl.missionClaim : null,
        score: own || ended ? score : { ...score, total: score.total - score.mission, mission: 0, missionDone: null },
      };
    }),
    me,
    log: s.log.slice(-120),
    pitches: s.pitches,
  };
}
