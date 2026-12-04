# OSINT-WORDPRESS-SCAN — WordPress Uploads Gallery Viewer

## Coupling this tool with *Google Dorks* is clearly discouraged as it would be deemed clearly unethical. <img src="docs/google-dorks-emoji.webp" alt="" height="24" valign="middle">
### "For my website I used Wordpress, it's so easy it took me 5 minutes to set up" - Harold 52yo, CTO <img src="docs/wordpress-cto-emoji.png" alt="" height="24" valign="middle">

Turn an **open WordPress `wp-content/uploads/` directory listing** into a clean,
browsable, exportable image inventory.

When a web server has directory listing switched on, every file a WordPress site
has ever uploaded sits in a plain Apache/nginx index, sorted into `YEAR/MONTH/`
folders, with each photo repeated five or more times at different sizes. OSINT-WORDPRESS-SCAN
reads those listings, walks the folders newest first, folds the resized copies back
into one original per photo, and shows the result as a gallery, or exports it as
JSON, CSV or a local mirror.

It ships in three forms on one shared scanning engine (`src/scanner.ts`):

| | What | For |
|---|---|---|
| 🖥️ | **Web app** (Express + TypeScript backend, vanilla JS frontend) | Browsing and reviewing a site visually, on desktop or phone |
| ⌨️ | **`wp-scan` command-line tool** | Shell scripts, batch jobs, exports (table, JSON, JSONL, CSV, mirror) |
| 🤖 | **Claude skill** (`wp-gallery-scan`) | Letting an agent produce inventories and reports from URLs you provide |

> **Scope:** OSINT-WORDPRESS-SCAN only looks at **URLs you give it**. It does not search,
> dork, crawl links or discover targets. Only point it at hosts you are
> authorised to assess.

---

## Contents

- [Why this matters: the OSINT angle](#why-this-matters-the-osint-angle)
- [Screenshots](#screenshots)
- [Features](#features)
- [Quick start](#quick-start)
- [The web app](#the-web-app)
- [Command line: `wp-scan`](#command-line-wp-scan)
- [Claude skill](#claude-skill)
- [How it works](#how-it-works)
- [HTTP API](#http-api)
- [Project layout](#project-layout)
- [Security notes](#security-notes)
- [Ethics, scope and legal](#ethics-scope-and-legal)
- [Troubleshooting](#troubleshooting)

---

## Why this matters: the OSINT angle

WordPress stores every upload under `wp-content/uploads/YEAR/MONTH/`. On a
correctly configured server that folder can't be browsed: a request for it
returns `403` or an empty page. On a surprising number of servers it returns a
**directory index** instead, listing every file the site has ever received.

That listing is public information that the operator has (usually by accident)
published, and it often says more than the website does.

### What an open uploads folder can reveal

| Signal | Where it comes from | Why it's interesting |
|---|---|---|
| **A timeline of activity** | `YEAR/MONTH/` folder names and each file's *Last modified* time in the listing | Shows when the site was active, when it went quiet, bursts around events, and files dated before or after what the public pages show |
| **Media that isn't on the site** | The listing shows files whether or not any post links to them | Deleted posts, unpublished drafts, replaced images, staging uploads and "temporary" files often stay in `uploads/` indefinitely |
| **Full-resolution originals** | WordPress serves resized copies (`-1024x768`, `-scaled`) in pages but keeps the original | Originals can show more of the scene than the cropped or downscaled version used on the page, and are the copies most likely to still carry camera metadata |
| **Naming habits** | File names | Camera defaults (`IMG_4821`, `DSC_0042`, `PXL_2024…`), phone screenshots, scanner output, names of people, places, products or internal projects |
| **Scale and composition** | Counts of photos, copies and folders per year | How much media the site holds, and how that changed over time |

### Who uses this, and for what

- **Site owners and security teams (exposure audits).** "What does our uploads
  folder show to anyone who asks?" OSINT-WORDPRESS-SCAN answers that in one pass, so you can
  find leftover or sensitive files, then disable directory listing
  ([see fixing it](#fixing-it-for-site-owners)).
- **Authorised penetration tests and red-team recon.** Within scope, an open
  uploads folder is a fast, low-noise source of context about an organisation:
  activity dates, internal naming, documents saved as images, staff photos. The
  CLI's JSON/CSV output drops straight into reporting.
- **Investigations and verification.** Journalists and researchers verifying a
  site's claims can compare *when files were uploaded* with *when content says
  things happened*, recover an image after it was removed from a page, or get
  the original of an image that was cropped in publication.
- **Brand protection and fraud analysis.** Spotting reused stock or stolen
  imagery across sites you're investigating, and when it first appeared.
- **Archiving and research.** An inventory with dates and sizes in
  machine-readable form (JSONL/CSV), and an optional mirror with a manifest.

### Why a dedicated tool rather than a browser or `wget`

- **The raw listing is noisy.** Each photo appears 5–10 times (`-150x150`,
  `-300x225`, `-768x576`, `-1024x768`, `-scaled`, `@2x`…). OSINT-WORDPRESS-SCAN groups them,
  so 105 files read as 21 photos.
- **Time order is what matters.** Folders are visited **newest year and month
  first**, results stream in as each folder is read, and you can jump to any
  year or month.
- **It's gentle on the target.** One folder at a time, a 20-second timeout,
  images loaded lazily in page order, a pause between sites in batch mode. A
  naive recursive download is much noisier, and the first version of this app
  showed why: firing ~76 folder requests at once got it temporarily blocked by a
  test site.
- **Output you can keep.** Stable JSON/JSONL/CSV fields and exit codes for
  scripting.

### What it does *not* do

- **No discovery.** It never searches for vulnerable sites. You supply the URL.
- **No access bypass.** It only reads listings the server serves to anyone; it
  doesn't guess file names, brute-force paths or get around authentication.
- **No metadata extraction.** It reports what the listing shows (name, folder,
  size, modified time, resized copies). If you need EXIF/GPS from originals you
  mirrored with `--dump`, use a dedicated tool such as `exiftool`, and handle the
  results with the care personal data deserves.
- **Images only.** Listings often also contain PDFs, documents, ZIPs and plugin
  data. OSINT-WORDPRESS-SCAN counts and shows image files (`.jpg .jpeg .png .gif .webp .bmp
  .svg .ico`); for other file types read the listing directly.

### Fixing it (for site owners)

If OSINT-WORDPRESS-SCAN can read your uploads folder, so can anyone. Turn directory listing off:

- **Apache:** add `Options -Indexes` to the site config or to `.htaccess` in
  `wp-content/uploads/` (or the site root).
- **nginx:** make sure `autoindex` is off (the default) for that location:
  `location /wp-content/uploads/ { autoindex off; }`.
- **Quick fallback:** an empty `index.php` (or `index.html`) in `uploads/` and
  each year and month folder hides the listing, but new month folders need one too.

Then remove anything that shouldn't be public. Disabling the listing hides the
index, but the files themselves stay reachable for anyone who knows or guesses
their URLs.

---

## Screenshots

All screenshots show the **built-in demo site**,
`https://www-test.tool-demonstration.com/wp-content/uploads/`, which is what the
app opens on. It's answered locally from placeholder images, so no real site
appears here.

### Desktop

**First view.** The demo URL is pre-filled and loaded. Year tiles show photo
counts with **All** selected, the toolbar shows breadcrumbs, totals, filter, sort
and view mode, and photos arrive newest first.

![Desktop: uploads root with year tiles and gallery](docs/screenshots/desktop-1-overview.jpeg)

**A single month.** Choosing a year opens the month rail on the left. Months
without uploads are dimmed, and breadcrumbs track the folder (`uploads › 2024 › 09 Sep`).

![Desktop: year view with month sidebar](docs/screenshots/desktop-2-month.jpeg)

**Lightbox.** The full image plus every resized copy WordPress made, with
dimensions and size. Use <kbd>←</kbd> <kbd>→</kbd> to move and <kbd>Esc</kbd> to close.

![Desktop: lightbox with size variants](docs/screenshots/desktop-3-lightbox.jpeg)

**Light theme, scrolled.** Once you scroll, the URL field docks into the top bar,
so you can scan a new URL from anywhere in a long gallery.

![Desktop: light theme with the URL docked in the top bar](docs/screenshots/desktop-4-light-docked.jpeg)

### Mobile

From left to right: the first view; scrolled, with the URL docked and the
toolbar collapsed to icons (filter, sort, view); the month drawer; the
full-screen viewer.

<p>
  <img src="docs/screenshots/mobile-1-overview.jpeg" alt="Phone: first view" width="200">
  <img src="docs/screenshots/mobile-2-gallery.jpeg" alt="Phone: scrolled gallery with docked URL" width="200">
  <img src="docs/screenshots/mobile-3-drawer.jpeg" alt="Phone: month drawer" width="200">
  <img src="docs/screenshots/mobile-4-lightbox.jpeg" alt="Phone: lightbox" width="200">
</p>

---

## Features

**Scanning**
- 📁 **Recursive folder walk**, to a depth you set (default 3), and only into
  child folders. Parent links and links to other sites are ignored.
- 🗓️ **Newest first.** Year and month folders are visited newest to oldest;
  other folders follow.
- 🧩 **Variant grouping.** WordPress resizes (`-WxH`, stacked `-1024x683-156x106`,
  `_WxH`, `-scaled`, `@2x`, `(pp_wW_hH)`) fold into one original per photo.
- 🧾 **Apache and nginx listings**, including nginx `<pre>` indexes, with sizes
  and modified dates where the server shows them.
- 🛑 **Limits and politeness.** A max image count per scan, a 20 s request
  timeout, and scans that stop when you close the page.

**Browsing (web app)**
- 🧱 **Year tiles** with live photo counts. **All** (the uploads root) is selected
  by default and loads every year.
- ⚡ **Streaming results.** Photos appear folder by folder in order with skeleton
  placeholders. Images load on-screen first, 4 at a time, and off-screen images
  only once they've stayed near the viewport for 150 ms.
- 🧭 **Breadcrumbs, an up-one-folder arrow** (<kbd>Alt</kbd>+<kbd>↑</kbd>), and
  browser back/forward through the folders you visited.
- 🔎 **Filter by name**, **sort** by Newest / Name / Largest / Smallest, and
  **grid or list** view.
- 🖼️ **Lightbox** with the size ladder, keyboard and swipe navigation.
- 📊 **Scan progress** shown inside the URL field, and on the Scan button as a
  percentage and live count.
- 📌 **Docking URL bar** that moves into the top bar on scroll.
- 📱 **Responsive:** sidebar rail on desktop; drawer, condensed toolbar and
  two-column grid on tablet and phone.
- 🌗 **Light and dark themes** that follow the system, with a toggle that's remembered.
- 🧪 **Built-in demo** that never touches the network.

**Exporting (CLI)**
- `table`, `json`, `jsonl`, `csv` output, one row per photo or (`--variants`)
  per file.
- Batch input from arguments, files or stdin, with a pause between sites.
- `--dump` mirror with a per-site `manifest.json`.
- Script-friendly exit codes; progress goes to stderr, data to stdout.

---

## Quick start

```bash
git clone <this repo> wp-scan && cd wp-scan
npm install
npm run dev                     # web app on http://localhost:3000
```

Or with [Bun](https://bun.sh), no build step needed:

```bash
bun install
bun run src/server.ts           # web app
bun src/cli.ts -f table https://www-test.tool-demonstration.com/wp-content/uploads/   # CLI on the demo
```

Requirements: **Node.js 18+** (or Bun). No database and no external services.

---

## The web app

### Install and run

```bash
npm install
npm run dev                     # ts-node, restart manually after changes
npm run watch                   # same, restarting on changes (nodemon)
npm run build && npm start      # compiled (dist/), for longer-running use
```

Then open **http://localhost:3000**.

### Onboarding: the built-in demo

The app opens with the demo site pre-filled and already loaded:

```
https://www-test.tool-demonstration.com/wp-content/uploads/
```

A **Demo** badge and a short notice mark it as example data. **Use my own URL**
clears the field so you can paste a real one.

That host is **never contacted.** The server answers it from the bundled sample
tree in `docs/sample-site/` (21 placeholder photos from 2022–2024, each with
WordPress-style resized copies, 105 files in total) and generates Apache-style
listings on the fly (`src/demo.ts`). Reloading the page always goes back to the
demo; the app never re-scans a real site on its own.

Regenerate the sample files with `python3 docs/generate-sample-site.py`.

### Using it

1. **Paste a URL** into the field. Any of these work:
   - the uploads root: `https://example.com/wp-content/uploads/`
   - a year: `…/uploads/2024/`
   - a month: `…/uploads/2024/03/`
   - any other open folder (e.g. a plugin's upload folder)
2. **Options** (under the field):
   - **Include subfolders**: walk child folders (on by default).
   - **Depth**: how many levels down (default 3; root → year → month is 2).
   - **Max images**: stop after this many image files (default 2000).
3. **Scan.** The button and the URL field show progress; photos stream in.
4. **Navigate.**
   - At the uploads root, **year tiles** appear with **All** selected. Tile
     counts show "…" until the scan reaches that year, then fill in; years
     without images show "—".
   - Pick a **year** to see it on its own, with its months in the sidebar (on
     phones, the ☰ drawer). Months without uploads are dimmed.
   - Use **breadcrumbs** or the **← arrow** to go up, and the browser's
     back/forward buttons to retrace your steps.
5. **Review.** Filter by name, sort, switch grid/list, and open any photo in
   the lightbox to see every resized copy.

Results for **All** are cached while you move around the same site, so going
back from a year doesn't re-scan it. Press **Scan** to refresh.

### Try it against a plain directory listing

To see how a real server looks (rather than the built-in demo), serve the sample
tree with Python's directory index and scan it:

```bash
cd docs/sample-site && python3 -m http.server 8777      # terminal 1
npm run dev                                             # terminal 2
```

Then scan `http://localhost:8777/wp-content/uploads/`.

---

## Command line: `wp-scan`

The same engine without the browser, for shell scripts and batch jobs.

```bash
bun src/cli.ts [options] <url|file|-> ...          # with Bun, from source
npm run scan -- [options] <url|file|-> ...         # with Node, from source (ts-node)
npm run build && npx wp-scan [options] ...         # built command (dist/cli.js)
```

Each argument is:
- a **folder URL**,
- a **text file** with one URL per line (blank lines and `#` comments skipped;
  UTF-8, UTF-16 and BOM-prefixed files are all read correctly), or
- **`-`** to read URLs from stdin.

Duplicate URLs are scanned once.

### Options

| Option | Default | Effect |
|---|---|---|
| `-f, --format <fmt>` | `table` in a terminal, `jsonl` when piped | `table`, `json`, `jsonl` or `csv` |
| `-d, --depth <n>` | `3` | Folder levels to descend |
| `-m, --max <n>` | `2000` | Stop each site after *n* image files |
| `--no-recursive` | | Only the given folder |
| `--order <order>` | `newest` | `newest` (year/month folders newest first) or `listing` (server order) |
| `--variants` | | One row per resized copy instead of one per photo |
| `--dump <dir>` | | Also download originals (all copies with `--variants`) to `<dir>/<host>/<path>`, with a `manifest.json` per site |
| `--delay <ms>` | `1000` | Pause between sites |
| `--concurrency <n>` | `1` | Sites scanned at the same time |
| `-q, --quiet` | | No progress messages on stderr |
| `-h, --help` / `-v, --version` | | Help / version |

**Streams:** results go to **stdout**, progress and warnings to **stderr**.

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | At least one photo found |
| `1` | Scans worked but found nothing |
| `2` | A site failed (unreachable, not a listing) or bad usage |

### Examples

```bash
# Try it on the built-in demo (answered locally, nothing is fetched)
bun src/cli.ts -f table https://www-test.tool-demonstration.com/wp-content/uploads/
```

```
https://www-test.tool-demonstration.com/wp-content/uploads/
  21 photos · 105 files · 12 folders
  FOLDER   PHOTO                  SIZE  COPIES
  2024/09  golden-hour.svg       717 B  5 sizes
  2024/09  quiet-library.svg     717 B  5 sizes
  …
```

```bash
# One year only, no deeper than its months
bun src/cli.ts -f table -d 1 https://example.com/wp-content/uploads/2024/

# Batch: a list of in-scope sites to one CSV, 2 s between sites
bun src/cli.ts -f csv --delay 2000 scope.txt > photos.csv

# Pipe-friendly: one JSON object per photo
cat scope.txt | bun src/cli.ts -q -f jsonl - | jq -r .url

# Timeline: photos per month, newest first
bun src/cli.ts -q -f jsonl https://example.com/wp-content/uploads/ \
  | jq -r .folder | sort | uniq -c | sort -k2 -r

# Most recently modified files
bun src/cli.ts -q -f jsonl https://example.com/wp-content/uploads/ \
  | jq -r '[.modified, .url] | @tsv' | sort -r | head -20

# Camera-default file names (often original phone/camera uploads)
bun src/cli.ts -q -f jsonl https://example.com/wp-content/uploads/ \
  | jq -r 'select(.name | test("^(IMG|DSC|PXL|DCIM|P[0-9])"; "i")) | .url'

# Every resized copy, plus a local mirror with a manifest
bun src/cli.ts --variants --dump ./mirror https://example.com/wp-content/uploads/2024/

# Use the exit code in a script
if bun src/cli.ts -q https://example.com/wp-content/uploads/ > /dev/null; then
  echo "uploads folder is listable and contains images"
fi
```

### Output fields

**Per photo** (default; `json`, `jsonl`, `csv`):

| Field | Example | Notes |
|---|---|---|
| `site` | `https://example.com/wp-content/uploads/` | The URL you scanned |
| `folder` | `2024/03` | Relative to the scanned URL |
| `name` | `harbor-lights.jpg` | The original's file name |
| `url` | `https://…/2024/03/harbor-lights.jpg` | Direct link to the original |
| `size_bytes` | `482113` | From the listing; `0`/empty if not shown |
| `modified` | `2024-03-02 11:16` | *Last modified* from the listing |
| `variant_count` | `5` | Files grouped into this photo |

**Per file** (`--variants`): `site`, `folder`, `photo`, `name`, `url`,
`size_bytes`, `modified`, `dimensions` (e.g. `1024x768`; empty for the
original), `is_original`.

**`json`** wraps results per site: `{ version, scanned_at, sites: [{ url, status,
error, totals: { photos, files, folders, unreadable_folders }, limit_reached,
photos: [...] }] }`.

Output stops cleanly when the reader goes away (e.g. `wp-scan … | head`).

**`--dump`** writes `<dir>/<host>/<path>` (path segments made safe for any
file system) and `<dir>/<host>/manifest.json` mapping each URL to its local
file, or to the error if the download failed.

---

## Claude skill

`~/.agents/skills/wp-gallery-scan/SKILL.md` teaches Claude to run `wp-scan` when
you hand it `wp-content/uploads` URLs and ask for an inventory, export or report
(photo lists, totals, JSON/JSONL/CSV, an optional mirror). Like the tool itself,
the skill only works on URLs you supply and won't look for targets.

---

## How it works

### Scanning engine (`src/scanner.ts`)

1. **Fetch** the folder (20 s timeout, browser-like User-Agent).
2. **Parse the listing** with Cheerio. Apache tables, nginx `<pre>` blocks and
   plain link lists are supported. The real file name comes from each link's
   `href` (display text is often truncated), and size and date are read from
   the row.
3. **Keep only child folders** of the current URL. Parent links, sort links
   (`?C=M;O=D`) and other hosts are dropped.
4. **Order:** year (`19xx`/`20xx`) and month (`01`–`12`) folders newest first,
   then everything else.
5. **Recurse** one folder at a time, to the depth limit, stopping at the image limit.
6. **Group variants** into photos (below) and report per-folder batches as they finish.

The web server streams those batches to the page over Server-Sent Events. The
CLI collects them and formats the output.

### Variant grouping

WordPress makes many sized copies of each upload. The engine strips their
suffixes to recover the base name, groups all copies, and treats the
suffix-free file as the **original** (or the largest copy if the original is gone):

```
photo.jpg                   ← original (reported)
photo-150x150.jpg           ┐
photo-300x225.jpg           │
photo-1024x768.jpg          │ copies (folded under the original)
photo-1024x683-156x106.jpg  │   stacked suffixes too
photo-scaled.jpg            │
photo@2x.jpg                ┘
```

### Images in the browser

Thumbnails are loaded through the local server (`/api/proxy`), so the target sees
requests from your server rather than your browser. They load in page order,
four at a time, and off-screen images aren't requested until they've stayed near
the viewport briefly. Proxied files are served with a sandboxing
`Content-Security-Policy` and `nosniff`, so an SVG from a remote site can't run
script in the app.

---

## HTTP API

The web app's backend, useful for your own scripts. All endpoints are `GET` unless noted.

| Endpoint | Parameters | Returns |
|---|---|---|
| `/api/scan-stream` | `url`, `recursive=true`, `depth`, `maxImages`, `stream=1` (per-folder batches), `order=desc` (newest first) | Server-Sent Events: `progress`, `batch` (`images`, `files`), `file`, `warning`, `error`, `complete` |
| `/api/scan` (POST) | JSON body `{ url, recursive, depth }` | All results in one JSON response |
| `/api/browse-years` | `url` (uploads root) | `{ years: [{ name, url, imageCount: null }], baseUrl, totalYears }`. One request; counts come from the scan |
| `/api/list-dirs` | `url` | Child folders of a folder (used for the month list) |
| `/api/proxy` | `url` | The remote file, with sandbox headers |

```bash
curl -N "http://localhost:3000/api/scan-stream?url=https://www-test.tool-demonstration.com/wp-content/uploads/2024/&recursive=true&stream=1&order=desc"
```

---

## Project layout

```
.
├── src/
│   ├── scanner.ts              # engine: fetch, parse listings, walk folders, group variants
│   ├── server.ts               # Express API, SSE scan stream, image proxy
│   ├── cli.ts                  # wp-scan command-line tool
│   └── demo.ts                 # built-in demo host, answered from docs/sample-site
├── public/
│   ├── index.html              # UI
│   ├── app.js                  # frontend logic (scan, tiles, navigation, lazy loading, lightbox)
│   └── style.css               # themes, layout, responsive rules
├── docs/
│   ├── screenshots/            # README images (demo site only)
│   ├── sample-site/            # demo / offline uploads tree (placeholder SVGs)
│   └── generate-sample-site.py # regenerates sample-site/
├── package.json                # scripts; "wp-scan" bin -> dist/cli.js
└── tsconfig.json
```

**Stack:** Node.js / Bun, Express, TypeScript, Cheerio, Axios; vanilla JS, CSS
Grid and custom properties on the frontend. No framework, no build step for the
frontend.

---

## Security notes

- **Run it locally.** The server listens on port 3000 and its `/api/proxy`
  fetches any URL it's given. Don't expose it to a network you don't trust or to
  the internet, or it becomes an open proxy.
- **Remote content is untrusted.** Proxied files get a restrictive CSP and
  `nosniff`; file names are HTML-escaped; `--dump` paths are sanitised and
  can't escape the target folder.
- **Your traffic is visible to the target.** Requests come from the machine
  running the server or CLI, with a browser-like User-Agent. Plan your
  operational security to match your engagement's rules.
- **Mirrors contain other people's data.** Store `--dump` output securely,
  and delete it when the engagement ends.

---

## Ethics, scope and legal

OSINT-WORDPRESS-SCAN reads directories that a server already serves to anyone who asks. That
still doesn't make every use appropriate:

- **Have authorisation.** Scan your own sites, or sites within a written scope
  (pentest, bug bounty, red team) or a clearly legitimate research purpose.
  Laws on unauthorised access and data scraping differ by country.
- **One URL in, data out.** The tool deliberately has no search-engine dorking
  or target discovery. Please don't add it to a pipeline that does.
- **Be gentle.** Keep the defaults (one folder at a time, a pause between sites)
  and the max-image limit. If a site starts refusing connections, stop.
- **Treat findings as personal data.** Photos of people, documents and metadata
  can identify individuals. Collect only what you need, keep it secure, don't
  republish it, and report exposures to the site owner responsibly.
- **Help fix it.** If you find an open uploads folder that isn't yours, the most
  useful outcome is the owner turning listing off. See
  [fixing it](#fixing-it-for-site-owners).

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| "Could not read this folder" / CLI exit `2` | The listing isn't open (403/404), the URL isn't a folder, or the site is unreachable. Open the URL in a browser to check. |
| Photos found, but some years missing; `ECONNREFUSED` in the server log | The site is rate-limiting or temporarily blocking you. Wait, then scan a single year at a time. |
| Scan stops at exactly 2000 files | The max-image limit. Raise **Max images** or `--max`. |
| Year tiles show "…" for a long time | Counts fill in as the scan reaches each year (newest first). Older years come last. |
| Sizes or dates missing | The server's listing doesn't include them (common with minimal nginx indexes). |
| Port 3000 already in use | Stop the other process (`lsof -ti tcp:3000`) or change `PORT` in `src/server.ts`. |

---

**License:** [Unlicense](UNLICENSE) — public domain. Do whatever you want with it;
no attribution required. Use it responsibly and within the scope you're authorised for.
