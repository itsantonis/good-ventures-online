// The Good Ventures Online — game settings.
// Every number the rules depend on lives here, so you can rebalance after a
// playtest without touching the rules engine. This file is used by both the
// server (rooms) and the browser.

export const RULES = {
  actionsPerTurn: 3,
  handLimit: 3,
  marketSize: 3,            // face-up cards per Open Market row
  minPlayers: 3,
  maxPlayers: 5,
  // Risks already in a portfolio (mitigated ones included) before the player
  // is offered the choice to play or discard a new Risk.
  riskChoiceFrom: 2,
  // Approvals needed from the other players for a pitch, by player count.
  approvalsNeeded: { 2: 0, 3: 1, 4: 2, 5: 3 },
  // A Magic combo is its own action (it does not join an ongoing Play action).
  magicComboCostsAction: true,
  // A Risk revealed by drawing from a pile does not use up the Draw action.
  drawnRiskKeepsAction: true,
  // After a rejected pitch and playing the cards back, the turn ends
  // (manual: "End your turn with 3 cards max at hand"). Set to false to let
  // the player use any actions they have left.
  rejectedPitchEndsTurn: false,
  scoring: {
    contributing: 6,        // complete company whose Field is on the Global Problem
    otherComplete: 4,       // any other complete company
    craftField: 1,          // per different regular Craft Field in the portfolio
    mitigatedRisk: 2,       // per Risk overcome
    magicCombo: 2,          // per active Magic combo
    mission: 4,             // Secret Mission accomplished
    mostIncompletes: 1,     // to the single player with most incomplete companies (with an Audience)
  },
};

// Deck letters used throughout the code, and how the "Deck" column of the
// card sheet maps onto them.
export const DECKS = {
  A: { name: 'Audience', color: '#EA7505' },
  V: { name: 'Venture', color: '#8C12E6' },
  C: { name: 'Craft', color: '#0A81D1' },
  P: { name: 'Principle', color: '#6A911C' },
  S: { name: 'Support', color: '#DBA507' },
  G: { name: 'Global Problem', color: '#E0312B' },
  M: { name: 'Secret Mission', color: '#7A2E9E' },
};

export const DECK_COLUMN = {
  'AUDIENCE': 'A', 'VENTURE': 'V', 'CRAFT': 'C', 'PRINCIPLE': 'P',
  'SUPPORT': 'S', 'GLOBAL PROBLEM': 'G', 'MISSION': 'M',
};

// The four card types that make a company row, in display order.
export const ROW_SLOTS = ['A', 'C', 'V', 'P'];
// Decks players can draw from.
export const DRAW_DECKS = ['A', 'V', 'C', 'P'];
// Open Market rows, top to bottom.
export const MARKET_DECKS = ['S', 'A', 'V', 'C', 'P'];

// Fields, and the symbols that stand for them in the "Field" column.
export const FIELDS = {
  society:    { name: 'Society', symbol: '♟' },
  waste:      { name: 'Waste Management', symbol: '♻' },
  energy:     { name: 'Energy & Infrastructure', symbol: '⚡' },
  innovation: { name: 'Innovation', symbol: '💡' },
  governance: { name: 'Governance', symbol: '💼' },
  joker:      { name: 'Joker', symbol: '♣' },
};
export const REAL_FIELDS = ['society', 'waste', 'energy', 'innovation', 'governance'];
