// Secret Mission checks, keyed by card ID.
// The text players read comes from the card sheet; the logic lives here.
// A mission whose ID is not listed below is "manual": at the end of the game
// the player who holds it says whether they accomplished it, and everyone sees.

import {
  isComplete, hasAllFour, isMitigated, activeCombos, craftInfo, rowHasMagic,
} from './analysis.js';
import { REAL_FIELDS } from './rules.js';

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
  // MAGICIAN: Have 3 Magic combos on the same company row (Support optional)
  '170': ({ rows }) => rows.some((r) => activeCombos(r).length >= 3),
  // DAREDEVIL: Overcome 3 different Risks (Risk + 2 cards for each)
  '171': ({ rows }) => rows.filter(isMitigated).length >= 3,
  // PLAYTESTER: Build 5 incomplete companies with all cards except Support
  '172': ({ rows }) => rows.filter((r) => !isComplete(r) && hasAllFour(r)).length >= 5,
  // COLLECTOR: Have companies with all 5 Craft Fields and all cards (Support optional)
  '173': ({ db, rows }) => {
    const seen = new Set();
    for (const r of rows.filter(hasAllFour)) {
      if (isComplete(r)) seen.add(r.field);
      else { const info = craftInfo(db, r); if (info.kind === 'regular') seen.add(info.field); }
    }
    return REAL_FIELDS.every((f) => seen.has(f));
  },
  // JOKER: Complete 2 companies with a Joker Craft + 1 with a regular Craft Field
  '174': ({ db, rows }) => {
    const done = rows.filter(isComplete).map((r) => craftInfo(db, r).kind);
    return done.filter((k) => k === 'joker').length >= 2 && done.includes('regular');
  },
  // CHAMELEON: Complete companies with both the "Storytelling" and the "Ethics First" Magic
  '175': ({ db, rows }) => {
    const done = rows.filter(isComplete);
    const craftToPrinciple = done.some((r) => rowHasMagic(db, r, (m) => m.type === 'transform' && m.becomes === 'P'));
    const principleToCraft = done.some((r) => rowHasMagic(db, r, (m) => m.type === 'transform' && m.becomes === 'C'));
    return craftToPrinciple && principleToCraft;
  },
  // TREEHUGGER (176) needs human judgement, so it is manual.
};

export const isManualMission = (missionUid) => !MISSION_CHECKS[String(missionUid).split('.')[0]];

export function checkMission(db, missionUid, rows) {
  const fn = MISSION_CHECKS[String(missionUid).split('.')[0]];
  return fn ? !!fn({ db, rows }) : null; // null = manual
}
