// Secret Mission checks, keyed by card ID.
// The text players read comes from the card sheet; the logic lives here.
// A mission whose ID is not listed below is "manual": at the end of the game
// the player who holds it says whether they accomplished it, and everyone sees.
//
// Each check receives { db, rows, problem }:
//   rows    = the player's company rows
//   problem = the Fields the Global Problem needs, e.g. ['society', 'energy', 'waste', 'society']

import {
  isComplete, hasAudience, isMitigated, activeCombos, craftInfo, rowHasMagic,
} from './analysis.js';
import { REAL_FIELDS } from './rules.js';

// The Field a company works in: the Support's Field once complete, otherwise
// its Craft's Field. Joker Crafts and Principles used as Crafts have no Field
// until they are pitched.
function companyField(db, row) {
  if (isComplete(row)) return row.field;
  const info = craftInfo(db, row);
  return info.kind === 'regular' ? info.field : null;
}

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
  // An incomplete company counts when it has an Audience and a Craft whose
  // Field is on the Global Problem. A Joker Craft (or a Principle used as a
  // Craft) counts too, since it can still be pitched for any of those Fields.
  '172': ({ db, rows, problem }) => {
    const needed = new Set(problem);
    const complete = rows.filter((r) => isComplete(r) && needed.has(r.field)).length;
    const incomplete = rows.filter((r) => {
      if (isComplete(r) || !hasAudience(r)) return false;
      const info = craftInfo(db, r);
      return info.kind === 'joker' || info.kind === 'wild' || (info.kind === 'regular' && needed.has(info.field));
    }).length;
    return complete >= 1 && incomplete >= 4;
  },

  // COLLECTOR: Have companies with all 5 Craft Fields and Audience (other cards optional)
  '173': ({ db, rows }) => {
    const seen = new Set();
    for (const r of rows) {
      if (!hasAudience(r)) continue;
      const f = companyField(db, r);
      if (f) seen.add(f);
    }
    return REAL_FIELDS.every((f) => seen.has(f));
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

  // TREEHUGGER (176) needs human judgement, so it is manual.
};

export const isManualMission = (missionUid) => !MISSION_CHECKS[String(missionUid).split('.')[0]];

// problemUid: the game's Global Problem card, for missions that depend on it.
export function checkMission(db, missionUid, rows, problemUid = null) {
  const fn = MISSION_CHECKS[String(missionUid).split('.')[0]];
  const problem = (problemUid && db.cards[problemUid]?.fields) || [];
  return fn ? !!fn({ db, rows, problem }) : null; // null = manual
}
