import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildSync } from 'esbuild';
import { compileSite, fallback, fill } from '../scripts/build.ts';
import { catalogs, defaultLocale, locales } from '../src/locales/index.ts';

const site = compileSite();
const sha256 = (text: string) => createHash('sha256').update(text).digest('base64');

// Text as a browser reads it from HTML.
const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (html: string) =>
  html.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi, (_, dec, hex, name) =>
    dec || hex
      ? String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16))
      : named[name.toLowerCase()]!,
  );

// A copy of the project to build or serve, sharing the installed dependencies.
// It is gone again once work on it is done, whether that succeeds or not.
async function inProject(prefix: string, work: (dir: string) => unknown): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    // tsconfig.json is a build input too: esbuild reads its compiler options.
    // LICENSE goes into every built copy.
    for (const path of ['src', 'scripts', 'package.json', 'tsconfig.json', 'LICENSE']) {
      cpSync(path, join(dir, path), { recursive: true });
    }
    symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'dir');
    await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Stops a child started as its own process group, and whatever it started,
// with SIGKILL if SIGTERM has not ended it within five seconds.
async function stop(child: ChildProcess, closed: Promise<unknown>): Promise<void> {
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  };
  if (child.pid === undefined) return;
  signal('SIGTERM');
  const timeout = sleep(5_000, 'timeout', { ref: false });
  if ((await Promise.race([closed, timeout])) !== 'timeout') return;
  signal('SIGKILL');
  await closed;
}

test('each template marker is filled exactly once, in one pass', () => {
  assert.equal(
    fill('a<!-- x -->b<!-- y -->', { '<!-- x -->': '$&<!-- y -->', '<!-- y -->': 'Y' }),
    'a$&<!-- y -->bY',
  );
  assert.throws(() => fill('ab', { '<!-- x -->': 'X' }), /found 0/);
  assert.throws(() => fill('<!-- x --><!-- x -->', { '<!-- x -->': 'X' }), /found 2/);
  assert.doesNotMatch(
    site.html,
    /\{\{|<!-- (csp|icons|landscape|fallback|favicon|styles|script|licenses) -->/,
  );
});

// Before the script runs, the page is in the default language, and where it
// cannot run, it says so in every interface language.
test('the page before its script runs speaks the default language, and the fallback every one', () => {
  const text = catalogs[defaultLocale].text;
  assert.match(site.html, new RegExp(`^<!doctype html>\\s*<html lang="${defaultLocale}"[ >]`));
  const title = site.html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
  assert.equal(decode(title), text.title);
  const shown = site.html.match(/<div id="fallback">([\s\S]*?)<\/div>/)?.[1] ?? '';
  const said = [...shown.matchAll(/<p(?: lang="([^"]+)")?>([^<]*)<\/p>/g)].map(
    ([, lang, words]) => [lang ?? defaultLocale, decode(words!)],
  );
  assert.deepEqual(
    said.sort(),
    locales.map((locale) => [locale, catalogs[locale].noScript]).sort(),
  );
  assert.equal(said.filter(([lang]) => lang === defaultLocale).length, 1);
});

// A translation may use any character, so the fallback says it as text.
test('the fallback escapes the characters HTML reserves', () => {
  const reserved = `Tom & Jerry's <b>"bold"</b> > all`;
  const html = fallback({ qaa: { noScript: reserved }, qab: { noScript: 'Plain.' } }, 'qab');
  assert.equal(
    html,
    `<p>Plain.</p>\n      <p lang="qaa">Tom &amp; Jerry's &lt;b&gt;&quot;bold&quot;&lt;/b&gt; &gt; all</p>`,
  );
  assert.equal(decode(html.match(/<p lang="qaa">([^<]*)<\/p>/)?.[1] ?? ''), reserved);
});

// The development server builds the page in a new process on each request, so
// an edit reaches the fallback as it reaches the script, however an editor
// saves it: in place, or as a new file renamed over the old one.
test('the development server serves every edit to the fallback', async (t) => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
    scripts: Record<string, string>;
  };
  const [command, ...args] = scripts.dev!.split(' ');
  assert.equal(command, 'node');
  await inProject('passtale-dev-', async (dir) => {
    const server = spawn(process.execPath, [...args, '--port', '0'], {
      cwd: dir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // A cancelled run, as on Ctrl+C, exits without waiting for the cleanup
    // below, so then the server and the copy go at once.
    const abandon = () => {
      try {
        process.kill(-server.pid!, 'SIGKILL');
      } catch {
        // Already gone.
      }
      rmSync(dir, { recursive: true, force: true });
    };
    t.signal.addEventListener('abort', abandon, { once: true });
    const closed = new Promise((done) => server.once('close', done));
    let output = '';
    let gone: string | undefined;
    server.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
    server.stderr.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
    server.once('error', (error) => (gone = error.message));
    server.once('exit', (code, signal) => (gone ??= `exited with ${code ?? signal}`));
    // The fallback as the server sends it now.
    const fallback = async (url: string) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      assert.equal(response.status, 200, output);
      const shown = /<div id="fallback">([\s\S]*?)<\/div>/.exec(await response.text())?.[1];
      return decode(shown ?? '');
    };
    try {
      let url: string | undefined;
      for (const deadline = Date.now() + 30_000; !url; await sleep(50)) {
        assert.ok(!gone && Date.now() < deadline, `The server did not start\n${output}`);
        url = /PassTale at (http:\/\/\S+)/.exec(output)?.[1];
      }
      const { noScript } = catalogs[defaultLocale];
      assert.ok((await fallback(url)).includes(noScript), output);
      const module = join(dir, 'src/locales', `${defaultLocale}.ts`);
      const original = readFileSync(module, 'utf8');
      assert.equal(original.split(noScript).length, 2);
      writeFileSync(module, original.replace(noScript, 'Edited in place.'));
      assert.ok((await fallback(url)).includes('Edited in place.'), output);
      for (const edit of ['Saved over it once.', 'Saved over it again.']) {
        writeFileSync(`${module}.new`, original.replace(noScript, edit));
        renameSync(`${module}.new`, module);
        assert.ok((await fallback(url)).includes(edit), output);
      }
    } finally {
      await stop(server, closed);
      t.signal.removeEventListener('abort', abandon);
    }
  });
});

// The downloaded file is a copy of the software, so it carries its license and
// the notices of everything bundled in it.
test('every built copy carries the MIT license and the bundled notices', () => {
  const notices = site.html.match(/<!--\n([\s\S]*?)\n-->/)?.[1] ?? '';
  for (const file of [
    'LICENSE',
    'src/assets/schibsted-grotesk-OFL.txt',
    'src/assets/source-serif-4-OFL.txt',
    'src/assets/jetbrains-mono-OFL.txt',
    'src/assets/octicons-MIT.txt',
  ]) {
    assert.ok(notices.includes(readFileSync(file, 'utf8').trim()), file);
  }
  assert.match(notices, /^MIT License\n\nCopyright \(c\) 2026 /);
});

test('the offline file enforces the hosted policy before any style or script', () => {
  const metas = [
    ...site.html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/g),
  ];
  assert.equal(metas.length, 1);
  const policy = metas[0]![1]!;
  assert.equal(`${policy}; frame-ancestors 'none'`, site.headers['Content-Security-Policy']);
  // Only a direct child of <head> is enforced, so nothing may wrap or precede it but metadata.
  assert.match(
    site.html,
    /^<!doctype html>\s*<html\b[^>]*>\s*<head>\s*(?:<meta\b[^>]*>\s*)*<meta http-equiv="Content-Security-Policy"/,
  );
  const scripts = [...site.html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  const styles = [...site.html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)];
  assert.equal(scripts.length, 1);
  assert.equal(styles.length, 1);
  assert.ok(policy.includes(`script-src 'sha256-${sha256(scripts[0]![1]!)}'`));
  assert.ok(policy.includes(`style-src 'sha256-${sha256(styles[0]![1]!)}'`));
});

test('hosted responses insist on HTTPS and keep openers out', () => {
  const hsts = site.headers['Strict-Transport-Security'] ?? '';
  assert.match(hsts, /^max-age=\d+$/);
  assert.ok(Number(hsts.slice('max-age='.length)) >= 31536000);
  assert.equal(site.headers['Cross-Origin-Opener-Policy'], 'same-origin');
  assert.match(site.headers['Content-Security-Policy']!, /frame-ancestors 'none'$/);
});

// Chromium otherwise restores the previous values on Back while the app starts
// from its defaults, so the controls would describe a different configuration.
test('settings controls opt out of form restoration', () => {
  const selects = site.html.match(/<select\b[^>]*>/g) ?? [];
  assert.ok(selects.length >= 4);
  for (const tag of selects) assert.match(tag, /\bautocomplete="off"/, tag);
});

test('line endings in a checkout do not change the release digest', async () => {
  // esbuild embeds these SVGs byte for byte, so the build must reject them instead.
  const { metafile } = buildSync({
    entryPoints: ['src/styles.css'],
    bundle: true,
    write: false,
    metafile: true,
    loader: { '.woff2': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
  });
  const embedded = Object.keys(metafile.inputs)
    .map((input) => input.replace(/[?#].*$/, ''))
    .filter((path) => path.endsWith('.svg'))
    .sort();
  assert.ok(embedded.length > 0);

  await inProject('passtale-eol-', (dir) => {
    const textFiles = readdirSync(join(dir, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.(ts|css|html|svg|txt)$/.test(name))
      .map((name) => join(dir, 'src', name));
    const originals = new Map(textFiles.map((path) => [path, readFileSync(path, 'utf8')]));
    for (const [path, content] of originals) {
      writeFileSync(path, content.replace(/\r?\n/g, '\r\n'));
    }

    const rejected: string[] = [];
    for (;;) {
      try {
        execFileSync(process.execPath, ['scripts/build.ts'], { cwd: dir, stdio: 'pipe' });
        break;
      } catch (error) {
        const output = String((error as { stderr?: Buffer }).stderr);
        const match = output.match(/Error: (.+\.svg) must use LF line endings/);
        assert.ok(match && !rejected.includes(match[1]!), output);
        rejected.push(match[1]!);
        const path = join(dir, match[1]!);
        writeFileSync(path, originals.get(path)!);
      }
    }
    assert.deepEqual(rejected.sort(), embedded);
    assert.equal(readFileSync(join(dir, 'dist/index.html'), 'utf8'), site.html);
  });
});
