// Reads the card sheet (CSV exported or published from Google Sheets) and turns
// it into the card database the game uses. The sheet keeps its own columns:
// Version, ID, Copies, Title, Deck, Alt, Alt2, Flavour, Effect, Field, Special, ...
// Optional extra columns, read only by this online version:
//   Details      — longer explanations shown when a player opens a card to read
//                  it (the card face keeps using Flavour)
//   ImageVersion — bump it when you upload new art for a card, so browsers
//                  fetch the new image instead of a cached one

import { DECK_COLUMN, FIELDS } from './rules.js';

export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', i = 0, inQuotes = false;
  if (text.charCodeAt(0) === 0xfeff) i = 1; // byte-order mark
  for (; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const SYMBOL_TO_FIELD = Object.fromEntries(
  Object.entries(FIELDS).map(([key, f]) => [f.symbol, key]),
);

// Returns the Fields found in a cell, in order ("♟️⚡♻️♟️" -> 4 entries).
export function parseFields(cell) {
  const out = [];
  for (const ch of Array.from(cell || '')) {
    const key = SYMBOL_TO_FIELD[ch];
    if (key) out.push(key);
  }
  return out;
}

const deckLetter = (word) => DECK_COLUMN[(word || '').trim().toUpperCase()] || null;

function parseMagic(effect, alt2, deck) {
  const e = (effect || '').toUpperCase();
  const a = (alt2 || '').toUpperCase();
  let m;
  if (/IMMUNE/.test(e)) {
    m = a.match(/PLAY WITH (\w+)/);
    return { type: 'immune', partner: deckLetter(m && m[1]) || deck };
  }
  if ((m = e.match(/BROWSE DECK FOR (\w+)/))) {
    const d = deckLetter(m[1]) || deck;
    return { type: 'browse', partner: d };
  }
  if ((m = e.match(/USE (\w+) AS (\w+)/))) {
    const from = deckLetter(m[1]);
    const to = deckLetter(m[2]);
    if (from && to) {
      // A Craft that becomes a Principle loses its Field; a Principle that
      // becomes a Craft counts as any Field (chosen at the pitch).
      return { type: 'transform', partner: from, becomes: to, fieldMode: to === 'C' ? 'wild' : 'none' };
    }
  }
  return null;
}

function parseRiskSlot(effect, deck) {
  const m = (effect || '').toUpperCase().match(/DISABLE TOP (\w+)/);
  return (m && deckLetter(m[1])) || deck;
}

export const cleanText = (s) => (s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();

export function buildCardDb(csvText) {
  const rows = parseCSV(csvText);
  const warnings = [];
  if (!rows.length) throw new Error('Card sheet is empty');
  const header = rows[0].map((h) => h.trim());
  const col = (name) => header.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  const C = {
    id: col('ID'), copies: col('Copies'), title: col('Title'), deck: col('Deck'),
    alt: col('Alt'), alt2: col('Alt2'), flavour: col('Flavour'), effect: col('Effect'),
    field: col('Field'), imageVersion: col('ImageVersion'), details: col('Details'),
  };
  for (const k of ['id', 'title', 'deck']) {
    if (C[k] < 0) throw new Error(`Card sheet is missing the "${k}" column`);
  }
  const get = (r, k) => (C[k] >= 0 ? (r[C[k]] || '').trim() : '');

  const cards = {};
  const decks = { A: [], V: [], C: [], P: [], S: [], G: [], M: [] };
  for (const r of rows.slice(1)) {
    const id = get(r, 'id');
    if (!id) continue;
    const deckWord = get(r, 'deck');
    if (deckWord.toUpperCase() === 'REFERENCE') continue; // reference cards aren't dealt
    const deck = deckLetter(deckWord);
    if (!deck) { warnings.push(`Card ${id}: unknown deck "${deckWord}"`); continue; }
    const alt = get(r, 'alt').toUpperCase();
    const kind = alt === 'MAGIC' ? 'magic' : alt === 'RISK' ? 'risk' : 'regular';
    const fields = parseFields(get(r, 'field'));
    const card = {
      id, deck, kind,
      title: get(r, 'title'),
      flavour: get(r, 'flavour'),
      effect: get(r, 'effect'),
      alt2: get(r, 'alt2'),
      icon: kind === 'regular' && deck === 'M' ? get(r, 'field') : '',
      imageVersion: get(r, 'imageVersion'),
      details: C.details >= 0 ? (r[C.details] || '').replace(/\r\n?/g, '\n').trim() : '',
    };
    if (deck === 'G') {
      card.fields = fields;
      if (fields.length !== 4) warnings.push(`Global Problem ${id} has ${fields.length} Fields (expected 4)`);
    } else if (deck === 'C' || deck === 'S') {
      if (kind === 'regular') {
        card.field = fields[0] || null;
        if (!card.field) warnings.push(`Card ${id} (${card.title}) has no Field`);
        if (deck === 'S' && card.field === 'joker') warnings.push(`Support ${id} is a Joker; Supports should have a real Field`);
      }
    }
    if (kind === 'magic') {
      card.magic = parseMagic(card.effect, card.alt2, deck);
      if (!card.magic) warnings.push(`Magic ${id} (${card.title}): can't read its effect "${card.effect}"`);
    }
    if (kind === 'risk') card.risk = { slot: parseRiskSlot(card.effect, deck) };
    const copies = Math.max(1, parseInt(get(r, 'copies'), 10) || 1);
    for (let k = 1; k <= copies; k++) {
      const uid = copies === 1 ? id : `${id}.${k}`;
      if (cards[uid]) { warnings.push(`Duplicate card ID ${uid}`); continue; }
      cards[uid] = { ...card, uid };
      decks[deck].push(uid);
    }
  }
  if (decks.G.length === 0) warnings.push('No Global Problem cards found');
  return { cards, decks, warnings };
}
