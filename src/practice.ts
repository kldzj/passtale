import { catalogs, type Locale } from './locales/index.ts';
import { separators, type Settings } from './generator.ts';
import { spellingRule, type SpellingRule } from './lists.ts';
import { chunks, joining, route, scenes, type Joining, type PlaceId } from './memory.ts';

// Practice keeps the route of the story on screen while the whole password is
// typed into one field. This module maps a result to its stops, grades an
// attempt stop by stop, and builds hints and the gaps of step 2. It has no DOM.
//
// A stop's label, icon and slots depend only on the settings and the number of
// words, never on the words drawn, so showing them during unaided recall
// reveals nothing about the secret. Grading results name stops, never content.

export type Mode = Settings['mode'];
export type Slot = 'word' | 'digit' | 'chars';

export interface Stop {
  kind: 'place' | 'group';
  /** The place, whose ID names its icon, or '' for a character group. */
  icon: PlaceId | '';
  /** As on every screen: "Bridge", "Brücke" or "Group 3". */
  label: string;
  /** For the compact route on the success screen: the label, or a group's number. */
  short: string;
  /** Each word and the final digit of a place, or one slot for a group. */
  slots: Slot[];
  /** How many characters a group has. Group sizes follow from the length alone. */
  size: number;
}

// Words are runs of letters and the digit is a run of numbers. Whatever sits
// between them separates them. An attempt is split the same way, so a German
// umlaut stays inside its word, even typed as a letter and a combining mark.
const TOKEN = /[\p{L}\p{M}]+|\p{N}+/gu;
const isDigit = (token: string) => /^\p{N}+$/u.test(token);
/** The digit at the end of a text split into words, if it has one. */
const finalDigit = (split: Split) =>
  split.tokens.length > 1 && isDigit(split.tokens.at(-1)!) ? split.tokens.at(-1) : undefined;

interface Split {
  tokens: string[];
  /** seps[i] comes before tokens[i]; the last entry follows the last token. */
  seps: string[];
  /** Where each token starts in the text. */
  starts: number[];
}

function split(value: string): Split {
  const tokens: string[] = [];
  const seps: string[] = [];
  const starts: number[] = [];
  let end = 0;
  for (const match of value.matchAll(TOKEN)) {
    seps.push(value.slice(end, match.index));
    tokens.push(match[0]);
    starts.push(match.index);
    end = match.index + match[0].length;
  }
  seps.push(value.slice(end));
  return { tokens, seps, starts };
}

// A digit typed right between two words stands where a symbol belongs, as
// when Shift is missed on "!" or "%". It is read as what separates them, so
// the words on either side still count as right. A digit at the end stays
// the digit.
function fold(text: Split): Split {
  const out: Split = { tokens: [], seps: [text.seps[0]!], starts: [] };
  text.tokens.forEach((token, i) => {
    const between =
      i > 0 &&
      i < text.tokens.length - 1 &&
      isDigit(token) &&
      !text.seps[i] &&
      !text.seps[i + 1] &&
      !isDigit(text.tokens[i - 1]!) &&
      !isDigit(text.tokens[i + 1]!);
    if (between) {
      out.seps[out.seps.length - 1] += token;
      return;
    }
    out.tokens.push(token);
    out.starts.push(text.starts[i]!);
    out.seps.push(text.seps[i + 1]!);
  });
  return out;
}

// The words alone, without a final digit. The text after the last word is
// what came before the digit when both texts have one to compare, otherwise
// what ends the text.
function withoutDigit(text: Split, both: boolean): Split {
  if (finalDigit(text) === undefined) return text;
  return {
    tokens: text.tokens.slice(0, -1),
    starts: text.starts.slice(0, -1),
    seps: [...text.seps.slice(0, -2), both ? text.seps.at(-2)! : text.seps.at(-1)!],
  };
}

// The German list writes umlauts and ß out as two letters. Neither list has
// any, so an attempt is read with them written out the same way, and the
// letters that came from one are known.
const spelledOut: Record<string, string> = {
  ä: 'ae',
  ö: 'oe',
  ü: 'ue',
  Ä: 'Ae',
  Ö: 'Oe',
  Ü: 'Ue',
  ß: 'ss',
  ẞ: 'SS',
};

function spellOut(text: string): { text: string; umlaut: boolean[] } {
  let out = '';
  const umlaut: boolean[] = [];
  for (const char of text) {
    const letters = spelledOut[char] ?? char;
    out += letters;
    for (let i = 0; i < letters.length; i++) umlaut.push(letters !== char);
  }
  return { text: out, umlaut };
}

// Two words per place along the route. The final digit belongs to the summit,
// which tells its story.
function owners(tokens: readonly string[]): { owner: number[]; places: number } {
  const places = Math.ceil(tokens.filter((token) => !isDigit(token)).length / 2);
  let words = 0;
  const owner = tokens.map((token) => (isDigit(token) ? places - 1 : Math.floor(words++ / 2)));
  return { owner, places };
}

export function trail(value: string, mode: Mode, locale: Locale): Stop[] {
  if (mode === 'password') {
    return chunks(value).map((group, index) => ({
      kind: 'group',
      icon: '',
      label: catalogs[locale].practice.group(index + 1),
      short: String(index + 1),
      slots: ['chars'],
      size: group.length,
    }));
  }
  const { tokens } = split(value);
  const { owner, places } = owners(tokens);
  const named = catalogs[locale].trail.places;
  return route(places).map((id, index) => ({
    kind: 'place',
    icon: id,
    label: named[id].label,
    short: named[id].short,
    slots: tokens.flatMap((token, i): Slot[] =>
      owner[i] === index ? [isDigit(token) ? 'digit' : 'word'] : [],
    ),
    size: 0,
  }));
}

/** What a stop holds, for people who cannot see the slots. */
export function holds(stop: Stop, locale: Locale): string {
  const { holds } = catalogs[locale].practice;
  if (stop.kind === 'group') return holds.group(stop.size);
  const words = stop.slots.filter((slot) => slot === 'word').length;
  return holds.place(words === 1 ? 1 : 2, stop.slots.includes('digit'));
}

// ---------------------------------------------------------------------------
// Grading

/**
 * What one stop of an attempt got wrong from memory: the right words in the
 * wrong order, an extra word, a missing word or a wrong one.
 */
export type Mark = 'right' | 'order' | 'extra' | 'missing' | 'wrong';
const severity: Record<Mark, number> = { right: 0, order: 1, extra: 2, missing: 3, wrong: 4 };
/** The stop holds a memory mistake, not just a typing detail. */
export const missed = (mark: Mark) => mark !== 'right';

/**
 * How the remembered text was typed: capitals, the separators between words
 * (or random symbols), and a stray space at the start, the end or between
 * groups. Each is tracked on its own, so one never hides another.
 */
export type Detail = 'case' | 'umlaut' | 'joins' | 'space';
const detailOrder: readonly Detail[] = ['case', 'umlaut', 'joins', 'space'];

export interface Grade {
  exact: boolean;
  /** One mark per stop, for its words. */
  marks: Mark[];
  /**
   * The final digit, graded on its own: right when it is right or there is
   * none. It belongs to the last stop; markOf() combines the two.
   */
  digit: Mark;
  /** Per stop, in a fixed order: what to check in how it was typed. */
  details: Detail[][];
  /** Letters that should be small were typed as capitals, as with Caps Lock. */
  capsLock: boolean;
  /** A space at the start or end of an attempt. */
  edges: boolean;
  /** A character password typed with spaces, such as between its groups. */
  spaces: boolean;
}

/**
 * How a stop came out: right only if its text is exactly right, typing if
 * only capitals, umlauts, separators or spaces differ, otherwise missed.
 */
export type Outcome = 'right' | 'typing' | 'missed';
export function outcome(result: Grade, stop: number): Outcome {
  if (missed(markOf(result, stop))) return 'missed';
  return result.details[stop]!.length ? 'typing' : 'right';
}

/** The mark a stop shows: its words', and at the last stop the digit's too. */
export function markOf(result: Grade, stop: number): Mark {
  const own = result.marks[stop]!;
  if (stop !== result.marks.length - 1) return own;
  return severity[result.digit] > severity[own] ? result.digit : own;
}

function graded(stops: number): Grade {
  return {
    exact: false,
    marks: Array<Mark>(stops).fill('right'),
    digit: 'right',
    details: Array.from({ length: stops }, () => []),
    capsLock: false,
    edges: false,
    spaces: false,
  };
}

function marker(result: Grade) {
  return {
    mark(stop: number, mark: Mark) {
      if (severity[mark] > severity[result.marks[stop]!]) result.marks[stop] = mark;
    },
    note(stop: number, detail: Detail) {
      const details = result.details[stop]!;
      if (details.includes(detail)) return;
      details.push(detail);
      details.sort((a, b) => detailOrder.indexOf(a) - detailOrder.indexOf(b));
    },
  };
}

const lower = (text: string) => text.toLowerCase();
const blank = (text: string) => !text.trim();

// Caps Lock turns small letters into capitals. Capitals typed with Shift
// come out small on some systems and stay capitals on others, but the same
// way every time.
function flipped(value: string, attempt: string): boolean {
  const want = [...value];
  const got = [...attempt];
  if (want.length !== got.length) return false;
  let small = 0;
  const capitals = new Set<boolean>();
  for (let i = 0; i < want.length; i++) {
    const a = want[i]!;
    const b = got[i]!;
    if (a.toLowerCase() !== b.toLowerCase()) return false;
    if (a === a.toLowerCase() && a !== a.toUpperCase()) {
      small++;
      if (b !== a.toUpperCase()) return false;
    } else if (a !== a.toLowerCase()) {
      capitals.add(b === a);
    }
  }
  return small >= 3 && capitals.size < 2;
}

/**
 * Compare an attempt with the secret and attribute every difference to the
 * stop where it happened. Only exact equality is success; this is feedback.
 */
export function grade(value: string, attempt: string, mode: Mode): Grade {
  return mode === 'password'
    ? gradeCharacters(value, attempt)
    : gradeWords(value, composeUmlauts(attempt));
}

// An umlaut typed as a vowel and a separate diaeresis reads like one typed as
// one letter. Nothing else is changed: a character that only looks like the
// right one, such as a Kelvin sign for a K, is graded as typed.
const composeUmlauts = (text: string) =>
  text.replace(/[aouAOU]\u0308/g, (pair) => pair.normalize('NFC'));

function gradeWords(value: string, attempt: string): Grade {
  const whole = split(value);
  const written = spellOut(attempt);
  const typedWhole = fold(split(written.text));
  const { owner, places } = owners(whole.tokens);
  const result = graded(places);
  if (attempt === value) return { ...result, exact: true };
  const last = places - 1;
  // The final digit is graded on its own, so a wrong, missing or extra digit
  // never hides that every word is right, and never makes a word look wrong.
  const wanted = finalDigit(whole);
  const given = finalDigit(typedWhole);
  const both = wanted !== undefined && given !== undefined;
  const secret = withoutDigit(whole, both);
  const typed = withoutDigit(typedWhole, both);
  words(result, secret, typed, owner, written.umlaut);
  result.digit =
    wanted === given
      ? 'right'
      : given === undefined
        ? 'missing'
        : wanted === undefined
          ? 'extra'
          : 'wrong';
  // After the digit, the end of the text.
  if (both) ends(result, last, whole.seps.at(-1)!, typedWhole.seps.at(-1)!);
  return result;
}

// Whatever ends a text: nothing, a separator where none belongs, or a space.
function ends(result: Grade, stop: number, want: string, got: string) {
  if (want === got) return;
  const { note } = marker(result);
  if (!want && blank(got)) {
    result.edges = true;
    note(stop, 'space');
  } else {
    note(stop, 'joins');
  }
}

/** Grade the words of an attempt, without a final digit, place by place. */
function words(
  result: Grade,
  secret: Split,
  typed: Split,
  owner: readonly number[],
  umlaut: readonly boolean[],
) {
  const { mark, note } = marker(result);
  const last = result.marks.length - 1;
  const places = result.marks.length;
  // Whether letters of a typed word, from one place to another, came from an
  // umlaut or ß.
  const umlauts = (t: number, from: number, to: number) =>
    umlaut.slice(typed.starts[t]! + from, typed.starts[t]! + to).includes(true);
  const S = secret.tokens;
  const T = typed.tokens;
  const n = S.length;
  const m = T.length;
  // Where each word of the secret starts and ends in the attempt, if it was typed.
  const start = Array<number>(n).fill(-1);
  const end = Array<number>(n).fill(-1);
  // The letters of a run of words, each with its word, where it starts in
  // that word, and what was typed right before it: the separator before a
  // word's first letter, nothing before the others.
  const letters = (split: Split, from: number, to: number) =>
    split.tokens.slice(from, to).flatMap((token, i) => {
      let at = 0;
      return [...token].map((char) => {
        const letter = { char, word: from + i, at, sep: at ? '' : split.seps[from + i]! };
        at += char.length;
        return letter;
      });
    });
  // Words s to s + k of the secret typed as words t to t + l, with the same
  // letters apart from capitals: one word as one, several as one, one in
  // pieces, or a boundary a few letters off. They are compared letter by
  // letter, so capitals, umlauts and separators count at the place of each
  // letter. What comes before the first letter is compared by the caller.
  const alike = (s: number, k: number, t: number, l: number) => {
    const got = letters(typed, t, t + l);
    letters(secret, s, s + k).forEach(({ char, word, sep }, x) => {
      const typedLetter = got[x]!;
      const stop = owner[word]!;
      const { at } = typedLetter;
      if (char !== typedLetter.char) note(stop, 'case');
      if (umlauts(typedLetter.word, at, at + typedLetter.char.length)) note(stop, 'umlaut');
      if (x && sep !== typedLetter.sep) note(stop, 'joins');
      if (start[word]! < 0) start[word] = typedLetter.word;
      end[word] = typedLetter.word;
    });
  };

  // Every word is right apart from capitals or what separates the words.
  // Compare letter by letter, so a missing or extra separator anywhere is found.
  const want = S.join('');
  const got = T.join('');
  if ([...want].length === [...got].length && lower(want) === lower(got)) {
    alike(0, n, 0, m);
    if (n) ends(result, 0, secret.seps[0]!, typed.seps[0]!);
    ends(result, last, secret.seps.at(-1)!, typed.seps.at(-1)!);
    result.capsLock = flipped(want, got);
    return;
  }

  // The words typed at each place, to tell a swap within a place from a mistake.
  const typedAt: string[][] = Array.from({ length: places }, () => []);
  for (const step of align(secret, typed)) {
    if (step.op === 'insert') {
      // An extra word belongs to the place it follows, or to the first place.
      const stop = step.before ? owner[step.before - 1]! : 0;
      mark(stop, 'extra');
      typedAt[stop]!.push(lower(T[step.t]!));
      continue;
    }
    const stop = owner[step.s]!;
    if (step.op === 'delete') {
      mark(stop, 'missing');
    } else if (step.op === 'change') {
      // A wrong word still stands in its place, so the separators on either
      // side of it are compared like any other.
      mark(stop, 'wrong');
      start[step.s] = end[step.s] = step.t;
      typedAt[stop]!.push(lower(T[step.t]!));
    } else {
      // The right letters, however the words were split.
      alike(step.s, step.k, step.t, step.l);
      for (let w = step.s; w < step.s + step.k; w++) typedAt[owner[w]!]!.push(lower(S[w]!));
    }
  }
  // The separator before each word that was typed. Between neighbours typed in
  // order there is one to compare. Where words were left out or added between
  // two typed words, any separator of the secret in that stretch could be the
  // one meant, so it is wrong only if none of the typed ones is among them.
  let previous = -1;
  for (let i = 0; i < n; i++) {
    if (start[i]! < 0) continue;
    const p = previous;
    previous = i;
    // Words typed as one share their typed word: nothing between them.
    if (p < 0 || start[i]! <= end[p]!) continue;
    const meant = secret.seps.slice(p + 1, i + 1);
    const between = typed.seps.slice(end[p]! + 1, start[i]! + 1);
    if (!between.some((sep) => meant.includes(sep))) note(owner[i]!, 'joins');
  }
  // Before the first word typed and after the last one. Where words were left
  // out or added there, the text there may be nothing or any separator of
  // that stretch of the secret. A space at either end is a space.
  const stretch = (stop: number, meant: string[], between: string[], edge: string) => {
    if (edge && blank(edge)) {
      result.edges = true;
      note(stop, 'space');
    } else if (!between.some((sep) => meant.includes(sep))) {
      note(stop, 'joins');
    }
  };
  const typedWords = start.flatMap((at, i) => (at < 0 ? [] : [i]));
  const first = typedWords[0];
  const final = typedWords.at(-1);
  if (first !== undefined && final !== undefined) {
    if (start[0] === 0) ends(result, 0, secret.seps[0]!, typed.seps[0]!);
    else {
      const before = typed.seps.slice(0, start[first]! + 1);
      stretch(owner[first]!, secret.seps.slice(0, first + 1), before, typed.seps[0]!);
    }
    if (end[n - 1] === m - 1) ends(result, last, secret.seps[n]!, typed.seps[m]!);
    else {
      const after = typed.seps.slice(end[final]! + 1);
      stretch(last, secret.seps.slice(final + 1), after, typed.seps[m]!);
    }
  }
  // The right words in the wrong order within one place.
  const sorted = (list: string[]) => [...list].sort().join('\n');
  result.marks.forEach((mark, stop) => {
    if (!missed(mark)) return;
    const own = S.filter((_, i) => owner[i] === stop).map(lower);
    if (sorted(own) === sorted(typedAt[stop]!)) result.marks[stop] = 'order';
  });
}

// A match is k words of the secret typed as l words with the same letters.
type Step =
  | { op: 'match'; s: number; k: number; t: number; l: number }
  | { op: 'change'; s: number; t: number }
  | { op: 'delete'; s: number }
  | { op: 'insert'; t: number; before: number };

// Costs for aligning words. Leaving a word out or adding one costs 10. A wrong
// word costs less the closer it is to the right one, and always less than
// half of that, so two swapped words stay two changes rather than a gap and an
// extra word. The right letters split into words another way, such as two
// words typed as one, one as two, or a separator typed a few letters off, are
// nearly free: that is a separator problem, not a memory problem. Each
// separator left out or added costs one join. A separator that differs costs
// next to nothing. It only decides between otherwise equal alignments, such as
// which of two identical words was left out.
const GAP = 10;
const JOIN = 1;
const TIE = 0.01;

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length]!;
}

const change = (a: string, b: string) =>
  4 + (5.5 * distance(lower(a), lower(b))) / Math.max(a.length, b.length);

/**
 * Align the words of the secret with the words typed. Words that agree at
 * either end, separators included, are matched first, so a word missing in
 * the middle shifts nothing after it. The rest gets a minimal-cost alignment.
 *
 * Each of the n·m pairs of a word of the secret and a typed word compares
 * letters until they differ or a word ends on both sides: O(n·m·L) steps at
 * most with L typed letters, though mostly the first letter already differs.
 * Pricing a wrong word compares letters too, O(L) for each letter of the
 * secret. Both stay small: a phrase has at most 12 words and the page caps
 * the attempt.
 */
function align(secret: Split, typed: Split): Step[] {
  const S = secret.tokens;
  const T = typed.tokens;
  const same = (a: string, b: string) => lower(a) === lower(b);
  // The separators before word i of the secret and word j of the attempt.
  const agree = (i: number, j: number) => secret.seps[i] === typed.seps[j];
  const both = (i: number, j: number) => same(S[i]!, T[j]!) && agree(i, j);
  let head = 0;
  while (head < S.length && head < T.length && both(head, head)) head++;
  let tail = 0;
  while (
    tail < S.length - head &&
    tail < T.length - head &&
    both(S.length - 1 - tail, T.length - 1 - tail)
  )
    tail++;
  const steps: Step[] = [];
  for (let i = 0; i < head; i++) steps.push({ op: 'match', s: i, k: 1, t: i, l: 1 });
  const a = S.slice(head, S.length - tail);
  const b = T.slice(head, T.length - tail);
  const n = a.length;
  const m = b.length;
  // Each word as its letters, all small.
  const small = (words: string[]) => words.map((word) => [...word].map(lower));
  const A = small(a);
  const B = small(b);
  // From word i of the secret and word j typed on, the letters agree up to
  // the first point where a word ends on both sides at once: k words of the
  // secret typed as l words. Nothing if a letter differs before that, or if
  // one side runs out of words.
  const run = (i: number, j: number): [k: number, l: number] | undefined => {
    let k = 0;
    let l = 0;
    let x = 0;
    let y = 0;
    for (;;) {
      const word = A[i + k];
      const piece = B[j + l];
      if (!word || !piece || word[x] !== piece[y]) return undefined;
      const done = ++x === word.length;
      const cut = ++y === piece.length;
      if (done) {
        k++;
        x = 0;
      }
      if (cut) {
        l++;
        y = 0;
      }
      if (done && cut) return [k, l];
    }
  };
  const width = m + 1;
  const cost = new Float64Array((n + 1) * width).fill(Infinity);
  const from: Step['op'][] = [];
  // How many words of each side a match took.
  const took: [k: number, l: number][] = [];
  cost[0] = 0;
  const relax = (i: number, j: number, value: number, op: Step['op'], k = 1, l = 1) => {
    if (value < cost[i * width + j]! - 1e-9) {
      cost[i * width + j] = value;
      from[i * width + j] = op;
      took[i * width + j] = [k, l];
    }
  };
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const here = cost[i * width + j]!;
      if (here === Infinity) continue;
      if (i < n && j < m) {
        const tie = agree(head + i, head + j) ? 0 : TIE;
        // The same word, or the same letters split another way, such as a
        // whole phrase typed without separators.
        const same = run(i, j);
        if (same) {
          const [k, l] = same;
          relax(i + k, j + l, here + tie + JOIN * (k - 1 + l - 1), 'match', k, l);
        }
        // A wrong word in place of the right one, unless it is the same.
        const one = same?.[0] === 1 && same[1] === 1;
        if (!one) relax(i + 1, j + 1, here + tie + change(a[i]!, b[j]!), 'change');
      }
      if (i < n) relax(i + 1, j, here + GAP, 'delete');
      if (j < m) relax(i, j + 1, here + GAP, 'insert');
    }
  }
  const middle: Step[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const op = from[i * width + j]!;
    const s = head + i;
    const t = head + j;
    if (op === 'match') {
      const [k, l] = took[i * width + j]!;
      middle.push({ op, s: s - k, k, t: t - l, l });
      i -= k;
      j -= l;
    } else if (op === 'change') {
      middle.push({ op, s: s - 1, t: t - 1 });
      i--;
      j--;
    } else if (op === 'delete') {
      middle.push({ op, s: s - 1 });
      i--;
    } else {
      middle.push({ op, t: t - 1, before: s });
      j--;
    }
  }
  steps.push(...middle.reverse());
  for (let k = tail; k > 0; k--) {
    steps.push({ op: 'match', s: S.length - k, k: 1, t: T.length - k, l: 1 });
  }
  return steps;
}

// Character passwords are graded character by character, so a slip marks
// only its own group.
function gradeCharacters(value: string, attempt: string): Grade {
  const groups = chunks(value);
  const owner = groups.flatMap((group, index) => Array<number>(group.length).fill(index));
  const result = graded(groups.length);
  if (attempt === value) return { ...result, exact: true };
  const { mark, note } = marker(result);
  // The groups are a visual aid and passwords never contain spaces, so a
  // space is a typing detail. Grade the characters without them.
  const typed: string[] = [];
  const spaced: number[] = [];
  for (const char of attempt) {
    if (!/\s/u.test(char)) typed.push(char);
    else if (spaced.at(-1) !== typed.length) spaced.push(typed.length);
  }
  result.spaces = spaced.length > 0;
  const { ops, inserted } = alignCharacters([...value], typed);
  // Which character of the secret each typed character stands for or follows.
  const near: number[] = [];
  ops.forEach((op, index) => {
    for (const _ of inserted[index]!) near.push(Math.max(0, index - 1));
    if (op !== 'delete') near.push(index);
  });
  for (const _ of inserted[value.length]!) near.push(value.length - 1);
  ops.forEach((op, index) => {
    if (op === 'case') note(owner[index]!, 'case');
    // A group cut short is missing something; a changed character is wrong.
    else if (op === 'delete') mark(owner[index]!, 'missing');
    else if (op !== 'match') mark(owner[index]!, 'wrong');
  });
  inserted.forEach((text, index) => {
    // Something typed before character index belongs to the group before it.
    if (text) mark(owner[Math.max(0, index - 1)]!, 'wrong');
  });
  // A space belongs to the group it follows, or to the first group.
  for (const at of spaced) note(owner[at ? near[at - 1]! : 0]!, 'space');
  result.capsLock = flipped(value, typed.join(''));
  return result;
}

type CharOp = 'match' | 'case' | 'change' | 'delete';

// Affine-gap alignment (Gotoh). Starting a gap costs extra, so one missing
// character is cheaper than pieces missing from two groups, and a change of
// case is cheaper than any other edit.
function alignCharacters(a: string[], b: string[]) {
  const OPEN = 1;
  const EXTEND = 2;
  const pairCost = [0, 1, 3] as const;
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const size = (n + 1) * width;
  const never = 2 ** 30;
  const pair = new Uint32Array(size).fill(never);
  const del = new Uint32Array(size).fill(never);
  const ins = new Uint32Array(size).fill(never);
  const kind = (i: number, j: number) =>
    a[i] === b[j] ? 0 : lower(a[i]!) === lower(b[j]!) ? 1 : 2;
  pair[0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const at = i * width + j;
      if (i && j) {
        const before = at - width - 1;
        pair[at] =
          Math.min(pair[before]!, del[before]!, ins[before]!) + pairCost[kind(i - 1, j - 1)];
      }
      if (i) {
        const up = at - width;
        del[at] = Math.min(pair[up]! + OPEN, del[up]!, ins[up]! + OPEN) + EXTEND;
      }
      if (j) {
        const left = at - 1;
        ins[at] = Math.min(pair[left]! + OPEN, ins[left]!, del[left]! + OPEN) + EXTEND;
      }
    }
  }
  const ops = Array<CharOp>(n);
  const inserted = Array<string>(n + 1).fill('');
  const tables = [pair, del, ins];
  const last = n * width + m;
  let state = [0, 1, 2].reduce(
    (best, s) => (tables[s]![last]! < tables[best]![last]! ? s : best),
    0,
  );
  let i = n;
  let j = m;
  // Walk back through the same choices. Gaps extend before they close.
  while (i > 0 || j > 0) {
    const at = i * width + j;
    const here = tables[state]![at]!;
    if (state === 0) {
      const cost = pairCost[kind(i - 1, j - 1)];
      ops[i - 1] = (['match', 'case', 'change'] as const)[kind(i - 1, j - 1)];
      const before = at - width - 1;
      state = [0, 1, 2].find((s) => tables[s]![before]! + cost === here)!;
      i--;
      j--;
    } else if (state === 1) {
      ops[i - 1] = 'delete';
      const up = at - width;
      state = del[up]! + EXTEND === here ? 1 : pair[up]! + OPEN + EXTEND === here ? 0 : 2;
      i--;
    } else {
      inserted[i] = b[j - 1]! + inserted[i]!;
      const left = at - 1;
      state = ins[left]! + EXTEND === here ? 2 : pair[left]! + OPEN + EXTEND === here ? 0 : 1;
      j--;
    }
  }
  return { ops, inserted };
}

// ---------------------------------------------------------------------------
// What a check says. Findings are built from marks, places and settings,
// never from the secret, the attempt or a random symbol, so whatever a
// catalog says about them is safe to show and to announce.

// The letters an attempt has typed against each spelling rule.
const ruleLetters: Record<SpellingRule, RegExp> = { umlauts: /[äöüßẞ]/i };

/**
 * The spelling rule of the list, when an attempt has a letter the list writes
 * out. It reads only the attempt and the list choice, never the secret: the
 * list has no such letters at all.
 */
export function spelling(attempt: string, settings: Settings): SpellingRule | undefined {
  if (settings.mode !== 'phrase') return undefined;
  const rule = spellingRule(settings.dictionary);
  return rule && ruleLetters[rule].test(composeUmlauts(attempt)) ? rule : undefined;
}

/**
 * What a check asks to look at in how something was typed. What separates
 * the words is named after the format: random symbols, spaces or separators.
 */
export type Typing = 'capitals' | 'umlauts' | 'spaces' | 'symbols' | 'separators';

function joins(settings: Settings): Typing {
  if (settings.mode !== 'phrase') return 'separators';
  const { kind } = joining(settings);
  return kind === 'symbols' ? 'symbols' : kind === 'space' ? 'spaces' : 'separators';
}

/** What typing details ask to check, each kind once. */
export function typing(details: readonly Detail[], settings: Settings): Typing[] {
  const kinds = details.map((detail): Typing => {
    if (detail === 'case') return 'capitals';
    if (detail === 'umlaut') return 'umlauts';
    return detail === 'space' ? 'spaces' : joins(settings);
  });
  return [...new Set(kinds)];
}

/** What a stop with typing details asks to check: "Check capitals and symbols". */
export function check(details: readonly Detail[], settings: Settings, locale: Locale): string {
  return catalogs[locale].practice.check(typing(details, settings));
}

/**
 * How a summary in the gaps step, where the text stays in the field, asks to
 * fix it: by naming what to fix and asking to check again ("fix"), or with a
 * request to fix it and check again at the end ("again").
 */
export type Retry = 'fix' | 'again';

/** What a check of a passphrase found, place by place. */
export type PlaceFindings = {
  of: 'places';
  retry: Retry | undefined;
  /** The list's spelling rule, when the attempt broke it. */
  spelling: SpellingRule | undefined;
} & (
  | { kind: 'none'; total: number }
  | {
      kind: 'missed';
      total: number;
      /** Places that are exactly right, as their marks say. */
      right: number;
      /** Places with a word that is wrong, missing, extra or out of order. */
      words: PlaceId[];
      /** The place with the digit, when the digit is wrong or missing. */
      digit: PlaceId | undefined;
      /** Only the last place is wrong, in its words and its digit. */
      together: boolean;
      /**
       * What to check in the typing where the words are right, one entry for
       * each set of places, so a place with two kinds of slip is named once.
       */
      typing: { kinds: Typing[]; places: PlaceId[] }[];
      /** A space at the start or end. */
      edges: boolean;
    }
  | {
      kind: 'typing';
      strict: boolean;
      capsLock: boolean;
      /** Capitals that break the format, where Caps Lock is not the reason. */
      capitals: boolean;
      /** Where what separates the words is wrong, and how the format joins them. */
      joins: { places: PlaceId[]; joining: Joining } | undefined;
      edges: boolean;
      /** Each kind of slip, for a summary that says what to fix. */
      slips: Typing[];
    }
);

/** What a check of a character password found, by group number from 1. */
export type GroupFindings = { of: 'groups'; retry: 'again' | undefined } & (
  | { kind: 'none'; total: number }
  | {
      kind: 'missed';
      total: number;
      right: number;
      /** Groups with a memory mistake or wrong capitals, which are random in a password. */
      groups: number[];
      spaces: boolean;
    }
  | { kind: 'typing'; capsLock: boolean; capitals: number[]; spaces: boolean }
);

export type Findings = PlaceFindings | GroupFindings;

/**
 * What a check found. `guided` is the gaps step, where the text stays in the
 * field. `rule` is the list's spelling rule, for an attempt that broke it.
 */
export function findings(
  result: Grade,
  settings: Settings,
  guided = false,
  rule?: SpellingRule,
): Findings {
  const total = result.marks.length;
  // Only stops marked Right count as right, so the count and the marks agree.
  const right = result.marks.filter((_, i) => outcome(result, i) === 'right').length;
  const where = <Id>(ids: readonly Id[], test: (index: number) => boolean) =>
    ids.filter((_, i) => test(i));
  // Typing details count only where the words are right.
  const detail = (i: number, kind: Detail) =>
    !missed(result.marks[i]!) && result.details[i]!.includes(kind);
  if (settings.mode === 'password') {
    const groups = result.marks.map((_, i) => i + 1);
    const retry = guided ? 'again' : undefined;
    const lost = where(groups, (i) => missed(result.marks[i]!));
    if (lost.length === total) return { of: 'groups', retry, kind: 'none', total };
    if (lost.length) {
      const flagged = where(groups, (i) => missed(result.marks[i]!) || detail(i, 'case'));
      return {
        of: 'groups',
        retry,
        kind: 'missed',
        total,
        right,
        groups: flagged,
        spaces: result.spaces,
      };
    }
    const capitals = where(groups, (i) => detail(i, 'case'));
    return {
      of: 'groups',
      retry,
      kind: 'typing',
      capsLock: result.capsLock,
      capitals,
      spaces: result.spaces,
    };
  }
  const places = route(total);
  const lost = where(places, (i) => missed(markOf(result, i)));
  if (lost.length === total) {
    return {
      of: 'places',
      retry: guided ? 'again' : undefined,
      spelling: rule,
      kind: 'none',
      total,
    };
  }
  const cased = where(places, (i) => detail(i, 'case'));
  const umlauted = where(places, (i) => detail(i, 'umlaut'));
  const joined = where(places, (i) => detail(i, 'joins'));
  if (lost.length) {
    // The words are named only where a word is wrong, and the digit on its own.
    const words = where(places, (i) => missed(result.marks[i]!));
    const digit = missed(result.digit) ? places[total - 1] : undefined;
    const typing: { kinds: Typing[]; places: PlaceId[] }[] = [];
    const add = (kind: Typing, at: PlaceId[]) => {
      if (!at.length) return;
      const same = typing.find((entry) => entry.places.join() === at.join());
      if (same) same.kinds.push(kind);
      else typing.push({ kinds: [kind], places: at });
    };
    add('capitals', cased);
    add('umlauts', umlauted);
    add(joins(settings), joined);
    return {
      of: 'places',
      retry: guided ? 'fix' : undefined,
      spelling: rule,
      kind: 'missed',
      total,
      right,
      words,
      digit,
      together: digit !== undefined && words.length === 1 && words[0] === digit,
      typing,
      edges: result.edges,
    };
  }
  const capitals = cased.length > 0 && !result.capsLock;
  const slips: Typing[] = [
    ...(capitals ? (['capitals'] as const) : []),
    ...(umlauted.length ? (['umlauts'] as const) : []),
    ...(joined.length ? [joins(settings)] : []),
  ];
  return {
    of: 'places',
    // Name what to fix when there is a kind of slip and no stray space.
    retry: !guided ? undefined : slips.length && !result.edges ? 'fix' : 'again',
    spelling: rule,
    kind: 'typing',
    strict: settings.strict,
    capsLock: result.capsLock,
    capitals,
    joins: joined.length ? { places: joined, joining: joining(settings) } : undefined,
    edges: result.edges,
    slips,
  };
}

/** What a check found, in words. */
export function summary(
  result: Grade,
  settings: Settings,
  locale: Locale,
  guided = false,
  rule?: SpellingRule,
): string {
  return catalogs[locale].practice.summary(findings(result, settings, guided, rule));
}

// ---------------------------------------------------------------------------
// Hints and gaps

/** Sentence text, a random symbol, or a slot holding the visible start of one part of the secret. */
export type Piece =
  | { text: string }
  | { symbol: string }
  | {
      slot: Slot;
      shown: string;
      /** Whether more of this part is hidden. A word shows "…", a group dots. */
      more: boolean;
      /** Hidden characters of a group. Group sizes are public; word lengths are not. */
      dots: number;
    };

/** The rungs of a hint, from the least help to the most. */
export type Rung = 'scene' | 'first' | 'more' | 'all';

export interface Hint {
  rung: Rung;
  /** A place's scene with slots, or a group's slot. */
  scene: Piece[];
  /** The scene's picture-it question. It never names the words. */
  prompt: string;
  /** With random symbols: the place's words in typing order, each symbol as its own piece. */
  pattern: Piece[];
  /** The next rung, if there is one. */
  next?: Rung;
}

interface Part {
  token: string;
  slot: Slot;
  /** The separator before it, if any. */
  before: string;
}

// The parts of the secret held by one stop.
function parts(value: string, mode: Mode, stop: number): Part[] {
  if (mode === 'password') return [{ token: chunks(value)[stop]!, slot: 'chars', before: '' }];
  const { tokens, seps } = split(value);
  const { owner } = owners(tokens);
  return tokens.flatMap((token, i): Part[] =>
    owner[i] === stop
      ? [{ token, slot: isDigit(token) ? 'digit' : 'word', before: i ? seps[i]! : '' }]
      : [],
  );
}

function show(part: Part, count: number): Piece {
  const shown = part.token.slice(0, count);
  return {
    slot: part.slot,
    shown,
    more: shown.length < part.token.length,
    dots: part.slot === 'chars' ? part.token.length - shown.length : 0,
  };
}

// How many characters each rung shows. The digit stays hidden until the last
// rung: a single character has no first letter to give.
const reveal: Record<Rung, (part: Part) => number> = {
  scene: () => 0,
  first: (part) => (part.slot === 'digit' ? 0 : 1),
  more: (part) => (part.slot === 'digit' ? 0 : Math.ceil(part.token.length / 2)),
  all: (part) => part.token.length,
};

// With random symbols, the words of a place in typing order with each symbol
// between them. A place starts with the symbol that joins it to the place
// before, the same one a check reports there. Every step that shows a
// place's scene shows its symbols too; recall without help shows neither.
function symbolic(settings: Settings, held: Part[], pieces: Piece[]): Piece[] {
  if (settings.mode !== 'phrase' || settings.separator !== 'mixed') return [];
  return held.flatMap((part, i) => [...(part.before ? [{ symbol: part.before }] : []), pieces[i]!]);
}

/** Step 1 with random symbols: a place's words with each symbol between them. */
export function pattern(value: string, settings: Settings, stop: number): Piece[] {
  const held = parts(value, settings.mode, stop);
  return symbolic(
    settings,
    held,
    held.map((part) => show(part, part.token.length)),
  );
}

type Characters<Text extends string> = Text extends `${infer First}${infer Rest}`
  ? First | Characters<Rest>
  : never;
/** One of the symbols a random separator is drawn from. */
export type RandomSymbol = Characters<(typeof separators)['mixed']>;

/** How a screen reader names a random symbol, as punctuation is often skipped. */
export function symbolName(symbol: string, locale: Locale): string {
  const names: Readonly<Record<string, string>> = catalogs[locale].practice.symbols;
  return Object.hasOwn(names, symbol) ? names[symbol]! : symbol;
}

/** The rungs of one stop. A rung that would show nothing new is left out. */
export function rungs(value: string, mode: Mode, stop: number): Rung[] {
  const held = parts(value, mode, stop);
  const ladder: Rung[] =
    mode === 'password' ? ['first', 'more', 'all'] : ['scene', 'first', 'more', 'all'];
  let previous = '';
  return ladder.filter((rung) => {
    const shown = held.map((part) => reveal[rung](part)).join();
    if (shown === previous) return false;
    previous = shown;
    return true;
  });
}

/** The hint of one stop at a rung, counted from 1. */
export function hint(
  value: string,
  settings: Settings,
  locale: Locale,
  variation: number,
  stop: number,
  level: number,
): Hint {
  const ladder = rungs(value, settings.mode, stop);
  const index = Math.min(Math.max(1, Math.trunc(level)), ladder.length) - 1;
  const rung = ladder[index]!;
  const held = parts(value, settings.mode, stop);
  const pieces = held.map((part) => show(part, reveal[rung](part)));
  const next = ladder[index + 1];
  const result: Hint = { rung, scene: pieces, prompt: '', pattern: [], ...(next && { next }) };
  if (settings.mode === 'password') return result;
  const scene = scenes(value, locale, variation)[stop]!;
  let slot = 0;
  result.scene = scene.parts.map((text, i) => (i % 2 ? pieces[slot++]! : { text }));
  result.prompt = scene.prompt;
  result.pattern = symbolic(settings, held, pieces);
  return result;
}

/**
 * Step 2: each place shows its scene with one word left out, alternating
 * between the first and second word along the route. A place with one word
 * leaves out that word. The digit is always left out: it is one character,
 * so showing it would only be copying, and it is the part most often dropped.
 * A character group shows its first half.
 */
export function gaps(
  value: string,
  settings: Settings,
  locale: Locale,
  variation: number,
): { scene: Piece[]; pattern: Piece[] }[] {
  if (settings.mode === 'password') {
    return chunks(value).map((group, index) => {
      const [part] = parts(value, 'password', index);
      return { scene: [show(part!, Math.ceil(group.length / 2))], pattern: [] };
    });
  }
  return scenes(value, locale, variation).map((scene, index) => {
    const held = parts(value, 'phrase', index);
    const pieces = gapPieces(held, index);
    let slot = 0;
    return {
      scene: scene.parts.map((text, i) => (i % 2 ? pieces[slot++]! : { text })),
      pattern: symbolic(settings, held, pieces),
    };
  });
}

// One place in step 2: the first or the second of two words left out, taking
// turns along the route, a single word left out, and the digit always.
function gapPieces(held: Part[], index: number): Piece[] {
  const words = held.filter((part) => part.slot === 'word').length;
  const gap = words === 2 && index % 2 === 0 ? 1 : 0;
  let word = 0;
  return held.map((part) => {
    const hidden = part.slot === 'digit' || word++ === gap;
    return show(part, hidden ? 0 : part.token.length);
  });
}

/**
 * Step 2 on a narrow screen, right above the field: the whole passphrase in
 * typing order with the same words left out as the places show, and the
 * separators between them. Random symbols are chips, as in the places.
 */
export function gapLine(value: string, settings: Settings): Piece[] {
  if (settings.mode !== 'phrase') return [];
  const line: Piece[] = [];
  for (let index = 0; ; index++) {
    const held = parts(value, 'phrase', index);
    if (!held.length) return line;
    gapPieces(held, index).forEach((piece, i) => {
      const before = held[i]!.before;
      if (before) line.push(settings.separator === 'mixed' ? { symbol: before } : { text: before });
      line.push(piece);
    });
  }
}
