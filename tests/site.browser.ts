import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { pathToFileURL } from 'node:url';
import axe from 'axe-core';
import { firefox, type Browser, type Page } from 'playwright-core';
import { checksums, compileSite, releaseName } from '../scripts/build.ts';
import { loadDictionaries } from '../scripts/dictionaries.ts';
import { reminders } from '../src/reminders.ts';
import { listFor, spellingRule } from '../src/lists.ts';
import { catalogs, defaultLocale, locales, messages } from '../src/locales/index.ts';
import { symbolName } from '../src/practice.ts';

declare global {
  interface Window {
    axe: typeof axe;
  }
}

const offlineUrl = pathToFileURL(resolve('dist/index.html')).href;
const published = readFileSync('dist/index.html');
const site = compileSite();
const lists = loadDictionaries();
/** Whether a language's default word list has a spelling rule, and so a note beside the picker. */
const noted = (locale: string) => spellingRule(listFor(locale, lists)) !== undefined;
const host = 'https://passtale.invalid/tools/';
let browser: Browser;

before(async () => {
  browser = await firefox.launch({
    firefoxUserPrefs: { 'dom.ipc.processCount': 1, 'dom.ipc.processCount.webIsolated': 1 },
  });
});

after(async () => {
  await browser?.close();
});

async function visit(
  options: {
    /** The browser's language, such as "de-AT". */
    locale?: string;
    origin?: string;
    /** The page served at the origin, if not the published one. */
    served?: { body: string; headers: Record<string, string> };
    prepare?: () => void;
    /** Replace the browser's random source with a seeded one: the same seed draws the same secrets. */
    seed?: number;
    size?: { width: number; height: number };
  } = {},
) {
  const page = await browser.newPage({
    offline: !options.origin,
    locale: options.locale || 'en',
    colorScheme: 'light',
    viewport: options.size || { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(4500);
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', (error) => errors.push(error.name));
  page.on('request', (request) => {
    if (!request.url().startsWith('data:')) requests.push(request.url());
  });
  // Fulfill a synthetic origin inside Playwright. No live network or server.
  await page.route(/^https?:/, async (route) => {
    const url = route.request().url();
    const pages = ['', 'index.html', releaseName(site.version)].map((p) => options.origin + p);
    if (options.origin && pages.includes(url)) {
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: options.served?.headers ?? site.headers,
        body: options.served?.body ?? published,
      });
    } else {
      await route.abort();
    }
  });
  if (options.prepare) await page.addInitScript(options.prepare);
  if (options.seed !== undefined) {
    await page.addInitScript((seed: number) => {
      let state = seed | 0;
      const next = () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (t ^ (t >>> 14)) >>> 0;
      };
      Object.defineProperty(Crypto.prototype, 'getRandomValues', {
        value<T extends ArrayBufferView | null>(array: T): T {
          if (!(array instanceof Uint32Array)) throw new TypeError('Unexpected array type');
          for (let i = 0; i < array.length; i++) array[i] = next();
          return array;
        },
      });
    }, options.seed);
  }
  await page.goto(options.origin || offlineUrl);
  await page.locator('#app').waitFor({ state: 'visible' });
  await page.evaluate(() => document.fonts.ready);
  return { page, errors, requests };
}

async function hideTab(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'hidden');
  });
}

// Opens the hint of a place or group from the trail, with its Hint control.
async function chooseStop(page: Page, index: number) {
  await page.locator('#stops > li').nth(index).locator('button .toggle').click();
}

async function current(page: Page) {
  return page
    .locator('#value')
    .textContent()
    .then((text) => text!);
}

async function assertStage(page: Page, expected: string) {
  assert.equal(await page.locator('#app').getAttribute('data-stage'), expected);
}

async function checkOverflow(page: Page) {
  const problems = await page.evaluate(() => {
    const root = document.documentElement;
    const issues: string[] = [];
    if (root.scrollWidth > root.clientWidth + 1) issues.push('page');
    // Nothing in the card reaches past its edges.
    const card = document.querySelector('.sheet')?.getBoundingClientRect();
    if (card?.width) {
      for (const node of document.querySelectorAll('.sheet *')) {
        const { left, right, width } = node.getBoundingClientRect();
        if (width && (right > card.right + 1 || left < card.left - 1)) {
          issues.push(
            'outside the card: ' + (node.id || node.getAttribute('class') || node.tagName),
          );
        }
      }
    }
    for (const selector of [
      '.sheet',
      '#value',
      '.topbar',
      '.actions',
      '.mode-switch',
      '.options',
      '#scenes',
      '#stops',
      '#hint-panel',
      '#walked',
      '#groups',
      'dialog[open]',
      'button',
      '.box',
      '#practice-banner',
      '.entry',
    ]) {
      document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
        if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
          issues.push(el.id || selector);
      });
    }
    return issues;
  });
  assert.deepEqual(problems, []);
}

test('rebuilding matches the downloadable file, headers and checksum', () => {
  assert.ok(published.equals(Buffer.from(site.html)));
  assert.equal(readFileSync('dist/SHA256SUMS', 'utf8'), checksums(site.hash, site.version));
  assert.ok(readFileSync(`dist/${releaseName(site.version)}`).equals(published));
  const headers = readFileSync('dist/_headers', 'utf8');
  for (const [key, value] of Object.entries(site.headers))
    assert.ok(headers.includes(key + ': ' + value));
  assert.match(headers, /connect-src 'none'/);
  assert.match(headers, /frame-ancestors 'none'/);
  assert.doesNotMatch(site.html, /<script[^>]+src=|<link[^>]+href="https?:|<form\b/i);
  const keys = [...site.html.matchAll(/data-(?:label|text)="(\w+)"/g)];
  assert.ok(keys.length > 30);
  for (const [, key] of keys) {
    for (const locale of locales) assert.ok(Object.hasOwn(messages[locale], key!));
  }
});

test('the picker lists every interface language by its own name, and a browser language picks its base', async () => {
  for (const [browserLanguage, locale] of [
    ['de-AT', 'de'],
    ['en-GB', 'en'],
    // A private-use language, which no catalog can be added for.
    ['qaa-FR', defaultLocale],
  ] as const) {
    const { page, errors } = await visit({ locale: browserLanguage });
    try {
      assert.equal(await page.getAttribute('html', 'lang'), locale);
      assert.equal(await page.inputValue('#locale'), locale);
      assert.deepEqual(
        await page.$$eval('#locale option', (options) =>
          options.map((option) => [
            option.getAttribute('value'),
            option.getAttribute('lang'),
            option.textContent,
          ]),
        ),
        locales.map((code) => [code, code, catalogs[code].name]),
      );
      assert.equal(await page.inputValue('#dictionary'), listFor(locale, lists));
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('standalone generator works offline, switches languages independently and never stores a result', async () => {
  const { page, errors, requests } = await visit();
  try {
    await assertStage(page, 'generator');
    const before = await current(page);
    assert.ok(/^[a-z]+(-[a-z]+){7}$/.test(before));
    assert.equal(await page.textContent('#bits'), '88 bits');
    // A language switch keeps the words, and an English announcement is
    // cleared rather than left for a German screen reader to find.
    await page.click('#regenerate');
    const before2 = await current(page);
    assert.equal(await page.textContent('#announcements'), messages.en.generated);
    await page.selectOption('#locale', 'de');
    assert.equal(await page.getAttribute('html', 'lang'), 'de');
    assert.ok((await current(page)) === before2);
    assert.equal(await page.textContent('#announcements'), '');
    assert.equal(await page.inputValue('#dictionary'), 'en');
    assert.ok(await page.isHidden('#dictionary-note'));
    assert.equal(await page.getAttribute('#dictionary', 'aria-describedby'), null);
    await page.selectOption('#dictionary', 'de');
    assert.equal(await page.getAttribute('#value', 'lang'), 'de');
    // The German list spells umlauts out, and says so where it is chosen.
    assert.ok(await page.isVisible('#dictionary-note'));
    assert.equal(
      (await page.textContent('#dictionary-note'))!.replace(/\s+/g, ' ').trim(),
      catalogs.de.spelling.umlauts.note.join(' '),
    );
    assert.equal(await page.getAttribute('#dictionary', 'aria-describedby'), 'dictionary-note');
    assert.doesNotMatch(await current(page), /[äöüß]/);
    await page.click('#increment');
    assert.equal(await page.inputValue('#count'), '9');
    await page.selectOption('#separator', 'mixed');
    assert.equal(await page.textContent('#bits'), '131 Bit');
    assert.equal((await current(page)).split(/[^a-z]/).length, 9);
    await page.click('#reveal');
    assert.ok(!/[a-z]{3,}/.test((await page.locator('#value > span').first().textContent())!));
    await page.click('#regenerate');
    assert.equal(await page.locator('#value').getAttribute('class'), 'secret masked');
    await page.click('#reveal');
    await page.selectOption('#separator', 'space');
    const withSpaces = await current(page);
    assert.ok(/^[a-z]+( [a-z]+){8}$/.test(withSpaces));
    assert.ok(
      await page.evaluate(() => {
        const field = document.getElementById('value')!;
        const range = document.createRange();
        range.selectNodeContents(field);
        const selection = getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const exact = selection.toString() === field.textContent;
        selection.removeAllRanges();
        return exact;
      }),
    );
    await page.click('#offline');
    assert.ok(await page.isHidden('#download'));
    assert.equal(await page.textContent('#offline-description'), messages.de.file);
    // This is the file: no steps to download or open it.
    assert.ok(await page.isHidden('#offline-steps'));
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.equal(await page.evaluate(() => location.search + location.hash), '');
    assert.deepEqual(await page.context().cookies(), []);
    assert.equal(page.url(), offlineUrl);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('capitals and a digit stay honest about strength, and labels name the use', async () => {
  const { page, errors, requests } = await visit();
  try {
    assert.equal(await page.textContent('#rating'), messages.en.forMaster);
    assert.equal(await page.isChecked('#strict'), false);
    const description = await page.getAttribute('#strict', 'aria-describedby');
    assert.equal(
      (await page.textContent('#' + description))!.replace(/\s+/g, ' '),
      `${messages.en.strictWhen} ${messages.en.strictStrength}`,
    );
    await page.click('label[for=strict]');
    assert.equal(await page.isChecked('#strict'), true);
    const strict = await current(page);
    assert.match(strict, /^[A-Z][a-z]+(-[A-Z][a-z]+){7}-[0-9]$/);
    assert.equal(await page.textContent('#bits'), '91 bits');
    await page.click('#practice');
    const words = await page.locator('#scenes strong').allTextContents();
    assert.deepEqual(words, strict.split('-'));
    await page.click('#guided');
    // Each place leaves out one word, alternating, and the digit is always a gap.
    assert.deepEqual(
      await page.locator('#stops strong').allTextContents(),
      [0, 3, 4, 7].map((i) => words[i]),
    );
    assert.equal(await page.locator('#stops .slot').count(), 5);
    assert.equal(await page.locator('#stops li:last-child .slot').count(), 2);
    await page.fill('#attempt', strict);
    await page.keyboard.press('Enter');
    await assertStage(page, 'recall');
    // From memory, the digit is a slot at the summit, not a place of its own.
    assert.equal(await page.locator('#stops > li').count(), 4);
    assert.match(
      (await page.textContent('#stops li:last-child button'))!,
      /Summit, two words and the digit/,
    );
    assert.equal(await page.locator('#stops li:last-child .slot.digit').count(), 1);
    // Only the last rung of the summit's hint shows the digit.
    await chooseStop(page, 3);
    const rungs = [];
    while (await page.locator('#hint-more').count()) {
      rungs.push(await page.textContent('#hint-body .scene'));
      await page.click('#hint-more');
    }
    assert.equal(rungs.length, 3);
    assert.ok(rungs.every((text) => !/\d/.test(text!)));
    assert.deepEqual(await page.locator('#hint-body strong').allTextContents(), words.slice(-3));
    await page.click('#hint-close');
    await page.fill('#attempt', strict.toLowerCase());
    await page.keyboard.press('Enter');
    assert.equal(await page.getAttribute('#attempt', 'aria-invalid'), 'true');
    assert.equal(
      await page.textContent('#feedback'),
      'Every word and the digit are right. Start every word with a capital letter and keep the rest lowercase. ' +
        messages.en.typeAgain,
    );
    // The capitals rule was missed everywhere: every place asks to check its
    // capitals, and the summary explains the rule once.
    const statuses = await page
      .locator('#stops > li[data-mark="typing"] .status')
      .allTextContents();
    assert.deepEqual(
      statuses.map((text) => text.replace(/^, /, '')),
      Array(4).fill('Check capitals'),
    );
    await page.fill('#attempt', strict);
    await page.keyboard.press('Enter');
    await assertStage(page, 'recall');
    assert.equal(await page.textContent('#feedback'), messages.en.correctHint);
    await page.fill('#attempt', strict);
    await page.keyboard.press('Enter');
    await assertStage(page, 'success');
    await page.click('#success-back');
    await page.click('#reveal');
    await page.selectOption('#separator', 'mixed');
    assert.match(await current(page), /^[A-Z][a-z]+([^A-Za-z0-9][A-Z][a-z]+){7}[^A-Za-z0-9][0-9]$/);
    assert.equal(await page.textContent('#bits'), '123 bits');
    // Mixed symbols are shown in groups; selecting them must still give the exact value.
    const shown = await page.locator('#value > span').allTextContents();
    assert.equal(shown.length, 9);
    assert.equal(shown.join(''), await current(page));
    await page.selectOption('#separator', 'hyphen');
    for (let count = 8; count > 6; count--) await page.click('#decrement');
    assert.equal(await page.textContent('#bits'), '69 bits');
    assert.equal(await page.textContent('#rating'), messages.en.forLogins);
    assert.equal(await page.isVisible('.strong .signal'), true);
    await page.click('#password');
    assert.ok(await page.isHidden('#strict-field'));
    await page.click('#phrase');
    assert.equal(await page.isChecked('#strict'), true);
    await page.keyboard.press('Escape');
    await page.focus('#strict');
    await page.keyboard.press('Space');
    assert.equal(await page.isChecked('#strict'), false);
    assert.match(await current(page), /^[a-z]+(-[a-z]+){5}$/);
    await page.click('#strength');
    assert.match((await page.textContent('#security-modal'))!, /80 bits or more/);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('a new format keeps the words, and a replaced result can be brought back once', async () => {
  const { page, errors, requests } = await visit();
  try {
    const announced = () => page.textContent('#announcements');
    const first = await current(page);
    const words = first.split('-');
    // Separators and capitals write the same words again.
    await page.selectOption('#separator', 'space');
    assert.equal(await current(page), words.join(' '));
    assert.equal(await announced(), messages.en.reformatted);
    await page.click('label[for=strict]');
    const strict = await current(page);
    assert.match(strict, /^([A-Z][a-z]+ ){8}\d$/);
    assert.equal(strict.toLowerCase().split(' ').slice(0, 8).join('-'), first);
    assert.equal(await page.textContent('#bits'), '91 bits');
    await page.selectOption('#separator', 'mixed');
    const mixed = await current(page);
    assert.equal(await page.textContent('#bits'), '123 bits');
    // Switching back and forth keeps the symbols and the digit.
    await page.selectOption('#separator', 'hyphen');
    await page.click('label[for=strict]');
    assert.equal(await current(page), first);
    await page.click('label[for=strict]');
    await page.selectOption('#separator', 'mixed');
    assert.equal(await current(page), mixed);
    // Regenerate offers the previous result back.
    await page.click('#regenerate');
    assert.notEqual(await current(page), mixed);
    assert.equal(await page.getAttribute('#undo', 'aria-label'), messages.en.undoPhrase);
    await page.click('#undo');
    assert.equal(await current(page), mixed);
    assert.equal(await announced(), messages.en.restoredPhrase);
    // The format changes before it can be undone too, so focus stays on Undo.
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'undo');
    // The word list and the character types replace it too, and Undo brings
    // back their settings with it.
    await page.selectOption('#dictionary', 'de');
    await page.click('#undo');
    assert.equal(await page.inputValue('#dictionary'), 'en');
    assert.equal(await current(page), mixed);
    await page.click('#password');
    const password = await current(page);
    await page.click('[data-group=symbols]');
    assert.equal(await page.getAttribute('#undo', 'aria-label'), messages.en.undoPassword);
    await page.click('#undo');
    assert.equal(await current(page), password);
    assert.equal(await page.getAttribute('[data-group=symbols]', 'aria-pressed'), 'true');
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('each mode keeps its result, the word count works at the end, and Undo steps back', async () => {
  const { page, errors, requests } = await visit();
  try {
    const announced = () => page.textContent('#announcements');
    const first = await current(page);
    // Each tab keeps its own result.
    await page.click('#password');
    const password = await current(page);
    await page.click('#phrase');
    assert.equal(await current(page), first);
    await page.click('#password');
    assert.equal(await current(page), password);
    await page.click('#phrase');
    // More words adds one at the end; fewer removes the last, which comes back.
    await page.click('#increment');
    const nine = await current(page);
    assert.ok(nine.startsWith(first + '-'));
    assert.equal(nine.split('-').length, 9);
    assert.equal(await announced(), messages.en.moreWords);
    await page.click('#decrement');
    assert.equal(await current(page), first);
    assert.equal(await announced(), messages.en.fewerWords);
    await page.click('#increment');
    assert.equal(await current(page), nine);
    await page.selectOption('#count', '6');
    assert.equal(await current(page), first.split('-').slice(0, 6).join('-'));
    await page.selectOption('#count', '8');
    assert.equal(await current(page), first);
    // Undo steps back through every change, one at a time.
    await page.click('#regenerate');
    const second = await current(page);
    await page.click('#regenerate');
    await page.click('#undo');
    assert.equal(await current(page), second);
    await page.click('#undo');
    assert.equal(await current(page), first);
    await page.click('#undo');
    assert.equal(await current(page), first.split('-').slice(0, 6).join('-'));
    // Up to ten steps.
    const values: string[] = [];
    for (let i = 0; i < 12; i++) {
      values.push(await current(page));
      await page.click('#regenerate');
    }
    for (let i = 0; i < 10; i++) await page.click('#undo');
    assert.equal(await current(page), values[2]);
    assert.ok(await page.isHidden('#undo'));
    // With nothing left to undo, focus moves on to Copy.
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'copy');
    // Practice keeps the practised result: Undo cannot take it away, and
    // switching modes brings it back.
    await page.click('#regenerate');
    const practised = await current(page);
    await page.click('#practice');
    await page.click('#back');
    assert.ok(await page.isHidden('#undo'));
    await page.click('#password');
    await page.click('#phrase');
    assert.equal(await current(page), practised);
    await page.click('#regenerate');
    await page.click('#undo');
    assert.equal(await current(page), practised);
    // Clearing the session forgets everything.
    await page.click('#regenerate');
    await page.click('#security');
    await page.click('#clear');
    await page.click('#restart');
    assert.ok(await page.isHidden('#undo'));
    assert.notEqual(await current(page), practised);
    await page.click('#password');
    assert.notEqual(await current(page), password);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('Undo never draws a word, symbol or digit again, and stays in its own mode', async () => {
  const { page, errors } = await visit({ seed: 5 });
  try {
    // Nine words, Undo, nine again: the same ninth word.
    await page.click('#increment');
    const nine = await current(page);
    await page.click('#undo');
    await page.click('#increment');
    assert.equal(await current(page), nine);
    // Capitals and a digit, Undo, again: the same digit.
    await page.click('label[for=strict]');
    const strict = await current(page);
    await page.click('#undo');
    assert.equal(await page.isChecked('#strict'), false);
    await page.click('label[for=strict]');
    assert.equal(await current(page), strict);
    // Random symbols, Undo, again: the same symbols.
    await page.selectOption('#separator', 'mixed');
    const mixed = await current(page);
    await page.click('#undo');
    await page.selectOption('#separator', 'mixed');
    assert.equal(await current(page), mixed);
    // A first visit to Password between a change and its Undo: Undo there
    // has nothing to do, and Undo in Passphrase leaves the password alone.
    await page.click('#decrement');
    const passphrase = await current(page);
    await page.click('#password');
    const password = await current(page);
    assert.ok(await page.isHidden('#undo'));
    await page.click('#phrase');
    assert.equal(await current(page), passphrase);
    await page.click('#undo');
    assert.equal(await current(page), mixed);
    await page.click('#password');
    assert.equal(await current(page), password);
    // Undo in Password undoes only password changes.
    await page.click('#increment');
    assert.notEqual(await current(page), password);
    await page.click('#undo');
    assert.equal(await current(page), password);
    assert.ok(await page.isHidden('#undo'));
    await page.click('#phrase');
    assert.equal(await current(page), mixed);
    assert.ok(await page.isVisible('#undo'));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('after success, Done clears the page, Practice again repeats, and the generator gets the result back hidden', async () => {
  const { page, errors, requests } = await visit();
  const label = async (selector: string) => (await page.textContent(selector))!.trim();
  const succeed = async (phrase: string) => {
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'success');
  };
  try {
    // Clearing needs no trip through Security, from the generator or practice.
    assert.equal(await label('#clear-now'), messages.en.clear);
    let phrase = await current(page);
    await page.click('#practice');
    assert.ok(await page.isVisible('#clear-now'));
    await page.click('#skip');
    await succeed(phrase);
    assert.equal(await label('#again'), messages.en.practiceAgain);
    assert.equal(await label('#done'), messages.en.doneClear);
    assert.equal(await label('#success-back'), messages.en.return);
    // Saving comes first: Copy is the main action, and the ways on are quiet.
    // Done, which throws the result away, is the quietest and comes last. The
    // advice holds for a master password too.
    const kind = (selector: string) =>
      page
        .locator(selector)
        .evaluate((node) => ['primary', 'secondary', 'quiet'].find((c) => node.matches('.' + c)));
    assert.equal(await kind('#success-copy'), 'primary');
    assert.equal(await kind('#done'), 'quiet');
    assert.equal(await kind('#again'), 'quiet');
    assert.equal(await kind('#success-back'), 'quiet');
    const order = await page
      .locator('#success button')
      .evaluateAll((nodes) =>
        nodes.filter((node) => node.checkVisibility()).map((node) => node.id),
      );
    assert.equal(order.at(-1), 'done');
    const top = (selector: string) =>
      page.locator(selector).evaluate((node) => node.getBoundingClientRect().top);
    assert.ok((await top('#done')) > (await top('#success-back')));
    const color = (selector: string) =>
      page.locator(selector).evaluate((node) => getComputedStyle(node).color);
    assert.notEqual(await color('#done'), await color('#again'));
    assert.equal(await label('#save p'), messages.en.saveFirst);
    assert.match(messages.en.saveFirst, /master password/);
    assert.match(await label('#success .note'), /unlock your password manager with it/);
    // Practice again is permission to show too.
    await page.click('#again');
    await assertStage(page, 'recall');
    await page.click('#restudy');
    assert.ok(await page.isVisible('#scenes'));
    await page.click('#skip');
    await succeed(phrase);
    // Neither copied nor shown on this screen: Done asks first, and Escape, a
    // tap elsewhere or a few seconds put it back.
    await page.click('#done');
    await assertStage(page, 'success');
    assert.equal(await label('#done'), messages.en.clearUnsaved);
    await page.keyboard.press('Escape');
    assert.equal(await label('#done'), messages.en.doneClear);
    await page.click('#done');
    await page.click('#success h2');
    assert.equal(await label('#done'), messages.en.doneClear);
    await page.click('#done');
    assert.equal(await label('#done'), messages.en.clearUnsaved);
    await page.waitForFunction(
      (text) => document.querySelector('#done span')!.textContent === text,
      messages.en.doneClear,
      { timeout: 9000 },
    );
    await assertStage(page, 'success');
    await page.click('#done');
    await page.click('#done');
    await assertStage(page, 'cleared');
    assert.equal(await page.textContent('#notice'), messages.en.clearNote);
    assert.ok(await page.isHidden('#clear-now'));
    assert.equal(await page.locator('#value').count(), 1);
    assert.equal(await current(page), '');
    // Back to the generator: the same result, hidden until asked for.
    await page.click('#restart');
    // Nothing cleared can be brought back.
    assert.ok(await page.isHidden('#undo'));
    phrase = await current(page);
    await page.click('#practice');
    await page.click('#skip');
    await succeed(phrase);
    // Shown on this screen: Done clears at once.
    await page.click('#success-reveal');
    await page.click('#success-reveal');
    assert.equal(await label('#done'), messages.en.doneClear);
    await page.click('#success-back');
    await assertStage(page, 'generator');
    assert.equal(await page.getAttribute('#reveal', 'aria-label'), messages.en.show);
    assert.ok(!(await current(page)).includes(phrase));
    // Finished: the generator offers to practise again, and the hidden result
    // says why.
    assert.equal(await label('#practice'), messages.en.practiceAgain);
    assert.equal(await label('#away span'), messages.en.practised);
    // Another word changes the trail: it says so, and practice starts again.
    await page.click('#increment');
    assert.equal(
      await page.textContent('#announcements'),
      messages.en.moreWords + ' ' + messages.en.trailRestarts,
    );
    assert.equal(await label('#practice'), messages.en.practice);
    assert.equal(await label('#practice-summary'), messages.en.trailRestarts);
    // Practice is permission to show: Picture it shows the result and its trail.
    await page.click('#practice');
    await assertStage(page, 'study');
    assert.ok(await page.isHidden('#away'));
    assert.ok(await page.isVisible('#scenes'));
    assert.ok((await current(page)).startsWith(phrase + '-'));
    await page.click('#back');
    assert.equal(await label('#practice-summary'), messages.en.trailSummary);
    await page.click('#clear-now');
    await assertStage(page, 'cleared');
    assert.equal(await label('#heading'), messages.en.cleared);
    assert.equal(await current(page), '');
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('Practice continues at the last step reached while the result stays the same', async () => {
  const { page, errors, requests } = await visit();
  const label = async () => (await page.textContent('#practice'))!.trim();
  try {
    const phrase = await current(page);
    assert.equal(await label(), messages.en.practice);
    await page.click('#practice');
    await page.click('#guided');
    await page.fill('#attempt', phrase.slice(0, 5));
    await page.click('#back');
    assert.equal(await label(), 'Continue: step 2');
    // A fresh round at that step: nothing typed before is kept.
    await page.click('#practice');
    await assertStage(page, 'gaps');
    assert.equal(await page.inputValue('#attempt'), '');
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'recall');
    await page.click('#back');
    assert.equal(await label(), 'Continue: step 3');
    // Each mode keeps its own place, also after practising the other.
    await page.click('#password');
    assert.equal(await label(), messages.en.practice);
    await page.click('#practice');
    await page.click('#guided');
    await page.click('#back');
    assert.equal(await label(), 'Continue: step 2');
    await page.click('#phrase');
    assert.equal(await label(), 'Continue: step 3');
    await page.click('#password');
    assert.equal(await label(), 'Continue: step 2');
    await page.click('#phrase');
    await page.click('#practice');
    await assertStage(page, 'recall');
    // Going back to study from practice keeps the place reached.
    await page.click('#restudy');
    await assertStage(page, 'study');
    await page.click('#back');
    assert.equal(await label(), 'Continue: step 3');
    // A changed result starts again at step 1, in either language, and says so.
    await page.selectOption('#separator', 'space');
    assert.equal(await label(), messages.en.practice);
    assert.equal(
      await page.textContent('#announcements'),
      messages.en.reformatted + ' ' + messages.en.formatRestarts,
    );
    assert.equal(await page.textContent('#practice-summary'), messages.en.formatRestarts);
    await page.click('#practice');
    await assertStage(page, 'study');
    await page.click('#skip');
    await page.click('#back');
    await page.selectOption('#locale', 'de');
    assert.equal(await label(), 'Weiter: Schritt 3');
    await page.click('#regenerate');
    assert.equal(await label(), messages.de.practice);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('Back and Forward move between practice steps, without a secret in the history', async () => {
  for (const origin of [undefined, host]) {
    const { page, errors, requests } = await visit(origin ? { origin } : {});
    const where = origin ? 'https' : 'file';
    // Same-document history moves are asynchronous: wait for the page to
    // handle the move, then for the step.
    const moved = (delta: number) =>
      page.evaluate(
        (delta) =>
          new Promise<void>((done) => {
            addEventListener('popstate', () => done(), { once: true });
            history.go(delta);
          }),
        delta,
      );
    const travel = async (delta: number, expected: string) => {
      await moved(delta);
      await assertStage(page, expected);
    };
    const entry = () => page.evaluate(() => (history.state as { stage: string }).stage);
    try {
      const url = page.url();
      const phrase = await current(page);
      await page.click('#practice');
      await page.click('#guided');
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await assertStage(page, 'recall');
      // Neither the address nor the history holds any part of the secret.
      assert.equal(page.url(), url, where);
      // An entry is numbers and a step name, nothing else.
      const state = (await page.evaluate(() => history.state)) as Record<string, unknown>;
      assert.deepEqual(
        Object.keys(state).sort(),
        ['depth', 'passtale', 'result', 'stage', 'trail'],
        where,
      );
      assert.equal(state.stage, 'recall', where);
      for (const key of ['depth', 'passtale', 'result', 'trail']) {
        assert.equal(typeof state[key], 'number', where);
      }
      await travel(-1, 'gaps');
      assert.equal(await page.inputValue('#attempt'), '');
      await travel(-1, 'study');
      await travel(-1, 'generator');
      assert.equal(await current(page), phrase);
      // Forward comes back in, one step at a time.
      await travel(1, 'study');
      await travel(1, 'gaps');
      // The in-app way back is the same as the browser's.
      await page.click('#back');
      await assertStage(page, 'generator');
      await travel(1, 'study');
      await page.click('#skip');
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await assertStage(page, 'success');
      await travel(-1, 'recall');
      await travel(1, 'success');
      // After Done (asked twice, since the result was neither copied nor
      // shown), what is left in the history finds nothing to show, and the
      // entry says so, so Forward moves on.
      await page.click('#done');
      await page.click('#done');
      await assertStage(page, 'cleared');
      await page.waitForFunction(() => (history.state as { depth: number }).depth === 0);
      await travel(1, 'cleared');
      assert.equal(await entry(), 'cleared');
      assert.equal(await current(page), '');
      await travel(-1, 'cleared');
      // A new result starts a clean trail: Back from practice returns to it.
      await page.click('#restart');
      const next = await current(page);
      await page.click('#practice');
      await travel(-1, 'generator');
      assert.equal(await current(page), next);
      // Forward into a step of a result that was replaced lands on the generator.
      await page.click('#practice');
      await travel(-1, 'generator');
      await page.click('#regenerate');
      await travel(1, 'generator');
      assert.equal(await entry(), 'generator');
      assert.equal(page.url(), url, where);
      assert.deepEqual(requests, origin ? [url] : [], where);
      assert.deepEqual(errors, [], where);
    } finally {
      await page.close();
    }
  }
});

test('the history stays a short trail from the generator, however practice is entered', async () => {
  const { page, errors } = await visit();
  type State = { stage: string; depth: number };
  const state = () => page.evaluate(() => history.state as State);
  // A move of the browser's own, waiting for the page to handle it.
  const go = (delta: number) =>
    page.evaluate(
      (delta) =>
        new Promise<void>((done, fail) => {
          addEventListener('popstate', () => done(), { once: true });
          setTimeout(() => fail(new Error('no move by ' + delta)), 3000);
          history.go(delta);
        }),
      delta,
    );
  // A move of the page's own has arrived when the entry shows the page's step.
  const arrived = () =>
    page.waitForFunction(
      () => (history.state as State).stage === document.getElementById('app')!.dataset.stage,
    );
  try {
    const start = await page.evaluate(() => history.length);
    // Forward through the steps of a replaced result, then practice again:
    // more often than the browser keeps entries.
    for (let round = 0; round < 26; round++) {
      await page.click('#practice');
      await page.click('#skip');
      await go(-1);
      await go(-1);
      await assertStage(page, 'generator');
      await page.click('#regenerate');
      await go(1);
      await go(1);
      await assertStage(page, 'generator');
    }
    await page.click('#practice');
    await arrived();
    await page.click('#skip');
    assert.deepEqual(await state(), { ...(await state()), stage: 'recall', depth: 2 });
    // The entries of the replaced results were used again: the generator and
    // one for each step, so earlier pages stay in reach.
    assert.ok((await page.evaluate(() => history.length)) <= start + 2);
    // The way back still reaches the generator's entry.
    await page.click('#back');
    await arrived();
    assert.deepEqual(await state(), { ...(await state()), stage: 'generator', depth: 0 });
    await go(1);
    await assertStage(page, 'study');
    await go(-1);
    await assertStage(page, 'generator');

    // Continuing at a later step and then picturing it again keeps the order:
    // Back from the first step returns to the generator.
    for (const resume of ['recall', 'gaps']) {
      await page.click('#regenerate');
      await page.click('#practice');
      await page.click(resume === 'recall' ? '#skip' : '#guided');
      await page.click('#back');
      await arrived();
      await page.click('#practice');
      await assertStage(page, resume);
      await page.click('#restudy');
      await assertStage(page, 'study');
      await arrived();
      await go(-1);
      await assertStage(page, 'generator');
      await go(1);
      await assertStage(page, 'study');
      await go(-1);
    }

    // A move the browser never makes: the entry shows what is on screen, and
    // the trail starts again from it.
    await page.click('#practice');
    await page.evaluate(() => {
      const go = history.go.bind(history);
      history.go = () => {
        history.go = go;
      };
    });
    await page.click('#back');
    await assertStage(page, 'generator');
    await page.waitForTimeout(1300);
    assert.deepEqual(await state(), { ...(await state()), stage: 'generator', depth: 0 });
    await page.click('#practice');
    await go(-1);
    await assertStage(page, 'generator');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('in the gaps step a slip keeps the text with the caret at its end; from memory it is selected', async () => {
  const { page, errors } = await visit();
  const selection = () =>
    page.evaluate(() => {
      const field = document.getElementById('attempt') as HTMLInputElement;
      return [field.selectionStart, field.selectionEnd];
    });
  try {
    const phrase = await current(page);
    const slip = phrase.replace('-', '_');
    await page.click('#practice');
    await page.click('#guided');
    await page.fill('#attempt', slip);
    await page.click('#check');
    // The text stays to be fixed, and the summary says what to fix.
    assert.equal(await page.inputValue('#attempt'), slip);
    assert.deepEqual(await selection(), [slip.length, slip.length]);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'attempt');
    const said = (await page.textContent('#feedback'))!;
    assert.ok(said.endsWith('Fix the separators and check again.'), said);
    assert.ok(!said.includes(messages.en.typeAgain));
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'recall');
    // From memory the whole attempt is selected, to be typed again.
    await page.fill('#attempt', slip);
    await page.click('#check');
    assert.deepEqual(await selection(), [0, slip.length]);
    assert.ok((await page.textContent('#feedback'))!.endsWith(messages.en.typeAgain));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('a tap on a blank goes to the field, and only a place or its Hint opens a hint', async () => {
  const { page, errors } = await visit({ size: { width: 375, height: 812 } });
  const focused = () => page.evaluate(() => document.activeElement?.id);
  try {
    const phrase = await current(page);
    await page.click('#practice');
    await page.click('#guided');
    // Step 2: a blank in a scene, or the strip above the field.
    await page.locator('#stops .scene .slot').first().click();
    assert.equal(await focused(), 'attempt');
    await page.click('#trail-heading');
    await page.locator('#gap-line').click();
    assert.equal(await focused(), 'attempt');
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'recall');
    // Step 3: the empty boxes are for typing, and cost nothing.
    await page.click('#trail-heading');
    await page.locator('#stops > li').first().locator('.slots').click();
    assert.equal(await focused(), 'attempt');
    assert.ok(await page.isHidden('#hint-panel'));
    // The rest of the row goes to the field as well: it neither lights up as
    // a button nor opens a hint. Only Hint looks like a button.
    assert.equal(await page.textContent('#trail-note'), messages.en.trailNote);
    assert.match(messages.en.trailNote, /^Stuck\? Tap Hint next to a place\./);
    assert.match(messages.en.groupsNote, /^Stuck\? Tap Hint next to a group\./);
    const row = page.locator('#stops > li').first().locator('.stop');
    const look = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((node) => {
          const style = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          return {
            cursor: style.cursor,
            background: style.backgroundColor,
            shadow: style.boxShadow,
            border: parseFloat(style.borderTopWidth),
            height: box.height,
          };
        });
    const resting = await look('#stops .stop');
    await page.mouse.move(0, 0);
    await row.hover({ position: { x: 3, y: 10 } });
    assert.deepEqual(await look('#stops .stop'), resting);
    assert.equal(resting.cursor, 'default');
    await page.mouse.down();
    assert.equal((await look('#stops .stop')).shadow, 'none');
    await page.mouse.up();
    assert.equal(await focused(), 'attempt');
    assert.ok(await page.isHidden('#hint-panel'));
    const hint = await look('#stops .toggle');
    assert.equal(hint.cursor, 'pointer');
    assert.ok(hint.border >= 1 && hint.height >= 32, JSON.stringify(hint));
    assert.equal((await look('#stops .slots')).cursor, 'text');
    // A place's Hint opens it, and so does its name.
    await chooseStop(page, 0);
    assert.ok(await page.isVisible('#hint-panel'));
    await page.keyboard.press('Escape');
    assert.ok(await page.isHidden('#hint-panel'));
    await page.locator('#stops > li').nth(1).locator('.label').click();
    assert.ok(await page.isVisible('#hint-panel'));
    assert.equal(await focused(), 'attempt');
    // From the keyboard the whole place is one button that opens its hint.
    await page.keyboard.press('Escape');
    await page.locator('#stops > li').nth(2).locator('.stop').focus();
    await page.keyboard.press('Enter');
    assert.ok(await page.isVisible('#hint-panel'));
    assert.match((await page.textContent('#hint-title'))!, /Cabin|Hut|Hütte/);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('the commands in the offline dialog break only at spaces on a phone', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 375, height: 800 } });
    try {
      await page.click('#offline');
      await page.click('#offline-modal details summary');
      for (const width of [375, 320]) {
        await page.setViewportSize({ width, height: 800 });
        // Each word of a command stays on one line: lines break only at spaces.
        const split = await page.evaluate(() =>
          [...document.querySelectorAll('#offline-modal dd code')].flatMap((code) => {
            const broken: string[] = [];
            const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const text = node.textContent ?? '';
              for (const match of text.matchAll(/\S+/g)) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                const lines = new Set(
                  [...range.getClientRects()].map((box) => Math.round(box.top)),
                );
                if (lines.size > 1) broken.push(match[0]);
              }
            }
            return broken;
          }),
        );
        assert.deepEqual(split, [], `${locale} ${width} px`);
      }
      // With large text only a word wider than its box breaks, and nothing
      // is cut off.
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('#offline-modal dd, #offline-modal dd *')]
          .filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.textContent),
      );
      assert.deepEqual(cut, []);
      await checkOverflow(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('a hidden result takes one line, on a phone and on a desktop', async () => {
  const { page, errors } = await visit();
  const lines = () =>
    page.locator('#value').evaluate((node) => {
      const line = parseFloat(getComputedStyle(node).lineHeight);
      return node.getBoundingClientRect().height / line;
    });
  try {
    for (const width of [1280, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      if (await page.locator('#value.masked').count()) await page.click('#reveal');
      assert.ok((await lines()) > 1.5, `${width} px: shown, room for two lines`);
      await page.click('#reveal');
      assert.ok((await lines()) < 1.2, `${width} px: hidden, ${await lines()} lines`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('How secure is it? opens with a plain verdict, then the maths', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale });
    const first = () =>
      page.evaluate(() => {
        const body = document.querySelector('#security-modal .modal-body')!;
        const lead = body.firstElementChild!;
        return { id: lead.id, text: lead.textContent, next: lead.nextElementSibling?.id };
      });
    try {
      await page.click('#security');
      assert.deepEqual(await first(), {
        id: 'verdict',
        text: messages[locale].verdictMaster,
        next: 'math',
      });
      await page.keyboard.press('Escape');
      // Fewer words, under 80 bits: for logins, not a master password.
      await page.click('#decrement');
      await page.click('#decrement');
      await page.click('#security');
      assert.equal((await first()).text, messages[locale].verdictLogins);
      assert.ok(messages[locale].verdictLogins.length < 80);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('the gaps step says the Summit hides the digit when there is one', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale });
    try {
      await page.click('#practice');
      await page.click('#guided');
      assert.equal(await page.textContent('#subtitle'), messages[locale].gapsSub);
      await page.click('#back');
      await page.click('label[for=strict]');
      await page.click('#practice');
      await page.click('#guided');
      assert.equal(await page.textContent('#subtitle'), messages[locale].gapsDigitSub);
      assert.ok(messages[locale].gapsDigitSub.includes(catalogs[locale].trail.places.peak.label));
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
  assert.match(messages.en.gapsDigitSub, /Summit.*digit/);
  assert.match(messages.de.gapsDigitSub, /Gipfel.*Ziffer/);
});

test('a slip in the typing alone is amber throughout, and red is kept for a wrong word', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const { page, errors } = await visit();
    // Colours are read at rest, without their transitions.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if ((await page.getAttribute('html', 'data-theme')) !== theme) await page.click('#theme');
    // The colours of a slip, a mistake, and the parts that show them.
    const tones = () =>
      page.evaluate(() => {
        const probe = document.createElement('span');
        document.body.append(probe);
        const tone = (value: string) => {
          probe.style.color = value;
          return getComputedStyle(probe).color;
        };
        const detail = tone('var(--detail)');
        const error = tone('var(--error)');
        probe.remove();
        const color = (selector: string) =>
          getComputedStyle(document.querySelector(selector)!).color;
        return {
          detail,
          error,
          status: [...document.querySelectorAll('#stops .status:not([data-mark="right"])')].map(
            (node) => getComputedStyle(node).color,
          ),
          border: getComputedStyle(document.querySelector('.entry')!).borderTopColor,
          feedback: color('#feedback'),
        };
      });
    try {
      const phrase = await current(page);
      await page.click('#practice');
      await page.click('#guided');
      // Every word right, the separators not: amber.
      await page.fill('#attempt', phrase.replaceAll('-', '_'));
      await page.click('#check');
      let seen = await tones();
      assert.notEqual(seen.detail, seen.error);
      assert.ok(seen.status.length > 0);
      for (const status of seen.status) assert.equal(status, seen.detail, theme + ' status');
      assert.equal(seen.border, seen.detail, theme + ' field');
      assert.equal(seen.feedback, seen.detail, theme + ' summary');
      // A wrong word as well: red.
      const words = phrase.split('-');
      words[1] = words[1] + 'q';
      await page.fill('#attempt', words.join('_'));
      await page.click('#check');
      seen = await tones();
      assert.ok(seen.status.includes(seen.error));
      assert.equal(seen.border, seen.error, theme + ' field');
      assert.equal(seen.feedback, seen.error, theme + ' summary');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('a message about the last step goes with the first keystroke or an opened hint', async () => {
  const { page, errors } = await visit();
  const shown = () =>
    page
      .locator('#feedback')
      .evaluate(
        (node: HTMLElement) => !node.hidden && getComputedStyle(node).visibility !== 'hidden',
      );
  // What a screen reader hears as the field's description.
  const description = () =>
    page.locator('#attempt').evaluate((node) =>
      (node.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => document.getElementById(id)!.textContent)
        .join(' ')
        .trim(),
    );
  try {
    const phrase = await current(page);
    await page.click('#practice');
    await page.click('#guided');
    // A request to type goes from the description with the first keystroke.
    await page.click('#check');
    assert.equal(await description(), messages.en.emptyInput);
    await page.keyboard.type('a');
    assert.equal(await description(), '');
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'recall');
    assert.equal(await page.textContent('#feedback'), messages.en.correctGaps);
    assert.ok(await shown());
    assert.equal(await description(), messages.en.correctGaps);
    await page.keyboard.type('a');
    assert.ok(!(await shown()));
    assert.equal(await description(), '');
    // After a round with a hint, opening the next hint leaves only the hint's own note.
    await page.fill('#attempt', '');
    await chooseStop(page, 0);
    await page.fill('#attempt', phrase);
    await page.click('#check');
    assert.equal(await page.textContent('#feedback'), messages.en.correctHint);
    assert.ok(await shown());
    await chooseStop(page, 1);
    assert.ok(!(await shown()));
    assert.ok(!(await description()).includes(messages.en.correctHint));
    assert.equal(await page.locator('#hint-note').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('with the German list, practice says how to write umlauts', async () => {
  const { page, errors } = await visit({ locale: 'de', seed: 11 });
  try {
    assert.equal(await page.inputValue('#dictionary'), 'de');
    // A result with a word the list spells with ae, oe or ue.
    let phrase = await current(page);
    for (let i = 0; i < 40 && !/ae|oe|ue/.test(phrase); i++) {
      await page.click('#regenerate');
      phrase = await current(page);
    }
    assert.match(phrase, /ae|oe|ue/);
    await page.click('#practice');
    assert.ok(
      (await page.textContent('#study-note'))!.endsWith(
        'Schreib Umlaute als ae, oe und ue und ß als ss.',
      ),
    );
    await page.click('#guided');
    assert.ok(
      (await page.textContent('#trail-rule'))!.endsWith(
        'Schreib Umlaute als ae, oe und ue und ß als ss.',
      ),
    );
    await page.fill('#attempt', phrase);
    await page.click('#check');
    // Typed with an umlaut: the feedback says how to write them.
    const rule = 'Schreib ä, ö und ü als ae, oe und ue und ß als ss.';
    const typed =
      phrase.replace(/ue|ae|oe/, (pair) => ({ ue: 'ü', ae: 'ä', oe: 'ö' })[pair]!) + 'ü';
    await page.fill('#attempt', typed);
    await page.click('#check');
    assert.ok((await page.textContent('#feedback'))!.includes(rule));
    assert.ok((await page.textContent('#announcements'))!.includes(rule));
    // A word that is right apart from its umlaut gets the amber typing mark,
    // and the rule follows the praise.
    await page.fill('#attempt', typed.slice(0, -1));
    await page.click('#check');
    assert.ok((await page.textContent('#feedback'))!.startsWith('Alle Wörter stimmen. ' + rule));
    assert.equal(await page.locator('#stops li[data-mark="missed"]').count(), 0);
    assert.equal(await page.locator('#stops li[data-mark="typing"]').count(), 1);
    assert.ok(
      (await page.textContent('#stops li[data-mark="typing"]'))!.includes('Umlaute prüfen'),
    );
    // Without one, the rule is not repeated.
    await page.fill('#attempt', phrase + 'x');
    await page.click('#check');
    assert.ok(!(await page.textContent('#feedback'))!.includes('ae, oe'));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('the trail fits its card with every check, from 280 to 1280 px and with 200% text', async () => {
  for (const [locale, width, text] of [
    ['de', 640, 1],
    ['de', 1280, 2],
    ['de', 280, 2],
    ['de', 300, 2],
    ['en', 280, 2],
  ] as const) {
    const { page, errors } = await visit({ locale, size: { width, height: 900 } });
    try {
      await page.evaluate((zoom) => {
        document.documentElement.style.fontSize = 16 * zoom + 'px';
      }, text);
      await page.selectOption('#separator', 'mixed');
      await page.click('label[for=strict]');
      const phrase = await current(page);
      // One wrong capital at the Summit, the widest row.
      const parts = phrase.split(/([^A-Za-z0-9]+)/);
      parts[14] = parts[14]!.toLowerCase();
      await page.click('#practice');
      await checkOverflow(page);
      // Something missing: the last word, or the digit.
      const short = [[...parts.slice(0, 13), ...parts.slice(15)].join(''), phrase.slice(0, -1)];
      await page.click('#guided');
      for (const attempt of [parts.join(''), ...short]) {
        await page.fill('#attempt', attempt);
        await page.click('#check');
        await checkOverflow(page);
      }
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await assertStage(page, 'recall');
      for (const attempt of [...short, parts.join('')]) {
        await page.fill('#attempt', attempt);
        await page.click('#check');
        await checkOverflow(page);
      }
      await chooseStop(page, 3);
      await checkOverflow(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

// The published page with every English word as long as a list may have
// (16 letters), under a policy that admits its changed script.
function longWords() {
  // The one array in the page that is the English list, wherever it sits.
  const words = loadDictionaries().en!;
  const found = [...site.html.matchAll(/\ben: (\[[^\]]*\])/g)].filter((match) => {
    try {
      return JSON.stringify(JSON.parse(match[1]!)) === JSON.stringify(words);
    } catch {
      return false;
    }
  });
  assert.equal(found.length, 1);
  const start = found[0]!.index + 'en: '.length;
  const end = start + found[0]![1]!.length;
  const long = words.map((word) => word.repeat(Math.ceil(16 / word.length)).slice(0, 16));
  assert.equal(new Set(long).size, words.length);
  const body = site.html.slice(0, start) + JSON.stringify(long) + site.html.slice(end);
  const hash = (html: string) =>
    createHash('sha256')
      .update(html.slice(html.indexOf('<script>') + '<script>'.length, html.indexOf('</script>')))
      .digest('base64');
  const [before, after] = [hash(site.html), hash(body)];
  assert.ok(site.headers['Content-Security-Policy']!.includes(before));
  const headers = Object.fromEntries(
    Object.entries(site.headers).map(([name, value]) => [name, value.replaceAll(before, after)]),
  );
  return { body: body.replaceAll(before, after), headers };
}

// Copying is refused, so the success screen offers its fallback.
function refuseCopy() {
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: async () => {
        throw new DOMException('Test refusal', 'NotAllowedError');
      },
    },
  });
}

test('the longest words a list may have, and the German save note, fit at 200% text', async () => {
  const served = longWords();
  for (const width of [320, 375]) {
    const { page, errors } = await visit({
      origin: host,
      served,
      prepare: refuseCopy,
      size: { width, height: 800 },
    });
    try {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await page.selectOption('#separator', 'mixed');
      await page.click('label[for=strict]');
      const phrase = await current(page);
      assert.ok(
        phrase
          .split(/[^A-Za-z]+/)
          .filter(Boolean)
          .every((word) => word.length === 16),
      );
      await checkOverflow(page);
      await page.click('#practice');
      await checkOverflow(page);
      await page.click('#guided');
      await checkOverflow(page);
      await page.fill('#attempt', phrase.slice(0, -1));
      await page.click('#check');
      await checkOverflow(page);
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await page.fill('#attempt', 'x');
      await page.click('#check');
      await chooseStop(page, 0);
      for (let rung = 0; rung < 3; rung++) await page.click('#hint-more');
      await checkOverflow(page);
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await assertStage(page, 'success');
      await page.click('#success-copy');
      await page.locator('#success-copy-error').waitFor();
      await page.click('#success-reveal');
      await checkOverflow(page);
      assert.deepEqual(errors, [], String(width));
    } finally {
      await page.close();
    }
  }
  // The German save note, with copying refused, on the narrowest screen.
  const { page, errors } = await visit({
    locale: 'de',
    prepare: refuseCopy,
    size: { width: 280, height: 800 },
  });
  try {
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const phrase = await current(page);
    await page.click('#practice');
    await page.click('#skip');
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'success');
    await checkOverflow(page);
    await page.click('#success-copy');
    await page.locator('#success-copy-error').waitFor();
    await checkOverflow(page);
    await page.click('#success-reveal');
    await checkOverflow(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('in step 3 a place name stays whole beside or above its slots, at any width and text size', async () => {
  for (const locale of locales) {
    for (const strict of [true, false]) {
      const { page, errors } = await visit({ locale, size: { width: 1280, height: 900 } });
      try {
        if (strict) {
          await page.selectOption('#separator', 'mixed');
          await page.click('label[for=strict]');
        } else {
          await page.selectOption('#count', '12');
        }
        await page.click('#practice');
        await page.click('#skip');
        for (const text of [1, 1.125, 1.25, 1.375, 1.5, 1.75, 2]) {
          for (const width of [280, 300, 320, 340, 375, 390, 414, 480, 540]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate((zoom) => {
              document.documentElement.style.fontSize = 16 * zoom + 'px';
            }, text);
            // Where a name runs over two lines, it breaks at its soft hyphen.
            const broken = await page.evaluate(() =>
              [...document.querySelectorAll('#stops .label')].flatMap((node) => {
                const line = node.firstChild!;
                const name = line.textContent!;
                const shy = String.fromCharCode(173);
                const tops = [...name].map((char, i) => {
                  if (char === shy) return undefined;
                  const range = document.createRange();
                  range.setStart(line, i);
                  range.setEnd(line, i + 1);
                  return Math.round(range.getBoundingClientRect().top);
                });
                let last = -1;
                return tops.flatMap((top, i) => {
                  if (top === undefined) return [];
                  const before = last;
                  last = i;
                  return before >= 0 && top !== tops[before] && !name.slice(before, i).includes(shy)
                    ? [name.slice(0, i) + '|' + name.slice(i)]
                    : [];
                });
              }),
            );
            assert.deepEqual(broken, [], `${locale} ${strict} ${width}px ${text * 100}%`);
          }
        }
        await checkOverflow(page);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
  }
});

test('words break only between syllables, and the secret never gets a hyphen', async () => {
  // Elements whose words may break anywhere. Only the secret and its words
  // may, which then break only where one is wider than its line.
  const anywhere = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('#app *')]
        .filter(
          (node) => node.checkVisibility() && getComputedStyle(node).overflowWrap === 'anywhere',
        )
        .filter((node) => !node.closest('.secret, code, .chunks, .slot.chars'))
        .filter((node) => !node.matches('.scene strong, .pattern strong, #gap-line strong'))
        .map((node) => node.id || node.getAttribute('class') || node.tagName),
    );
  // Parts of the secret that a hyphen could be mistaken for being part of.
  const hyphenated = (page: Page) =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '#value, .scene strong, .pattern strong, .slot, #gap-line',
        ),
      ]
        .filter((node) => getComputedStyle(node).hyphens !== 'manual')
        .map((node) => node.id || node.className || node.tagName),
    );
  // Where a place name runs over two lines, it breaks at a syllable.
  const names = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll('#walked .name, #stops .label')].flatMap((node) => {
        const text = node.firstChild!;
        const tops = [...text.textContent!].map((_, i) => {
          const range = document.createRange();
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          return Math.round(range.getBoundingClientRect().top);
        });
        return tops.flatMap((top, i) =>
          i && top !== tops[i - 1] && text.textContent![i - 1] !== String.fromCharCode(173)
            ? [text.textContent!.slice(0, i) + '|' + text.textContent!.slice(i)]
            : [],
        );
      }),
    );
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 320, height: 700 } });
    try {
      // The spelling note under the word list breaks only between its
      // parts, never inside the list of letters.
      if (noted(locale)) {
        for (const width of [1280, 900, 761]) {
          await page.setViewportSize({ width, height: 800 });
          const lines = await page.evaluate(() =>
            [...document.querySelectorAll('#dictionary-note span')].map((part) => {
              const range = document.createRange();
              range.selectNodeContents(part);
              return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size;
            }),
          );
          assert.deepEqual(lines, [1, 1], `${width}: lines per part`);
        }
      }
      // Running text is not hyphenated where its words fit.
      for (const width of [375, 320]) {
        await page.setViewportSize({ width, height: 700 });
        for (const mode of ['#password', '#phrase']) {
          await page.click(mode);
          assert.equal(
            await page.evaluate(
              () => getComputedStyle(document.getElementById('practice-summary')!).hyphens,
            ),
            'manual',
            `${locale} ${width} ${mode}`,
          );
        }
      }
      await page.selectOption('#count', '12');
      const phrase = await current(page);
      assert.deepEqual(await anywhere(page), [], `${locale} generator`);
      assert.deepEqual(await hyphenated(page), [], `${locale} generator`);
      await page.click('#practice');
      assert.deepEqual(await anywhere(page), [], `${locale} study`);
      assert.deepEqual(await hyphenated(page), [], `${locale} study`);
      await page.click('#guided');
      await page.fill('#attempt', phrase + 'x');
      await page.click('#check');
      assert.deepEqual(await anywhere(page), [], `${locale} gaps`);
      assert.deepEqual(await hyphenated(page), [], `${locale} gaps`);
      assert.deepEqual(await names(page), [], `${locale} gaps`);
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await assertStage(page, 'success');
      assert.deepEqual(await anywhere(page), [], `${locale} success`);
      assert.deepEqual(await names(page), [], `${locale} success`);
      await checkOverflow(page);
      // With large text a short word moves to the next line instead of
      // getting a hyphen.
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
      const split = await page.evaluate(() => {
        const text = document.querySelector('#success-back span')!.firstChild!;
        const tops = [...text.textContent!].map((_, i) => {
          const range = document.createRange();
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          return Math.round(range.getBoundingClientRect().top);
        });
        return tops.flatMap((top, i) =>
          i && top !== tops[i - 1] && text.textContent![i - 1] !== ' '
            ? [text.textContent!.slice(0, i) + '|' + text.textContent!.slice(i)]
            : [],
        );
      });
      assert.deepEqual(split, [], locale);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
      // Running text is not hyphenated where its words fit.
      await page.click('#security');
      assert.deepEqual(
        await page.evaluate(() => [
          ...new Set(
            [...document.querySelectorAll('#security-modal .modal-body p')].map(
              (node) => getComputedStyle(node).hyphens,
            ),
          ),
        ]),
        ['manual'],
        locale,
      );
      await page.keyboard.press('Escape');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('on a phone, step 2 shows the phrase with its gaps right above the field, and only there', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 375, height: 667 } });
    try {
      const phrase = await current(page);
      await page.click('#practice');
      await page.click('#guided');
      await assertStage(page, 'gaps');
      const strip = () =>
        page.evaluate(() => {
          const line = document.getElementById('gap-line')!;
          const box = line.getBoundingClientRect();
          const caption = document.getElementById('gap-caption')!;
          const label = document.getElementById('attempt-label')!.getBoundingClientRect();
          const entry = document.querySelector('.entry')!.getBoundingClientRect();
          return {
            shown: line.checkVisibility(),
            words: [...line.querySelectorAll('strong')].map((node) => node.textContent),
            blanks: line.querySelectorAll('.slot').length,
            hidden: line.closest('[aria-hidden]')?.getAttribute('aria-hidden'),
            // Its own caption above it, then the field's label right above the field.
            caption: caption.checkVisibility() ? caption.textContent : '',
            above:
              caption.getBoundingClientRect().bottom <= box.top &&
              box.bottom <= label.top &&
              label.bottom <= entry.top &&
              entry.top - label.bottom <= 14,
            text: line.textContent,
          };
        });
      const places = await page.evaluate(() => ({
        words: [...document.querySelectorAll('#stops .scene strong')].map(
          (node) => node.textContent,
        ),
        blanks: document.querySelectorAll('#stops .scene .slot').length,
      }));
      let line = await strip();
      assert.deepEqual(
        {
          shown: line.shown,
          words: line.words,
          blanks: line.blanks,
          hidden: line.hidden,
          caption: line.caption,
          above: line.above,
        },
        {
          shown: true,
          words: places.words,
          blanks: places.blanks,
          hidden: 'true',
          caption: messages[locale].gapStrip,
          above: true,
        },
        locale,
      );
      // In typing order, with the separators between: filling each blank with
      // one word gives the phrase.
      const segments = await page.evaluate(() => {
        const copy = document.getElementById('gap-line')!.cloneNode(true) as HTMLElement;
        copy.querySelectorAll('.sr-only').forEach((node) => node.remove());
        copy.querySelectorAll('.slot').forEach((node) => node.replaceWith('\n'));
        return copy.textContent!.split('\n');
      });
      const pattern = segments
        .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^-]+');
      assert.match(phrase, new RegExp('^' + pattern + '$'), locale);
      // With the keyboard open the strip stays in view above the field.
      await page.setViewportSize({ width: 375, height: 380 });
      await page.focus('#attempt');
      const inView = await page.evaluate(() => {
        const box = document.getElementById('gap-line')!.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      });
      assert.ok(inView, `${locale}: the strip is out of view with the keyboard open`);
      await checkOverflow(page);
      // After a check, the gaps of the places to look at again are marked, and
      // only those.
      await page.fill('#attempt', 'zz' + phrase);
      await page.click('#check');
      await assertStage(page, 'gaps');
      const marked = () =>
        page.evaluate(() => ({
          strip: [...document.querySelectorAll<HTMLElement>('#gap-line .slot')].map(
            (node) => node.dataset.mark ?? '',
          ),
          places: [...document.querySelectorAll<HTMLElement>('#stops > li')].flatMap((place) =>
            [...place.querySelectorAll('.scene .slot')].map(() =>
              place.dataset.mark === 'missed' ? 'missed' : '',
            ),
          ),
        }));
      const marks = await marked();
      assert.ok(marks.strip.includes('missed'), locale);
      assert.deepEqual(marks.strip, marks.places, locale);
      await page.fill('#attempt', '');
      // Hide scenes hides it too.
      await page.click('#cues');
      line = await strip();
      assert.equal(line.shown, false);
      assert.equal(line.text, '');
      await page.click('#cues');
      assert.equal((await strip()).shown, true);
      // A wide screen has the places beside the field.
      await page.setViewportSize({ width: 1280, height: 800 });
      assert.equal((await strip()).shown, false);
      await page.setViewportSize({ width: 375, height: 667 });
      // Never from memory.
      await page.fill('#attempt', phrase);
      await page.click('#check');
      await assertStage(page, 'recall');
      line = await strip();
      assert.equal(line.shown, false);
      assert.equal(line.text, '');
      // Nothing of it is left after clearing.
      await page.goBack();
      await assertStage(page, 'gaps');
      assert.equal((await strip()).shown, true);
      await page.click('#clear-now');
      assert.equal((await strip()).text, '');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
  // Random symbols are chips, and the line still wraps inside the card.
  const { page, errors } = await visit({ size: { width: 320, height: 568 } });
  try {
    await page.selectOption('#separator', 'mixed');
    await page.click('#practice');
    await page.click('#guided');
    assert.equal(await page.locator('#gap-line').isVisible(), true);
    assert.ok((await page.locator('#gap-line .symbol').count()) >= 7);
    await checkOverflow(page);
    await page.click('#back');
    // With spaces between the words, each word and gap keeps its space.
    await page.selectOption('#separator', 'space');
    await page.click('#practice');
    await page.click('#guided');
    for (const width of [320, 375, 540]) {
      await page.setViewportSize({ width, height: 568 });
      const gaps = await gapLineSpacing(page);
      assert.ok(gaps.length >= 3, `${width} px: ${gaps.length} neighbours on a line`);
      assert.ok(Math.min(...gaps) >= 4, `${width} px: ${gaps.join(', ')}`);
    }
    await page.setViewportSize({ width: 320, height: 568 });
    await page.click('#back');
    // Groups of a password are already compact and right above the field.
    await page.click('#password');
    await page.click('#practice');
    await page.click('#guided');
    assert.equal(await page.locator('#gap-line').isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

// The space between neighbouring words and gaps on the same line of the
// gap strip, as rendered: the text can have the spaces while the layout
// drops them.
function gapLineSpacing(page: Page) {
  return page.evaluate(() => {
    const pieces = [...document.querySelectorAll('#gap-line :is(strong, .slot)')].map((node) =>
      node.getBoundingClientRect(),
    );
    return pieces.slice(1).flatMap((box, i) => {
      const before = pieces[i]!;
      return Math.abs(box.top - before.top) < 4 ? [Math.round(box.left - before.right)] : [];
    });
  });
}

test('in the gaps step a group sits beside its number, as a pair, in every language', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 1280, height: 900 } });
    try {
      await page.click('#password');
      await page.click('#practice');
      await page.click('#guided');
      const pairs = await page.locator('#stops > li').evaluateAll((items) =>
        items.map((item) => {
          const number = item.querySelector('.marker')!.getBoundingClientRect();
          const chip = item.querySelector('.slots')!.getBoundingClientRect();
          return [
            chip.left - number.right,
            Math.abs(chip.top + chip.bottom - number.top - number.bottom) / 2,
          ];
        }),
      );
      assert.ok(pairs.length >= 4);
      for (const [gap, offset] of pairs) {
        assert.ok(gap! >= 0 && gap! <= 16, `${locale}: ${gap}px between a number and its group`);
        assert.ok(offset! <= 3, `${locale}: a group sits ${offset}px off its number`);
      }
      await checkOverflow(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('the attempt has one focus ring around the field and its eye button, in the error colour after a miss', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const { page, errors } = await visit();
    try {
      if ((await page.getAttribute('html', 'data-theme')) !== theme) await page.click('#theme');
      await page.click('#practice');
      await page.click('#skip');
      await page.focus('#attempt');
      const rings = () =>
        page.evaluate(() => {
          const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
          return {
            entry: style('.entry').outlineStyle,
            color: style('.entry').outlineColor,
            input: style('#attempt').outlineStyle,
            error: style('#feedback').color,
            sheet: style('.sheet').backgroundColor,
          };
        });
      let ring = await rings();
      assert.equal(ring.entry, 'solid', theme);
      assert.equal(ring.input, 'none', theme);
      assert.ok(contrast(ring.color, ring.sheet) >= 3, theme);
      await page.fill('#attempt', 'wrong');
      await page.click('#check');
      ring = await rings();
      assert.equal(ring.entry, 'solid', theme);
      assert.equal(ring.color, ring.error, theme);
      assert.ok(contrast(ring.color, ring.sheet) >= 3, theme);
      // The eye button keeps its own ring; the field's goes.
      await page.focus('#show-input');
      ring = await rings();
      assert.equal(ring.entry, 'none', theme);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('copy is explicit and exact. Denial gives a manual fallback without reading the system clipboard', async () => {
  const { page, errors } = await visit({
    prepare: () => {
      let calls = 0;
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) => {
            calls++;
            const expected = (window as unknown as { expected?: string }).expected;
            const exact = value === (expected ?? document.getElementById('value')!.textContent);
            document.body.dataset.copyCheck = String(exact);
            if (calls === 2 || calls === 4) {
              throw new DOMException('Test refusal', 'NotAllowedError');
            }
          },
        },
      });
    },
  });
  try {
    await page.selectOption('#separator', 'space');
    assert.equal(await page.getAttribute('body', 'data-copy-check'), null);
    await page.click('#copy');
    assert.equal(await page.textContent('#copy span'), messages.en.copied);
    assert.equal(await page.getAttribute('body', 'data-copy-check'), 'true');
    await page.selectOption('#separator', 'mixed');
    assert.equal(await page.textContent('#copy span'), messages.en.copyPhrase);
    await page.click('#copy');
    assert.equal(await page.textContent('#copy-error'), messages.en.copyFailed);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'select-copy');
    await page.keyboard.press('Enter');
    assert.ok(
      await page.evaluate(() => {
        const field = document.getElementById('value');
        return (
          field === document.activeElement && getSelection()?.toString() === field!.textContent
        );
      }),
    );
    await page.click('#reveal');
    assert.equal(await page.textContent('#copy-error'), messages.en.copyHidden);
    assert.ok(await page.isHidden('#select-copy'));
    assert.equal(await page.evaluate(() => getSelection()?.toString().length), 0);
    // The success screen copies the same way, without showing what it copies.
    await page.click('#reveal');
    const value = await current(page);
    await page.evaluate((v) => ((window as unknown as { expected: string }).expected = v), value);
    await page.click('#practice');
    await page.click('#skip');
    await page.fill('#attempt', value);
    await page.click('#check');
    await assertStage(page, 'success');
    // Beside Copy, the result can be shown and hidden again. It starts hidden.
    assert.ok(!(await page.textContent('#app'))!.includes(value));
    assert.equal(await page.textContent('#success-reveal span'), messages.en.show);
    await page.click('#success-reveal');
    assert.equal(await page.textContent('#success-value'), value);
    assert.equal(await page.textContent('#success-reveal span'), messages.en.hide);
    assert.ok(await page.isHidden('#success-select'));
    await page.click('#success-reveal');
    assert.ok(!(await page.textContent('#app'))!.includes(value));
    assert.equal(await page.textContent('#success-copy span'), messages.en.copyPhrase);
    await page.click('#success-copy');
    assert.equal(await page.textContent('#success-copy span'), messages.en.copied);
    assert.equal(await page.getAttribute('body', 'data-copy-check'), 'true');
    assert.ok(!(await page.textContent('#app'))!.includes(value));
    await page.click('#success-copy');
    // Refused: it can be shown and selected right there, hidden until asked.
    assert.equal(await page.textContent('#success-copy-error'), messages.en.copyHidden);
    assert.ok(!(await page.textContent('#app'))!.includes(value));
    assert.ok(await page.isHidden('#success-select'));
    await page.click('#success-reveal');
    assert.equal(await page.textContent('#success-copy-error'), messages.en.copyFailed);
    assert.equal(await page.textContent('#success-value'), value);
    await page.click('#success-select');
    assert.ok(
      await page.evaluate(() => {
        const field = document.getElementById('success-value');
        return (
          field === document.activeElement && getSelection()?.toString() === field!.textContent
        );
      }),
    );
    // Copied while shown: a selection made meanwhile outlasts the button
    // turning back to Copy.
    await page.click('#success-copy');
    assert.equal(await page.textContent('#success-copy span'), messages.en.copied);
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('success-value')!);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await page.waitForFunction(
      (label) => document.querySelector('#success-copy span')!.textContent === label,
      messages.en.copyPhrase,
    );
    assert.equal(await page.evaluate(() => getSelection()?.toString()), value);
    // Away, it is hidden again. Done clears it with the rest.
    await hideTab(page);
    assert.ok(!(await page.textContent('#app'))!.includes(value));
    assert.ok(await page.isHidden('#success-select'));
    await page.click('#done');
    await assertStage(page, 'cleared');
    assert.equal(await page.textContent('#success-value'), '');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('guided typing, assisted trials, exact recall, repetition and clearing stay local', async () => {
  const { page, errors, requests } = await visit();
  try {
    await page.selectOption('#separator', 'mixed');
    // Six words never exceed the length warning's threshold, which would take precedence.
    await page.selectOption('#count', '6');
    assert.equal(
      await page.textContent('#policy-note'),
      messages.en.symbolsNote.replace('{word}', '11'),
    );
    await page.selectOption('#count', '8');
    const phrase = await current(page);
    await page.click('#practice');
    const original = await page.textContent('#scenes');
    assert.ok(
      (await page.locator('#scenes .scene strong').allTextContents()).join('') ===
        phrase.replace(/[^a-z]/g, ''),
    );
    // Each random symbol is a chip of its own, in typing order, in every step that shows scenes.
    const symbols = phrase.replace(/[a-z]/g, '');
    const chips = (where: string) =>
      page
        .locator(where + ' .symbol > [aria-hidden]')
        .allTextContents()
        .then((list) => list.join(''));
    assert.equal(symbols.length, 7);
    assert.equal(await chips('#scenes'), symbols);
    // Read in order, the lines are exactly what to type.
    const typed = await page.locator('#scenes .pattern > [dir]').evaluateAll((lines) =>
      lines
        .map((line) => {
          const copy = line.cloneNode(true) as HTMLElement;
          for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
          return copy.textContent;
        })
        .join(''),
    );
    assert.equal(typed, phrase);
    await page.click('#retell');
    assert.ok((await page.textContent('#scenes')) !== original);
    assert.ok((await current(page)) === phrase);
    await page.click('#reveal');
    assert.equal(await page.textContent('#scenes'), '');
    // Hidden on purpose: where the trail was, a button shows it again, and
    // both ways on stay open.
    assert.ok(await page.isHidden('#away'));
    assert.equal((await page.textContent('#study-show'))!.trim(), messages.en.showStudy);
    assert.ok(await page.isHidden('#study-note'));
    assert.ok(await page.isEnabled('#guided'));
    assert.ok(await page.isEnabled('#skip'));
    await page.click('#reveal');
    await page.click('#guided');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'attempt');
    assert.equal(await page.getAttribute('#attempt', 'type'), 'password');
    await page.keyboard.press('Enter');
    assert.equal(await page.textContent('#feedback'), messages.en.emptyInput);
    // Typing makes the request moot: its line closes and leaves no gap.
    await page.keyboard.type('x');
    assert.ok(await page.isHidden('#feedback'));
    await page.fill('#attempt', '');
    // Step 2 shows each place with one word left out, never the whole result.
    assert.ok(await page.isHidden('#result'));
    assert.equal(await page.locator('#stops .scene strong').count(), 4);
    assert.equal(await page.locator('#stops .scene .slot').count(), 4);
    assert.equal(await chips('#stops'), symbols);
    assert.ok(
      !(await page.evaluate((s) => document.documentElement.outerHTML.includes(s), phrase)),
    );
    await page.fill('#attempt', phrase.toUpperCase());
    await page.keyboard.press('Enter');
    assert.equal(
      await page.textContent('#feedback'),
      'Every word is right. Is Caps Lock on? Fix it and check again.',
    );
    // In this step the text stays to be fixed, with the caret at its end.
    assert.ok(
      await page
        .locator('#attempt')
        .evaluate(
          (input: HTMLInputElement) =>
            input.selectionStart === input.value.length &&
            input.selectionEnd === input.value.length,
        ),
    );
    await page.fill('#attempt', phrase);
    await page.keyboard.press('Enter');
    await assertStage(page, 'recall');
    assert.equal(await page.textContent('#feedback'), messages.en.correctGaps);
    assert.equal(await current(page), '');
    assert.equal(await page.inputValue('#attempt'), '');
    assert.equal(await page.textContent('#scenes'), '');
    assert.equal(await page.locator('#stops strong, #stops .scene, #stops .symbol').count(), 0);
    assert.ok(
      !(await page.evaluate((s) => document.documentElement.outerHTML.includes(s), phrase)),
    );
    // The trail says what a hint costs before any is chosen. Choosing one is the decision.
    const focused = () => page.evaluate(() => document.activeElement?.id);
    assert.equal(await page.textContent('#trail-note'), messages.en.trailNote);
    assert.ok(await page.isHidden('#round-note'));
    await page.locator('#stops > li:nth-child(2) button').focus();
    await page.keyboard.press('Enter');
    assert.equal(await focused(), 'attempt');
    assert.equal(await page.locator('#hint-body .scene .slot').count(), 2);
    // The scene rung already shows the place's symbols, each named for screen readers.
    assert.equal(await chips('#hint-body'), symbols[1]! + symbols[2]!);
    assert.equal(
      await page.locator('#hint-body .symbol .sr-only').first().textContent(),
      symbolName(symbols[1]!, 'en'),
    );
    // The trail note has said what a hint costs: the hint does not repeat it.
    assert.equal(await page.locator('#hint-note').count(), 0);
    assert.ok(await page.isHidden('#round-note'));
    await page.keyboard.press('Escape');
    assert.ok(await page.isHidden('#hint-panel'));
    assert.equal(await focused(), 'attempt');
    assert.ok(await page.isHidden('#round-note'));
    // Tapping a place while typing leaves the focus, and a phone's keyboard, in the field.
    await chooseStop(page, 1);
    assert.equal(await focused(), 'attempt');
    assert.equal(await page.locator('#hint-body .scene .slot').count(), 2);
    // The help stays counted through closing the hint, a language switch,
    // a hidden tab and edits, until a fresh round starts.
    await page.click('#hint-close');
    assert.equal(await page.textContent('#hint-body'), '');
    await page.selectOption('#locale', 'de');
    await page.selectOption('#locale', 'en');
    await hideTab(page);
    await page.fill('#attempt', 'something else');
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'recall');
    assert.equal(await page.textContent('#feedback'), messages.en.correctHint);
    assert.ok(await page.isHidden('#round-note'));
    // Pasted or dropped text is not recall, whichever event reports it.
    for (const kind of ['paste', 'drop', 'input']) {
      await page.locator('#attempt').evaluate(
        (input: HTMLInputElement, [value, kind]) => {
          input.value = value!;
          input.dispatchEvent(
            kind === 'paste'
              ? new ClipboardEvent('paste', { bubbles: true })
              : kind === 'drop'
                ? new DragEvent('drop', { bubbles: true })
                : new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }),
          );
        },
        [phrase, kind],
      );
      assert.equal(await page.textContent('#round-note'), messages.en.pasted);
      await page.click('#check');
      await assertStage(page, 'recall');
      assert.equal(await page.textContent('#feedback'), messages.en.correctPaste);
    }
    // After a check, the summary and marks stay until the next check. The
    // first edit dims them in place, says so to screen readers, and moves nothing.
    const words = phrase.split(/[^a-z]/);
    const slip = words.map((word, i) => (i === 5 ? word + 'q' : word));
    await page.fill('#attempt', slip.map((word, i) => (i ? symbols[i - 1] : '') + word).join(''));
    await page.click('#check');
    const said =
      '3 of 4 places are right. Take another look at the Cabin. ' + messages.en.typeAgain;
    assert.equal(await page.textContent('#feedback'), said);
    const layout = () =>
      page.evaluate(() =>
        ['trail-note', 'stops', 'attempt', 'feedback', 'check'].map((id) => {
          const { top, height } = document.getElementById(id)!.getBoundingClientRect();
          return [id, top, height];
        }),
      );
    const checked = await layout();
    assert.equal(await page.getAttribute('#attempt', 'aria-invalid'), 'true');
    assert.equal(
      await page.textContent('#stops li:nth-child(3) .status'),
      ', ' + messages.en.markWrong,
    );
    // The marker's badge and the label use the same sign.
    const sign = (where: string) =>
      page.getAttribute(`#stops li:nth-child(3) ${where} use`, 'href');
    assert.equal(await sign('.badge'), await sign('.status'));
    await page.press('#attempt', 'End');
    await page.press('#attempt', 'Backspace');
    assert.equal(await page.textContent('#feedback'), said);
    assert.ok(await page.locator('#feedback').evaluate((node) => node.matches('.stale')));
    assert.equal(await page.textContent('#trail-note'), messages.en.trailNote);
    assert.deepEqual(await layout(), checked);
    assert.equal(
      await page.textContent('#stops li:nth-child(3) .status'),
      ', ' + messages.en.lastCheckShort + ': ' + messages.en.markWrong,
    );
    assert.equal(await page.getAttribute('#attempt', 'aria-invalid'), 'false');
    await page.fill('#attempt', phrase + ' ');
    await page.click('#check');
    assert.equal(await page.getAttribute('#attempt', 'aria-invalid'), 'true');
    assert.equal(
      await page.textContent('#feedback'),
      'Every word is right. Remove the space at the start or end. ' + messages.en.typeAgain,
    );
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'success');
    assert.equal(await page.inputValue('#attempt'), '');
    const [reminder] = await Promise.all([page.waitForEvent('download'), page.click('#remind')]);
    assert.equal(reminder.suggestedFilename(), 'passtale-reminders.ics');
    const calendar = readFileSync(await reminder.path(), 'utf8');
    assert.equal(calendar.match(/BEGIN:VEVENT/g)?.length, 4);
    // Apart from identifiers and dates, the file is fixed text: nothing depends on the secret.
    const fixed = (ics: string) => ics.replace(/^(UID|DTSTAMP|DTSTART):.*$/gm, '$1');
    assert.equal(fixed(calendar), fixed(reminders(new Date(), 'en', () => '')));
    assert.equal(await page.textContent('#announcements'), messages.en.remindDone);
    // A page cannot tell whether the browser saved the file, so it does not say so.
    assert.doesNotMatch(messages.en.remindDone, /downloaded/i);
    assert.doesNotMatch(messages.de.remindDone, /heruntergeladen/i);
    // The download is confirmed on screen too, so nobody saves it twice.
    assert.equal(await page.textContent('#remind-done span'), messages.en.remindDone);
    assert.ok(await page.isVisible('#remind-done'));
    await reminder.delete();
    await page.click('#again');
    await assertStage(page, 'recall');
    assert.equal(await page.textContent('#heading'), messages.en.recall);
    await page.fill('#attempt', 'attempt');
    await page.click('#restudy');
    // Hiding the tab earlier masked the result, but Practice again is
    // permission to show it.
    assert.ok(
      !(await page.locator('#value').evaluate((node) => node.classList.contains('masked'))),
    );
    assert.ok((await current(page)) === phrase);
    assert.equal(await page.inputValue('#attempt'), '');
    await page.click('#security');
    await page.click('#clear');
    await assertStage(page, 'cleared');
    assert.equal(await current(page), '');
    assert.equal(await page.textContent('#scenes'), '');
    assert.equal(await page.inputValue('#attempt'), '');
    await page.click('#restart');
    await assertStage(page, 'generator');
    assert.ok((await current(page)) !== phrase);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.equal(page.url(), offlineUrl);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('a hosted download is byte-identical to the blank build and excludes the active session', async () => {
  const { page, requests, errors } = await visit({ origin: host });
  try {
    const phrase = await current(page);
    await page.click('#practice');
    await page.click('#offline');
    assert.ok(await page.isVisible('#download'));
    assert.equal(await page.locator('#offline-steps li:visible').count(), 2);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
    assert.equal(download.suggestedFilename(), `passtale-${site.version}.html`);
    assert.match(
      (await page.textContent('#offline-modal'))!,
      new RegExp(`passtale-${site.version}\\.html`),
    );
    const bytes = readFileSync(await download.path());
    assert.ok(bytes.equals(published));
    assert.ok(!bytes.includes(phrase));
    // The optional check points at the same release on GitHub, not at this host,
    // and following it sends no referrer. Nothing is fetched from there here.
    assert.equal(
      await page.getAttribute('#release', 'href'),
      `https://github.com/kldzj/passtale/releases/tag/v${site.version}`,
    );
    assert.equal(await page.getAttribute('#release', 'rel'), 'noopener noreferrer');
    // The link names one release, so a later deployment cannot change what it fetches.
    assert.deepEqual(requests, [host, host + releaseName(site.version)]);
    assert.deepEqual(errors, []);
    await download.delete();
  } finally {
    await page.close();
  }
});

test('insecure HTTP and failed cryptographic randomness fail closed', async () => {
  const { page } = await visit({ origin: 'http://passtale.invalid/' });
  try {
    await assertStage(page, 'unavailable');
    assert.equal(await page.textContent('#notice'), messages.en.insecure);
    assert.equal(await current(page), '');
    await page.click('#offline');
    assert.ok(await page.isHidden('#download'));
    assert.ok(await page.isHidden('#offline-steps'));
    assert.equal(await page.getAttribute('#download', 'href'), null);
  } finally {
    await page.close();
  }
  const offline = await visit({
    prepare: () => {
      const original = crypto.getRandomValues.bind(crypto);
      let calls = 0;
      Object.defineProperty(crypto, 'getRandomValues', {
        value: (array: Uint32Array) => {
          if (++calls > 8) throw new Error('randomness unavailable');
          return original(array);
        },
      });
    },
  });
  try {
    await assertStage(offline.page, 'generator');
    await offline.page.click('#regenerate');
    await assertStage(offline.page, 'unavailable');
    assert.equal(await current(offline.page), '');
    assert.ok(await offline.page.isHidden('#copy'));
    assert.ok(await offline.page.isHidden('#practice'));
    assert.deepEqual(offline.errors, []);
  } finally {
    await offline.page.close();
  }
});

test('a failed draw forgets both modes like Clear, and Forward brings nothing back', async () => {
  for (const first of ['phrase', 'password'] as const) {
    const { page, errors } = await visit();
    const randomness = (works: boolean) =>
      page.evaluate((works) => {
        if (works) Reflect.deleteProperty(crypto, 'getRandomValues');
        else {
          Object.defineProperty(crypto, 'getRandomValues', {
            configurable: true,
            value: () => {
              throw new Error('randomness unavailable');
            },
          });
        }
      }, works);
    try {
      if (first === 'password') await page.click('#password');
      const secret = await current(page);
      await page.click('#practice');
      await page.click('#skip');
      await page.fill('#attempt', secret.slice(0, 4));
      await page.click('#back');
      await assertStage(page, 'generator');
      // The other mode cannot draw a result: its first, or a new one.
      if (first === 'password') await page.click('#phrase');
      await randomness(false);
      await page.click(first === 'phrase' ? '#password' : '#regenerate');
      await assertStage(page, 'unavailable');
      assert.ok(await page.isHidden('#clear-now'));
      await randomness(true);
      // Forward to the step practised before: the page still says what happened.
      await page.evaluate(
        () =>
          new Promise<void>((done) => {
            addEventListener('popstate', () => done(), { once: true });
            history.go(1);
          }),
      );
      await assertStage(page, 'unavailable');
      assert.equal(await page.textContent('#notice'), messages.en.failed);
      // Nothing of the earlier result, its practice or its Undo comes back.
      await page.click('#restart');
      await page.click('#' + first);
      assert.notEqual(await current(page), secret);
      assert.equal((await page.textContent('#practice'))!.trim(), messages.en.practice);
      assert.ok(await page.isHidden('#undo'));
      assert.deepEqual(errors, [], first);
    } finally {
      await page.close();
    }
  }
});

test('character selection, exact grouped study, length guardrails and background privacy', async () => {
  const { page, errors } = await visit({ locale: 'de' });
  try {
    assert.equal(await page.inputValue('#dictionary'), 'de');
    assert.equal(await page.inputValue('#locale'), 'de');
    await page.click('#password');
    assert.equal(await page.textContent('#bits'), '155 Bit');
    await page.selectOption('#count', '16');
    for (const name of ['upper', 'lower', 'symbols']) {
      await page.click(`[data-group=${name}]`);
    }
    assert.equal(await page.inputValue('#count'), '20');
    assert.ok(await page.isDisabled('#decrement'));
    assert.equal(await page.textContent('#policy-note'), messages.de.minimum);
    const digits = await current(page);
    assert.ok(/^\d{20}$/.test(digits));
    // The note explains the floor only while the length sits on it.
    await page.click('#increment');
    assert.ok(await page.isHidden('#policy-note'));
    await page.click('#undo');
    assert.equal(await current(page), digits);
    assert.equal(await page.textContent('#policy-note'), messages.de.minimum);
    await page.click('[data-group=digits]');
    assert.equal(await page.textContent('#policy-note'), messages.de.oneRequired);
    assert.ok((await current(page)) === digits);
    await page.click('[data-group=symbols]');
    assert.ok(/\D/.test(await current(page)));
    await page.selectOption('#count', '64');
    const exact = await current(page);
    // The banner's heading says how to learn random characters, as its text does.
    assert.equal(await page.textContent('#practice-title'), messages.de.groupsTrail);
    await page.click('#practice');
    // Groups have no story to tell again.
    assert.ok(await page.isHidden('#retell'));
    assert.equal(await page.locator('#scenes li').count(), 16);
    assert.ok((await page.locator('#scenes li').allTextContents()).join('') === exact);
    await page.click('#skip');
    assert.equal(await page.locator('#stops > li').count(), 16);
    assert.match(
      (await page.textContent('#stops li:first-child button'))!,
      /^1Gruppe 1, 4 Zeichen/,
    );
    await page.fill('#attempt', exact);
    await page.click('#show-input');
    await chooseStop(page, 0);
    assert.equal(await page.textContent('#hint-body .slot span'), exact[0]);
    await hideTab(page);
    assert.ok(await page.isHidden('#hint-panel'));
    assert.equal(await page.textContent('#hint-body'), '');
    assert.equal(await page.getAttribute('#attempt', 'type'), 'password');
    await page.click('#check');
    await assertStage(page, 'recall');
    assert.equal(await page.textContent('#feedback'), messages.de.correctHint);
    await page.click('#back');
    assert.ok(await page.locator('#value').evaluate((node) => node.classList.contains('masked')));
    await page.click('#reveal');
    assert.ok((await current(page)) === exact);
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })),
    );
    await assertStage(page, 'cleared');
    assert.equal(await current(page), '');
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
    );
    await assertStage(page, 'cleared');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('a result that loads or waits in the background stays hidden and says why', async () => {
  // A tab opened in the background has never been seen. Mask before the first paint.
  const { page, errors } = await visit({
    prepare: () => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    },
  });
  try {
    const masked = () =>
      page.locator('#value').evaluate((node) => node.classList.contains('masked'));
    assert.ok(await masked());
    assert.equal(await page.textContent('#characters'), '');
    assert.equal(await current(page), '••••••••••••' + messages.en.hidden);
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      Reflect.deleteProperty(document, 'visibilityState');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    // Coming back never reveals it by itself, and the page says why it is hidden.
    assert.ok(await masked());
    assert.equal(await page.textContent('#away > span'), messages.en.away);
    await page.click('#away-show');
    assert.ok(!(await masked()));
    assert.ok(await page.isHidden('#away'));
    assert.match((await page.textContent('#characters'))!, /^\d+ characters$/);
    // In study, the hidden scenes leave no empty heading: a button where the
    // trail goes shows them, and both ways on stay open.
    await page.click('#practice');
    await hideTab(page);
    assert.ok(await page.isHidden('#away'));
    assert.ok(await page.isHidden('#story-heading'));
    assert.ok(await page.isHidden('#scenes'));
    assert.ok(await page.isEnabled('#guided'));
    assert.ok(await page.isEnabled('#skip'));
    await page.click('#study-show');
    assert.ok(await page.isVisible('#scenes'));
    assert.ok(await page.isVisible('#story-heading'));
    assert.ok(await page.isHidden('#study-show'));
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'reveal');
    // Hidden on purpose, the button is there again.
    await page.click('#reveal');
    assert.ok(await page.isVisible('#study-show'));
    // In the generator, hiding it on purpose needs no explanation.
    await page.click('#back');
    assert.ok(await page.isHidden('#away'));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('a hidden result says why only when that is true, and each step offers to show it', async () => {
  const { page, errors } = await visit();
  const notice = () => page.textContent('#away > span');
  const focused = () => page.evaluate(() => document.activeElement?.id);
  try {
    const phrase = await current(page);
    await page.click('#practice');
    await page.click('#skip');
    await page.fill('#attempt', phrase);
    await page.click('#check');
    await assertStage(page, 'success');
    await page.click('#success-back');
    assert.equal(await notice(), messages.en.practised);
    // A new result was never practised: it is only hidden.
    await page.click('#regenerate');
    assert.equal(await notice(), messages.en.hiddenNote);
    // Practice is permission to show it.
    await page.click('#practice');
    await assertStage(page, 'study');
    assert.ok(await page.isVisible('#scenes'));
    assert.ok(await page.isHidden('#away'));
    // Step 2 keeps its rule, and while hidden a line offers the scenes.
    await page.click('#guided');
    const rule = await page.textContent('#trail-rule');
    assert.ok(await page.isHidden('#cues-notice'));
    await page.click('#cues');
    assert.equal(await page.textContent('#cues-notice > span'), messages.en.cuesHidden);
    assert.equal(await page.textContent('#trail-rule'), rule);
    await page.click('#cues-show');
    assert.ok(await page.isHidden('#cues-notice'));
    assert.equal(await focused(), 'attempt');
    assert.ok(await page.locator('#stops .scene').first().isVisible());
    await hideTab(page);
    assert.equal(await page.textContent('#cues-notice > span'), messages.en.cuesAway);
    assert.equal(await page.textContent('#trail-rule'), rule);
    // A new password after coming back was not hidden while away.
    await page.click('#back');
    assert.equal(await notice(), messages.en.away);
    await page.click('#password');
    assert.equal(await notice(), messages.en.hiddenNote);
    // Continuing at a later step is permission to show as well.
    await page.click('#practice');
    await page.click('#skip');
    await page.click('#back');
    await page.click('#reveal');
    assert.equal(
      (await page.textContent('#practice-label'))!.trim(),
      messages.en.resume.replace('{step}', '3'),
    );
    await page.click('#practice');
    await assertStage(page, 'recall');
    await page.click('#restudy');
    assert.ok(await page.isVisible('#scenes'));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('keyboard focus, dialog escape and reduced motion', async () => {
  const { page, errors } = await visit();
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.keyboard.press('Tab');
    const activeId = () => page.evaluate(() => document.activeElement?.id);
    assert.equal(await activeId(), 'security');
    assert.equal(
      await page.locator('#security').evaluate((el) => getComputedStyle(el).outlineStyle),
      'solid',
    );
    await page.keyboard.press('Enter');
    assert.ok(await page.isVisible('#security-modal'));
    assert.ok(
      await page.locator('#security-modal .close').evaluate((el) => el === document.activeElement),
    );
    await page.keyboard.press('Escape');
    assert.equal(await activeId(), 'security');
    await page.keyboard.press('Tab');
    assert.equal(await activeId(), 'offline');
    await page.keyboard.press('Enter');
    assert.ok(await page.isVisible('#offline-modal'));
    assert.equal(
      await page.locator('#offline-modal').evaluate((el) => getComputedStyle(el).animationName),
      'none',
    );
    await page.keyboard.press('Escape');
    for (const id of [
      'source',
      'locale',
      'theme',
      'phrase',
      'password',
      'reveal',
      'strength',
      'decrement',
      'count',
      'increment',
      'separator',
      'dictionary',
      'strict',
      'regenerate',
      'copy',
      'practice',
    ]) {
      await page.keyboard.press('Tab');
      assert.equal(await activeId(), id);
    }
    await page.keyboard.press('Enter');
    await assertStage(page, 'study');
    assert.equal(await activeId(), 'heading');
    await page.keyboard.press('Tab');
    assert.equal(await activeId(), 'back');
    await page.keyboard.press('Enter');
    await assertStage(page, 'generator');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('a static fallback never plays animation without a working pause button', async () => {
  const page = await browser.newPage({ offline: true, javaScriptEnabled: false });
  try {
    await page.goto(offlineUrl);
    assert.ok(await page.isVisible('#fallback'));
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  } finally {
    await page.close();
  }
});

test('landscape motion can be paused, respects system changes and stops for typing', async () => {
  const { page, requests, errors } = await visit();
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const scene = page.locator('#landscape');
    const control = page.locator('#motion');
    const expectMotion = async (state: 'running' | 'paused') => {
      const states = await scene.evaluate(async (el) => {
        const animations = el.getAnimations({ subtree: true });
        await Promise.all(animations.map((animation) => animation.ready));
        return animations.map((animation) => animation.playState);
      });
      assert.ok(states.length > 0 && states.every((s) => s === state));
    };
    const phrase = await current(page);
    assert.equal(await scene.getAttribute('aria-hidden'), 'true');
    assert.equal(await scene.evaluate((el) => getComputedStyle(el).pointerEvents), 'none');
    await expectMotion('running');
    assert.ok(await page.isVisible('.near'));
    assert.ok(await page.isHidden('.stars'));
    await page.focus('#locale');
    await page.keyboard.press('Tab');
    assert.ok(await control.evaluate((el) => el === document.activeElement));
    await page.keyboard.press('Space');
    await expectMotion('paused');
    assert.equal(await control.getAttribute('aria-label'), messages.en.playMotion);

    await page.click('#theme');
    await page.selectOption('#locale', 'de');
    assert.ok(await page.isHidden('.near'));
    assert.ok(await page.isVisible('.star:first-child'));
    assert.equal(await control.getAttribute('aria-label'), messages.de.playMotion);
    await expectMotion('paused');
    await control.click();
    assert.equal(await control.getAttribute('aria-label'), messages.de.pauseMotion);
    await expectMotion('running');
    await page.click('#security');
    await expectMotion('paused');
    await page.keyboard.press('Escape');
    await expectMotion('running');
    await page.click('#practice');
    await page.click('#guided');
    await expectMotion('paused');
    await page.click('#back');
    await expectMotion('running');
    assert.ok((await current(page)) === phrase);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.ok(await control.isHidden());
    assert.equal(await scene.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expectMotion('running');
    await page.emulateMedia({ forcedColors: 'active' });
    assert.ok(await control.isHidden());
    assert.equal(await scene.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

// Check the rendered art. Measuring only the overlay boxes misses distorted
// background images. This sky crop stays in memory and never includes a result.
async function measureDisc(page: Page, night: boolean) {
  const { width, height } = page.viewportSize()!;
  const x = Math.floor(width * 0.76);
  const clip = { x, y: 54, width: width - x, height: Math.min(460, Math.floor(height * 0.37)) };
  const crop = await page.screenshot({ clip });
  return page.evaluate(
    async ({ data, night }) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const canvas = document.createElement('canvas');
      const w = (canvas.width = image.width);
      const h = (canvas.height = image.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, w, h).data;
      const columns = new Uint16Array(w);
      const rows = new Uint16Array(h);
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i]!;
        const g = pixels[i + 1]!;
        const b = pixels[i + 2]!;
        if (night ? r > 225 && g > 190 && r - b > 13 : r > 230 && g > 145 && r - b > 68) {
          columns[(i / 4) % w]!++;
          rows[Math.floor(i / 4 / w)]!++;
        }
      }
      // Ignore isolated stars. Thin clouds can interrupt the middle of the sun.
      const extent = (values: Uint16Array) => {
        const edge = (n: number) => n > 5;
        const start = values.findIndex(edge);
        return start < 0 ? 0 : values.length - start - values.reverse().findIndex(edge);
      };
      return [extent(columns), extent(rows)] as const;
    },
    { data: crop.toString('base64'), night },
  );
}

test('the sun and moon stay round in split windows, on phones and on wide screens', async () => {
  const { page, errors } = await visit();
  try {
    await page.click('#reveal');
    await page.click('#motion');
    for (const night of [false, true]) {
      if (night) await page.click('#theme');
      for (const [width, height, pageHeight] of [
        [320, 730],
        [375, 812],
        [940, 950],
        [1000, 768],
        [1100, 900],
        [1240, 1310],
        // A long exercise can extend well below a landscape viewport.
        [1280, 850, 1280],
        [1660, 1320],
        [1920, 900],
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.locator('#app').evaluate(
          (el, minimum) => {
            el.style.minHeight = minimum;
          },
          pageHeight ? pageHeight + 'px' : '',
        );
        const [w, h] = await measureDisc(page, night);
        assert.ok(
          w > 25 && Math.abs(w - h) <= 3,
          `${width}×${height} ${night ? 'moon' : 'sun'} rendered at ${w}×${h}`,
        );
        assert.ok(
          await page.evaluate(() => {
            // The header keeps one row. On phones the motion toggle sits under the page.
            const brand = document.getElementsByClassName('brand')[0]!.getBoundingClientRect();
            const control = document.getElementById('theme')!.getBoundingClientRect();
            return brand.top < control.bottom && control.top < brand.bottom;
          }),
        );
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('on phones, Security and Offline are named in words on one row, and motion moves under the page', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 375, height: 812 } });
    try {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      for (const width of [320, 351, 360, 371, 375, 414, 570, 760]) {
        await page.setViewportSize({ width, height: 812 });
        const header = await page.evaluate(() => {
          const box = (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect();
          const words = (selector: string) => {
            const range = document.createRange();
            range.selectNodeContents(document.querySelector(selector)!);
            return range.getBoundingClientRect();
          };
          const shown = (selector: string) =>
            (document.querySelector(selector) as HTMLElement).innerText.trim();
          return {
            security: shown('#security'),
            offline: shown('#offline'),
            rows: new Set(
              ['.brand', '#security', '#offline', '.locale', '#theme'].map((selector) =>
                Math.round(box(selector).top + box(selector).height / 2),
              ),
            ).size,
            // Clear space between the name and the first control.
            clear: words('#security').left - words('.brand').right >= 10,
            // The theme toggle and Clear this page are comfortable to tap, and
            // nothing covers them.
            targets: ['#theme', '#clear-now'].every((selector) => {
              const node = document.querySelector(selector)!;
              node.scrollIntoView({ block: 'center', behavior: 'instant' });
              const { left, top, width, height } = box(selector);
              const middle = document.elementFromPoint(left + width / 2, top + height / 2);
              scrollTo({ top: 0, behavior: 'instant' });
              return width >= 44 && height >= 44 && node.contains(middle);
            }),
            // The logo and the name on one line, side by side.
            wordmark: (() => {
              const brand = document.querySelector('.brand')!;
              const logo = brand.querySelector('svg')!.getBoundingClientRect();
              const name = [...brand.childNodes].find((node) => node.textContent!.trim())!;
              const range = document.createRange();
              range.selectNodeContents(name);
              const text = range.getBoundingClientRect();
              const middle = (box: DOMRect) => (box.top + box.bottom) / 2;
              return (
                range.getClientRects().length === 1 &&
                text.left >= logo.right &&
                Math.abs(middle(text) - middle(logo)) <= 4
              );
            })(),
          };
        });
        assert.deepEqual(
          header,
          {
            security: messages[locale].security,
            offline: messages[locale].offlineShort,
            rows: 1,
            clear: true,
            targets: true,
            wordmark: true,
          },
          `${locale} at ${width} px`,
        );
        assert.ok(await page.isHidden('#motion'));
        assert.ok(await page.isVisible('#motion-end'));
        await checkOverflow(page);
      }
      // The moved toggle works the same and says what it does.
      assert.equal(await page.textContent('#motion-end span'), messages[locale].pauseMotion);
      await page.click('#motion-end');
      assert.ok(await page.locator('#landscape').evaluate((node) => node.matches('.paused')));
      assert.equal(await page.textContent('#motion-end span'), messages[locale].playMotion);
      await page.click('#motion-end');
      await page.setViewportSize({ width: 1280, height: 800 });
      assert.ok(await page.isVisible('#motion'));
      assert.ok(await page.isHidden('#motion-end'));
      assert.equal(
        await page.evaluate(() =>
          (document.querySelector('#offline') as HTMLElement).innerText.trim(),
        ),
        messages[locale].offline,
      );
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 375, height: 812 });
      assert.ok(await page.isHidden('#motion-end'));
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('on a short phone the hero is compact and Practice has the same weight as Copy', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 375, height: 667 } });
    try {
      for (const theme of ['light', 'dark'] as const) {
        if ((await page.getAttribute('html', 'data-theme')) !== theme) await page.click('#theme');
        const look = await page.evaluate(() => {
          const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
          return {
            practice: [style('#practice').backgroundColor, style('#practice').color],
            copy: [style('#copy').backgroundColor, style('#copy').color],
            sheet: Math.round(document.querySelector('.sheet')!.getBoundingClientRect().top),
          };
        });
        assert.deepEqual(look.practice, look.copy, `${locale} ${theme}`);
        assert.ok(look.sheet <= 186, `${locale}: the card starts at ${look.sheet}px`);
      }
      // The full hero returns on a taller phone.
      await page.setViewportSize({ width: 375, height: 812 });
      const top = await page.evaluate(
        () => document.querySelector('.sheet')!.getBoundingClientRect().top,
      );
      assert.ok(top > 190, `${locale}: the card starts at ${top}px at 812`);
      await checkOverflow(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('on a short phone the result and Copy come into view under the full hero', async () => {
  for (const locale of locales) {
    for (const [width, height] of [
      [375, 667],
      [390, 664],
      [360, 640],
    ] as const) {
      const { page, errors } = await visit({ locale, seed: 7, size: { width, height } });
      try {
        const at = `${locale} ${width}×${height}`;
        const layout = await page.evaluate(() => {
          const box = (id: string) => document.getElementById(id)!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(document.querySelector('h1')!);
          return {
            result: box('result').bottom,
            copy: box('copy').top,
            subtitle: box('subtitle').height,
            headline: new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size,
          };
        });
        assert.ok(layout.result <= height, `${at}: the result ends at ${layout.result}px`);
        // At least the top of Copy shows, so the action is found without scrolling.
        assert.ok(layout.copy < height - 8, `${at}: Copy starts at ${layout.copy}px`);
        // The hero stays whole, so the card leaves the sun or moon beside it.
        assert.ok(layout.subtitle > 30, `${at}: the subtitle is hidden`);
        assert.ok(layout.headline <= 2, `${at}: the headline takes ${layout.headline} lines`);
        // The checkbox keeps clear of the focus ring around the selects, which
        // reaches 6px below them.
        const checkbox = await page.evaluate(
          () =>
            document.getElementById('strict')!.getBoundingClientRect().top -
            document.getElementById('separator')!.getBoundingClientRect().bottom,
        );
        assert.ok(checkbox >= 8, `${at}: the checkbox is ${checkbox}px under the selects`);
        if (noted(locale)) {
          // The spelling note stays clear of the focus ring around the selects: the
          // ring reaches 6px below a select, and the letters start about 3px
          // into the note's line.
          const clearance = await page.evaluate(() => {
            const select = document.getElementById('separator')!.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(document.getElementById('dictionary-note')!);
            return range.getClientRects()[0]!.top - select.bottom;
          });
          assert.ok(
            clearance >= 3.5,
            `${at}: the spelling note is ${clearance}px under the selects`,
          );
        }
        await checkOverflow(page);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
  }
});

test('on phones Practice is in view at 375 × 812, and no button breaks its words', async () => {
  // Any button with a label that runs over more than one line.
  const wrapped = (page: Page) =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('button, a.button'))
        .filter((node) => node.offsetParent && !node.closest('#stops'))
        .filter((node) => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.textContent!.trim() || text.parentElement!.closest('.sr-only')) continue;
            const range = document.createRange();
            range.selectNodeContents(text);
            const lines = new Set<number>();
            for (const rect of range.getClientRects()) {
              if (rect.width > 1) lines.add(Math.round(rect.bottom / 6));
            }
            if (lines.size > 1) return true;
          }
          return false;
        })
        .map((node) => node.id || node.className),
    );
  for (const locale of locales) {
    for (const width of [375, 320]) {
      const { page, errors } = await visit({ locale, seed: 7, size: { width, height: 812 } });
      try {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        if (width === 375) {
          const bottom = await page.evaluate(
            () => document.getElementById('practice')!.getBoundingClientRect().bottom,
          );
          assert.ok(bottom <= 812, `${locale}: Practice ends at ${bottom}px`);
          // The banner's heading reads on one line.
          const lines = await page.evaluate(() => {
            const range = document.createRange();
            range.selectNodeContents(document.getElementById('practice-title')!);
            return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
          });
          assert.equal(lines, 1, `${locale}: the practice heading wraps`);
        }
        const phrase = await current(page);
        assert.deepEqual(await wrapped(page), [], `${locale} ${width} generator`);
        await page.click('#practice');
        assert.deepEqual(await wrapped(page), [], `${locale} ${width} study`);
        await page.click('#skip');
        await page.fill('#attempt', phrase + 'x');
        await page.click('#check');
        await chooseStop(page, 1);
        assert.deepEqual(await wrapped(page), [], `${locale} ${width} recall`);
        await page.fill('#attempt', phrase);
        await page.click('#check');
        await page.fill('#attempt', phrase);
        await page.click('#check');
        await assertStage(page, 'success');
        assert.deepEqual(await wrapped(page), [], `${locale} ${width} success`);
        await page.click('#success-back');
        await page.click('#password');
        await page.click('#reveal');
        await page.click('#practice');
        await page.click('#guided');
        assert.deepEqual(await wrapped(page), [], `${locale} ${width} password gaps`);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
  }
});

test('small screens, landscape, long German phrases, both themes, and enlarged text fit', async () => {
  const { page, errors } = await visit({
    locale: 'de',
  });
  try {
    // Exercise the longest German word without tailoring the generator to the viewport.
    const words = loadDictionaries().de!;
    const longest = words.indexOf(words.reduce((a, b) => (a.length > b.length ? a : b)));
    await page.evaluate((index) => {
      Object.defineProperty(crypto, 'getRandomValues', {
        configurable: true,
        value: (a: Uint32Array) => a.fill(index),
      });
    }, longest);
    // More words keep the words already there, so draw all twelve again.
    await page.selectOption('#count', '12');
    await page.click('#regenerate');
    assert.ok((await current(page)).length > 100);
    assert.equal(await page.textContent('#policy-note'), messages.de.lengthWarning);
    await page.click('#reveal');
    assert.equal(await page.textContent('#characters'), '');
    assert.equal(await page.textContent('#policy-note'), '');
    await page.click('#reveal');
    assert.equal(await page.textContent('#policy-note'), messages.de.lengthWarning);
    await page.selectOption('#separator', 'mixed');
    await page.evaluate(() => Reflect.deleteProperty(crypto, 'getRandomValues'));
    for (const [width, height] of [
      [320, 650],
      [375, 812],
      [430, 932],
      [667, 375],
      [844, 390],
      [768, 1024],
      [1024, 768],
      [1280, 720],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await checkOverflow(page);
      await page.click('#theme');
      await checkOverflow(page);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.click('#offline');
    await page.click('details summary');
    await checkOverflow(page);
    await page.keyboard.press('Escape');
    await page.click('#practice');
    await checkOverflow(page);
    await page.click('#guided');
    await checkOverflow(page);
    await page.setViewportSize({ width: 812, height: 205 });
    await page.waitForFunction(() => {
      const field = document.getElementById('attempt')!;
      const r = field.getBoundingClientRect();
      return field === document.activeElement && r.top >= 0 && r.bottom <= innerHeight;
    });
    await page.keyboard.type('incorrect');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const input = document.getElementById('attempt')!.getBoundingClientRect();
      const error = document.getElementById('feedback')!.getBoundingClientRect();
      return input.top >= 0 && error.height > 0 && error.bottom <= innerHeight;
    });
    await checkOverflow(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.click('#back');
    await page.click('#password');
    await page.selectOption('#count', '64');
    await checkOverflow(page);
    await page.click('#practice');
    await checkOverflow(page);
    await page.click('#skip');
    await checkOverflow(page);
    await page.click('#back');
    await page.click('#phrase');
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
      '32px',
    );
    await checkOverflow(page);
    // Icons beside words grow with the text.
    const icon = await page.evaluate(
      () => document.querySelector('#copy .icon')!.getBoundingClientRect().width,
    );
    assert.ok(icon >= 30, `the Copy icon is ${icon}px wide at 200%`);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('with 200% text the icons grow, and the capitals note stays on its own line under its label', async () => {
  const { page, errors } = await visit({ size: { width: 1280, height: 900 } });
  try {
    const measure = () =>
      page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        // The middle of the first line of text in an element.
        const line = (selector: string) => {
          const range = document.createRange();
          range.selectNodeContents(document.querySelector(selector)!);
          const first = range.getClientRects()[0]!;
          return first.top + first.height / 2;
        };
        const check = box('#strict');
        return {
          stepper: box('#increment .icon').width,
          signal: box('.signal').height,
          label: line('#strict-field label'),
          note: line('#strict-note'),
          check: check.top + check.height / 2,
        };
      });
    const zoom = (size: string) =>
      page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, size);
    const normal = await measure();
    await zoom('200%');
    const large = await measure();
    assert.ok(
      large.stepper >= normal.stepper * 1.4,
      `stepper icon ${normal.stepper} → ${large.stepper}`,
    );
    assert.ok(
      large.signal >= normal.signal * 1.8,
      `strength bars ${normal.signal} → ${large.signal}`,
    );
    // The box sits level with the label's first line, at both sizes, and the
    // note starts on a line of its own under the label.
    for (const { label, note, check } of [normal, large]) {
      assert.ok(Math.abs(check - label) <= 3, `box ${check}, label ${label}`);
      assert.ok(note > label + 10, `note ${note}, label ${label}`);
    }
    // The place markers grow too.
    const marker = () =>
      page.evaluate(() => document.querySelector('#scenes .marker')!.getBoundingClientRect().width);
    await zoom('');
    await page.click('#practice');
    const study = await marker();
    await zoom('200%');
    const grown = await marker();
    assert.ok(grown >= study * 1.8, `place marker ${study} → ${grown}`);
    await checkOverflow(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('the capitals note sits under its label, never squeezed, either side of 570 px', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 1280, height: 900 } });
    try {
      for (const text of ['', '200%']) {
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size;
        }, text);
        for (const width of [560, 570, 571, 600, 640, 760, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          const note = await page.evaluate(() => {
            const range = document.createRange();
            range.selectNodeContents(document.getElementById('strict-note')!);
            const lines = new Set([...range.getClientRects()].map((box) => Math.round(box.top)));
            const label = document.querySelector('#strict-field label')!.getBoundingClientRect();
            const box = document.getElementById('strict-note')!.getBoundingClientRect();
            return {
              lines: lines.size,
              aligned: Math.abs(box.left - label.left) <= 1,
              below: box.top >= label.bottom - 1,
            };
          });
          const at = `${locale} ${width} px ${text || '100%'}`;
          assert.ok(note.lines <= 5, `${at}: ${note.lines} lines`);
          assert.ok(note.aligned && note.below, `${at}: the note is not right under its label`);
        }
      }
      await checkOverflow(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('the source code is one tap away: GitHub in the header, and beside Clear on phones', async () => {
  for (const locale of locales) {
    const { page, errors, requests } = await visit({ locale, size: { width: 1280, height: 860 } });
    try {
      assert.ok(await page.isVisible('#source'));
      assert.ok(await page.isHidden('#source-end'));
      for (const id of ['#source', '#source-end']) {
        assert.equal(await page.getAttribute(id, 'href'), 'https://github.com/kldzj/passtale');
        // A new tab, so the page and its password stay where they are.
        assert.equal(await page.getAttribute(id, 'target'), '_blank');
        assert.deepEqual((await page.getAttribute(id, 'rel'))!.split(' ').sort(), [
          'noopener',
          'noreferrer',
        ]);
      }
      assert.equal((await page.textContent('#source'))!.trim(), 'GitHub');
      assert.equal(await page.getAttribute('#source', 'aria-label'), messages[locale].sourceCode);
      // A narrow tablet keeps the header on one row, the link included.
      for (const width of [761, 768, 800, 830, 831]) {
        await page.setViewportSize({ width, height: 1024 });
        assert.ok(await page.isVisible('#source'));
        const oneRow = await page.evaluate(() => {
          const brand = document.getElementsByClassName('brand')[0]!.getBoundingClientRect();
          const control = document.getElementById('theme')!.getBoundingClientRect();
          return brand.top < control.bottom && control.top < brand.bottom;
        });
        assert.ok(oneRow, `${locale} ${width} px: the header takes two rows`);
      }
      // The phone header has no room: the link joins the privacy note, beside
      // the promise it lets anyone check.
      await page.setViewportSize({ width: 375, height: 812 });
      assert.ok(await page.isHidden('#source'));
      assert.ok(await page.isVisible('#source-end'));
      assert.ok(await page.$eval('#source-end', (link) => !!link.closest('#privacy')));
      // The same name as in the header, so it fits beside Clear in either language.
      assert.equal((await page.textContent('#source-end'))!.trim(), 'GitHub');
      assert.equal(
        await page.getAttribute('#source-end', 'aria-label'),
        messages[locale].sourceCode,
      );
      // Clear and GitHub share one row under the note, and the lock leads its
      // first line.
      const row = await page.evaluate(() => {
        const box = (id: string) => document.getElementById(id)!.getBoundingClientRect();
        const lock = document.querySelector('#privacy .icon')!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(document.querySelector('#privacy p span')!);
        const first = range.getClientRects()[0]!;
        return {
          shared: Math.abs(box('clear-now').top - box('source-end').top) < 2,
          leads: lock.right <= first.left + 1 && lock.right > first.left - 14,
          level: lock.top < first.bottom && first.top < lock.bottom,
        };
      });
      assert.deepEqual(row, { shared: true, leads: true, level: true }, locale);
      // Wherever the header drops it, the note carries it: a landscape phone too.
      for (const width of [571, 667, 760]) {
        await page.setViewportSize({ width, height: 375 });
        assert.ok(await page.isHidden('#source'), `${locale} ${width} px`);
        assert.ok(await page.isVisible('#source-end'), `${locale} ${width} px`);
      }
      // With text at 200% the two wrap onto rows of their own, and neither
      // touch area covers the other.
      await page.setViewportSize({ width: 375, height: 812 });
      await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
      const stacked = await page.evaluate(() => {
        const clear = document.getElementById('clear-now')!.getBoundingClientRect();
        const link = document.getElementById('source-end')!.getBoundingClientRect();
        return { apart: clear.bottom <= link.top + 0.5, tall: Math.min(clear.height, link.height) };
      });
      assert.ok(stacked.apart, `${locale}: Clear and GitHub overlap at 200%`);
      assert.ok(stacked.tall >= 44, `${locale}: a touch area is ${stacked.tall}px tall`);
      await page.evaluate(() => (document.documentElement.style.fontSize = ''));
      await checkOverflow(page);
      // A cleared page has nothing to promise or clear, but keeps the link.
      await page.click('#clear-now');
      await page.waitForSelector('#empty', { state: 'visible' });
      assert.ok(await page.isVisible('#source-end'));
      assert.ok(await page.isHidden('#privacy p'));
      assert.ok(await page.isHidden('#clear-now'));
      // On a laptop the header has it, so the empty note goes entirely.
      await page.setViewportSize({ width: 1280, height: 860 });
      assert.ok(await page.isHidden('#privacy'));
      assert.ok(await page.isVisible('#source'));
      assert.deepEqual(requests, []);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('a dialog taller than the screen shows that more lies below, until its end', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 375, height: 812 } });
    try {
      const state = () =>
        page.evaluate(() => {
          const modal = document.getElementById('security-modal')!;
          const edge = getComputedStyle(modal.querySelector('.modal-body')!, '::after');
          return { more: modal.hasAttribute('data-more'), divider: edge.boxShadow !== 'none' };
        });
      await page.click('#security');
      assert.deepEqual(await state(), { more: true, divider: true }, `${locale}: at the top`);
      // Opaque, the strip takes the taps meant for what it hides, and in forced
      // colors it keeps its line.
      const strip = () =>
        page.evaluate(() => {
          const edge = getComputedStyle(
            document.querySelector('#security-modal .modal-body')!,
            '::after',
          );
          return { taps: edge.pointerEvents, line: edge.borderTopWidth };
        });
      assert.equal((await strip()).taps, 'auto');
      await page.emulateMedia({ forcedColors: 'active' });
      assert.equal((await strip()).line, '1px');
      await page.emulateMedia({ forcedColors: 'none' });
      await page.evaluate(() => {
        const modal = document.getElementById('security-modal')!;
        modal.scrollTop = modal.scrollHeight;
      });
      await page.waitForFunction(
        () => !document.getElementById('security-modal')!.hasAttribute('data-more'),
      );
      assert.deepEqual(await state(), { more: false, divider: false }, `${locale}: at the end`);
      await page.evaluate(() => {
        document.getElementById('security-modal')!.scrollTop = 0;
      });
      await page.waitForFunction(() =>
        document.getElementById('security-modal')!.hasAttribute('data-more'),
      );
      // Where it all fits, there is nothing below.
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.waitForFunction(
        () => !document.getElementById('security-modal')!.hasAttribute('data-more'),
      );
      await page.keyboard.press('Escape');
      assert.equal(await page.getAttribute('#security-modal', 'data-more'), null);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('every list of choices is readable when it opens, in both themes', async () => {
  const { page, errors } = await visit();
  try {
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await page.click('#theme');
      // Colors fade between themes. Read them once they have settled.
      await page.waitForFunction(
        () => !document.getAnimations().some((animation) => animation instanceof CSSTransition),
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.theme ?? 'light'),
        theme,
      );
      // The system draws the open list from the colors of the options, or of
      // their select. A transparent background leaves it to the system, and
      // the page's text color may then be unreadable on it.
      const worst = await page.evaluate(() => {
        const rgba = (color: string) => color.match(/[\d.]+/g)!.map(Number);
        const luminance = ([r, g, b]: number[]) =>
          [r!, g!, b!]
            .map((v) => v / 255)
            .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
        return [...document.querySelectorAll('select option')].map((option) => {
          const own = getComputedStyle(option);
          const list = getComputedStyle(option.closest('select')!);
          const background = [own.backgroundColor, list.backgroundColor]
            .map(rgba)
            .find((color) => (color[3] ?? 1) > 0);
          if (!background) return { id: option.closest('select')!.id, ratio: 0 };
          const [a, b] = [luminance(rgba(own.color)), luminance(background)].sort((x, y) => y - x);
          return { id: option.closest('select')!.id, ratio: (a! + 0.05) / (b! + 0.05) };
        });
      });
      for (const { id, ratio } of worst) assert.ok(ratio >= 4.5, `${theme} #${id}: ${ratio}`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('How secure is it? fits on a laptop screen in two columns, and on a phone its fade never hides the end', async () => {
  for (const locale of locales) {
    const { page, errors } = await visit({ locale, size: { width: 1280, height: 860 } });
    try {
      // The longest explanation: mixed symbols, capitals and a digit.
      await page.selectOption('#separator', 'mixed');
      await page.check('#strict');
      for (const [width, height] of [
        [1280, 860],
        [1440, 900],
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.click('#security');
        const fit = await page.evaluate(() => {
          const dialog = document.getElementById('security-modal')!;
          return {
            over: dialog.scrollHeight - dialog.clientHeight,
            columns: getComputedStyle(dialog.querySelector('.topics')!).gridTemplateColumns.split(
              ' ',
            ).length,
          };
        });
        assert.ok(fit.over <= 1, `${locale} ${width}×${height}: scrolls by ${fit.over}px`);
        assert.equal(fit.columns, 2, `${locale} ${width}×${height}`);
        await page.keyboard.press('Escape');
      }
      // A phone scrolls it, in one column. The text fades at the bottom edge
      // while there is more to read; at the end the fade rests under the last line.
      await page.setViewportSize({ width: 375, height: 812 });
      await page.click('#security');
      const phone = await page.evaluate(async () => {
        const dialog = document.getElementById('security-modal')!;
        const fade = getComputedStyle(dialog.querySelector('.modal-body')!, '::after');
        const layout = getComputedStyle(dialog.querySelector('.topics')!).display;
        dialog.scrollTop = dialog.scrollHeight;
        await new Promise(requestAnimationFrame);
        const last = dialog.querySelector('.topics section:last-child p')!.getBoundingClientRect();
        const edge =
          dialog.getBoundingClientRect().bottom -
          parseFloat(getComputedStyle(dialog).borderBottomWidth);
        return {
          scrolls: dialog.scrollHeight > dialog.clientHeight,
          layout,
          position: fade.position,
          fade: parseFloat(fade.height),
          gap: edge - last.bottom,
        };
      });
      assert.ok(phone.scrolls, locale);
      assert.equal(phone.layout, 'block');
      assert.equal(phone.position, 'sticky');
      assert.ok(phone.fade >= 12, `fade ${phone.fade}`);
      assert.ok(
        phone.gap >= phone.fade - 1,
        `${locale}: the fade covers the last line (${phone.gap}px)`,
      );
      await page.keyboard.press('Escape');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

async function assertAccessible(page: Page) {
  const failures = await page.evaluate(async () => {
    const { violations } = await window.axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
      },
      resultTypes: ['violations'],
    });
    return violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target) }));
  });
  assert.deepEqual(failures, []);
}

test('axe checks the generator, dialogs, study and recall in both themes', async () => {
  const { page, errors } = await visit();
  try {
    await page.evaluate(axe.source);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await assertAccessible(page);
    await page.click('#security');
    await assertAccessible(page);
    await page.keyboard.press('Escape');
    await page.click('#offline');
    await page.click('details summary');
    await assertAccessible(page);
    await page.keyboard.press('Escape');
    await page.click('#practice');
    await assertAccessible(page);
    await page.click('#guided');
    await assertAccessible(page);
    await page.fill('#attempt', 'not it');
    await page.click('#check');
    await assertAccessible(page);
    await page.click('#restudy');
    await page.click('#skip');
    await page.fill('#attempt', 'still not it');
    await page.click('#check');
    await chooseStop(page, 1);
    await assertAccessible(page);
    await page.click('#hint-more');
    await page.type('#attempt', 'x');
    await assertAccessible(page);
    await page.click('#back');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.click('#theme');
    await page.selectOption('#locale', 'de');
    await page.click('#password');
    await assertAccessible(page);
    // The security dialog as a phone shows it, with its fade, in the dark theme.
    await page.click('#security');
    await assertAccessible(page);
    await page.keyboard.press('Escape');
    await page.click('#practice');
    await assertAccessible(page);
    await page.click('#skip');
    await page.click('#check');
    await assertAccessible(page);
    await page.fill('#attempt', 'nicht richtig');
    await page.click('#check');
    await chooseStop(page, 2);
    await assertAccessible(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

// Everything a screen reader could say without being asked, from before the
// app starts: every text that enters or leaves a live region, the title or
// the focused control, with old values, so a change undone in the same task
// is caught too; a live region added or removed with what holds it, and the
// name its attributes give it; an element added or removed that names or
// describes the focused control; every old and new accessible name and
// description, with the text that a reference to another element points at;
// the focused control's name and description, resolved again after every
// change; and on each focus, the focused element and the groups and lists
// around it.
function recordSpeech() {
  const said: string[] = [];
  Object.defineProperty(window, 'said', { value: said });
  const live =
    '[aria-live], [role=status], [role=alert], [role=log], [role=timer], [role=marquee], title';
  const element = (node: Node | null) => (node instanceof Element ? node : node?.parentElement);
  const elements = (ids: string | null) =>
    (ids ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .flatMap((id) => document.getElementById(id) ?? []);
  const texts = (ids: string | null) => elements(ids).map((node) => node.textContent ?? '');
  // The focused control and what names and describes it from elsewhere: its
  // labels, and whatever aria-labelledby and aria-describedby point to.
  const heard = () => {
    const node = document.activeElement;
    if (!node || node === document.body) return [];
    const labels = node instanceof HTMLInputElement ? [...(node.labels ?? [])] : [];
    return [
      node,
      ...labels,
      ...elements(node.getAttribute('aria-labelledby')),
      ...elements(node.getAttribute('aria-describedby')),
    ];
  };
  const spoken = (node: Node) =>
    !!element(node)?.closest(live) || heard().some((each) => each.contains(node));
  const describe = (node: Element) => {
    const parts = [
      node.getAttribute('aria-label'),
      node.getAttribute('title'),
      ...texts(node.getAttribute('aria-labelledby')),
      ...texts(node.getAttribute('aria-describedby')),
    ];
    if (node instanceof HTMLInputElement) {
      for (const label of node.labels ?? []) parts.push(label.textContent);
    } else {
      parts.push(node.textContent);
    }
    return parts.filter(Boolean).join(' | ');
  };
  // The focused control's name and description as they resolve now.
  const resolve = () => {
    const node = document.activeElement;
    return node && node !== document.body ? describe(node) : '';
  };
  let resolved = '';
  // An element that names or describes the focused control: one its
  // aria-labelledby or aria-describedby points at, or its label.
  const naming = (node: Element) => {
    const control = document.activeElement;
    if (!control || control === document.body) return false;
    const ids = [
      ...(control.getAttribute('aria-labelledby') ?? '').split(/\s+/),
      ...(control.getAttribute('aria-describedby') ?? '').split(/\s+/),
    ];
    return (
      (!!node.id && ids.includes(node.id)) ||
      (node instanceof HTMLLabelElement && !!control.id && node.htmlFor === control.id)
    );
  };
  const focused = () => {
    let node = document.activeElement;
    if (!node || node === document.body) return;
    resolved = resolve();
    said.push('focus: ' + describe(node));
    for (node = node.parentElement; node; node = node.parentElement) {
      const label = [
        node.getAttribute('aria-label'),
        ...texts(node.getAttribute('aria-labelledby')),
      ];
      if (label.some(Boolean)) said.push('within: ' + label.filter(Boolean).join(' '));
    }
  };
  const names = [
    'aria-label',
    'aria-labelledby',
    'aria-describedby',
    'aria-description',
    'aria-valuetext',
    'title',
    'alt',
    'placeholder',
  ];
  // A name or description that points elsewhere says the text there.
  const read = (name: string, value: string | null) =>
    name === 'aria-labelledby' || name === 'aria-describedby'
      ? `${value ?? ''} (${texts(value).join(' | ')})`
      : (value ?? '');
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        const name = record.attributeName!;
        const now = (record.target as Element).getAttribute(name);
        said.push(`${name}: ${read(name, record.oldValue)} → ${read(name, now)}`);
      } else if (record.type === 'characterData') {
        if (spoken(record.target)) {
          said.push(`text: ${record.oldValue ?? ''} → ${(record.target as CharacterData).data}`);
        }
      } else {
        for (const node of [...record.removedNodes, ...record.addedNodes]) {
          if (spoken(record.target)) {
            if (node.textContent) said.push('text: ' + node.textContent);
            continue;
          }
          if (!(node instanceof Element)) continue;
          // What names or describes the focused control, replaced.
          for (const each of [node, ...node.querySelectorAll('[id], label')]) {
            if (naming(each)) said.push('reference: ' + each.textContent);
          }
          // A live region that comes or goes with what was added or removed,
          // and the name it has from its attributes.
          for (const region of [node, ...node.querySelectorAll(live)]) {
            if (!region.matches(live)) continue;
            const name = [
              region.getAttribute('aria-label'),
              ...texts(region.getAttribute('aria-labelledby')),
              region.textContent,
            ].filter(Boolean);
            if (name.length) said.push('live: ' + name.join(' | '));
          }
        }
      }
    }
    // The focused control's name and description, resolved again.
    const now = resolve();
    if (now !== resolved) said.push(`resolved: ${resolved} → ${now}`);
    resolved = now;
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    characterDataOldValue: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: names,
  });
  document.addEventListener('focusin', focused, true);
  // Copying fails here, so the error paths are heard too. Nothing is read back.
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: async () => {
        throw new DOMException('Test refusal', 'NotAllowedError');
      },
    },
  });
}

type Recorded = Window & { said: string[] };

// One scripted session in every language: generate, study, fill the gaps,
// recall with mistakes, climb every hint rung by keyboard, succeed, then the
// same for a character password. Returns what was said and the secrets.
async function practiceAloud(seed: number) {
  const { page, errors, requests } = await visit({ seed, prepare: recordSpeech });
  const secrets: string[] = [];
  const values: string[] = [];
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // The recorder hears a change that is undone in the same task.
    await page.evaluate(() => {
      const title = document.title;
      document.title = 'probe title';
      document.title = title;
      const region = document.getElementById('announcements')!;
      const before = region.textContent;
      region.textContent = 'probe announcement';
      region.textContent = before;
    });
    // It also hears a description pointed at text elsewhere on the focused
    // control, and an alert added with its text inside it.
    await page.evaluate(async () => {
      const note = document.createElement('p');
      note.id = 'probe-description';
      note.hidden = true;
      note.textContent = 'probe description';
      document.body.append(note);
      const control = document.getElementById('regenerate')!;
      control.focus();
      control.setAttribute('aria-describedby', note.id);
      const alert = document.createElement('div');
      alert.setAttribute('role', 'alert');
      alert.append(document.createElement('span'));
      alert.firstElementChild!.textContent = 'probe alert';
      document.body.append(alert);
      await new Promise((done) => setTimeout(done, 50));
      control.removeAttribute('aria-describedby');
      note.remove();
      alert.remove();
      control.blur();
    });
    // And a focused field's label and description replaced by new elements
    // with the same ids, and alerts named only by their attributes.
    await page.evaluate(async () => {
      const make = (tag: string, id: string, text: string) => {
        const node = document.createElement(tag);
        node.id = id;
        node.textContent = text;
        if (node instanceof HTMLLabelElement) node.htmlFor = 'probe-field';
        return node;
      };
      const field = document.createElement('input');
      field.id = 'probe-field';
      field.setAttribute('aria-describedby', 'probe-help');
      const label = make('label', 'probe-label', 'Field');
      const help = make('p', 'probe-help', 'Help');
      document.body.append(label, field, help);
      field.focus();
      await new Promise((done) => setTimeout(done, 20));
      label.replaceWith(make('label', 'probe-label', 'probe replaced label'));
      help.replaceWith(make('p', 'probe-help', 'probe replaced description'));
      const name = make('p', 'probe-alert-name', 'probe alert name');
      name.hidden = true;
      document.body.append(name);
      const labelled = document.createElement('div');
      labelled.setAttribute('role', 'alert');
      labelled.setAttribute('aria-label', 'probe labelled alert');
      const pointed = document.createElement('div');
      pointed.setAttribute('role', 'alert');
      pointed.setAttribute('aria-labelledby', name.id);
      document.body.append(labelled, pointed);
      await new Promise((done) => setTimeout(done, 50));
      field.blur();
      for (const id of ['probe-label', 'probe-field', 'probe-help', 'probe-alert-name']) {
        document.getElementById(id)!.remove();
      }
      labelled.remove();
      pointed.remove();
    });
    await page.waitForFunction(() =>
      [
        'probe title',
        'probe announcement',
        'probe description',
        'probe alert',
        'probe replaced label',
        'probe replaced description',
        'probe labelled alert',
        'probe alert name',
      ].every((probe) => (window as unknown as Recorded).said.some((line) => line.includes(probe))),
    );
    for (const [index, locale] of locales.entries()) {
      await page.selectOption('#locale', locale);
      await page.selectOption('#dictionary', listFor(locale, lists));
      // Each language with its own word list, by turns with random symbols,
      // capitals and a digit (English) or with hyphens (German).
      const mixed = index % 2 === 0;
      await page.selectOption('#separator', mixed ? 'mixed' : 'hyphen');
      if ((await page.isChecked('#strict')) !== mixed) {
        await page.click('label[for=strict]');
      }
      await page.click('#regenerate');
      await page.click('#reveal');
      await page.click('#reveal');
      // A refused copy says so, without the secret.
      await page.click('#copy');
      await page.locator('#copy-error').waitFor();
      const phrase = await current(page);
      const words = phrase.split(/[^\p{L}\d]+/u);
      const gaps = phrase.split(/[\p{L}\d]+/u).slice(1, -1);
      secrets.push(...words.map((word) => word.toLowerCase()), ...gaps);
      values.push(phrase);
      const wrong = words
        .map((word, i) => (i ? gaps[i - 1] : '') + (i === 2 ? word + 'q' : word))
        .join('');
      await page.click('#practice');
      await hideTab(page);
      await page.click('#study-show');
      await page.click('#guided');
      // The gaps step names what it can hide.
      assert.equal(await page.textContent('#cues span'), messages[locale].hideCues);
      await page.fill('#attempt', wrong);
      await page.keyboard.press('Enter');
      await page.fill('#attempt', phrase);
      await page.keyboard.press('Enter');
      await assertStage(page, 'recall');
      await page.fill('#attempt', wrong);
      await page.keyboard.press('Enter');
      // Keyboard only: a place, then each rung up to the words.
      await page.locator('#stops > li:nth-child(2) button').focus();
      await page.keyboard.press('Enter');
      for (let rung = 2; rung <= 4; rung++) {
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'attempt');
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'hint-more');
        await page.keyboard.press('Enter');
      }
      assert.ok(await page.isHidden('#hint-more'));
      assert.deepEqual(
        (await page.locator('#hint-body .scene strong').allTextContents()).map((w) =>
          w.toLowerCase(),
        ),
        words.slice(2, 4).map((w) => w.toLowerCase()),
      );
      await page.fill('#attempt', phrase);
      await page.keyboard.press('Enter');
      await page.fill('#attempt', phrase);
      await page.keyboard.press('Enter');
      await assertStage(page, 'success');
      assert.equal(await page.locator('#walked li').count(), 4);
      await page.click('#success-copy');
      await page.locator('#success-copy-error').waitFor();

      // Character groups, with the same rules.
      // The result comes back hidden, and stays hidden in the other mode.
      await page.click('#success-back');
      await page.click('#password');
      await page.click('#reveal');
      // The password mode keeps its result across languages, and Practice
      // would continue where the first language left off. A new one starts
      // at the first step.
      await page.click('#regenerate');
      const password = await current(page);
      await page.click('#practice');
      const groups = await page.locator('#scenes li').allTextContents();
      assert.equal(groups.join(''), password);
      values.push(password);
      await page.click('#guided');
      assert.equal(await page.textContent('#cues span'), messages[locale].hideGroups);
      await page.fill('#attempt', password.slice(1));
      await page.keyboard.press('Enter');
      await page.fill('#attempt', password);
      await page.keyboard.press('Enter');
      await page.fill('#attempt', password.slice(0, -1));
      await page.keyboard.press('Enter');
      await page.locator('#stops > li:last-child button').focus();
      await page.keyboard.press('Enter');
      while (await page.locator('#hint-more').count()) {
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Enter');
      }
      assert.equal(await page.textContent('#hint-body .slot span'), groups.at(-1));
      await page.keyboard.press('Escape');
      assert.equal(await page.title(), messages[locale].title);
      await page.click('#back');
      await page.click('#phrase');
    }
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.equal(page.url(), offlineUrl);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    // Every line in order: how often something is said matters too.
    const said = await page.evaluate(() => (window as unknown as Recorded).said);
    return { said, secrets, values };
  } finally {
    await page.close();
  }
}

test('hints climb to the answer, and nothing secret is ever spoken, in every language', async () => {
  // Two sessions with the same steps and different secrets must sound the
  // same: anything that differs would have come from a secret.
  const first = await practiceAloud(1);
  const second = await practiceAloud(2);
  assert.ok(first.values.every((value) => !second.values.includes(value)));
  assert.ok(first.said.length > 40);
  assert.deepEqual(first.said, second.said);
  // And no word of either phrase is in it, unless the interface uses it too.
  const interfaceText = locales
    .flatMap((locale) => [
      ...Object.values(messages[locale]),
      ...Object.values(catalogs[locale].spelling).flatMap((rule) => rule.note),
    ])
    .join(' ')
    .toLowerCase();
  for (const word of [...first.secrets, ...second.secrets]) {
    if (!/^[a-z]+$/.test(word) || interfaceText.includes(word)) continue;
    const pattern = new RegExp(`(^|\\P{L})${word}(\\P{L}|$)`, 'iu');
    assert.ok(
      first.said.every((line) => !pattern.test(line)),
      'a word was spoken',
    );
  }
});

function contrast(a: string, b: string) {
  const luminance = (color: string) => {
    const channels = color.match(/[\d.]+/g)!.map(Number);
    // A transparent colour would compare as black.
    assert.ok(channels.length === 3 || channels[3] === 1, color);
    const [r, g, b] = channels.slice(0, 3).map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

test('the trail keeps the hint, field and Check together on a phone and lines up on desktop', async () => {
  const { page, errors } = await visit({ size: { width: 1280, height: 860 } });
  try {
    await page.selectOption('#count', '12');
    const phrase = await current(page);
    const words = phrase.split('-');
    await page.click('#practice');
    await page.click('#skip');
    // Empty slots stand out from the sheet and the hint panel by at least 3:1.
    await chooseStop(page, 0);
    for (const theme of ['light', 'dark']) {
      const [slot, sheet, hint, panel] = await page.evaluate(() => [
        getComputedStyle(document.querySelector('#stops .slot')!).borderTopColor,
        getComputedStyle(document.querySelector('.sheet')!).backgroundColor,
        getComputedStyle(document.querySelector('#hint-panel .slot')!).borderTopColor,
        getComputedStyle(document.getElementById('hint-panel')!).backgroundColor,
      ]);
      assert.ok(contrast(slot!, sheet!) >= 3, `${theme}: ${slot} on ${sheet}`);
      assert.ok(contrast(hint!, panel!) >= 3, `${theme}: ${hint} on ${panel}`);
      await page.click('#theme');
    }
    await page.click('#hint-close');
    await page.fill('#attempt', words.map((word, i) => (i % 5 ? word : word + 'q')).join('-'));
    await page.keyboard.press('Enter');
    // Each place tells assistive tech how many words it holds.
    assert.equal(await page.locator('#stops > li').count(), 6);
    assert.match((await page.textContent('#stops li:first-child button'))!, /Lake, two words/);
    // On a wide sheet the status follows the slots instead of the far edge.
    const gaps = await page.locator('#stops .stop').evaluateAll((rows) =>
      rows.map((row) => {
        const slots = row.querySelector('.slots')!.getBoundingClientRect();
        const status = row.querySelector('.status')!.getBoundingClientRect();
        return [Math.round(status.left - slots.right), Math.round(status.top - slots.top)];
      }),
    );
    for (const [gap, drop] of gaps) {
      assert.ok(gap! > 0 && gap! < 30, String(gap));
      assert.ok(Math.abs(drop!) < 12, String(drop));
    }

    // A phone, scrolled to the top: opening a hint brings the hint, the
    // field and Check into view together, and every rung keeps them there.
    await page.setViewportSize({ width: 375, height: 812 });
    const together = () =>
      page.waitForFunction(() => {
        const top = document.getElementById('hint-panel')!.getBoundingClientRect().top;
        const bottom = document.getElementById('check')!.getBoundingClientRect().bottom;
        return top >= 0 && bottom <= innerHeight && document.activeElement?.id === 'attempt';
      });
    await page.evaluate(() => scrollTo(0, 0));
    await chooseStop(page, 0);
    await together();
    while (await page.locator('#hint-more').count()) {
      await page.evaluate(() => scrollTo(0, 0));
      await page.click('#hint-more');
      await together();
    }
    await checkOverflow(page);
    // The last place, chosen while typing, does the same.
    await page.focus('#attempt');
    await chooseStop(page, 5);
    await together();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await checkOverflow(page);
    await page.evaluate(() => scrollTo(0, 0));
    await page.click('#hint-more');
    await page.waitForFunction(() => {
      const check = document.getElementById('check')!.getBoundingClientRect();
      return check.top >= 0 && check.bottom <= innerHeight;
    });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('reload and real history navigation forget typed work and keep settings in sync', async () => {
  for (const options of [{}, { origin: host }]) {
    const { page, errors } = await visit(options);
    try {
      await page.selectOption('#separator', 'mixed');
      await page.selectOption('#count', '12');
      await page.selectOption('#locale', 'de');
      await page.selectOption('#dictionary', 'de');
      await page.reload();
      assert.equal(await page.inputValue('#locale'), 'en');
      assert.equal(await page.inputValue('#dictionary'), 'en');
      assert.equal(await page.inputValue('#count'), '8');
      assert.equal(await page.inputValue('#separator'), 'hyphen');
      assert.ok(await page.isEnabled('#increment'));
      assert.ok(/^[a-z]+(-[a-z]+){7}$/.test(await current(page)));
      const previous = await current(page);
      await page.click('#practice');
      await page.click('#skip');
      await page.fill('#attempt', 'temporary test input');
      await page.click('#show-input');
      const originalUrl = page.url();
      await page.goto('about:blank');
      await page.goBack({ waitUntil: 'commit' });
      await page.locator('#app').waitFor({ state: 'visible' });
      assert.equal(page.url(), originalUrl);
      const stage = await page.getAttribute('#app', 'data-stage');
      // A restored document clears the session. A complete reload generates afresh.
      assert.ok(stage === 'cleared' || stage === 'generator');
      assert.ok((await current(page)) !== previous);
      assert.equal(await page.inputValue('#attempt'), '');
      assert.equal(await page.textContent('#scenes'), '');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});
