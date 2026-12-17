import { de } from './de.ts';
import { en } from './en.ts';
import type { Catalog, Strings } from './types.ts';

export type { Catalog, Lines, Strings, TextKey } from './types.ts';

// Every interface language, in the order the language picker lists them. A
// key is the language's BCP 47 tag: it sets lang attributes and picks the
// number and list formats. Adding a language means adding its module here.
export const catalogs = { en, de } satisfies Record<string, Catalog>;

export type Locale = keyof typeof catalogs;
export const locales = Object.keys(catalogs) as Locale[];

/**
 * The page's language before the app runs (src/index.html says the same),
 * and the language for a browser whose language has no catalog.
 */
export const defaultLocale: Locale = 'en';

export const isLocale = (tag: string): tag is Locale => Object.hasOwn(catalogs, tag);

/** The interface language for a browser language such as "de-AT": its base language, if there is a catalog for it. */
export function detectLocale(tag: string): Locale {
  const base = tag.toLowerCase().split('-')[0]!;
  return isLocale(base) ? base : defaultLocale;
}

/** The static strings of every language, as the page and the tests look them up. */
export const messages = Object.fromEntries(
  locales.map((locale) => [locale, catalogs[locale].text]),
) as Record<Locale, Strings>;
