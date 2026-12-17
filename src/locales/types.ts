import type { SpellingRule } from '../lists.ts';
import type { Joining, PasswordStrength, PhraseStrength, PlaceId } from '../memory.ts';
import type { Findings, RandomSymbol, Typing } from '../practice.ts';
import type { text } from './en.ts';

// What every interface language supplies. Each catalog is complete: the
// compiler rejects one that leaves anything out, and nothing falls back to
// another language. The app decides what to say; a catalog decides how to
// say it, down to grammar and word order.

/**
 * The static strings, which data-text and data-label attributes name in the
 * page. English defines the keys. "{step}" and "{word}" stand for values the
 * page fills in, and every catalog keeps them in the same strings.
 */
export type Strings = { readonly [Key in keyof typeof text]: string };
export type TextKey = keyof Strings;

/**
 * One scene: a sentence and its picture-it question. Each "|" in the sentence
 * is replaced by one word of the secret, in order. No sentence starts with a
 * word: a blank there would hide where the sentence begins, and in some
 * languages the sentence would start in lower case. Questions never mention
 * the words.
 */
export type Line = readonly [sentence: string, prompt: string];
/** One line per story. "New story" cycles through them. */
export type Lines = readonly [Line, Line, Line, Line, Line, Line];

export interface Place {
  /** As on every screen: "Bridge". */
  label: string;
  /**
   * For the compact route on the success screen: the label, with a soft
   * hyphen where a long one may break. The route then breaks it at that
   * syllable, also where the browser has no hyphenation for the language.
   */
  short: string;
  /** How a sentence of feedback names it: "the Bridge", "auf der Brücke". */
  name: string;
  /** A scene with two words for each story. */
  stories: Lines;
}

/**
 * The memory trail. Scenes are applied only after sampling: neither their
 * wording nor their number can influence which words the generator accepts.
 */
export interface Trail {
  places: Readonly<Record<PlaceId, Place>>;
  /**
   * The trail always ends at the Summit. An odd word count leaves one word
   * there, and the strict format adds a digit after the last word. Line n of
   * both lists shares its props with the Summit's story n, so the scenes fit
   * together. A digit line has one "|", for the digit.
   */
  alone: Lines;
  digit: Lines;
  /**
   * A two-word sentence for the same word twice, such as "the cake … the
   * other cake", with both "|" kept. A language that needs nothing returns
   * it as it is.
   */
  twin(sentence: string): string;
}

export interface Strength {
  /** One more word's bits when they are not a whole number: "about 11.6". */
  about(bits: string): string;
  password(facts: PasswordStrength): string;
  phrase(facts: PhraseStrength): string;
}

export interface Practice {
  /** A character group's label: "Group 3". */
  group(number: number): string;
  /** What a stop holds, for people who cannot see its slots: "two words and the digit". */
  holds: { group(size: number): string; place(words: 1 | 2, digit: boolean): string };
  /** How a screen reader names each random symbol, as punctuation is often skipped. */
  symbols: Readonly<Record<RandomSymbol, string>>;
  /** A stop's mark when only its typing is off: "Check capitals and symbols". */
  check(kinds: readonly Typing[]): string;
  /**
   * What a check found, in words. A summary names places by their name and
   * groups by their number, and says nothing the findings do not hold.
   */
  summary(findings: Findings): string;
}

/** What a list's spelling rule asks, where each surface says it. */
export interface Spelling {
  /** Beside the word list picker, in parts that each stay whole on a line. */
  note: readonly string[];
  /** After the format rule of steps 1 and 2. */
  study: string;
  /** After a check of an attempt with the letters the list writes out. */
  practice: string;
}

export interface Catalog {
  /** The language's own name, as the language picker lists it. */
  name: string;
  /** Where the page cannot run its script, such as with JavaScript turned off. */
  noScript: string;
  text: Strings;
  /** Where practice stands: "Step 2 of 3". */
  progress(step: number): string;
  trail: Trail;
  strength: Strength;
  /**
   * How to type a passphrase, as steps 1 and 2 say it: the format rule, never
   * anything about the words. The digit is always at the Summit, the last
   * place for every word count.
   */
  format(joining: Joining, strict: boolean): string;
  spelling: Readonly<Record<SpellingRule, Spelling>>;
  practice: Practice;
  /** The calendar reminders. They never contain any part of the password. */
  reminders: { title: string; text: string };
}
