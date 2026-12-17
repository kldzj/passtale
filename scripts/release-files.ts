// Checks the output of npm run build for a release and stages it. The release
// workflow runs it in both independent builds and compares what it prints.
//
//   node scripts/release-files.ts dist --version 1.2.3 [--site <dir>] [--release <dir>]
//
// The build must have written exactly index.html, passtale-<version>.html (the
// same bytes), _headers and a SHA256SUMS that lists both pages. --site copies
// what Cloudflare serves: everything except SHA256SUMS, because a checksum
// served by the same host proves nothing. --release writes the GitHub release
// files: passtale-<version>.html, its hosting headers as
// passtale-<version>-headers.txt (both are attested), and a SHA256SUMS that
// lists only the page, so `sha256sum -c` works for people who download only it.
//
// Exit codes: 0 good, 1 the build output is not what a release needs, 2 bad arguments.

import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { checksums, releaseName } from './build.ts';

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

export class Rejected extends Error {}

// The release asset that carries dist/_headers.
export const headersName = (version: string) => `passtale-${version}-headers.txt`;

export function releaseFiles(dist: string, version: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Rejected(`${version} is not a release version`);
  const page = releaseName(version);
  const expected = ['SHA256SUMS', '_headers', 'index.html', page].sort();
  const found = readdirSync(dist).sort();
  if (found.join('\n') !== expected.join('\n')) {
    throw new Rejected(`${dist} holds ${found.join(', ')}, expected ${expected.join(', ')}`);
  }
  const read = (name: string) => readFileSync(join(dist, name));
  const html = read('index.html');
  if (!read(page).equals(html)) throw new Rejected(`${page} differs from index.html`);
  const digest = sha256(html);
  if (read('SHA256SUMS').toString('utf8') !== checksums(digest, version)) {
    throw new Rejected('SHA256SUMS does not list both pages with their digest');
  }
  // One line per file in a fixed order, so both builds can be compared at once.
  const manifest = expected.map((name) => `${sha256(read(name))}  ${name}\n`).join('');
  return {
    page,
    html: digest,
    headers: sha256(read('_headers')),
    manifest: sha256(Buffer.from(manifest)),
  };
}

export function stage(dist: string, version: string, site?: string, release?: string) {
  const { page, html } = releaseFiles(dist, version);
  if (site) {
    mkdirSync(site);
    for (const name of ['index.html', page, '_headers'])
      copyFileSync(join(dist, name), join(site, name));
  }
  if (release) {
    mkdirSync(release);
    copyFileSync(join(dist, page), join(release, page));
    copyFileSync(join(dist, '_headers'), join(release, headersName(version)));
    writeFileSync(join(release, 'SHA256SUMS'), `${html}  ${page}\n`);
  }
}

function main(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        version: { type: 'string' },
        site: { type: 'string' },
        release: { type: 'string' },
      },
    });
    if (parsed.positionals.length !== 1 || !parsed.values.version)
      throw new Error('Expected a dist directory and --version');
  } catch (error) {
    console.error(
      `${(error as Error).message}\nUsage: node scripts/release-files.ts <dist> --version <x.y.z> [--site <dir>] [--release <dir>]`,
    );
    return 2;
  }
  const { values, positionals } = parsed;
  try {
    const dist = positionals[0]!;
    const result = releaseFiles(dist, values.version!);
    stage(dist, values.version!, values.site, values.release);
    const lines = [
      `html=${result.html}`,
      `headers=${result.headers}`,
      `manifest=${result.manifest}`,
    ];
    console.log(lines.join('\n'));
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
    return 0;
  } catch (error) {
    if (!(error instanceof Rejected)) throw error;
    console.error(`Rejected: ${error.message}`);
    if (process.env.GITHUB_ACTIONS === 'true')
      console.log(`::error title=Release files::${error.message}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
