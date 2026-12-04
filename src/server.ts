import express from 'express';
import type { Request, Response } from 'express';
import cors from 'cors';
import cheerio from 'cheerio';
import path from 'path';
import {
  IMAGE_EXTENSIONS, fetchTarget, parseSize, isImageFile, parseImageName, parseListing, scanUploads,
} from './scanner';
import type { PhotoGroup } from './scanner';

const app = express();

// Every listing and image request to a target site goes through the shared
// scanner's fetch (which also answers the built-in demo host locally)
const getTarget = fetchTarget;
const PORT = 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

interface FileEntry {
  name: string;
  url: string;
  size: string;
  sizeBytes: number;
  modified: string;
  type: 'file' | 'directory';
  isImage: boolean;
  baseName?: string;  // Base name without dimension suffix
  dimensions?: string; // e.g., "1200x800"
}

interface GroupedImage {
  name: string;
  url: string;
  size: string;
  sizeBytes: number;
  modified: string;
  isImage: boolean;
  variants: FileEntry[];  // All size variants of this image
  variantCount: number;
}

interface ScanResult {
  baseUrl: string;
  files: FileEntry[];
  directories: string[];
}

// Group images by their base name, keeping the largest as primary
function groupImagesByBaseName(images: FileEntry[]): GroupedImage[] {
  const groups = new Map<string, FileEntry[]>();
  
  for (const img of images) {
    const parsed = parseImageName(img.name);
    // Group by base name and extension ONLY (ignore folder path)
    // This ensures variants are grouped even if WordPress scatters them
    const groupKey = `${parsed.baseName}${parsed.ext}`.toLowerCase();
    
    // Store parsed info on the entry
    img.baseName = parsed.baseName;
    img.dimensions = parsed.dimensions || undefined;
    
    if (!groups.has(groupKey)) {
      groups.set(groupKey, []);
      console.log(`🗂️ New group: "${groupKey}" from "${img.name}"`);
    }
    groups.get(groupKey)!.push(img);
  }
  
  // Log grouping results
  console.log(`📊 Total groups: ${groups.size}, Total images: ${images.length}`);
  for (const [key, variants] of groups) {
    if (variants.length > 1) {
      console.log(`   Group "${key}": ${variants.length} variants`);
    }
  }
  
  const result: GroupedImage[] = [];
  
  for (const [_, variants] of groups) {
    // Sort variants by size (largest first)
    variants.sort((a, b) => b.sizeBytes - a.sizeBytes);
    
    // The primary is the one without dimensions suffix, or the largest
    let primary = variants.find(v => !v.dimensions) || variants[0];
    
    // If primary has 0 bytes but there's a larger variant, use that
    if (primary.sizeBytes === 0 && variants[0].sizeBytes > 0) {
      primary = variants[0];
    }
    
    result.push({
      name: primary.name,
      url: primary.url,
      size: primary.size,
      sizeBytes: primary.sizeBytes,
      modified: primary.modified,
      isImage: true,
      variants: variants,
      variantCount: variants.length
    });
  }
  
  return result;
}

async function parseDirectoryListing(url: string): Promise<ScanResult> {
  const response = await getTarget(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    }
  });
  
  const $ = cheerio.load(response.data);
  const files: FileEntry[] = [];
  const directories: string[] = [];
  
  // Normalize base URL
  const baseUrl = url.endsWith('/') ? url : url + '/';
  
  console.log(`Parsing: ${url}`);
  
  // Method 1: Find all anchor tags and filter
  $('a').each((_, element) => {
    const $el = $(element);
    let href = $el.attr('href');
    let name = $el.text().trim();
    
    if (!href) return;
    
    // Skip navigation links
    if (href === '../' || href === './' || href === '/' || 
        href.startsWith('?') || href.startsWith('#') ||
        (href.includes('://') && !href.startsWith(baseUrl.split('/').slice(0, 3).join('/')))) {
      return;
    }
    
    // Skip parent directory and sorting links
    if (name === 'Parent Directory' || name === 'Name' || name === 'Last modified' || 
        name === 'Size' || name === 'Description' || name === '' || name === '..') {
      return;
    }
    
    // Handle absolute paths on same domain
    if (href.startsWith('/')) {
      const urlObj = new URL(url);
      href = urlObj.origin + href;
    }
    
    // Make relative URLs absolute
    if (!href.startsWith('http')) {
      href = baseUrl + href;
    }
    
    // IMPORTANT: Get the actual filename from the href, not the truncated display text
    // Apache often shows truncated names like "blueberry-corner-pho..>" but href has full name
    const hrefParts = href.split('/');
    const filenameFromHref = decodeURIComponent(hrefParts[hrefParts.length - 1] || hrefParts[hrefParts.length - 2] || '');
    
    // If name ends with "..>" or is clearly truncated, use href instead
    if (name.endsWith('..>') || name.endsWith('..') || 
        (filenameFromHref.length > name.length && !filenameFromHref.endsWith('/'))) {
      name = filenameFromHref;
    }
    
    // Get parent row for size/date info (table format)
    const $row = $el.closest('tr');
    let size = '-';
    let modified = '';
    
    if ($row.length) {
      // Table format - try multiple cell patterns
      const cells = $row.find('td');
      const allText = $row.text();
      
      // Try to find date pattern
      const dateMatch = allText.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/);
      if (dateMatch) {
        modified = dateMatch[1];
      }
      
      // Try to find size pattern  
      const sizeMatch = allText.match(/\s([\d.]+[KMGT]?)\s*$/i) || 
                        allText.match(/\s([\d.]+\s*[KMGT])\s/i) ||
                        allText.match(/(\d+\.?\d*[KMGT])/i);
      if (sizeMatch) {
        size = sizeMatch[1].trim();
      }
      
      // Also try specific cells
      if (cells.length >= 4) {
        // Format: [icon] [name] [date] [size] [description]
        const sizeText = $(cells[cells.length - 2]).text().trim();
        const dateText = $(cells[cells.length - 3]).text().trim();
        if (sizeText && /[\d.]+[KMGT]?/i.test(sizeText)) {
          size = sizeText;
        }
        if (dateText && /\d{4}-\d{2}-\d{2}/.test(dateText)) {
          modified = dateText;
        }
      }
    } else {
      // Pre format - try to extract from surrounding text
      const parent = $el.parent();
      const text = parent.html() || '';
      const afterLink = text.split($el.toString())[1] || '';
      const match = afterLink.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+([\d.]+[KMGT]?|-)/i);
      if (match) {
        modified = match[1];
        size = match[2];
      }
    }
    
    const isDir = href.endsWith('/');
    const cleanName = name.replace(/\/$/, '');
    
    // Skip if name looks like a header
    if (cleanName.length === 0) return;
    
    if (isDir && !directories.includes(href)) {
      directories.push(href);
    }
    
    // Check if we already have this file
    if (files.some(f => f.url === href)) return;
    
    // Use filenameFromHref for image detection since it has the full extension
    const entry: FileEntry = {
      name: cleanName,
      url: href,
      size: size,
      sizeBytes: parseSize(size),
      modified: modified,
      type: isDir ? 'directory' : 'file',
      isImage: !isDir && isImageFile(filenameFromHref || cleanName)
    };
    
    files.push(entry);
  });
  
  console.log(`Found ${files.length} files, ${files.filter(f => f.isImage).length} images, ${directories.length} directories`);
  
  return { baseUrl, files, directories };
}

async function scanRecursively(url: string, depth: number = 2): Promise<FileEntry[]> {
  const allFiles: FileEntry[] = [];
  const visited = new Set<string>();
  
  async function scan(currentUrl: string, currentDepth: number): Promise<void> {
    if (currentDepth > depth || visited.has(currentUrl)) {
      return;
    }
    
    visited.add(currentUrl);
    
    try {
      const result = await parseDirectoryListing(currentUrl);
      
      for (const file of result.files) {
        if (file.type === 'file') {
          allFiles.push(file);
        }
      }
      
      // Recursively scan subdirectories
      for (const dir of result.directories) {
        await scan(dir, currentDepth + 1);
      }
    } catch (error) {
      console.error(`Error scanning ${currentUrl}:`, error);
    }
  }
  
  await scan(url, 0);
  return allFiles;
}

// API endpoint to scan a URL, streamed as server-sent events.
// The scanning itself lives in src/scanner.ts (shared with the CLI).
app.get('/api/scan-stream', async (req: Request, res: Response) => {
  const url = req.query.url as string;
  const recursive = req.query.recursive === 'true';
  const depth = parseInt(req.query.depth as string) || 3;
  const maxImages = parseInt(req.query.maxImages as string) || 2000;
  // stream=1: send each folder's photos as a 'batch' event as soon as that folder
  // is parsed, instead of one big list at the end
  const stream = req.query.stream === '1';
  // order=desc: visit year/month folders newest first; other folders come after
  const newestFirst = req.query.order === 'desc';

  if (!url) {
    res.status(400).json({ error: 'URL is required' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Stop crawling the target as soon as the page goes away
  let clientGone = false;
  req.on('close', () => { clientGone = true; });

  const send = (data: object) => {
    if (!clientGone) res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  const pending: PhotoGroup[] = [];

  try {
    const summary = await scanUploads(
      { url, recursive, depth, maxImages, newestFirst, isAborted: () => clientGone },
      {
        onProgress: (p) => send({
          type: 'progress',
          currentUrl: p.currentUrl.length > 60 ? '...' + p.currentUrl.slice(-57) : p.currentUrl,
          directoriesScanned: p.directoriesScanned,
          totalDirectories: p.totalDirectories,
          imagesFound: p.imagesFound,
        }),
        onBatch: (photos, files, imagesFound) => {
          if (stream) send({ type: 'batch', images: photos, files, imagesFound });
          else pending.push(...photos);
        },
        onLimit: (limit) => send({ type: 'warning', message: `Limit reached: stopped at ${limit} images` }),
        onFolderError: (folderUrl, message) => console.error(`Error scanning ${folderUrl} (${message})`),
      },
    );

    if (summary.rootFailed) {
      send({ type: 'error', message: `Could not read this folder: ${summary.rootError}` });
    } else {
      send({
        type: 'complete',
        success: true,
        totalImages: summary.totalImages,
        totalGrouped: summary.totalGrouped,
        directoriesScanned: summary.directoriesScanned,
        limitReached: summary.limitReached,
        images: pending,
      });
    }
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : 'Unknown error' });
  }

  res.end();
});

// Legacy POST endpoint (kept for compatibility)
app.post('/api/scan', async (req: Request, res: Response) => {
  try {
    const { url, recursive = false, depth = 2 } = req.body;
    
    if (!url) {
      res.status(400).json({ error: 'URL is required' });
      return;
    }
    
    let files: FileEntry[];
    
    if (recursive) {
      files = await scanRecursively(url, depth);
    } else {
      const result = await parseDirectoryListing(url);
      files = result.files;
    }
    
    // Filter to only images
    const images = files.filter(f => f.isImage);
    
    // Group images by base name (combine size variants)
    const groupedImages = groupImagesByBaseName(images);
    
    console.log(`Grouped ${images.length} images into ${groupedImages.length} unique photos`);
    
    res.json({
      success: true,
      totalFiles: files.length,
      totalImages: images.length,
      totalGrouped: groupedImages.length,
      files: files,
      images: groupedImages  // Return grouped images by default
    });
  } catch (error) {
    console.error('Scan error:', error);
    res.status(500).json({ 
      error: 'Failed to scan URL',
      message: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

// Proxy endpoint to fetch images (to avoid CORS issues)
app.get('/api/proxy', async (req: Request, res: Response) => {
  try {
    const imageUrl = req.query.url as string;
    
    if (!imageUrl) {
      res.status(400).send('URL is required');
      return;
    }
    
    // Stream the remote file straight through instead of buffering the whole
    // image in memory before sending it
    const response = await getTarget(imageUrl, {
      responseType: 'stream',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    const contentType = response.headers['content-type'] || 'image/jpeg';
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    // Remote files (SVGs in particular) are served from this app's origin, so
    // block any script in them from running here
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    res.set('X-Content-Type-Options', 'nosniff');

    const upstream = response.data as NodeJS.ReadableStream;
    // Stop fetching if the browser goes away mid-download
    res.on('close', () => { (upstream as any).destroy?.(); });
    upstream.on('error', () => { if (!res.headersSent) res.status(502); res.end(); });
    upstream.pipe(res);
  } catch (error) {
    if (!res.headersSent) res.status(500).send('Failed to fetch image');
  }
});

// Quick endpoint to list subdirectories only (for month selector)
app.get('/api/list-dirs', async (req: Request, res: Response) => {
  try {
    const url = req.query.url as string;
    
    if (!url) {
      res.status(400).json({ error: 'URL is required' });
      return;
    }
    
    const response = await getTarget(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    
    const $ = cheerio.load(response.data);
    const baseUrl = url.endsWith('/') ? url : url + '/';
    const directories: string[] = [];
    
    $('a').each((_, element) => {
      let href = $(element).attr('href');
      if (!href) return;
      
      // Skip navigation
      if (href === '../' || href === './' || href === '/' || href.startsWith('?')) return;
      
      // Only directories
      if (!href.endsWith('/')) return;
      
      // Make absolute
      if (href.startsWith('/')) {
        const urlObj = new URL(url);
        href = urlObj.origin + href;
      } else if (!href.startsWith('http')) {
        href = baseUrl + href;
      }
      
      // Extract directory name
      const parts = href.replace(/\/$/, '').split('/');
      const dirName = parts[parts.length - 1];
      
      // Skip parent references
      if (dirName && dirName !== '..' && !directories.includes(dirName)) {
        directories.push(dirName);
      }
    });
    
    res.json({ directories: directories.sort() });
  } catch (error) {
    res.status(500).json({ error: 'Failed to list directories' });
  }
});

// Browse years with image counts
// Year folders at an uploads root. Only the root listing is read (one request):
// per-year photo counts are filled in by the page from the gallery scan, which
// visits those folders one at a time anyway. (Counting them here meant requesting
// every year and month folder at once, which some sites answer by blocking.)
app.get('/api/browse-years', async (req: Request, res: Response) => {
  const url = req.query.url as string;

  if (!url) {
    return res.status(400).json({ error: 'URL is required' });
  }

  try {
    const baseUrl = url.endsWith('/') ? url : url + '/';
    const response = await getTarget(baseUrl);
    const years = parseListing(String(response.data), baseUrl)
      .filter(entry => entry.isDir && /^(19|20)\d{2}$/.test(entry.name))
      .map(entry => ({ name: entry.name, url: entry.url, imageCount: null as number | null }))
      .sort((a, b) => Number(b.name) - Number(a.name));

    res.json({ years, baseUrl, totalYears: years.length, totalImages: null });
  } catch (error) {
    console.error(`Browse years error for ${url}`);
    res.status(500).json({ error: 'Failed to browse years' });
  }
});

app.get('/', (req: Request, res: Response) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

app.listen(PORT, () => {
  console.log(`🖼️  OSINT-WORDPRESS-SCAN running at http://localhost:${PORT}`);
});
