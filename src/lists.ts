import type { Dictionaries } from './generator.ts';

// What the app knows about a word list beyond its words. A list is a .txt file
// in src/dictionaries named by its language code; anything about it that
// changes the advice the app gives is declared here.

/**
 * How a list writes letters it leaves out. "umlauts": ä, ö, ü and ß are
 * spelled out as ae, oe, ue and ss. A rule changes only the advice. Grading
 * reads letters written out this way for every list.
 */
export type SpellingRule = 'umlauts';

/** The lists that have a spelling rule, by list ID. Every other list has none. */
export const spellingRules: Readonly<Record<string, SpellingRule>> = { de: 'umlauts' };

export const spellingRule = (list: string): SpellingRule | undefined =>
  Object.hasOwn(spellingRules, list) ? spellingRules[list] : undefined;

/** Every build has the English list (see scripts/dictionaries.ts). */
export const defaultList = 'en';

/** The list to start with: the interface language's own, if it is bundled. */
export const listFor = (language: string, lists: Dictionaries): string =>
  Object.hasOwn(lists, language) ? language : defaultList;
