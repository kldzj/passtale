import { catalogs, type Lines, type Locale } from './locales/index.ts';
import { spellingRule } from './lists.ts';
import { alphabets, separators, type PhraseSettings, type Settings } from './generator.ts';

/** The places of the memory trail, in the order a route visits them. */
export const places = ['lake', 'bridge', 'forest', 'cabin', 'fire', 'peak'] as const;
export type PlaceId = (typeof places)[number];

/** How many stories "New story" cycles through. Every place has this many. */
export const storyCount: Lines['length'] = 6;

/**
 * The places a trail of this many stops visits, ending at the Summit. The
 * route depends only on the word count, so the places reveal nothing.
 */
export function route(stops: number): PlaceId[] {
  // A story must hold every word. Fail loudly rather than drop one.
  if (stops > places.length) throw new RangeError('Too many words for the trail');
  if (stops < 1) return [];
  const visited = places.filter((id) => {
    if (id === 'forest') return stops >= 5;
    if (id === 'fire') return stops >= 6;
    if (id === 'cabin') return stops >= 4;
    return true;
  });
  // Fewer than six words (not offered by the app) skip places before the summit.
  visited.splice(stops - 1, visited.length - stops);
  return visited;
}

export interface Scene {
  label: string;
  icon: string;
  /** Text at even indexes, the secret's words (and final digit) at odd indexes. */
  parts: string[];
  /** A sensory question about the scene. It never contains the secret. */
  prompt: string;
}

// Alternate text and tokens: "The | tows the |." -> ['The ', a, ' tows the ', b, '.'].
function fill(sentence: string, tokens: readonly string[]): string[] {
  return sentence
    .split('|')
    .flatMap((text, i) => (i < tokens.length ? [text, tokens[i]!] : [text]));
}

export function scenes(value: string, locale: Locale, variation: number): Scene[] {
  // Words keep the exact case to type. A strict passphrase ends in a digit.
  const words = value.match(/[A-Za-z]+/g) ?? [];
  const digit = /[0-9]$/.exec(value)?.[0];
  if (!words.length) return [];
  const visited = route(Math.ceil(words.length / 2));
  const story = ((Math.trunc(variation) % storyCount) + storyCount) % storyCount;
  const trail = catalogs[locale].trail;
  return visited.map((id, index) => {
    const place = trail.places[id];
    const first = words[2 * index]!;
    const second = words[2 * index + 1];
    let [sentence, prompt] = second ? place.stories[story]! : trail.alone[story]!;
    // The same word twice: a language may tell the two apart.
    if (second === first) sentence = trail.twin(sentence);
    const parts = fill(sentence, second ? [first, second] : [first]);
    if (digit && index === visited.length - 1) {
      const [cue, cuePrompt] = trail.digit[story]!;
      const [head, ...rest] = fill(cue, [digit]);
      parts.push(parts.pop()! + ' ' + head, ...rest);
      prompt = cuePrompt;
    }
    return { label: place.label, icon: id, parts, prompt };
  });
}

// Distribute characters evenly so the last group is never a single character.
export function chunks(value: string): string[] {
  const count = Math.ceil(value.length / 4);
  return Array.from({ length: count }, (_, index) =>
    value.slice(
      Math.round((index * value.length) / count),
      Math.round(((index + 1) * value.length) / count),
    ),
  );
}

/** How the words of a passphrase are joined, as its rules describe it. */
export type Joining = { kind: 'symbols' } | { kind: 'space' } | { kind: 'fixed'; symbol: string };

export function joining(settings: PhraseSettings): Joining {
  // Random symbols are part of the secret, so a rule never names them.
  if (settings.separator === 'mixed') return { kind: 'symbols' };
  const symbol = separators[settings.separator];
  return symbol === ' ' ? { kind: 'space' } : { kind: 'fixed', symbol };
}

export function studyNote(settings: Settings, locale: Locale): string {
  if (settings.mode === 'password') return '';
  const catalog = catalogs[locale];
  const note = catalog.format(joining(settings), settings.strict);
  const rule = spellingRule(settings.dictionary);
  return rule ? `${note} ${catalog.spelling[rule].study}` : note;
}

/** What one more word from a list of this size adds: "11", or "about 11.6". */
export function wordBits(listSize: number, locale: Locale): string {
  const bits = Math.log2(listSize);
  if (Number.isInteger(bits)) return String(bits);
  return catalogs[locale].strength.about(bits.toLocaleString(locale, { maximumFractionDigits: 1 }));
}

/** What the strength of a password rests on. */
export interface PasswordStrength {
  bits: number;
  length: number;
  /** How many characters each one is drawn from. */
  size: number;
}

/** What the strength of a passphrase rests on. Numbers that are not whole come formatted. */
export interface PhraseStrength {
  bits: number;
  /** How many words were drawn. */
  count: number;
  /** The size of the word list. */
  list: string;
  /** How many symbols each separator is drawn from, or undefined for a fixed one. */
  symbols: number | undefined;
  /** With capitals and a digit: what the digit adds, about 3.3 bits. */
  digit: string | undefined;
}

export function explain(
  settings: Settings,
  bits: number,
  listSize: number,
  locale: Locale,
): string {
  const { strength } = catalogs[locale];
  if (settings.mode === 'password') {
    const size = settings.groups.reduce((n, group) => n + alphabets[group].length, 0);
    return strength.password({ bits, length: settings.length, size });
  }
  const choices = separators[settings.separator].length;
  return strength.phrase({
    bits,
    count: settings.count,
    list: listSize.toLocaleString(locale),
    symbols: choices === 1 ? undefined : choices,
    digit: settings.strict
      ? Math.log2(10).toLocaleString(locale, { maximumFractionDigits: 1 })
      : undefined,
  });
}
