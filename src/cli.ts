#!/usr/bin/env node
// wp-scan: scan open WordPress uploads folders from the shell.
//
//   wp-scan https://example.com/wp-content/uploads/
//   wp-scan --format csv urls.txt > photos.csv
//   cat urls.txt | wp-scan --format jsonl - | jq .url
//
// Uses the same scanning engine as the web app (src/scanner.ts). It reads only
// the URLs it is given (and folders below them); it never searches for sites.
import fs from 'fs';
import path from 'path';
import { fetchTarget, scanUploads } from './scanner';
import type { PhotoGroup, ScanSummary } from './scanner';

const VERSION = '1.0.0';

const HELP = `wp-scan — scan open WordPress uploads folders

Usage:
  wp-scan [options] <url|file|-> ...

  Each argument is a folder URL, a text file with one URL per line
  (blank lines and # comments are skipped), or "-" to read URLs from stdin.

Options:
  -f, --format <fmt>    table | json | jsonl | csv
                        (default: table in a terminal, jsonl when piped)
  -d, --depth <n>       how many folder levels to descend (default 3)
  -m, --max <n>         stop each site after n image files (default 2000)
      --no-recursive    only scan the given folder, not its subfolders
      --order <order>   newest (year/month folders newest first, default) | listing
      --variants        output every resized copy instead of one row per photo
      --dump <dir>      also download originals (all copies with --variants) into
                        <dir>/<host>/<path>, plus a manifest.json per site
      --delay <ms>      pause between sites (default 1000)
      --concurrency <n> sites scanned at the same time (default 1)
  -q, --quiet           no progress messages on stderr
  -h, --help            show this help
  -v, --version         show the version

Output:
  Results go to stdout; progress and warnings go to stderr, so output can be
  piped. Exit code: 0 photos found, 1 nothing found, 2 a site failed or bad usage.

Only scan sites you are authorised to access.
`;

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

type Format = 'table' | 'json' | 'jsonl' | 'csv';

interface CliOptions {
  format: Format;
  depth: number;
  max: number;
  recursive: boolean;
  newestFirst: boolean;
  variants: boolean;
  dump: string | null;
  delay: number;
  concurrency: number;
  quiet: boolean;
  inputs: string[];
}

class UsageError extends Error {}

function parseArgs(argv: string[]): CliOptions | 'help' | 'version' {
  const opts: CliOptions = {
    format: process.stdout.isTTY ? 'table' : 'jsonl',
    depth: 3,
    max: 2000,
    recursive: true,
    newestFirst: true,
    variants: false,
    dump: null,
    delay: 1000,
    concurrency: 1,
    quiet: false,
    inputs: [],
  };

  const value = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (v === undefined || (v.startsWith('-') && v !== '-')) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  const integer = (text: string, flag: string, min: number) => {
    const n = Number(text);
    if (!Number.isInteger(n) || n < min) throw new UsageError(`${flag} must be a whole number ≥ ${min}`);
    return n;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '-h': case '--help': return 'help';
      case '-v': case '--version': return 'version';
      case '-q': case '--quiet': opts.quiet = true; break;
      case '--no-recursive': opts.recursive = false; break;
      case '--variants': opts.variants = true; break;
      case '-f': case '--format': {
        const f = value(i++, arg);
        if (!['table', 'json', 'jsonl', 'csv'].includes(f)) throw new UsageError(`unknown format "${f}"`);
        opts.format = f as Format;
        break;
      }
      case '-d': case '--depth': opts.depth = integer(value(i++, arg), arg, 0); break;
      case '-m': case '--max': opts.max = integer(value(i++, arg), arg, 1); break;
      case '--order': {
        const o = value(i++, arg);
        if (o !== 'newest' && o !== 'listing') throw new UsageError(`--order must be "newest" or "listing"`);
        opts.newestFirst = o === 'newest';
        break;
      }
      case '--dump': opts.dump = value(i++, arg); break;
      case '--delay': opts.delay = integer(value(i++, arg), arg, 0); break;
      case '--concurrency': opts.concurrency = integer(value(i++, arg), arg, 1); break;
      default:
        if (arg.startsWith('-') && arg !== '-') throw new UsageError(`unknown option "${arg}"`);
        opts.inputs.push(arg);
    }
  }

  if (opts.inputs.length === 0) throw new UsageError('give at least one URL, a file of URLs, or "-" for stdin');
  return opts;
}

function readLines(text: string): string[] {
  return text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

// URL lists may come from Windows tools: Windows PowerShell 5.1 writes UTF-16 by
// default (`"url" > sites.txt`), Notepad often adds a UTF-8 byte-order mark
function decodeText(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return Buffer.from(buffer.subarray(2)).swap16().toString('utf16le');
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return buffer.subarray(3).toString('utf8');
  return buffer.toString('utf8');
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return decodeText(Buffer.concat(chunks));
}

async function collectUrls(inputs: string[]): Promise<string[]> {
  const urls: string[] = [];
  for (const input of inputs) {
    if (input === '-') urls.push(...readLines(await readStdin()));
    else if (/^https?:\/\//i.test(input)) urls.push(input);
    else if (fs.existsSync(input)) urls.push(...readLines(decodeText(fs.readFileSync(input))));
    else throw new UsageError(`"${input}" is not a URL or a readable file`);
  }
  for (const url of urls) {
    if (!/^https?:\/\//i.test(url)) throw new UsageError(`not an http(s) URL: ${url}`);
  }
  return [...new Set(urls)];
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

interface SiteResult {
  url: string;
  status: 'ok' | 'empty' | 'failed';
  error: string | null;
  summary: ScanSummary | null;
  photos: PhotoGroup[];
}

const isProgressTty = Boolean(process.stderr.isTTY);

function log(opts: CliOptions, message: string) {
  if (!opts.quiet) process.stderr.write(message + '\n');
}

async function scanSite(url: string, opts: CliOptions, label: string): Promise<SiteResult> {
  const photos: PhotoGroup[] = [];
  let highestPercent = 0;

  const showProgress = (dirs: number, total: number) => {
    if (opts.quiet || !isProgressTty || opts.concurrency > 1) return;
    highestPercent = Math.max(highestPercent, total > 1 ? Math.min((dirs / total) * 100, 99) : 0);
    process.stderr.write(`\r\x1b[2K${label} ${url}  ${Math.floor(highestPercent)}% · ${photos.length} photos`);
  };

  try {
    const summary = await scanUploads(
      { url, recursive: opts.recursive, depth: opts.depth, maxImages: opts.max, newestFirst: opts.newestFirst },
      {
        onProgress: (p) => showProgress(p.directoriesScanned, p.totalDirectories),
        onBatch: (batch) => photos.push(...batch),
        onLimit: (limit) => log(opts, `\n${label} limit of ${limit} images reached for ${url}`),
        onFolderError: (folder, message) => {
          if (folder !== url && folder !== url + '/') log(opts, `\n${label} skipped ${folder} (${message})`);
        },
      },
    );
    if (isProgressTty && !opts.quiet && opts.concurrency === 1) process.stderr.write('\r\x1b[2K');

    if (summary.rootFailed) {
      log(opts, `${label} ✗ ${url} — could not read the folder (${summary.rootError})`);
      return { url, status: 'failed', error: summary.rootError, summary, photos };
    }
    const status = photos.length > 0 ? 'ok' : 'empty';
    log(opts, `${label} ${status === 'ok' ? '✓' : '·'} ${url} — ${photos.length} photos, ` +
      `${summary.totalImages} files, ${summary.directoriesScanned} folders` +
      (summary.failedFolders.length ? `, ${summary.failedFolders.length} unreadable` : '') +
      (summary.limitReached ? ' (limit reached)' : ''));
    return { url, status, error: null, summary, photos };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(opts, `${label} ✗ ${url} — ${message}`);
    return { url, status: 'failed', error: message, summary: null, photos };
  }
}

// ---------------------------------------------------------------------------
// Downloads (--dump)
// ---------------------------------------------------------------------------

// One path segment that is valid on Windows as well as macOS/Linux
function safeSegment(segment: string): string {
  const cleaned = segment.replace(/[<>:"|?*\x00-\x1f\\]/g, '_').replace(/[. ]+$/, '');
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? '_' : cleaned;
}

// <dir>/<host>/<path>, e.g. mirror/example.com_8080/wp-content/uploads/2024/03/photo.jpg
function dumpPath(root: string, fileUrl: string): string {
  const u = new URL(fileUrl);
  const segments = u.pathname.split('/').filter(Boolean).map(s => safeSegment(decodeURIComponent(s)));
  return path.join(root, safeSegment(u.host), ...segments);
}

async function dumpSite(site: SiteResult, opts: CliOptions): Promise<void> {
  const root = path.resolve(opts.dump as string);
  const files = opts.variants ? site.photos.flatMap(p => p.variants) : site.photos;
  const manifest: object[] = [];
  let next = 0;

  const worker = async () => {
    while (next < files.length) {
      const file = files[next++];
      const target = dumpPath(root, file.url);
      if (!target.startsWith(root + path.sep)) continue;
      try {
        const response = await fetchTarget(file.url, { responseType: 'arraybuffer' });
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(response.data));
        manifest.push({ url: file.url, path: path.relative(root, target), bytes: Buffer.byteLength(response.data) });
      } catch (error) {
        manifest.push({ url: file.url, path: path.relative(root, target), error: (error as Error).message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, worker));

  const siteDir = path.join(root, safeSegment(new URL(site.url).host));
  fs.mkdirSync(siteDir, { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'manifest.json'), JSON.stringify({ site: site.url, files: manifest }, null, 2) + '\n');
  const ok = manifest.filter((m: any) => !m.error).length;
  log(opts, `  saved ${ok}/${files.length} files to ${siteDir}`);
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

// Folder relative to the uploads root (2024/03) when there is one, else to the scanned URL
function relativeFolder(folder: string, siteUrl: string): string {
  const uploads = folder.toLowerCase().lastIndexOf('/uploads/');
  if (uploads >= 0) return folder.slice(uploads + '/uploads/'.length).replace(/\/$/, '');
  const base = new URL(siteUrl).pathname;
  return (folder.startsWith(base) ? folder.slice(base.length) : folder).replace(/\/$/, '');
}

function photoRecord(site: SiteResult, photo: PhotoGroup) {
  return {
    site: site.url,
    folder: relativeFolder(photo.folder, site.url),
    name: photo.name,
    url: photo.url,
    size_bytes: photo.sizeBytes,
    modified: photo.modified || null,
    variant_count: photo.variantCount,
  };
}

function fileRecords(site: SiteResult, photo: PhotoGroup) {
  return photo.variants.map(v => ({
    site: site.url,
    folder: relativeFolder(photo.folder, site.url),
    photo: photo.name,
    name: v.name,
    url: v.url,
    size_bytes: v.sizeBytes,
    modified: v.modified || null,
    dimensions: v.dimensions,
    is_original: v.url === photo.url,
  }));
}

function records(site: SiteResult, opts: CliOptions): object[] {
  return opts.variants
    ? site.photos.flatMap(p => fileRecords(site, p))
    : site.photos.map(p => photoRecord(site, p));
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function humanSize(bytes: number): string {
  if (!bytes) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

class Output {
  private csvHeaderWritten = false;
  private jsonSites: object[] = [];

  constructor(private opts: CliOptions) {}

  // Streamed formats are written as each site finishes; json keeps input order
  site(site: SiteResult, index: number) {
    const out = process.stdout;
    switch (this.opts.format) {
      case 'jsonl':
        for (const record of records(site, this.opts)) out.write(JSON.stringify(record) + '\n');
        break;
      case 'csv': {
        const rows = records(site, this.opts);
        if (!this.csvHeaderWritten) {
          const header = this.opts.variants
            ? ['site', 'folder', 'photo', 'name', 'url', 'size_bytes', 'modified', 'dimensions', 'is_original']
            : ['site', 'folder', 'name', 'url', 'size_bytes', 'modified', 'variant_count'];
          out.write(header.join(',') + '\n');
          this.csvHeaderWritten = true;
        }
        for (const row of rows) out.write(Object.values(row).map(csvCell).join(',') + '\n');
        break;
      }
      case 'json':
        this.jsonSites[index] = {
          url: site.url,
          status: site.status,
          error: site.error,
          totals: site.summary && {
            photos: site.photos.length,
            files: site.summary.totalImages,
            folders: site.summary.directoriesScanned,
            unreadable_folders: site.summary.failedFolders.length,
          },
          limit_reached: site.summary?.limitReached ?? false,
          [this.opts.variants ? 'files' : 'photos']: records(site, this.opts),
        };
        break;
      case 'table':
        this.table(site);
        break;
    }
  }

  private table(site: SiteResult) {
    const out = process.stdout;
    out.write(`\n${site.url}\n`);
    if (site.status === 'failed') {
      out.write(`  could not read the folder (${site.error})\n`);
      return;
    }
    const s = site.summary!;
    out.write(`  ${site.photos.length} photos · ${s.totalImages} files · ${s.directoriesScanned} folders` +
      (s.limitReached ? ' · limit reached' : '') + '\n');
    if (site.photos.length === 0) return;

    const rows = this.opts.variants
      ? site.photos.flatMap(p => p.variants.map(v => [relativeFolder(p.folder, site.url), v.name, humanSize(v.sizeBytes), v.dimensions || 'original']))
      : site.photos.map(p => [relativeFolder(p.folder, site.url), p.name, humanSize(p.sizeBytes), `${p.variantCount} ${p.variantCount === 1 ? 'size' : 'sizes'}`]);
    const header = ['FOLDER', this.opts.variants ? 'FILE' : 'PHOTO', 'SIZE', this.opts.variants ? 'VARIANT' : 'COPIES'];
    const widths = header.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)));
    const line = (cells: string[]) => '  ' + cells.map((c, i) => (i === 2 ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join('  ').trimEnd() + '\n';
    out.write(line(header));
    for (const row of rows) out.write(line(row));
  }

  finish() {
    if (this.opts.format === 'json') {
      process.stdout.write(JSON.stringify({ version: VERSION, scanned_at: new Date().toISOString(), sites: this.jsonSites }, null, 2) + '\n');
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function main(): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  let urls: string[];
  try {
    parsed = parseArgs(process.argv.slice(2));
    if (parsed === 'help') { process.stdout.write(HELP); return 0; }
    if (parsed === 'version') { process.stdout.write(VERSION + '\n'); return 0; }
    urls = await collectUrls(parsed.inputs);
    if (urls.length === 0) throw new UsageError('no URLs to scan');
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`wp-scan: ${error.message}\nTry "wp-scan --help".\n`);
      return 2;
    }
    throw error;
  }
  const opts = parsed;
  const output = new Output(opts);
  const results: SiteResult[] = new Array(urls.length);

  // Sites run in order (or a few at a time with --concurrency), pausing between them
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const index = next++;
      const label = urls.length > 1 ? `[${index + 1}/${urls.length}]` : '';
      if (index > 0 && opts.delay > 0) await sleep(opts.delay);
      const site = await scanSite(urls[index], opts, label);
      results[index] = site;
      if (opts.dump && site.photos.length > 0) await dumpSite(site, opts);
      output.site(site, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, urls.length) }, worker));
  output.finish();

  if (results.some(r => r.status === 'failed')) return 2;
  return results.some(r => r.status === 'ok') ? 0 : 1;
}

// The reader went away (e.g. `wp-scan … | head`): stop quietly, like other CLI tools
function isClosedPipe(error: any): boolean {
  return error && error.code === 'EPIPE';
}
process.stdout.on('error', (error) => { if (isClosedPipe(error)) process.exit(0); else throw error; });
process.on('uncaughtException', (error) => {
  if (isClosedPipe(error)) process.exit(0);
  console.error(error);
  process.exit(2);
});

main().then(
  (code) => { process.exitCode = code; },
  (error) => {
    if (isClosedPipe(error)) process.exit(0);
    process.stderr.write(`wp-scan: ${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 2;
  },
);
