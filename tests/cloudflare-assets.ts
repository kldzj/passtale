// A test double for Cloudflare Workers static assets, limited to the paths
// PassTale deploys: index.html and passtale-<version>.html at the root, with
// html_handling "auto-trailing-slash" and not_found_handling "none" as set in
// deploy/wrangler.jsonc. It follows htmlHandlingAutoTrailingSlash() in
// packages/workers-shared/asset-worker/src/handler.ts of cloudflare/workers-sdk
// at wrangler@4.172.1, and the html_handling documentation:
// https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/
// Every _headers rule applies to every answer, redirects included.
import { createServer, type Server } from 'node:http';
import { expectedHeaders, parseHeadersFile } from '../scripts/verify-live.ts';

export type Answer =
  { status: 200; asset: string } | { status: 307; location: string } | { status: 404 };

export function resolveAsset(assets: ReadonlySet<string>, pathname: string): Answer {
  if (pathname.endsWith('/index.html') && assets.has(pathname)) {
    return { status: 307, location: pathname.slice(0, -'index.html'.length) };
  }
  if (pathname.endsWith('/')) {
    if (assets.has(`${pathname}index.html`)) return { status: 200, asset: `${pathname}index.html` };
    if (pathname !== '/' && assets.has(`${pathname.slice(0, -1)}.html`)) {
      return { status: 307, location: pathname.slice(0, -1) };
    }
    return { status: 404 };
  }
  // /passtale-1.2.3.html redirects to /passtale-1.2.3, which serves the file.
  if (pathname.endsWith('.html') && assets.has(pathname)) {
    return { status: 307, location: pathname.slice(0, -'.html'.length) };
  }
  if (assets.has(pathname)) return { status: 200, asset: pathname };
  if (assets.has(`${pathname}.html`)) return { status: 200, asset: `${pathname}.html` };
  if (assets.has(`${pathname}/index.html`)) return { status: 307, location: `${pathname}/` };
  return { status: 404 };
}

// Serves files (keyed by path, such as /index.html) the way Cloudflare would.
export function serveAssets(
  files: ReadonlyMap<string, Buffer | string>,
  headersText: string,
): Server {
  const rules = parseHeadersFile(headersText);
  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://assets.invalid');
    const answer = resolveAsset(new Set(files.keys()), decodeURIComponent(url.pathname));
    const headers: Record<string, string> = {};
    for (const [name, value] of expectedHeaders(rules, url.pathname).values())
      headers[name] = value;
    if (answer.status === 307) {
      return response.writeHead(307, { ...headers, Location: answer.location + url.search }).end();
    }
    if (answer.status === 404) return response.writeHead(404, headers).end();
    response.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
    return response.end(request.method === 'HEAD' ? undefined : files.get(answer.asset));
  });
}
