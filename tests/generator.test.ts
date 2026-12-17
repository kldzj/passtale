import assert from 'node:assert/strict';
import test from 'node:test';
import { loadDictionaries, parseDictionary } from '../scripts/dictionaries.ts';
import {
  alphabets,
  extend,
  format,
  generate,
  minLength,
  passwordOutcomes,
  phraseBits,
  phraseOutcomes,
  randomIndex,
  separators,
  type Group,
  type PhraseSettings,
  type Separator,
} from '../src/generator.ts';

const dictionaries = loadDictionaries();
const defaults: PhraseSettings = {
  mode: 'phrase',
  dictionary: 'en',
  count: 8,
  separator: 'hyphen',
  strict: false,
};

test('every word list preserves unique boundaries and the default has 88 bits', () => {
  for (const [id, words] of Object.entries(dictionaries)) {
    assert.equal(new Set(words).size, words.length);
    assert.ok(words.every((x) => /^[a-z]{3,16}$/.test(x)));
    if (id === 'en' || id === 'de') assert.equal(words.length, 2048);
    for (const [separator, pool] of Object.entries(separators)) {
      assert.equal(new Set(pool).size, pool.length);
      assert.doesNotMatch(pool, /[a-z]/);
      for (const count of [6, 7, 8, 12]) {
        const { value, bits } = generate(
          { ...defaults, count, dictionary: id, separator: separator as Separator },
          dictionaries,
        );
        const matches = value.split(/[^a-z]/);
        assert.equal(matches.length, count);
        assert.ok(matches.every((word) => words.includes(word)));
        assert.ok([...value.replace(/[a-z]/g, '')].every((ch) => pool.includes(ch)));
        const expected = count * Math.log2(words.length) + (count - 1) * Math.log2(pool.length);
        assert.equal(bits, Math.floor(expected));
      }
    }
  }
  assert.equal(phraseBits(8, 2048, 'hyphen'), 88);
  assert.equal(phraseBits(8, 2048, 'mixed'), 116);
});

test('dictionary validation rejects duplicates, delimiters, ambiguous text and small lists', () => {
  const valid = dictionaries.en!;
  assert.deepEqual(parseDictionary('ok', valid.join('\r\n') + '\r\n'), valid);
  for (const invalid of ['', valid[1]!, 'bad-item', 'Aaa', 'ß', 'aaa ', 'a\nb']) {
    assert.throws(() => parseDictionary('bad', [invalid, ...valid.slice(1)].join('\n')));
  }
  assert.throws(() => parseDictionary('bad', valid.slice(1).join('\n')));
  assert.throws(() => parseDictionary('bad', [...valid].reverse().join('\n')));
});

test('rejection sampling skips the high tail and accepts both boundaries', (t) => {
  const draws = [4294967295, 4294967290, 4294967289, 0];
  const rng = t.mock.method(globalThis.crypto, 'getRandomValues', (a: Uint32Array) => {
    a[0] = draws.shift()!;
    return a;
  });
  assert.equal(randomIndex(10), 9);
  assert.equal(randomIndex(10), 0);
  assert.equal(rng.mock.callCount(), 4);
  for (const invalid of [-1, 0, 0.1, NaN, 2 ** 32 + 1]) assert.throws(() => randomIndex(invalid));
});

test('words can repeat and each mixed gap is a separate draw', (t) => {
  let index = 0;
  t.mock.method(globalThis.crypto, 'getRandomValues', (a: Uint32Array) => {
    // Eight words first, then one symbol per gap.
    a[0] = index < 8 ? 0 : index - 8;
    index++;
    return a;
  });
  const result = generate({ ...defaults, separator: 'mixed' }, dictionaries);
  assert.equal(
    result.value.split(/[^a-z]/).every((x) => x === dictionaries.en![0]),
    true,
  );
  assert.equal(result.value.replace(/[a-z]/g, ''), separators.mixed.slice(0, 7));
  assert.equal(index, 15);
});

test('all nonempty character policies are enforced without overcounting', () => {
  const all = Object.keys(alphabets) as Group[];
  const alphabet = Object.values(alphabets).join('');
  assert.equal(new Set(alphabet).size, alphabet.length);
  for (let mask = 1; mask < 16; mask++) {
    const groups = all.filter((_, i) => mask & (1 << i));
    for (const length of [minLength(groups), 24, 64]) {
      const result = generate({ mode: 'password', groups, length }, dictionaries);
      assert.equal(result.value.length, length);
      assert.ok(result.bits >= 66);
      for (const name of all) {
        const present = [...result.value].some((char) => alphabets[name].includes(char));
        assert.equal(present, groups.includes(name));
      }
    }
  }
  assert.equal(minLength(['digits']), 20);
  assert.equal(passwordOutcomes(2, ['upper', 'digits']), 2n * 26n * 10n);
  assert.equal(passwordOutcomes(2, ['upper', 'digits', 'lower']), 0n);
  assert.equal(passwordOutcomes(3, ['upper', 'digits', 'lower']), 6n * 26n * 26n * 10n);
  assert.equal(passwordOutcomes(24, all).toString(2).length - 1, 155);
});

test('only whole password candidates satisfying all groups are accepted', (t) => {
  const sequence = [...Array(16).fill(0), 26, ...Array(15).fill(1)];
  t.mock.method(globalThis.crypto, 'getRandomValues', (a: Uint32Array) => {
    a[0] = sequence.shift()!;
    return a;
  });
  const policy = { mode: 'password', groups: ['lower', 'upper'], length: 16 } as const;
  assert.equal(generate(policy, {}).value, 'A' + 'b'.repeat(15));
  assert.equal(sequence.length, 0);
});

test('the strict format capitalizes every word and ends with one random digit', () => {
  for (const [id, words] of Object.entries(dictionaries)) {
    for (const [separator, pool] of Object.entries(separators)) {
      for (const count of [6, 8, 12]) {
        const settings = { ...defaults, count, dictionary: id, separator: separator as Separator };
        const { value, bits } = generate({ ...settings, strict: true }, dictionaries);
        const tokens = value.split(/[^A-Za-z0-9]/);
        assert.equal(tokens.length, count + 1);
        assert.match(tokens.at(-1)!, /^[0-9]$/);
        for (const token of tokens.slice(0, -1)) {
          assert.match(token, /^[A-Z][a-z]+$/);
          assert.ok(words.includes(token.toLowerCase()));
        }
        assert.ok([...value.replace(/[A-Za-z0-9]/g, '')].every((ch) => pool.includes(ch)));
        const exact =
          count * Math.log2(words.length) + count * Math.log2(pool.length) + Math.log2(10);
        assert.equal(bits, Math.floor(exact));
        assert.equal(
          phraseOutcomes(count, words.length, separator as Separator, true),
          phraseOutcomes(count, words.length, separator as Separator) * BigInt(pool.length) * 10n,
        );
      }
    }
  }
  assert.equal(phraseBits(8, 2048, 'hyphen', true), 91);
  assert.equal(phraseBits(8, 2048, 'mixed', true), 123);
  assert.equal(phraseBits(6, 2048, 'hyphen', true), 69);
});

test('the strict digit is a separate uniform draw after the last separator', (t) => {
  const draws: number[] = [];
  t.mock.method(globalThis.crypto, 'getRandomValues', (a: Uint32Array) => {
    a[0] = draws.length === 16 ? 4294967295 : draws.length === 17 ? 7 : 0;
    draws.push(a[0]);
    return a;
  });
  const { value } = generate({ ...defaults, separator: 'mixed', strict: true }, dictionaries);
  const first = dictionaries.en![0]!;
  const word = first[0]!.toUpperCase() + first.slice(1);
  // 8 words, 7 gaps, the gap before the digit (all index 0), then a rejected and an accepted digit.
  assert.equal(value, Array(8).fill(word).join('!') + '!7');
  assert.equal(draws.length, 18);
});

test('invalid input or a broken RNG cannot produce a fallback credential', (t) => {
  for (const count of [0, 5, 13, 7.5, Infinity]) {
    assert.throws(() => generate({ ...defaults, count }, dictionaries));
  }
  assert.throws(() => generate(defaults, {}));
  assert.throws(() => generate({ ...defaults, dictionary: '__proto__' }, dictionaries));
  assert.throws(() => generate({ ...defaults, dictionary: 'constructor' }, dictionaries));
  assert.throws(() => generate({ ...defaults, strict: 'yes' as unknown as boolean }, dictionaries));
  assert.throws(() => generate({ mode: 'password', groups: [], length: 24 }, {}));
  assert.throws(() => generate({ mode: 'password', groups: ['upper', 'upper'], length: 24 }, {}));
  assert.throws(() => generate({ mode: 'password', groups: ['digits'], length: 19 }, {}));
  assert.throws(() => generate({ mode: 'password', groups: ['symbols'], length: 65 }, {}));
  const rng = t.mock.method(
    globalThis.crypto,
    'getRandomValues',
    (_a: Uint32Array): Uint32Array => {
      throw new Error('unavailable');
    },
  );
  assert.throws(() => generate(defaults, dictionaries), /unavailable/);
  rng.mock.mockImplementation((a: Uint32Array) => a.fill(0xffffffff));
  assert.throws(() => randomIndex(10), /sampling failed/);
  rng.mock.mockImplementation((a: Uint32Array) => a.fill(0));
  assert.throws(() => generate({ mode: 'password', groups: ['symbols', 'lower'], length: 16 }, {}));
});

// A seeded stand-in for the browser's random source, so statistical checks
// give the same answer on every run.
function seeded(t: { mock: { method: typeof test.mock.method } }, seed: number) {
  let state = seed;
  let calls = 0;
  t.mock.method(globalThis.crypto, 'getRandomValues', (a: Uint32Array) => {
    for (let i = 0; i < a.length; i++) {
      state = (state + 0x6d2b79f5) | 0;
      let r = Math.imul(state ^ (state >>> 15), 1 | state);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      a[i] = (r ^ (r >>> 14)) >>> 0;
    }
    calls++;
    return a;
  });
  return () => calls;
}

test('a new separator or the capitals rule keeps the words and draws only what is new', (t) => {
  const calls = seeded(t, 7);
  const plain = extend(defaults, dictionaries);
  assert.equal(calls(), 8);
  assert.deepEqual(plain.symbols, []);
  assert.equal(plain.digit, undefined);
  const hyphens = format(plain, defaults, dictionaries).value;
  assert.equal(hyphens, plain.words.join('-'));
  // Fixed separators need nothing new.
  for (const separator of ['period', 'underscore', 'space', 'bang'] as const) {
    const settings = { ...defaults, separator };
    assert.deepEqual(extend(settings, dictionaries, plain), plain);
    const { value, bits } = format(plain, settings, dictionaries);
    assert.equal(value, plain.words.join(separators[separator]));
    assert.equal(bits, 88);
  }
  assert.equal(calls(), 8);
  // Random symbols: one draw per gap.
  const mixed = { ...defaults, separator: 'mixed' } as const;
  const symbols = extend(mixed, dictionaries, plain);
  assert.equal(calls(), 15);
  assert.deepEqual(symbols.words, plain.words);
  assert.equal(symbols.symbols.length, 7);
  assert.equal(format(symbols, mixed, dictionaries).bits, 116);
  // Capitals and a digit: one more symbol before the digit, and the digit.
  const strict = { ...mixed, strict: true };
  const full = extend(strict, dictionaries, symbols);
  assert.equal(calls(), 17);
  assert.deepEqual(full.symbols, symbols.symbols);
  assert.ok(separators.mixed.includes(full.last!));
  assert.match(String(full.digit), /^\d$/);
  const value = format(full, strict, dictionaries).value;
  assert.equal(
    value
      .toLowerCase()
      .replace(/[^a-z]+/g, '-')
      .slice(0, -1),
    hyphens,
  );
  // Back and forth: everything drawn before is kept, nothing new is drawn.
  const back = extend({ ...defaults, strict: true }, dictionaries, full);
  assert.equal(format(extend(strict, dictionaries, back), strict, dictionaries).value, value);
  assert.equal(format(extend(defaults, dictionaries, back), defaults, dictionaries).value, hyphens);
  assert.equal(calls(), 17);
  // A draw cannot be written in a format it lacks parts for.
  assert.throws(() => format(plain, mixed, dictionaries));
  assert.throws(() => format(plain, { ...defaults, strict: true }, dictionaries));
  assert.throws(() => format(plain, { ...defaults, dictionary: 'de' }, dictionaries));
});

test('symbols and digits added to a draw are uniform in every position', (t) => {
  seeded(t, 2026);
  const base = extend(defaults, dictionaries);
  const strict = { ...defaults, separator: 'mixed', strict: true } as const;
  const pool = separators.mixed;
  const rounds = pool.length * 500;
  const symbols = Array.from({ length: 8 }, () => Array<number>(pool.length).fill(0));
  const digits = Array<number>(10).fill(0);
  for (let round = 0; round < rounds; round++) {
    const draw = extend(strict, dictionaries, base);
    assert.deepEqual(draw.words, base.words);
    [...draw.symbols, draw.last!].forEach((symbol, gap) => symbols[gap]![pool.indexOf(symbol)]!++);
    digits[draw.digit!]!++;
  }
  // Pearson's chi-squared statistic. The limits sit above the 99.99th
  // percentile for 15 and 9 degrees of freedom (about 42.6 and 33.7), and the
  // seeded source makes the outcome repeatable.
  const chi = (counts: number[]) => {
    const expected = rounds / counts.length;
    return counts.reduce((sum, n) => sum + (n - expected) ** 2 / expected, 0);
  };
  for (const counts of symbols) assert.ok(chi(counts) < 45, String(chi(counts)));
  assert.ok(chi(digits) < 36, String(chi(digits)));
});

test('more words are added at the end and fewer words remove the last, which come back', (t) => {
  const calls = seeded(t, 11);
  const eight = extend(defaults, dictionaries);
  assert.equal(calls(), 8);
  const words = (draw: typeof eight, count: number) =>
    format(draw, { ...defaults, count }, dictionaries).value.split('-');
  // Six words: the first six, nothing drawn.
  const six = extend({ ...defaults, count: 6 }, dictionaries, eight);
  assert.equal(calls(), 8);
  assert.deepEqual(words(six, 6), eight.words.slice(0, 6));
  // Back to eight: the same two words come back, nothing drawn.
  assert.deepEqual(words(extend(defaults, dictionaries, six), 8), eight.words);
  assert.equal(calls(), 8);
  // Ten: two fresh draws at the end, the rest unchanged.
  const ten = extend({ ...defaults, count: 10 }, dictionaries, six);
  assert.equal(calls(), 10);
  assert.deepEqual(words(ten, 10).slice(0, 8), eight.words);
  // Symbols follow the gaps the same way, and the one before the digit stays.
  const mixed = { ...defaults, separator: 'mixed', strict: true } as const;
  const full = extend(mixed, dictionaries, eight);
  const shorter = extend({ ...mixed, count: 6 }, dictionaries, full);
  assert.equal(
    format(extend(mixed, dictionaries, shorter), mixed, dictionaries).value,
    format(full, mixed, dictionaries).value,
  );
  assert.ok(
    format(shorter, { ...mixed, count: 6 }, dictionaries).value.endsWith(full.last! + full.digit),
  );
});

test('the bits always match the format, whatever happened to the draw before', (t) => {
  seeded(t, 99);
  // Upper bits of a 32-bit LCG, so every choice below gets picked.
  const next = (() => {
    let state = 5;
    return (n: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * n);
    };
  })();
  const used = new Set<string>();
  for (const dictionary of Object.keys(dictionaries)) {
    let settings: typeof defaults = { ...defaults, dictionary };
    let draw = extend(settings, dictionaries);
    const seen = new Map<number, string>();
    for (let step = 0; step < 400; step++) {
      const change = next(3);
      if (change === 0) settings = { ...settings, count: 6 + next(7) };
      if (change === 1) {
        const choices = Object.keys(separators) as (keyof typeof separators)[];
        settings = { ...settings, separator: choices[next(choices.length)]! };
      }
      if (change === 2) settings = { ...settings, strict: !settings.strict };
      used
        .add(settings.separator)
        .add('count ' + settings.count)
        .add(String(settings.strict));
      draw = extend(settings, dictionaries, draw);
      const { value, bits } = format(draw, settings, dictionaries);
      const list = dictionaries[dictionary]!;
      assert.equal(
        bits,
        phraseBits(settings.count, list.length, settings.separator, settings.strict),
      );
      // The words are always the draw's first words, in order.
      const typed = value.toLowerCase().match(/\p{L}+/gu)!;
      assert.deepEqual(
        typed,
        draw.words.slice(0, settings.count).map((w) => w.toLowerCase()),
      );
      // A word once shown at a position stays there.
      typed.forEach((word, i) => {
        if (seen.has(i)) assert.equal(word, seen.get(i));
        seen.set(i, word);
      });
    }
  }
  // Every separator, count and capitals setting came up.
  for (const separator of Object.keys(separators)) assert.ok(used.has(separator), separator);
  for (let count = 6; count <= 12; count++) assert.ok(used.has('count ' + count));
  assert.ok(used.has('true') && used.has('false'));
});

test('a draw is written only with the list it was drawn from', () => {
  const draw = extend(defaults, dictionaries);
  // Another list, or a larger list under the same name, would change the bits.
  assert.throws(() => format(draw, { ...defaults, dictionary: 'de' }, dictionaries), /list/);
  assert.throws(() => extend({ ...defaults, dictionary: 'de' }, dictionaries, draw), /list/);
  const superset = { ...dictionaries, en: [...dictionaries.en!, ...dictionaries.de!] };
  assert.throws(() => extend(defaults, superset, draw), /list/);
  assert.throws(() => format(draw, defaults, superset), /list/);
  assert.equal(format(draw, defaults, dictionaries).bits, 88);
  // The same list, grown in place, would change the bits as well.
  const list = [...dictionaries.en!];
  const own = { ...dictionaries, en: list };
  const mine = extend(defaults, own);
  // 2,048 more valid words, each new: "zzaaa", "zzaab" and so on.
  const letters = (i: number) =>
    [...i.toString(26).padStart(3, '0')].map((c) => String.fromCharCode(97 + parseInt(c, 26)));
  list.push(...Array.from({ length: 2048 }, (_, i) => 'zz' + letters(i).join('')));
  assert.equal(new Set(list).size, 4096);
  assert.throws(() => format(mine, defaults, own), /list/);
  assert.throws(() => extend({ ...defaults, count: 9 }, own, mine), /list/);
});
