// Small helpers that read a company row. Used by the engine, the scoring and
// the Secret Mission checks.
//
// A row looks like:
// { id, slots: { A, C, V, P }  -> the active card in each slot (or null)
//   risk: null | { uid, slot, covered }  -> covered = the card the Risk disabled
//   combos: [{ magic, card }]  -> a Magic tucked under a card
//   support: null | uid, field: null | 'society' | ... }

import { ROW_SLOTS } from './rules.js';

export const isComplete = (row) => !!row.support;
export const activeCards = (row) => ROW_SLOTS.map((s) => row.slots[s]).filter(Boolean);
export const isActive = (row, uid) => ROW_SLOTS.some((s) => row.slots[s] === uid);
export const activeCombos = (row) => row.combos.filter((c) => isActive(row, c.card));
export const hasAllFour = (row) => ROW_SLOTS.every((s) => row.slots[s]);
export const isMitigated = (row) => !!(row.risk && row.risk.covered && row.slots[row.risk.slot]);
export const isMitigator = (row, uid) => !!(row.risk && row.risk.covered && row.slots[row.risk.slot] === uid);
export const hasAudience = (row) => !!(row.slots.A || (row.risk && row.risk.slot === 'A' && row.risk.covered));
export const comboOn = (row, uid) => row.combos.find((c) => c.card === uid) || null;

// A row with no company cards yet (it may hold a waiting Risk).
export const isEmptyRow = (row) =>
  !isComplete(row) && activeCards(row).length === 0 && !(row.risk && row.risk.covered) && row.combos.length === 0;

export function isImmune(db, row) {
  return activeCombos(row).some((c) => db.cards[c.magic].magic?.type === 'immune');
}

// What the card in the Craft slot means for Fields:
// regular (one Field) | joker (any Field) | wild (Principle used as Craft) | none
export function craftInfo(db, row) {
  const uid = row.slots.C;
  if (!uid) return { kind: 'none', field: null };
  const card = db.cards[uid];
  const combo = comboOn(row, uid);
  const m = combo && db.cards[combo.magic].magic;
  if ((m && m.type === 'transform' && m.becomes === 'C') || card.deck !== 'C') return { kind: 'wild', field: null };
  if (card.field === 'joker') return { kind: 'joker', field: null };
  return { kind: 'regular', field: card.field };
}

export function rowHasMagic(db, row, pred) {
  return activeCombos(row).some((c) => pred(db.cards[c.magic].magic || {}));
}

// Fields required by the Global Problem, as counts: { society: 2, energy: 1, waste: 1 }
export function requiredCounts(db, problemUid) {
  const counts = {};
  for (const f of db.cards[problemUid].fields || []) counts[f] = (counts[f] || 0) + 1;
  return counts;
}
