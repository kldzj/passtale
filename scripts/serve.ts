import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { checksums, compileSite, releaseName, version } from './build.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '5173' },
    host: { type: 'string', default: '127.0.0.1' },
    dev: { type: 'boolean', default: false },
  },
});
const site = values.dev ? null : compileSite();

// In development each request builds the page in a new process, which reads
// every source and module as it is now. This process keeps the modules it
// imported as they were when it started, among them the locale registry the
// fallback comes from, so a build in here would pair a new script with an old
// fallback. Returns nothing if the build fails or takes over a minute.
const build = `const { compileSite } = await import(${JSON.stringify(import.meta.resolve('./build.ts'))});
process.stdout.write(JSON.stringify(compileSite()));`;
function freshSite(): ReturnType<typeof compileSite> | undefined {
  try {
    const json = execFileSync(process.execPath, ['--input-type=module', '--eval', build], {
      encoding: 'utf8',
      maxBuffer: 2 ** 28,
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    return JSON.parse(json) as ReturnType<typeof compileSite>;
  } catch (error) {
    const { code, status } = error as { code?: unknown; status?: unknown };
    // A build that ran and failed has printed its error itself.
    if (code === 'ETIMEDOUT') console.error('The build took over a minute and was stopped.');
    else if (typeof status !== 'number') console.error(error);
    return undefined;
  }
}

const pages = (version: string) => ['/', '/index.html', `/${releaseName(version)}`];

const server = createServer((request, response) => {
  const path = request.url?.split('?')[0] ?? '';
  if (!['GET', 'HEAD'].includes(request.method ?? '')) return response.writeHead(405).end();
  try {
    // Known before building, so a request for anything else builds nothing.
    const isSum = path === '/SHA256SUMS';
    if (!isSum && !pages(site?.version ?? version()).includes(path))
      return response.writeHead(404).end();
    const current = site ?? freshSite();
    if (!current) return response.writeHead(500).end('Build failed. Check the terminal.');
    // A save to package.json during the build changes the release name.
    if (!isSum && !pages(current.version).includes(path)) return response.writeHead(404).end();
    response.writeHead(200, {
      ...current.headers,
      'Content-Type': `${isSum ? 'text/plain' : 'text/html'}; charset=utf-8`,
    });
    return response.end(isSum ? checksums(current.hash, current.version) : current.html);
  } catch (error) {
    console.error(error);
    return response.writeHead(500).end('Build failed. Check the terminal.');
  }
});

server.listen(Number(values.port), values.host, () => {
  const address = server.address();
  if (address && typeof address !== 'string') {
    console.log(`PassTale at http://${address.address}:${address.port}/`);
  }
});
