import assert from 'node:assert/strict';
import test from 'node:test';
import { loadDictionaries } from '../scripts/dictionaries.ts';
import {
  format,
  separators,
  type Group,
  type PasswordSettings,
  type PhraseSettings,
  type Separator,
} from '../src/generator.ts';
import { Results, UNDO_LIMIT, type Mode } from '../src/results.ts';

const dictionaries = loadDictionaries();

function start() {
  const phrase: PhraseSettings = {
    mode: 'phrase',
    dictionary: 'en',
    count: 8,
    separator: 'hyphen',
    strict: false,
  };
  const password: PasswordSettings = {
    mode: 'password',
    groups: ['lower', 'upper', 'digits', 'symbols'],
    length: 24,
  };
  const results = new Results(phrase, password, dictionaries);
  results.generate();
  return { phrase, password, results };
}

// A seeded stand-in for the browser's random source, counting its calls.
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

test('Undo brings back a format, and the parts drawn since stay for the next time', (t) => {
  const calls = seeded(t, 3);
  const { phrase, results } = start();
  const value = () => results.result!.value;
  // Nine words, Undo, nine again: the same ninth word, nothing drawn.
  results.reformat(() => (phrase.count = 9));
  const nine = value();
  results.undo();
  assert.equal(phrase.count, 8);
  const drawn = calls();
  results.reformat(() => (phrase.count = 9));
  assert.equal(value(), nine);
  assert.equal(calls(), drawn);
  // The same for the digit and for random symbols.
  results.reformat(() => (phrase.strict = true));
  const strict = value();
  results.undo();
  results.reformat(() => (phrase.strict = true));
  assert.equal(value(), strict);
  results.reformat(() => (phrase.separator = 'mixed'));
  const mixed = value();
  results.undo();
  assert.equal(phrase.separator, 'hyphen');
  results.reformat(() => (phrase.separator = 'mixed'));
  assert.equal(value(), mixed);
  // Regenerate starts a new source; Undo brings back the old one, which still
  // has everything it drew.
  const source = results.shown()!.source;
  results.replace();
  assert.notEqual(results.shown()!.source, source);
  results.undo();
  assert.equal(results.shown()!.source, source);
  results.reformat(() => (phrase.count = 12));
  assert.deepEqual(
    value()
      .toLowerCase()
      .match(/\p{L}+/gu)!
      .slice(0, 9),
    nine.split('-'),
  );
  // Another list starts a new source too.
  results.replace(() => (phrase.dictionary = 'de'));
  assert.notEqual(results.shown()!.source, source);
});

test('Undo in one mode never touches the other, and a mode without changes has no Undo', (t) => {
  seeded(t, 4);
  const { phrase, password, results } = start();
  // A change here, then a first visit to Password, then Undo here.
  results.reformat(() => (phrase.count = 9));
  results.switchMode('password');
  const first = results.result;
  assert.equal(results.canUndo, false);
  results.switchMode('phrase');
  assert.equal(results.canUndo, true);
  results.undo();
  assert.equal(phrase.count, 8);
  results.switchMode('password');
  assert.equal(results.result, first);
  // Undo in Password undoes only password changes.
  results.replace(() => (password.length = 30));
  results.switchMode('phrase');
  const passphrase = results.result;
  results.switchMode('password');
  assert.ok(results.undo());
  assert.equal(password.length, 24);
  assert.equal(results.result, first);
  assert.equal(results.undo(), false);
  results.switchMode('phrase');
  assert.equal(results.result, passphrase);
});

test('a result that is replaced is held only by Undo, and not at all after practice', (t) => {
  seeded(t, 5);
  const { results } = start();
  const original = results.result!;
  results.switchMode('password');
  results.switchMode('phrase');
  assert.equal(results.result, original);
  for (let i = 0; i < 12; i++) results.replace();
  // Undo keeps ten steps; the original was the oldest.
  assert.equal(results.held().length, 2 + UNDO_LIMIT);
  assert.ok(!results.held().includes(original));
  const practised = results.result!;
  results.forgetUndo();
  assert.deepEqual(
    new Set(results.held()),
    new Set([practised, results.shown('password')!.result]),
  );
  results.clear();
  assert.deepEqual(results.held(), []);
  assert.equal(results.result, undefined);
});

test('a failed draw leaves nothing on show', (t) => {
  seeded(t, 6);
  const { phrase, results } = start();
  t.mock.method(globalThis.crypto, 'getRandomValues', () => {
    throw new Error('No randomness');
  });
  assert.throws(() => results.reformat(() => (phrase.count = 10)));
  assert.equal(results.result, undefined);
  assert.throws(() => results.replace());
  assert.equal(results.result, undefined);
});

test('a failed change forgets both modes and their Undo, and nothing comes back after', (t) => {
  for (const [mode, fail] of [
    ['phrase', (results: Results) => results.replace()],
    [
      'phrase',
      (results: Results, phrase: PhraseSettings) => results.reformat(() => (phrase.count = 10)),
    ],
    ['password', (results: Results) => results.replace()],
  ] as const) {
    const random = t.mock.method(globalThis.crypto, 'getRandomValues', (a: Uint32Array) => {
      for (let i = 0; i < a.length; i++) a[i] = (Math.random() * 2 ** 32) >>> 0;
      return a;
    });
    const { phrase, results } = start();
    // A result and an Undo step in each mode.
    results.replace();
    results.switchMode('password');
    results.replace();
    results.switchMode('phrase');
    results.switchMode(mode);
    assert.equal(results.held().length, 4);
    random.mock.mockImplementation(() => {
      throw new Error('No randomness');
    });
    assert.throws(() => fail(results, phrase));
    assert.deepEqual(results.held(), [], mode);
    assert.equal(results.result, undefined);
    assert.equal(results.canUndo, false);
    assert.equal(results.shown(mode === 'phrase' ? 'password' : 'phrase'), undefined);
    random.mock.restore();
    // Randomness back: a new result, and Undo has nothing from before.
    results.switchMode(mode, true);
    results.replace();
    assert.equal(results.undo(), true);
    assert.equal(results.undo(), false);
    assert.equal(results.held().length, 1);
  }
});

test('a fresh or missing result is drawn in the current mode too, and a new result has nothing to undo', (t) => {
  const calls = seeded(t, 7);
  const { results } = start();
  const first = results.result;
  const before = calls();
  results.switchMode('phrase', true);
  assert.notEqual(results.result, first);
  assert.ok(calls() > before);
  results.clear();
  results.switchMode('phrase');
  assert.ok(results.result);
  // A, then B by Regenerate, then C as a new result: nothing to undo.
  results.replace();
  assert.equal(results.canUndo, true);
  // A new result in the other mode leaves this mode's Undo alone.
  results.switchMode('password', true);
  assert.equal(results.canUndo, false);
  results.switchMode('phrase');
  assert.equal(results.canUndo, true);
  const latest = results.generate();
  assert.equal(results.canUndo, false);
  assert.equal(results.undo(), false);
  assert.equal(results.result, latest);
  assert.deepEqual(new Set(results.held()), new Set([latest, results.shown('password')!.result]));
});

// Random sequences of every change the generator offers. Whatever happens, a
// part of a passphrase once shown (a word at its place, a random symbol in its
// gap, the symbol before the digit, the digit) never changes for that source,
// what is shown is always the source in the current format, and nothing in
// one mode changes the other mode's result.
test('no sequence of changes, mode switches and Undo ever changes a part already drawn', (t) => {
  seeded(t, 2027);
  let state = 17;
  // Upper bits of a 32-bit LCG: every choice gets picked.
  const next = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
  const names = Object.keys(separators) as Separator[];
  const groups: Group[] = ['lower', 'upper', 'digits', 'symbols'];
  const used = new Set<string>();
  interface Parts {
    words: Map<number, string>;
    gaps: Map<number, string>;
    last?: string;
    digit?: string;
  }
  for (let run = 0; run < 60; run++) {
    const { phrase, password, results } = start();
    // A model of which draw each mode shows, kept apart from the code under
    // test: Regenerate and another list start a new one, a new format keeps
    // it, and Undo brings back the one before.
    let made = 0;
    const shows: Record<Mode, number | undefined> = { phrase: made++, password: undefined };
    const earlier: Record<Mode, number[]> = { phrase: [], password: [] };
    const keep = (mode: Mode) => {
      earlier[mode].push(shows[mode]!);
      if (earlier[mode].length > UNDO_LIMIT) earlier[mode].shift();
    };
    const parts = new Map<number, Parts>();
    const observe = () => {
      if (results.mode !== 'phrase') return;
      const { result, source } = results.shown()!;
      assert.ok(source);
      assert.equal(result.value, format(source.draw, phrase, dictionaries).value);
      const known: Parts = parts.get(shows.phrase!) ?? { words: new Map(), gaps: new Map() };
      parts.set(shows.phrase!, known);
      let rest = result.value;
      if (phrase.strict) {
        const digit = rest.at(-1)!;
        const last = rest.at(-2)!;
        rest = rest.slice(0, -2);
        assert.equal(digit, (known.digit ??= digit));
        if (phrase.separator === 'mixed') assert.equal(last, (known.last ??= last));
      }
      const words = rest.match(/\p{L}+/gu)!;
      const gaps = rest.match(/[^\p{L}]/gu) ?? [];
      assert.equal(words.length, phrase.count);
      words.forEach((word, i) => {
        const lower = word.toLowerCase();
        if (!known.words.has(i)) known.words.set(i, lower);
        assert.equal(lower, known.words.get(i), 'word ' + i);
      });
      if (phrase.separator === 'mixed') {
        gaps.forEach((gap, i) => {
          if (!known.gaps.has(i)) known.gaps.set(i, gap);
          assert.equal(gap, known.gaps.get(i), 'gap ' + i);
        });
      }
    };
    observe();
    for (let step = 0; step < 60; step++) {
      const other: Mode = results.mode === 'phrase' ? 'password' : 'phrase';
      const untouched = results.shown(other);
      const choice = next(10);
      let switched = false;
      if (results.mode === 'phrase') {
        if (choice === 0) {
          const count = 6 + next(7);
          keep('phrase');
          results.reformat(() => (phrase.count = count));
          used.add('count ' + count);
        } else if (choice === 1) {
          const separator = names[next(names.length)]!;
          keep('phrase');
          results.reformat(() => (phrase.separator = separator));
          used.add(separator);
        } else if (choice === 2) {
          keep('phrase');
          results.reformat(() => (phrase.strict = !phrase.strict));
          used.add('strict');
        } else if (choice === 3) {
          const dictionary = next(2) ? 'de' : 'en';
          keep('phrase');
          shows.phrase = made++;
          results.replace(() => (phrase.dictionary = dictionary));
          used.add(dictionary);
        }
      } else if (choice < 3) {
        const length = 24 + next(20);
        keep('password');
        shows.password = made++;
        results.replace(() => (password.length = length));
        used.add('length');
      } else if (choice === 3) {
        const chosen = groups.filter(() => next(2));
        keep('password');
        shows.password = made++;
        results.replace(() => (password.groups = chosen.length ? chosen : ['lower']));
        used.add('groups');
      }
      if (choice === 4) {
        keep(results.mode);
        shows[results.mode] = made++;
        results.replace();
        used.add('regenerate');
      } else if (choice === 5 || choice === 6) {
        const back = earlier[results.mode].pop();
        assert.equal(results.canUndo, back !== undefined);
        assert.equal(results.undo(), back !== undefined);
        if (back !== undefined) shows[results.mode] = back;
        used.add('undo');
      } else if (choice === 7) {
        results.switchMode(other);
        shows[other] ??= made++;
        switched = true;
        used.add('switch');
      } else if (choice === 8 && next(4) === 0) {
        results.forgetUndo();
        earlier.phrase = [];
        earlier.password = [];
        assert.equal(results.canUndo, false);
        used.add('practice');
      }
      if (!switched) assert.equal(results.shown(other), untouched);
      observe();
    }
  }
  // Every kind of change was made, including every separator and count.
  for (const kind of [
    ...names,
    ...[6, 7, 8, 9, 10, 11, 12].map((n) => 'count ' + n),
    'strict',
    'en',
    'de',
    'length',
    'groups',
    'regenerate',
    'undo',
    'switch',
    'practice',
  ]) {
    assert.ok(used.has(kind), kind);
  }
});
