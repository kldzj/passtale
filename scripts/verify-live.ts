// Checks that a live PassTale deployment serves exactly the released bytes with
// every security header of the build. No dependencies: run it with Node 22.18+.
//
//   node scripts/verify-live.ts <url> <sha256 | SHA256SUMS file> [options]
//
// It fetches the page at <url> and its ./index.html, following redirects on the
// same origin, and compares each final response with the expected SHA-256 and
// with every header in _headers (dist/_headers by default), value for value.
// Each is asked for uncompressed, as gzip and as br, one request each.
// Every response on the way, redirects included, must not set a cookie or
// send a Refresh header, and a redirect must send exactly one Location, an
// http or https URL in printable ASCII. A compressed body must be one gzip member or one br stream.
//
// Exit codes: 0 everything matches, 1 the site differs or answers with
// something no browser would read alike, 2 bad arguments or input files, 3 the
// site could not be reached (a network error or a timeout).

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { resolve } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { brotliDecompressSync, crc32, inflateRawSync } from 'node:zlib';

export const EXIT = { ok: 0, differs: 1, usage: 2, unreachable: 3 } as const;

export class UsageError extends Error {}

type Rule = { pattern: string; headers: [name: string, value: string][] };

// Parses the Cloudflare/Netlify _headers format: a path pattern on its own line,
// followed by indented "Name: value" lines. Comments start with #. Detaching
// headers with "! Name" is not used by PassTale, so it is rejected, not ignored.
export function parseHeadersFile(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const [index, raw] of text.replace(/\r\n?/g, '\n').split('\n').entries()) {
    const line = raw.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      if (!line.startsWith('/'))
        throw new UsageError(`_headers line ${index + 1}: expected a path`);
      rules.push({ pattern: line, headers: [] });
      continue;
    }
    const match = /^\s+([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
    const rule = rules.at(-1);
    if (!match || !rule) throw new UsageError(`_headers line ${index + 1}: expected "Name: value"`);
    rule.headers.push([match[1]!, match[2]!]);
  }
  if (!rules.some((rule) => rule.headers.length)) throw new UsageError('_headers sets no headers');
  return rules;
}

const patternToRegExp = (pattern: string) =>
  new RegExp(
    `^${pattern
      .split(/(\*|:[A-Za-z]\w*)/)
      .map((part, i) =>
        i % 2 ? (part === '*' ? '.*' : '[^/]+') : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      )
      .join('')}$`,
  );

// The headers a host applying these rules must send for a path. Several matching
// rules setting the same header are joined with a comma, as Cloudflare does.
export function expectedHeaders(rules: Rule[], path: string): Map<string, [string, string]> {
  const expected = new Map<string, [string, string]>();
  for (const rule of rules) {
    if (!patternToRegExp(rule.pattern).test(path)) continue;
    for (const [name, value] of rule.headers) {
      const key = name.toLowerCase();
      const previous = expected.get(key);
      expected.set(key, [name, previous ? `${previous[1]}, ${value}` : value]);
    }
  }
  return expected;
}

// Accepts a bare digest or a SHA256SUMS file. Every HTML entry must agree,
// unless --name picks one. HTML files listed besides index.html, such as the
// versioned download passtale-1.2.3.html, are fetched and checked too.
export function expectedRelease(
  source: string,
  name?: string,
): { digest: string; files: string[] } {
  const value = source.trim();
  if (/^[0-9a-f]{64}$/i.test(value)) return { digest: value.toLowerCase(), files: [] };
  let text: string;
  try {
    text = readFileSync(source, 'utf8');
  } catch {
    throw new UsageError(`${source} is neither a SHA-256 digest nor a readable SHA256SUMS file`);
  }
  const entries = text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
      if (!match) throw new UsageError(`${source}: unreadable line "${line.slice(0, 80)}"`);
      return { digest: match[1]!.toLowerCase(), file: match[2]! };
    });
  const chosen = entries.filter((entry) =>
    name ? entry.file === name : /\.html$/.test(entry.file),
  );
  const digests = new Set(chosen.map((entry) => entry.digest));
  if (digests.size !== 1) {
    throw new UsageError(
      digests.size
        ? `${source} lists different digests; choose one with --name`
        : `${source} lists no ${name ?? 'HTML file'}`,
    );
  }
  const files = chosen.map((entry) => entry.file).filter((file) => file !== 'index.html');
  const unsafe = files.find((file) => !/^[\w.-]+\.html$/.test(file) || file.startsWith('.'));
  if (unsafe) throw new UsageError(`${source} lists an unexpected file name: ${unsafe}`);
  return { digest: [...digests][0]!, files };
}

// The href of the page's download link, if the page has one.
export function downloadLink(html: string): string | undefined {
  const anchor = /<a\b[^>]*\bid="download"[^>]*>/.exec(html)?.[0];
  return anchor && /\bhref="([^"]+)"/.exec(anchor)?.[1];
}

// Headers that change what a browser does with the page or where it reports to.
// They are not part of the release, so the check points them out.
const NOTABLE = [
  'content-security-policy-report-only',
  'link',
  'nel',
  'report-to',
  'reporting-endpoints',
  'speculation-rules',
];

type Hop = { url: string; status: number; headers: Headers };
type Fetched =
  | { kind: 'response'; hops: Hop[]; status: number; headers: Headers; body: Buffer }
  | { kind: 'off-origin'; hops: Hop[]; location: string }
  | { kind: 'locations'; hops: Hop[]; locations: string[] }
  | { kind: 'bad-location'; hops: Hop[]; location: string; reason: string }
  | { kind: 'invalid'; hops: Hop[]; url: string; reason: string }
  | { kind: 'too-many'; hops: Hop[] };
type Report = { failures: string[]; warnings: string[]; lines: string[] };

const isLoopback = (url: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
const printable = (value: string) => value.replace(/[^\x20-\x7e]/g, '?');

// Without HTTP's optional whitespace around it: spaces and tabs only. trim()
// also drops bytes such as 0xa0, which browsers keep, so a value like
// "gzip\xa0" would pass here and leave the body compressed in a browser.
const trimSpace = (value: string) => value.replace(/^[\t ]+|[\t ]+$/g, '');

// The release is served as text/html, with no parameter but an optional UTF-8
// charset: another charset would decode the same bytes as a different page.
export function isHtmlType(value: string): boolean {
  const [type, ...parameters] = value.split(';').map(trimSpace);
  if (type?.toLowerCase() !== 'text/html' || parameters.length > 1) return false;
  return parameters.every((parameter) => /^charset=(?:utf-8|"utf-8")$/i.test(parameter));
}

// The codings asked for, each on its own: a server may keep a separate copy
// of a file for each, one of them stale, and a browser gets whichever its
// Accept-Encoding selects. Browsers offer gzip and br among others.
const CODINGS = ['identity', 'gzip', 'br'];

// The statuses browsers follow a Location for. Any other status is final, and
// only 200 passes.
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

type Answer = { status: number; headers: Headers; locations: string[]; body: Buffer };
// A response that breaks the rules on its own, as opposed to a network error.
type Invalid = { invalid: string };
// The release page is a few MiB; nothing it is checked against comes near this.
const LIMIT = 64 * 1024 * 1024;

// The header fields of a response, each line kept: fetch joins two Location
// headers into one URL, where browsers refuse the redirect.
function fieldsOf(response: IncomingMessage) {
  const headers = new Headers();
  const locations: string[] = [];
  const raw = response.rawHeaders;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    headers.append(raw[i]!, raw[i + 1]!);
    if (raw[i]!.toLowerCase() === 'location') locations.push(raw[i + 1]!);
  }
  return { headers, locations };
}

// One GET that accepts compressed bodies, as browsers do, through node:http.
// A redirect is taken once its headers arrive, as browsers take it, and its
// body is not read. Bodies stop at 64 MiB.
function get(url: URL, timeoutMs: number, coding: string): Promise<Answer | Invalid> {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const failed = (error: Error & { code?: string }) => {
      if (signal.aborted) reject(Object.assign(new Error('timed out'), { code: 'TIMEOUT' }));
      else if (error.code?.startsWith('HPE_')) {
        resolve({ invalid: `a response that does not parse (${error.code})` });
      } else reject(error);
    };
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = send(
      url,
      {
        agent: false,
        signal,
        headers: {
          accept: '*/*',
          'accept-encoding': coding,
          'cache-control': 'no-cache',
          'user-agent': 'passtale-verify-live',
        },
      },
      (response) => {
        let fields: ReturnType<typeof fieldsOf>;
        try {
          fields = fieldsOf(response);
        } catch {
          resolve({ invalid: 'header fields the Fetch standard does not allow' });
          request.destroy();
          return;
        }
        const status = response.statusCode ?? 0;
        if (REDIRECTS.has(status) && fields.locations.length) {
          resolve({ status, ...fields, body: Buffer.alloc(0) });
          request.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= LIMIT) chunks.push(chunk);
          else {
            resolve({ invalid: 'more than 64 MiB' });
            request.destroy();
          }
        });
        response.on('error', failed);
        response.on('close', () => {
          if (!response.complete)
            failed(Object.assign(new Error('cut off'), { code: 'ECONNRESET' }));
        });
        response.on('end', () => resolve({ status, ...fields, body: Buffer.concat(chunks) }));
      },
    );
    // A 101 answer switches protocols; there is no page to check.
    request.on('upgrade', (response: IncomingMessage, socket: Duplex) => {
      socket.destroy();
      try {
        resolve({ status: response.statusCode ?? 0, ...fieldsOf(response), body: Buffer.alloc(0) });
      } catch {
        resolve({ invalid: 'header fields the Fetch standard does not allow' });
      }
    });
    // Node keeps 1,000 header fields by default and drops the rest unseen,
    // such as a second Location or a late Set-Cookie. The 16 KiB limit on the
    // header block still holds.
    request.maxHeadersCount = 0;
    request.on('error', failed);
    request.end();
  });
}

// The output of a zlib call with info: true, and how much input it read. A
// stream that is broken or decodes past the limit throws a readable reason.
function inflated(run: () => unknown): { buffer: Buffer; engine: { bytesWritten: number } } {
  try {
    return run() as { buffer: Buffer; engine: { bytesWritten: number } };
  } catch (error) {
    const tooLarge = (error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE';
    throw new Error(tooLarge ? 'more than 64 MiB of content' : 'data that does not decode');
  }
}

// One gzip member, as browsers decode it: they stop at the end of the first
// member, where gunzip would go on to the next one, so anything after it is
// refused rather than guessed at.
function gunzipMember(body: Buffer): Buffer {
  if (body.length < 18 || body[0] !== 0x1f || body[1] !== 0x8b || body[2] !== 8) {
    throw new Error('no gzip header');
  }
  const flags = body[3]!;
  // Firefox refuses a member with a reserved flag set, as zlib does.
  if (flags & 0xe0) throw new Error('reserved header flags set');
  const cut = () => new Error('a cut-off header');
  let at = 10;
  // FEXTRA, then FNAME and FCOMMENT, each ended by a zero byte.
  if (flags & 4) at += 2 + body.readUInt16LE(at);
  for (const bit of [8, 16]) {
    if (!(flags & bit)) continue;
    const end = body.indexOf(0, at);
    if (end < 0) throw cut();
    at = end + 1;
  }
  // FHCRC: the low 16 bits of the CRC-32 of the header before it.
  if (flags & 2) {
    if (at + 2 > body.length) throw cut();
    if (body.readUInt16LE(at) !== (crc32(body.subarray(0, at)) & 0xffff)) {
      throw new Error('a header checksum that does not match');
    }
    at += 2;
  }
  if (at > body.length) throw cut();
  const { buffer, engine } = inflated(() =>
    inflateRawSync(body.subarray(at), { info: true, maxOutputLength: LIMIT }),
  );
  const end = at + engine.bytesWritten;
  if (end + 8 < body.length) throw new Error('data after the end of the first member');
  if (end + 8 > body.length) throw new Error('a cut-off member');
  if (body.readUInt32LE(end) !== crc32(buffer) || body.readUInt32LE(end + 4) !== buffer.length) {
    throw new Error('a checksum that does not match');
  }
  return buffer;
}

// The body as a browser decodes it. Cloudflare compresses with gzip or br
// when the request allows it, as browsers' requests do. Anything else, such
// as a list of codings or one with empty or identity entries, is refused:
// browsers do not all decode those alike.
function decode(body: Buffer, encoding: string | null): Buffer {
  if (encoding === null) return body;
  const coding = trimSpace(encoding).toLowerCase();
  if (coding === 'gzip') return gunzipMember(body);
  if (coding !== 'br') throw new Error(`Content-Encoding: ${encoding}, not gzip or br alone`);
  const { buffer, engine } = inflated(() =>
    brotliDecompressSync(body, { info: true, maxOutputLength: LIMIT }),
  );
  if (engine.bytesWritten < body.length) throw new Error('data after the end of the stream');
  return buffer;
}

async function fetchFollowing(start: URL, timeoutMs: number, coding: string): Promise<Fetched> {
  const hops: Hop[] = [];
  let url = start;
  for (let hop = 0; hop <= 5; hop++) {
    const answer = await get(url, timeoutMs, coding);
    if ('invalid' in answer)
      return { kind: 'invalid', hops, url: url.href, reason: answer.invalid };
    const { status, headers, locations, body } = answer;
    hops.push({ url: url.href, status, headers });
    if (REDIRECTS.has(status) && locations.length > 1) {
      return { kind: 'locations', hops, locations };
    }
    const location = locations[0];
    if (!REDIRECTS.has(status) || !location) {
      return { kind: 'response', hops, status, headers, body };
    }
    // Node reads header bytes as Latin-1 and browsers read a Location as
    // UTF-8, so the two would request different paths.
    if (/[^\x00-\x7f]/.test(location)) {
      return { kind: 'bad-location', hops, location, reason: 'with bytes outside ASCII' };
    }
    // URL parsers drop tabs and newlines, and Firefox escapes a tab instead.
    if (/[\x00-\x1f\x7f]/.test(location)) {
      return { kind: 'bad-location', hops, location, reason: 'with a control character' };
    }
    if (!URL.canParse(location, url)) {
      return { kind: 'bad-location', hops, location, reason: 'that is not a URL' };
    }
    const next = new URL(location, url);
    // A blob: URL has the origin of the URL inside it, but no browser loads
    // one from a redirect, and it cannot be requested.
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      return { kind: 'bad-location', hops, location, reason: 'that is not an http or https URL' };
    }
    if (next.origin !== start.origin) {
      return { kind: 'off-origin', hops, location: next.href };
    }
    url = next;
  }
  return { kind: 'too-many', hops };
}

export async function check(
  base: URL,
  expected: { digest: string; files: string[] },
  rules: Rule[],
  timeoutMs = 30_000,
): Promise<Report> {
  const { digest } = expected;
  const report: Report = { failures: [], warnings: [], lines: [] };
  // A response fetched twice, such as / and its index.html, reports once.
  const reported = new Set<string>();
  // The two entry points, the page and its index.html, then every release
  // file and, once an entry point's bytes are known to be the release, the
  // file its download link points to from wherever that entry point ended up.
  const entryPoints = 2;
  const targets = ['./', './index.html', ...expected.files.map((file) => `./${file}`)].map(
    (path) => new URL(path, base),
  );
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    // This target's failures, with the codings they came up for.
    const found = new Map<string, Set<string>>();
    for (const coding of CODINGS) {
      const fail = (message: string) =>
        found.set(message, (found.get(message) ?? new Set()).add(coding));
      const result = await fetchFollowing(target, timeoutMs, coding);
      // Each hop after the first shows the status that led to it.
      const chain = result.hops.map(
        (hop, i) => `${result.hops[i - 1]?.status ?? 'GET'} ${hop.url}`,
      );
      report.lines.push('', `Accept-Encoding: ${coding}`, chain.join('\n  → '));
      // A browser stores a cookie or a reporting endpoint from a redirect as well.
      for (const hop of result.hops) {
        const cookies = hop.headers.getSetCookie();
        const names = cookies.map((cookie) => printable(cookie.split('=')[0]!)).join(', ');
        const message = `${hop.url} sets cookies (${names}), which PassTale never does`;
        if (cookies.length) fail(message);
        // Refresh navigates the tab elsewhere without changing a byte of the
        // page. A refresh meta element would change its bytes and fail above.
        const refresh = hop.headers.get('refresh');
        const navigates = `${hop.url} sends Refresh: ${printable(refresh ?? '').slice(0, 200)}`;
        if (refresh !== null) fail(navigates);
        for (const name of NOTABLE) {
          const value = hop.headers.get(name);
          const message = `${hop.url} also sends ${name}: ${printable(value ?? '').slice(0, 200)}`;
          if (value === null || reported.has(message)) continue;
          reported.add(message);
          report.warnings.push(message);
          report.lines.push(`  warn  ${message}`);
        }
      }
      if (result.kind === 'off-origin') {
        fail(`${target.href} redirects to another origin: ${printable(result.location)}`);
        continue;
      }
      if (result.kind === 'too-many') {
        fail(`${target.href} redirects more than five times`);
        continue;
      }
      if (result.kind === 'invalid') {
        fail(`${result.url} sends ${result.reason}`);
        continue;
      }
      if (result.kind === 'bad-location') {
        const location = printable(result.location).slice(0, 200);
        fail(`${result.hops.at(-1)!.url} sends a Location ${result.reason}: ${location}`);
        continue;
      }
      if (result.kind === 'locations') {
        const list = printable(result.locations.join(', ')).slice(0, 200);
        const count = result.locations.length;
        fail(
          `${result.hops.at(-1)!.url} sends ${count} Location headers (${list}), which browsers refuse`,
        );
        continue;
      }
      const { status, headers } = result;
      const final = new URL(result.hops.at(-1)!.url);
      if (status !== 200) {
        fail(`${target.href} answered ${status}, expected 200`);
        continue;
      }
      const encoding = headers.get('content-encoding');
      let body: Buffer;
      try {
        body = decode(result.body, encoding);
      } catch (error) {
        const reason = printable((error as Error).message).slice(0, 200);
        fail(
          reason.startsWith('Content-Encoding')
            ? `${target.href} sends ${reason}`
            : `${target.href} sends a ${printable(encoding ?? '').trim()} body with ${reason}`,
        );
        continue;
      }
      const actual = createHash('sha256').update(body).digest('hex');
      if (actual === digest) {
        report.lines.push(`  ok    ${body.length} bytes, SHA-256 ${actual}`);
        if (i < entryPoints) {
          // Relative to where the page ended up, as a browser resolves it.
          const href = downloadLink(body.toString('utf8'));
          const link = href === undefined ? undefined : new URL(href, final);
          if (!link) {
            report.warnings.push(`${target.href} has no download link`);
            report.lines.push(`  warn  no download link in the page`);
          } else if (link.origin !== base.origin) {
            fail(`${target.href} links its download to another origin: ${printable(link.href)}`);
          } else if (!targets.some((known) => known.href === link.href)) {
            targets.push(link);
          }
        }
      } else {
        fail(
          `${target.href} serves ${body.length} bytes with SHA-256 ${actual}, expected ${digest}`,
        );
      }
      const type = headers.get('content-type') ?? '';
      if (!isHtmlType(type)) {
        fail(`${target.href} has Content-Type "${printable(type)}", expected text/html`);
      }
      // The release sends none, and one would turn the page into a download or
      // rename the file the download link saves.
      const disposition = headers.get('content-disposition');
      if (disposition !== null) {
        fail(`${target.href} sends Content-Disposition: ${printable(disposition).slice(0, 200)}`);
      }
      for (const [name, value] of expectedHeaders(rules, final.pathname).values()) {
        const got = headers.get(name);
        if (got === value) {
          report.lines.push(`  ok    ${name}`);
        } else if (got === null) {
          fail(`${target.href} is missing ${name}`);
        } else {
          fail(`${target.href} sends ${name}: ${printable(got)}\n          expected: ${value}`);
        }
      }
    }
    // A failure for every coding is reported as it is, one for some names them.
    if (found.size) report.lines.push('');
    for (const [message, codings] of found) {
      const [first, ...rest] = message.split('\n');
      const named = `${first} (Accept-Encoding: ${[...codings].join(', ')})`;
      const text = codings.size === CODINGS.length ? message : [named, ...rest].join('\n');
      if (reported.has(text)) continue;
      reported.add(text);
      report.failures.push(text);
      report.lines.push(`  FAIL  ${text}`);
    }
  }
  return report;
}

const USAGE = `Usage: node scripts/verify-live.ts <url> <sha256 | SHA256SUMS file> [options]

Options:
  --headers <file>   _headers file of the release (default: dist/_headers of this checkout)
  --name <file>      entry to use when SHA256SUMS lists several files
  --retries <n>      repeat a failed check up to n more times (default: 0)
  --delay <seconds>  wait between attempts (default: 15)
  --timeout <s>      per request (default: 30)`;

async function main(argv: string[]): Promise<number> {
  const annotate = process.env.GITHUB_ACTIONS === 'true';
  let options;
  try {
    options = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        headers: { type: 'string' },
        name: { type: 'string' },
        retries: { type: 'string', default: '0' },
        delay: { type: 'string', default: '15' },
        timeout: { type: 'string', default: '30' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    return EXIT.usage;
  }
  const { values, positionals } = options;
  if (values.help) {
    console.log(USAGE);
    return EXIT.ok;
  }
  let base: URL, expected: { digest: string; files: string[] }, rules: Rule[], headersPath: string;
  const retries = Number(values.retries);
  const delay = Number(values.delay);
  const timeout = Number(values.timeout);
  try {
    if (positionals.length !== 2)
      throw new UsageError('Expected a URL and a digest or SHA256SUMS file');
    if (![retries, delay, timeout].every((n) => Number.isInteger(n) && n >= 0) || !timeout) {
      throw new UsageError('--retries, --delay and --timeout take whole numbers');
    }
    try {
      base = new URL(positionals[0]!);
    } catch {
      throw new UsageError(`Not a URL: ${positionals[0]}`);
    }
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && isLoopback(base))) {
      throw new UsageError('Use an https:// URL (plain http only for a local test server)');
    }
    if (base.username || base.password || base.search || base.hash) {
      throw new UsageError('Use the page URL without credentials, query or fragment');
    }
    // The release files are checked next to the page, relative to this URL.
    if (!/\/(?:index\.html)?$/.test(base.pathname)) {
      throw new UsageError('Use the URL of the page ending in / or /index.html');
    }
    // npm runs scripts from the project root; resolve paths from where you typed.
    const cwd = process.env.INIT_CWD ?? process.cwd();
    const source = positionals[1]!;
    expected = expectedRelease(
      /^[0-9a-f]{64}$/i.test(source) ? source : resolve(cwd, source),
      values.name,
    );
    headersPath = values.headers
      ? resolve(cwd, values.headers)
      : fileURLToPath(new URL('../dist/_headers', import.meta.url));
    let headersText: string;
    try {
      headersText = readFileSync(headersPath, 'utf8');
    } catch {
      throw new UsageError(`Cannot read ${headersPath}. Run npm run build or pass --headers.`);
    }
    rules = parseHeadersFile(headersText);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`${error.message}\n\n${USAGE}`);
    return EXIT.usage;
  }

  console.log(
    `Checking ${base.href}\n  expected SHA-256 ${expected.digest}\n  headers from ${headersPath}`,
  );
  for (let attempt = 0; ; attempt++) {
    let code: number;
    try {
      const report = await check(base, expected, rules, timeout * 1000);
      console.log(report.lines.join('\n'));
      if (annotate) {
        for (const message of report.warnings) console.log(`::warning title=Live site::${message}`);
      }
      code = report.failures.length ? EXIT.differs : EXIT.ok;
      if (code === EXIT.ok) {
        console.log(`\nPASS: ${base.href} serves the release byte for byte with every header.`);
        return code;
      }
      const summary = `${report.failures.length} difference(s) between ${base.href} and the release`;
      console.log(`\nFAIL: ${summary}`);
      if (annotate && attempt >= retries) {
        for (const message of report.failures)
          console.log(`::error title=Live site differs::${message.replace(/\n\s*/g, ' ')}`);
      }
    } catch (error) {
      const {
        code: errorCode,
        cause,
        message,
      } = error as Error & {
        code?: string;
        cause?: { code?: string; message?: string };
      };
      const reason = errorCode ?? cause?.code ?? cause?.message ?? message;
      console.log(`\nUNREACHABLE: ${base.href} (${printable(String(reason))})`);
      if (annotate && attempt >= retries)
        console.log(`::error title=Live site unreachable::${base.href}`);
      code = EXIT.unreachable;
    }
    if (attempt >= retries) return code;
    console.log(`Retrying in ${delay} s (${retries - attempt} left)`);
    await new Promise((resolve) => setTimeout(resolve, delay * 1000));
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
