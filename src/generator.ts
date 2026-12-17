// The distribution, including every public setting below, is assumed known.
export const separators = {
  hyphen: '-',
  period: '.',
  underscore: '_',
  space: ' ',
  bang: '!',
  mixed: '!#$%&*+-.:=?@^_~',
} as const;

export const alphabets = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits: '0123456789',
  symbols: '!#$%&()*+,-./:;<=>?@[]^_{|}~',
} as const;

export type Separator = keyof typeof separators;
export type Group = keyof typeof alphabets;

export interface PhraseSettings {
  mode: 'phrase';
  dictionary: string;
  count: number;
  separator: Separator;
  // For sites that demand capitals and digits: every word starts with a capital
  // letter (a fixed rule, so no extra randomness) and one random digit follows
  // the last word after its own separator.
  strict: boolean;
}

export interface PasswordSettings {
  mode: 'password';
  length: number;
  groups: readonly Group[];
}

export type Settings = PhraseSettings | PasswordSettings;
export type Dictionaries = Readonly<Record<string, readonly string[]>>;
export type Result = { value: string; bits: number };

export const MIN_WORDS = 6;
export const MAX_WORDS = 12;
export const MAX_LENGTH = 64;
export const MIN_LIST_SIZE = 2048;

const RANGE = 2 ** 32;
const MAX_ATTEMPTS = 128;

// Discard the incomplete last bucket. Taking a remainder directly would
// over-represent some outcomes whenever the alphabet size doesn't divide 2^32.
export function randomIndex(size: number): number {
  if (!Number.isSafeInteger(size) || size < 1 || size > RANGE) {
    throw new RangeError('Invalid sample space');
  }
  const ceiling = RANGE - (RANGE % size);
  const buffer = new Uint32Array(1);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    globalThis.crypto.getRandomValues(buffer);
    const draw = buffer[0]!;
    if (draw < ceiling) return draw % size;
  }
  throw new Error('Random sampling failed');
}

// Return only whole bits, rounded down even for spaces just below a power of two.
function wholeBits(outcomes: bigint): number {
  if (outcomes <= 0n) throw new RangeError('Empty sample space');
  return outcomes.toString(2).length - 1;
}

export function phraseOutcomes(
  count: number,
  listSize: number,
  separator: Separator,
  strict = false,
): bigint {
  const choices = BigInt(separators[separator].length);
  const words = BigInt(listSize) ** BigInt(count) * choices ** BigInt(count - 1);
  return strict ? words * choices * 10n : words;
}

export function phraseBits(
  count: number,
  listSize: number,
  separator: Separator,
  strict = false,
): number {
  return wholeBits(phraseOutcomes(count, listSize, separator, strict));
}

function selectedAlphabets(groups: readonly Group[]): string[] {
  if (groups.length === 0 || new Set(groups).size !== groups.length) {
    throw new RangeError('Choose distinct character sets');
  }
  return groups.map((group) => {
    if (!Object.hasOwn(alphabets, group)) throw new RangeError('Unknown character set');
    return alphabets[group];
  });
}

// Inclusion-exclusion counts exactly the strings using every required set.
// Character sets are disjoint, an invariant checked in the unit tests.
export function passwordOutcomes(length: number, groups: readonly Group[]): bigint {
  const sets = selectedAlphabets(groups);
  const size = sets.join('').length;
  let outcomes = 0n;
  for (let mask = 0; mask < 1 << sets.length; mask++) {
    let remaining = size;
    let sign = 1n;
    for (const [index, set] of sets.entries()) {
      if (mask & (1 << index)) {
        remaining -= set.length;
        sign = -sign;
      }
    }
    outcomes += sign * BigInt(remaining) ** BigInt(length);
  }
  return outcomes;
}

// Keep even a digits-only password above the minimum six-word strength.
export function minLength(groups: readonly Group[]): number {
  const floor = MIN_WORDS * Math.log2(MIN_LIST_SIZE);
  let length = 16;
  while (wholeBits(passwordOutcomes(length, groups)) < floor) length++;
  return length;
}

function makePassword({ length, groups }: PasswordSettings): Result {
  if (!Number.isInteger(length) || length < minLength(groups) || length > MAX_LENGTH) {
    throw new RangeError('Invalid password length');
  }
  const sets = selectedAlphabets(groups);
  const alphabet = sets.join('');
  const bits = wholeBits(passwordOutcomes(length, groups));

  // Reject the entire candidate instead of inserting required characters.
  // This preserves equal probability across all accepted strings.
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const chars = Array.from({ length }, () => alphabet[randomIndex(alphabet.length)]!);
    if (sets.every((set) => chars.some((char) => set.includes(char)))) {
      return { value: chars.join(''), bits };
    }
  }
  throw new Error('Could not satisfy the character policy');
}

export function generate(settings: Settings, dictionaries: Dictionaries): Result {
  if (settings.mode === 'password') return makePassword(settings);
  return format(extend(settings, dictionaries), settings, dictionaries);
}

/**
 * The random choices behind a passphrase. A format only reads them, so a new
 * separator, the capitals rule or another word count keeps the same words.
 */
export interface Draw {
  /** The list the words came from. A draw is written only with that list. */
  readonly list: readonly string[];
  /** The list's size when the draw began, which the bits count. */
  readonly size: number;
  /**
   * Every word drawn, in order. A phrase uses the first ones; words beyond its
   * count wait, so fewer and then more words bring back the same ones.
   */
  readonly words: readonly string[];
  /** A random symbol for each gap between words, in order. */
  readonly symbols: readonly string[];
  /** The random symbol before the digit. */
  readonly last?: string;
  readonly digit?: number;
}

function phraseList(settings: PhraseSettings, dictionaries: Dictionaries): readonly string[] {
  const { count, dictionary, separator, strict } = settings;
  const list = Object.hasOwn(dictionaries, dictionary) ? dictionaries[dictionary] : undefined;
  if (!list || list.length < MIN_LIST_SIZE || !Object.hasOwn(separators, separator)) {
    throw new RangeError('Invalid dictionary or separator');
  }
  if (typeof strict !== 'boolean') throw new RangeError('Invalid phrase format');
  if (!Number.isInteger(count) || count < MIN_WORDS || count > MAX_WORDS) {
    throw new RangeError('Invalid word count');
  }
  return list;
}

// The bits count the list a draw came from. Another list, even a larger one
// under the same name, or the same list grown in place, would make them wrong.
function ownList(draw: Draw, list: readonly string[]) {
  if (draw.list !== list || draw.size !== list.length) {
    throw new RangeError('A draw belongs to the list it was drawn from');
  }
}

/**
 * Draw what this format needs and the draw lacks: words up to the count, a
 * random symbol for each gap without one, the symbol before the digit and
 * the digit. Parts already drawn stay as they are, so switching formats or
 * counts back and forth never draws a part twice. Every part is a separate
 * uniform draw, independent of the others, so the result is as random as a
 * fresh draw in this format.
 */
export function extend(settings: PhraseSettings, dictionaries: Dictionaries, draw?: Draw): Draw {
  const list = phraseList(settings, dictionaries);
  if (draw) ownList(draw, list);
  const { count, separator, strict } = settings;
  const pool = separators.mixed;
  const mixed = separator === 'mixed';
  const words = [...(draw?.words ?? [])];
  while (words.length < count) words.push(list[randomIndex(list.length)]!);
  const symbols = [...(draw?.symbols ?? [])];
  while (mixed && symbols.length < count - 1) symbols.push(pool[randomIndex(pool.length)]!);
  const last = draw?.last ?? (mixed && strict ? pool[randomIndex(pool.length)] : undefined);
  const digit = draw?.digit ?? (strict ? randomIndex(10) : undefined);
  return {
    list,
    size: draw?.size ?? list.length,
    words,
    symbols,
    ...(last !== undefined && { last }),
    ...(digit !== undefined && { digit }),
  };
}

/** Write a draw in a format. This draws nothing: the same draw always reads the same. */
export function format(draw: Draw, settings: PhraseSettings, dictionaries: Dictionaries): Result {
  const list = phraseList(settings, dictionaries);
  ownList(draw, list);
  const { count, separator, strict } = settings;
  const mixed = separator === 'mixed';
  const known = new Set(list);
  const words = draw.words.slice(0, count);
  if (
    words.length !== count ||
    !words.every((word) => known.has(word)) ||
    (mixed && draw.symbols.length < count - 1) ||
    (strict && (draw.digit === undefined || (mixed && draw.last === undefined)))
  ) {
    throw new RangeError('The draw does not fit this format');
  }
  // Lists are validated at build time. Letters and digits never overlap
  // separators, so two different sequences cannot produce the same passphrase.
  const gap = (index: number) => (mixed ? draw.symbols[index]! : separators[separator]);
  let value = '';
  words.forEach((word, index) => {
    if (index > 0) value += gap(index - 1);
    value += strict ? word[0]!.toUpperCase() + word.slice(1) : word;
  });
  if (strict) value += (mixed ? draw.last! : separators[separator]) + String(draw.digit);
  return { value, bits: phraseBits(count, list.length, separator, strict) };
}
