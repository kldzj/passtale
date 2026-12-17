import test from 'node:test';
import assert from 'node:assert/strict';
import { chunks, explain, scenes, storyCount, studyNote, wordBits } from '../src/memory.ts';
import { phraseBits, separators, type PhraseSettings, type Separator } from '../src/generator.ts';
import { locales, messages, type Locale } from '../src/locales/index.ts';
import { loadDictionaries } from '../scripts/dictionaries.ts';

const dictionaries = loadDictionaries();
const capitalize = (word: string) => word[0]!.toUpperCase() + word.slice(1);

// Join words the way the generator does, with a final digit for the strict format.
function passphrase(words: readonly string[], pool: string, digit?: number): string {
  const gap = (i: number) => pool[i % pool.length]!;
  const value = words.map((word, i) => (i ? gap(i) : '') + word).join('');
  return digit === undefined ? value : value + gap(words.length) + digit;
}

// A deterministic spread of real words from both lists.
function sample(count: number, offset: number): string[] {
  const all = [...dictionaries.en!, ...dictionaries.de!];
  return Array.from({ length: count }, (_, i) => all[(offset * 7919 + i * 104729) % all.length]!);
}

// What is wrong with a scene, its text alternating with words of the secret,
// in any language and script. Whether a sentence must start with a capital or
// end with a mark differs between scripts: Georgian starts sentences in lower
// case, and Thai ends them with a space. So only what holds in all of them is
// checked.
function sceneProblems(parts: readonly string[]): string[] {
  const problems: string[] = [];
  const sentence = parts.join('');
  if (parts.length % 2 !== 1) problems.push('text and words do not alternate');
  if (/^\p{Sentence_Terminal}/u.test(sentence)) problems.push('starts with the end of a sentence');
  if (/\s{2}|^\s|\s$|\|/.test(sentence)) problems.push('has a stray space or slot');
  for (let i = 1; i < parts.length; i += 2) {
    const before = parts[i - 1]!;
    // A blank where a sentence seems to begin would hide where it does: at the
    // start of the scene, or after a mark such as . ! ? 。 or ।, past any
    // opening mark such as ¿ ¡ or (.
    if (/(?:^|\p{Sentence_Terminal}\s*)[\p{Ps}\p{Pi}¿¡]*$/u.test(before)) {
      problems.push(`a sentence starts with ${parts[i]}`);
    }
    if (!standsApart(before, parts[i + 1] ?? '')) problems.push(`${parts[i]} does not stand apart`);
  }
  return problems;
}

// Whether a word of the secret, between these texts, reads as a word of its
// own. No letter of a cased script and no digit touches it: those scripts all
// put spaces between words, so it would read as part of a longer one. No
// combining mark follows it, which would change its last letter. And no
// quotation mark is next to it, even across a space as in French « », since
// the page sets it apart already. An apostrophe that joins a letter, as in
// English ’s or French l’, is no quotation mark.
function standsApart(before: string, after: string): boolean {
  if (/[\p{Cased}\p{Nd}]\p{M}*$/u.test(before) || /^[\p{Cased}\p{Nd}\p{M}]/u.test(after)) {
    return false;
  }
  if (!/\p{L}['’]$/u.test(before) && /\p{Quotation_Mark}\s*$/u.test(before)) return false;
  if (!/^['’]\p{L}/u.test(after) && /^\s*\p{Quotation_Mark}/u.test(after)) return false;
  return true;
}

// What is wrong with a picture-it prompt, in any language and script.
function promptProblems(prompt: string): string[] {
  const problems: string[] = [];
  if (!/\p{L}/u.test(prompt)) problems.push('says nothing');
  if (/\s{2}|^\s|\s$/.test(prompt)) problems.push('has a stray space');
  if (/[|\n\r\u2028\u2029]/.test(prompt)) problems.push('has a slot or line break');
  return problems;
}

const tokens = (story: ReturnType<typeof scenes>) =>
  story.flatMap((scene) => scene.parts.filter((_, i) => i % 2));

const expectedRoute = (count: number) => {
  const stops = Math.ceil(count / 2);
  return ['lake', 'bridge', 'forest', 'cabin', 'fire', 'peak'].filter((icon) => {
    if (icon === 'forest') return stops >= 5;
    if (icon === 'fire') return stops >= 6;
    if (icon === 'cabin') return stops >= 4;
    return true;
  });
};

test('every story keeps the original word order, including repeats and odd lengths', () => {
  const words = 'hill cake bun hill map stone ear arrow jet hut doe leaf'.split(' ');
  for (let count = 6; count <= 12; count++) {
    for (const locale of locales) {
      for (const pool of Object.values(separators)) {
        for (const strict of [false, true]) {
          const used = words.slice(0, count).map(strict ? capitalize : (word) => word);
          const digit = strict ? count % 10 : undefined;
          const value = passphrase(used, pool, digit);
          for (let variant = 0; variant < storyCount; variant++) {
            const story = scenes(value, locale, variant);
            assert.equal(story.length, Math.ceil(count / 2));
            assert.deepEqual(
              story.map((s) => s.icon),
              expectedRoute(count),
            );
            assert.deepEqual(tokens(story), strict ? [...used, String(digit)] : used);
            assert.ok(story.every((s) => !s.parts.join('').includes('|')));
          }
        }
      }
    }
  }
});

test('every scene and prompt in every language reads as finished text around any word', () => {
  for (const locale of locales) {
    for (let count = 6; count <= 12; count++) {
      for (let variant = 0; variant < storyCount; variant++) {
        for (const strict of [false, true]) {
          let used = sample(count, count * storyCount + variant);
          if (strict) used = used.map(capitalize);
          const value = passphrase(used, '-', strict ? variant : undefined);
          for (const { parts, prompt, label } of scenes(value, locale, variant)) {
            const context = `${locale} ${label} #${variant}: ${parts.join('')} ${prompt}`;
            assert.deepEqual(sceneProblems(parts), [], context);
            assert.deepEqual(promptProblems(prompt), [], context);
          }
        }
      }
    }
  }
});

// The checks above, on scenes and prompts written the way other languages write.
test('scenes and prompts are checked the same way in any script', () => {
  const scene = (template: string) =>
    template.split('|').flatMap((text, i, all) => (i < all.length - 1 ? [text, 'Hill'] : [text]));
  for (const template of [
    'The | warms the |’s cold toes.',
    'Am Ufer spritzt | den | nass.',
    '¡El | salpica al |!',
    'Le | éclabousse l’|\u202f!',
    'Relie | et | avec «\u00a0.\u00a0».',
    'Relie | et | avec «\u00a0!\u00a0».',
    '湖边的|把水泼向|。',
    '湖のほとりで|が|に水をかける。',
    'Ο | πιτσιλάει τον |.',
    'ტბასთან | ასხურებს |.',
    'झील में | ने | को भिगो दिया।',
    'يرشّ | الماء على |.',
    'ริมทะเลสาบ | สาดน้ำใส่ |',
    'Then the echo calls out: |!',
  ]) {
    assert.deepEqual(sceneProblems(scene(template)), [], template);
  }
  for (const [template, problem] of [
    ['| soaks the |.', 'a sentence starts with Hill'],
    ['The | soaks. | laughs.', 'a sentence starts with Hill'],
    ['Then Mr. | waves.', 'a sentence starts with Hill'],
    ['湖边的|泼水。|笑了。', 'a sentence starts with Hill'],
    ['¿Ves al |? ¡| salta!', 'a sentence starts with Hill'],
    ['¿| salta al |?', 'a sentence starts with Hill'],
    ['.The | soaks the |.', 'starts with the end of a sentence'],
    ['The | soaks  the |.', 'has a stray space or slot'],
    ['The | soaks the |. ', 'has a stray space or slot'],
    ['The |s soak the |.', 'Hill does not stand apart'],
    ['The | and| soak.', 'Hill does not stand apart'],
    ['The | soaks the 2|.', 'Hill does not stand apart'],
    ['The |\u0301 soaks.', 'Hill does not stand apart'],
    ['На берегу |в воде.', 'Hill does not stand apart'],
    ['ტბასთან |ასხურებს.', 'Hill does not stand apart'],
    ['Der „|“ spritzt.', 'Hill does not stand apart'],
    ['Le «\u00a0|\u00a0» gicle.', 'Hill does not stand apart'],
    ['Le «\u00a0| gicle.', 'Hill does not stand apart'],
    ['Le |\u00a0» gicle.', 'Hill does not stand apart'],
    ['The | splashes |”again.', 'Hill does not stand apart'],
    ['The | splashes ’| again.', 'Hill does not stand apart'],
    ['湖边的「|」把水泼向|。', 'Hill does not stand apart'],
  ]) {
    assert.ok(sceneProblems(scene(template!)).includes(problem!), template);
  }
  for (const prompt of [
    'How loud is the splash?',
    '¿Cuánta agua salpica?',
    'Combien d’eau gicle\u202f?',
    '水花有多大？',
    'كم يرتفع الرذاذ؟',
    'Πόσο ψηλά πετάγεται το νερό;',
    'Որքա՞ն բարձր է ջուրը։',
    'რამდენად მაღლა ხტება წყალი?',
    'पानी कितना ऊपर उछलता है?',
  ]) {
    assert.deepEqual(promptProblems(prompt), [], prompt);
  }
  for (const [prompt, problem] of [
    ['', 'says nothing'],
    ['?', 'says nothing'],
    ['How loud is  the splash?', 'has a stray space'],
    [' How loud is the splash?', 'has a stray space'],
    ['How loud is | splash?', 'has a slot or line break'],
    ['How loud is\nthe splash?', 'has a slot or line break'],
    ['How loud is\rthe splash?', 'has a slot or line break'],
    ['How loud is\u2028the splash?', 'has a slot or line break'],
    ['How loud is\u2029the splash?', 'has a slot or line break'],
  ]) {
    assert.ok(promptProblems(prompt!).includes(problem!), prompt);
  }
});

test('New story cycles through distinct scenes and prompts that never depend on the secret', () => {
  assert.ok(storyCount >= 5);
  for (const locale of locales) {
    for (const count of [11, 12]) {
      for (const strict of [false, true]) {
        const stories = Array.from({ length: storyCount }, (_, variant) => {
          const used = sample(count, variant);
          const value = passphrase(
            strict ? used.map(capitalize) : used,
            '.',
            strict ? 4 : undefined,
          );
          const other = passphrase(sample(count, variant + 99), '.', strict ? 9 : undefined);
          const story = scenes(value, locale, variant);
          // Prompts and places stay the same whatever the words are.
          const alternative = scenes(other, locale, variant);
          assert.deepEqual(
            alternative.map((s) => [s.label, s.icon, s.prompt]),
            story.map((s) => [s.label, s.icon, s.prompt]),
          );
          // The template is the text without the words.
          return story.map((s) => s.parts.filter((_, i) => i % 2 === 0).join('|'));
        });
        for (let place = 0; place < stories[0]!.length; place++) {
          const variants = new Set(stories.map((story) => story[place]));
          assert.equal(variants.size, storyCount, `${locale} ${count} place ${place}`);
        }
      }
    }
    const value = passphrase(sample(8, 1), '-');
    assert.deepEqual(scenes(value, locale, storyCount + 2), scenes(value, locale, 2));
    assert.deepEqual(scenes(value, locale, -1), scenes(value, locale, storyCount - 1));
  }
});

test('the trail shape depends only on the word count and holds every word', () => {
  for (const locale of locales) {
    for (let count = 6; count <= 12; count++) {
      const plain = scenes(passphrase(sample(count, 3), '_'), locale, 0);
      const strict = scenes(passphrase(sample(count, 5).map(capitalize), '_', 7), locale, 1);
      assert.deepEqual(
        strict.map((s) => [s.label, s.icon]),
        plain.map((s) => [s.label, s.icon]),
      );
      // Only the final place carries the digit.
      assert.ok(strict.slice(0, -1).every((s) => !/[0-9]/.test(s.parts.join(''))));
    }
    assert.throws(() => scenes(passphrase(sample(13, 1), '-'), locale, 0), RangeError);
  }
  assert.equal(scenes('cake-map', 'en', 0).at(-1)?.icon, 'peak');
});

test('English names a twin "the other", so both copies stay visible', () => {
  const story = scenes('hill-hill-cake-cake-map-map', 'en', 0);
  assert.deepEqual(tokens(story), ['hill', 'hill', 'cake', 'cake', 'map', 'map']);
  assert.ok(story.every((s) => s.parts.join('').includes(' the other ')));
  assert.ok(!scenes('hill-cake-map-hill-cake-map', 'en', 0)[0]!.parts.join('').includes('other'));
});

test('password groups reassemble exactly and are never shorter than three', () => {
  for (let n = 16; n <= 64; n++) {
    const value = 'A;1z1!#>'.repeat(8).slice(0, n);
    const groups = chunks(value);
    assert.equal(groups.join(''), value);
    assert.ok(groups.every((part) => part.length === 3 || part.length === 4));
  }
});

const phrase = (separator: Separator, strict: boolean): PhraseSettings => ({
  mode: 'phrase',
  dictionary: 'en',
  count: 8,
  separator,
  strict,
});

test('study notes explain separators, the capitals rule and the final digit', () => {
  assert.equal(studyNote(phrase('hyphen', false), 'en'), 'Join the words with “-” every time.');
  assert.equal(studyNote(phrase('period', false), 'de'), 'Verbinde die Wörter immer mit „.“.');
  assert.equal(studyNote(phrase('space', false), 'en'), 'Put one space between words.');
  assert.equal(
    studyNote(phrase('space', false), 'de'),
    'Setze ein Leerzeichen zwischen die Wörter.',
  );
  // The capitals rule first, then how the phrase ends.
  assert.equal(
    studyNote(phrase('bang', true), 'en'),
    'Capitalize each word and join with “!”. End with “!” and the Summit’s digit.',
  );
  assert.equal(
    studyNote(phrase('bang', true), 'de'),
    'Schreib jedes Wort groß und verbinde mit „!“. Ende mit „!“ und der Ziffer vom Gipfel.',
  );
  assert.equal(
    studyNote(phrase('space', true), 'en'),
    'Capitalize each word and put a space between words. End with a space and the Summit’s digit.',
  );
  assert.equal(
    studyNote(phrase('space', true), 'de'),
    'Schreib jedes Wort groß und setze Leerzeichen dazwischen. Ende mit einem Leerzeichen und der Ziffer vom Gipfel.',
  );
  assert.equal(
    studyNote(phrase('mixed', true), 'en'),
    'Capitalize each word and type each symbol as shown, including the one before the Summit’s digit.',
  );
  assert.equal(
    studyNote(phrase('mixed', true), 'de'),
    'Schreib jedes Wort groß und tippe jedes Zeichen wie gezeigt, auch das vor der Ziffer vom Gipfel.',
  );
  assert.equal(
    studyNote(phrase('mixed', false), 'en'),
    'Type each symbol between the words exactly as shown.',
  );
  assert.equal(
    studyNote(phrase('mixed', false), 'de'),
    'Tippe jedes Zeichen zwischen den Wörtern genau wie gezeigt.',
  );
  for (const strict of [false, true]) {
    const en = studyNote(phrase('mixed', strict), 'en');
    const de = studyNote(phrase('mixed', strict), 'de');
    assert.equal(en.includes('digit'), strict);
    assert.equal(de.includes('Ziffer'), strict);
    assert.equal(en.includes('Capitalize'), strict);
    assert.equal(de.includes('groß'), strict);
  }
  assert.equal(studyNote({ mode: 'password', groups: ['lower'], length: 20 }, 'en'), '');
});

test('the strength explanation says what a bit is, and is honest about strict phrases', () => {
  assert.equal(
    explain(phrase('hyphen', false), 88, 2048, 'en'),
    '88 bits of randomness. Each bit doubles the number of guesses an attacker would need. Your browser’s cryptographic random generator drew 8 words from a list of 2,048, each equally likely. Words can repeat. A fixed separator adds no strength.',
  );
  assert.equal(
    explain(phrase('mixed', false), 116, 2048, 'de'),
    '116 Bit Zufall. Jedes Bit verdoppelt, wie viele Versuche ein Angreifer bräuchte. Der kryptografische Zufallsgenerator deines Browsers hat 8 Wörter aus einer Liste von 2.048 gezogen, jedes gleich wahrscheinlich. Wörter können sich wiederholen. Jedes Trennzeichen ist eines von 16 Zeichen, ebenso zufällig gezogen.',
  );
  const fixedEn = explain(phrase('hyphen', true), 91, 2048, 'en');
  const fixedDe = explain(phrase('hyphen', true), 91, 2048, 'de');
  assert.match(
    fixedEn,
    / A fixed separator and capitals that follow a fixed rule add no strength; the digit at the end adds about 3\.3 bits\.$/,
  );
  assert.match(
    fixedDe,
    / Ein festes Trennzeichen und Großbuchstaben nach fester Regel machen es nicht stärker; die Ziffer am Ende bringt etwa 3,3 Bit\.$/,
  );
  // With mixed symbols the gap before the digit is drawn like every other gap.
  const mixedEn = explain(phrase('mixed', true), 123, 2048, 'en');
  const mixedDe = explain(phrase('mixed', true), 123, 2048, 'de');
  assert.match(mixedEn, /Each separator, including the one before the digit, is one of 16 symbols/);
  assert.match(
    mixedEn,
    / Capitals that follow a fixed rule add no strength; the digit at the end adds about 3\.3 bits\.$/,
  );
  assert.match(
    mixedDe,
    /Jedes Trennzeichen, auch das vor der Ziffer, ist eines von 16 Zeichen, ebenso zufällig gezogen\./,
  );
  assert.match(
    mixedDe,
    / Großbuchstaben nach fester Regel machen es nicht stärker; die Ziffer am Ende bringt etwa 3,3 Bit\.$/,
  );
  // A password says what a bit is too.
  assert.match(
    explain({ mode: 'password', groups: ['lower', 'digits'], length: 20 }, 103, 2048, 'en'),
    /^103 bits of randomness\. Each bit doubles the number of guesses an attacker would need\. Your browser’s cryptographic random generator picked 20 characters from 36\./,
  );
});

test('the tip about random symbols is true for every word count and list size', () => {
  const tip = (size: number, locale: Locale) =>
    messages[locale].symbolsNote.replace('{word}', wordBits(size, locale));
  // Bundled lists, and lists of other sizes a build may add.
  const sizes = [...Object.values(dictionaries).map((list) => list.length), 3000, 4096, 65536];
  for (const size of sizes) {
    const per = Math.log2(size);
    for (let count = 6; count <= 12; count++) {
      const plain = phraseBits(count, size, 'hyphen', false);
      // Each random symbol adds 4 bits.
      assert.equal((phraseBits(count, size, 'mixed', false) - plain) / (count - 1), 4);
      // Each extra word adds the bits of one word, rounded down overall.
      if (count < 12) {
        const more = phraseBits(count + 1, size, 'hyphen', false) - plain;
        assert.ok(more === Math.floor(per) || more === Math.ceil(per), String(size));
      }
    }
    for (const locale of locales) {
      const note = tip(size, locale);
      assert.match(note, /\b4 bit/i);
      assert.doesNotMatch(note, /\{word\}/);
    }
  }
  assert.match(tip(2048, 'en'), /Each extra word adds 11 bits/);
  assert.match(tip(4096, 'en'), /Each extra word adds 12 bits/);
  assert.match(tip(3000, 'en'), /Each extra word adds about 11\.6 bits/);
  assert.match(tip(2048, 'de'), /Jedes weitere Wort bringt 11 Bit/);
  assert.match(tip(3000, 'de'), /Jedes weitere Wort bringt etwa 11,6 Bit/);
  for (const locale of locales) {
    // Which is stronger depends on the count, so the tip does not compare them.
    assert.doesNotMatch(tip(2048, locale), /beats|schlägt|better|besser|stronger|stärker/i);
  }
});

test('with the German list, the study notes say how to write umlauts', () => {
  const german = { ...phrase('hyphen', false), dictionary: 'de' };
  assert.equal(
    studyNote(german, 'en'),
    'Join the words with “-” every time. Write umlauts as ae, oe and ue, and ß as ss.',
  );
  assert.equal(
    studyNote({ ...german, strict: true }, 'de'),
    'Schreib jedes Wort groß und verbinde mit „-“. Ende mit „-“ und der Ziffer vom Gipfel. Schreib Umlaute als ae, oe und ue und ß als ss.',
  );
  assert.ok(!studyNote(phrase('hyphen', false), 'de').includes('Umlaute'));
});
