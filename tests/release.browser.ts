import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import { firefox, type Browser } from 'playwright-core';
import { releaseName, version } from '../scripts/build.ts';
import { serveAssets } from './cloudflare-assets.ts';

// The deployed file set, served the way Cloudflare Workers static assets would.
const release = releaseName(version());
const page = readFileSync('dist/index.html');
const server = serveAssets(
  new Map([
    ['/index.html', page],
    [`/${release}`, readFileSync(`dist/${release}`)],
  ]),
  readFileSync('dist/_headers', 'utf8'),
);
let browser: Browser;
let origin = '';

before(async () => {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await firefox.launch({
    firefoxUserPrefs: { 'dom.ipc.processCount': 1, 'dom.ipc.processCount.webIsolated': 1 },
  });
});

after(async () => {
  await browser?.close();
  server.close();
});

// Cloudflare answers /passtale-1.2.3.html with a 307 to /passtale-1.2.3. The
// download must still save the release bytes under the versioned name.
test('the hosted download survives the redirect Cloudflare adds to .html paths', async () => {
  const tab = await browser.newPage({ locale: 'en', viewport: { width: 1280, height: 900 } });
  tab.setDefaultTimeout(4500);
  const responses: string[] = [];
  tab.on('response', (response) => {
    if (!response.url().startsWith('data:')) {
      responses.push(`${response.status()} ${new URL(response.url()).pathname}`);
    }
  });
  try {
    await tab.goto(`${origin}/index.html`);
    await tab.locator('#app').waitFor({ state: 'visible' });
    assert.equal(new URL(tab.url()).pathname, '/');
    await tab.click('#offline');
    const [download] = await Promise.all([tab.waitForEvent('download'), tab.click('#download')]);
    assert.equal(download.suggestedFilename(), release);
    assert.ok(readFileSync(await download.path()).equals(page));
    const stem = release.slice(0, -'.html'.length);
    assert.deepEqual(responses, ['307 /index.html', '200 /', `307 /${release}`, `200 /${stem}`]);
    await download.delete();
  } finally {
    await tab.close();
  }
});
