import test from 'node:test';
import assert from 'node:assert/strict';
import {
  check,
  findings,
  gapLine,
  gaps,
  grade,
  hint,
  holds,
  markOf,
  missed,
  outcome,
  pattern,
  rungs,
  spelling,
  summary,
  symbolName,
  trail,
  type Mode,
  type Piece,
} from '../src/practice.ts';
import { separators, type PhraseSettings, type Settings } from '../src/generator.ts';
import { loadDictionaries } from '../scripts/dictionaries.ts';
import { catalogs, locales, type Locale } from '../src/locales/index.ts';
import { places } from '../src/memory.ts';

const dictionaries = loadDictionaries();

// A small seeded generator, so every run checks the same phrases.
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Phrase {
  words: string[];
  gaps: string[];
  digit?: string;
}

const join = ({ words, gaps, digit }: Phrase) =>
  words.map((word, i) => (i ? gaps[i - 1] : '') + word).join('') +
  (digit === undefined ? '' : gaps[words.length - 1] + digit);

function phrases(
  list: readonly string[],
  count: number,
  seed: number,
  options: Partial<PhraseSettings> = {},
) {
  const next = random(seed);
  const pool = separators[options.separator ?? 'hyphen'];
  const pick = <T>(items: ArrayLike<T>) => items[Math.floor(next() * items.length)]!;
  return Array.from({ length: 256 }, (): Phrase => {
    let words = Array.from({ length: count }, () => pick(list));
    if (options.strict) words = words.map((word) => word[0]!.toUpperCase() + word.slice(1));
    const gaps = Array.from({ length: count }, () => pick(pool));
    return options.strict
      ? { words, gaps, digit: String(Math.floor(next() * 10)) }
      : { words, gaps };
  });
}

const settings = (options: Partial<PhraseSettings> = {}): PhraseSettings => ({
  mode: 'phrase',
  dictionary: 'en',
  count: 8,
  separator: 'hyphen',
  strict: false,
  ...options,
});

// Drop a word with the separator that joins it to the rest.
const drop = (phrase: Phrase, i: number) =>
  join({
    ...phrase,
    words: phrase.words.filter((_, j) => j !== i),
    gaps: phrase.gaps.filter((_, j) => j !== (i ? i - 1 : 0)),
  });

const place = (word: number) => Math.floor(word / 2);

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// The places that are not right: a memory mark, or what to check in how the
// words were typed ("case+joins").
function marked(value: string, attempt: string, mode: Mode = 'phrase'): [number, string][] {
  const result = grade(value, attempt, mode);
  return result.marks.flatMap((_, i): [number, string][] => {
    const mark = markOf(result, i);
    if (missed(mark)) return [[i, mark]];
    const details = result.details[i]!;
    return details.length ? [[i, details.join('+')]] : [];
  });
}

const said = (value: string, attempt: string, options: Settings, locale: Locale = 'en') =>
  summary(grade(value, attempt, 'phrase'), options, locale);

for (const [name, options] of [
  ['hyphens', {}],
  ['random symbols', { separator: 'mixed' }],
  ['capitals and a digit', { strict: true }],
] as const) {
  test(`leaving out a word or a separator marks only its own place (${name})`, () => {
    let cases = 0;
    let ambiguous = 0;
    for (const [dictionary, list] of Object.entries(dictionaries)) {
      for (const phrase of phrases(list, 8, dictionary.charCodeAt(0) * 7919, options)) {
        const value = join(phrase);
        const { words, gaps } = phrase;
        for (let i = 0; i < words.length; i++) {
          const attempt = drop(phrase, i);
          const marks = marked(value, attempt);
          cases++;
          // Next to an identical word typed with the same separator, either
          // copy could be the one left out. The separators break every other tie.
          const twin = [i - 1, i + 1].find(
            (j) => j >= 0 && j < words.length && j !== i && drop(phrase, j) === attempt,
          );
          if (twin !== undefined) {
            ambiguous++;
            assert.ok(
              [place(i), place(twin)].some((at) => equal(marks, [[at, 'missing']])),
              `${value} → ${attempt}`,
            );
            continue;
          }
          assert.deepEqual(marks, [[place(i), 'missing']], `${value} → ${attempt}`);
          assert.doesNotMatch(said(value, attempt, settings(options)), /Every word/);
        }
        for (let i = 1; i < words.length; i++) {
          const attempt = join({ ...phrase, gaps: gaps.map((gap, j) => (j === i - 1 ? '' : gap)) });
          cases++;
          assert.deepEqual(marked(value, attempt), [[place(i), 'joins']], `${value} → ${attempt}`);
          // A separator is a typing detail: every word is still right.
          assert.match(said(value, attempt, settings(options)), /^Every word/);
        }
        if (phrase.digit !== undefined) {
          const summit = place(words.length - 1);
          const plain = join({ words, gaps });
          assert.deepEqual(marked(value, plain), [[summit, 'missing']]);
          const wrong = join({ ...phrase, digit: String((Number(phrase.digit) + 1) % 10) });
          assert.deepEqual(marked(value, wrong), [[summit, 'wrong']]);
          assert.deepEqual(marked(value, plain + phrase.digit), [[summit, 'joins']]);
        }
      }
    }
    assert.equal(cases, Object.keys(dictionaries).length * 256 * 15);
    // Repeated neighbours are rare, so the strict check covers almost every case.
    assert.ok(ambiguous < cases / 100, String(ambiguous));
  });
}

test('an extra word marks the place it follows, and a swap marks the places involved', () => {
  for (const [dictionary, list] of Object.entries(dictionaries)) {
    const stranger = 'zzyzx';
    assert.ok(!list.includes(stranger));
    for (const phrase of phrases(list, 8, dictionary.charCodeAt(1) * 31).slice(0, 64)) {
      const value = join(phrase);
      const { words, gaps } = phrase;
      const hyphens = { ...phrase, gaps: gaps.map(() => '-') };
      for (let i = 0; i <= words.length; i++) {
        const attempt = join({
          ...hyphens,
          words: [...words.slice(0, i), stranger, ...words.slice(i)],
          gaps: [...hyphens.gaps, '-'],
        });
        assert.deepEqual(marked(value, attempt), [[i ? place(i - 1) : 0, 'extra']], attempt);
      }
      for (let i = 0; i + 1 < words.length; i++) {
        if (words[i] === words[i + 1]) continue;
        const swapped = [...words];
        [swapped[i], swapped[i + 1]] = [swapped[i + 1]!, swapped[i]!];
        const marks = marked(value, join({ ...hyphens, words: swapped }));
        if (place(i) === place(i + 1)) {
          assert.deepEqual(marks, [[place(i), 'order']]);
        } else {
          assert.deepEqual(marks, [
            [place(i), 'wrong'],
            [place(i + 1), 'wrong'],
          ]);
        }
      }
    }
  }
});

test('capitals, Caps Lock, stray spaces and separators are reported as typing details', () => {
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-Jet-Hut-7';
  const strict = settings({ strict: true });
  const say = (attempt: string, locale: Locale = 'en') => said(value, attempt, strict, locale);
  // Lowercase everywhere: every place has the wrong capitals, nothing else.
  const small = grade(value, value.toLowerCase(), 'phrase');
  assert.deepEqual(marked(value, value.toLowerCase()), [
    [0, 'case'],
    [1, 'case'],
    [2, 'case'],
    [3, 'case'],
  ]);
  assert.equal(small.capsLock, false);
  assert.equal(
    say(value.toLowerCase()),
    'Every word and the digit are right. Start every word with a capital letter and keep the rest lowercase.',
  );
  // Caps Lock flips every letter, with or without Shift for the capitals.
  for (const attempt of [value.toUpperCase(), 'hILL-cAKE-sTONE-mAP-eAR-aRROW-jET-hUT-7']) {
    assert.equal(grade(value, attempt, 'phrase').capsLock, true);
    assert.match(say(attempt), /Is Caps Lock on\?$/);
    assert.match(say(attempt, 'de'), /Ist die Feststelltaste aktiv\?$/);
  }
  // One word with the wrong capitals marks only its place.
  assert.deepEqual(marked(value, value.replace('Map', 'map')), [[1, 'case']]);
  assert.equal(
    say(' ' + value),
    'Every word and the digit are right. Remove the space at the start or end.',
  );
  assert.deepEqual(marked(value, value + '  '), [[3, 'space']]);
  assert.deepEqual(marked(value, ' ' + value), [[0, 'space']]);
  assert.equal(
    say(value.replaceAll('-', ' ')),
    'Every word and the digit are right. Join the words and the digit with “-” every time.',
  );
  // A wrong word and a wrong separator: the word comes first.
  assert.equal(
    say('Hill-Cake-Stone-Mop-Ear_Arrow-Jet-Hut-7'),
    '2 of 4 places are right. Take another look at the Bridge. Also check the separators at the Cabin.',
  );
  assert.equal(
    say('Hill-Cake-Stone-Mop-Ear_Arrow-Jet-Hut-7', 'de'),
    '2 von 4 Orten stimmen. Schau noch mal auf der Brücke vorbei. Prüfe außerdem die Trennzeichen in der Hütte.',
  );
  // Random symbols are part of the secret, so the place is named.
  const mixed = 'hill#cake%stone!map~ear*arrow=jet?hut';
  const options = settings({ separator: 'mixed' });
  const changed = 'hill#cake%stone!map~ear+arrow=jet?hut';
  assert.deepEqual(marked(mixed, changed), [[2, 'joins']]);
  assert.equal(
    said(mixed, changed, options),
    'Every word is right. Check the symbols at the Cabin.',
  );
  assert.deepEqual(marked(mixed, mixed.replace(/[^a-z]/g, '-')), [
    [0, 'joins'],
    [1, 'joins'],
    [2, 'joins'],
    [3, 'joins'],
  ]);
  // Nothing typed right at all.
  assert.equal(say('xx-yy'), 'None of the 4 places match yet.');
  assert.equal(say('xx-yy', 'de'), 'Noch stimmt keiner der 4 Orte.');
});

test('case and separator mistakes are tracked apart, so neither hides the other', () => {
  const value = 'Hill#Cake%Stone!Map~Ear*Arrow+7';
  const options = settings({ separator: 'mixed', strict: true, count: 6 });
  // Lowercase everywhere and one changed symbol: both are reported.
  const small = 'hill#cake%stone!map+ear*arrow+7';
  assert.deepEqual(marked(value, small), [
    [0, 'case'],
    [1, 'case'],
    [2, 'case+joins'],
  ]);
  assert.equal(
    said(value, small, options),
    'Every word and the digit are right. Start every word with a capital letter and keep the rest lowercase. Check the symbols at the Summit.',
  );
  const caps = 'HILL#CAKE%STONE!MAP+EAR*ARROW+7';
  assert.equal(grade(value, caps, 'phrase').capsLock, true);
  assert.deepEqual(marked(value, caps), [
    [0, 'case'],
    [1, 'case'],
    [2, 'case+joins'],
  ]);
  assert.equal(
    said(value, caps, options),
    'Every word and the digit are right. Is Caps Lock on? Check the symbols at the Summit.',
  );
  // Two words typed as one: each word's capitals count at its own place,
  // and the missing separator belongs to the second word's place.
  const hyphens = 'Hill-Cake-Stone-Map-Ear-Arrow-7';
  const merged = 'Hill-Cakestone-Map-Ear-Moon-7';
  assert.deepEqual(marked(hyphens, merged), [
    [1, 'case+joins'],
    [2, 'wrong'],
  ]);
  assert.equal(
    said(hyphens, merged, settings({ strict: true, count: 6 })),
    '1 of 3 places is right. Take another look at the Summit. Also check the capitals and separators at the Bridge.',
  );
  assert.equal(
    said(hyphens, merged, settings({ strict: true, count: 6 }), 'de'),
    '1 von 3 Orten stimmt. Schau noch mal am Gipfel vorbei. Prüfe außerdem die Großschreibung und die Trennzeichen auf der Brücke.',
  );
  // One word typed as two.
  assert.deepEqual(marked(hyphens, 'Hill-Ca-ke-Stone-Map-Ear-Arrow-7'), [[0, 'joins']]);
  assert.deepEqual(marked(hyphens, 'Hill-Ca-Ke-Stone-Map-Ear-Arrow-8'), [
    [0, 'case+joins'],
    [2, 'wrong'],
  ]);
});

test('repeated words are told apart by their separators', () => {
  // Leaving out the first "cake" with the symbol before it.
  const value = 'hill#cake%cake!map~ear*arrow';
  assert.deepEqual(marked(value, 'hill%cake!map~ear*arrow'), [[0, 'missing']]);
  assert.deepEqual(marked(value, 'hill#cake!map~ear*arrow'), [[1, 'missing']]);
  // With the same separator either copy explains it, so one place is named.
  const marks = marked('hill-cake-cake-map-ear-arrow', 'hill-cake-map-ear-arrow');
  assert.equal(marks.length, 1);
  assert.equal(marks[0]![1], 'missing');
});

test('a wrong word does not hide a changed separator after it', () => {
  // The symbol after Cake belongs to the Bridge, whose words are right.
  const value = 'Hill#Cake%Stone!Map~Ear*Arrow+7';
  assert.deepEqual(marked(value, 'Hill#Moon+Stone!Map~Ear*Arrow+7'), [
    [0, 'wrong'],
    [1, 'joins'],
  ]);
  assert.deepEqual(marked('Hill-Cake-Stone-Map-Ear-Arrow-7', 'Hill-Moon_Stone-Map-Ear-Arrow-7'), [
    [0, 'wrong'],
    [1, 'joins'],
  ]);
  // Every word, every list, mixed and fixed separators.
  let cases = 0;
  for (const [separator, other] of [
    ['mixed', ''],
    ['hyphen', '_'],
  ] as const) {
    for (const [dictionary, list] of Object.entries(dictionaries)) {
      for (const phrase of phrases(list, 8, dictionary.charCodeAt(0) * 13, { separator }).slice(
        0,
        32,
      )) {
        const value = join(phrase);
        for (let i = 0; i + 1 < phrase.words.length; i++) {
          const gap = phrase.gaps[i]!;
          const changed = other || (gap === '#' ? '%' : '#');
          const attempt = join({
            ...phrase,
            words: phrase.words.map((word, j) => (j === i ? 'zzyzx' : word)),
            gaps: phrase.gaps.map((g, j) => (j === i ? changed : g)),
          });
          cases++;
          const expected: [number, string][] =
            place(i + 1) === place(i)
              ? [[place(i), 'wrong']]
              : [
                  [place(i), 'wrong'],
                  [place(i + 1), 'joins'],
                ];
          assert.deepEqual(marked(value, attempt), expected, `${value} → ${attempt}`);
        }
      }
    }
  }
  assert.equal(cases, 2 * Object.keys(dictionaries).length * 32 * 7);
});

test('a missing or extra word does not hide a wrong separator at the next place', () => {
  const value = 'Hill#Cake%Stone!Map~Ear*Arrow+7';
  // Cake is missing, and the symbol before Stone is neither of the two.
  assert.deepEqual(marked(value, 'Hill+Stone!Map~Ear*Arrow+7'), [
    [0, 'missing'],
    [1, 'joins'],
  ]);
  // An extra word with the wrong symbol on both sides.
  assert.deepEqual(marked(value, 'Hill#Cake+Moon+Stone!Map~Ear*Arrow+7'), [
    [0, 'extra'],
    [1, 'joins'],
  ]);
  // Either symbol of a missing word's gap could be meant, so neither is wrong.
  assert.deepEqual(marked(value, 'Hill#Stone!Map~Ear*Arrow+7'), [[0, 'missing']]);
  assert.deepEqual(marked(value, 'Hill%Stone!Map~Ear*Arrow+7'), [[0, 'missing']]);
  assert.deepEqual(marked(value, 'Hill#Cake%Moon%Stone!Map~Ear*Arrow+7'), [[0, 'extra']]);
  assert.deepEqual(marked('Hill-Cake-Stone-Map-Ear-Arrow-7', 'Hill_Stone-Map-Ear-Arrow-7'), [
    [0, 'missing'],
    [1, 'joins'],
  ]);
  // The first place left out: what comes before the first word typed may be
  // nothing, or a separator of a word left out, but not another one.
  assert.deepEqual(marked(value, '+Stone!Map~Ear*Arrow+7'), [
    [0, 'missing'],
    [1, 'joins'],
  ]);
  for (const start of ['', '#', '%']) {
    assert.deepEqual(marked(value, start + 'Stone!Map~Ear*Arrow+7'), [[0, 'missing']]);
  }
  assert.deepEqual(marked(value, ' Stone!Map~Ear*Arrow+7'), [
    [0, 'missing'],
    [1, 'space'],
  ]);
  assert.equal(grade(value, ' Stone!Map~Ear*Arrow+7', 'phrase').edges, true);
  // The same at the end, where a space is still a space.
  assert.equal(grade(value, 'Hill#Cake%Stone!Map~Ear*Arrow ', 'phrase').edges, true);
  assert.equal(grade(value, 'Hill#Cake%Stone!Map~Ear*Arrow+', 'phrase').edges, false);
  assert.deepEqual(grade(value, 'Hill#Cake%Stone!Map~Ear*Arrow-', 'phrase').details[2], ['joins']);
  // Every word and gap, both lists, every count, fixed and random separators,
  // with and without capitals and a digit.
  let cases = 0;
  for (const separator of ['mixed', 'hyphen'] as const) {
    for (const strict of [false, true]) {
      for (const [dictionary, list] of Object.entries(dictionaries)) {
        for (let count = 6; count <= 12; count++) {
          const seed = dictionary.charCodeAt(0) * 31 + count * 7 + (strict ? 1 : 0);
          for (const phrase of phrases(list, count, seed, { separator, strict }).slice(0, 2)) {
            const value = join(phrase);
            const tokens = [...phrase.words, ...(phrase.digit === undefined ? [] : [phrase.digit])];
            // The place of each token: the digit belongs to the last place.
            const at = (t: number) => (t < count ? place(t) : place(count - 1));
            const other = (...gaps: string[]) =>
              separator === 'hyphen' ? '_' : [...'#%!~*+'].find((s) => !gaps.includes(s))!;
            const typed = (words: string[], gaps: string[]) =>
              words.map((word, i) => (i ? gaps[i - 1] : '') + word).join('');
            for (let i = 1; i + 1 < tokens.length; i++) {
              // Token i left out, and the gap before token i + 1 is wrong.
              const gaps = [...phrase.gaps];
              const wrong = other(gaps[i - 1]!, gaps[i]!);
              const kept = tokens.filter((_, t) => t !== i);
              const leftGaps = gaps.filter((_, g) => g !== i);
              leftGaps[i - 1] = wrong;
              const missing = typed(kept, leftGaps);
              const expected: [number, string][] =
                at(i + 1) === at(i)
                  ? [[at(i), 'missing']]
                  : [
                      [at(i), 'missing'],
                      [at(i + 1), 'joins'],
                    ];
              assert.deepEqual(marked(value, missing), expected, `${value} → ${missing}`);
              // An extra word after token i - 1, with a wrong gap on both sides.
              const extraWrong = other(gaps[i - 1]!);
              const extra = typed(
                [...tokens.slice(0, i), 'zzyzx', ...tokens.slice(i)],
                [...gaps.slice(0, i - 1), extraWrong, extraWrong, ...gaps.slice(i)],
              );
              const extraExpected: [number, string][] =
                at(i) === at(i - 1)
                  ? [[at(i - 1), 'extra']]
                  : [
                      [at(i - 1), 'extra'],
                      [at(i), 'joins'],
                    ];
              assert.deepEqual(marked(value, extra), extraExpected, `${value} → ${extra}`);
              cases += 2;
            }
            // The first one or two words left out, with a wrong separator or a
            // space before the first word typed.
            for (const k of [1, 2]) {
              const rest = typed(tokens.slice(k), phrase.gaps.slice(k));
              const wrong = other(...phrase.gaps.slice(0, k));
              const later = at(k) === 0 ? [] : [at(k)];
              const expected = (detail = ''): [number, string][] => [
                [0, 'missing'],
                ...(detail ? later : []).map((stop): [number, string] => [stop, detail]),
              ];
              assert.deepEqual(marked(value, wrong + rest), expected('joins'), wrong + rest);
              assert.deepEqual(marked(value, ' ' + rest), expected('space'), ' ' + rest);
              assert.equal(grade(value, ' ' + rest, 'phrase').edges, true, ' ' + rest);
              assert.deepEqual(marked(value, phrase.gaps[k - 1] + rest), expected(), rest);
              cases += 3;
            }
          }
        }
      }
    }
  }
  assert.ok(cases > 1200, String(cases));
});

test('a word typed in three or more pieces is a separator problem, even with a wrong digit', () => {
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-7';
  assert.deepEqual(marked(value, 'Hill-Cake-St-on-e-Map-Ear-Arrow-8'), [
    [1, 'joins'],
    [2, 'wrong'],
  ]);
  assert.deepEqual(marked(value, 'Hill-Cake-S-t-o-n-e-Map-Ear-Arrow-7'), [[1, 'joins']]);
  let cases = 0;
  for (const [dictionary, list] of Object.entries(dictionaries)) {
    for (const phrase of phrases(list, 8, dictionary.charCodeAt(0) * 5, { strict: true }).slice(
      0,
      16,
    )) {
      const value = join(phrase);
      const digit = String((Number(phrase.digit) + 1) % 10);
      phrase.words.forEach((word, i) => {
        const pieces = [word.slice(0, 1), word.slice(1, 2), word.slice(2)];
        const words = phrase.words.map((w, j) => (j === i ? pieces.join('-') : w));
        const attempt = join({ ...phrase, words, digit });
        const expected: [number, string][] =
          place(i) === 3
            ? [[3, 'wrong']]
            : [
                [place(i), 'joins'],
                [3, 'wrong'],
              ];
        assert.deepEqual(marked(value, attempt), expected, `${value} → ${attempt}`);
        cases++;
      });
    }
  }
  assert.equal(cases, Object.keys(dictionaries).length * 16 * 8);
});

test('a boundary moved between words is a separator problem, even with a wrong digit', () => {
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-7';
  for (const attempt of ['Hill-Cake-StoneM-ap-Ear-Arrow-8', 'Hill-Cake-St-oneM-ap-Ear-Arrow-8']) {
    assert.deepEqual(marked(value, attempt), [
      [1, 'joins'],
      [2, 'wrong'],
    ]);
  }
  // The digit typed right after the last word is a separator left out.
  assert.deepEqual(marked(value, 'Hill-Cake-StoneM-ap-Ear-Arrow8'), [
    [1, 'joins'],
    [2, 'wrong'],
  ]);
  assert.deepEqual(grade(value, 'Hill-Cake-Stone-Map-Ear-Arrow8', 'phrase').details[2], ['joins']);
  let cases = 0;
  for (const [dictionary, list] of Object.entries(dictionaries)) {
    for (const phrase of phrases(list, 8, dictionary.charCodeAt(0) * 3, { strict: true }).slice(
      0,
      16,
    )) {
      const value = join(phrase);
      const digit = String((Number(phrase.digit) + 1) % 10);
      for (let i = 0; i + 1 < phrase.words.length; i++) {
        const [left, right] = [phrase.words[i]!, phrase.words[i + 1]!];
        // One letter over to the left word, or one over to the right word.
        for (const [a, b, stops] of [
          [left + right[0], right.slice(1), [place(i + 1)]],
          [left.slice(0, -1), left.at(-1) + right, [place(i), place(i + 1)]],
        ] as const) {
          const words = phrase.words.map((w, j) => (j === i ? a : j === i + 1 ? b : w));
          const attempt = join({ ...phrase, words, digit });
          const expected = [...new Set([...stops, 3])].map((stop): [number, string] => [
            stop,
            stop === 3 ? 'wrong' : 'joins',
          ]);
          assert.deepEqual(marked(value, attempt), expected, `${value} → ${attempt}`);
          cases++;
        }
      }
    }
  }
  assert.equal(cases, Object.keys(dictionaries).length * 16 * 7 * 2);
});

test('a boundary moved between words is a separator problem when the digit is left out too', () => {
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-7';
  for (const attempt of ['Hill-Cake-StoneM-ap-Ear-Arrow', 'Hill-Cake-St-oneM-ap-Ear-Arrow']) {
    assert.deepEqual(marked(value, attempt), [
      [1, 'joins'],
      [2, 'missing'],
    ]);
  }
  let cases = 0;
  for (const [dictionary, list] of Object.entries(dictionaries)) {
    for (const phrase of phrases(list, 8, dictionary.charCodeAt(0) * 5, { strict: true }).slice(
      0,
      16,
    )) {
      const value = join(phrase);
      for (let i = 0; i + 1 < phrase.words.length; i++) {
        const [left, right] = [phrase.words[i]!, phrase.words[i + 1]!];
        for (const [a, b, stops] of [
          [left + right[0], right.slice(1), [place(i + 1)]],
          [left.slice(0, -1), left.at(-1) + right, [place(i), place(i + 1)]],
        ] as const) {
          const words = phrase.words.map((w, j) => (j === i ? a : j === i + 1 ? b : w));
          const attempt = join({ words, gaps: phrase.gaps });
          const expected = [...new Set([...stops, 3])].map((stop): [number, string] => [
            stop,
            stop === 3 ? 'missing' : 'joins',
          ]);
          assert.deepEqual(marked(value, attempt), expected, `${value} → ${attempt}`);
          cases++;
        }
      }
    }
  }
  assert.equal(cases, Object.keys(dictionaries).length * 16 * 7 * 2);
});

// One to three letters typed on the other side of the separator between two
// words, either way: the letters are right and in order, only the boundary
// moved. With d > 0 the right word gives letters to the left one.
function moveBoundary(words: readonly string[], i: number, d: number): string[] | undefined {
  const [left, right] = [words[i]!, words[i + 1]!];
  if ((d > 0 ? right : left).length <= Math.abs(d)) return undefined;
  const pair =
    d > 0 ? [left + right.slice(0, d), right.slice(d)] : [left.slice(0, d), left.slice(d) + right];
  return words.map((word, j) => (j === i ? pair[0]! : j === i + 1 ? pair[1]! : word));
}

type Slip = 'wrong' | 'missing' | 'extra' | 'split' | 'merge';
const slips: readonly Slip[] = ['wrong', 'missing', 'extra', 'split', 'merge'];

// A mistake at word w of a phrase whose other words are typed as they are:
// the text, the place it marks and the mark it gets there.
function slip(phrase: Phrase, kind: Slip, w: number): { text: string; stop: number; mark: string } {
  const words = [...phrase.words];
  const gaps = [...phrase.gaps];
  let stop = place(w);
  let mark: string = kind;
  if (kind === 'wrong') words[w] = 'zzyzx';
  if (kind === 'missing') {
    words.splice(w, 1);
    gaps.splice(w ? w - 1 : 0, 1);
  }
  if (kind === 'extra') {
    words.splice(w + 1, 0, 'zzyzx');
    gaps.splice(w, 0, gaps[w]!);
  }
  if (kind === 'split') {
    const cut = Math.ceil(words[w]!.length / 2);
    words[w] = words[w]!.slice(0, cut) + phrase.gaps[0] + words[w]!.slice(cut);
    mark = 'joins';
  }
  if (kind === 'merge') {
    words.splice(w, 2, words[w]! + words[w + 1]!);
    gaps.splice(w, 1);
    stop = place(w + 1);
    mark = 'joins';
  }
  return { text: join({ ...phrase, words, gaps }), stop, mark };
}

// How marked() shows a place: a memory mark wins over a typing detail, and
// the worse of two memory marks wins.
const severity = ['joins', 'order', 'extra', 'missing', 'wrong'];
const worst = (a: string | undefined, b: string) =>
  a !== undefined && severity.indexOf(a) > severity.indexOf(b) ? a : b;

test('a moved boundary is a separator problem, even with a mistake at another place', () => {
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-7';
  // Hand-picked cases: every letter of Lake and Bridge is there, in order,
  // and only the boundaries moved.
  for (const attempt of ['Hill-Cake-StoneM-ap-Ear-Arow-7', 'Hill-Cake-St-oneM-ap-Ear-Arow-7']) {
    assert.deepEqual(marked(value, attempt), [
      [1, 'joins'],
      [2, 'wrong'],
    ]);
  }
  assert.deepEqual(marked(value, 'Hill-Cake-St-oneM-ap-Ear-Arow'), [
    [1, 'joins'],
    [2, 'wrong'],
  ]);
  assert.deepEqual(marked(value, 'Hil-lCake-Stone-Map-Ear-Moon-7'), [
    [0, 'joins'],
    [2, 'wrong'],
  ]);
  assert.deepEqual(marked(value, 'Hill-Stone-Ma-pEar-Arrow-7'), [
    [0, 'missing'],
    [1, 'joins'],
    [2, 'joins'],
  ]);
  const mixed = 'hill!cake#stone%map~ear*arrow';
  assert.deepEqual(marked(mixed, 'hil!lcake#stone%map~eer*arrow'), [
    [0, 'joins'],
    [2, 'wrong'],
  ]);
  assert.deepEqual(marked(mixed, 'hillca!ke#stone%map*arrow'), [
    [0, 'joins'],
    [2, 'missing'],
  ]);
  assert.deepEqual(marked(mixed, 'hillca!ke#stone%map~ear*zzyzx*arrow'), [
    [0, 'joins'],
    [2, 'extra'],
  ]);
  assert.equal(
    said(value, 'Hill-Cake-St-oneM-ap-Ear-Arow-7', settings({ strict: true, count: 6 })),
    '1 of 3 places is right. Take another look at the Summit. Also check the separators at the Bridge.',
  );
  // Generated: every separator, with and without capitals and a digit, both
  // lists and their shortest and longest words, every boundary, one to three
  // letters either way, and each kind of mistake at another place, away from
  // the boundary. Then the same right next to it: at a neighbouring word or
  // at one of the two places around it. With a digit, it is also wrong or
  // left out at times.
  const { en, de } = dictionaries;
  const lists = {
    en: en!,
    de: de!,
    short: [...en!, ...de!].filter((word) => word.length <= 4),
    long: [...en!, ...de!].filter((word) => word.length >= 9),
  };
  let cases = 0;
  let seed = 1;
  for (const separator of Object.keys(separators) as (keyof typeof separators)[]) {
    for (const strict of [false, true]) {
      for (const [name, list] of Object.entries(lists)) {
        const count = 6 + (seed % 7);
        const sample = phrases(list, count, seed++ * 101, { separator, strict }).slice(0, 2);
        for (const phrase of sample) {
          const value = join(phrase);
          const { words } = phrase;
          for (let i = 0; i + 1 < count; i++) {
            const around = [place(i), place(i + 1)];
            for (const d of [1, 2, 3, -1, -2, -3]) {
              const moved = moveBoundary(words, i, d);
              if (!moved) continue;
              const stops = d > 0 ? [place(i + 1)] : around;
              // Each kind of mistake away from the boundary and right next to
              // it. A split or merge keeps every letter, so it is also tried
              // with a wrong word at yet another place.
              const trials = slips.flatMap((kind) => [
                { kind, near: false, also: false },
                { kind, near: true, also: false },
                ...(kind === 'split' || kind === 'merge'
                  ? [{ kind, near: false, also: true }]
                  : []),
              ]);
              for (const { kind, near, also } of trials) {
                const touched = (w: number) => (kind === 'merge' ? [w, w + 1] : [w]);
                const errorAt = (w: number) => (kind === 'merge' ? place(w + 1) : place(w));
                const candidates = words.flatMap((_, w) => {
                  const hit = touched(w);
                  if (!hit.every((t) => t < count && (t < i || t > i + 1))) return [];
                  const next =
                    around.includes(errorAt(w)) || hit.some((t) => t === i - 1 || t === i + 2);
                  return next === near ? [w] : [];
                });
                if (!candidates.length) continue;
                const w = candidates[cases % candidates.length]!;
                const others = words.flatMap((_, v) =>
                  also &&
                  v !== i &&
                  v !== i + 1 &&
                  !touched(w).includes(v) &&
                  ![...around, errorAt(w)].includes(place(v))
                    ? [v]
                    : [],
                );
                if (also && !others.length) continue;
                const v = others[cases % Math.max(1, others.length)];
                const digits = strict ? ['right', 'wrong', 'missing'][cases % 3]! : 'right';
                const typed: Phrase = {
                  words: moved.map((word, j) => (j === v ? 'zzyzx' : word)),
                  gaps: phrase.gaps,
                };
                if (digits === 'right' && phrase.digit !== undefined) typed.digit = phrase.digit;
                if (digits === 'wrong') typed.digit = String((Number(phrase.digit) + 1) % 10);
                const { text, stop, mark } = slip(typed, kind, w);
                const expected = (at: number) => {
                  const marks = new Map<number, string>(stops.map((s) => [s, 'joins']));
                  marks.set(at, worst(marks.get(at), mark));
                  if (v !== undefined) marks.set(place(v), worst(marks.get(place(v)), 'wrong'));
                  const summit = place(count - 1);
                  if (digits !== 'right') marks.set(summit, worst(marks.get(summit), digits));
                  return [...marks].sort((a, b) => a[0] - b[0]);
                };
                const got = marked(value, text);
                cases++;
                // Next to an identical word, either copy could be the one left out.
                const twins = kind === 'missing' ? [w - 1, w + 1] : [];
                const twin = twins.find(
                  (j) =>
                    touched(j).every((t) => t >= 0 && t < count && (t < i || t > i + 1)) &&
                    slip(typed, kind, j).text === text,
                );
                if (twin !== undefined && equal(got, expected(place(twin)))) continue;
                assert.deepEqual(got, expected(stop), `${name}: ${value} → ${text}`);
              }
            }
          }
        }
      }
    }
  }
  assert.ok(cases > 50000, String(cases));
});

test('a wrong or missing digit is named, and the words only where a word is wrong', () => {
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-7';
  const strict = settings({ strict: true, count: 6 });
  const say = (attempt: string, guided: boolean, locale: Locale = 'en') =>
    summary(grade(value, attempt, 'phrase'), strict, locale, guided);
  for (const attempt of ['Hill-Cake-Stone-Map-Ear-Arrow-8', 'Hill-Cake-Stone-Map-Ear-Arrow']) {
    assert.equal(
      say(attempt, true),
      '2 of 3 places are right. Fix the digit at the Summit and check again.',
    );
    assert.equal(
      say(attempt, true, 'de'),
      '2 von 3 Orten stimmen. Korrigiere die Ziffer am Gipfel und prüfe noch mal.',
    );
    assert.equal(say(attempt, false), '2 of 3 places are right. Check the digit at the Summit.');
    assert.equal(say(attempt, false, 'de'), '2 von 3 Orten stimmen. Prüfe die Ziffer am Gipfel.');
  }
  // The summit still shows that something is wrong there.
  assert.deepEqual(marked(value, 'Hill-Cake-Stone-Map-Ear-Arrow'), [[2, 'missing']]);
  assert.deepEqual(marked(value, 'Hill-Cake-Stone-Map-Ear-Arrow-8'), [[2, 'wrong']]);
  // A wrong word as well.
  assert.equal(
    say('Hill-Cake-Stone-Map-Ear-Arow-8', true),
    '2 of 3 places are right. Fix the words and the digit at the Summit and check again.',
  );
  assert.equal(
    say('Hill-Cake-Stone-Mop-Ear-Arrow-8', true),
    '1 of 3 places is right. Fix the words at the Bridge and the digit at the Summit and check again.',
  );
  assert.equal(
    say('Hill-Cake-Stone-Mop-Ear-Arrow-8', true, 'de'),
    '1 von 3 Orten stimmt. Korrigiere die Wörter auf der Brücke und die Ziffer am Gipfel und prüfe noch mal.',
  );
  assert.equal(
    say('Hill-Cake-Stone-Mop-Ear-Arrow-8', false),
    '1 of 3 places is right. Take another look at the Bridge. Check the digit at the Summit.',
  );
  // Only a word wrong: only the words are named.
  assert.equal(
    say('Hill-Cake-Stone-Map-Ear-Arow-7', true),
    '2 of 3 places are right. Fix the words at the Summit and check again.',
  );
});

test('a digit typed for a symbol, as with Shift missed, is a separator slip at its place', () => {
  const value = 'hill!cake!stone!map!ear!arrow!moon!tree';
  const bang = settings({ separator: 'bang' });
  assert.deepEqual(marked(value, 'hill!cake1stone!map!ear!arrow!moon!tree'), [[1, 'joins']]);
  assert.deepEqual(marked(value, 'hill1cake!stone!map!ear!arrow!moon!tree'), [[0, 'joins']]);
  assert.equal(
    said(value, 'hill!cake1stone!map!ear!arrow!moon!tree', bang),
    'Every word is right. Join the words with “!” every time.',
  );
  // Random symbols: % typed as 5.
  assert.deepEqual(marked('hill%cake#stone&map', 'hill%cake#stone7map'), [[1, 'joins']]);
  assert.deepEqual(marked('hill%cake#stone&map', 'hill5cake#stone&map'), [[0, 'joins']]);
  // The final digit stays its own: a slip before it, and a wrong one.
  const strict = 'Hill!Cake!Stone!Map!Ear!Arrow!7';
  assert.deepEqual(marked(strict, 'Hill!Cake1Stone!Map!Ear!Arrow!7'), [[1, 'joins']]);
  assert.deepEqual(marked(strict, 'Hill!Cake1Stone!Map!Ear!Arrow!8'), [
    [1, 'joins'],
    [2, 'wrong'],
  ]);
  assert.deepEqual(marked(strict, 'Hill!Cake!Stone!Map!Ear!Arrow7'), [[2, 'joins']]);
  // Every gap of generated phrases, one at a time.
  const shifted: Record<string, string> = {
    '!': '1',
    '@': '2',
    '#': '3',
    $: '4',
    '%': '5',
    '^': '6',
    '&': '7',
    '*': '8',
    '(': '9',
    ')': '0',
  };
  let cases = 0;
  for (const separator of ['bang', 'mixed'] as const) {
    for (const strict of [false, true]) {
      for (const phrase of phrases(dictionaries.en!, 8, 7 + cases, { separator, strict }).slice(
        0,
        8,
      )) {
        const value = join(phrase);
        phrase.gaps.slice(0, phrase.words.length - 1).forEach((gap, i) => {
          const digit = shifted[gap];
          if (!digit) return;
          const gaps = phrase.gaps.map((g, j) => (j === i ? digit : g));
          const attempt = join({ ...phrase, gaps });
          assert.deepEqual(
            marked(value, attempt),
            [[place(i + 1), 'joins']],
            `${value} → ${attempt}`,
          );
          cases++;
        });
      }
    }
  }
  assert.ok(cases > 100, String(cases));
});

test('a decomposed umlaut reads like a composed one, and only the exact text succeeds', () => {
  const german = settings({ dictionary: 'de' });
  const value = 'baum-haus-kuerbis-rose-brot-ball';
  const composed = 'baum-haus-kürbis-rose-brot-ball';
  const decomposed = composed.normalize('NFD');
  assert.notEqual(decomposed, composed);
  assert.deepEqual(marked(value, decomposed), [[1, 'umlaut']]);
  assert.deepEqual(marked(value, decomposed), marked(value, composed));
  assert.equal(spelling(decomposed, german), spelling(composed, german));
  assert.equal(spelling(decomposed, german), 'umlauts');
  // Canonically equal text is not the secret: a Kelvin sign is not a K.
  const kelvin = String.fromCharCode(0x212a);
  const strict = 'Kuchen-Haus-Rose-Brot-Ball-Baum-7';
  const lookalike = kelvin + strict.slice(1);
  assert.equal(lookalike.normalize('NFC'), strict);
  assert.equal(grade(strict, lookalike, 'phrase').exact, false);
  assert.deepEqual(marked(strict, lookalike), [[0, 'case']]);
  // Another mistake elsewhere does not make it a K either.
  assert.deepEqual(marked(strict, lookalike.slice(0, -1) + '8'), [
    [0, 'case'],
    [2, 'wrong'],
  ]);
  // Nor in a character password, which is compared as typed.
  const password = 'aB3$xY9!KLm2#pQ';
  const typed = password.slice(0, 8) + kelvin + password.slice(9);
  assert.deepEqual(marked(password, typed, 'password'), [[2, 'case']]);
  assert.deepEqual(marked(password, typed.slice(0, -1) + '~', 'password'), [
    [2, 'case'],
    [3, 'wrong'],
  ]);
  // A character password with a decomposed letter is not the password.
  const accented = 'aB3$xY9!kLm2#p' + String.fromCharCode(0xe9);
  assert.equal(grade(accented, accented.normalize('NFD'), 'password').exact, false);
  // Every word with ae, oe or ue, typed with the umlaut either way.
  let cases = 0;
  for (const phrase of phrases(dictionaries.de!, 8, 77).slice(0, 64)) {
    const value = join(phrase);
    phrase.words.forEach((word, i) => {
      const umlaut = word.replace(/ae|oe|ue/, (pair) => ({ ae: 'ä', oe: 'ö', ue: 'ü' })[pair]!);
      if (umlaut === word) return;
      const nfc = join({ ...phrase, words: phrase.words.map((w, j) => (j === i ? umlaut : w)) });
      const nfd = nfc.normalize('NFD');
      assert.deepEqual(marked(value, nfd), marked(value, nfc), nfd);
      // The word is right, written with an umlaut: a typing slip, not memory.
      assert.deepEqual(marked(value, nfc), [[place(i), 'umlaut']], nfc);
      cases++;
    });
  }
  assert.ok(cases > 20, String(cases));
});

test('an umlaut or ß for the letters the list spells out is a typing slip at its own place', () => {
  const german = settings({ dictionary: 'de' });
  const value = 'baum-haus-kuerbis-rose-strasse-ball';
  assert.deepEqual(marked(value, 'baum-haus-kürbis-rose-straße-ball'), [
    [1, 'umlaut'],
    [2, 'umlaut'],
  ]);
  // Capitals and umlauts are told apart, also inside words typed as one.
  const strict = 'Kuchen-Kuerbis-Rose-Brot-Ball-Baum-7';
  assert.deepEqual(marked(strict, 'Kuchen-kürbis-Rose-Brot-Ball-Baum-7'), [[0, 'case+umlaut']]);
  assert.deepEqual(marked(strict, 'KuchenKürbis-Rose-Brot-Ball-Baum-7'), [[0, 'umlaut+joins']]);
  assert.deepEqual(marked(strict, 'Kuchen-Kür-bis-Rose-Brot-Ball-Baum-7'), [[0, 'umlaut+joins']]);
  assert.deepEqual(marked(strict, 'ÜKuchen-Kürbis-Rose-Brot-Ball-Baum-7'), [[0, 'wrong']]);
  // A word that is wrong apart from its umlaut is still wrong.
  assert.deepEqual(marked(value, 'baum-haus-kürbs-rose-strasse-ball'), [[1, 'wrong']]);
  // Every word typed with one: nothing goes amiss in the summary.
  assert.equal(check(['umlaut'], german, 'en'), 'Check umlauts');
  assert.equal(check(['umlaut'], german, 'de'), 'Umlaute prüfen');
  assert.equal(check(['case', 'umlaut'], german, 'en'), 'Check capitals and umlauts');
  const graded = grade(value, 'baum-haus-kürbis-rose-strasse-ball', 'phrase');
  assert.equal(outcome(graded, 1), 'typing');
  assert.equal(summary(graded, german, 'en'), 'Every word is right.');
  assert.equal(
    summary(graded, german, 'en', true),
    'Every word is right. Fix the umlauts and check again.',
  );
  assert.equal(
    summary(graded, german, 'de', true),
    'Alle Wörter stimmen. Korrigiere die Umlaute und prüfe noch mal.',
  );
  const both = grade(value, 'baum-haus-kürbis-rose-strasse-bell', 'phrase');
  assert.equal(
    summary(both, german, 'en'),
    '1 of 3 places is right. Take another look at the Summit. Also check the umlauts at the Bridge.',
  );
});

test('words typed as one run, however long, are a separator problem', () => {
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-7';
  // Every separator left out and a wrong digit: the words are all there.
  assert.deepEqual(marked(value, 'HillCakeStoneMapEarArrow8'), [
    [0, 'joins'],
    [1, 'joins'],
    [2, 'wrong'],
  ]);
  assert.deepEqual(marked(value, 'Hill-CakeStoneMap-Ear-Moon-7'), [
    [1, 'joins'],
    [2, 'wrong'],
  ]);
  assert.deepEqual(marked(value, 'hill-cakestonemap-ear-arrow-7'), [
    [0, 'case'],
    [1, 'case+joins'],
    [2, 'case'],
  ]);
});

test('the count in a summary includes only places that are exactly right', () => {
  const value = 'Hill#Cake%Stone!Map~Ear*Arrow+7';
  const options = settings({ separator: 'mixed', strict: true, count: 6 });
  // Wrong capitals everywhere and a wrong digit: no place is right.
  const attempt = 'hill#cake%stone!map~ear*arrow+8';
  assert.equal(
    said(value, attempt, options),
    'No place is exactly right yet. Check the digit at the Summit. Also check the capitals at the Lake, the Bridge, and the Summit.',
  );
  assert.equal(
    said(value, attempt, options, 'de'),
    'Noch stimmt kein Ort genau. Prüfe die Ziffer am Gipfel. Prüfe außerdem die Großschreibung am See, auf der Brücke und am Gipfel.',
  );
  // The count always matches the places marked Right.
  for (const typed of [
    attempt,
    'Hill#Cake%stone!map~Ear*Arrow+8',
    'Hill#Cake%Stone!Map~Ear*Moon+7',
  ]) {
    const result = grade(value, typed, 'phrase');
    const right = result.marks.filter((_, i) => outcome(result, i) === 'right').length;
    const text = said(value, typed, options);
    if (right) assert.match(text, new RegExp(`^${right} of 3 places`), typed);
    else assert.match(text, /^No place is exactly right yet\./, typed);
  }
  // Character groups: a group with a space is not counted as right either.
  const password: Settings = { mode: 'password', groups: ['lower', 'upper'], length: 12 };
  const secret = 'aBcDeFgHiJkL';
  assert.equal(
    summary(grade(secret, 'aBcD eFgHiJkx', 'password'), password, 'en'),
    '1 of 3 groups is right. Check group 3. Type the password without spaces.',
  );
});

test('in the gaps step the text stays, so the summary says what to fix and to check again', () => {
  const value = 'hill-cake-stone-map-ear-arrow-moon-tree';
  const options = settings();
  const guided = (attempt: string, locale: Locale = 'en') =>
    summary(grade(value, attempt, 'phrase'), options, locale, true);
  assert.equal(
    guided('hill-cake-stone-mop-ear-arrow-moon-tree'),
    '3 of 4 places are right. Fix the words at the Bridge and check again.',
  );
  assert.equal(
    guided('hill-cake-stone-mop-ear-arrow-moon-tree', 'de'),
    '3 von 4 Orten stimmen. Korrigiere die Wörter auf der Brücke und prüfe noch mal.',
  );
  assert.equal(
    guided('hill-cake-stone-mop-ear_arrow-moon-tree'),
    '2 of 4 places are right. Fix the words at the Bridge and check again. Also check the separators at the Cabin.',
  );
  assert.equal(
    guided('hill-cake-stone-map-ear_arrow-moon-tree'),
    'Every word is right. Join the words with “-” every time. Fix the separators and check again.',
  );
  assert.equal(
    guided('hill-cake-stone-map-ear_arrow-moon-tree', 'de'),
    'Alle Wörter stimmen. Verbinde die Wörter immer mit „-“. Korrigiere die Trennzeichen und prüfe noch mal.',
  );
  assert.equal(
    guided('Hill-cake-stone-map-ear-arrow-moon-tree'),
    'Every word is right. Type every word in lowercase. Fix the capitals and check again.',
  );
  assert.equal(
    guided('a-b-c-d-e-f-g-h'),
    'None of the 4 places match yet. Fix it and check again.',
  );
  assert.equal(
    guided(' hill-cake-stone-map-ear-arrow-moon-tree'),
    'Every word is right. Remove the space at the start or end. Fix it and check again.',
  );
  // From memory, the summary does not ask to fix and check again.
  assert.equal(
    summary(grade(value, 'hill-cake-stone-mop-ear-arrow-moon-tree', 'phrase'), options, 'en'),
    '3 of 4 places are right. Take another look at the Bridge.',
  );
  // Groups too.
  const password: Settings = { mode: 'password', groups: ['lower', 'upper'], length: 12 };
  const secret = 'aBcDeFgHiJkL';
  assert.equal(
    summary(grade(secret, 'aBcDeFgHiJkx', 'password'), password, 'en', true),
    '2 of 3 groups are right. Check group 3. Fix it and check again.',
  );
});

test('no place shows as right unless its text is exactly right', () => {
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-Jet-Hut-7';
  const strict = settings({ strict: true });
  const outcomes = (attempt: string, secret = value, mode: Mode = 'phrase') => {
    const result = grade(secret, attempt, mode);
    return result.marks.map((_, i) => outcome(result, i));
  };
  const typing = ['typing', 'typing', 'typing', 'typing'];
  // A rule missed everywhere marks every place, and the summary explains it once.
  assert.deepEqual(outcomes(value.toLowerCase()), typing);
  assert.deepEqual(outcomes(value.toUpperCase()), typing);
  assert.deepEqual(outcomes(value.replaceAll('-', ' ')), typing);
  assert.deepEqual(outcomes(value.replaceAll('-', '')), typing);
  assert.deepEqual(outcomes(' ' + value), ['typing', 'right', 'right', 'right']);
  assert.deepEqual(outcomes(value + '-'), ['right', 'right', 'right', 'typing']);
  assert.deepEqual(outcomes(value.toLowerCase().replace('hut', 'hat')), [
    'typing',
    'typing',
    'typing',
    'missed',
  ]);
  // What to check, in the words of each separator.
  const mixed = settings({ separator: 'mixed' });
  const space = settings({ separator: 'space' });
  assert.equal(check(['case'], strict, 'en'), 'Check capitals');
  assert.equal(check(['joins'], strict, 'en'), 'Check separators');
  assert.equal(check(['joins'], mixed, 'en'), 'Check symbols');
  assert.equal(check(['joins'], space, 'en'), 'Check spaces');
  assert.equal(check(['joins', 'space'], space, 'en'), 'Check spaces');
  assert.equal(check(['case', 'joins'], mixed, 'en'), 'Check capitals and symbols');
  assert.equal(check(['case', 'joins'], mixed, 'de'), 'Großschreibung und Sonderzeichen prüfen');
  assert.equal(check(['space'], strict, 'de'), 'Leerzeichen prüfen');
  // A character password: capitals and spaces mark their own groups.
  const password: Settings = { mode: 'password', groups: ['lower', 'upper'], length: 8 };
  assert.deepEqual(outcomes('abcdefgh', 'aBcDeFgH', 'password'), ['typing', 'typing']);
  assert.deepEqual(outcomes('AbCdEfGh', 'aBcDeFgH', 'password'), ['typing', 'typing']);
  assert.deepEqual(marked('aBcDeFgH', 'aBcD eFgH', 'password'), [[0, 'space']]);
  assert.deepEqual(marked('aBcDeFgH', ' aBcDeFgH', 'password'), [[0, 'space']]);
  assert.deepEqual(marked('aBcDeFgH', 'aBcD eFgx', 'password'), [
    [0, 'space'],
    [1, 'wrong'],
  ]);
  assert.equal(check(['case', 'space'], password, 'en'), 'Check capitals and spaces');
  assert.equal(
    summary(grade('aBcDeFgH', 'aBcD eFgx', 'password'), password, 'en'),
    'No group is exactly right yet. Check group 2. Type the password without spaces.',
  );
});

test('what a check says depends on the marks and the route, never on the words', () => {
  for (const locale of locales) {
    for (const count of [6, 7, 8, 11, 12]) {
      for (const strict of [false, true]) {
        const [one, two] = phrases(dictionaries.en!, count, count * 3 + Number(strict), { strict });
        const a = join(one!);
        const b = join(two!);
        assert.deepEqual(trail(a, 'phrase', locale), trail(b, 'phrase', locale));
        // The same mistake on two different phrases reads the same.
        const slip = (phrase: Phrase) =>
          join({ ...phrase, words: phrase.words.map((word, i) => (i === 2 ? word + 'q' : word)) });
        const options = settings({ count, strict });
        const text = said(a, slip(one!), options, locale);
        assert.equal(text, said(b, slip(two!), options, locale));
        assert.doesNotMatch(text, new RegExp(one!.words[2]!, 'i'));
      }
    }
  }
});

test('the route puts two words at each place and the digit at the summit', () => {
  const en = trail('Hill-Cake-Stone-Map-Ear-Arrow-Jet-7', 'phrase', 'en');
  assert.deepEqual(
    en.map((stop) => [stop.label, stop.slots.join(' '), holds(stop, 'en')]),
    [
      ['Lake', 'word word', 'two words'],
      ['Bridge', 'word word', 'two words'],
      ['Cabin', 'word word', 'two words'],
      ['Summit', 'word digit', 'one word and the digit'],
    ],
  );
  const de = trail('hill-cake-stone-map-ear-arrow-jet-hut-cow-dog-elk-fox', 'phrase', 'de');
  assert.deepEqual(
    de.map((stop) => [stop.icon && catalogs.de.trail.places[stop.icon].name, stop.short]),
    [
      ['am See', 'See'],
      ['auf der Brücke', 'Brücke'],
      ['im Wald', 'Wald'],
      ['in der Hütte', 'Hütte'],
      ['am Lagerfeuer', 'Lager\u00adfeuer'],
      ['am Gipfel', 'Gipfel'],
    ],
  );
  assert.equal(holds(de[0]!, 'de'), 'zwei Wörter');
  // Every screen names a place the same way; only the sentences add "am" or "the".
  for (const stop of [...en, ...de]) assert.equal(stop.short.replace(/\u00ad/g, ''), stop.label);
  const groups = trail('aB3$xY9!kLm2#pQ', 'password', 'de');
  assert.deepEqual(
    groups.map((stop) => [stop.label, holds(stop, 'de')]),
    [
      ['Gruppe 1', '4 Zeichen'],
      ['Gruppe 2', '4 Zeichen'],
      ['Gruppe 3', '3 Zeichen'],
      ['Gruppe 4', '4 Zeichen'],
    ],
  );
});

test('character passwords are graded group by group', () => {
  const value = 'aB3$xY9!kLm2#pQ';
  const options: Settings = {
    mode: 'password',
    groups: ['lower', 'upper', 'digits', 'symbols'],
    length: 15,
  };
  const check = (attempt: string) => grade(value, attempt, 'password');
  const flagged = (attempt: string) =>
    check(attempt).marks.flatMap((mark, group) => (mark === 'right' ? [] : [group]));
  assert.equal(check(value).exact, true);
  // Each character left out or changed marks its own group.
  for (let i = 0; i < value.length; i++) {
    const group = [4, 8, 11, 15].findIndex((end) => i < end);
    assert.deepEqual(flagged(value.slice(0, i) + value.slice(i + 1)), [group], `drop ${i}`);
    assert.deepEqual(flagged(value.slice(0, i) + '~' + value.slice(i + 1)), [group]);
  }
  assert.deepEqual(marked(value, 'Ab3$xY9!kLm2#pQ', 'password'), [[0, 'case']]);
  assert.equal(
    summary(check('Ab3$xY9!kLm2#pQ'), options, 'en'),
    'The characters are right. Check the capitals in group 1.',
  );
  assert.equal(
    summary(check('aB3$ xY9! kLm 2#pQ'), options, 'en'),
    'Every character is right. Type the password without spaces.',
  );
  assert.equal(
    summary(check('aB3$xY9kLm2#pQ'), options, 'de'),
    '3 von 4 Gruppen stimmen. Prüfe Gruppe 2.',
  );
  assert.equal(summary(check('xxxxxxxxxxxxxxx'), options, 'en'), 'None of the 4 groups match yet.');
  // Groups cut short are missing something; a changed character is not quite right.
  assert.deepEqual(marked(value, value.slice(0, 8), 'password'), [
    [2, 'missing'],
    [3, 'missing'],
  ]);
  assert.deepEqual(marked(value, value.slice(0, 9) + '~' + value.slice(10), 'password'), [
    [2, 'wrong'],
  ]);
  assert.equal(check('AB3$XY9!KLM2#PQ').capsLock, true);
  assert.equal(check('AB3$XY9!KLM2#Pq').capsLock, false);
});

test('hint ladders add one step at a time and keep the digit for the last', () => {
  const strict = settings({ strict: true, count: 7 });
  const value = 'Hill-Cake-Stone-Map-Ear-Arrow-Jet-7';
  const slots = (pieces: ReturnType<typeof hint>['scene']) =>
    pieces.flatMap((piece) => ('slot' in piece ? [piece.shown + (piece.more ? '…' : '')] : []));
  assert.deepEqual(rungs(value, 'phrase', 3), ['scene', 'first', 'more', 'all']);
  const ladder = [1, 2, 3, 4].map((level) => hint(value, strict, 'en', 0, 3, level));
  assert.deepEqual(
    ladder.map((step) => slots(step.scene)),
    [
      ['…', '…'],
      ['J…', '…'],
      ['Je…', '…'],
      ['Jet', '7'],
    ],
  );
  assert.deepEqual(
    ladder.map((step) => step.next),
    ['first', 'more', 'all', undefined],
  );
  assert.ok(ladder.every((step) => step.prompt === ladder[0]!.prompt && step.prompt.endsWith('?')));
  // Levels outside the ladder stay on it.
  assert.equal(hint(value, strict, 'en', 0, 3, 9).rung, 'all');
  assert.equal(hint(value, strict, 'en', 0, 3, 0).rung, 'scene');
  // The blank scene is the same for every passphrase of this length, apart
  // from "the other", which shows that a pair repeats. So it counts as help.
  const frame = (phrase: string, stop: number) =>
    hint(phrase, strict, 'en', 2, stop, 1)
      .scene.map((piece) => ('text' in piece ? piece.text : '_'))
      .join('');
  const other = 'Kite-Lamp-Rope-Sock-Nest-Bell-Drum-3';
  for (let stop = 0; stop < 4; stop++) assert.equal(frame(value, stop), frame(other, stop));
  assert.match(frame('Kite-Kite-Rope-Sock-Nest-Bell-Drum-3', 0), / the other _/);
  // Random symbols come with every rung, each as its own piece: the scene
  // shows them between blanks, the letters between first letters.
  const mixed = settings({ separator: 'mixed' });
  const symbols = 'hill#cake%stone!map~ear*arrow=jet?hut';
  const typed = (pieces: Piece[]) =>
    pieces.map((piece) =>
      'symbol' in piece ? [piece.symbol] : 'slot' in piece ? piece.shown || '_' : piece.text,
    );
  assert.deepEqual(typed(hint(symbols, mixed, 'en', 0, 1, 1).pattern), [['%'], '_', ['!'], '_']);
  assert.deepEqual(typed(hint(symbols, mixed, 'en', 0, 1, 2).pattern), [['%'], 's', ['!'], 'm']);
  assert.deepEqual(typed(hint(symbols, mixed, 'en', 0, 0, 4).pattern), ['hill', ['#'], 'cake']);
  assert.deepEqual(hint(symbols, settings(), 'en', 0, 1, 1).pattern, []);
  // The study step shows the same, with whole words.
  assert.deepEqual(typed(pattern(symbols, mixed, 3)), [['='], 'jet', ['?'], 'hut']);
  assert.deepEqual(pattern('hill-cake-stone-map', settings({ count: 4 }), 0), []);
  assert.equal(symbolName('%', 'en'), 'percent sign');
  assert.equal(symbolName('~', 'de'), 'Tilde');
  for (const symbol of separators.mixed) {
    assert.notEqual(symbolName(symbol, 'en'), symbol);
    assert.notEqual(symbolName(symbol, 'de'), symbol);
  }
  // Groups: the first character, then half, then all of it.
  const password: Settings = { mode: 'password', groups: ['lower'], length: 16 };
  const group = (level: number) => hint('abcdefghijklmnop', password, 'en', 0, 1, level).scene[0];
  assert.deepEqual(rungs('abcdefghijklmnop', 'password', 1), ['first', 'more', 'all']);
  assert.deepEqual(group(1), { slot: 'chars', shown: 'e', more: true, dots: 3 });
  assert.deepEqual(group(2), { slot: 'chars', shown: 'ef', more: true, dots: 2 });
  assert.deepEqual(group(3), { slot: 'chars', shown: 'efgh', more: false, dots: 0 });
});

test('the gaps step leaves out one word per place, alternating, and always the digit', () => {
  const words = ({ scene }: ReturnType<typeof gaps>[number]) =>
    scene.flatMap((piece) => ('slot' in piece ? [piece.shown || '_'] : []));
  for (const locale of locales) {
    const even = gaps('hill-cake-stone-map-ear-arrow-jet-hut', settings(), locale, 0);
    assert.deepEqual(even.map(words), [
      ['hill', '_'],
      ['_', 'map'],
      ['ear', '_'],
      ['_', 'hut'],
    ]);
    const odd = gaps('Hill-Cake-Stone-Map-Ear-Arrow-Jet-7', settings({ strict: true }), locale, 3);
    assert.deepEqual(odd.map(words), [
      ['Hill', '_'],
      ['_', 'Map'],
      ['Ear', '_'],
      ['_', '_'],
    ]);
    const six = gaps('Hill-Cake-Stone-Map-Ear-Arrow-7', settings({ strict: true }), locale, 5);
    assert.deepEqual(six.map(words), [
      ['Hill', '_'],
      ['_', 'Map'],
      ['Ear', '_', '_'],
    ]);
  }
  // Random symbols stay visible between the words and the gaps.
  const mixed = gaps(
    'hill#cake%stone!map~ear*arrow=jet?hut',
    settings({ separator: 'mixed' }),
    'en',
    0,
  );
  assert.deepEqual(
    mixed[1]!.pattern.map((piece) =>
      'symbol' in piece ? [piece.symbol] : 'slot' in piece ? piece.shown || '_' : piece.text,
    ),
    [['%'], '_', ['!'], 'map'],
  );
  const plain = gaps('hill-cake-stone-map-ear-arrow-jet-hut', settings(), 'en', 0);
  assert.ok(plain.every(({ pattern }) => pattern.length === 0));
  const password: Settings = { mode: 'password', groups: ['lower'], length: 15 };
  assert.deepEqual(
    gaps('abcdefghijklmno', password, 'en', 0).map(({ scene: [piece] }) => piece),
    [
      { slot: 'chars', shown: 'ab', more: true, dots: 2 },
      { slot: 'chars', shown: 'ef', more: true, dots: 2 },
      { slot: 'chars', shown: 'ij', more: true, dots: 1 },
      { slot: 'chars', shown: 'lm', more: true, dots: 2 },
    ],
  );
});

test('on a narrow screen, step 2 shows the whole phrase in typing order with the same gaps', () => {
  const read = (list: Piece[]) =>
    list
      .map((piece) =>
        'symbol' in piece ? `[${piece.symbol}]` : 'slot' in piece ? piece.shown || '_' : piece.text,
      )
      .join('');
  assert.equal(
    read(gapLine('hill-cake-stone-map-ear-arrow-jet-hut', settings())),
    'hill-_-_-map-ear-_-_-hut',
  );
  assert.equal(
    read(gapLine('Hill-Cake-Stone-Map-Ear-Arrow-Jet-7', settings({ strict: true }))),
    'Hill-_-_-Map-Ear-_-_-_',
  );
  assert.equal(
    read(gapLine('hill cake stone map', settings({ separator: 'space', count: 4 }))),
    'hill _ _ map',
  );
  assert.equal(
    read(gapLine('hill#cake%stone!map~ear*arrow=jet?hut', settings({ separator: 'mixed' }))),
    'hill[#]_[%]_[!]map[~]ear[*]_[=]_[?]hut',
  );
  // The same words are left out as in each place's scene, for every count,
  // separator, list and language, and filling the gaps gives back the phrase.
  for (const words of Object.values(dictionaries)) {
    for (const separator of ['hyphen', 'space', 'mixed'] as const) {
      for (const strict of [false, true]) {
        for (const count of [4, 5, 7, 8, 12]) {
          for (const phrase of phrases(words, count, count * 7, {
            separator,
            strict,
          }).slice(0, 8)) {
            const value = join(phrase);
            const options = settings({ separator, strict, count });
            const line = gapLine(value, options);
            const slots = line.filter((piece) => 'slot' in piece);
            for (const locale of locales) {
              const scenes = gaps(value, options, locale, 0).flatMap(({ scene }) =>
                scene.filter((piece) => 'slot' in piece),
              );
              assert.deepEqual(slots, scenes, value);
            }
            const tokens = [...phrase.words, ...(phrase.digit === undefined ? [] : [phrase.digit])];
            let next = 0;
            const filled = line
              .map((piece) => {
                if ('symbol' in piece) return piece.symbol;
                if ('text' in piece) return piece.text;
                return tokens[next++];
              })
              .join('');
            assert.equal(filled, value);
          }
        }
      }
    }
  }
  assert.deepEqual(
    gapLine('abcdefghijklmno', { mode: 'password', groups: ['lower'], length: 15 }),
    [],
  );
});

test('an attempt with umlauts on the German list is told how to write them', () => {
  const german = settings({ dictionary: 'de' });
  for (const typed of ['Brücke', 'schön', 'Bär', 'Straße', 'ÜBER']) {
    assert.equal(spelling(typed, german), 'umlauts');
  }
  assert.equal(
    catalogs.en.spelling.umlauts.practice,
    'Write ä, ö and ü as ae, oe and ue, and ß as ss.',
  );
  assert.equal(
    catalogs.de.spelling.umlauts.practice,
    'Schreib ä, ö und ü als ae, oe und ue und ß als ss.',
  );
  // The rule follows the praise, as the other rules do, or what to look at.
  const value = 'baum-haus-kuerbis-rose-brot-ball';
  const rule = catalogs.en.spelling.umlauts.practice;
  const said = (attempt: string, guided: boolean) =>
    summary(grade(value, attempt, 'phrase'), german, 'en', guided, 'umlauts');
  assert.equal(
    said('baum-haus-kürbis-rose-brot-ball', true),
    `Every word is right. ${rule} Fix the umlauts and check again.`,
  );
  assert.equal(said('baum-haus-kürbis-rose-brot-ball', false), `Every word is right. ${rule}`);
  assert.equal(
    said('baum-haus-kürbis-rose-brot-bull', false),
    `1 of 3 places is right. Take another look at the Summit. Also check the umlauts at the Bridge. ${rule}`,
  );
  assert.equal(said('a-b-c-d-e-f', false), `None of the 3 places match yet. ${rule}`);
  // Only the attempt and the list choice count: nothing about the secret.
  assert.equal(spelling('bruecke', german), undefined);
  assert.equal(spelling('Brücke', settings()), undefined);
  assert.equal(spelling('ü', { mode: 'password', groups: ['lower'], length: 20 }), undefined);
  // The German list has no umlauts, so the rule never contradicts a word.
  assert.ok(dictionaries.de!.every((word) => !/[äöüß]/i.test(word)));
});

test('findings hold places, groups and settings, never the words, the attempt or a random symbol', () => {
  // Every string a finding may hold: its own vocabulary, and a fixed separator,
  // which is a setting.
  const vocabulary = new Set<string>([
    ...places,
    ...['places', 'groups', 'none', 'missed', 'typing', 'fix', 'again', 'umlauts'],
    ...['capitals', 'spaces', 'symbols', 'separators', 'space', 'fixed'],
  ]);
  const leaves = (value: unknown): unknown[] =>
    value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [value];
  const flip = (text: string) =>
    [...text].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('');
  let cases = 0;
  for (const dictionary of Object.keys(dictionaries)) {
    for (const separator of Object.keys(separators) as (keyof typeof separators)[]) {
      for (const strict of [false, true]) {
        const options = settings({ dictionary, separator, strict, count: 7 });
        const fixed: string[] = separator === 'mixed' ? [] : [separators[separator]];
        for (const phrase of phrases(dictionaries[dictionary]!, 7, 31, options).slice(0, 6)) {
          const value = join(phrase);
          const attempts = [
            drop(phrase, 2),
            join({ ...phrase, words: phrase.words.map((w, i) => (i === 4 ? w + 'x' : w)) }),
            join({ ...phrase, gaps: phrase.gaps.map((g, i) => (i === 1 ? '' : g)) }),
            ' ' + flip(value),
            value.replace(/ue/, 'ü') + '9',
            'nothing like it',
          ];
          for (const attempt of attempts) {
            for (const guided of [false, true]) {
              const found = findings(
                grade(value, attempt, 'phrase'),
                options,
                guided,
                spelling(attempt, options),
              );
              for (const leaf of leaves(found)) {
                if (typeof leaf !== 'string') continue;
                assert.ok(vocabulary.has(leaf) || fixed.includes(leaf), `${leaf} in ${attempt}`);
              }
              cases++;
            }
          }
        }
      }
    }
  }
  const password: Settings = {
    mode: 'password',
    groups: ['lower', 'upper', 'symbols'],
    length: 16,
  };
  const secret = 'aB#dEf!hIj%lMn&p';
  for (const attempt of ['aB#d Ef!hIj%lMnp', 'AB#DEF!HIJ%LMN&P', 'x', secret.slice(0, 9)]) {
    for (const leaf of leaves(findings(grade(secret, attempt, 'password'), password, true))) {
      assert.ok(typeof leaf !== 'string' || vocabulary.has(leaf), String(leaf));
    }
  }
  assert.ok(cases > 500, String(cases));
});
