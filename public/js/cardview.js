// Draws cards as HTML. Without card images the card is laid out from the
// sheet data; with IMAGE_BASE_URL set, your card art is shown on top, and the
// data layout remains as a fallback if an image is missing.

import { DECKS, FIELDS } from './shared/rules.js';

const DECK_WORD = { A: 'audience', V: 'venture', C: 'craft', P: 'principle', S: 'support', G: 'problem', M: 'mission' };
const cfg = { imageBase: '', imageFront: '{id}.jpg', imageBack: 'back-{deck}.jpg', art: true };

export function setArtConfig(c) { Object.assign(cfg, c || {}); }
export const hasArt = () => !!cfg.imageBase && cfg.art;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Titles may contain <br>; everything else is shown as text.
export const titleHTML = (t) => esc(t).replace(/&lt;br\s*\/?&gt;/gi, '<br>');
export const plainTitle = (t) => String(t || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '');

// Absolute URL, because CSS resolves url() inside a custom property relative to the stylesheet.
const ICON_BASE = typeof document !== 'undefined' ? new URL('icons/', document.baseURI).href : 'icons/';
// Formats the Details column: a blank line starts a new paragraph, a single
// line break stays a line break, lines starting with "- " become a bulleted
// list, and **text** is bold. Everything else is shown as plain text.
export function richText(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  const bullet = /^\s*[-•]\s+/;
  return String(text || '').replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/).map((block) => {
    let html = '';
    let para = [];
    let items = [];
    const flush = () => {
      if (para.length) html += `<p>${para.map(inline).join('<br>')}</p>`;
      if (items.length) html += `<ul>${items.map((i) => `<li>${inline(i)}</li>`).join('')}</ul>`;
      para = []; items = [];
    };
    for (const line of block.split('\n')) {
      if (bullet.test(line)) { if (para.length) flush(); items.push(line.replace(bullet, '')); }
      else { if (items.length) flush(); para.push(line); }
    }
    flush();
    return html;
  }).join('');
}

export const iconUrl = (name) => globalThis.TGV_ICONS?.[name] || `${ICON_BASE}${name}.svg`;
export const icon = (name, cls = '') => `<span class="ic ${cls}" style="--i:url('${iconUrl(name)}')" aria-hidden="true"></span>`;
export const fieldName = (f) => FIELDS[f]?.name || '';
export const fieldChip = (f, extra = '') => `<span class="fchip f-${f}">${icon(f)}<span>${esc(fieldName(f))}</span>${extra}</span>`;

function imageUrl(pattern, id, deck, version) {
  const base = cfg.imageBase.endsWith('/') ? cfg.imageBase : `${cfg.imageBase}/`;
  const file = pattern.replace('{id}', encodeURIComponent(id)).replace('{deck}', DECK_WORD[deck] || deck);
  return base + file + (version ? `?v=${encodeURIComponent(version)}` : '');
}

const MAGIC_EFFECT = (m) => {
  if (!m) return '';
  if (m.type === 'immune') return `Row immune to Risk (with ${DECKS[m.partner].name})`;
  if (m.type === 'browse') return `Browse the ${DECKS[m.partner].name} deck`;
  if (m.type === 'transform') return `${DECKS[m.partner].name} counts as ${DECKS[m.becomes].name}`;
  return '';
};

export function effectText(card) {
  if (card.kind === 'magic') return MAGIC_EFFECT(card.magic);
  if (card.kind === 'risk') return `Disables the top ${DECKS[card.risk.slot].name}`;
  return '';
}

function headIcon(card) {
  if (card.kind === 'magic') return icon('magic');
  if (card.kind === 'risk') return icon('risk');
  if (card.deck === 'M') return icon('mission');
  if (card.field) return icon(card.field);
  return '';
}

// opts: { tag, cls, attrs, label }
export function cardHTML(card, opts = {}) {
  if (!card) return '';
  const tag = opts.tag || 'div';
  const kindLabel = card.kind === 'magic' ? 'Magic' : card.kind === 'risk' ? 'Risk' : DECKS[card.deck].name;
  const fx = effectText(card);
  const fields = card.deck === 'G' && card.fields
    ? `<div class="c-fields">${card.fields.map((f) => icon(f, `f-${f}`)).join('')}</div>` : '';
  const art = hasArt()
    ? `<img class="c-art" alt="" loading="lazy" decoding="async" src="${esc(imageUrl(cfg.imageFront, card.id, card.deck, card.imageVersion))}" onerror="this.remove()">`
    : '';
  const aria = `${kindLabel}: ${plainTitle(card.title)}${card.field ? `, ${fieldName(card.field)}` : ''}`;
  // Long single words (NEURODIVERGENT) get a smaller size instead of breaking mid-word.
  const longest = Math.max(...plainTitle(card.title).split(/[\s/]+/).map((w) => w.length));
  const fit = longest > 13 ? 'fit-xs' : longest > 10 ? 'fit-s' : '';
  return `<${tag} class="card d-${card.deck} k-${card.kind} ${opts.cls || ''}" data-uid="${esc(card.uid)}" aria-label="${esc(aria)}" ${tag === 'button' ? 'type="button"' : ''} ${opts.attrs || ''}>
    <span class="c-head">${esc(kindLabel)}${headIcon(card)}</span>
    <span class="c-body">
      <span class="c-title ${fit}">${titleHTML(card.title)}</span>
      <span class="c-text">${esc(card.flavour)}</span>
      ${fx ? `<span class="c-fx">${esc(fx)}</span>` : ''}
      ${fields}
    </span>
    ${art}
    ${opts.label ? `<span class="c-label">${opts.label}</span>` : ''}
  </${tag}>`;
}

export function backHTML(deck, count, opts = {}) {
  const tag = opts.tag || 'div';
  const art = hasArt()
    ? `<img class="c-art" alt="" loading="lazy" decoding="async" src="${esc(imageUrl(cfg.imageBack, '', deck, ''))}" onerror="this.remove()">`
    : '';
  return `<${tag} class="card back d-${deck} ${opts.cls || ''}" ${tag === 'button' ? 'type="button"' : ''} aria-label="${esc(`${DECKS[deck].name} draw pile, ${count} cards`)}" ${opts.attrs || ''}>
    <span class="b-name">${esc(DECKS[deck].name)}</span>${art}
    <span class="b-count">${count}</span>
  </${tag}>`;
}

export function emptySlotHTML(slotLabel, opts = {}) {
  const tag = opts.tag || 'div';
  return `<${tag} class="card empty ${opts.cls || ''}" ${tag === 'button' ? 'type="button"' : ''} ${opts.attrs || ''}><span>${esc(slotLabel)}</span></${tag}>`;
}
