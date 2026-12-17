import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { loadDictionaries } from '../scripts/dictionaries.ts';
import { separators, type Settings } from '../src/generator.ts';
import { defaultList, listFor, spellingRules } from '../src/lists.ts';
import {
  catalogs,
  defaultLocale,
  detectLocale,
  isLocale,
  locales,
  messages,
  type Lines,
  type TextKey,
} from '../src/locales/index.ts';
import { explain, places, storyCount, studyNote } from '../src/memory.ts';
import {
  check,
  grade,
  holds,
  summary,
  trail,
  type RandomSymbol,
  type Typing,
} from '../src/practice.ts';

const lists = loadDictionaries();

test('the registry names each language by its BCP 47 base tag and its own name', () => {
  assert.ok(locales.includes(defaultLocale));
  assert.deepEqual(locales, Object.keys(catalogs));
  for (const locale of locales) {
    // Detection matches the browser's base language, so a key is one.
    assert.deepEqual(Intl.getCanonicalLocales(locale), [locale]);
    assert.match(locale, /^[a-z]{2,3}$/);
    assert.ok(catalogs[locale].name.trim(), locale);
  }
  const names = locales.map((locale) => catalogs[locale].name);
  assert.equal(new Set(names).size, names.length);
});

test('a browser language picks its base language, or the default', () => {
  for (const locale of locales) {
    assert.equal(detectLocale(locale), locale);
    assert.equal(detectLocale(locale.toUpperCase() + '-XY'), locale);
  }
  assert.equal(detectLocale('de-AT'), 'de');
  assert.equal(detectLocale('en-GB'), 'en');
  // qaa–qtz are for private use and can never be registered. A three-letter
  // code for a registered language is not its key, which is the canonical tag.
  for (const tag of ['', 'qaa', 'qaa-FR', 'qtz-Latn-CH', 'deu', 'toString', '__proto__']) {
    assert.equal(detectLocale(tag), defaultLocale, tag);
  }
  assert.ok(!isLocale('constructor'));
});

test('every catalog has every string, with the same placeholders', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
  const reference = messages[defaultLocale];
  const keys = Object.keys(reference) as TextKey[];
  for (const locale of locales) {
    assert.deepEqual(Object.keys(messages[locale]).sort(), [...keys].sort(), locale);
    for (const key of keys) {
      const text = messages[locale][key];
      assert.ok(text.trim(), `${locale} ${key}`);
      assert.deepEqual(
        placeholders(text).sort(),
        placeholders(reference[key]).sort(),
        `${locale} ${key}`,
      );
      // The page fills in only these.
      for (const name of placeholders(text)) assert.ok(['step', 'word'].includes(name!), name);
    }
  }
});

test('every story line has a slot for each word, and its question has none', () => {
  const soft = String.fromCharCode(173);
  const slots = (sentence: string) => sentence.split('|').length - 1;
  for (const locale of locales) {
    const { trail: route } = catalogs[locale];
    const lines = (story: Lines, words: number, where: string) => {
      assert.equal(story.length, storyCount);
      for (const [sentence, prompt] of story) {
        const context = `${locale} ${where}: ${sentence}`;
        assert.equal(slots(sentence), words, context);
        assert.ok(!sentence.startsWith('|') && !sentence.startsWith(' '), context);
        assert.ok(!prompt.includes('|') && prompt.trim() === prompt, context);
        if (words === 2) assert.equal(slots(route.twin(sentence)), 2, context);
      }
    };
    for (const id of places) {
      const place = route.places[id];
      lines(place.stories, 2, id);
      // The short label only adds break points.
      assert.equal(place.short.replaceAll(soft, ''), place.label, `${locale} ${id}`);
      assert.ok(place.name.trim(), `${locale} ${id}`);
    }
    lines(route.alone, 1, 'alone');
    lines(route.digit, 1, 'digit');
    const labels = places.map((id) => route.places[id].label);
    assert.equal(new Set(labels).size, places.length, locale);
  }
});

test('every random symbol has a spoken name in every language', () => {
  for (const locale of locales) {
    const symbols = [...separators.mixed] as RandomSymbol[];
    const names = symbols.map((symbol) => catalogs[locale].practice.symbols[symbol]);
    for (const [i, name] of names.entries()) {
      assert.ok(name?.trim() && name !== symbols[i], `${locale} ${symbols[i]}`);
    }
    assert.equal(new Set(names).size, names.length, locale);
  }
});

// What reads as unfinished in any language: an unfilled value, or a doubled,
// leading or trailing space. A space next to punctuation is each language's
// own typography, as in French « . », so it is no sign of a missing value.
const UNFINISHED = /undefined|NaN|\[object|\$\{|\s{2}|^\s|\s$/;

test('finished text may space its punctuation the way its language does', () => {
  for (const text of [
    'Relie les mots avec «\u00a0.\u00a0».',
    'Relie les mots avec «\u00a0!\u00a0».',
    'Écris le chiffre du sommet\u202f!',
    'Verbinde die Wörter immer mit „.“.',
  ]) {
    assert.doesNotMatch(text, UNFINISHED);
  }
  for (const text of [
    'Join the words with  every time.',
    ' Join the words.',
    'Join the words with undefined.',
    'Join the words with NaN symbols.',
    'Join the words with [object Object].',
    'Join the words with ${symbol}.',
    'Join the words. ',
  ]) {
    assert.match(text, UNFINISHED);
  }
});

// What each catalog builds from values reads as finished text.
test('every catalog phrases every finding, rule and fact as finished text', () => {
  const finished = (text: string, context: string) => {
    assert.ok(text.trim(), context);
    assert.doesNotMatch(text, UNFINISHED, `${context}: ${text}`);
  };
  const phrase = (
    separator: keyof typeof separators,
    strict: boolean,
    dictionary = 'en',
  ): Settings => ({
    mode: 'phrase',
    dictionary,
    count: 8,
    separator,
    strict,
  });
  const password: Settings = {
    mode: 'password',
    groups: ['lower', 'upper', 'symbols'],
    length: 16,
  };
  const kinds: Typing[] = ['capitals', 'umlauts', 'spaces', 'symbols', 'separators'];
  const subsets = kinds.flatMap((_, n) => kinds.map((__, i) => kinds.slice(i, i + n + 1)));
  const attempts = (value: string) => [
    value,
    value.toUpperCase(),
    value.replace(/-/g, ' '),
    value.replace(/^(\w+)/, '$1x'),
    value.slice(0, -1) + '0',
    value.slice(0, value.length >> 1),
    ' ' + value,
    'nothing like it',
    '',
  ];
  for (const locale of locales) {
    const catalog = catalogs[locale];
    for (let step = 1; step <= 3; step++) finished(catalog.progress(step), locale);
    finished(catalog.reminders.title, locale);
    finished(catalog.reminders.text, locale);
    finished(catalog.noScript, locale);
    for (const subset of subsets) finished(catalog.practice.check(subset), `${locale} ${subset}`);
    for (const rule of Object.values(catalog.spelling)) {
      for (const text of [...rule.note, rule.study, rule.practice]) finished(text, locale);
    }
    for (const separator of Object.keys(separators) as (keyof typeof separators)[]) {
      for (const strict of [false, true]) {
        for (const dictionary of Object.keys(lists)) {
          const options = phrase(separator, strict, dictionary);
          const context = `${locale} ${separator} ${strict} ${dictionary}`;
          finished(studyNote(options, locale), context);
          finished(explain(options, 88, lists[dictionary]!.length, locale), context);
          const value = strict
            ? 'Hill-Cake-Stone-Map-Ear-Arrow-Jet-Hut-7'
            : 'hill-cake-stone-map-ear-arrow-jet-hut';
          for (const attempt of attempts(value)) {
            for (const guided of [false, true]) {
              const graded = grade(value, attempt, 'phrase');
              finished(summary(graded, options, locale, guided), context);
              finished(summary(graded, options, locale, guided, 'umlauts'), context);
            }
          }
        }
      }
    }
    finished(explain(password, 103, 2048, locale), locale);
    const secret = 'aB#dEf!hIj%lMn&p';
    for (const stop of trail(secret, 'password', locale)) {
      finished(stop.label, locale);
      finished(holds(stop, locale), locale);
    }
    for (const stop of trail('hill-cake-stone-map-ear-arrow-jet-7', 'phrase', locale)) {
      finished(holds(stop, locale), locale);
    }
    for (const attempt of attempts(secret)) {
      for (const guided of [false, true]) {
        finished(summary(grade(secret, attempt, 'password'), password, locale, guided), locale);
      }
    }
    finished(check(['case', 'joins', 'space'], phrase('mixed', true), locale), locale);
  }
});

test('every spelling rule belongs to a bundled list, and every language has a list', () => {
  for (const list of Object.keys(spellingRules)) assert.ok(Object.hasOwn(lists, list), list);
  assert.ok(Object.hasOwn(lists, defaultList));
  for (const locale of locales) {
    assert.equal(listFor(locale, lists), Object.hasOwn(lists, locale) ? locale : defaultList);
  }
  assert.equal(listFor('qaa', lists), defaultList);
  assert.equal(listFor('de', { en: [] }), 'en');
  assert.equal(listFor('toString', lists), defaultList);
});

// Outside src/locales/, code never names an interface language: it asks the
// registry and the catalogs. Reading the syntax alone, the guard counts a code
// only where code uses it as a language, so a word merely spelled like one,
// such as an id property or the br encoding, never counts, whichever languages
// are registered. That is a code
// - compared with, switched on, assigned or passed as a language, as a name
//   says (locale, navigator.language, Intl …) or a parameter's name or type
//   does; in any case there, as in navigator.language.toLowerCase() === 'de-at';
// - in a table of languages: keys typed Record<Locale, …>, or all codes with the
//   same kind of value, unlike { id: 'tab', min: 2 }; arrays and unions of codes;
// - read from a collection of languages: catalogs.de, const { de } = catalogs.
// A language's own module is reached through the registry only. The guard
// misses a code under another name, as in const german = 'de' or copy.de after
// const copy = catalogs, and a language whose name does not say so.
const LANGUAGE_WORDS = new Set(
  'lang langs language languages locale locales catalog catalogs messages intl i18n'.split(' '),
);
const COLLECTIONS = new Set(['langs', 'languages', 'locales', 'catalogs', 'messages']);
const LOGICAL = new Set(['??', '||', '&&']);
const COMPARING = new Set(['===', '!==', '==', '!=', '=', '??=', '||=', ...LOGICAL]);
const operator = (node: ts.BinaryExpression) => ts.tokenToString(node.operatorToken.kind) ?? '';

// toLocaleString is to, locale, string; accept-language is accept, language.
const words = (name: string) =>
  name.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/).map((word) => word.toLowerCase());
const saysLanguage = (...names: (string | undefined)[]) =>
  names.some((name) => words(name ?? '').some((word) => LANGUAGE_WORDS.has(word)));
const parse = (path: string, text = readFileSync(path, 'utf8')) =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
const unwrap = (node: ts.Node): ts.Node =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;
// The names along an expression: navigator.language.split('-')[0] has split,
// language and navigator.
const names = (node: ts.Node): string[] => {
  node = unwrap(node);
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) return [node.name.text, ...names(node.expression)];
  if (ts.isElementAccessExpression(node) || ts.isCallExpression(node) || ts.isNewExpression(node))
    return names(node.expression);
  if (ts.isBinaryExpression(node) && LOGICAL.has(operator(node)))
    return [...names(node.left), ...names(node.right)];
  if (ts.isConditionalExpression(node)) return [...names(node.whenTrue), ...names(node.whenFalse)];
  return [];
};
// The names a type uses: Locale in `${Locale}-AT` and language in
// Navigator['language'], but no literal of a type such as 'id' | 'lang'.
const typeNames = (type: ts.Node | undefined): string[] => {
  if (!type || (ts.isLiteralTypeNode(type) && !ts.isIndexedAccessTypeNode(type.parent))) return [];
  if (ts.isIdentifier(type) || ts.isStringLiteral(type)) return [type.text];
  const found: string[] = [];
  ts.forEachChild(type, (child) => void found.push(...typeNames(child)));
  return found;
};
const declared = (node: ts.Node) =>
  node as { name?: ts.Node; type?: ts.Node; initializer?: ts.Node };

// Which parameters of each function in these files take a language, by name:
// studyNote takes one second, listFor first. Functions of the same name share
// one entry.
function languageParameters(files: readonly ts.SourceFile[]) {
  const index = new Map<string, Set<number>>();
  const visit = (node: ts.Node) => {
    const fn = ts.isVariableDeclaration(node) ? node.initializer : node;
    const name = declared(node).name?.getText();
    if (name && fn && ts.isFunctionLike(fn)) {
      fn.parameters.forEach((parameter, i) => {
        if (saysLanguage(parameter.name.getText(), ...typeNames(parameter.type))) {
          index.set(name, (index.get(name) ?? new Set()).add(i));
        }
      });
    }
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return index;
}

function languageNames(files: readonly ts.SourceFile[], codes: Iterable<string> = locales) {
  const registered = new Set(codes);
  const parameters = languageParameters([...projectFiles, ...files]);
  // A language tag as code writes it: de, de-AT, zh-Hant, es-419.
  const TAG = /^([a-z]{2,3})(?:[-_][A-Z][a-z]{3})?(?:[-_](?:[A-Z]{2}|\d{3}))?$/;
  const isTag = (text: string, anyCase = false) =>
    registered.has((anyCase ? new RegExp(TAG, 'i') : TAG).exec(text)?.[1]?.toLowerCase() ?? '');
  const isCode = (node: ts.Node) => ts.isStringLiteralLike(node) && isTag(node.text);
  const isLanguage = (node: ts.Node) => saysLanguage(...names(node));
  // catalogs and messages are collections of languages; catalogs[locale] is one language.
  const isCollection = (node?: ts.Node) => {
    const inner = node && unwrap(node);
    if (!inner || !(ts.isIdentifier(inner) || ts.isPropertyAccessExpression(inner))) return false;
    return COLLECTIONS.has(words(names(inner)[0]!).at(-1)!);
  };
  const isTable = (table: ts.ObjectLiteralExpression | ts.TypeLiteralNode) => {
    const members = ts.isObjectLiteralExpression(table) ? table.properties : table.members;
    const kind = (member: ts.Node) =>
      ts.isPropertyAssignment(member) ? member.initializer.kind : declared(member).type?.getText();
    const type = declared(table.parent).type?.getText() ?? '';
    return (
      (members.length >= 2 &&
        members.every((member) =>
          isTag((member.name as { text?: string } | undefined)?.text ?? ''),
        ) &&
        new Set(members.map(kind)).size === 1) ||
      saysLanguage(/\bRecord<\s*([\w.]+)/.exec(type)?.[1])
    );
  };
  // Whether code expects a language where this value or literal type goes,
  // following it out through parentheses, conditionals, fallbacks, arrays and
  // unions.
  const usedAsLanguage = (child: ts.Node): boolean => {
    const parent = child.parent;
    if (
      (ts.isSatisfiesExpression(parent) || ts.isAsExpression(parent)) &&
      saysLanguage(...typeNames(parent.type))
    )
      return true;
    if (unwrap(parent) !== parent || ts.isLiteralTypeNode(parent)) return usedAsLanguage(parent);
    if (ts.isConditionalExpression(parent))
      return parent.condition !== child && usedAsLanguage(parent);
    if (ts.isArrayLiteralExpression(parent) || ts.isUnionTypeNode(parent)) {
      const items = ts.isUnionTypeNode(parent)
        ? parent.types.map((type) => (ts.isLiteralTypeNode(type) ? type.literal : type))
        : parent.elements;
      return (items.length >= 2 && items.every(isCode)) || usedAsLanguage(parent);
    }
    if (ts.isBinaryExpression(parent) && COMPARING.has(operator(parent)))
      return (
        isLanguage(parent.left === child ? parent.right : parent.left) ||
        (LOGICAL.has(operator(parent)) && usedAsLanguage(parent))
      );
    if (ts.isCaseClause(parent)) return isLanguage(parent.parent.parent.expression);
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      const position = parent.arguments?.indexOf(child as ts.Expression) ?? -1;
      const takes = parameters.get(names(parent.expression)[0] ?? '');
      return position >= 0 && (isLanguage(parent.expression) || !!takes?.has(position));
    }
    // In const { locale: chosen = 'de' }, locale says what the value is.
    const { name, type, initializer } = declared(parent);
    const property = ts.isBindingElement(parent) ? parent.propertyName?.getText() : undefined;
    return (
      (initializer === child || type === child) &&
      saysLanguage(name?.getText(), ...typeNames(type), property)
    );
  };
  const namesLanguage = (node: ts.Identifier | ts.StringLiteralLike): boolean => {
    const parent = node.parent;
    if (ts.isStringLiteralLike(node) && /\/locales\/(?!index\.ts$)./.test(node.text)) return true;
    if (!isTag(node.text, true)) return false;
    const exact = isTag(node.text);
    if (ts.isPropertyAccessExpression(parent))
      return exact && node === parent.name && isCollection(parent.expression);
    // catalogs['de'] names a member; catalogs[id] picks one by a value.
    if (ts.isElementAccessExpression(parent))
      return exact && ts.isStringLiteralLike(node) && isCollection(parent.expression);
    if (ts.isBindingElement(parent) && (parent.propertyName ?? parent.name) === node)
      return exact && isCollection(declared(parent.parent.parent).initializer);
    const table = parent.parent;
    if (
      declared(parent).name === node &&
      (ts.isObjectLiteralExpression(table) || ts.isTypeLiteralNode(table))
    )
      return exact && isTable(table);
    return ts.isStringLiteralLike(node) && usedAsLanguage(node);
  };

  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && namesLanguage(node)) {
      const context = ts.isLiteralTypeNode(node.parent) ? node.parent.parent : node.parent;
      found.push(`${node.getSourceFile().fileName}: ${context.getText().replace(/\s+/g, ' ')}`);
    }
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return found;
}

const typescriptIn = (dir: string, recursive = false) =>
  readdirSync(dir, { recursive, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => parse(`${dir}/${name.replaceAll('\\', '/')}`));
const projectFiles = [...typescriptIn('src', true), ...typescriptIn('scripts')];
const sourceFiles = projectFiles.filter((file) => !file.fileName.startsWith('src/locales/'));

test('outside src/locales/, no code names an interface language', () => {
  const paths = sourceFiles.map((file) => file.fileName);
  assert.ok(paths.includes('src/main.ts') && paths.includes('scripts/build.ts'), String(paths));
  assert.deepEqual(languageNames(sourceFiles), []);
  // Nor would it with any other language registered, so a translation never
  // needs an exception for code that only uses a word spelled like its code.
  // Every language Intl has a name for counts, but the codes that name none:
  // mul (multiple languages) and zxx (no linguistic content).
  const display = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });
  const letters = [...'abcdefghijklmnopqrstuvwxyz'];
  const two = letters.flatMap((first) => letters.map((second) => first + second));
  const known = [...two, ...two.flatMap((start) => letters.map((last) => start + last))].filter(
    (code) =>
      display.of(code) &&
      Intl.getCanonicalLocales(code)[0] === code &&
      !['mul', 'zxx'].includes(code),
  );
  for (const code of ['id', 'no', 'br', 'min', 'new']) assert.ok(known.includes(code), code);
  assert.deepEqual(languageNames(sourceFiles, known), []);
});

test('the guard finds each way code can name a language, and only those', () => {
  const named = [
    "if (locale === 'de') say();",
    "if (navigator.language === 'de-AT') say();",
    "if (navigator.language.toLowerCase() === 'de-at') say();",
    "switch (lang) { case 'en-GB': break; }",
    'const table = { en: 1, de: 2 };',
    "const quoted = { 'en': 1, 'de': 2 };",
    'type Table = { en: string; de: string };',
    "const greeting: Partial<Record<Locale, string>> = { de: 'Hallo' };",
    'const { de: german } = catalogs;',
    "const x = catalogs['de'] ?? catalogs.en;",
    'const fallbackLocale = `de`;',
    "let shown: Locale = 'de';",
    "const { locale = 'de' } = options;",
    "const preferredLocale = 'de' satisfies Locale;",
    "const preferred = 'de' satisfies Locale;",
    "const asked = 'de' as Locale;",
    "const { locale: chosen = 'de' } = options;",
    "const region = 'de-AT' satisfies `${Locale}-AT`;",
    "let selected: Navigator['language'] = 'de';",
    "pick('de');",
    "const supported = ['en', 'de'];",
    "type Supported = 'en' | 'de';",
    "document.documentElement.lang = 'de';",
    "navigator.language.startsWith('de');",
    "new Intl.NumberFormat('de-AT');",
    "studyNote(settings, 'de');",
    "listFor('de', lists);",
    "import { de } from './locales/de.ts';",
  ];
  // With id, no, br, min and tab registered, as for Indonesian, Norwegian,
  // Breton, Minangkabau and Tabassaran.
  const unrelated = [
    'more.id;',
    'target?.id;',
    'const { id } = more;',
    "const item = { id: 1, label: 'x' };",
    'const node = { id };',
    "if (encoding === 'br') say();",
    "accepted.includes('br');",
    "response.headers.get('content-encoding') === 'br';",
    "response.headers.set('Cache-Control', 'no-store');",
    "const policy = { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' };",
    "const answer: 'no' | 'yes' = 'no';",
    "const tab = { id: 'tab', min: 2 };",
    "console.log('id', locale);",
    'for (const id of locales) void catalogs[id];',
    "const attribute = 'id' satisfies 'id' | 'lang';",
    "let field: 'id' | 'lang' = 'id';",
  ];
  const source = [
    "import { catalogs, locales, type Locale } from './src/locales/index.ts';",
    "import { studyNote } from './src/memory.ts';",
    "import { listFor } from './src/lists.ts';",
    'declare const locale: Locale, lang: string, say: () => void;',
    'declare const settings: Parameters<typeof studyNote>[0];',
    'declare const lists: Parameters<typeof listFor>[1];',
    'declare const more: { id: number; size: number }, target: { id: number } | undefined;',
    'declare const encoding: string, accepted: string, response: Response;',
    'declare const options: { locale?: Locale };',
    'declare function pick(value: Locale): string;',
    ...named,
    ...unrelated,
  ].join('\n');
  const found = languageNames(
    [parse('probe.ts', source)],
    [...locales, 'id', 'no', 'br', 'min', 'tab'],
  ).map((line) => line.slice('probe.ts: '.length));
  assert.deepEqual(found, [
    "locale === 'de'",
    "navigator.language === 'de-AT'",
    "navigator.language.toLowerCase() === 'de-at'",
    "case 'en-GB': break;",
    'en: 1',
    'de: 2',
    "'en': 1",
    "'de': 2",
    'en: string;',
    'de: string',
    "de: 'Hallo'",
    'de: german',
    "catalogs['de']",
    'catalogs.en',
    'fallbackLocale = `de`',
    "shown: Locale = 'de'",
    "locale = 'de'",
    "'de' satisfies Locale",
    "'de' satisfies Locale",
    "'de' as Locale",
    "locale: chosen = 'de'",
    "'de-AT' satisfies `${Locale}-AT`",
    "selected: Navigator['language'] = 'de'",
    "pick('de')",
    "['en', 'de']",
    "['en', 'de']",
    "'en' | 'de'",
    "'en' | 'de'",
    "document.documentElement.lang = 'de'",
    "navigator.language.startsWith('de')",
    "new Intl.NumberFormat('de-AT')",
    "studyNote(settings, 'de')",
    "listFor('de', lists)",
    "import { de } from './locales/de.ts';",
  ]);
});
