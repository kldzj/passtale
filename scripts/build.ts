import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { loadDictionaries } from './dictionaries.ts';
import { catalogs, defaultLocale } from '../src/locales/index.ts';

const digest = (text: string, encoding: 'base64' | 'hex') =>
  createHash('sha256').update(text).digest(encoding);

const common = {
  bundle: true,
  write: false,
  target: 'es2022',
  charset: 'utf8',
  legalComments: 'none',
} as const;

// Read text with LF line endings, so the release digest does not depend on
// how a checkout or archive stored them.
const text = (file: string) => readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => entities[char]!);

// What the page says where it cannot run its script, in every interface
// language: the page's own first, then each other one marked with its lang.
export function fallback(
  languages: Readonly<Record<string, { readonly noScript: string }>> = catalogs,
  first: string = defaultLocale,
): string {
  const order = [first, ...Object.keys(languages).filter((code) => code !== first)];
  return order
    .map((code) => {
      const lang = code === first ? '' : ` lang="${code}"`;
      return `<p${lang}>${escapeHtml(languages[code]!.noScript)}</p>`;
    })
    .join('\n      ');
}

// Substitute every marker in one pass, so inserted content is never searched for
// markers. Each must occur exactly once in the template. A missed marker would
// otherwise ship silently, for example an offline file without its CSP.
export function fill(template: string, values: Readonly<Record<string, string>>): string {
  const markers = Object.keys(values);
  for (const marker of markers) {
    const found = template.split(marker).length - 1;
    if (found !== 1) {
      throw new Error(`Expected one ${marker} in the page template, found ${found}`);
    }
  }
  const pattern = new RegExp(markers.map(escape).join('|'), 'g');
  return template.replace(pattern, (marker) => values[marker]!);
}

// The version names the downloaded file, so keep it to plain release numbers.
export function version(): string {
  const { version } = JSON.parse(text('package.json')) as { version?: unknown };
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('package.json needs a release version such as 1.2.3');
  }
  return version;
}

// The download link and the release asset use this name for the same bytes.
export const releaseName = (version: string) => `passtale-${version}.html`;
export const checksums = (hash: string, version: string) =>
  `${hash}  index.html\n${hash}  ${releaseName(version)}\n`;

// Serve and download the same self-contained, never personalized document.
// The human-readable script is hashed in place and has no runtime imports.
export function compileSite() {
  const script = buildSync({
    ...common,
    entryPoints: ['src/main.ts'],
    define: { __DICTIONARIES__: JSON.stringify(loadDictionaries()) },
  }).outputFiles[0]!.text;
  const css = buildSync({
    ...common,
    metafile: true,
    entryPoints: ['src/styles.css'],
    loader: { '.woff2': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl' },
  });
  // esbuild embeds these bytes unchanged, so reject line endings it can't normalize.
  for (const input of Object.keys(css.metafile.inputs)) {
    const path = input.replace(/[?#].*$/, '');
    if (path.endsWith('.svg') && readFileSync(path, 'utf8').includes('\r')) {
      throw new Error(`${path} must use LF line endings`);
    }
  }
  const styles = css.outputFiles[0]!.text;
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${digest(script, 'base64')}'`,
    `style-src 'sha256-${digest(styles, 'base64')}'`,
    'font-src data:',
    'img-src data:',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join('; ');
  const licenses = [
    'LICENSE',
    'src/assets/schibsted-grotesk-OFL.txt',
    'src/assets/source-serif-4-OFL.txt',
    'src/assets/jetbrains-mono-OFL.txt',
    'src/assets/octicons-MIT.txt',
  ].map(text);
  if (licenses.some((notice) => /<!--|-->|--!>/.test(notice))) {
    throw new Error('A license notice would end its HTML comment early');
  }
  const icons = text('src/icons.svg');
  const expandIcons = (markup: string) => {
    const expanded = markup.replace(/\{\{icon:([a-z-]+)\}\}/g, (_, name: string) => {
      if (!icons.includes(`id="i-${name}"`)) throw new Error(`Missing icon ${name}`);
      return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
    });
    if (expanded.includes('{{')) throw new Error('Unknown placeholder in the page template');
    return expanded;
  };
  const favicon = Buffer.from(text('src/assets/mark.svg')).toString('base64');
  // Read once, so the page and the name it is published under always agree.
  const release = version();
  const page = text('src/index.html').replaceAll('{{version}}', release);
  const html = fill(expandIcons(page), {
    '<!-- csp -->': `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<!-- icons -->': icons,
    '<!-- landscape -->': expandIcons(text('src/landscape.html')),
    '<!-- fallback -->': fallback(),
    '<!-- favicon -->': `<link rel="icon" href="data:image/svg+xml;base64,${favicon}">`,
    '<!-- styles -->': `<style>${styles}</style>`,
    '<!-- script -->': `<script>${script}</script>`,
    '<!-- licenses -->': `<!--\n${licenses.join('\n')}\n-->`,
  });
  const headers: Record<string, string> = {
    'Content-Security-Policy': `${csp}; frame-ancestors 'none'`,
    'Strict-Transport-Security': 'max-age=63072000',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=()',
    // no-transform asks CDNs not to rewrite the page, for example to inject scripts.
    'Cache-Control': 'no-store, no-transform',
  };
  return { html, headers, hash: digest(html, 'hex'), version: release };
}

// Cloudflare Workers static assets and similar hosts read this format. Every
// response gets every header. scripts/verify-live.ts checks a host against it.
export function headersFile(headers: Readonly<Record<string, string>>): string {
  const rules = Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`);
  return ['/*', ...rules, ''].join('\n');
}

if (import.meta.main) {
  // Through a link, emptying dist would empty a directory that is not the
  // build's. Checked before compiling, so a bad dist fails fast, and again right
  // before emptying it.
  const refuseLinkedDist = () => {
    if (lstatSync('dist', { throwIfNoEntry: false })?.isDirectory() === false) {
      console.error(
        'dist must be a directory, not a link or a file. Move it away and build again.',
      );
      process.exit(1);
    }
  };
  refuseLinkedDist();
  const { html, headers, hash, version } = compileSite();
  const files: Record<string, string> = {
    'index.html': html,
    // The same bytes under a versioned name: the download link names a release
    // and must never fetch a newer deployment than the page that offers it.
    [releaseName(version)]: html,
    SHA256SUMS: checksums(hash, version),
    _headers: headersFile(headers),
  };
  // dist holds this build and nothing else: whatever else is there, such as the
  // page of an earlier version or under an earlier name, a deploy of dist would
  // publish too. Each file is created new, so nothing is written through a
  // symbolic or hard link to a file elsewhere.
  refuseLinkedDist();
  mkdirSync('dist', { recursive: true });
  for (const name of readdirSync('dist')) {
    rmSync(join('dist', name), { recursive: true, force: true });
  }
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join('dist', name), content, { flag: 'wx' });
  }
  console.log(
    `Built PassTale ${version}: dist/index.html (${Math.ceil(Buffer.byteLength(html) / 1024)} KiB)\nSHA-256 ${hash}`,
  );
}
