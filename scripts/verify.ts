// Rebuilds PassTale from this checkout and compares the result, byte for byte,
// with files you downloaded. This is the "did I get the real thing" check:
//
//   git checkout v1.2.3          # the release the file claims to be
//   npm ci
//   npm run verify -- ~/Downloads/passtale-1.2.3.html
//
// Exit codes: 0 every file matches, 1 a file differs, 2 bad arguments,
// an unreadable file or a failed build.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileSite } from './build.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
// File names come from wherever the file came from, so print no control characters.
const printable = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
// The version a release file name claims, also as a browser names a second
// download. Only such a name, never the raw file name, goes into a command.
const RELEASE_FILE =
  /^passtale-((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?: \(\d+\))?\.html$/;

const USAGE = `Usage: npm run verify -- <downloaded file> [more files]

Rebuilds this checkout and compares each file with the build. Check out the
release tag the file claims to be and run npm ci first.`;

function git(...args: string[]): string | undefined {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

// The build is reproducible only with the locked esbuild, so a stale install
// would report a false difference.
function installedEsbuildMatchesLock(): boolean {
  const lock = readJson(join(root, 'package-lock.json')) as
    { packages?: Record<string, { version?: string }> } | undefined;
  const installed = readJson(join(root, 'node_modules/esbuild/package.json'));
  return lock?.packages?.['node_modules/esbuild']?.version === installed?.version;
}

function main(argv: string[]): number {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  if (!argv.length || argv.some((arg) => arg.startsWith('-'))) {
    console.error(USAGE);
    return 2;
  }
  // npm runs scripts from the project root; resolve paths from where you typed.
  const base = process.env.INIT_CWD ?? process.cwd();
  const paths = argv.map((path) => resolve(base, path));

  const version = String(readJson(join(root, 'package.json'))?.version ?? 'unknown');
  const commit = git('rev-parse', 'HEAD');
  const tag = git('describe', '--tags', '--exact-match', 'HEAD');
  const changes = git('status', '--porcelain');
  const source = commit
    ? `commit ${commit.slice(0, 12)}${tag ? `, tag ${tag}` : ', not a tagged release'}${changes ? ', with local changes' : ''}`
    : 'not a git checkout';
  console.log(`Rebuilding PassTale ${version} from ${root} (${source})`);
  if (!installedEsbuildMatchesLock()) {
    console.log('  warn  node_modules does not match package-lock.json. Run npm ci first.');
  }

  let html: string;
  try {
    process.chdir(root);
    html = compileSite().html;
  } catch (error) {
    console.error(`The build failed: ${(error as Error).message}`);
    return 2;
  }
  const expected = Buffer.from(html);
  console.log(`  build SHA-256 ${sha256(expected)}`);

  let code = 0;
  for (const path of paths) {
    console.log(`\n${printable(path)}`);
    let actual: Buffer;
    try {
      actual = readFileSync(path);
    } catch (error) {
      console.log(`  cannot read it (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
      code = Math.max(code, 2);
      continue;
    }
    console.log(`  file  SHA-256 ${sha256(actual)}`);
    if (actual.equals(expected)) {
      console.log('  MATCH: byte for byte the build of this source.');
      continue;
    }
    code = Math.max(code, 1);
    console.log('  DIFFERENT: this file is not the build of this source. Do not open it.');
    const named = RELEASE_FILE.exec(basename(path))?.[1];
    if (named && named !== version) {
      console.log(`  hint  The file is named for ${named}, but this checkout is ${version}.`);
      console.log(`        Run git checkout v${named} && npm ci, then verify again.`);
    }
    if (changes)
      console.log('  hint  This checkout has local changes. Verify from a clean checkout.');
    if (actual.toString('utf8').replace(/\r\n/g, '\n') === html) {
      console.log('  note  It differs only in line endings, so a tool changed it after the build.');
    }
  }
  return code;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
