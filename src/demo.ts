// Built-in demo site.
//
// The app pre-fills DEMO_URL so first-time users see how it works. That host is
// not ours, so it is never contacted: requests for it are answered from the
// bundled sample site in docs/sample-site, with Apache-style directory listings.
import fs from 'fs';
import path from 'path';

export const DEMO_HOST = 'www-test.tool-demonstration.com';

const SAMPLE_ROOT = path.resolve(__dirname, '../docs/sample-site');

const CONTENT_TYPES: { [ext: string]: string } = {
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export function isDemoUrl(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === DEMO_HOST;
  } catch {
    return false;
  }
}

function notFound(url: string): Error {
  return Object.assign(new Error(`Demo path not found: ${url}`), { response: { status: 404 } });
}

// Map a demo URL onto the sample site, refusing anything outside it
function resolveDemoPath(url: string): string {
  const pathname = decodeURIComponent(new URL(url).pathname);
  const resolved = path.resolve(SAMPLE_ROOT, '.' + pathname);
  if (resolved !== SAMPLE_ROOT && !resolved.startsWith(SAMPLE_ROOT + path.sep)) {
    throw notFound(url);
  }
  return resolved;
}

// Plausible "last modified" stamps: files in uploads/YYYY/MM/ get a date in that
// month (stable per name), so the demo listing looks like a real WordPress site
function demoDate(relPath: string): string {
  const match = relPath.match(/(\d{4})\/(\d{2})/);
  const year = match ? match[1] : '2024';
  const month = match ? match[2] : '01';
  let hash = 0;
  for (const ch of relPath) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const day = String(1 + (hash % 27)).padStart(2, '0');
  const hour = String(8 + (hash % 11)).padStart(2, '0');
  const minute = String(hash % 60).padStart(2, '0');
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

function formatListingSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] as string);
}

function renderListing(dir: string, urlPath: string): string {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const rows = entries.map(entry => {
    const rel = path.relative(SAMPLE_ROOT, path.join(dir, entry.name)).split(path.sep).join('/');
    const href = encodeURIComponent(entry.name) + (entry.isDirectory() ? '/' : '');
    const label = escapeHtml(entry.name) + (entry.isDirectory() ? '/' : '');
    const size = entry.isDirectory() ? '-' : formatListingSize(fs.statSync(path.join(dir, entry.name)).size);
    return `<tr><td><a href="${href}">${label}</a></td><td align="right">${demoDate(rel)}  </td><td align="right">${size}</td></tr>`;
  });

  const title = `Index of ${escapeHtml(urlPath)}`;
  return `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">
<html><head><title>${title}</title></head><body>
<h1>${title}</h1>
<table>
<tr><th>Name</th><th>Last modified</th><th>Size</th></tr>
<tr><td><a href="../">Parent Directory</a></td><td>&nbsp;</td><td align="right">-</td></tr>
${rows.join('\n')}
</table>
</body></html>`;
}

// Same shape as the parts of an axios response the server uses
export function demoGet(url: string, options: { responseType?: string } = {}) {
  const target = resolveDemoPath(url);
  if (!fs.existsSync(target)) throw notFound(url);

  if (fs.statSync(target).isDirectory()) {
    return {
      status: 200,
      data: renderListing(target, new URL(url).pathname),
      headers: { 'content-type': 'text/html; charset=utf-8' },
    };
  }

  const headers = { 'content-type': CONTENT_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream' };

  // Match axios: 'stream' yields a Readable the caller pipes, like a real response
  if (options.responseType === 'stream') {
    return { status: 200, data: fs.createReadStream(target), headers };
  }

  const buffer = fs.readFileSync(target);
  return {
    status: 200,
    data: options.responseType === 'arraybuffer' ? buffer : buffer.toString('utf8'),
    headers,
  };
}
