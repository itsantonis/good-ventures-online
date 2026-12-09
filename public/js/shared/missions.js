// Secret Mission checks, keyed by card ID.
// The text players read comes from the card sheet; the logic lives here.
// A check returns true (accomplished), false (not accomplished) or null
// (the table has to judge: at the end of the game the holder says whether
// they accomplished it, and everyone sees). A mission whose ID is not listed
// below is always judged by the table.
//
// Each check receives { db, rows, problem }:
//   rows    = the player's company rows
//   problem = the Fields the Global Problem needs, e.g. ['society', 'energy', 'waste', 'society']
//
// "Joker" below also covers a Principle turned into a Craft by Ethics First,
// since it too counts as a Craft of any Field.

import {
  isComplete, hasAudience, isMitigated, activeCombos, craftInfo, rowHasMagic,
} from './analysis.js';
import { REAL_FIELDS } from './rules.js';

const isJoker = (info) => info.kind === 'joker' || info.kind === 'wild';

export const MISSION_CHECKS = {
  // SPECIALIST: Complete 3 companies of the same Craft Field (Joker allowed only once)
  '169': ({ db, rows }) => {
    const byField = {};
    for (const r of rows.filter(isComplete)) {
      const info = craftInfo(db, r);
      const g = (byField[r.field] ||= { regular: 0, wild: 0 });
      if (info.kind === 'regular') g.regular++; else g.wild++;
    }
    return Object.values(byField).some((g) => g.regular + Math.min(g.wild, 1) >= 3);
  },

  // MAGICIAN: Have 3 Magic combos in your portfolio (Support optional)
  '170': ({ rows }) => rows.reduce((n, r) => n + activeCombos(r).length, 0) >= 3,

  // DAREDEVIL: Overcome 3 different Risks (Risk + 2 cards for each)
  '171': ({ rows }) => rows.filter(isMitigated).length >= 3,

  // PLAYTESTER: Build at least 1 complete and 4 incomplete companies contributing to the Problem
  // Every one of them needs a Field the Global Problem asks for: the complete
  // one through its Support, the incomplete ones through their Craft (no other
  // cards needed). A Joker Craft counts, since it can be pitched for any Field.
  '172': ({ db, rows, problem }) => {
    const needed = new Set(problem);
    const complete = rows.filter((r) => isComplete(r) && needed.has(r.field)).length;
    const incomplete = rows.filter((r) => {
      if (isComplete(r)) return false;
      const info = craftInfo(db, r);
      return isJoker(info) || (info.kind === 'regular' && needed.has(info.field));
    }).length;
    return complete >= 1 && incomplete >= 4;
  },

  // COLLECTOR: Have companies with all 5 Craft Fields and Audience (other cards optional)
  // Each company needs a Craft and an Audience; complete or not doesn't matter.
  // One Joker Craft can stand in for one missing Field.
  '173': ({ db, rows }) => {
    const seen = new Set();
    let joker = false;
    for (const r of rows) {
      if (!hasAudience(r)) continue;
      const info = craftInfo(db, r);
      if (info.kind === 'regular') seen.add(info.field);
      else if (isJoker(info)) joker = true;
    }
    const have = REAL_FIELDS.filter((f) => seen.has(f)).length;
    return have === REAL_FIELDS.length || (joker && have === REAL_FIELDS.length - 1);
  },

  // JOKER: Complete 2 companies with a Joker Craft + 1 with a regular Craft Field
  '174': ({ db, rows }) => {
    const done = rows.filter(isComplete).map((r) => craftInfo(db, r).kind);
    return done.filter((k) => k === 'joker').length >= 2 && done.includes('regular');
  },

  // CHAMELEON: Have Magic combos with both "Storytelling" and "Ethics First"
  // (recognised by their effect, so a renamed card still counts)
  '175': ({ db, rows }) => {
    const craftToPrinciple = rows.some((r) => rowHasMagic(db, r, (m) => m.type === 'transform' && m.becomes === 'P'));
    const principleToCraft = rows.some((r) => rowHasMagic(db, r, (m) => m.type === 'transform' && m.becomes === 'C'));
    return craftToPrinciple && principleToCraft;
  },

  // TREEHUGGER: Complete 4 companies explicitly related to animals or plants
  // The game checks the 4 complete companies; whether they relate to animals
  // or plants (named on a card, or argued in the pitch) is for the table.
  '176': ({ rows }) => (rows.filter(isComplete).length >= 4 ? null : false),
};

// Missions the table judges, at least in part.
const TABLE_JUDGED = new Set(['176']);
const idOf = (missionUid) => String(missionUid).split('.')[0];

export const isManualMission = (missionUid) => TABLE_JUDGED.has(idOf(missionUid)) || !MISSION_CHECKS[idOf(missionUid)];

// problemUid: the game's Global Problem card, for missions that depend on it.
// Returns true, false, or null when the table has to judge.
export function checkMission(db, missionUid, rows, problemUid = null) {
  const fn = MISSION_CHECKS[idOf(missionUid)];
  if (!fn) return null;
  const problem = (problemUid && db.cards[problemUid]?.fields) || [];
  const result = fn({ db, rows, problem });
  return result === null ? null : !!result;
}
