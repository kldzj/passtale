import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  cpSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type OutgoingHttpHeaders } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import test, { after, before, describe } from 'node:test';
import { brotliCompressSync, constants, crc32, gzipSync } from 'node:zlib';
import { checksums, compileSite, headersFile, releaseName } from '../scripts/build.ts';
import {
  downloadLink,
  expectedHeaders,
  expectedRelease,
  parseHeadersFile,
} from '../scripts/verify-live.ts';
import { headersName, releaseFiles } from '../scripts/release-files.ts';
import {
  checkSecurityKeySignature,
  fingerprint,
  newestOtherRelease,
  Rejected,
  signerEntries,
} from '../scripts/verify-tag.ts';
import { resolveAsset } from './cloudflare-assets.ts';
import { locate, parseYaml, shellCommands, type Yaml } from './workflow.ts';

const site = compileSite();
const digest = createHash('sha256').update(site.html).digest('hex');
const release = releaseName(site.version);
const scratch = mkdtempSync(join(tmpdir(), 'passtale-release-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

// Child processes get a clean environment: no CI output files, no user git config.
function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  for (const name of ['GITHUB_OUTPUT', 'GITHUB_ACTIONS', 'INIT_CWD', 'SSH_AUTH_SOCK', 'GIT_DIR']) {
    delete env[name];
  }
  return { ...env, ...extra };
}

// Runs a script asynchronously, so a server in this process keeps answering.
function run(
  script: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {},
) {
  return new Promise<{ code: number; output: string }>((done) => {
    const child = execFile(
      process.execPath,
      [resolve(script), ...args],
      { cwd: options.cwd ?? process.cwd(), env: options.env ?? cleanEnv(), timeout: 60_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        done({ code, output: `${stdout}${stderr}` });
      },
    );
    child.stdin?.end(options.input ?? '');
  });
}

describe('Cloudflare static assets model', () => {
  test('serves the page at / and the release file under its versioned name', () => {
    const assets = new Set(['/index.html', `/${release}`]);
    const stem = `/${release.slice(0, -'.html'.length)}`;
    assert.deepEqual(resolveAsset(assets, '/'), { status: 200, asset: '/index.html' });
    assert.deepEqual(resolveAsset(assets, '/index.html'), { status: 307, location: '/' });
    assert.deepEqual(resolveAsset(assets, `/${release}`), { status: 307, location: stem });
    assert.deepEqual(resolveAsset(assets, stem), { status: 200, asset: `/${release}` });
    assert.deepEqual(resolveAsset(assets, '/SHA256SUMS'), { status: 404 });
    assert.deepEqual(resolveAsset(assets, '/passtale-0.0.1.html'), { status: 404 });
  });
});

describe('verify-live', () => {
  const headersPath = join(scratch, '_headers');
  const sumsPath = join(scratch, 'SHA256SUMS');
  const offsiteHtml = site.html.replace(`href="./${release}"`, 'href="http://localhost:1/x.html"');
  const offsiteDigest = createHash('sha256').update(offsiteHtml).digest('hex');
  // A page without a download link, for checking release files on their own.
  const unlinkedHtml = site.html.replace('id="download"', 'id="unlinked"');
  const unlinkedDigest = createHash('sha256').update(unlinkedHtml).digest('hex');
  const BROTLI_QUALITY = constants.BROTLI_PARAM_QUALITY;
  // Short header fields that push a later one past Node's default of 1,000.
  const filler = Array.from({ length: 999 }, (_, index) => [`X-F${index}`, '1'] as const);
  // Deployments whose index.html redirects in some way, while every other path
  // serves a good copy, so following any destination would pass.
  const REDIRECTED = new Set([
    'two-locations',
    'comma-location',
    'many-fields-redirect',
    'utf8-location',
    'latin1-location',
    'encoded-location',
    'stalled-redirect',
    'cut-redirect',
    'bad-location',
    'tab-location',
    'blob-location',
  ]);
  // The Accept-Encoding values the check sends to /compressed/.
  const offered = new Set<string>();
  let origin = '';
  // Each first path segment is one deployment. /good/ serves the release the
  // way Cloudflare would; every other one breaks a single thing.
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const mode = url.pathname.split('/')[1] ?? '';
    const files = new Map([
      ['/index.html', mode === 'offsite-link' ? offsiteHtml : site.html],
      [`/${release}`, site.html],
    ]);
    if (mode === 'unlinked') files.set('/index.html', unlinkedHtml);
    if (mode === 'stale-download') files.set(`/${release}`, `${site.html}<!-- 0.9 -->`);
    if (mode === 'no-download') files.delete(`/${release}`);
    const path = url.pathname.slice(mode.length + 1);
    // The page moved to /live/ and links its download from there, while the old
    // paths still serve good copies.
    if (mode === 'moved' && path === '/') {
      return response.writeHead(307, { Location: `/${mode}/live/` }).end();
    }
    if (mode === 'moved') files.set(`/live/${release}`, `${site.html}<!-- 0.9 -->`);
    // Only index.html moved to /live/, where the page's relative download link
    // points to a file that does not exist.
    if (mode === 'index-moved' && path === '/index.html') {
      return response.writeHead(307, { Location: `/${mode}/live/` }).end();
    }
    if (mode === 'index-moved' && path.startsWith('/live/') && path !== '/live/') {
      return response.writeHead(404).end();
    }
    // Statuses with a Location that browsers do not follow.
    const status = /^status-(\d{3})$/.exec(mode)?.[1];
    if (status) return response.writeHead(Number(status), { Location: '/good/' }).end('x');
    // index.html redirects with two different Location headers, which browsers
    // refuse, while every other path serves a good copy, so following either
    // or both joined would pass.
    if (mode === 'two-locations' && path === '/index.html') {
      return response.writeHead(307, { Location: [`/${mode}/a/`, `/${mode}/b/`] }).end();
    }
    // One Location whose URL holds a comma, which browsers follow.
    if (mode === 'comma-location' && path === '/index.html') {
      return response.writeHead(307, { Location: `/${mode}/a,b/` }).end();
    }
    // A redirect from index.html with 999 short fields between two Location
    // headers: the whole block is about 12 KiB.
    // A Location with raw UTF-8 or Latin-1 bytes, which Node reads as Latin-1
    // and browsers as UTF-8: each ends up somewhere else.
    // Redirects whose body stalls or is cut off: browsers follow them as soon
    // as the headers arrive.
    if ((mode === 'stalled-redirect' || mode === 'cut-redirect') && path === '/index.html') {
      response.writeHead(307, { Location: `/${mode}/a/`, 'Content-Length': '1000' }).write('x');
      if (mode === 'cut-redirect') setTimeout(() => response.socket?.destroy(), 50);
      return;
    }
    // A tab, which Node's URL parser drops and Firefox escapes, and a blob: URL
    // on the same origin, which no browser loads as a page.
    if (mode === 'tab-location' && path === '/index.html') {
      return response.writeHead(307, { Location: `/${mode}/a\tb/` }).end();
    }
    if (mode === 'blob-location' && path === '/index.html') {
      const target = `blob:http://${request.headers.host}/${mode}/a/`;
      return response.writeHead(307, { Location: target }).end();
    }
    if (mode === 'bad-location' && path === '/index.html') {
      return response.writeHead(307, { Location: 'http://[' }).end();
    }
    if (mode === 'encoded-location' && path === '/index.html') {
      return response.writeHead(307, { Location: `/${mode}/h%C3%BCtte/` }).end();
    }
    if ((mode === 'utf8-location' || mode === 'latin1-location') && path === '/index.html') {
      const target = Buffer.from(`/${mode}/hütte/`, mode === 'utf8-location' ? 'utf8' : 'latin1');
      return response.writeHead(307, { Location: target.toString('latin1') }).end();
    }
    if (mode === 'many-fields-redirect' && path === '/index.html') {
      return response
        .writeHead(307, ['Location', `/${mode}/a/`, ...filler.flat(), 'Location', `/${mode}/b/`])
        .end();
    }
    if (REDIRECTED.has(mode) && path !== '/index.html') {
      const asset = path.endsWith(`/${release}`) ? `/${release}` : '/index.html';
      return response
        .writeHead(200, { ...site.headers, 'Content-Type': 'text/html; charset=utf-8' })
        .end(files.get(asset));
    }
    // A 101 response to a request that asked for no upgrade.
    if (mode === 'upgrade') {
      response.socket?.write(
        'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n',
      );
      return;
    }
    // A body that never ends, and a header block past Node's 16 KiB limit.
    if (mode === 'endless') {
      const chunk = Buffer.alloc(1024 * 1024, 0x20);
      response.writeHead(200, { ...site.headers, 'Content-Type': 'text/html; charset=utf-8' });
      const more = () => {
        while (!response.destroyed && response.write(chunk));
      };
      response.on('drain', more);
      return more();
    }
    if (mode === 'huge-headers') {
      return response.writeHead(200, { ...site.headers, 'X-Large': 'x'.repeat(20_000) }).end();
    }
    const answer =
      (mode === 'moved' || mode === 'index-moved') && path.startsWith('/live/')
        ? ({ status: 200, asset: path === '/live/' ? '/index.html' : path } as const)
        : resolveAsset(new Set(files.keys()), path);
    if (mode === 'loop') return response.writeHead(302, { Location: `${url.pathname}x` }).end();
    if (mode === 'offsite' && answer.status === 307) {
      return response.writeHead(307, { Location: `http://localhost:${port()}/good/` }).end();
    }
    if (answer.status === 307) {
      const headers: OutgoingHttpHeaders = {
        ...site.headers,
        Location: `/${mode}${answer.location}`,
      };
      if (mode === 'redirect-cookie') headers['Set-Cookie'] = '__cf_bm=abc; Path=/';
      if (mode === 'redirect-reporting') headers['Report-To'] = '{"group":"cf-nel"}';
      if (mode === 'redirect-refresh') headers['Refresh'] = '0; url=https://example.invalid/';
      return response.writeHead(307, headers).end();
    }
    if (answer.status === 404 || mode === 'gone') return response.writeHead(404).end();
    const headers: OutgoingHttpHeaders = {
      ...site.headers,
      'Content-Type': 'text/html; charset=utf-8',
    };
    let body = files.get(answer.asset)!;
    if (mode === 'missing') delete headers['Permissions-Policy'];
    if (mode === 'altered') headers['Content-Security-Policy'] = "default-src 'self'";
    if (mode === 'duplicated') {
      headers['Strict-Transport-Security'] = [
        site.headers['Strict-Transport-Security']!,
        'max-age=0',
      ];
    }
    if (mode === 'cookie') headers['Set-Cookie'] = '__cf_bm=abc; Path=/';
    if (mode === 'many-fields-cookie') {
      Object.assign(headers, Object.fromEntries(filler), { 'Set-Cookie': 'late=1; Path=/' });
    }
    if (mode === 'tampered') body += '<script>/* injected */</script>';
    if (mode === 'refresh') headers['Refresh'] = '0; url=https://example.invalid/';
    if (mode === 'meta-refresh') {
      body = body.replace(
        '<head>',
        '<head><meta http-equiv="refresh" content="0; url=https://example.invalid/">',
      );
    }
    if (mode === 'plain') headers['Content-Type'] = 'text/plain';
    if (mode === 'html-test') headers['Content-Type'] = 'text/html-test';
    if (mode === 'latin1') headers['Content-Type'] = 'text/html; charset=windows-1252';
    // Values with a byte that JavaScript's trim() takes for space and HTTP does
    // not, and a tab, which HTTP does.
    if (mode === 'type-nbsp') headers['Content-Type'] = 'text/html\xa0';
    if (mode === 'charset-nbsp') headers['Content-Type'] = 'text/html; charset=utf-8\xa0';
    if (mode === 'csp-nbsp') {
      headers['Content-Security-Policy'] = `${site.headers['Content-Security-Policy']}\xa0`;
    }
    if (mode === 'type-tab') headers['Content-Type'] = 'text/html;\tcharset=utf-8';
    if (mode === 'two-charsets')
      headers['Content-Type'] = 'text/html; charset=utf-8; charset=ascii';
    if (mode === 'bare-type') headers['Content-Type'] = 'Text/HTML';
    if (mode === 'quoted') headers['Content-Type'] = 'text/html;charset="UTF-8"';
    if (mode === 'attachment') headers['Content-Disposition'] = 'attachment';
    if (mode === 'reporting') headers['NEL'] = '{"report_to":"cf-nel","max_age":604800}';
    // Compressed as Cloudflare does when the client accepts it.
    if (mode === 'compressed' || mode === 'gzipped') {
      const accepted = request.headers['accept-encoding'] ?? '';
      if (mode === 'compressed') offered.add(accepted);
      const brotli = mode === 'compressed' && /\bbr\b/.test(accepted);
      if (brotli || /\bgzip\b/.test(accepted)) {
        headers['Content-Encoding'] = brotli ? 'br' : 'gzip';
        return response
          .writeHead(200, headers)
          .end(
            brotli ? brotliCompressSync(body, { params: { [BROTLI_QUALITY]: 4 } }) : gzipSync(body),
          );
      }
    }
    // Precompressed copies with one of them stale: the gzip copy holds the
    // previous build, or the br copy lacks a header. Browsers that get that
    // copy fail, whatever the others hold.
    const accepted = request.headers['accept-encoding'];
    if (mode === 'stale-gzip' && accepted === 'gzip') {
      headers['Content-Encoding'] = 'gzip';
      return response.writeHead(200, headers).end(gzipSync(`${body}<!-- 0.9 -->`));
    }
    if (mode === 'stale-br' && accepted === 'br') {
      delete headers['Permissions-Policy'];
      headers['Content-Encoding'] = 'br';
      return response
        .writeHead(200, headers)
        .end(brotliCompressSync(body, { params: { [BROTLI_QUALITY]: 4 } }));
    }
    if (mode === 'unknown-encoding') headers['Content-Encoding'] = 'x-passtale';
    // The release, compressed in ways browsers decode differently from a plain
    // gunzip: they stop at the first gzip member, and Chromium leaves a body
    // whose coding list has an empty or identity entry compressed.
    const bytes = Buffer.from(body);
    // The release as one gzip member with the given header flags and optional
    // fields, and a header checksum when FHCRC is set, off by `wrong`.
    const withHeader = (flags: number, fields: Buffer, wrong = 0) => {
      const member = gzipSync(bytes);
      const header = Buffer.concat([member.subarray(0, 10), fields]);
      header[3] = flags;
      const check = Buffer.alloc(flags & 0x02 ? 2 : 0);
      if (check.length) check.writeUInt16LE((crc32(header) + wrong) & 0xffff);
      return Buffer.concat([header, check, member.subarray(10)]);
    };
    const variants: Record<string, () => [coding: string, body: Buffer]> = {
      'gzip-members': () => [
        'gzip',
        Buffer.concat([gzipSync(bytes.subarray(0, 128)), gzipSync(bytes.subarray(128))]),
      ],
      'gzip-identity': () => ['gzip, identity', gzipSync(bytes)],
      'gzip-comma': () => ['gzip,', gzipSync(bytes)],
      'gzip-junk': () => ['gzip', Buffer.concat([gzipSync(bytes), Buffer.from('junk')])],
      'brotli-junk': () => [
        'br',
        Buffer.concat([
          brotliCompressSync(bytes, { params: { [BROTLI_QUALITY]: 4 } }),
          Buffer.from('junk'),
        ]),
      ],
      'x-gzip': () => ['x-gzip', gzipSync(bytes)],
      'gzip-cut': () => ['gzip', gzipSync(bytes).subarray(0, -4)],
      'gzip-nbsp': () => ['gzip\xa0', gzipSync(bytes)],
      'nbsp-br': () => ['\xa0br', brotliCompressSync(bytes, { params: { [BROTLI_QUALITY]: 4 } })],
      // A member with a reserved flag set, which Firefox refuses, and one whose
      // optional header checksum is wrong, or right next to every optional field.
      'gzip-reserved': () => ['gzip', withHeader(0x20, Buffer.alloc(0))],
      'gzip-reserved-high': () => ['gzip', withHeader(0x80, Buffer.alloc(0))],
      'gzip-header-crc': () => ['gzip', withHeader(0x02, Buffer.alloc(0), 1)],
      'gzip-name-cut': () => [
        'gzip',
        Buffer.concat([
          Buffer.from([0x1f, 0x8b, 8, 0x08, 0, 0, 0, 0, 0, 3]),
          Buffer.alloc(20, 0x78),
        ]),
      ],
      'gzip-options': () => [
        'gzip',
        withHeader(
          0x04 | 0x08 | 0x10 | 0x02,
          Buffer.from('\x03\x00abcname\x00comment\x00', 'latin1'),
        ),
      ],
      'gzip-broken': () => [
        'gzip',
        Buffer.concat([gzipSync(bytes).subarray(0, 10), Buffer.alloc(64, 0xff)]),
      ],
    };
    const variant = variants[mode]?.();
    if (variant) {
      headers['Content-Encoding'] = variant[0];
      return response.writeHead(200, headers).end(variant[1]);
    }
    return response.writeHead(200, headers).end(body);
  });
  const port = () => (server.address() as AddressInfo).port;
  const live = (mode: string, ...args: string[]) =>
    run('scripts/verify-live.ts', [
      `${origin}/${mode}/`,
      digest,
      '--headers',
      headersPath,
      ...args,
    ]);

  before(async () => {
    writeFileSync(headersPath, headersFile(site.headers));
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    origin = `http://127.0.0.1:${port()}`;
  });
  after(() => server.close());

  test('reads the _headers file the build writes', () => {
    const rules = parseHeadersFile(headersFile(site.headers));
    for (const path of ['/', '/index.html', `/${release}`]) {
      const expected = new Map(
        Object.entries(site.headers).map(([name, value]) => [name.toLowerCase(), [name, value]]),
      );
      assert.deepEqual(expectedHeaders(rules, path), expected);
    }
    const scoped = parseHeadersFile('/*\n  A: 1\n# note\n/docs/*\n  A: 2\n  B: 3\n');
    assert.deepEqual([...expectedHeaders(scoped, '/').values()], [['A', '1']]);
    assert.deepEqual(
      [...expectedHeaders(scoped, '/docs/x').values()],
      [
        ['A', '1, 2'],
        ['B', '3'],
      ],
    );
    assert.throws(() => parseHeadersFile('/*\n  ! Server\n'), /expected "Name: value"/);
    assert.throws(() => parseHeadersFile('# empty\n'), /sets no headers/);
  });

  test('takes the digest bare or from a SHA256SUMS file and finds the download link', () => {
    assert.deepEqual(expectedRelease(digest.toUpperCase()), { digest, files: [] });
    writeFileSync(sumsPath, checksums(digest, site.version));
    assert.deepEqual(expectedRelease(sumsPath), { digest, files: [release] });
    writeFileSync(sumsPath, `${digest} *${release}\n${'0'.repeat(64)}  notes.txt\n`);
    assert.deepEqual(expectedRelease(sumsPath), { digest, files: [release] });
    writeFileSync(sumsPath, `${digest}  index.html\n${'1'.repeat(64)}  ${release}\n`);
    assert.throws(() => expectedRelease(sumsPath), /different digests/);
    assert.deepEqual(expectedRelease(sumsPath, 'index.html'), { digest, files: [] });
    writeFileSync(sumsPath, `${digest}  ../evil.html\n`);
    assert.throws(() => expectedRelease(sumsPath), /unexpected file name/);
    assert.throws(() => expectedRelease(join(scratch, 'nothing')), /neither a SHA-256/);
    assert.equal(downloadLink(site.html), `./${release}`);
    assert.equal(downloadLink('<a href="./x.html">'), undefined);
  });

  test('passes a host that serves the release with every header', async () => {
    const { code, output } = await live('good');
    assert.equal(code, 0, output);
    // The page, index.html and the download link, which Cloudflare redirects.
    assert.match(output, /^ {2}→ 307 http:\/\/127\.0\.0\.1:\d+\/good\/$/m);
    const stem = release.slice(0, -'.html'.length).replaceAll('.', '\\.');
    assert.match(
      output,
      new RegExp(
        `^GET http://127\\.0\\.0\\.1:\\d+/good/${stem}\\.html\\n {2}→ 307 http://127\\.0\\.0\\.1:\\d+/good/${stem}$`,
        'm',
      ),
    );
    // Three targets, each asked for identity, gzip and br on its own.
    assert.equal(output.match(/ok {4}\d+ bytes, SHA-256/g)?.length, 9);
    for (const coding of ['identity', 'gzip', 'br']) {
      assert.equal(output.match(new RegExp(`^Accept-Encoding: ${coding}$`, 'gm'))?.length, 3);
    }
    assert.match(output, /^PASS: /m);
    writeFileSync(sumsPath, checksums(digest, site.version));
    const fromSums = await run('scripts/verify-live.ts', [
      `${origin}/good/index.html`,
      sumsPath,
      '--headers',
      headersPath,
    ]);
    assert.equal(fromSums.code, 0, fromSums.output);
    // The media type is text/html, in any case, with at most a UTF-8 charset.
    // A comma inside one Location is part of its URL, and a compressed body
    // is checked as the browser decodes it.
    for (const mode of [
      'bare-type',
      'quoted',
      'comma-location',
      'encoded-location',
      'compressed',
      'gzipped',
      'gzip-options',
      'type-tab',
      // Browsers follow a redirect once its headers arrive.
      'stalled-redirect',
      'cut-redirect',
    ]) {
      const variant = await live(mode, '--timeout', '5');
      assert.equal(variant.code, 0, `${mode}: ${variant.output}`);
    }
    // identity, gzip and br, each on its own.
    assert.deepEqual([...offered].sort(), ['br', 'gzip', 'identity']);
  });

  test('fails on any difference in bytes, headers or the download', async () => {
    const cases: [mode: string, reason: RegExp][] = [
      ['missing', /is missing Permissions-Policy/],
      ['altered', /sends Content-Security-Policy: default-src 'self'/],
      ['duplicated', /sends Strict-Transport-Security: max-age=63072000, max-age=0/],
      ['cookie', /sets cookies \(__cf_bm\)/],
      // Node keeps 1,000 header fields by default and drops the rest unseen.
      ['many-fields-redirect', /\/many-fields-redirect\/index\.html sends 2 Location headers/],
      ['many-fields-cookie', /\/many-fields-cookie\/ sets cookies \(late\)/],
      // Responses that break the check's rules fail, rather than count as an
      // unreachable host.
      ['upgrade', /\/upgrade\/ answered 101, expected 200/],
      [
        'bad-location',
        /\/bad-location\/index\.html sends a Location that is not a URL: http:\/\/\[/,
      ],
      ['endless', /\/endless\/ sends more than 64 MiB/],
      [
        'huge-headers',
        /\/huge-headers\/ sends a response that does not parse \(HPE_HEADER_OVERFLOW\)/,
      ],
      [
        'tab-location',
        /\/tab-location\/index\.html sends a Location with a control character: \/tab-location\/a\?b\//,
      ],
      [
        'blob-location',
        /\/blob-location\/index\.html sends a Location that is not an http or https URL: blob:http:\/\/127\.0\.0\.1:\d+\/blob-location\/a\//,
      ],
      ['utf8-location', /\/utf8-location\/index\.html sends a Location with bytes outside ASCII/],
      [
        'latin1-location',
        /\/latin1-location\/index\.html sends a Location with bytes outside ASCII/,
      ],
      // Browsers refuse a redirect with two Location headers; fetch joins them.
      [
        'two-locations',
        /\/two-locations\/index\.html sends 2 Location headers \(\/two-locations\/a\/, \/two-locations\/b\/\)/,
      ],
      [
        'unknown-encoding',
        /\/unknown-encoding\/ sends Content-Encoding: x-passtale, not gzip or br alone/,
      ],
      [
        'gzip-identity',
        /\/gzip-identity\/ sends Content-Encoding: gzip, identity, not gzip or br alone/,
      ],
      ['gzip-comma', /\/gzip-comma\/ sends Content-Encoding: gzip,, not gzip or br alone/],
      ['x-gzip', /\/x-gzip\/ sends Content-Encoding: x-gzip, not gzip or br alone/],
      [
        'gzip-members',
        /\/gzip-members\/ sends a gzip body with data after the end of the first member/,
      ],
      ['gzip-junk', /\/gzip-junk\/ sends a gzip body with data after the end of the first member/],
      ['gzip-reserved', /\/gzip-reserved\/ sends a gzip body with reserved header flags set/],
      [
        'gzip-reserved-high',
        /\/gzip-reserved-high\/ sends a gzip body with reserved header flags set/,
      ],
      [
        'gzip-header-crc',
        /\/gzip-header-crc\/ sends a gzip body with a header checksum that does not match/,
      ],
      ['gzip-name-cut', /\/gzip-name-cut\/ sends a gzip body with a cut-off header/],
      ['gzip-nbsp', /\/gzip-nbsp\/ sends Content-Encoding: gzip\?, not gzip or br alone/],
      ['nbsp-br', /\/nbsp-br\/ sends Content-Encoding: \?br, not gzip or br alone/],
      ['type-nbsp', /\/type-nbsp\/ has Content-Type "text\/html\?", expected text\/html/],
      [
        'charset-nbsp',
        /\/charset-nbsp\/ has Content-Type "text\/html; charset=utf-8\?", expected text\/html/,
      ],
      ['csp-nbsp', /\/csp-nbsp\/ sends Content-Security-Policy: [^\n]*\?\n/],
      ['gzip-cut', /\/gzip-cut\/ sends a gzip body with a cut-off member/],
      ['gzip-broken', /\/gzip-broken\/ sends a gzip body with data that does not decode/],
      ['brotli-junk', /\/brotli-junk\/ sends a br body with data after the end of the stream/],
      // Each coding is checked on its own: a browser may get any of them.
      [
        'stale-gzip',
        /\/stale-gzip\/ serves \d+ bytes with SHA-256 [0-9a-f]{64}, expected [0-9a-f]{64} \(Accept-Encoding: gzip\)\n/,
      ],
      ['stale-br', /\/stale-br\/ is missing permissions-policy \(Accept-Encoding: br\)\n/i],
      ['tampered', /serves \d+ bytes with SHA-256 [0-9a-f]{64}, expected/],
      ['stale-download', /passtale-[\d.]+\.html serves \d+ bytes with SHA-256/],
      ['no-download', /passtale-[\d.]+\.html answered 404, expected 200/],
      ['plain', /has Content-Type "text\/plain", expected text\/html/],
      ['html-test', /has Content-Type "text\/html-test", expected text\/html/],
      ['latin1', /has Content-Type "text\/html; charset=windows-1252", expected text\/html/],
      ['two-charsets', /has Content-Type "text\/html; charset=utf-8; charset=ascii"/],
      ['attachment', /\/attachment\/ sends Content-Disposition: attachment/],
      // A Refresh header navigates away without changing a byte of the page.
      ['refresh', /\/refresh\/ sends Refresh: 0; url=https:\/\/example\.invalid\//],
      ['redirect-refresh', /\/redirect-refresh\/index\.html sends Refresh: 0; url=/],
      // A refresh meta element is part of the page, so the byte check catches it.
      ['meta-refresh', /\/meta-refresh\/ serves \d+ bytes with SHA-256 [0-9a-f]{64}, expected/],
      // The download link of each entry point counts, resolved where it ended up.
      ['index-moved', /\/index-moved\/live\/passtale-[\d.]+\.html answered 404, expected 200/],
      // Browsers stay on these responses whatever their Location says.
      ['status-300', /\/status-300\/ answered 300, expected 200/],
      ['status-399', /\/status-399\/ answered 399, expected 200/],
      ['redirect-cookie', /\/redirect-cookie\/index\.html sets cookies \(__cf_bm\)/],
      // Users download the file the page links to, relative to where it ended up.
      ['moved', /\/moved\/live\/passtale-[\d.]+\.html serves \d+ bytes with SHA-256/],
      ['offsite', /redirects to another origin: http:\/\/localhost/],
      ['loop', /redirects more than five times/],
      ['gone', /answered 404, expected 200/],
    ];
    // A few checks at a time: each is a node process making three requests per
    // file, and all of them at once take gigabytes.
    const results: Awaited<ReturnType<typeof live>>[] = [];
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < cases.length; i = next++) results[i] = await live(cases[i]![0]);
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    // Every case that did not fail as expected, so one run shows them all.
    const missed = cases.flatMap(([mode, reason], i) => {
      const { code, output } = results[i]!;
      return code === 1 && reason.test(output) && /^FAIL: /m.test(output) ? [] : [mode];
    });
    const outputs = results.map((result) => result.output).join('\n');
    assert.deepEqual(missed, [], `missed: ${missed.join(', ')}\n${outputs}`);
    const offsite = await run('scripts/verify-live.ts', [
      `${origin}/offsite-link/`,
      offsiteDigest,
      '--headers',
      headersPath,
    ]);
    assert.equal(offsite.code, 1, offsite.output);
    assert.match(
      offsite.output,
      /links its download to another origin: http:\/\/localhost:1\/x\.html/,
    );
    const fromIndex = await run('scripts/verify-live.ts', [
      `${origin}/index-moved/index.html`,
      digest,
      '--headers',
      headersPath,
    ]);
    assert.equal(fromIndex.code, 1, fromIndex.output);
    assert.match(fromIndex.output, /\/index-moved\/live\/passtale-[\d.]+\.html answered 404/);
    // Every page SHA256SUMS lists is checked, linked from the page or not.
    const unlinkedSums = join(scratch, 'SHA256SUMS-unlinked');
    writeFileSync(unlinkedSums, `${unlinkedDigest}  index.html\n${unlinkedDigest}  ${release}\n`);
    const unlinked = await run('scripts/verify-live.ts', [
      `${origin}/unlinked/`,
      unlinkedSums,
      '--headers',
      headersPath,
    ]);
    assert.equal(unlinked.code, 1, unlinked.output);
    assert.match(unlinked.output, /no download link in the page/);
    assert.match(unlinked.output, /passtale-[\d.]+\.html serves \d+ bytes with SHA-256/);
  });

  test('points out reporting headers without failing', async () => {
    const { code, output } = await live('reporting');
    assert.equal(code, 0, output);
    assert.match(output, /warn {2}.* also sends nel: /);
    // Redirects count too: a browser acts on their headers before the page loads.
    const redirect = await live('redirect-reporting');
    assert.equal(redirect.code, 0, redirect.output);
    assert.match(
      redirect.output,
      /warn {2}.*\/redirect-reporting\/index\.html also sends report-to: /,
    );
  });

  test('retries, then reports an unreachable host separately', async () => {
    const retried = await live('tampered', '--retries', '1', '--delay', '0');
    assert.equal(retried.code, 1);
    assert.match(retried.output, /Retrying in 0 s \(1 left\)/);

    // A host that hangs up on every connection, on a port this test keeps.
    const hangup = createTcpServer((socket) => socket.destroy());
    await new Promise<void>((ready) => hangup.listen(0, '127.0.0.1', ready));
    try {
      const { port } = hangup.address() as AddressInfo;
      const unreachable = await run('scripts/verify-live.ts', [
        `http://127.0.0.1:${port}/`,
        digest,
        '--headers',
        headersPath,
      ]);
      assert.equal(unreachable.code, 3, unreachable.output);
      assert.match(unreachable.output, /^UNREACHABLE: http:\/\/127\.0\.0\.1:\d+\/ \(\w+\)$/m);
    } finally {
      hangup.close();
    }

    // A host that takes the connection and never answers.
    const held: Socket[] = [];
    const silent = createTcpServer((socket) => void held.push(socket));
    await new Promise<void>((ready) => silent.listen(0, '127.0.0.1', ready));
    try {
      const { port } = silent.address() as AddressInfo;
      const timedOut = await run('scripts/verify-live.ts', [
        `http://127.0.0.1:${port}/`,
        digest,
        '--headers',
        headersPath,
        '--timeout',
        '1',
      ]);
      assert.equal(timedOut.code, 3, timedOut.output);
      assert.match(timedOut.output, /^UNREACHABLE: http:\/\/127\.0\.0\.1:\d+\/ \(TIMEOUT\)$/m);
    } finally {
      for (const socket of held) socket.destroy();
      silent.close();
    }
  });

  test('rejects unusable arguments before fetching anything', async () => {
    const usage = [
      [],
      ['http://example.com/', digest, '--headers', headersPath],
      ['https://user:pw@example.com/', digest, '--headers', headersPath],
      // Relative paths would resolve against the parent directory.
      [`${origin}/good`, digest, '--headers', headersPath],
      [`${origin}/good/page.html`, digest, '--headers', headersPath],
      [`${origin}/good/`, 'not-a-digest', '--headers', headersPath],
      [`${origin}/good/`, digest, '--headers', join(scratch, 'none')],
      [`${origin}/good/`, digest, '--headers', headersPath, '--retries', '-1'],
    ];
    for (const args of usage) {
      const { code, output } = await run('scripts/verify-live.ts', args);
      assert.equal(code, 2, `${args.join(' ')}: ${output}`);
      assert.match(output, /Usage: /);
    }
  });
});

describe('verify', () => {
  test('confirms a byte-identical download and explains a difference', async () => {
    const dir = join(scratch, 'downloads');
    mkdirSync(dir);
    const good = join(dir, release);
    writeFileSync(good, site.html);
    const ok = await run('scripts/verify.ts', [good]);
    assert.equal(ok.code, 0, ok.output);
    assert.match(ok.output, new RegExp(`build SHA-256 ${digest}`));
    assert.match(ok.output, /MATCH: byte for byte the build of this source/);

    const older = join(dir, 'passtale-0.0.1.html');
    const crlf = join(dir, 'passtale.html');
    writeFileSync(older, site.html.replace('</body>', '<script>steal()</script></body>'));
    writeFileSync(crlf, site.html.replace(/\n/g, '\r\n'));
    // A relative path is resolved from where the command was typed.
    const mixed = await run('scripts/verify.ts', [release, older, crlf, 'missing.html'], {
      env: cleanEnv({ INIT_CWD: dir }),
    });
    assert.equal(mixed.code, 2, mixed.output);
    const [, first, second, third, fourth] = mixed.output.split(/\n(?=\/)/);
    assert.match(first!, /MATCH/);
    assert.match(second!, /DIFFERENT[\s\S]*named for 0\.0\.1, but this checkout is/);
    assert.match(second!, /git checkout v0\.0\.1 && npm ci/);
    assert.match(third!, /DIFFERENT[\s\S]*differs only in line endings/);
    assert.doesNotMatch(third!, /named for/);
    assert.match(fourth!, /cannot read it \(ENOENT\)/);

    const different = await run('scripts/verify.ts', [older]);
    assert.equal(different.code, 1, different.output);
    assert.equal((await run('scripts/verify.ts', [])).code, 2);
  });

  test('suggests a checkout only for a file named like a release', async () => {
    const dir = join(scratch, 'odd-names');
    mkdirSync(dir);
    const names = [
      // A browser's name for a second download of the same file.
      'passtale-9.9.9 (1).html',
      'passtale-1.0;curl x|sh;.html',
      'passtale-$(id).html',
      'passtale-01.2.3.html',
      'passtale-1.2.3\x1b[2J.html',
    ];
    for (const name of names) writeFileSync(join(dir, name), `${site.html}<!-- other -->`);
    const { code, output } = await run(
      'scripts/verify.ts',
      names.map((name) => join(dir, name)),
    );
    assert.equal(code, 1, output);
    const reports = output.split(/\n(?=\/)/).slice(1);
    assert.equal(reports.length, names.length, output);
    assert.match(reports[0]!, /named for 9\.9\.9, [\s\S]*Run git checkout v9\.9\.9 && npm ci/);
    for (const report of reports.slice(1)) {
      assert.match(report, /DIFFERENT/);
      assert.doesNotMatch(report, /git checkout|named for/);
    }
    assert.doesNotMatch(output, /\x1b/);
  });
});

describe('release-files', () => {
  const dist = join(scratch, 'dist');
  const make = (extra: Record<string, string> = {}) => {
    rmSync(dist, { recursive: true, force: true });
    mkdirSync(dist);
    const files = {
      'index.html': site.html,
      [release]: site.html,
      _headers: headersFile(site.headers),
      SHA256SUMS: checksums(digest, site.version),
      ...extra,
    };
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dist, name), content);
  };
  const stageArgs = (out: string) => [
    dist,
    '--version',
    site.version,
    '--site',
    join(out, 'site'),
    '--release',
    join(out, 'release'),
  ];

  test('stages the site without the checksum file and a release with its own', async () => {
    make();
    const out = mkdtempSync(join(scratch, 'staged-'));
    const outputs = join(out, 'github-output');
    writeFileSync(outputs, '');
    const { code, output } = await run('scripts/release-files.ts', stageArgs(out), {
      env: cleanEnv({ GITHUB_OUTPUT: outputs }),
    });
    assert.equal(code, 0, output);
    assert.match(
      readFileSync(outputs, 'utf8'),
      new RegExp(`^html=${digest}\\nheaders=[0-9a-f]{64}\\nmanifest=[0-9a-f]{64}\\n$`),
    );
    assert.deepEqual(readdirSync(join(out, 'site')).sort(), ['_headers', 'index.html', release]);
    const headersAsset = headersName(site.version);
    assert.deepEqual(readdirSync(join(out, 'release')).sort(), [
      'SHA256SUMS',
      headersAsset,
      release,
    ]);
    assert.equal(readFileSync(join(out, 'release/SHA256SUMS'), 'utf8'), `${digest}  ${release}\n`);
    assert.equal(
      readFileSync(join(out, 'release', headersAsset), 'utf8'),
      headersFile(site.headers),
    );
    assert.equal(readFileSync(join(out, 'site', release), 'utf8'), site.html);
  });

  test('refuses build output that is not exactly one release', async () => {
    const cases: [extra: Record<string, string>, reason: RegExp][] = [
      [{ 'extra.js': '' }, /holds .*extra\.js/],
      [{ [release]: `${site.html} ` }, /differs from index\.html/],
      [{ SHA256SUMS: `${digest}  index.html\n` }, /SHA256SUMS does not list both pages/],
    ];
    for (const [extra, reason] of cases) {
      make(extra);
      const { code, output } = await run('scripts/release-files.ts', [
        dist,
        '--version',
        site.version,
      ]);
      assert.equal(code, 1, output);
      assert.match(output, reason);
    }
    make();
    const wrong = await run('scripts/release-files.ts', [dist, '--version', '9.9.9']);
    assert.equal(wrong.code, 1, wrong.output);
    assert.equal((await run('scripts/release-files.ts', [dist])).code, 2);
  });

  // A copy of the project to build, sharing the installed dependencies.
  const project = () => {
    const dir = mkdtempSync(join(scratch, 'project-'));
    for (const path of ['src', 'scripts', 'package.json', 'tsconfig.json', 'LICENSE']) {
      cpSync(path, join(dir, path), { recursive: true });
    }
    symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'dir');
    return dir;
  };

  // Nothing an earlier build or anyone else left in dist may stay there, where
  // deploying dist would publish it with the release: not the page of an
  // earlier version, nor one under an earlier name of the app.
  test('a build leaves exactly its own files in dist', async () => {
    const dir = project();
    const dist = join(dir, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    const stale = [
      'passtale-0.9.0.html',
      'passtale-0.10.12.html',
      'formername-1.0.0.html',
      'passtale-0.9.0-headers.txt',
      'notes.txt',
      '.DS_Store',
      'assets/old.js',
      'SHA256SUMS',
    ];
    for (const name of stale) writeFileSync(join(dist, name), 'old');
    // Files elsewhere that names in dist link to keep their content: the build
    // creates its files new instead of writing through a link.
    const symbolic = join(dir, 'symbolic.html');
    const hard = join(dir, 'hard.html');
    writeFileSync(symbolic, 'old');
    writeFileSync(hard, 'old');
    symlinkSync(symbolic, join(dist, 'index.html'));
    linkSync(hard, join(dist, release));
    const { code, output } = await run(join(dir, 'scripts/build.ts'), [], { cwd: dir });
    assert.equal(code, 0, output);
    assert.deepEqual(readdirSync(dist).sort(), ['SHA256SUMS', '_headers', 'index.html', release]);
    for (const name of ['index.html', release]) {
      assert.ok(lstatSync(join(dist, name)).isFile(), name);
      assert.equal(readFileSync(join(dist, name), 'utf8'), site.html, name);
    }
    assert.equal(readFileSync(symbolic, 'utf8'), 'old');
    assert.equal(readFileSync(hard, 'utf8'), 'old');
    assert.equal(releaseFiles(dist, site.version).html, digest);
  });

  // Through a link, emptying dist would delete a directory that is not the build's.
  test('a build refuses a dist that is a link or a file, and changes nothing', async () => {
    const dir = project();
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(join(elsewhere, 'folder'), { recursive: true });
    writeFileSync(join(elsewhere, 'sentinel.txt'), 'keep');
    writeFileSync(join(elsewhere, 'folder/inner.txt'), 'keep');
    symlinkSync(elsewhere, join(dir, 'dist'), 'dir');
    const linked = await run(join(dir, 'scripts/build.ts'), [], { cwd: dir });
    assert.equal(linked.code, 1, linked.output);
    assert.match(linked.output, /dist must be a directory, not a link or a file/);
    assert.deepEqual(readdirSync(elsewhere, { recursive: true }).sort(), [
      'folder',
      'folder/inner.txt',
      'sentinel.txt',
    ]);
    assert.equal(readFileSync(join(elsewhere, 'sentinel.txt'), 'utf8'), 'keep');
    assert.equal(readFileSync(join(elsewhere, 'folder/inner.txt'), 'utf8'), 'keep');
    rmSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist'), 'keep');
    const file = await run(join(dir, 'scripts/build.ts'), [], { cwd: dir });
    assert.equal(file.code, 1, file.output);
    assert.match(file.output, /dist must be a directory, not a link or a file/);
    assert.equal(readFileSync(join(dir, 'dist'), 'utf8'), 'keep');
  });
});

const hasSshKeygen = (() => {
  try {
    execFileSync('ssh-keygen', ['-?'], { stdio: 'ignore' });
    return true;
  } catch (error) {
    // ssh-keygen exits non-zero for -?, but it exists.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
})();

test('the newest other release decides which versions may follow', () => {
  assert.equal(newestOtherRelease('v1.2.3', []), null);
  assert.equal(newestOtherRelease('v1.2.3', ['v1.2.3', '']), null);
  assert.equal(newestOtherRelease('v1.2.3', ['v1.2.9', 'v1.2.10', 'nightly', 'v1.3']), 'v1.2.10');
  assert.equal(newestOtherRelease('v2.0.0', ['v1.9.9', 'v10.0.0', 'v2.0.0']), 'v10.0.0');
});

// Software stand-ins for FIDO security keys. node:crypto signs in the format a
// security key returns (OpenSSH PROTOCOL.u2f) and reports whatever flags a test
// asks for, so the real git verify-tag and ssh-keygen -Y verify check these
// signatures without hardware.
type SecurityKey = { type: string; blob: Buffer; sign: (data: Buffer) => Buffer };
const SK_APPLICATION = 'ssh:';

function sshUint32(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function sshString(data: string | Uint8Array) {
  const bytes = typeof data === 'string' ? Buffer.from(data) : data;
  return Buffer.concat([sshUint32(bytes.length), bytes]);
}

// An unsigned big-endian number as an SSH mpint: no leading zero bytes, except
// one that keeps the top bit clear.
function sshMpint(bytes: Buffer) {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const value = bytes.subarray(start);
  return sshString(value[0]! & 0x80 ? Buffer.concat([Buffer.of(0), value]) : value);
}

function securityKey(algorithm: 'ed25519' | 'p256'): SecurityKey {
  if (algorithm === 'ed25519') {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const type = 'sk-ssh-ed25519@openssh.com';
    const point = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
    return {
      type,
      blob: Buffer.concat([sshString(type), sshString(point), sshString(SK_APPLICATION)]),
      sign: (data) => sshString(sign(null, data, privateKey)),
    };
  }
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const type = 'sk-ecdsa-sha2-nistp256@openssh.com';
  const point = Buffer.concat([
    Buffer.of(4),
    Buffer.from(x!, 'base64url'),
    Buffer.from(y!, 'base64url'),
  ]);
  return {
    type,
    blob: Buffer.concat([
      sshString(type),
      sshString('nistp256'),
      sshString(point),
      sshString(SK_APPLICATION),
    ]),
    sign: (data) => {
      const rs = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return sshString(Buffer.concat([sshMpint(rs.subarray(0, 32)), sshMpint(rs.subarray(32))]));
    },
  };
}

// An SSHSIG blob over a tag payload, as ssh-keygen -Y sign makes it with a
// security key that reports these flags. extra goes after the counter.
function sshsig(
  key: SecurityKey,
  payload: string,
  { flags = 0x05, version = 1, namespace = 'git', extra = Buffer.alloc(0) } = {},
) {
  const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest();
  const signed = Buffer.concat([
    Buffer.from('SSHSIG'),
    sshString(namespace),
    sshString(''),
    sshString('sha512'),
    sshString(createHash('sha512').update(payload).digest()),
  ]);
  const counter = 42;
  const signature = key.sign(
    Buffer.concat([sha256(SK_APPLICATION), Buffer.of(flags), sshUint32(counter), sha256(signed)]),
  );
  return Buffer.concat([
    Buffer.from('SSHSIG'),
    sshUint32(version),
    sshString(key.blob),
    sshString(namespace),
    sshString(''),
    sshString('sha512'),
    sshString(
      Buffer.concat([sshString(key.type), signature, Buffer.of(flags), sshUint32(counter), extra]),
    ),
  ]);
}

const armor = (blob: Buffer) =>
  `-----BEGIN SSH SIGNATURE-----\n${blob.toString('base64').replace(/.{70}(?=.)/g, '$&\n')}\n-----END SSH SIGNATURE-----\n`;

test('reads the flags only from a security key signature it parses exactly', () => {
  const key = securityKey('ed25519');
  const payload = `object ${'0'.repeat(40)}\ntype commit\ntag v1.0.0\n\nv1.0.0\n`;
  const signed = (blob: Buffer) => `${payload}${armor(blob)}`;
  const check = (object: string, verified = fingerprint(key.blob)) =>
    checkSecurityKeySignature('v1.0.0', object, verified);
  const rejects = (object: string, reason: RegExp, verified?: string, note?: string) =>
    assert.throws(
      () => check(object, verified),
      (error) => error instanceof Rejected && reason.test(error.message),
      note,
    );

  const good = sshsig(key, payload);
  const accepted = { type: 'sk-ssh-ed25519@openssh.com', flags: 0x05, counter: 42 };
  assert.deepEqual(check(signed(good)), accepted);
  assert.deepEqual(check(signed(good).trimEnd()), accepted);
  const backup = securityKey('p256');
  assert.deepEqual(
    checkSecurityKeySignature(
      'v1.0.0',
      signed(sshsig(backup, payload, { flags: 0x25 })),
      fingerprint(backup.blob),
    ),
    { type: 'sk-ecdsa-sha2-nistp256@openssh.com', flags: 0x25, counter: 42 },
  );

  // The flags count only if the key read here is the key git verified.
  rejects(
    signed(good),
    /^v1\.0\.0 carries a signature by SHA256:[\w+/]{43}, not by the key git verified \(SHA256:[\w+/]{43}\)$/,
    fingerprint(backup.blob),
  );
  rejects(
    signed(sshsig(key, payload, { flags: 0x01 })),
    /^v1\.0\.0 carries a signature that does not confirm user verification$/,
  );
  rejects(
    signed(sshsig(key, payload, { namespace: 'file' })),
    /^v1\.0\.0 is signed for the namespace "file", not "git"$/,
  );
  const plain = {
    ...key,
    type: 'ssh-ed25519',
    blob: Buffer.concat([sshString('ssh-ed25519'), sshString(Buffer.alloc(32, 1))]),
  };
  rejects(
    signed(sshsig(plain, payload)),
    /^v1\.0\.0 carries a signature that does not use a supported FIDO security key type \(its key type is ssh-ed25519\)$/,
    fingerprint(plain.blob),
  );

  const malformed = /^v1\.0\.0 has a malformed SSH signature: /;
  for (let length = 0; length < good.length; length++) {
    rejects(signed(good.subarray(0, length)), malformed, undefined, `cut to ${length} bytes`);
  }
  rejects(signed(Buffer.concat([good, Buffer.of(0)])), /: bytes follow its last field$/);
  rejects(signed(sshsig(key, payload, { extra: Buffer.of(0) })), /: bytes follow its last field$/);
  rejects(signed(Buffer.concat([Buffer.from('SSHSIH'), good.subarray(6)])), /: it does not start/);
  rejects(signed(sshsig(key, payload, { version: 2 })), /: it is SSHSIG version 2, not 1$/);
  rejects(
    signed(sshsig({ ...key, type: backup.type }, payload)),
    /: a sk-ecdsa-sha2-nistp256@openssh\.com signature does not fit a sk-ssh-ed25519@openssh\.com key$/,
  );
  const text = signed(good);
  for (const object of [
    payload,
    text.replaceAll('\n', '\r\n'),
    text.replace('-----END SSH SIGNATURE-----\n', ''),
    text.replace('\n-----END', '\n\n-----END'),
    text.replace('\n-----END', '\nAA==\n-----END'),
    `${text}trailing\n`,
    `${text}-----BEGIN PGP SIGNATURE-----\n-----END PGP SIGNATURE-----\n`,
  ]) {
    rejects(object, malformed, undefined, JSON.stringify(object.slice(payload.length)));
  }
});

describe('verify-tag', { skip: !hasSshKeygen && 'ssh-keygen is not installed' }, () => {
  const repo = join(scratch, 'repo');
  const keys = join(scratch, 'keys');
  const none = join(scratch, 'released-none');
  const env = cleanEnv({
    GIT_AUTHOR_NAME: 'Maintainer',
    GIT_AUTHOR_EMAIL: 'maintainer@example.invalid',
    GIT_COMMITTER_NAME: 'Maintainer',
    GIT_COMMITTER_EMAIL: 'maintainer@example.invalid',
  });
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const securityKeys = {
    maintainer: securityKey('ed25519'),
    backup: securityKey('p256'),
    stranger: securityKey('ed25519'),
  };
  const signer = (name: string) =>
    `${name}@example.invalid namespaces="git" ${readFileSync(join(keys, `${name}.pub`), 'utf8').trim()}\n`;
  const commit = (version: string, signers?: string) => {
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'passtale', version }));
    if (signers !== undefined) writeFileSync(join(repo, '.github/allowed_signers'), signers);
    git('add', '-A');
    git('commit', '-q', '-m', `Version ${version}`);
    return git('rev-parse', 'HEAD');
  };
  type TagOptions = {
    object?: string;
    type?: string;
    message?: string;
    flags?: number;
    version?: number;
    edit?: (armored: string) => string;
  };
  // Writes a tag object signed by a software security key and points
  // refs/tags/<tag> at it, as git tag -s does with a hardware one. edit
  // changes the armored signature after signing.
  const signTag = (
    tag: string,
    key: keyof typeof securityKeys,
    {
      object = git('rev-parse', 'HEAD'),
      type = 'commit',
      message = tag,
      edit = (armored) => armored,
      ...signature
    }: TagOptions = {},
  ) => {
    const tagger = `Maintainer <maintainer@example.invalid> ${Math.floor(Date.now() / 1000)} +0000`;
    const payload = `object ${object}\ntype ${type}\ntag ${tag}\ntagger ${tagger}\n\n${message}\n`;
    const id = execFileSync('git', ['hash-object', '-t', 'tag', '-w', '--stdin'], {
      cwd: repo,
      env,
      encoding: 'utf8',
      input: payload + edit(armor(sshsig(securityKeys[key], payload, signature))),
    }).trim();
    git('update-ref', `refs/tags/${tag}`, id);
  };
  const verify = (args: string[], input?: string) =>
    run(resolve('scripts/verify-tag.ts'), args, {
      cwd: repo,
      env,
      ...(input === undefined ? {} : { input }),
    });
  let main = '';
  let release9 = '';
  // An allowed signers file before its first key is added: comments only.
  const placeholder =
    '# PLACEHOLDER: no key is listed yet.\n#\n# <email> namespaces="git" <key type> <base64 public key>\n';

  before(() => {
    mkdirSync(keys);
    for (const [name, key] of Object.entries(securityKeys)) {
      writeFileSync(
        join(keys, `${name}.pub`),
        `${key.type} ${key.blob.toString('base64')} ${name}\n`,
      );
    }
    // A key without a security key, which git tag -s signs with.
    execFileSync('ssh-keygen', [
      '-q',
      '-t',
      'ed25519',
      '-N',
      '',
      '-C',
      'plain',
      '-f',
      join(keys, 'plain'),
    ]);
    writeFileSync(none, '');
    mkdirSync(join(repo, '.github'), { recursive: true });
    git('init', '-q', '-b', 'main');
    main = commit('1.2.3', `# Release signers\n${signer('maintainer')}${signer('backup')}`);
    signTag('v1.2.3', 'maintainer');
    signTag('v1.2.4', 'maintainer');
    signTag('v1.2.5', 'stranger');
    git('tag', 'v1.2.6');
    git('tag', '-a', 'v1.2.7', '-m', 'unsigned');
    git('switch', '-q', '-c', 'side');
    commit('2.0.0');
    signTag('v2.0.0', 'maintainer');
    // A commit that lists its own signer: the key list of a tag's tree must not count.
    git('switch', '-q', '-c', 'self-signed', 'main');
    commit('3.0.0', signer('stranger'));
    signTag('v3.0.0', 'stranger');
    git('switch', '-q', '-c', 'placeholder', 'main');
    commit('4.0.0', placeholder);
    // A good signature made for another tag name, under a release ref, at a
    // commit whose version matches that ref: only the name check catches it.
    git('switch', '-q', '-c', 'renamed', 'main');
    commit('5.0.0');
    signTag('candidate-5.0.0', 'maintainer');
    git('update-ref', 'refs/tags/v5.0.0', git('rev-parse', 'refs/tags/candidate-5.0.0'));
    // A signed tag of a tree instead of a commit.
    signTag('v6.0.0', 'maintainer', { object: git('rev-parse', 'main^{tree}'), type: 'tree' });
    // Names that shadow the remote branch: git looks up a short name such as
    // origin/main in refs/tags/ and refs/heads/ before refs/remotes/.
    git('update-ref', 'refs/remotes/origin/main', main);
    git('switch', '-q', '-c', 'shadow', 'main');
    const shadow = commit('7.0.0', signer('stranger'));
    signTag('v7.0.0', 'stranger');
    git('tag', 'origin/main', shadow);
    git('branch', 'origin/main', shadow);
    // A listed key without a security key, signing an otherwise good release.
    git('switch', '-q', '-c', 'plain', 'main');
    commit('8.0.0', `# Release signers\n${signer('maintainer')}${signer('plain')}`);
    git(
      '-c',
      'gpg.format=ssh',
      '-c',
      `user.signingkey=${join(keys, 'plain')}`,
      'tag',
      '-s',
      'v8.0.0',
      '-m',
      'v8.0.0',
    );
    // A good release whose tag the signature tests sign again in many ways.
    git('switch', '-q', '-c', 'release-9', 'main');
    release9 = commit('9.0.0');
    git('switch', '-q', 'main');
  });

  test('takes the trusted branch by its full name, which no tag or branch can shadow', async () => {
    const shadowed = await verify(['v7.0.0', '--released', none]);
    assert.equal(shadowed.code, 1, shadowed.output);
    assert.match(shadowed.output, /no good signature by an allowed key[\s\S]*No principal matched/);
    const good = await verify(['v1.2.3', '--released', none]);
    assert.equal(good.code, 0, good.output);
    assert.match(
      good.output,
      new RegExp(`^ {2}trusted {3}refs/remotes/origin/main at ${main}$`, 'm'),
    );
    const short = await verify(['v1.2.3', '--released', none, '--trusted', 'origin/main']);
    assert.equal(short.code, 2, short.output);
    assert.match(short.output, /a full ref name/);
  });

  test('accepts an annotated tag signed by a key from the trusted branch', async () => {
    const outputs = join(scratch, 'github-output');
    writeFileSync(outputs, '');
    const { code, output } = await run(
      resolve('scripts/verify-tag.ts'),
      ['v1.2.3', '--released', none, '--trusted', 'refs/heads/main', '--commit', main],
      { cwd: repo, env: { ...env, GITHUB_OUTPUT: outputs } },
    );
    assert.equal(code, 0, output);
    assert.match(output, /signed by maintainer@example\.invalid \(ED25519-SK SHA256:/);
    assert.match(output, /^ {12}the signing key reported user presence and user verification$/m);
    assert.match(output, new RegExp(`^ {2}trusted {3}refs/heads/main at ${main}$`, 'm'));
    assert.match(
      output,
      /^ {2}tagger {4}Maintainer <maintainer@example\.invalid>, \d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d{4}$/m,
    );
    assert.equal(readFileSync(outputs, 'utf8'), `version=1.2.3\ncommit=${main}\n`);
    const side = await verify(['v2.0.0', '--released', none, '--trusted', 'refs/heads/side']);
    assert.equal(side.code, 0, side.output);
    const byId = await verify(['v1.2.3', '--released', none, '--trusted', main]);
    assert.equal(byId.code, 0, byId.output);
  });

  test('reads the keys from the trusted ref, never from the tagged commit', async () => {
    const trusted = await verify(['v3.0.0', '--released', none, '--trusted', 'refs/heads/main']);
    assert.equal(trusted.code, 1, trusted.output);
    assert.match(trusted.output, /no good signature by an allowed key[\s\S]*No principal matched/);
    // Reading the list from the tag itself would have let the stranger in.
    const selfListed = await verify([
      'v3.0.0',
      '--released',
      none,
      '--trusted',
      'refs/tags/v3.0.0',
    ]);
    assert.equal(selfListed.code, 0, selfListed.output);
  });

  test('fails closed while the trusted key list is still the placeholder', async () => {
    assert.deepEqual(signerEntries(placeholder), []);
    assert.deepEqual(signerEntries(`${placeholder}\n  ${signer('maintainer')}`), [
      signer('maintainer').trim(),
    ]);
    const { code, output } = await verify([
      'v1.2.3',
      '--released',
      none,
      '--trusted',
      'refs/heads/placeholder',
    ]);
    assert.equal(code, 1, output);
    assert.match(
      output,
      /at refs\/heads\/placeholder lists no signing key, so no tag can be trusted/,
    );
    const missing = await verify([
      'v1.2.3',
      '--released',
      none,
      '--trusted',
      'refs/heads/no-such-branch',
    ]);
    assert.equal(missing.code, 1, missing.output);
    assert.match(missing.output, /There is no commit refs\/heads\/no-such-branch/);
  });

  test('accepts only versions newer than every other published release', async () => {
    const check = (released: string) =>
      verify(['v1.2.3', '--released', '-', '--trusted', 'refs/heads/main'], released);
    for (const released of ['', 'v1.2.3\n', 'v1.2.2\nv1.0.0\nnightly\n']) {
      const { code, output } = await check(released);
      assert.equal(code, 0, `${JSON.stringify(released)}: ${output}`);
    }
    assert.match(
      (await check('v1.2.2\n')).output,
      /^ {2}version {3}1\.2\.3, newer than v1\.2\.2$/m,
    );
    // The list can hold this tag alone, as when the monitor checks the release.
    for (const released of ['', 'v1.2.3\n']) {
      const { output } = await check(released);
      assert.match(output, /^ {2}version {3}1\.2\.3, no other release in the list given$/m);
    }
    for (const [released, newest] of [
      ['v1.3.0\n', 'v1.3.0'],
      ['v1.2.9\nv1.2.10\n', 'v1.2.10'],
      ['v1.2.3\nv1.2.3\nv2.0.0\n', 'v2.0.0'],
    ]) {
      const { code, output } = await check(released!);
      assert.equal(code, 1, output);
      assert.match(output, new RegExp(`not newer than the published release ${newest}`));
    }
    // Without the list, an old signed tag could be released again.
    const unknown = await verify(['v1.2.3', '--trusted', 'refs/heads/main']);
    assert.equal(unknown.code, 2, unknown.output);
    assert.match(unknown.output, /--released is required/);
    const unreadable = await verify(['v1.2.3', '--released', join(scratch, 'nope')]);
    assert.equal(unreadable.code, 2, unreadable.output);
  });

  test('rejects every other tag', async () => {
    const cases: [args: string[], reason: RegExp][] = [
      [['v1.2.4'], /does not match the package\.json version 1\.2\.3/],
      [['v1.2.5'], /no good signature by an allowed key[\s\S]*No principal matched/],
      [['v1.2.6'], /lightweight tag/],
      [['v1.2.7'], /no good signature by an allowed key/],
      [['v9.9.9'], /There is no tag v9\.9\.9/],
      [['release-1'], /not a release tag name/],
      [['v1.2.3-rc.1'], /not a release tag name/],
      [['v2.0.0'], /points to a commit that is not on refs\/heads\/main/],
      [['v1.2.3', '--commit', '0'.repeat(40)], /points to [0-9a-f]{40}, not to 0{40}/],
      [['v5.0.0'], /refs\/tags\/v5\.0\.0 holds a tag object named candidate-5\.0\.0, not v5\.0\.0/],
      [['v6.0.0'], /v6\.0\.0 points to a tree, not a commit/],
    ];
    for (const [args, reason] of cases) {
      const { code, output } = await verify([
        ...args,
        '--released',
        none,
        '--trusted',
        'refs/heads/main',
      ]);
      assert.equal(code, 1, `${args.join(' ')}: ${output}`);
      assert.match(output, reason, args.join(' '));
    }
    assert.equal((await verify([])).code, 2);
  });

  test('accepts a signature only if it reports user presence and user verification', async () => {
    const check = (key: keyof typeof securityKeys, options: TagOptions) => {
      signTag('v9.0.0', key, { object: release9, ...options });
      return verify(['v9.0.0', '--released', none, '--trusted', 'refs/heads/release-9']);
    };
    const neither =
      /^Rejected: v9\.0\.0 carries a signature that does not confirm user presence or user verification$/m;
    for (const [key, type] of [
      ['maintainer', 'ED25519-SK'],
      ['backup', 'ECDSA-SK'],
    ] as const) {
      // Flags besides user presence and user verification change nothing.
      for (const flags of [0x05, 0xff]) {
        const { code, output } = await check(key, { flags });
        assert.equal(code, 0, output);
        assert.match(output, new RegExp(`signed by ${key}@example\\.invalid \\(${type} SHA256:`));
        assert.match(
          output,
          /^ {12}the signing key reported user presence and user verification$/m,
        );
      }
      for (const [flags, reason] of [
        [0x01, /^Rejected: v9\.0\.0 carries a signature that does not confirm user verification$/m],
        [0x04, /^Rejected: v9\.0\.0 carries a signature that does not confirm user presence$/m],
        [0x00, neither],
        [0xfa, neither],
      ] as const) {
        const { code, output } = await check(key, { flags });
        assert.equal(code, 1, `${key} 0x${flags.toString(16)}: ${output}`);
        assert.match(output, reason, `${key} 0x${flags.toString(16)}`);
      }
    }
    // git verifies the last signature block of a tag object, so a good
    // signature copied into the message above it does not count.
    signTag('v9.0.0', 'maintainer', { object: release9 });
    const good = git('cat-file', 'tag', 'v9.0.0');
    const copied = await check('maintainer', {
      flags: 0x01,
      message: `v9.0.0\n\n${good.slice(good.indexOf('-----BEGIN SSH SIGNATURE-----'))}`,
    });
    assert.equal(copied.code, 1, copied.output);
    assert.match(
      copied.output,
      /v9\.0\.0 carries a signature that does not confirm user verification/,
    );
  });

  test('rejects a listed key that is not of a supported FIDO security key type', async () => {
    // allowed_signers cannot require a security key, so git accepts the signature.
    const allowed = join(scratch, 'plain-signers');
    writeFileSync(allowed, git('show', 'refs/heads/plain:.github/allowed_signers'));
    const accepted = spawnSync(
      'git',
      ['-c', `gpg.ssh.allowedSignersFile=${allowed}`, 'verify-tag', 'v8.0.0'],
      { cwd: repo, env, encoding: 'utf8' },
    );
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.match(
      accepted.stderr,
      /Good "git" signature for plain@example\.invalid with ED25519 key/,
    );
    const { code, output } = await verify([
      'v8.0.0',
      '--released',
      none,
      '--trusted',
      'refs/heads/plain',
    ]);
    assert.equal(code, 1, output);
    assert.match(
      output,
      /^Rejected: v8\.0\.0 carries a signature that does not use a supported FIDO security key type \(its key type is ssh-ed25519\)$/m,
    );
  });

  test('fails closed on a signature it cannot read the way ssh-keygen did', async () => {
    const check = (options: TagOptions) => {
      signTag('v9.0.0', 'maintainer', { object: release9, ...options });
      return verify(['v9.0.0', '--released', none, '--trusted', 'refs/heads/release-9']);
    };
    // ssh-keygen ignores what follows the END line and accepts SSHSIG version 0.
    // Neither is covered by the signature, so git verify-tag accepts both.
    for (const [options, reason] of [
      [
        { edit: (armored: string) => `${armored}trailing\n` },
        /^Rejected: v9\.0\.0 has a malformed SSH signature: it is not base64 lines between a BEGIN and an END line$/m,
      ],
      [
        { version: 0 },
        /^Rejected: v9\.0\.0 has a malformed SSH signature: it is SSHSIG version 0, not 1$/m,
      ],
    ] as const) {
      const { code, output } = await check(options);
      assert.equal(code, 1, output);
      assert.match(output, reason);
    }
    // A cut signature does not get past git verify-tag.
    const cut = await check({
      edit: (armored) => armored.replace(/\n[^\n]*\n-----END/, '\n-----END'),
    });
    assert.equal(cut.code, 1, cut.output);
    assert.match(cut.output, /v9\.0\.0 has no good signature by an allowed key/);
  });
});

describe('release configuration', () => {
  const readWorkflows = (dir: string) =>
    readdirSync(dir)
      .filter((name) => /\.ya?ml$/i.test(name))
      .map((name) => [name, readFileSync(join(dir, name), 'utf8')] as const);
  const workflows = readWorkflows('.github/workflows');
  const releaseYml = workflows.find(([name]) => name === 'release.yml')![1];

  test('workflows start without permissions and pin every action to a commit', () => {
    assert.deepEqual(workflows.map(([name]) => name).sort(), [
      'ci.yml',
      'monitor.yml',
      'release.yml',
    ]);
    for (const [name, text] of workflows) {
      assert.match(text, /^permissions: \{\}$/m, name);
      assert.doesNotMatch(text, /pull_request_target|workflow_run/, name);
      for (const [line] of text.matchAll(/^\s*(?:- )?uses: .*$/gm)) {
        assert.match(
          line,
          /uses: (?:[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(?:\.\d+)*|docker:\/\/[\w./-]+@sha256:[0-9a-f]{64})$/,
          `${name}: ${line.trim()}`,
        );
      }
      const checkouts = text.match(/uses: actions\/checkout@/g)?.length ?? 0;
      const persisted = text.match(/persist-credentials: false/g)?.length ?? 0;
      assert.equal(persisted, checkouts, `${name}: every checkout drops its credentials`);
    }
  });

  // Expressions expand before the shell parses a script, so a tag name or
  // branch name could become code. Values reach scripts through env instead.
  test('no workflow expression is expanded inside a run script', () => {
    for (const [name, text] of workflows) {
      const lines = text.split('\n');
      for (const [i, line] of lines.entries()) {
        const step = /^(\s*)(?:- )?run: ?(.*)$/.exec(line);
        if (!step) continue;
        const indent = step[1]!.length;
        const script = [step[2]!];
        for (const next of lines.slice(i + 1)) {
          if (next.trim() && next.search(/\S/) <= indent) break;
          script.push(next);
        }
        assert.doesNotMatch(script.join('\n'), /\$\{\{/, `${name} line ${i + 1}`);
      }
    }
  });

  // Every string of a workflow, with the keys that lead to it.
  function* strings(value: Yaml, path: string[] = []): Generator<[string[], string]> {
    if (typeof value === 'string') yield [path, value];
    else for (const [key, item] of Object.entries(value)) yield* strings(item, [...path, key]);
  }
  // Where each workflow reads from an expression context such as vars or
  // secrets: inside ${{ … }}, or anywhere in an if:, which GitHub reads as an
  // expression without one. The context counts wherever its name stands on its
  // own outside a string, so toJSON(secrets) reads every secret.
  const reads = (context: string) =>
    workflows.flatMap(([name, text]) =>
      [...strings(workflowOf(text))]
        .filter(([path, value]) =>
          (path.at(-1) === 'if' ? [value] : (value.match(/\$\{\{[\s\S]*?\}\}/g) ?? [])).some(
            (expression) =>
              new RegExp(String.raw`(?<![\w.-])${context}\b`).test(
                expression.replace(/'(?:[^']|'')*'/g, "''"),
              ),
          ),
        )
        .map(([path, value]) => `${name} ${path.join('.')}: ${value}`),
    );

  // GitHub prints each step's env at the top of its log, and the logs of a public
  // repository are public. A configuration variable appears there in clear; a
  // secret is masked, so the deploy reads the Cloudflare account ID as one too.
  test('no workflow reads a configuration variable', () => {
    assert.deepEqual(reads('vars'), []);
  });

  // Only after the required reviewer approves does the deploy job get the
  // secrets of the production environment, and only its Deploy step reads them.
  test('only the Deploy step reads secrets, those of the production environment', () => {
    const { deploy } = jobs('release.yml');
    assert.equal((deploy!.environment as { name?: Yaml }).name, 'production');
    const step = deploy!.steps!.findIndex((step) => step.name === 'Deploy');
    const { env } = deploy!.steps![step]!;
    assert.equal(env?.CLOUDFLARE_API_TOKEN, '${{ secrets.CLOUDFLARE_API_TOKEN }}');
    assert.equal(env?.CLOUDFLARE_ACCOUNT_ID, '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}');
    const deployEnv = `release.yml jobs.deploy.steps.${step}.env`;
    assert.deepEqual(reads('secrets'), [
      `${deployEnv}.CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}`,
      `${deployEnv}.CLOUDFLARE_ACCOUNT_ID: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}`,
    ]);
  });

  // The workflow itself still comes from the tagged commit; see docs/RELEASING.md.
  test('the tag is checked with the verifier and keys of the protected branch', () => {
    assert.match(releaseYml, /ref: main\n\s+path: trusted\n/);
    assert.match(
      releaseYml,
      /node \.\.\/trusted\/scripts\/verify-tag\.ts "\$TAG" --released "\$RUNNER_TEMP\/released" \\\n\s+--trusted refs\/remotes\/origin\/main --commit "\$GITHUB_SHA"/,
    );
    // Both the release and the monitor name the trusted branch in full.
    const runs = workflows.flatMap(
      ([, text]) => text.match(/verify-tag\.ts "\$TAG" [^\n]*\\\n[^\n]*/g) ?? [],
    );
    assert.equal(runs.length, 2);
    for (const run of runs) assert.match(run, /--trusted refs\/remotes\/origin\/main(?: |$)/);
  });

  type Run = { shell?: string; 'working-directory'?: string };
  type Env = Record<string, string>;
  type Step = {
    name?: string;
    uses?: string;
    run?: string;
    with?: Record<string, string>;
    env?: Env;
    shell?: string;
    'working-directory'?: string;
  };
  type Job = {
    'runs-on'?: Yaml;
    permissions?: Yaml;
    environment?: Yaml;
    env?: Env;
    defaults?: { run?: Run };
    steps?: Step[];
  };
  type Workflow = { env?: Env; defaults?: { run?: Run }; jobs: Record<string, Job> };
  const workflowOf = (text: string) => parseYaml(text) as Workflow;
  const jobsOf = (text: string) => workflowOf(text).jobs;
  const jobs = (file: string) => jobsOf(workflows.find(([name]) => name === file)![1]);

  // GitHub runners give every job a fresh machine, but code in a job controls
  // its whole machine. So each job has a role that says what it may run:
  // - build: the code of the commit it checked out, with read access to
  //   contents and no secret.
  // - check: shell tools, gh and the verifiers from a checkout of this
  //   repository's main. Other checkouts and downloads are data in their own
  //   folder, never over or around a checkout of main, and a job that can
  //   write checks out nothing but main. No download, redirection, tee or sort -o may write
  //   to the scripts, node_modules or package.json of a checkout of main, to a
  //   path the rules cannot follow, or to $GITHUB_ENV or $GITHUB_PATH.
  // - deploy: shell tools, gh and the release's locked wrangler, installed
  //   without install scripts, with the Cloudflare token.
  // Every job runs on a GitHub-hosted Ubuntu machine and sets only job and step
  // keys the rules model. Check and deploy jobs run each step in GitHub's bash,
  // with pipefail, in a directory the rules can follow, and set no variable
  // that changes what the tools they run load or trust.
  const roles: Record<string, Record<string, 'build' | 'check' | 'deploy'>> = {
    'ci.yml': {
      test: 'build',
      reproducible: 'build',
      workflows: 'build',
      'deploy-dry-run': 'build',
    },
    'release.yml': {
      tag: 'check',
      build: 'build',
      rebuild: 'build',
      compare: 'check',
      attest: 'check',
      publish: 'check',
      deploy: 'deploy',
      live: 'check',
    },
    'monitor.yml': { release: 'check', rebuild: 'build', reproducible: 'check', alert: 'check' },
  };
  const SHELL = new Set(
    '[ [[ basename cat cd cmp cut echo exit find grep ls mkdir printf read sha256sum sort tail tee true wc'.split(
      ' ',
    ),
  );
  const GH = new Set(['api', 'attestation', 'issue', 'release']);
  // The job and step settings the rules know what to make of. Any other, such
  // as container or continue-on-error, changes what runs or whether a failed
  // check counts.
  const JOB_KEYS = new Set(
    'name needs if runs-on timeout-minutes permissions environment concurrency outputs defaults env steps'.split(
      ' ',
    ),
  );
  const STEP_KEYS = new Set(
    'name id if uses with run env shell working-directory timeout-minutes'.split(' '),
  );
  // Variables that change what bash, node, npm, git, gh or wrangler run, load
  // or trust, or where wrangler sends the token.
  const RISKY_ENV =
    /^(?:PATH|GITHUB_\w+|RUNNER_\w+|HOME|ENV|BASH_ENV|BASHOPTS|SHELLOPTS|PS4|IFS|CDPATH|GLOBIGNORE|LD_\w+|NODE_\w+|NPM_CONFIG_\w+|GIT_\w+|GH_(?!TOKEN$)\w+|XDG_\w+|SSL_CERT_(?:FILE|DIR)|(?:HTTPS?|ALL)_PROXY|CLOUDFLARE_(?!API_TOKEN$|ACCOUNT_ID$)\w+|WRANGLER_(?!SEND_METRICS$|SEND_ERROR_REPORTS$)\w+)$/i;
  const ACTION =
    /^actions\/(checkout|setup-node|upload-artifact|download-artifact|attest-build-provenance)@[0-9a-f]{40}$/;
  const VERIFIER = /^scripts\/verify-(?:live|tag)\.ts$/;
  const inside = (parent: string, path: string) => !posix.relative(parent, path).startsWith('..');
  // The short options of the commands whose options or operands can write a
  // file or set a variable: letters alone, then letters that take a value. GNU
  // sort and tee read options after operands too; the bash builtins do not.
  // Long options, which GNU tools take abbreviated, and other letters are
  // refused in check and deploy jobs.
  type Spec = { flags: string; values: string; permute: boolean };
  const OPTIONS: Record<string, Spec> = {
    sort: { flags: 'bcCdfghiMmnRrsuVz', values: 'kotST', permute: true },
    tee: { flags: 'aip', values: '', permute: true },
    read: { flags: 'ers', values: 'adinNptu', permute: false },
    printf: { flags: '', values: 'v', permute: false },
    cd: { flags: 'LPe@', values: '', permute: false },
  };
  // Reads arguments as getopt does: letters clustered, a value attached or in
  // the next word, -- ending the options.
  const getopt = (args: string[], spec: Spec) => {
    const options: [letter: string, value: string | undefined][] = [];
    const operands: string[] = [];
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!;
      if (arg === '--') {
        operands.push(...args.slice(index + 1));
        break;
      }
      if (arg === '-' || !arg.startsWith('-')) {
        if (!spec.permute) {
          operands.push(...args.slice(index));
          break;
        }
        operands.push(arg);
        continue;
      }
      if (arg.startsWith('--')) return { options, operands, unmodeled: arg };
      for (let at = 1; at < arg.length; at++) {
        const letter = arg[at]!;
        if (spec.values.includes(letter)) {
          options.push([letter, at + 1 < arg.length ? arg.slice(at + 1) : args[++index]]);
          break;
        }
        if (!spec.flags.includes(letter)) return { options, operands, unmodeled: `-${letter}` };
        options.push([letter, undefined]);
      }
    }
    return { options, operands, unmodeled: undefined as string | undefined };
  };
  // Characters that make the shell expand a word: a variable or substitution,
  // a glob, braces or ~. The rules cannot tell what such a word becomes.
  const EXPANDS = /[$*?[{~]/;
  // gh release download's options that take a value, which gh takes as is.
  const GH_VALUES = new Set(['--repo', '-R', '--dir', '-D', '--output', '-O', '--pattern', '-p']);
  // The first expanding argument that could become an option of a command that
  // writes files or sets variables: any before -- for GNU sort and tee, and for
  // gh release download but the value of an option; any for cd, read and find,
  // whose -fprint, -delete and -exec write; for printf, an option or the format.
  const optionLike = (name: string, args: string[]): string | undefined => {
    const gh = name === 'gh' && args[0] === 'release' && args[1] === 'download';
    if (name === 'cd' || name === 'read' || name === 'find') {
      return args.find((arg) => EXPANDS.test(arg));
    }
    if (name !== 'sort' && name !== 'tee' && name !== 'printf' && !gh) return undefined;
    for (let index = gh ? 2 : 0; index < args.length; index++) {
      const arg = args[index]!;
      if (arg === '--')
        return name === 'printf'
          ? args.slice(index + 1, index + 2).find((format) => EXPANDS.test(format))
          : undefined;
      if (EXPANDS.test(arg)) return arg;
      if (gh && GH_VALUES.has(arg)) index++;
      if (name === 'printf' && arg === '-v') index++;
      else if (name === 'printf' && !arg.startsWith('-')) return undefined;
    }
    return undefined;
  };
  // The value of a gh option given as --long value, --long=value, -s value,
  // -svalue or -s=value, the forms gh's flag parser takes.
  const option = (args: string[], long: string, short: string) => {
    for (const [index, arg] of args.entries()) {
      if (arg === '--') break;
      if (arg === long || arg === short) return args[index + 1];
      if (arg.startsWith(`${long}=`)) return arg.slice(long.length + 1);
      if (arg.startsWith(short) && !arg.startsWith('--')) {
        return arg.slice(short.length).replace(/^=/, '');
      }
    }
    return undefined;
  };
  // A path in the workspace that the shell takes as written: relative, inside
  // the workspace, and free of variables, ~, globs and braces.
  const placed = (path: string) =>
    !/[$~*?[{]/.test(path) && !path.startsWith('/') && posix.normalize(path).split('/')[0] !== '..';
  // Files a step may write outside the workspace: its outputs, its summary,
  // the runner's temporary folder and /dev/null.
  const runnerFile = (path: string) =>
    /^(?:\$\{?(?:GITHUB_OUTPUT|GITHUB_STEP_SUMMARY)\}?|\/dev\/(?:null|stdout|stderr))$/.test(
      path,
    ) ||
    (/^\$\{?RUNNER_TEMP\}?\/./.test(path) && placed(path.replace(/^\$\{?RUNNER_TEMP\}?\//, '')));
  // Lines written to these files set variables or PATH for the later steps.
  const ENV_FILE = /^\$\{?(?:GITHUB_ENV|GITHUB_PATH)\}?$/;
  // Files that decide what node runs from a checkout of main.
  const guarded = (root: string, path: string) =>
    inside(posix.join(root, 'scripts'), path) ||
    inside(posix.join(root, 'node_modules'), path) ||
    path === posix.join(root, 'package.json');

  function isolationProblems(files: readonly (readonly [string, string])[]): string[] {
    const problems: string[] = [];
    for (const [file, text] of files) {
      const workflow = workflowOf(text);
      const all = workflow.jobs;
      const policy = roles[file] ?? {};
      for (const id of new Set([...Object.keys(all), ...Object.keys(policy)])) {
        if (!all[id] || !policy[id])
          problems.push(`${file} ${id}: a job without a role or a role without a job`);
      }
      for (const [id, job] of Object.entries(all)) {
        const role = policy[id];
        if (!role) continue;
        const problem = (message: string) => problems.push(`${file} ${id}: ${message}`);
        for (const key of Object.keys(job)) {
          if (!JOB_KEYS.has(key)) problem(`sets ${key}, which the rules do not model`);
        }
        for (const key of new Set((job.steps ?? []).flatMap((step) => Object.keys(step)))) {
          if (!STEP_KEYS.has(key)) problem(`sets ${key}, which the rules do not model`);
        }
        const runner = job['runs-on'];
        if (typeof runner !== 'string' || !/^ubuntu-\d+\.\d+$/.test(runner)) {
          problem(`runs on ${JSON.stringify(runner)}, not a fresh GitHub-hosted machine`);
        }
        const permissions = job.permissions;
        if (typeof permissions !== 'object' || Array.isArray(permissions)) {
          problem('sets no permissions map');
          continue;
        }
        const grants = Object.entries(permissions).filter(([, level]) => level !== 'none');
        const secret = /\$\{\{\s*secrets\./.test(JSON.stringify(job));
        if (role === 'build') {
          if (grants.some(([scope, level]) => scope !== 'contents' || level !== 'read')) {
            problem('runs release code with more than read access to contents');
          }
          if (secret || job.environment !== undefined) problem('runs release code with a secret');
          continue;
        }
        if (secret && role !== 'deploy') problem('has a secret');
        const variables = [workflow.env, job.env, ...(job.steps ?? []).map((step) => step.env)];
        for (const name of new Set(variables.flatMap((env) => Object.keys(env ?? {})))) {
          if (RISKY_ENV.test(name)) problem(`sets ${name}`);
        }
        const defaults = { ...workflow.defaults?.run, ...job.defaults?.run };
        const writes = grants.some(([, level]) => level === 'write');
        const isMain = (step: Step) =>
          ACTION.exec(step.uses ?? '')?.[1] === 'checkout' &&
          step.with?.ref === 'main' &&
          step.with.repository === undefined;
        // Checkouts of main anywhere in the job, and the one whose files
        // another checkout or a download at path would replace or surround.
        const roots = (job.steps ?? [])
          .filter(isMain)
          .map((step) => posix.normalize(step.with?.path ?? '.'));
        const over = (path: string) =>
          roots.find((root) => path === root || guarded(root, path) || inside(path, root));
        // Checkouts of main before the current step, which node may run from.
        const main: string[] = [];
        const checkedOut: string[] = [];
        for (const step of job.steps ?? []) {
          if (step.uses !== undefined) {
            const action = ACTION.exec(step.uses)?.[1];
            const given = step.with?.path ?? '.';
            const path = posix.normalize(given);
            if (!action) problem(`uses ${step.uses}`);
            const verb = action === 'checkout' ? 'checks out' : 'downloads';
            if ((action === 'checkout' || action === 'download-artifact') && !placed(given)) {
              problem(`${verb} into ${given}, a path the rules cannot follow`);
            }
            if (action === 'checkout') {
              if (checkedOut.includes(path)) problem(`checks out ${path} twice`);
              checkedOut.push(path);
              const repository = step.with?.repository;
              if (repository !== undefined) problem(`checks out ${repository}`);
              if (isMain(step)) {
                main.push(path);
              } else {
                if (role === 'check' && (writes || path === '.')) problem('checks out the release');
                const root = over(path);
                if (root !== undefined) {
                  problem(`checks out ${path} over the checkout of main at ${root}`);
                }
              }
            }
            const root = over(path);
            if (action === 'download-artifact' && root !== undefined) {
              problem(`downloads into ${path}, over the checkout of main at ${root}`);
            }
            continue;
          }
          // GitHub's bash runs with -e and -o pipefail; its default shell
          // without pipefail, so a failed command before a pipe goes unseen.
          const shell = step.shell ?? defaults.shell;
          if (shell !== 'bash') {
            problem(
              `runs a step in ${shell === undefined ? 'the default shell, without pipefail' : `shell ${shell}`}`,
            );
          }
          const directory = step['working-directory'] ?? defaults['working-directory'] ?? '.';
          if (!placed(directory)) {
            problem(`runs a step in ${directory}, a directory the rules cannot follow`);
          }
          for (const { words, cwd, writes, assignments, plain } of shellCommands(
            step.run ?? '',
            directory,
          )) {
            const [name = '', ...args] = words;
            const command = words.join(' ');
            const spec = OPTIONS[name];
            const parsed = spec
              ? getopt(args, spec)
              : { options: [], operands: args, unmodeled: undefined };
            if (parsed.unmodeled !== undefined) {
              problem(`runs ${name} with option ${parsed.unmodeled}, which the rules do not model`);
            }
            const valuesOf = (letter: string) =>
              parsed.options.flatMap(([option, value]) =>
                option === letter && value !== undefined ? [value] : [],
              );
            // A cd that may or may not run, or runs in a subshell, leaves the
            // directory of what follows unknown.
            if (name === 'cd' && !plain) {
              problem('changes directory inside a list, pipeline, condition, loop or subshell');
            }
            const expanding = optionLike(name, args);
            if (expanding !== undefined) {
              problem(`runs ${name} with ${expanding}, an expansion that could be an option`);
            }
            // Variables set: assignments, a for loop's variable, read's names
            // and array, printf -v. An index or an expansion could name any
            // variable, PATH included.
            const targets = [
              ...assignments.map((assignment) => assignment.slice(0, assignment.search(/\+?=/))),
              ...(name === 'read' ? [...parsed.operands, ...valuesOf('a')] : []),
              ...(name === 'printf' ? valuesOf('v') : []),
            ];
            for (const target of new Set(targets)) {
              if (!/^[A-Za-z_]\w*$/.test(target)) {
                problem(`sets ${target}, which is not a plain variable name`);
              } else if (RISKY_ENV.test(target)) {
                problem(`sets ${target}`);
              }
            }
            // gh release download saves the assets in --dir, by default the
            // step's directory, or one asset in --output.
            const assets = name === 'gh' && args[0] === 'release' && args[1] === 'download';
            const saved = assets ? option(args, '--output', '-O') : undefined;
            if (assets) {
              // gh takes the last of repeated options, and nothing after the
              // first -- as an option; the rules read neither.
              const end = args.includes('--') ? args.indexOf('--') : args.length;
              for (const [long, short] of [
                ['--dir', '-D'],
                ['--output', '-O'],
              ] as const) {
                const times = args
                  .slice(2, end)
                  .filter(
                    (arg) =>
                      arg === long ||
                      arg.startsWith(`${long}=`) ||
                      (arg.startsWith(short) && !arg.startsWith('--')),
                  ).length;
                if (times > 1) problem(`runs gh release download with ${long} more than once`);
              }
              for (const arg of args.slice(end + 1).filter((arg) => arg.startsWith('-'))) {
                problem(`runs gh release download with ${arg} after --`);
              }
            }
            // printf %n stores a count in the variable an argument names.
            const format = name === 'printf' ? parsed.operands[0] : undefined;
            if (format !== undefined && /%[^A-Za-z]*n/.test(format.replaceAll('%%', ''))) {
              problem('runs printf with %n in its format, which sets a variable');
            }
            const files = [
              ...writes,
              ...[
                ...(name === 'tee' ? parsed.operands : []),
                ...(name === 'sort' ? valuesOf('o') : []),
                ...(saved !== undefined && saved !== '-' ? [saved] : []),
              ].map((file) => locate(cwd, file)),
            ];
            if (assets && saved === undefined) {
              const dir = locate(cwd, option(args, '--dir', '-D') ?? '.');
              const root = over(dir);
              if (!placed(dir)) problem(`downloads into ${dir}, a path the rules cannot follow`);
              else if (root !== undefined) {
                problem(`downloads into ${dir}, over the checkout of main at ${root}`);
              }
            }
            for (const file of files) {
              if (ENV_FILE.test(file)) {
                problem(`changes the environment of later steps through ${file}`);
              } else if (runnerFile(file)) {
                continue;
              } else if (!placed(file)) {
                problem(`writes ${file}, a path the rules cannot follow`);
              } else if (roots.some((root) => guarded(root, file))) {
                problem(`writes ${file}`);
              }
            }
            if (!words.length) continue;
            const unsafe =
              name === 'find' &&
              args.some((arg) => /^-(?:exec|execdir|ok|okdir|delete|fprint|fls)/.test(arg));
            if (SHELL.has(name) && !unsafe) continue;
            if (name === 'gh' && GH.has(args[0] ?? '')) continue;
            const script = locate(cwd, args[0] ?? '');
            if (
              role === 'check' &&
              name === 'node' &&
              main.some((root) => VERIFIER.test(posix.relative(root, script)))
            ) {
              continue;
            }
            const deploys =
              command === 'npm ci' || command.startsWith('npx --no-install wrangler deploy ');
            if (role === 'deploy' && cwd === 'deploy' && deploys) continue;
            problem(`runs ${command}`);
          }
        }
      }
    }
    return problems;
  }

  test('each job runs only what its role allows', () => {
    assert.deepEqual(isolationProblems(workflows), []);
    // tag and live in release.yml, release in monitor.yml run the verifiers.
    const verifiers = workflows.flatMap(([file, text]) =>
      Object.entries(jobsOf(text))
        .filter(([, job]) =>
          job.steps?.some((step) => /scripts\/verify-(?:live|tag)\.ts/.test(step.run ?? '')),
        )
        .map(([id]) => `${file} ${id}`),
    );
    assert.deepEqual(verifiers.sort(), [
      'monitor.yml release',
      'release.yml live',
      'release.yml tag',
    ]);
  });

  // Mistakes a workflow edit could make, applied to copies in memory. The rules
  // must catch every one.
  test('the job rules catch code and checkouts where they do not belong', () => {
    const edit = (file: string, change: (text: string) => string) =>
      workflows.map(([name, text]) => [name, name === file ? change(text) : text] as const);
    const once = (text: string, find: string, replace: string) => {
      assert.equal(text.split(find).length, 2, `one ${find}`);
      return text.replace(find, () => replace);
    };
    // The text of one job: from its id to the next job's id.
    const span = (text: string, id: string) => {
      const start = text.indexOf(`\n  ${id}:\n`) + 1;
      assert.ok(start > 0, id);
      const next = text.slice(start + 1).search(/^ {2}[\w-]+:$/m);
      return [start, next < 0 ? text.length : start + 1 + next] as const;
    };
    const changeJob = (text: string, id: string, find: string, replace: string) => {
      const [start, end] = span(text, id);
      return text.slice(0, start) + once(text.slice(start, end), find, replace) + text.slice(end);
    };
    const inJob = (file: string, id: string, find: string, replace: string) =>
      edit(file, (text) => changeJob(text, id, find, replace));
    const addStep = (file: string, id: string, step: string) =>
      edit(file, (text) => {
        const [, end] = span(text, id);
        return `${text.slice(0, end)}      - ${step}\n${text.slice(end)}`;
      });
    // Job-level defaults, placed before the job's steps.
    const jobDefaults = (file: string, id: string, run: string) =>
      inJob(file, id, '    steps:\n', `    defaults:\n      run:\n        ${run}\n    steps:\n`);
    const checkout = 'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1';
    const cases: [label: string, files: ReturnType<typeof edit>, reason: RegExp][] = [
      [
        'build in attest',
        addStep('release.yml', 'attest', 'run: node scripts/build.ts'),
        /attest: runs node scripts\/build\.ts/,
      ],
      ['npm in publish', addStep('release.yml', 'publish', 'run: npm ci'), /publish: runs npm ci/],
      [
        'build in live',
        inJob('release.yml', 'live', 'node scripts/verify-live.ts', 'node scripts/build.ts'),
        /live: runs node scripts\/build\.ts/,
      ],
      [
        'tag verifier from the tag',
        inJob('release.yml', 'tag', 'node ../trusted/scripts/', 'node scripts/'),
        /tag: runs node scripts\/verify-tag\.ts/,
      ],
      [
        'live checks out the release',
        inJob('release.yml', 'live', '          ref: main\n', ''),
        /live: checks out the release/,
      ],
      [
        'npm in the monitor checks',
        addStep('monitor.yml', 'release', 'run: npm ci && npm run build'),
        /release: runs npm ci/,
      ],
      [
        'build in deploy',
        addStep('release.yml', 'deploy', 'run: npm run build'),
        /deploy: runs npm run build/,
      ],
      [
        'script in deploy',
        addStep('release.yml', 'deploy', 'run: node scripts/release-files.ts dist'),
        /deploy: runs node/,
      ],
      [
        'npx outside deploy/',
        addStep('release.yml', 'deploy', 'run: npx --no-install wrangler deploy --x'),
        /deploy: runs npx/,
      ],
      [
        'wrangler from the network',
        inJob('release.yml', 'deploy', 'npx --no-install wrangler', 'npx wrangler'),
        /deploy: runs npx wrangler/,
      ],
      [
        'issues: write in a rebuild',
        inJob(
          'monitor.yml',
          'rebuild',
          '      contents: read # check out the release commit\n',
          '      contents: read\n      issues: write\n',
        ),
        /rebuild: runs release code with more than read/,
      ],
      [
        'id-token in a build',
        inJob(
          'release.yml',
          'build',
          '      contents: read # check out the repository\n',
          '      contents: read\n      id-token: write\n',
        ),
        /build: runs release code with more than read/,
      ],
      [
        'a secret in CI',
        addStep(
          'ci.yml',
          'test',
          'run: echo "$TOKEN"\n        env:\n          TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
        ),
        /test: runs release code with a secret/,
      ],
      [
        'a local action',
        addStep('release.yml', 'publish', 'uses: ./.github/actions/notes'),
        /publish: uses \.\/\.github/,
      ],
      [
        'a checkout in publish',
        addStep('release.yml', 'publish', checkout),
        /publish: checks out the release/,
      ],
      [
        'a script in alert',
        addStep('monitor.yml', 'alert', 'run: bash scripts/alert.sh'),
        /alert: runs bash scripts\/alert\.sh/,
      ],
      [
        'a hidden command',
        addStep('release.yml', 'compare', 'run: echo "$(node scripts/build.ts)"'),
        /compare: runs node scripts\/build\.ts/,
      ],
      [
        'a node option',
        inJob(
          'release.yml',
          'live',
          'node scripts/verify-live.ts',
          'node --import ./release/x.mjs scripts/verify-live.ts',
        ),
        /live: runs node --import/,
      ],
      [
        'artifacts over the checks',
        inJob('release.yml', 'live', '          path: release\n', '          path: scripts\n'),
        /live: downloads into scripts/,
      ],
      [
        'find -exec',
        addStep('monitor.yml', 'release', "run: find release -name '*.sh' -exec sh {} \\;"),
        /release: runs find/,
      ],
      [
        'a redirect over a verifier',
        addStep('release.yml', 'live', 'run: cat release/SHA256SUMS > scripts/verify-live.ts'),
        /live: writes scripts\/verify-live\.ts/,
      ],
      [
        'a >& over a verifier',
        addStep(
          'monitor.yml',
          'release',
          'run: cat release-source/scripts/verify-live.ts >& scripts/verify-live.ts',
        ),
        /release: writes scripts\/verify-live\.ts/,
      ],
      [
        'a &> over a verifier',
        addStep('release.yml', 'tag', 'run: cat source/x &> trusted/scripts/verify-tag.ts'),
        /tag: writes trusted\/scripts\/verify-tag\.ts/,
      ],
      [
        'a write through a variable',
        addStep(
          'release.yml',
          'live',
          'run: cat release/x > "$GITHUB_WORKSPACE/scripts/verify-live.ts"',
        ),
        /live: writes \$GITHUB_WORKSPACE\/scripts\/verify-live\.ts, a path the rules cannot follow/,
      ],
      [
        'a write by absolute path',
        addStep(
          'release.yml',
          'live',
          'run: cat release/x > /home/runner/work/passtale/passtale/scripts/verify-live.ts',
        ),
        /live: writes \/home\/runner\/work\/passtale\/passtale\/scripts\/verify-live\.ts, a path/,
      ],
      [
        'a write after cd to a variable',
        addStep(
          'release.yml',
          'live',
          'run: cd "$GITHUB_WORKSPACE/scripts" && cat ../release/x > verify-live.ts',
        ),
        /live: writes \$GITHUB_WORKSPACE\/scripts\/verify-live\.ts, a path/,
      ],
      [
        'tee out of the workspace',
        addStep('monitor.yml', 'release', 'run: echo x | tee ../passtale/scripts/verify-live.ts'),
        /release: writes \.\.\/passtale\/scripts\/verify-live\.ts, a path/,
      ],
      [
        'NODE_OPTIONS through GITHUB_ENV',
        addStep(
          'release.yml',
          'live',
          'run: echo "NODE_OPTIONS=--import=./release/x.mjs" >> "$GITHUB_ENV"',
        ),
        /live: changes the environment of later steps through \$GITHUB_ENV/,
      ],
      [
        'a release folder on GITHUB_PATH',
        addStep('monitor.yml', 'release', 'run: echo "$PWD/release-source/bin" >> "$GITHUB_PATH"'),
        /release: changes the environment of later steps through \$GITHUB_PATH/,
      ],
      [
        'a job working directory',
        jobDefaults('release.yml', 'live', 'working-directory: release'),
        /live: runs node scripts\/verify-live\.ts/,
      ],
      [
        'a workflow working directory',
        edit('monitor.yml', (text) =>
          once(
            text,
            '    shell: bash\n',
            '    shell: bash\n    working-directory: release-source\n',
          ),
        ),
        /release: runs node scripts\/verify-live\.ts/,
      ],
      [
        'a working directory by expression',
        inJob(
          'release.yml',
          'live',
          '        run: |\n          node scripts/verify-live.ts',
          '        working-directory: ${{ github.workspace }}\n        run: |\n          node scripts/verify-live.ts',
        ),
        /live: runs a step in \$\{\{ github\.workspace \}\}, a directory the rules cannot follow/,
      ],
      [
        'a step shell',
        inJob(
          'release.yml',
          'live',
          '        run: |\n          node scripts/verify-live.ts',
          '        shell: bash --rcfile release/x.sh {0}\n        run: |\n          node scripts/verify-live.ts',
        ),
        /live: runs a step in shell bash --rcfile release\/x\.sh \{0\}/,
      ],
      [
        'a job shell',
        jobDefaults('release.yml', 'publish', 'shell: sh'),
        /publish: runs a step in shell sh/,
      ],
      [
        'the default shell',
        edit('release.yml', (text) => once(text, 'defaults:\n  run:\n    shell: bash\n', '')),
        /publish: runs a step in the default shell, without pipefail/,
      ],
      [
        'NODE_OPTIONS on a step',
        inJob(
          'release.yml',
          'live',
          '          VERSION: ',
          '          NODE_OPTIONS: --import=./release/x.mjs\n          VERSION: ',
        ),
        /live: sets NODE_OPTIONS/,
      ],
      [
        'BASH_ENV on a job',
        inJob(
          'monitor.yml',
          'release',
          '    steps:\n',
          '    env:\n      BASH_ENV: release-source/x.sh\n    steps:\n',
        ),
        /release: sets BASH_ENV/,
      ],
      [
        'NODE_PATH for a workflow',
        edit('release.yml', (text) => once(text, '\nenv:\n', '\nenv:\n  NODE_PATH: release\n')),
        /tag: sets NODE_PATH/,
      ],
      [
        'another Cloudflare API',
        inJob(
          'release.yml',
          'deploy',
          '          CLOUDFLARE_ACCOUNT_ID:',
          '          CLOUDFLARE_API_BASE_URL: https://example.invalid\n          CLOUDFLARE_ACCOUNT_ID:',
        ),
        /deploy: sets CLOUDFLARE_API_BASE_URL/,
      ],
      [
        'a check that may fail',
        inJob(
          'release.yml',
          'live',
          '        run: |\n          node scripts/verify-live.ts',
          '        continue-on-error: true\n        run: |\n          node scripts/verify-live.ts',
        ),
        /live: sets continue-on-error, which the rules do not model/,
      ],
      [
        'a container',
        inJob('release.yml', 'live', '    steps:\n', '    container: node:24\n    steps:\n'),
        /live: sets container, which the rules do not model/,
      ],
      [
        'a self-hosted runner',
        inJob('release.yml', 'live', '    runs-on: ubuntu-24.04\n', '    runs-on: self-hosted\n'),
        /live: runs on "self-hosted", not a fresh GitHub-hosted machine/,
      ],
      [
        'main from another repository',
        inJob(
          'release.yml',
          'live',
          '          ref: main\n',
          '          repository: someone/passtale\n          ref: main\n',
        ),
        /live: checks out someone\/passtale/,
      ],
      [
        'a download around main',
        addStep(
          'release.yml',
          'tag',
          'uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333\n        with:\n          name: release\n          path: .',
        ),
        /tag: downloads into \., over the checkout of main at trusted/,
      ],
      [
        'the release around main',
        edit('release.yml', (text) =>
          changeJob(
            changeJob(text, 'tag', '          path: trusted\n', '          path: source/trusted\n'),
            'tag',
            'node ../trusted/scripts/',
            'node trusted/scripts/',
          ),
        ),
        /tag: checks out source over the checkout of main at source\/trusted/,
      ],
      [
        'a checkout path by expression',
        inJob(
          'release.yml',
          'tag',
          '          path: trusted\n',
          '          path: ${{ github.workspace }}/trusted\n',
        ),
        /tag: checks out into \$\{\{ github\.workspace \}\}\/trusted, a path the rules cannot follow/,
      ],
      [
        'a download by absolute path',
        inJob(
          'release.yml',
          'live',
          '          path: release\n',
          '          path: /home/runner/work/passtale/passtale/scripts\n',
        ),
        /live: downloads into \/home\/runner\/work\/passtale\/passtale\/scripts, a path the rules cannot follow/,
      ],
      [
        'release assets over a verifier',
        addStep('release.yml', 'live', 'run: gh release download "$TAG" --dir scripts'),
        /live: downloads into scripts, over the checkout of main at \./,
      ],
      [
        'release assets into main',
        addStep('release.yml', 'live', 'run: gh release download "$TAG"'),
        /live: downloads into \., over the checkout of main at \./,
      ],
      [
        'a release asset over package.json',
        addStep(
          'monitor.yml',
          'release',
          'run: gh release download "$TAG" -p x.html -Opackage.json',
        ),
        /release: writes package\.json/,
      ],
      [
        'a verifier by absolute path',
        inJob('release.yml', 'live', 'node scripts/verify-live.ts', 'node /scripts/verify-live.ts'),
        /live: runs node \/scripts\/verify-live\.ts/,
      ],
      [
        'a write before main is checked out',
        edit('release.yml', (text) =>
          changeJob(
            text,
            'tag',
            '      - name: Check out the verifier from main\n',
            '      - run: cat source/x > trusted/scripts/verify-tag.ts\n      - name: Check out the verifier from main\n',
          ),
        ),
        /tag: writes trusted\/scripts\/verify-tag\.ts/,
      ],
      [
        'sort -o with the file attached',
        addStep(
          'monitor.yml',
          'release',
          'run: sort -oscripts/verify-live.ts release-source/scripts/verify-live.ts',
        ),
        /release: writes scripts\/verify-live\.ts/,
      ],
      [
        'sort -o clustered with the file attached',
        addStep('monitor.yml', 'release', 'run: sort -uoscripts/verify-live.ts x'),
        /release: writes scripts\/verify-live\.ts/,
      ],
      [
        'sort -o clustered with the file apart',
        addStep('monitor.yml', 'release', 'run: sort -Vuo scripts/verify-live.ts x'),
        /release: writes scripts\/verify-live\.ts/,
      ],
      [
        'sort -o after the input',
        addStep('monitor.yml', 'release', 'run: sort x -o scripts/verify-live.ts'),
        /release: writes scripts\/verify-live\.ts/,
      ],
      [
        'sort --output abbreviated',
        addStep('monitor.yml', 'release', 'run: sort --outp=scripts/verify-live.ts x'),
        /release: runs sort with option --outp=scripts\/verify-live\.ts, which the rules do not model/,
      ],
      [
        'cd -- before a write',
        addStep(
          'monitor.yml',
          'release',
          'run: |\n          cd -- scripts\n          cat ../release-source/scripts/verify-live.ts > verify-live.ts\n          cd ..',
        ),
        /release: writes scripts\/verify-live\.ts/,
      ],
      [
        'cd with an option the rules do not model',
        addStep('release.yml', 'live', 'run: cd -X scripts'),
        /live: runs cd with option -X, which the rules do not model/,
      ],
      [
        'NODE_OPTIONS before node',
        inJob(
          'monitor.yml',
          'release',
          'node scripts/verify-live.ts',
          'NODE_OPTIONS=--no-warnings node scripts/verify-live.ts',
        ),
        /release: sets NODE_OPTIONS/,
      ],
      [
        'PATH changed for later commands',
        addStep('release.yml', 'live', 'run: PATH="$PWD/release:$PATH"'),
        /live: sets PATH/,
      ],
      [
        'PATH read from a release file',
        addStep('release.yml', 'live', 'run: read -r PATH < release/SHA256SUMS'),
        /live: sets PATH/,
      ],
      [
        'PATH read as an array',
        addStep('release.yml', 'live', 'run: read -ra PATH < release/SHA256SUMS'),
        /live: sets PATH/,
      ],
      [
        'printf -v into NODE_OPTIONS',
        addStep('release.yml', 'live', 'run: printf -vNODE_OPTIONS %s --import=./release/x.mjs'),
        /live: sets NODE_OPTIONS/,
      ],
      [
        'PATH as a loop variable',
        addStep('release.yml', 'live', 'run: for PATH in release; do ls; done'),
        /live: sets PATH/,
      ],
      [
        'find -fls',
        addStep('monitor.yml', 'release', 'run: find release -fls scripts/verify-live.ts'),
        /release: runs find/,
      ],
      [
        'gh release download -D=dir',
        addStep('release.yml', 'live', 'run: gh release download "$TAG" -D=scripts'),
        /live: downloads into scripts, over the checkout of main at \./,
      ],
      // A line that ends in || or | goes on in the next one, as do blank lines.
      [
        'cd after a line ending in ||',
        addStep(
          'monitor.yml',
          'release',
          'run: |\n          true ||\n            cd release-source\n          cat release-source/scripts/verify-live.ts > scripts/verify-live.ts',
        ),
        /release: changes directory inside a list, pipeline, condition, loop or subshell/,
      ],
      [
        'cd after a line ending in |',
        addStep(
          'monitor.yml',
          'release',
          'run: |\n          true |\n            cd release-source\n          cat release-source/scripts/verify-live.ts > scripts/verify-live.ts',
        ),
        /release: changes directory inside a list, pipeline, condition, loop or subshell/,
      ],
      // printf %n stores a count in the variable its argument names.
      [
        'printf %n into PATH',
        addStep('monitor.yml', 'release', "run: printf '%n' PATH"),
        /release: runs printf with %n in its format, which sets a variable/,
      ],
      [
        'printf %n into GITHUB_OUTPUT',
        addStep('monitor.yml', 'release', "run: printf 'x%5n' GITHUB_OUTPUT"),
        /release: runs printf with %n in its format, which sets a variable/,
      ],
      // gh takes the last of two --dir options, and reads nothing after -- as one.
      [
        'gh release download --dir twice',
        addStep(
          'release.yml',
          'live',
          'run: gh release download --dir release --dir scripts -- "$TAG"',
        ),
        /live: runs gh release download with --dir more than once/,
      ],
      [
        'gh release download -D twice',
        addStep('release.yml', 'live', 'run: gh release download -D release -Dscripts -- "$TAG"'),
        /live: runs gh release download with --dir more than once/,
      ],
      [
        'an option-shaped word after --',
        addStep(
          'release.yml',
          'live',
          'run: gh release download --dir release -- v1 --output=scripts/verify-live.ts',
        ),
        /live: runs gh release download with --output=scripts\/verify-live\.ts after --/,
      ],
      [
        'sort -o through a variable',
        addStep(
          'monitor.yml',
          'release',
          'run: |\n          opt=-oscripts/verify-live.ts\n          sort "$opt" release-source/scripts/verify-live.ts',
        ),
        /release: runs sort with \$opt, an expansion that could be an option/,
      ],
      [
        'cd in a condition not taken',
        addStep(
          'monitor.yml',
          'release',
          'run: |\n          if false; then cd release-source; fi\n          cat release-source/scripts/verify-live.ts > scripts/verify-live.ts',
        ),
        /release: changes directory inside a list, pipeline, condition, loop or subshell/,
      ],
      [
        'cd in a pipeline',
        addStep(
          'monitor.yml',
          'release',
          'run: |\n          cd release-source | true\n          cat release-source/scripts/verify-live.ts > scripts/verify-live.ts',
        ),
        /release: changes directory inside a list, pipeline, condition, loop or subshell/,
      ],
      [
        'cd in a list',
        addStep('release.yml', 'live', 'run: cd release && cat x > ../scripts/verify-live.ts'),
        /live: changes directory inside a list, pipeline, condition, loop or subshell/,
      ],
      [
        'cd to a variable',
        addStep('release.yml', 'live', 'run: cd "$DIR"'),
        /live: runs cd with \$DIR, an expansion that could be an option/,
      ],
      [
        'find with a path that could be an expression',
        addStep('monitor.yml', 'release', 'run: find "$DIR" -name x'),
        /release: runs find with \$DIR, an expansion that could be an option/,
      ],
      [
        'an indexed PATH through printf -v',
        addStep('monitor.yml', 'release', "run: printf -v 'PATH[0]' %s release-source"),
        /release: sets PATH\[0\], which is not a plain variable name/,
      ],
      [
        'an indexed assignment',
        addStep('release.yml', 'live', 'run: PATH[0]=release'),
        /live: sets PATH\[0\], which is not a plain variable name/,
      ],
      [
        'a tag that could be an option to gh release download',
        addStep('release.yml', 'live', 'run: gh release download "$TAG" --dir release'),
        /live: runs gh with \$TAG, an expansion that could be an option/,
      ],
      [
        'GITHUB_OUTPUT pointed at a verifier',
        addStep(
          'release.yml',
          'live',
          'run: |\n          GITHUB_OUTPUT=scripts/verify-live.ts\n          echo x >> "$GITHUB_OUTPUT"',
        ),
        /live: sets GITHUB_OUTPUT/,
      ],
      [
        'tee into package.json',
        addStep('monitor.yml', 'release', 'run: echo "{}" | tee release/x package.json'),
        /release: writes package\.json/,
      ],
      [
        'sort -o over a verifier',
        addStep('release.yml', 'tag', 'run: sort -o trusted/scripts/verify-tag.ts x'),
        /tag: writes trusted\/scripts\/verify-tag\.ts/,
      ],
      [
        'a job without a role',
        edit(
          'release.yml',
          (text) =>
            `${text}\n  extra:\n    runs-on: ubuntu-24.04\n    permissions: {}\n    steps:\n      - run: echo\n`,
        ),
        /extra: a job without a role/,
      ],
    ];
    const missed = cases
      .filter(([, files, reason]) => !reason.test(isolationProblems(files).join('\n')))
      .map(([label]) => label);
    assert.deepEqual(missed, []);
  });

  // GitHub runs .yaml files from the folder as well as .yml ones.
  test('the job rules read every workflow file', () => {
    const dir = mkdtempSync(join(scratch, 'workflows-'));
    for (const [name, text] of workflows) writeFileSync(join(dir, name), text);
    writeFileSync(
      join(dir, 'extra.yaml'),
      'on: push\npermissions: {}\njobs:\n  run:\n    runs-on: ubuntu-24.04\n    permissions: {}\n    steps:\n      - run: node release/x.js\n',
    );
    const read = readWorkflows(dir);
    assert.deepEqual(read.map(([name]) => name).sort(), [
      'ci.yml',
      'extra.yaml',
      'monitor.yml',
      'release.yml',
    ]);
    assert.match(isolationProblems(read).join('\n'), /^extra\.yaml run: a job without a role/m);
  });

  test('the workflow readers refuse syntax they do not handle', () => {
    const render = ({
      cwd,
      assignments,
      words,
      writes,
    }: ReturnType<typeof shellCommands>[number]) =>
      [`${cwd}:`, ...assignments, ...words, ...writes.map((file) => `> ${file}`)].join(' ');
    for (const text of [
      'a: &x 1\n',
      'a: *x\n',
      'a: 1\na: 2\n',
      'a: {b: 1}\n',
      '---\na: 1\n',
      'a:\n  - b\n c: 1\n',
    ]) {
      assert.throws(() => parseYaml(text), Error, text);
    }
    for (const script of [
      'cat <<EOF\nx\nEOF',
      'echo `node x`',
      'echo $((1+2))',
      'case $x in a) node y;; esac',
      'echo "x',
      'echo $(node x',
      'diff <(node x) y',
      'echo x | tee >(node y)',
    ]) {
      assert.throws(() => shellCommands(script), Error, script);
    }
    // Every redirection that opens a file for writing is one, wherever it goes.
    const redirections =
      'cat a >& b; cat a &> c; cat a &>> d; cat a 2>&1 >&2 1>&- <&0 < e\ncat a > /f > "$X/g" > ~/h\ncd "$Y/i"; cat a > j\ncd -P /k; cat a > l; cd -; ls';
    assert.deepEqual(shellCommands(redirections, 'w').map(render), [
      'w: > w/b',
      'w: cat a',
      'w: > w/c',
      'w: cat a',
      'w: > w/d',
      'w: cat a',
      'w: cat a',
      'w: > /f',
      'w: > $X/g',
      'w: > ~/h',
      'w: cat a',
      'w: cd $Y/i',
      '$Y/i: > $Y/i/j',
      '$Y/i: cat a',
      '$Y/i: cd -P /k',
      '/k: > /k/l',
      '/k: cat a',
      '/k: cd -',
      '$OLDPWD: ls',
    ]);
    // Assignments before a command or alone, and every form of cd's target.
    assert.deepEqual(
      shellCommands(
        'A=1 B[2]+=3 node x; PATH=y\ncd -- d; ls; cd -P -- -e; ls; cd -L e; ls; cd; ls',
        'w',
      ).map(render),
      [
        'w: A=1 B[2]+=3 node x',
        'w: PATH=y',
        'w: cd -- d',
        'w/d: ls',
        'w/d: cd -P -- -e',
        'w/d/-e: ls',
        'w/d/-e: cd -L e',
        'w/d/-e/e: ls',
        'w/d/-e/e: cd',
        '~: ls',
      ],
    );
    assert.throws(() => shellCommands('for ((i = 0; i < 2; i++)); do ls; done'), Error);
    // Only a cd that is a statement of its own at the top level is plain: one
    // in a list, pipeline, block, loop, subshell or substitution may not run,
    // or not in the shell that runs what follows.
    const plain = (script: string) =>
      shellCommands(script)
        .filter((command) => command.words[0] === 'cd')
        .map((command) => command.plain);
    assert.deepEqual(plain('cd a\nls; cd b; ls\nif x; then ls; fi\ncd c'), [true, true, true]);
    for (const script of [
      'if x; then cd a; fi',
      'if x\nthen\n  cd a\nfi',
      'while x; do cd a; done',
      'for f in x; do cd a; done',
      '{ cd a; }',
      '! cd a',
      'x && cd a',
      'x &&\n\n  cd a',
      'x ||\n  cd a',
      'x |\n  cd a',
      'cd a || x',
      'cd a | x',
      'x | cd a',
      'cd a &',
      '(cd a)',
      'echo "$(cd a)"',
      'X=1 cd a',
    ]) {
      assert.deepEqual(plain(script), [false], script);
    }
    const script =
      'a=1 LC_ALL=C sort -V < x | { grep -E "a|b" || true; } 2>&1\nif ! gh api "$(node y)"; then cd d; fi\n(cd e && ls) > out; ls\nfor f in a/*; do cmp "$f" z; done';
    assert.deepEqual(shellCommands(script, 'w').map(render), [
      'w: a=1 LC_ALL=C sort -V',
      'w: grep -E a|b',
      'w: true',
      'w: node y',
      'w: gh api $(...)',
      'w: cd d',
      'w/d: cd e',
      'w/d/e: ls',
      'w/d: > w/d/out',
      'w/d: ls',
      'w/d: f=',
      'w/d: cmp $f z',
    ]);
  });

  // Runs a step's script the way GitHub runs bash steps, with a gh that logs
  // its arguments, prints $GH_OUTPUT and fails when they contain $GH_FAIL.
  function runStep(script: string, cwd: string, env: Record<string, string>) {
    const bin = join(cwd, 'bin');
    mkdirSync(bin, { recursive: true });
    const gh = join(bin, 'gh');
    writeFileSync(
      gh,
      '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$GH_LOG"\ncase "$*" in *"$GH_FAIL"*) exit 1 ;; esac\nprintf \'%s\' "$GH_OUTPUT"\n',
      { mode: 0o755 },
    );
    const log = join(cwd, 'gh.log');
    writeFileSync(log, '');
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      cwd,
      encoding: 'utf8',
      env: cleanEnv({
        PATH: `${bin}:${process.env.PATH}`,
        GH_LOG: log,
        GH_FAIL: 'no such call',
        GH_OUTPUT: '',
        GITHUB_REPOSITORY: 'kldzj/passtale',
        ...env,
      }),
    });
    return { ...result, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  }

  // Approval can come late, and a deploy can be re-run after a newer release.
  test('the deploy stops right before deploying unless its tag is the newest release', () => {
    const steps = jobs('release.yml').deploy!.steps!;
    const check = steps[steps.findIndex((step) => step.name === 'Deploy') - 1]!;
    assert.match(check.name!, /newest release/);
    const dir = mkdtempSync(join(scratch, 'deploy-'));
    const cases: [released: string, tag: string, deploys: boolean][] = [
      ['v1.2.3\n', 'v1.2.3', true],
      ['v1.2.9\nv1.2.10\nnightly\nv2.0.0-rc.1\n', 'v1.2.10', true],
      ['v1.2.10\nv1.2.9\n', 'v1.2.9', false],
      ['v1.3.0\nv1.2.3\n', 'v1.2.3', false],
      ['', 'v1.2.3', false],
    ];
    for (const [released, tag, deploys] of cases) {
      const result = runStep(check.run!, dir, { TAG: tag, GH_OUTPUT: released });
      assert.equal(
        result.status === 0,
        deploys,
        `${JSON.stringify(released)} ${tag}: ${result.stdout}`,
      );
      assert.match(
        result.calls[0]!,
        /^api --paginate repos\/kldzj\/passtale\/releases\?per_page=100 /,
      );
    }
  });

  // A failed Publish can be re-run after a newer release went out. Publishing
  // then would make the old version Latest, so the step before checks again.
  test('a delayed Publish stops right before publishing if a newer release exists', () => {
    const steps = jobs('release.yml').publish!.steps!;
    const index = steps.findIndex((step) =>
      /gh release edit "\$TAG" .*--draft=false/.test(step.run ?? ''),
    );
    assert.deepEqual(
      shellCommands(steps[index]!.run!).map(({ words }) => words.slice(0, 3).join(' ')),
      ['gh release edit'],
    );
    const check = steps[index - 1]!;
    assert.match(check.name!, /newer release/);
    const dir = mkdtempSync(join(scratch, 'publish-'));
    const cases: [released: string, tag: string, publishes: boolean][] = [
      ['', 'v1.2.3', true],
      ['v1.2.2\nv1.0.0\nnightly\nv2.0.0-rc.1\n', 'v1.2.3', true],
      ['v1.2.9\n', 'v1.2.10', true],
      ['v1.2.10\nv1.2.8\n', 'v1.2.9', false],
      ['v1.3.0\nv1.2.2\n', 'v1.2.3', false],
      ['v1.2.3\nv1.2.4\n', 'v1.2.3', false],
      // A re-run after the edit went through publishes again.
      ['v1.2.3\nv1.2.2\n', 'v1.2.3', true],
    ];
    for (const [released, tag, publishes] of cases) {
      const result = runStep(check.run!, dir, { TAG: tag, GH_OUTPUT: released });
      assert.equal(
        result.status === 0,
        publishes,
        `${JSON.stringify(released)} ${tag}: ${result.stdout}`,
      );
      assert.match(
        result.calls[0]!,
        /^api --paginate repos\/kldzj\/passtale\/releases\?per_page=100 /,
      );
    }
    const unlisted = runStep(check.run!, dir, { TAG: 'v1.2.3', GH_FAIL: 'api' });
    assert.notEqual(unlisted.status, 0, 'publishes when the release list cannot be read');
  });

  // A pipe would hand the verifier an empty list when gh fails, which it reads
  // as nothing released yet, so neither the documentation nor the verifier's
  // own usage text pipes a release list into it.
  test('the documentation never pipes a release list into the verifier', () => {
    const docs = readFileSync('docs/RELEASING.md', 'utf8');
    assert.doesNotMatch(docs + readFileSync('scripts/verify-tag.ts', 'utf8'), /--released -(?!\w)/);
    assert.match(docs, /--released \/dev\/null/);
  });

  // gh release verify needs immutable releases, a repository setting. A
  // missing release attestation is a failure, not a warning.
  test('the monitor fails unless GitHub attests the immutable release and each file', () => {
    const step = jobs('monitor.yml').release!.steps!.find((step) =>
      /gh release verify /.test(step.run ?? ''),
    );
    assert.ok(step?.run);
    const dir = mkdtempSync(join(scratch, 'monitor-'));
    mkdirSync(join(dir, 'release'));
    const files = ['SHA256SUMS', 'passtale-1.2.3-headers.txt', 'passtale-1.2.3.html'];
    for (const name of files) writeFileSync(join(dir, 'release', name), name);
    const good = runStep(step.run, dir, { TAG: 'v1.2.3' });
    assert.equal(good.status, 0, good.stdout);
    const calls = [
      'release verify v1.2.3',
      ...files.map((name) => `release verify-asset v1.2.3 release/${name}`),
    ];
    assert.deepEqual(
      good.calls.filter((call) => call.startsWith('release ')).sort(),
      calls.map((call) => `${call} --repo kldzj/passtale`).sort(),
    );
    for (const call of calls) {
      const failing = runStep(step.run, dir, { TAG: 'v1.2.3', GH_FAIL: call });
      assert.notEqual(failing.status, 0, call);
    }
  });

  // Cloudflare drops or rejects longer _headers lines and larger files, and
  // no-transform keeps its HTML rewriting features away from the page.
  test('the hosted headers fit Cloudflare and forbid transformations', () => {
    const file = headersFile(site.headers);
    assert.ok(file.split('\n').every((line) => line.length <= 2000));
    assert.ok(parseHeadersFile(file).length <= 100);
    assert.match(site.headers['Cache-Control']!, /^no-store, no-transform$/);
  });

  test('the deploy target, the checks and the tooling agree', () => {
    const wrangler = readFileSync('deploy/wrangler.jsonc', 'utf8');
    const domain = /"pattern": "([^"]+)", "custom_domain": true/.exec(wrangler)?.[1];
    assert.ok(domain);
    for (const [name, text] of workflows.filter(([name]) => name !== 'ci.yml')) {
      assert.match(
        text,
        new RegExp(`SITE_URL: https://${domain.replaceAll('.', '\\.')}/$`, 'm'),
        name,
      );
    }
    assert.match(wrangler, /"html_handling": "auto-trailing-slash"/);
    const manifest = JSON.parse(readFileSync('deploy/package.json', 'utf8'));
    const lock = JSON.parse(readFileSync('deploy/package-lock.json', 'utf8'));
    const pinned = manifest.devDependencies.wrangler as string;
    assert.match(pinned, /^\d+\.\d+\.\d+$/);
    assert.equal(lock.packages['node_modules/wrangler'].version, pinned);
    assert.match(readFileSync('deploy/.npmrc', 'utf8'), /^ignore-scripts=true$/m);
    const dependabot = readFileSync('.github/dependabot.yml', 'utf8');
    assert.equal(
      dependabot.match(/package-ecosystem:/g)?.length,
      dependabot.match(/cooldown:/g)?.length,
    );
  });
});
