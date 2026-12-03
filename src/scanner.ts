// Shared scanning engine, used by the web server (src/server.ts) and the
// command-line tool (src/cli.ts).
//
// It reads one open directory listing (Apache or nginx autoindex), groups the
// WordPress resized copies of each image, and walks subfolders, optionally
// newest year/month first. It only ever reads the URL it is given and folders
// below it.
import path from 'path';
import axios from 'axios';
import cheerio from 'cheerio';
import { isDemoUrl, demoGet } from './demo';

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.ico'];
export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const REQUEST_TIMEOUT_MS = 20000;

// Every request to a target site goes through here. The built-in demo host is
// answered from the bundled sample site and never contacted.
export async function fetchTarget(url: string, config: any = {}): Promise<any> {
  if (isDemoUrl(url)) return demoGet(url, config);
  return axios.get(url, {
    timeout: REQUEST_TIMEOUT_MS,
    ...config,
    headers: { 'User-Agent': USER_AGENT, ...(config.headers || {}) },
  });
}

export function parseSize(sizeStr: string): number {
  if (!sizeStr || sizeStr === '-') return 0;
  const match = sizeStr.trim().match(/^([\d.]+)\s*([KMGT]?)B?$/i);
  if (!match) return 0;
  const multipliers: { [key: string]: number } = { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
  return Math.round(parseFloat(match[1]) * (multipliers[match[2].toUpperCase()] || 1));
}

export function isImageFile(filename: string): boolean {
  return IMAGE_EXTENSIONS.includes(path.extname(filename).toLowerCase());
}

// Strip WordPress-style resize suffixes to find the original an image belongs to.
// e.g. "photo-1024x683-156x106.jpg" -> { baseName: "photo", dimensions: "1024x683-156x106", ext: ".jpg" }
export function parseImageName(filename: string): { baseName: string; dimensions: string | null; ext: string } {
  const ext = path.extname(filename);
  let name = path.basename(filename, ext);

  let hasScaled = false;
  if (name.endsWith('-scaled')) {
    name = name.slice(0, -7);
    hasScaled = true;
  }

  const dimensions: string[] = [];
  const strip = (pattern: RegExp, format: (m: RegExpMatchArray) => string, repeat: boolean) => {
    let match = name.match(pattern);
    while (match) {
      dimensions.unshift(format(match));
      name = name.slice(0, -match[0].length);
      match = repeat ? name.match(pattern) : null;
    }
  };

  strip(/-(\d{2,4}x\d{2,4})$/, m => m[1], true);                  // -1024x768 (can repeat)
  strip(/\(pp_w(\d+)_h(\d+)\)$/, m => `${m[1]}x${m[2]}`, false);  // (pp_w800_h600)
  strip(/_(\d{2,4}x\d{2,4})$/, m => m[1], true);                  // _1024x768
  strip(/-(\d{2,4}x\d{2,4})@2x$/, m => `${m[1]}@2x`, false);      // -512x512@2x
  strip(/\.(\d{3,4}x\d{3,4})$/, m => m[1], false);                // .1024x768

  if (hasScaled) dimensions.push('scaled');
  if (dimensions.length > 0) {
    return { baseName: name, dimensions: dimensions.join('-'), ext };
  }
  return { baseName: name, dimensions: null, ext };
}

export interface ImageFile {
  name: string;
  url: string;
  size: string;
  sizeBytes: number;
  modified: string;
  dimensions: string | null; // null for the original upload
}

export interface PhotoVariant extends ImageFile {
  type: 'file';
  isImage: true;
}

export interface PhotoGroup {
  name: string;
  url: string;
  size: string;
  sizeBytes: number;
  modified: string;
  isImage: true;
  folder: string; // URL path of the folder, e.g. /wp-content/uploads/2024/03/
  variants: PhotoVariant[];
  variantCount: number;
}

// ---------------------------------------------------------------------------
// Directory listing parsing
// ---------------------------------------------------------------------------

export interface ListingEntry {
  url: string;
  name: string;
  isDir: boolean;
  size: string;
  modified: string;
}

const MONTHS: { [m: string]: string } = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

// "2024-03-05 14:02" (Apache) or "05-Mar-2024 14:02" (nginx, old Apache) -> "2024-03-05 14:02"
function parseListingDate(text: string): string {
  const iso = text.match(/(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (iso) return `${iso[1]} ${iso[2]}`;
  const dmy = text.match(/(\d{2})-([A-Za-z]{3})-(\d{4})\s+(\d{2}:\d{2})/);
  if (dmy && MONTHS[dmy[2].toLowerCase()]) return `${dmy[3]}-${MONTHS[dmy[2].toLowerCase()]}-${dmy[1]} ${dmy[4]}`;
  return '';
}

const SIZE_TOKEN = /^(-|\d+(\.\d+)?\s*[KMGT]?B?)$/i;

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// Size and date sit in the link's table row (Apache) or in the text after it (nginx <pre>)
function readListingMeta($: any, $link: any): { size: string; modified: string } {
  const $row = $link.closest('tr');
  if ($row.length) {
    let size = '-';
    let modified = '';
    $row.find('td').each((_: number, cell: any) => {
      const $cell = $(cell);
      if ($cell.find('a').length) return;
      const text = $cell.text().trim();
      if (!modified) modified = parseListingDate(text);
      if (SIZE_TOKEN.test(text) && text !== '-') size = text;
    });
    return { size, modified };
  }

  const next = ($link[0] as any)?.next;
  const after = next && next.type === 'text' ? String(next.data).split('\n')[0] : '';
  const tokens = after.trim().split(/\s+/);
  const last = tokens[tokens.length - 1] || '';
  return { size: SIZE_TOKEN.test(last) ? last : '-', modified: parseListingDate(after) };
}

// Direct children of a folder listing. Links that leave the folder (parent,
// other sites, sort links) are ignored, so a scan can only ever go deeper.
export function parseListing(html: string, folderUrl: string): ListingEntry[] {
  const $ = cheerio.load(html);
  const base = new URL(folderUrl.endsWith('/') ? folderUrl : folderUrl + '/');
  const entries: ListingEntry[] = [];
  const seen = new Set<string>();

  $('a').each((_, element) => {
    const $link = $(element);
    const href = $link.attr('href');
    if (!href || href.startsWith('?') || href.startsWith('#') || /^(mailto|javascript):/i.test(href)) return;

    let target: URL;
    try {
      target = new URL(href, base);
    } catch {
      return;
    }
    if (target.origin !== base.origin) return;
    target.hash = '';
    target.search = '';
    if (!target.pathname.startsWith(base.pathname) || target.pathname === base.pathname) return;

    const isDir = target.pathname.endsWith('/');
    const name = safeDecode(target.pathname.slice(base.pathname.length).replace(/\/$/, ''));
    if (!name || name.includes('/') || seen.has(target.href)) return;
    seen.add(target.href);

    entries.push({ url: target.href, name, isDir, ...readListingMeta($, $link) });
  });

  return entries;
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

export interface ScanOptions {
  url: string;
  recursive?: boolean;
  depth?: number;
  maxImages?: number;
  newestFirst?: boolean;
  isAborted?: () => boolean;
}

export interface ScanProgress {
  currentUrl: string;
  directoriesScanned: number;
  totalDirectories: number;
  imagesFound: number;
}

export interface ScanCallbacks {
  onProgress?: (progress: ScanProgress) => void;
  // Called once per folder with that folder's finished photo groups
  onBatch?: (photos: PhotoGroup[], filesInFolder: number, imagesFound: number) => void;
  onLimit?: (maxImages: number) => void;
  onFolderError?: (url: string, message: string) => void;
}

export interface ScanSummary {
  url: string;
  totalImages: number;
  totalGrouped: number;
  directoriesScanned: number;
  failedFolders: string[];
  limitReached: boolean;
  rootFailed: boolean;
  rootError: string | null;
  aborted: boolean;
}

// Year (4 digits) or month (2 digits) folder name, for newest-first ordering
function folderRank(dirUrl: string): number {
  const name = safeDecode(dirUrl.replace(/\/$/, '').split('/').pop() || '');
  return /^(\d{2}|\d{4})$/.test(name) ? Number(name) : -1;
}

function errorMessage(error: any): string {
  if (error?.response?.status) return `HTTP ${error.response.status}`;
  if (error?.code) return String(error.code);
  return error instanceof Error ? error.message : 'Unknown error';
}

function toPhotoGroup(files: ImageFile[], folder: string): PhotoGroup {
  const variants = [...files].sort((a, b) => b.sizeBytes - a.sizeBytes);
  // The upload without a size suffix is the original; otherwise the largest copy
  const primary = variants.find(v => v.dimensions === null) || variants[0];
  return {
    name: primary.name,
    url: primary.url,
    size: primary.size,
    sizeBytes: primary.sizeBytes,
    modified: primary.modified,
    isImage: true,
    folder,
    variants: variants.map(v => ({ ...v, type: 'file' as const, isImage: true as const })),
    variantCount: variants.length,
  };
}

export async function scanUploads(options: ScanOptions, callbacks: ScanCallbacks = {}): Promise<ScanSummary> {
  const recursive = options.recursive ?? true;
  const depth = options.depth ?? 3;
  const maxImages = options.maxImages ?? 2000;
  const isAborted = options.isAborted ?? (() => false);
  const startUrl = options.url.endsWith('/') ? options.url : options.url + '/';

  const visited = new Set<string>();
  const failedFolders: string[] = [];
  let directoriesScanned = 0;
  let totalDirectories = 1;
  let totalImages = 0;
  let totalGrouped = 0;
  let limitReached = false;
  let rootError: string | null = null;

  const hitLimit = () => {
    if (!limitReached) {
      limitReached = true;
      callbacks.onLimit?.(maxImages);
    }
  };

  async function visit(folderUrl: string, level: number): Promise<void> {
    if (isAborted() || limitReached || level > depth || visited.has(folderUrl)) return;
    if (totalImages >= maxImages) return hitLimit();

    visited.add(folderUrl);
    directoriesScanned++;
    callbacks.onProgress?.({ currentUrl: folderUrl, directoriesScanned, totalDirectories, imagesFound: totalImages });

    let entries: ListingEntry[];
    try {
      const response = await fetchTarget(folderUrl);
      entries = parseListing(String(response.data), folderUrl);
    } catch (error) {
      const message = errorMessage(error);
      failedFolders.push(folderUrl);
      if (level === 0) rootError = message;
      callbacks.onFolderError?.(folderUrl, message);
      return;
    }
    if (isAborted()) return;

    // Group keys only need the base name: all variants of an upload share its folder
    const groups = new Map<string, ImageFile[]>();
    const subfolders: string[] = [];
    let filesInFolder = 0;

    for (const entry of entries) {
      if (entry.isDir) {
        if (recursive) subfolders.push(entry.url);
        continue;
      }
      if (!isImageFile(entry.name)) continue;
      if (totalImages >= maxImages) {
        hitLimit();
        break;
      }
      const parsed = parseImageName(entry.name);
      const key = `${parsed.baseName}${parsed.ext}`.toLowerCase();
      const file: ImageFile = {
        name: entry.name,
        url: entry.url,
        size: entry.size,
        sizeBytes: parseSize(entry.size),
        modified: entry.modified,
        dimensions: parsed.dimensions,
      };
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(file);
      filesInFolder++;
      totalImages++;
    }

    if (groups.size > 0) {
      const folder = new URL(folderUrl).pathname;
      const photos = [...groups.values()].map(files => toPhotoGroup(files, folder));
      totalGrouped += photos.length;
      callbacks.onBatch?.(photos, filesInFolder, totalImages);
    }

    if (recursive && !limitReached) {
      if (options.newestFirst) {
        subfolders.sort((a, b) => (folderRank(b) - folderRank(a)) || a.localeCompare(b));
      }
      totalDirectories += subfolders.length;
      for (const subfolder of subfolders) {
        if (limitReached || isAborted()) break;
        await visit(subfolder, level + 1);
      }
    }
  }

  await visit(startUrl, 0);

  return {
    url: startUrl,
    totalImages,
    totalGrouped,
    directoriesScanned,
    failedFolders,
    limitReached,
    rootFailed: rootError !== null,
    rootError,
    aborted: isAborted(),
  };
}
