// State
let images = [];
let filteredImages = [];
let totalImagesCount = 0;
let currentSort = 'date';
let currentView = 'grid';
let currentFilter = '';
let lightboxIndex = 0;
let currentVariantIndex = 0;
let cachedYearsData = null;

// Navigation: each scan gets a token so results from an abandoned scan are ignored
let navToken = 0;
let activeEventSource = null;
let currentLocation = null;
let historyIndex = 0;
let restoringHistory = false;

// Pagination
let currentPage = 1;
const ITEMS_PER_PAGE = 48; // 6x8 grid

// DOM Elements
const urlInput = document.getElementById('urlInput');
const scanBtn = document.getElementById('scanBtn');
const recursiveCheck = document.getElementById('recursiveCheck');
const depthInput = document.getElementById('depthInput');
const maxImagesInput = document.getElementById('maxImagesInput');
const controls = document.getElementById('controls');
const quickSelector = document.getElementById('quickSelector');
const yearSelector = document.getElementById('yearSelector');
const yearButtons = document.getElementById('yearButtons');
const monthSelector = document.getElementById('monthSelector');
const monthButtons = document.getElementById('monthButtons');

// Sidebar elements
const sidebar = document.getElementById('sidebar');
const sidebarYears = document.getElementById('sidebarYears');
const sidebarYearButtons = document.getElementById('sidebarYearButtons');
const sidebarMonths = document.getElementById('sidebarMonths');
const sidebarMonthButtons = document.getElementById('sidebarMonthButtons');
const mainContent = document.querySelector('.main-content');
const gallery = document.getElementById('gallery');
const emptyState = document.getElementById('emptyState');
const imageCount = document.getElementById('imageCount');
const fileCount = document.getElementById('fileCount');
const totalSize = document.getElementById('totalSize');
const filterInfo = document.getElementById('filterInfo');
const searchInput = document.getElementById('searchInput');
const clearSearch = document.getElementById('clearSearch');
const lightbox = document.getElementById('lightbox');
const lightboxImage = document.getElementById('lightboxImage');
const lightboxInfo = document.getElementById('lightboxInfo');
const lightboxClose = document.getElementById('lightboxClose');
const lightboxPrev = document.getElementById('lightboxPrev');
const lightboxNext = document.getElementById('lightboxNext');
const lightboxLoader = document.getElementById('lightboxLoader');
const yearBrowserCompact = document.getElementById('yearBrowserCompact');
const yearPills = document.getElementById('yearPills');
const browserStats = document.getElementById('browserStats');
const navSelectors = document.getElementById('navSelectors');

// Top bar copy of the URL field
const topbar = document.querySelector('.topbar');
const topbarSearch = document.getElementById('topbarSearch');
const topbarUrl = document.getElementById('topbarUrl');
const topbarScan = document.getElementById('topbarScan');
const mainInputGroup = document.querySelector('.url-input-section .input-group');

// Utilities
function formatSize(bytes) {
  if (bytes === 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0) + ' ' + units[i];
}

function extractFolderPath(url, baseUrl) {
  try {
    const urlObj = new URL(url);
    const baseObj = new URL(baseUrl);
    const relativePath = urlObj.pathname.replace(baseObj.pathname, '');
    const parts = relativePath.split('/').filter(Boolean);
    parts.pop(); // Remove filename
    return parts.length > 0 ? parts.join('/') : null;
  } catch {
    return null;
  }
}

// Get optimal thumbnail variant for gallery display
// Tries to pick a mid-range variant for good quality without being too heavy
function getOptimalThumbnail(img) {
  const variants = img.variants || [img];
  const count = variants.length;
  
  if (count === 1) {
    return variants[0];
  }
  
  // Helper: extract dimensions from filename (e.g., "photo-1200x800.jpg" -> 1200*800)
  function getDimensionScore(variant) {
    const match = variant.name.match(/(\d{3,4})x(\d{3,4})/);
    if (match) {
      return parseInt(match[1]) * parseInt(match[2]);
    }
    // No dimensions = original, treat as very large
    return variant.sizeBytes > 0 ? variant.sizeBytes * 10 : 10000000;
  }
  
  // Sort by dimension score (highest first) since sizeBytes might be 0
  const sortedByDimension = [...variants].sort((a, b) => getDimensionScore(b) - getDimensionScore(a));
  
  // Target: images around 800-1200px width (good for thumbnails)
  // This is usually in the 500KB-1MB range, or dimension score 600k-1.2M
  const TARGET_MIN_SCORE = 600 * 400;   // ~240k pixels
  const TARGET_MAX_SCORE = 1200 * 800;  // ~960k pixels
  
  // Find best match in target range
  for (const variant of sortedByDimension) {
    const score = getDimensionScore(variant);
    if (score >= TARGET_MIN_SCORE && score <= TARGET_MAX_SCORE) {
      return variant;
    }
  }
  
  // No match in range - pick by index
  // For many variants, pick around 30% from top
  if (count <= 3) {
    return sortedByDimension[0]; // Use largest
  }
  if (count <= 6) {
    return sortedByDimension[1]; // Second largest
  }
  
  // Many variants - pick index ~3-4
  const targetIndex = Math.min(3, Math.floor(count * 0.15));
  return sortedByDimension[targetIndex];
}

// Get highest resolution variant for lightbox (best quality)
// Get highest resolution variant for lightbox
function getHighestResolution(img) {
  const variants = img.variants || [img];
  if (variants.length === 1) return variants[0];
  
  // The upload without a size suffix is the original, which WordPress keeps at
  // full resolution; otherwise the copy with the most pixels wins
  function getDimensionScore(variant) {
    if (variant.dimensions === null) return Infinity;
    const match = variant.name.match(/(\d{2,4})x(\d{2,4})/);
    return match ? parseInt(match[1]) * parseInt(match[2]) : Infinity;
  }
  
  // Find variant with highest dimension score
  let best = variants[0];
  let bestScore = getDimensionScore(variants[0]);
  
  for (let i = 1; i < variants.length; i++) {
    const score = getDimensionScore(variants[i]);
    if (score > bestScore) {
      bestScore = score;
      best = variants[i];
    }
  }
  
  return best;
}

// Filtering
function filterImages(imgs, query) {
  if (!query || query.trim() === '') {
    return imgs;
  }
  
  const searchTerms = query.toLowerCase().split(/\s+/).filter(Boolean);
  
  return imgs.filter(img => {
    const name = img.name.toLowerCase();
    const url = img.url.toLowerCase();
    // Check if all search terms match (AND logic)
    return searchTerms.every(term => name.includes(term) || url.includes(term));
  });
}

function applyFilter() {
  currentFilter = searchInput.value;
  filteredImages = filterImages(images, currentFilter);
  currentPage = 1; // Reset to first page when filtering
  
  // Update clear button visibility
  clearSearch.style.display = currentFilter ? 'flex' : 'none';
  // Collapsed filter (phones): a dot on its button shows a filter is applied
  filterToggle.classList.toggle('has-filter', Boolean(currentFilter));
  
  // Update filter info
  if (currentFilter && filteredImages.length !== images.length) {
    filterInfo.textContent = `· ${filteredImages.length} shown`;
    filterInfo.style.display = 'inline';
  } else {
    filterInfo.style.display = 'none';
  }
  
  renderGallery();
}

// YYYYMM from a .../2024/03/... style URL (YYYY00 for a year folder, 0 otherwise)
function folderDateKey(url) {
  const month = url.match(/\/((?:19|20)\d{2})\/(\d{2})\//);
  if (month) return Number(month[1]) * 100 + Number(month[2]);
  const year = url.match(/\/((?:19|20)\d{2})\//);
  return year ? Number(year[1]) * 100 : 0;
}

// Listing dates look like "2024-03-05 10:22"; the T keeps Safari's parser happy
function modifiedTime(img) {
  return img.modified ? Date.parse(img.modified.replace(' ', 'T')) || 0 : 0;
}

// Sorting
function sortImages(imgs, sortBy) {
  const sorted = [...imgs];
  
  switch(sortBy) {
    case 'name':
      sorted.sort((a, b) => a.name.localeCompare(b.name));
      break;
    case 'size-asc':
      sorted.sort((a, b) => a.sizeBytes - b.sizeBytes);
      break;
    case 'size-desc':
      sorted.sort((a, b) => b.sizeBytes - a.sizeBytes);
      break;
    case 'date':
      // Newest folder first (year, then month), then newest file, then name
      sorted.sort((a, b) =>
        (folderDateKey(b.url) - folderDateKey(a.url)) ||
        (modifiedTime(b) - modifiedTime(a)) ||
        a.name.localeCompare(b.name)
      );
      break;
  }
  
  return sorted;
}

// Pagination helpers
function getTotalPages(items) {
  return Math.ceil(items.length / ITEMS_PER_PAGE);
}

function getPageItems(items, page) {
  const start = (page - 1) * ITEMS_PER_PAGE;
  const end = start + ITEMS_PER_PAGE;
  return items.slice(start, end);
}

function loadMoreImages() {
  if (isLoadingMore || displayedCount >= allSortedImages.length) return;
  isLoadingMore = true;
  renderGallery('more');
}

// Infinite scroll state
let displayedCount = 0;
let isLoadingMore = false;
let allSortedImages = [];
let isScanning = false;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function createIndicator(className, html) {
  const el = document.createElement('div');
  el.className = className;
  el.innerHTML = html;
  return el;
}

function createSkeletonCard() {
  const el = document.createElement('div');
  el.className = 'image-card skeleton-card';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = `
    <div class="image-wrapper"></div>
    <div class="card-info">
      <div class="skeleton-line"></div>
      <div class="skeleton-line short"></div>
    </div>
  `;
  return el;
}

// Ordered, debounced image loading.
// A card only starts loading once it has stayed within 300px of the viewport
// for LOAD_DELAY_MS, so fast scrolling past it never triggers a request.
// Waiting cards load top-to-bottom, at most MAX_PARALLEL_LOADS at a time.
const LOAD_DELAY_MS = 150;
const MAX_PARALLEL_LOADS = 4;

const imageLoader = (() => {
  const pending = new Map();
  const queue = new Set();
  const inFlight = new Set();

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const card = entry.target;
      if (card.dataset.state !== 'idle') continue;
      if (entry.isIntersecting) {
        if (pending.has(card) || queue.has(card)) continue;
        pending.set(card, setTimeout(() => {
          pending.delete(card);
          queue.add(card);
          pump();
        }, LOAD_DELAY_MS));
      } else {
        clearTimeout(pending.get(card));
        pending.delete(card);
        queue.delete(card);
      }
    }
  }, { rootMargin: '300px 0px' });

  // Cards actually on screen go first, then the pre-load margin; each group in page order
  function priority(card) {
    const rect = card.getBoundingClientRect();
    const onScreen = rect.bottom > 0 && rect.top < window.innerHeight;
    return (onScreen ? 0 : 1e6) + Number(card.dataset.index);
  }

  function pump() {
    while (inFlight.size < MAX_PARALLEL_LOADS && queue.size > 0) {
      let next = null;
      let best = Infinity;
      for (const card of queue) {
        const p = priority(card);
        if (p < best) {
          best = p;
          next = card;
        }
      }
      queue.delete(next);
      start(next);
    }
  }

  function start(card) {
    const img = card.querySelector('img');
    const wrapper = card.querySelector('.image-wrapper');
    card.dataset.state = 'loading';
    inFlight.add(card);
    const finish = (ok) => {
      if (!inFlight.delete(card)) return;
      card.dataset.state = ok ? 'loaded' : 'error';
      wrapper.classList.add(ok ? 'loaded' : 'error');
      observer.unobserve(card);
      pump();
    };
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = img.dataset.src;
  }

  return {
    observe(cards) {
      for (const card of cards) observer.observe(card);
    },
    reset() {
      pending.forEach(clearTimeout);
      pending.clear();
      queue.clear();
      // Stop downloads that are no longer needed
      for (const card of inFlight) {
        const img = card.querySelector('img');
        img.onload = img.onerror = null;
        img.removeAttribute('src');
      }
      inFlight.clear();
      observer.disconnect();
    },
  };
})();

// Cards are kept per image URL, so re-sorting or a new batch moves existing
// cards instead of re-creating them (loaded images never reload or flash).
const cardCache = new Map();

function resetGalleryCards() {
  imageLoader.reset();
  cardCache.clear();
  displayedCount = 0;
  allSortedImages = [];
  gallery.replaceChildren();
}

function createCard(img, baseUrl) {
  const thumbnail = getOptimalThumbnail(img);
  const highRes = getHighestResolution(img);
  const folderPath = extractFolderPath(img.url, baseUrl);
  const hasVariants = img.variantCount && img.variantCount > 1;

  const card = document.createElement('div');
  card.className = 'image-card is-new';
  card.dataset.url = img.url;
  card.dataset.state = 'idle';
  card.innerHTML = `
    ${folderPath ? `<span class="folder-badge" title="${escapeHtml(folderPath)}">${escapeHtml(folderPath)}</span>` : ''}
    ${hasVariants ? `<span class="variant-badge" title="${img.variantCount} sizes available">${img.variantCount} sizes</span>` : ''}
    <div class="image-wrapper">
      <img alt="${escapeHtml(img.name)}" decoding="async"
           data-src="/api/proxy?url=${encodeURIComponent(thumbnail.url)}">
    </div>
    <div class="card-info">
      <div class="filename" title="${escapeHtml(highRes.name)}">${escapeHtml(highRes.name)}</div>
      <div class="file-meta">
        ${highRes.sizeBytes > 0 ? `<span class="file-size">${formatSize(highRes.sizeBytes)}</span>` : ''}
        ${highRes.modified ? `<span class="file-date">${escapeHtml(highRes.modified)}</span>` : ''}
      </div>
    </div>
  `;
  card.addEventListener('animationend', () => card.classList.remove('is-new'), { once: true });
  return card;
}

function updateGalleryStats() {
  const total = images.reduce((sum, img) => sum + img.sizeBytes, 0);
  imageCount.textContent = `${images.length.toLocaleString()} ${images.length === 1 ? 'photo' : 'photos'}`;
  fileCount.textContent = totalImagesCount > images.length ? `${totalImagesCount.toLocaleString()} files` : '';
  totalSize.textContent = formatSize(total);
  totalSize.parentElement.classList.toggle('no-size', total === 0);
}

// Rendering
// mode: 'reset' (sort/filter changed), 'more' (infinite scroll), 'refresh' (new batch)
function renderGallery(mode = 'reset') {
  const displayImages = currentFilter ? filteredImages : images;
  allSortedImages = sortImages(displayImages, currentSort);
  const baseUrl = urlInput.value.trim();

  if (mode === 'more') displayedCount += ITEMS_PER_PAGE;
  else if (mode === 'refresh') displayedCount = Math.max(displayedCount, ITEMS_PER_PAGE);
  else displayedCount = ITEMS_PER_PAGE;
  displayedCount = Math.min(displayedCount, allSortedImages.length);

  updateGalleryStats();

  if (allSortedImages.length === 0 && currentFilter) {
    gallery.replaceChildren(createIndicator('no-results', `
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <circle cx="11" cy="11" r="8"/>
        <path d="M21 21l-4.35-4.35"/>
        <path d="M8 8l6 6M14 8l-6 6"/>
      </svg>
      <p>No images match "<strong>${escapeHtml(currentFilter)}</strong>"</p>
    `));
    isLoadingMore = false;
    return;
  }

  const cards = allSortedImages.slice(0, displayedCount).map((img, i) => {
    let card = cardCache.get(img.url);
    if (!card) {
      card = createCard(img, baseUrl);
      cardCache.set(img.url, card);
    }
    card.dataset.index = i;
    return card;
  });

  const extras = [];
  if (displayedCount < allSortedImages.length) {
    extras.push(createIndicator('load-more-indicator', '<div class="load-more-spinner"></div><span>Loading more…</span>'));
  } else if (isScanning) {
    // More photos are still being found: keep a few placeholders at the end
    for (let i = 0; i < 4; i++) extras.push(createSkeletonCard());
  } else if (allSortedImages.length > 0) {
    const shown = allSortedImages.length;
    extras.push(createIndicator('end-indicator', `<span>${shown === 1 ? '1 photo shown' : `All ${shown.toLocaleString()} photos shown`}</span>`));
  }

  gallery.replaceChildren(...cards, ...extras);
  imageLoader.observe(cards);
  isLoadingMore = false;
}

// Coalesce re-renders while batches stream in
let renderScheduled = false;
function scheduleGalleryRefresh() {
  if (renderScheduled) return;
  renderScheduled = true;
  setTimeout(() => {
    renderScheduled = false;
    renderGallery('refresh');
  }, 120);
}

function showSkeletonGrid(count = 8) {
  gallery.replaceChildren(...Array.from({ length: count }, createSkeletonCard));
}

// Scan status lives in the URL field: the Scan buttons show the state
// ("Scanning…", "12 found", "✓ 40 photos") and a thin bar along the bottom of
// the field shows progress.
const scanLabel = scanBtn.querySelector('.scan-label');
const scanProgressBars = document.querySelectorAll('.scan-progress');
const scanStatusLive = document.getElementById('scanStatusLive');

const scanStatus = (() => {
  let resetTimer = null;
  // The folder total grows as the scan discovers subfolders; never move the bar backwards
  let highestPercent = 0;
  let percentKnown = false;
  let foundCount = 0;

  const compactLabels = window.matchMedia('(max-width: 720px)');

  // "42% · 12 found", "42%", "12 found" or "Scanning…", depending on what is known yet.
  // Phones drop the word "found" to leave room for the URL: "42% · 12".
  function busyLabel() {
    const parts = [];
    if (percentKnown) parts.push(`${Math.floor(highestPercent)}%`);
    if (foundCount > 0) {
      const count = foundCount.toLocaleString();
      parts.push(compactLabels.matches && percentKnown ? count : `${count} found`);
    }
    return parts.length > 0 ? parts.join(' · ') : 'Scanning…';
  }

  function setButtons(state, label) {
    for (const btn of [scanBtn, topbarScan]) {
      btn.dataset.state = state;
      btn.setAttribute('aria-busy', String(state === 'busy'));
    }
    scanLabel.textContent = label;
    topbarScan.title = label;
    topbarScan.setAttribute('aria-label', state === 'idle' ? 'Scan' : label);
  }

  function setBar(mode, percent = 0) {
    for (const bar of scanProgressBars) {
      bar.dataset.mode = mode;
      bar.style.setProperty('--progress', `${percent}%`);
    }
  }

  function settle(state, label, barMode) {
    clearTimeout(resetTimer);
    setButtons(state, label);
    setBar(barMode, 100);
    scanStatusLive.textContent = label;
    resetTimer = setTimeout(() => scanStatus.idle(), 2200);
  }

  return {
    start(label = 'Scanning…') {
      clearTimeout(resetTimer);
      highestPercent = 0;
      percentKnown = false;
      foundCount = 0;
      setButtons('busy', label);
      setBar('indeterminate');
      scanStatusLive.textContent = label;
    },
    // directories scanned / total known so far, plus photos found.
    // Capped at 95% until the scan reports completion.
    progress({ dirs, total, found }) {
      foundCount = found;
      if (total > 1) {
        percentKnown = true;
        highestPercent = Math.max(highestPercent, Math.min((dirs / total) * 100, 95));
        setBar('determinate', highestPercent);
      }
      setButtons('busy', busyLabel());
    },
    found(count) {
      if (scanBtn.dataset.state !== 'busy') return;
      foundCount = count;
      setButtons('busy', busyLabel());
    },
    done(label) {
      settle('done', label, 'complete');
    },
    fail(label = 'Failed') {
      settle('failed', label, 'failed');
    },
    idle() {
      clearTimeout(resetTimer);
      setButtons('idle', 'Scan');
      setBar('hidden');
    },
  };
})();

// Scanning with SSE
// Check if URL is at uploads root level (wp-content or wp-content/uploads)
function isUploadsRoot(url) {
  const normalized = url.replace(/\/+$/, '').toLowerCase();
  return normalized.endsWith('/wp-content') || 
         normalized.endsWith('/wp-content/uploads') ||
         normalized.endsWith('wp-content') ||
         normalized.endsWith('wp-content/uploads');
}

// Browse years at uploads root
async function browseYears(url, token = startNavigation(), refresh = false) {
  isScanning = false;
  images = [];
  filteredImages = [];
  totalImagesCount = 0;
  resetGalleryCards();
  hideSidebar();
  controls.style.display = 'none';
  quickSelector.style.display = 'none';
  emptyState.classList.add('hidden');
  
  // Adjust URL to point to uploads folder
  let uploadsUrl = url.replace(/\/+$/, '');
  if (uploadsUrl.toLowerCase().endsWith('/wp-content')) {
    uploadsUrl += '/uploads';
  }
  uploadsUrl += '/';
  
  // Navigating back to the tiles reuses the counts already fetched, so the
  // site is not re-listed; an explicit Scan refreshes them
  if (!refresh && cachedYearsData && cachedYearsData.baseUrl.toLowerCase() === uploadsUrl.toLowerCase()) {
    scanStatus.idle();
    renderYearBrowser(cachedYearsData);
    loadAllYears(uploadsUrl, token, false);
    return;
  }
  
  yearBrowserCompact.style.display = 'none';
  scanStatus.start('Listing…');
  
  try {
    const response = await fetch(`/api/browse-years?url=${encodeURIComponent(uploadsUrl)}`);
    const data = await response.json();
    if (token !== navToken) return;
    
    if (data.error) {
      throw new Error(data.error);
    }
    
    if (data.years && data.years.length > 0) {
      renderYearBrowser(data);
      // "All" is the default selection: start loading every year right away
      loadAllYears(uploadsUrl, token, true);
    } else {
      scanStatus.fail('No years');
      emptyState.classList.remove('hidden');
      emptyState.querySelector('h3').textContent = 'No years found';
      emptyState.querySelector('p').textContent = 'This directory doesn\'t contain year folders. Try entering a specific year URL.';
    }
  } catch (error) {
    if (token !== navToken) return;
    console.error('Browse years error:', error);
    scanStatus.fail('Failed');
    emptyState.classList.remove('hidden');
    emptyState.querySelector('h3').textContent = 'Failed to browse';
    emptyState.querySelector('p').textContent = error.message || 'Try a different URL';
  }
}

// Counts arrive with the gallery scan: "…" until then, "—" for an empty year
function tileCountText(count, partial = false) {
  if (count === null || count === undefined) return '…';
  if (count === 0) return '—';
  return count.toLocaleString() + (partial ? '+' : '');
}

function renderYearBrowser(data) {
  // Cache for Scan All functionality
  cachedYearsData = data;
  
  // Show compact year browser
  quickSelector.style.display = 'flex';
  yearBrowserCompact.style.display = 'block';
  navSelectors.style.display = 'none';
  
  browserStats.textContent = `${data.totalYears} ${data.totalYears === 1 ? 'year' : 'years'}`;
  
  const allTile = `
      <span class="year-pill all-pill" data-all="true" role="button" tabindex="0" title="Scan every year">
        <span class="pill-year">All</span>
        <span class="pill-count">${tileCountText(data.totalImages, data.limitReached)}</span>
      </span>
    `;
  
  yearPills.innerHTML = allTile + data.years.map(year => {
    const isEmpty = year.imageCount === 0;
    return `
      <span class="year-pill ${isEmpty ? 'empty' : ''}" data-url="${escapeHtml(year.url)}" data-year="${escapeHtml(year.name)}">
        <span class="pill-year">${escapeHtml(year.name)}</span>
        <span class="pill-count">${tileCountText(year.imageCount)}</span>
      </span>
    `;
  }).join('');
  
  // "All" is the uploads root itself
  const allPill = yearPills.querySelector('.all-pill');
  const openAll = () => {
    if (currentLocation !== toDirUrl(data.baseUrl)) goToFolder(data.baseUrl);
  };
  allPill.addEventListener('click', openAll);
  allPill.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openAll();
    }
  });
  
  // Add click handlers
  yearPills.querySelectorAll('.year-pill:not(.empty):not(.all-pill)').forEach(pill => {
    pill.addEventListener('click', () => {
      urlInput.value = pill.dataset.url;
      scanUrl();
    });
  });
  
  syncYearTiles();
}

// Keeps the year tiles on screen while browsing inside their uploads folder,
// highlighting "All" or the year being viewed.
function syncYearTiles() {
  const root = cachedYearsData && cachedYearsData.baseUrl;
  const inside = Boolean(root && currentLocation &&
    currentLocation.toLowerCase().startsWith(root.toLowerCase()));
  
  document.body.classList.toggle('has-year-tiles', inside);
  if (!inside) {
    yearBrowserCompact.style.display = 'none';
    return;
  }
  
  yearBrowserCompact.style.display = 'block';
  const rel = currentLocation.slice(root.length);
  const year = (rel.match(/^((?:19|20)\d{2})\//) || [])[1] || null;
  const activeKey = rel === '' ? 'all' : year;
  
  let activePill = null;
  yearPills.querySelectorAll('.year-pill').forEach(pill => {
    const isActive = activeKey === 'all' ? pill.classList.contains('all-pill') : pill.dataset.year === activeKey;
    pill.classList.toggle('active', Boolean(activeKey) && isActive);
    pill.setAttribute('aria-pressed', String(Boolean(activeKey) && isActive));
    if (activeKey && isActive) activePill = pill;
  });
  yearBrowserCompact.classList.toggle('has-selection', Boolean(activeKey));
  
  // Bring the selected tile into view inside the scrollable strip
  if (activePill) {
    const strip = yearPills;
    const left = activePill.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft || left + activePill.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = left - 16;
    }
  }
}

// refresh: true when the user explicitly pressed Scan / Enter
async function scanUrl(refresh = false) {
  const url = urlInput.value.trim();
  
  if (!url) {
    alert('Please enter a URL');
    return;
  }
  
  recordLocation(url);
  const token = startNavigation();
  
  // Check if URL is at uploads root - show year browser instead
  if (isUploadsRoot(url)) {
    return browseYears(url, token, refresh === true);
  }
  
  runScanStream({
    url,
    recursive: recursiveCheck.checked,
    depth: parseInt(depthInput.value) || 3,
    maxImages: parseInt(maxImagesInput.value) || 2000,
    token,
    emptyText: 'Try a different month or enable recursive scanning',
    showMonths: true,
  });
}

function showEmptyMessage(title, text) {
  emptyState.querySelector('h3').textContent = title;
  emptyState.querySelector('p').textContent = text;
  emptyState.classList.remove('hidden');
}

function addImageBatch(batch, files) {
  if (!batch || batch.length === 0) return;
  images.push(...batch);
  totalImagesCount += files || 0;
  filteredImages = currentFilter ? filterImages(images, currentFilter) : images;
  controls.style.display = 'flex';
  updateGalleryStats();
  scheduleGalleryRefresh();
}

// Streams a scan: photos are added to the gallery folder by folder as the
// server finishes each one, instead of all at once at the end.
function runScanStream({ url, recursive, depth, maxImages, token, emptyText, showMonths, onBatch, onComplete }) {
  isScanning = true;
  images = [];
  filteredImages = [];
  totalImagesCount = 0;
  currentFilter = '';
  searchInput.value = '';
  clearSearch.style.display = 'none';
  filterInfo.style.display = 'none';
  resetGalleryCards();
  controls.style.display = 'none';
  emptyState.classList.add('hidden');
  quickSelector.style.display = 'none';
  scanStatus.start('Scanning…');
  showSkeletonGrid();
  if (showMonths) checkAndShowMonths();

  const params = new URLSearchParams({
    url,
    recursive: String(recursive),
    depth: String(depth),
    maxImages: String(maxImages),
    stream: '1',
    order: 'desc',
  });
  const eventSource = new EventSource(`/api/scan-stream?${params}`);
  activeEventSource = eventSource;

  const fail = (title, text) => {
    isScanning = false;
    scanStatus.fail('Failed');
    if (images.length > 0) {
      renderGallery('refresh');
    } else {
      gallery.replaceChildren();
      showEmptyMessage(title, text);
    }
  };

  eventSource.onmessage = (event) => {
    if (token !== navToken) return;
    const data = JSON.parse(event.data);

    switch (data.type) {
      case 'progress':
        scanStatus.progress({ dirs: data.directoriesScanned, total: data.totalDirectories, found: images.length });
        break;
      case 'warning':
        // Image limit reached; reported on the button when the scan completes
        break;
      case 'batch':
        addImageBatch(data.images, data.files);
        if (onBatch) onBatch(data.images || []);
        scanStatus.found(images.length);
        break;
      case 'complete':
        eventSource.close();
        activeEventSource = null;
        addImageBatch(data.images, 0);
        totalImagesCount = data.totalImages || totalImagesCount;
        isScanning = false;
        if (images.length === 0) {
          scanStatus.fail('No photos');
        } else if (data.limitReached) {
          scanStatus.done(`${images.length.toLocaleString()} · limit`);
        } else {
          scanStatus.done(`✓ ${images.length.toLocaleString()} ${images.length === 1 ? 'photo' : 'photos'}`);
        }
        if (images.length > 0) {
          renderGallery('refresh');
        } else {
          gallery.replaceChildren();
          showEmptyMessage('No images found', emptyText);
        }
        if (onComplete) onComplete(data);
        break;
      case 'error':
        eventSource.close();
        fail('Scan failed', data.message || 'Try a different URL');
        break;
    }
  };

  eventSource.onerror = () => {
    eventSource.close();
    if (token !== navToken) return;
    fail('Connection error', 'Failed to connect to server');
  };
}

// Lightbox
function openLightbox(index) {
  const img = allSortedImages[index];
  if (!img) return;
  lightboxIndex = index;
  currentVariantIndex = 0; // 0 = highest resolution (variants sorted by size desc)
  
  updateLightboxContent(img);
  
  lightbox.classList.add('active');
  document.body.style.overflow = 'hidden';
}

function updateLightboxContent(img) {
  const variants = img.variants || [img];
  
  // Always use highest resolution when opening lightbox (currentVariantIndex === 0)
  // Only use specific variant index when user manually selects a different size
  let currentVariant;
  if (currentVariantIndex === 0 || currentVariantIndex === -1) {
    currentVariant = getHighestResolution(img);
    // Find the actual index of the highest res variant for highlighting
    const highResIndex = variants.findIndex(v => v.url === currentVariant.url);
    if (highResIndex >= 0) currentVariantIndex = highResIndex;
  } else {
    currentVariant = variants[currentVariantIndex] || getHighestResolution(img);
  }
  
  const proxyUrl = `/api/proxy?url=${encodeURIComponent(currentVariant.url)}`;
  
  // Show loading state with spinner while high-res loads
  lightboxImage.classList.add('loading');
  lightboxLoader.classList.add('visible');
  
  lightboxImage.onload = () => {
    lightboxImage.classList.remove('loading');
    lightboxLoader.classList.remove('visible');
  };
  lightboxImage.onerror = () => {
    lightboxImage.classList.remove('loading');
    lightboxLoader.classList.remove('visible');
  };
  lightboxImage.src = proxyUrl;
  
  // Build variant selector if multiple sizes exist
  let variantHtml = '';
  if (variants.length > 1) {
    // Create array with original indices, then reverse for display (highest res first on left)
    const variantsWithIndex = variants.map((v, i) => ({ v, i })).reverse();
    variantHtml = `
      <div class="lb-variants">
        <span class="lb-variants-label">Sizes:</span>
        <div class="lb-variants-list">
          ${variantsWithIndex.map(({ v, i }) => {
            // Extract dimensions from filename or mark as original
            const dims = v.name.match(/-(\d+x\d+)\./)?.[1] || (/-scaled\./.test(v.name) ? 'Scaled' : 'Original');
            return `
              <button class="lb-variant-btn ${i === currentVariantIndex ? 'active' : ''}" 
                      data-variant-index="${i}"
                      title="${escapeHtml(v.name)}">
                ${dims}${v.sizeBytes > 0 ? ` <span class="lb-variant-size">${formatSize(v.sizeBytes)}</span>` : ''}
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }
  
  const isHighRes = currentVariantIndex === 0;
  lightboxInfo.innerHTML = `
    <div class="lb-filename">${escapeHtml(currentVariant.name)}</div>
    <div class="lb-meta">
      ${escapeHtml([currentVariant.sizeBytes > 0 ? formatSize(currentVariant.sizeBytes) : '', currentVariant.modified || ''].filter(Boolean).join(' • '))}
      ${isHighRes ? '<span class="lb-quality">Full Resolution</span>' : ''}
    </div>
    ${variantHtml}
  `;
  
  // Add click handlers for variant buttons
  lightboxInfo.querySelectorAll('.lb-variant-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      currentVariantIndex = parseInt(btn.dataset.variantIndex);
      updateLightboxContent(img);
    });
  });
}

function closeLightbox() {
  lightbox.classList.remove('active');
  document.body.style.overflow = '';
}

function navigateLightbox(direction) {
  const total = allSortedImages.length;
  if (total === 0) return;
  lightboxIndex = (lightboxIndex + direction + total) % total;
  currentVariantIndex = 0; // Reset to primary variant when navigating
  
  updateLightboxContent(allSortedImages[lightboxIndex]);
}

// Event Listeners
scanBtn.addEventListener('click', () => scanUrl(true));

urlInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') scanUrl(true);
});

// One click handler for every card (cards are reused across renders)
gallery.addEventListener('click', (e) => {
  const card = e.target.closest('.image-card:not(.skeleton-card)');
  if (card) openLightbox(Number(card.dataset.index));
});

// Month selector - detect year URLs and show available months
let currentSelectedMonth = null;

function isYearUrl(url) {
  // Match URLs ending with /YYYY/ or /YYYY (4-digit year)
  return /\/20\d{2}\/?$/.test(url) || /\/19\d{2}\/?$/.test(url);
}

function getBaseYearUrl(url) {
  // Ensure URL ends with /
  return url.endsWith('/') ? url : url + '/';
}

function showSidebar() {
  if (sidebar) {
    sidebar.classList.add('visible');
    if (mainContent) mainContent.classList.add('with-sidebar');
  }
}

function hideSidebar() {
  if (sidebar) {
    closeDrawer();
    sidebar.classList.remove('visible');
    if (mainContent) mainContent.classList.remove('with-sidebar');
    if (sidebarYears) sidebarYears.style.display = 'none';
    if (sidebarMonths) sidebarMonths.style.display = 'none';
  }
}

async function fetchAvailableMonths(baseUrl) {
  try {
    const response = await fetch(`/api/list-dirs?url=${encodeURIComponent(baseUrl)}`);
    if (!response.ok) return [];
    const data = await response.json();
    return data.directories || [];
  } catch (error) {
    console.error('Failed to fetch months:', error);
    return [];
  }
}

// Get uploads base URL from a year URL
function getUploadsUrl(url) {
  const match = url.match(/(.*\/wp-content\/uploads)\//i);
  return match ? match[1] + '/' : null;
}

// Year names from the tiles' data, when it belongs to this uploads folder
function cachedYearNames(uploadsUrl) {
  if (!cachedYearsData || cachedYearsData.baseUrl.toLowerCase() !== uploadsUrl.toLowerCase()) return null;
  return cachedYearsData.years.map(y => y.name);
}

// Fetch available years from uploads directory
async function fetchAvailableYears(uploadsUrl) {
  try {
    const response = await fetch(`/api/list-dirs?url=${encodeURIComponent(uploadsUrl)}`);
    if (!response.ok) return [];
    const data = await response.json();
    // Filter only year directories (4-digit numbers 19xx or 20xx)
    return (data.directories || []).filter(d => /^(19|20)\d{2}$/.test(d)).sort().reverse();
  } catch (error) {
    console.error('Failed to fetch years:', error);
    return [];
  }
}

function renderYearButtons(years, uploadsUrl, currentYear) {
  // Render in sidebar
  if (sidebarYearButtons) {
    sidebarYearButtons.innerHTML = years.map(year => {
      const isActive = currentYear === year;
      return `
        <button class="sidebar-btn ${isActive ? 'active' : ''}" data-year="${year}">
          <span class="btn-label">${year}</span>
        </button>
      `;
    }).join('');
    
    sidebarYears.style.display = 'block';
    
    // Add click handlers
    sidebarYearButtons.querySelectorAll('.sidebar-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const year = btn.dataset.year;
        const yearUrl = uploadsUrl + year + '/';
        urlInput.value = yearUrl;
        
        // Update active state
        sidebarYearButtons.querySelectorAll('.sidebar-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        
        // Reset month selection and scan
        currentSelectedMonth = null;
        scanUrl();
      });
    });
  }
  
  // Show sidebar
  showSidebar();
  
  yearSelector.style.display = 'flex';
}

function renderMonthButtons(months, baseUrl) {
  const allMonths = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  
  // "All" button is active when no specific month is selected
  const isAllActive = !currentSelectedMonth;
  
  // Render in sidebar
  if (sidebarMonthButtons) {
    const allBtn = `<button class="sidebar-btn ${isAllActive ? 'active' : ''}" data-month="all">
      <span class="btn-label">All Months</span>
    </button>`;
    
    const monthBtns = allMonths.map((m, i) => {
      const exists = months.includes(m);
      const isActive = currentSelectedMonth === m;
      return `
        <button class="sidebar-btn ${exists ? '' : 'disabled'} ${isActive ? 'active' : ''}" 
                data-month="${m}" 
                ${!exists ? 'disabled' : ''}>
          <span class="btn-label">${monthNames[i]}</span>
          ${!exists ? '<span class="btn-count">—</span>' : ''}
        </button>
      `;
    }).join('');
    
    sidebarMonthButtons.innerHTML = allBtn + monthBtns;
    sidebarMonths.style.display = 'block';
    
    // Add click handler for "All" button
    const allBtnEl = sidebarMonthButtons.querySelector('[data-month="all"]');
    if (allBtnEl) {
      allBtnEl.addEventListener('click', () => {
        currentSelectedMonth = null;
        urlInput.value = baseUrl;
        
        // Update active state in sidebar
        sidebarMonthButtons.querySelectorAll('.sidebar-btn').forEach(b => b.classList.remove('active'));
        allBtnEl.classList.add('active');
        
        // Scan entire year
        scanUrl();
      });
    }
    
    // Add click handlers for month buttons
    sidebarMonthButtons.querySelectorAll('.sidebar-btn:not(.disabled):not([data-month="all"])').forEach(btn => {
      btn.addEventListener('click', () => {
        const month = btn.dataset.month;
        currentSelectedMonth = month;
        
        // Update URL input
        const monthUrl = getBaseYearUrl(baseUrl) + month + '/';
        urlInput.value = monthUrl;
        
        // Update active state
        sidebarMonthButtons.querySelectorAll('.sidebar-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        
        // Scan that month
        scanUrl();
      });
    });
  }
  
  // Show sidebar
  showSidebar();
}

async function checkAndShowMonths() {
  const url = urlInput.value.trim();
  
  if (!url) {
    quickSelector.style.display = 'none';
    hideSidebar();
    return;
  }
  
  // Extract year from URL
  const yearMatch = url.match(/\/(20\d{2}|19\d{2})(\/|$)/);
  const currentYear = yearMatch ? yearMatch[1] : null;
  
  // Get uploads base URL
  const uploadsUrl = getUploadsUrl(url);
  
  if (isYearUrl(url) || (yearMatch && uploadsUrl)) {
    quickSelector.style.display = 'flex';
    navSelectors.style.display = 'flex';
    
    // Fetch and render years
    if (uploadsUrl) {
      const years = cachedYearNames(uploadsUrl) || await fetchAvailableYears(uploadsUrl);
      if (years.length > 0) {
        renderYearButtons(years, uploadsUrl, currentYear);
        yearSelector.style.display = 'flex';
      } else {
        yearSelector.style.display = 'none';
      }
    }
    
    // Fetch and render months for the current year
    if (currentYear) {
      const yearUrl = uploadsUrl + currentYear + '/';
      const months = await fetchAvailableMonths(yearUrl);
      
      if (months.length > 0) {
        // Detect if current URL already points to a month (not the "24" of "2024")
        const monthMatch = url.match(/\/(?:19|20)\d{2}\/(\d{2})\/?$/);
        currentSelectedMonth = monthMatch ? monthMatch[1] : null;
        
        renderMonthButtons(months, yearUrl);
      } else {
        monthSelector.style.display = 'none';
      }
    } else {
      monthSelector.style.display = 'none';
    }
  } else {
    // Check if it's a month URL (year/month) - show sibling months
    const monthMatch = url.match(/\/(20\d{2}|19\d{2})\/(\d{2})\/?$/);
    if (monthMatch && uploadsUrl) {
      quickSelector.style.display = 'flex';
      navSelectors.style.display = 'flex';
      
      const year = monthMatch[1];
      const yearUrl = uploadsUrl + year + '/';
      currentSelectedMonth = monthMatch[2];
      
      // Fetch years
      const years = cachedYearNames(uploadsUrl) || await fetchAvailableYears(uploadsUrl);
      if (years.length > 0) {
        renderYearButtons(years, uploadsUrl, year);
        yearSelector.style.display = 'flex';
      }
      
      // Fetch months
      const months = await fetchAvailableMonths(yearUrl);
      if (months.length > 0) {
        renderMonthButtons(months, yearUrl);
      } else {
        monthSelector.style.display = 'none';
      }
    } else {
      quickSelector.style.display = 'none';
      hideSidebar();
    }
  }
}

// Check months when URL changes
let monthCheckTimeout;
urlInput.addEventListener('input', () => {
  clearTimeout(monthCheckTimeout);
  monthCheckTimeout = setTimeout(checkAndShowMonths, 500);
});

// Also check on blur (when user finishes typing)
urlInput.addEventListener('blur', checkAndShowMonths);

// Search/Filter
let searchTimeout;
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(applyFilter, 150); // Debounce
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    searchInput.value = '';
    applyFilter();
    searchInput.blur();
  }
});

clearSearch.addEventListener('click', () => {
  searchInput.value = '';
  applyFilter();
  searchInput.focus();
});

// Sort dropdown
const sortSelect = document.getElementById('sortSelect');
sortSelect.value = currentSort;
sortSelect.addEventListener('change', () => {
  currentSort = sortSelect.value;
  currentPage = 1; // Reset to first page when sorting
  renderGallery();
});

// View buttons
document.querySelectorAll('.view-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.view-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentView = btn.dataset.view;
    gallery.className = `gallery ${currentView}-view`;
  });
});

// Lightbox controls
lightboxClose.addEventListener('click', closeLightbox);
lightboxPrev.addEventListener('click', () => navigateLightbox(-1));
lightboxNext.addEventListener('click', () => navigateLightbox(1));

lightbox.addEventListener('click', (e) => {
  if (e.target === lightbox) closeLightbox();
});

// Keyboard navigation
document.addEventListener('keydown', (e) => {
  if (!lightbox.classList.contains('active')) return;
  
  switch(e.key) {
    case 'Escape':
      closeLightbox();
      break;
    case 'ArrowLeft':
      navigateLightbox(-1);
      break;
    case 'ArrowRight':
      navigateLightbox(1);
      break;
  }
});

// Infinite scroll
window.addEventListener('scroll', () => {
  if (isLoadingMore || displayedCount >= allSortedImages.length) return;
  
  const scrollY = window.scrollY;
  const windowHeight = window.innerHeight;
  const docHeight = document.documentElement.scrollHeight;
  
  // Load more when within 300px of bottom
  if (scrollY + windowHeight >= docHeight - 300) {
    loadMoreImages();
  }
});

// "All" view at the uploads root: every year, newest year and month first.
// The finished result is kept per uploads folder, so coming back from a year
// shows it again without re-listing the site; an explicit Scan refreshes it.
let allYearsCache = null;

function loadAllYears(uploadsUrl, token, refresh) {
  const key = uploadsUrl.toLowerCase();

  if (!refresh && allYearsCache && allYearsCache.key === key) {
    images = allYearsCache.images.slice();
    filteredImages = images;
    totalImagesCount = allYearsCache.totalImagesCount;
    controls.style.display = images.length > 0 ? 'flex' : 'none';
    if (images.length > 0) {
      renderGallery('reset');
    } else {
      showEmptyMessage('No images found', 'None of the year folders could be listed, or they contain no images');
    }
    return;
  }

  allYearsCache = null;

  // Tally files per year as each folder's photos arrive, and show them on the tiles
  const rootPath = new URL(uploadsUrl).pathname;
  const counts = {};
  let total = 0;
  const yearOf = (photo) => {
    const folder = photo.folder || new URL(photo.url).pathname;
    const rel = folder.startsWith(rootPath) ? folder.slice(rootPath.length) : '';
    return (rel.match(/^((?:19|20)\d{2})\//) || [])[1] || null;
  };
  const showCounts = () => {
    yearPills.querySelectorAll('.year-pill').forEach(pill => {
      const count = pill.classList.contains('all-pill') ? total : counts[pill.dataset.year];
      if (count) pill.querySelector('.pill-count').textContent = count.toLocaleString();
    });
  };

  runScanStream({
    url: uploadsUrl,
    recursive: true,
    depth: Math.max(parseInt(depthInput.value) || 3, 2),
    maxImages: parseInt(maxImagesInput.value) || 2000,
    token,
    emptyText: 'None of the year folders could be listed, or they contain no images',
    showMonths: false,
    onBatch: (photos) => {
      for (const photo of photos) {
        const files = photo.variantCount || 1;
        const year = yearOf(photo);
        total += files;
        if (year) counts[year] = (counts[year] || 0) + files;
      }
      showCounts();
    },
    onComplete: (data) => {
      allYearsCache = { key, images: images.slice(), totalImagesCount };
      // Keep the final counts with the tiles, and mark years that turned out empty
      if (cachedYearsData && cachedYearsData.baseUrl.toLowerCase() === key) {
        cachedYearsData.years.forEach(year => { year.imageCount = counts[year.name] || 0; });
        cachedYearsData.totalImages = total;
        cachedYearsData.limitReached = Boolean(data && data.limitReached);
        renderYearBrowser(cachedYearsData);
      }
    },
  });
}

// Theme toggle (initial theme is set inline in <head> to avoid a flash)
const themeToggle = document.getElementById('themeToggle');
const themeColorMeta = document.querySelector('meta[name="theme-color"]');

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  if (themeColorMeta) themeColorMeta.content = theme === 'light' ? '#f5f6fa' : '#0b0d12';
}

applyTheme(document.documentElement.dataset.theme || 'dark');

themeToggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  localStorage.setItem('theme', next);
  applyTheme(next);
});

// Mobile / tablet drawer for the year & month sidebar
const navToggle = document.getElementById('navToggle');
const sidebarClose = document.getElementById('sidebarClose');
const drawerBackdrop = document.getElementById('drawerBackdrop');

function openDrawer() {
  document.body.classList.add('drawer-open');
  navToggle.setAttribute('aria-expanded', 'true');
}

function closeDrawer() {
  document.body.classList.remove('drawer-open');
  navToggle.setAttribute('aria-expanded', 'false');
}

navToggle.addEventListener('click', openDrawer);
sidebarClose.addEventListener('click', closeDrawer);
drawerBackdrop.addEventListener('click', closeDrawer);

// Picking a year or month closes the drawer so the results are visible
sidebar.addEventListener('click', (e) => {
  if (e.target.closest('.sidebar-btn:not(.disabled)')) closeDrawer();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('drawer-open')) closeDrawer();
});

window.matchMedia('(min-width: 1024px)').addEventListener('change', (e) => {
  if (e.matches) closeDrawer();
});

// Swipe left/right in the lightbox on touch devices
let touchStartX = 0;
let touchStartY = 0;

lightbox.addEventListener('touchstart', (e) => {
  touchStartX = e.changedTouches[0].clientX;
  touchStartY = e.changedTouches[0].clientY;
}, { passive: true });

lightbox.addEventListener('touchend', (e) => {
  if (e.target.closest('.lb-variants-list')) return;
  const dx = e.changedTouches[0].clientX - touchStartX;
  const dy = e.changedTouches[0].clientY - touchStartY;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    navigateLightbox(dx < 0 ? 1 : -1);
  } else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.5) {
    closeLightbox();
  }
}, { passive: true });

// Location bar: "up one folder" button + breadcrumbs, backed by browser history
const locationBar = document.getElementById('locationBar');
const backBtn = document.getElementById('backBtn');
const breadcrumbs = document.getElementById('breadcrumbs');
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const defaultEmptyTitle = emptyState.querySelector('h3').textContent;
const defaultEmptyText = emptyState.querySelector('p').textContent;

function startNavigation() {
  navToken += 1;
  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }
  return navToken;
}

function toDirUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    u.search = '';
    if (!u.pathname.endsWith('/')) u.pathname += '/';
    return u.href;
  } catch {
    return null;
  }
}

function safeDecode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

// Split a folder URL into crumbs. Only folders at or below wp-content/uploads are
// navigable, since the levels above are rarely browsable listings.
function getCrumbs(dirUrl) {
  const u = new URL(dirUrl);
  const parts = u.pathname.split('/').filter(Boolean);
  const lower = parts.map(p => p.toLowerCase());
  let uploadsIdx = -1;
  for (let i = 1; i < lower.length; i++) {
    if (lower[i - 1] === 'wp-content' && lower[i] === 'uploads') {
      uploadsIdx = i;
      break;
    }
  }
  const firstNavigable = uploadsIdx >= 0 ? uploadsIdx : 0;

  const crumbs = parts.map((part, i) => {
    const name = safeDecode(part);
    const isMonth = /^\d{2}$/.test(part) && i > 0 && /^(19|20)\d{2}$/.test(parts[i - 1]);
    const monthName = isMonth ? MONTH_NAMES[parseInt(part, 10) - 1] : null;
    return {
      name,
      label: monthName ? `${name} ${monthName}` : name,
      monthName,
      url: `${u.origin}/${parts.slice(0, i + 1).join('/')}/`,
      navigable: i >= firstNavigable,
    };
  });

  return { host: u.host, crumbs, uploadsIdx };
}

function renderLocationBar() {
  if (!currentLocation) {
    locationBar.hidden = true;
    return;
  }

  const { host, crumbs, uploadsIdx } = getCrumbs(currentLocation);
  const items = [];

  const hostItem = document.createElement('span');
  hostItem.className = 'crumb-text crumb-host';
  hostItem.textContent = host;
  hostItem.title = host;
  items.push(hostItem);

  // Collapse anything before wp-content into an ellipsis
  let visible = crumbs;
  if (uploadsIdx > 1) {
    const hidden = crumbs.slice(0, uploadsIdx - 1);
    const more = document.createElement('span');
    more.className = 'crumb-text';
    more.textContent = '…';
    more.title = '/' + hidden.map(c => c.name).join('/');
    items.push(more);
    visible = crumbs.slice(uploadsIdx - 1);
  }

  visible.forEach((crumb, i) => {
    const isCurrent = i === visible.length - 1;
    let el;
    if (isCurrent) {
      el = document.createElement('span');
      el.className = 'crumb-current';
      el.setAttribute('aria-current', 'page');
    } else if (crumb.navigable) {
      el = document.createElement('button');
      el.type = 'button';
      el.className = 'crumb-link';
      el.title = `Go to ${crumb.label}`;
      el.addEventListener('click', () => goToFolder(crumb.url));
    } else {
      el = document.createElement('span');
      el.className = 'crumb-text';
    }
    el.append(crumb.name);
    if (crumb.monthName) {
      const small = document.createElement('small');
      small.textContent = crumb.monthName;
      el.append(small);
    }
    items.push(el);
  });

  breadcrumbs.replaceChildren(...items.map(el => {
    const li = document.createElement('li');
    li.className = 'crumb';
    li.append(el);
    return li;
  }));

  const parent = crumbs.length >= 2 ? crumbs[crumbs.length - 2] : null;
  const canGoUp = Boolean(parent && parent.navigable);
  backBtn.disabled = !canGoUp;
  backBtn.dataset.url = canGoUp ? parent.url : '';
  const backLabel = canGoUp ? `Up to ${parent.label}` : 'Already at the top folder';
  backBtn.title = backLabel;
  backBtn.setAttribute('aria-label', backLabel);

  locationBar.hidden = false;
  breadcrumbs.scrollLeft = breadcrumbs.scrollWidth;
  updateCrumbFade();
}

function updateCrumbFade() {
  breadcrumbs.classList.toggle('is-scrolled', breadcrumbs.scrollLeft > 2);
}

breadcrumbs.addEventListener('scroll', updateCrumbFade, { passive: true });

// The trail shares its row with the controls; when they appear (or the window
// resizes) it gets narrower, so keep the current folder at the end in view.
new ResizeObserver(() => {
  breadcrumbs.scrollLeft = breadcrumbs.scrollWidth;
  updateCrumbFade();
}).observe(breadcrumbs);

function recordLocation(url) {
  let loc = toDirUrl(url);
  if (!loc) return;
  // browseYears treats .../wp-content/ as the uploads root
  if (/\/wp-content\/$/i.test(loc)) loc += 'uploads/';

  if (!restoringHistory && loc !== currentLocation) {
    historyIndex += 1;
    history.pushState({ wpScan: true, url: loc, index: historyIndex }, '');
  }
  currentLocation = loc;
  renderLocationBar();
  syncYearTiles();
  syncDemoUi();
  topbarUrl.value = urlInput.value;
  showTopbarUrlEnd();
}

// Re-open a history entry (browser back/forward or reload)
function restoreEntry(state) {
  urlInput.value = state.url;
  restoringHistory = true;
  try {
    scanUrl();
  } finally {
    restoringHistory = false;
  }
}

function goToFolder(url) {
  if (!url) return;
  closeDrawer();
  urlInput.value = url;
  scanUrl();
}

function resetToStart() {
  startNavigation();
  currentLocation = null;
  urlInput.value = '';
  topbarUrl.value = '';
  syncDemoUi();
  images = [];
  filteredImages = [];
  totalImagesCount = 0;
  isScanning = false;
  resetGalleryCards();
  controls.style.display = 'none';
  scanStatus.idle();
  syncYearTiles();
  hideSidebar();
  emptyState.querySelector('h3').textContent = defaultEmptyTitle;
  emptyState.querySelector('p').textContent = defaultEmptyText;
  emptyState.classList.remove('hidden');
  renderLocationBar();
}

backBtn.addEventListener('click', () => {
  if (!backBtn.disabled) goToFolder(backBtn.dataset.url);
});

// Alt+↑ goes up one folder, as in most file managers
document.addEventListener('keydown', (e) => {
  if (e.altKey && e.key === 'ArrowUp' && !lightbox.classList.contains('active')) {
    e.preventDefault();
    backBtn.click();
  }
});

// Browser back/forward (and the phone back gesture) retrace visited folders
window.addEventListener('popstate', (e) => {
  const state = e.state;
  if (!state || !state.wpScan) return;
  historyIndex = state.index;
  closeDrawer();
  if (lightbox.classList.contains('active')) closeLightbox();

  if (!state.url) {
    resetToStart();
    return;
  }

  restoreEntry(state);
});



// Docked URL field: once the main URL field scrolls under the top bar, a compact
// copy appears in the top bar. Both fields always hold the same URL.

function syncTopbarUrl() {
  if (document.activeElement !== topbarUrl) topbarUrl.value = urlInput.value;
  showTopbarUrlEnd();
}

// A long URL in the narrow docked field shows its end (the current folder) unless being edited
function showTopbarUrlEnd() {
  if (document.activeElement === topbarUrl) return;
  requestAnimationFrame(() => {
    topbarUrl.scrollLeft = topbarUrl.scrollWidth;
  });
}

topbarUrl.addEventListener('blur', showTopbarUrlEnd);

let dockScheduled = false;
function updateUrlDock() {
  dockScheduled = false;
  const docked = mainInputGroup.getBoundingClientRect().bottom < topbar.getBoundingClientRect().bottom;
  if (docked === document.body.classList.contains('url-docked')) return;
  if (docked) {
    syncTopbarUrl();
  } else if (document.activeElement === topbarUrl) {
    // Hand focus back to the main field so typing continues where the user is looking
    urlInput.focus();
  }
  document.body.classList.toggle('url-docked', docked);
}

function scheduleUrlDock() {
  if (dockScheduled) return;
  dockScheduled = true;
  requestAnimationFrame(updateUrlDock);
}

window.addEventListener('scroll', scheduleUrlDock, { passive: true });
window.addEventListener('resize', scheduleUrlDock);
updateUrlDock();

urlInput.addEventListener('input', syncTopbarUrl);
topbarUrl.addEventListener('input', () => {
  urlInput.value = topbarUrl.value;
});

topbarSearch.addEventListener('submit', (e) => {
  e.preventDefault();
  urlInput.value = topbarUrl.value.trim();
  topbarUrl.blur();
  scanUrl(true);
});


// Filter on phones: collapsed to an icon in the location row; tapping it opens
// the field across the whole row, "Done" (or Escape / leaving it empty) closes it.
const locationRow = document.getElementById('locationRow');
const filterToggle = document.getElementById('filterToggle');
const filterClose = document.getElementById('filterClose');

function setFilterOpen(open) {
  locationRow.classList.toggle('filter-open', open);
  filterToggle.setAttribute('aria-expanded', String(open));
  if (open) searchInput.focus();
}

filterToggle.addEventListener('click', () => setFilterOpen(true));
filterClose.addEventListener('click', () => {
  setFilterOpen(false);
  filterToggle.focus();
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && locationRow.classList.contains('filter-open')) {
    searchInput.blur();
    setFilterOpen(false);
  }
});

searchInput.addEventListener('blur', () => {
  // Leaving an empty filter closes it; a filled one stays until "Done"
  setTimeout(() => {
    if (!searchInput.value && document.activeElement !== searchInput &&
        document.activeElement !== filterClose) {
      setFilterOpen(false);
    }
  }, 150);
});

// Built-in demo (soft onboarding). The page opens on a demo uploads folder that
// the server answers from its bundled sample site: the demo host itself is never
// contacted, so nothing leaves this machine until the user scans their own URL.
const DEMO_HOST = 'www-test.tool-demonstration.com';
const DEMO_URL = `https://${DEMO_HOST}/wp-content/uploads/`;
const demoBadge = document.getElementById('demoBadge');
const demoNotice = document.getElementById('demoNotice');
const demoClear = document.getElementById('demoClear');

function isDemoUrl(url) {
  try {
    return new URL(url).hostname.toLowerCase() === DEMO_HOST;
  } catch {
    return false;
  }
}

function syncDemoUi() {
  demoBadge.hidden = !isDemoUrl(urlInput.value.trim());
  demoNotice.hidden = !(currentLocation && isDemoUrl(currentLocation));
}

urlInput.addEventListener('input', syncDemoUi);
topbarUrl.addEventListener('input', syncDemoUi);

demoClear.addEventListener('click', () => {
  resetToStart();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  urlInput.focus();
});

history.replaceState({ wpScan: true, url: DEMO_URL, index: 0 }, '');
urlInput.value = DEMO_URL;
topbarUrl.value = DEMO_URL;
restoringHistory = true;
try {
  scanUrl();
} finally {
  restoringHistory = false;
}
