import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { compileSite } from '../scripts/build.ts';

// Chromium keeps an input's own edit history (Ctrl+Z, Ctrl+Y) when a script
// empties the field, so these run in Chromium as well as Firefox.
//
// PASSTALE_CHROMIUM names a Chromium binary. Otherwise the one that comes
// with playwright-core is used, or else the newest Playwright Chromium on this
// machine. Without any, the tests fail: run
// `npx playwright-core install chromium`.
function chromiumPath(): string {
  const chosen = process.env.PASSTALE_CHROMIUM;
  if (chosen) return chosen;
  const bundled = chromium.executablePath();
  if (existsSync(bundled)) return bundled;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
  const installed = existsSync(root)
    ? readdirSync(root)
        .filter((name) => /^chromium-\d+$/.test(name))
        .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
    : [];
  for (const name of installed) {
    for (const build of ['chrome-linux64', 'chrome-linux']) {
      const path = join(root, name, build, 'chrome');
      if (existsSync(path)) return path;
    }
  }
  throw new Error('No Chromium found: run npx playwright-core install chromium');
}

const published = readFileSync('dist/index.html');
const { headers } = compileSite();
let browser: Browser;
interface Moves {
  moves: { count: number };
}
let server: Server;
let origin: string;

describe('in Chromium', () => {
  before(async () => {
    // A real local origin with the release headers: the back/forward cache
    // only keeps pages that were loaded over HTTP.
    server = createServer((request, response) => {
      if (request.url === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...headers });
        response.end(published);
      } else if (request.url === '/elsewhere') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end('<!doctype html><title>Elsewhere</title><p>Another page');
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    browser = await chromium.launch({
      executablePath: chromiumPath(),
      // Playwright turns the back/forward cache off by default.
      ignoreDefaultArgs: ['--disable-back-forward-cache'],
    });
  });

  after(async () => {
    await browser?.close();
    await new Promise((done) => server?.close(done));
  });

  // Opens the page, after another page when one is named.
  async function visit(after?: string) {
    const page = await browser.newPage({ locale: 'en', viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(4500);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.name));
    // How each showing of the page began: true when it came back from the
    // back/forward cache.
    await page.addInitScript(() => {
      const shows: boolean[] = [];
      Object.defineProperty(window, 'shows', { value: shows });
      addEventListener('pageshow', (event) => shows.push(event.persisted));
      // How many moves within this page the history has made.
      const moves = { count: 0 };
      Object.defineProperty(window, 'moves', { value: moves });
      addEventListener('popstate', () => moves.count++);
    });
    if (after) await page.goto(origin + after);
    await page.goto(origin);
    await page.locator('#app').waitFor({ state: 'visible' });
    return { page, errors };
  }

  // Presses a button from the keyboard.
  async function press(page: Page, selector: string) {
    await page.focus(selector);
    await page.keyboard.press('Enter');
  }

  // Moves through the history like the browser's buttons, and waits until the
  // page has handled the move, or another page has loaded.
  async function travel(page: Page, delta: number) {
    const before = await page.evaluate(() => (window as unknown as Moves).moves.count);
    await page.evaluate((delta) => history.go(delta), delta);
    await page.waitForFunction(
      (before) => location.pathname !== '/' || (window as unknown as Moves).moves.count > before,
      before,
    );
  }

  // The page's own entry: a step and its depth, or nothing on another page.
  async function where(page: Page) {
    return page.evaluate(() => {
      if (location.pathname !== '/') return location.pathname;
      const state = history.state as { stage: string; depth: number };
      return `${state.stage} ${state.depth}`;
    });
  }

  async function stage(page: Page) {
    return page.locator('#app').getAttribute('data-stage');
  }

  async function phrase(page: Page) {
    return (await page.textContent('#value'))!;
  }

  // Types into the field from the keyboard and checks with Enter.
  async function type(page: Page, text: string, check = true) {
    await page.focus('#attempt');
    await page.keyboard.type(text);
    if (check) await page.keyboard.press('Enter');
  }

  // At the start of a round the field is empty, and the browser's own undo
  // and redo find nothing typed before.
  async function assertNothingToRecover(page: Page) {
    await page.focus('#attempt');
    assert.equal(await page.inputValue('#attempt'), '');
    for (const keys of ['Control+z', 'Control+y', 'Control+Shift+z', 'Control+z', 'Control+y']) {
      await page.keyboard.press(keys);
      assert.equal(await page.inputValue('#attempt'), '', 'after ' + keys);
    }
  }

  test('a new round never gives back an earlier attempt through undo and redo', async () => {
    const { page, errors } = await visit();
    try {
      // Done after a success. Neither copied nor shown, it asks first.
      let secret = await phrase(page);
      await press(page, '#practice');
      await press(page, '#skip');
      await type(page, secret);
      assert.equal(await stage(page), 'success');
      await press(page, '#done');
      assert.equal(await stage(page), 'success');
      await press(page, '#done');
      assert.equal(await stage(page), 'cleared');
      await press(page, '#restart');
      secret = await phrase(page);
      await press(page, '#practice');
      await press(page, '#skip');
      await assertNothingToRecover(page);
      // Clear in the middle of an attempt.
      await type(page, secret.slice(0, 8), false);
      await press(page, '#clear-now');
      assert.equal(await stage(page), 'cleared');
      await press(page, '#restart');
      secret = await phrase(page);
      await press(page, '#practice');
      await press(page, '#skip');
      await assertNothingToRecover(page);
      // Practice again after a success.
      await type(page, secret);
      assert.equal(await stage(page), 'success');
      await press(page, '#again');
      assert.equal(await stage(page), 'recall');
      await assertNothingToRecover(page);
      // From step 2 to step 3.
      await press(page, '#restudy');
      await press(page, '#guided');
      assert.equal(await stage(page), 'gaps');
      await type(page, secret);
      assert.equal(await stage(page), 'recall');
      await assertNothingToRecover(page);
      // After a round with a hint, the unaided round starts empty.
      await press(page, '#stops > li:first-child button');
      assert.ok(await page.isVisible('#hint-panel'));
      await type(page, secret);
      assert.equal(await stage(page), 'recall');
      await assertNothingToRecover(page);
      // Leaving in the middle of an attempt and coming back to it.
      await type(page, secret.slice(0, 12), false);
      await press(page, '#back');
      assert.equal(await stage(page), 'generator');
      await press(page, '#practice');
      assert.equal(await stage(page), 'recall');
      await assertNothingToRecover(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  test('while fixing an attempt in one round, the field and its own undo stay', async () => {
    const { page, errors } = await visit();
    try {
      const secret = await phrase(page);
      await press(page, '#practice');
      await press(page, '#guided');
      const field = await page.evaluateHandle(() => document.getElementById('attempt'));
      await type(page, secret + 'x');
      assert.equal(await stage(page), 'gaps');
      assert.ok(await field.evaluate((node) => node === document.getElementById('attempt')));
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Control+z');
      assert.equal(await page.inputValue('#attempt'), secret + 'x');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  test('coming back from the back/forward cache, the cleared page keeps nothing to undo', async () => {
    const { page, errors } = await visit();
    try {
      const secret = await phrase(page);
      await press(page, '#practice');
      await press(page, '#skip');
      await type(page, secret.slice(0, 17), false);
      await page.goto(origin + 'elsewhere');
      // A page restored from the cache sends no load event.
      await page.goBack({ waitUntil: 'commit' });
      await page.waitForFunction(
        () => (window as unknown as { shows: boolean[] }).shows.length > 1,
      );
      // A real restore from the cache, not a new load.
      assert.deepEqual(
        await page.evaluate(() => (window as unknown as { shows: boolean[] }).shows),
        [false, true],
      );
      assert.equal(await stage(page), 'cleared');
      await press(page, '#restart');
      await press(page, '#practice');
      await press(page, '#skip');
      await assertNothingToRecover(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
  test('after a page comes back from the cache, Forward still leads on to the next page', async () => {
    const { page, errors } = await visit();
    try {
      await press(page, '#practice');
      await press(page, '#guided');
      await type(page, 'x');
      await page.goto(origin + 'elsewhere');
      await page.goBack({ waitUntil: 'commit' });
      await page.waitForFunction(
        () => (window as unknown as { shows: boolean[] }).shows.length > 1,
      );
      assert.equal(await stage(page), 'cleared');
      assert.equal(await where(page), 'gaps 2');
      // Back through the steps of the cleared session: the cleared page stays.
      await travel(page, -1);
      assert.equal(await stage(page), 'cleared');
      await travel(page, -1);
      assert.equal(await where(page), 'cleared 0');
      // Forward goes through them again, and then on to the next page.
      for (let i = 0; i < 3 && (await where(page)) !== '/elsewhere'; i++) await travel(page, 1);
      assert.equal(await where(page), '/elsewhere');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  test('however often practice goes round, the history stays short and Back to the generator lands there', async () => {
    const { page, errors } = await visit();
    try {
      const start = await page.evaluate(() => history.length);
      await press(page, '#practice');
      for (let round = 0; round < 30; round++) {
        await press(page, '#skip');
        assert.equal(await stage(page), 'recall');
        await press(page, '#restudy');
        assert.equal(await stage(page), 'study');
      }
      await press(page, '#guided');
      await press(page, '#restudy');
      // The entries are the generator and at most one for each step.
      assert.ok((await page.evaluate(() => history.length)) <= start + 4);
      // Back to the generator, through the browser's own history.
      const before = await page.evaluate(() => (window as unknown as Moves).moves.count);
      await press(page, '#back');
      await page.waitForFunction(
        (before) => (window as unknown as Moves).moves.count > before,
        before,
      );
      assert.equal(await stage(page), 'generator');
      assert.equal(await where(page), 'generator 0');
      // Forward comes back in at the first step, and Back leaves it again.
      await travel(page, 1);
      assert.equal(await stage(page), 'study');
      await travel(page, -1);
      assert.equal(await stage(page), 'generator');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
  test('entries left by a replaced result are used again, so the page before stays in reach', async () => {
    const { page, errors } = await visit('elsewhere');
    try {
      const start = await page.evaluate(() => history.length);
      // Practice, Back twice, a new result, then Forward over the steps of the
      // old one: more often than the browser keeps entries.
      for (let round = 0; round < 26; round++) {
        await press(page, '#practice');
        await press(page, '#skip');
        await travel(page, -1);
        await travel(page, -1);
        assert.equal(await where(page), 'generator 0');
        await press(page, '#regenerate');
        await travel(page, 1);
        await travel(page, 1);
        assert.equal(await stage(page), 'generator');
      }
      await press(page, '#practice');
      assert.equal(await stage(page), 'study');
      await page.waitForFunction(() => (history.state as { stage: string }).stage === 'study');
      await press(page, '#skip');
      assert.equal(await where(page), 'recall 2');
      // The generator and one entry for each step, after the page before.
      assert.ok((await page.evaluate(() => history.length)) <= start + 2);
      // Back through them reaches the page before.
      for (let i = 0; i < 4 && (await where(page)) !== '/elsewhere'; i++) await travel(page, -1);
      assert.equal(await where(page), '/elsewhere');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  test('on a phone, the gap strip keeps the spaces between words', async () => {
    const { page, errors } = await visit();
    try {
      await page.setViewportSize({ width: 375, height: 700 });
      await page.selectOption('#separator', 'space');
      await press(page, '#practice');
      await press(page, '#guided');
      for (const width of [320, 375, 540]) {
        await page.setViewportSize({ width, height: 700 });
        const gaps = await page.evaluate(() => {
          const pieces = [...document.querySelectorAll('#gap-line :is(strong, .slot)')].map(
            (node) => node.getBoundingClientRect(),
          );
          return pieces.slice(1).flatMap((box, i) => {
            const before = pieces[i]!;
            return Math.abs(box.top - before.top) < 4 ? [Math.round(box.left - before.right)] : [];
          });
        });
        assert.ok(gaps.length >= 3, `${width} px: ${gaps.length} neighbours on a line`);
        assert.ok(Math.min(...gaps) >= 4, `${width} px: ${gaps.join(', ')}`);
      }
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
  // Chromium does not break a line after a slash, as Firefox does.
  test('the release link and the commands in the offline dialog wrap on a phone, the commands only at spaces', async () => {
    const { page, errors } = await visit();
    try {
      await page.setViewportSize({ width: 375, height: 800 });
      await press(page, '#offline');
      await page.click('#offline-modal details summary');
      for (const width of [375, 320]) {
        await page.setViewportSize({ width, height: 800 });
        const overflow = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('#offline-modal, #offline-modal *')]
            .filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
            .map((node) => node.id || node.className || node.tagName),
        );
        assert.deepEqual(overflow, [], width + ' px');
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
        assert.deepEqual(split, [], width + ' px');
      }
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
  test('the landscape shows no page background along its slice edges, at whole and fractional display scales', async () => {
    const blank = await browser.newPage();
    try {
      for (const [scale, theme, width] of [
        [1, 'light', 375],
        [1, 'light', 768],
        [1, 'dark', 1440],
        [2, 'dark', 768],
        [1.25, 'light', 1366],
        [1.5, 'dark', 1280],
        [1.25, 'dark', 1600],
      ] as const) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          deviceScaleFactor: scale,
          colorScheme: theme,
          reducedMotion: 'reduce',
          // Only for the test's own style below.
          bypassCSP: true,
        });
        try {
          const page = await context.newPage();
          await page.goto(origin);
          // Magenta behind the painting shows any gap, with the page hidden.
          await page.addStyleTag({
            content:
              '#landscape { background: #f0f; } #app > *, header, main { visibility: hidden !important; }',
          });
          await page.waitForTimeout(200);
          const shot = (await page.screenshot()).toString('base64');
          // Rows where most pixels lean toward magenta against both neighbours.
          const rows = await blank.evaluate(async (data) => {
            const image = new Image();
            image.src = 'data:image/png;base64,' + data;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const { data: px } = context.getImageData(0, 0, canvas.width, canvas.height);
            const at = (x: number, y: number) => (y * canvas.width + x) * 4;
            const found: number[] = [];
            for (let y = 1; y < canvas.height - 1; y++) {
              let tinted = 0;
              let all = 0;
              for (let x = 0; x < canvas.width; x += 2) {
                const [a, b, c] = [at(x, y - 1), at(x, y), at(x, y + 1)];
                const red = px[b]! - (px[a]! + px[c]!) / 2;
                const green = (px[a + 1]! + px[c + 1]!) / 2 - px[b + 1]!;
                const blue = px[b + 2]! - (px[a + 2]! + px[c + 2]!) / 2;
                all++;
                if (red > 3 && green > 3 && blue > 3) tinted++;
              }
              if (tinted / all > 0.4) found.push(y);
            }
            return found;
          }, shot);
          assert.deepEqual(rows, [], `${scale}x ${theme} ${width} px`);
        } finally {
          await context.close();
        }
      }
    } finally {
      await blank.close();
    }
  });
});
