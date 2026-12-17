import { icon } from './dom.ts';
import type { Outcome, Piece, Stop } from './practice.ts';

// DOM for the practice trail. Everything is built with createElement and
// textContent. Nothing here holds state: main.ts decides what to show.

export function spoken(value: string) {
  const node = document.createElement('span');
  node.className = 'sr-only';
  node.textContent = value;
  return node;
}

// One sign per outcome, on the marker's badge and next to the label alike.
const sign = (mark: Outcome) => (mark === 'right' ? 'check' : mark === 'missed' ? 'close' : 'bang');

/** A round marker on the path: the place's icon or the group's number. */
export function marker(stop: Stop, mark?: Outcome) {
  const node = document.createElement('span');
  node.className = 'marker';
  node.setAttribute('aria-hidden', 'true');
  if (stop.icon) node.append(icon(stop.icon));
  else node.textContent = stop.short;
  if (mark) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.append(icon(sign(mark)));
    node.append(badge);
  }
  return node;
}

export interface Words {
  blank: string;
  startsWith: string;
  /** The language of the words, so a screen reader speaks them correctly. */
  lang: string;
  /** How a screen reader names a random symbol. */
  symbol: (symbol: string) => string;
}

/**
 * Scene text with the parts of the secret set apart: whole words as in the
 * study list, the start of a word, or a blank of one fixed width.
 */
export function pieces(list: readonly Piece[], words: Words): Node[] {
  return list.map((piece) => {
    if ('text' in piece) return document.createTextNode(piece.text);
    if ('symbol' in piece) {
      // A chip of its own, so a symbol never blends into the words around it.
      const chip = document.createElement('span');
      chip.className = 'symbol';
      const shown = document.createElement('span');
      shown.setAttribute('aria-hidden', 'true');
      shown.textContent = piece.symbol;
      chip.append(shown, spoken(words.symbol(piece.symbol)));
      return chip;
    }
    if (!piece.more && piece.slot !== 'chars') {
      const word = document.createElement('strong');
      word.lang = words.lang;
      word.textContent = piece.shown;
      return word;
    }
    const slot = document.createElement('span');
    slot.className = 'slot ' + piece.slot;
    if (piece.slot === 'chars') {
      const shown = document.createElement('span');
      shown.lang = 'zxx';
      shown.textContent = piece.shown;
      const hidden = document.createElement('span');
      hidden.className = 'dots';
      hidden.setAttribute('aria-hidden', 'true');
      hidden.textContent = '•'.repeat(piece.dots);
      slot.append(shown, hidden);
    } else if (piece.shown) {
      const start = document.createElement('span');
      start.lang = words.lang;
      start.textContent = piece.shown + '…';
      slot.classList.add('start');
      slot.append(spoken(words.startsWith + ' '), start);
    } else {
      slot.append(spoken(words.blank));
    }
    return slot;
  });
}

/** Empty slots, one per word, for the digit, or for a group. Hidden from screen readers. */
export function slots(stop: Stop) {
  const node = document.createElement('span');
  node.className = 'slots';
  node.setAttribute('aria-hidden', 'true');
  for (const slot of stop.slots) {
    const box = document.createElement('span');
    box.className = 'slot ' + slot;
    node.append(box);
  }
  return node;
}

export function status(text: string, mark: Outcome, prefix: string) {
  const node = document.createElement('span');
  node.className = 'status';
  node.dataset.mark = mark;
  node.append(icon(sign(mark)), spoken(', ' + prefix), text);
  return node;
}
