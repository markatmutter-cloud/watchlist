/**
 * Dynamic Open Graph preview for share links.
 *
 * Problem: iMessage / Slack / Discord etc. fetch the URL with their
 * preview-bot User-Agent and scrape og:image + og:title to render the
 * rich-link card. The static `public/index.html` ships the site logo
 * and a generic site-wide description, so every share looked
 * identical regardless of which listing the user actually shared
 * (Mark's iMessage screenshot 2026-05-06: hourglass logo, no watch).
 *
 * Fix: route share-link clicks through this serverless endpoint via
 * the `/share/:id` rewrite in vercel.json. We look the listing up in
 * the deployed listings.json, emit per-listing og:image + og:title,
 * then redirect real browsers to the SPA's existing share-receive
 * URL (`/?listing=<id>&shared=1`) which ShareReceiver already
 * handles. Preview bots stop after the head-scrape so they never see
 * the redirect — and humans land on the focused share surface.
 *
 * The files deployed with the site are looked in first. Data no longer triggers
 * a deploy, so a watch newer than the deploy is looked up in R2 instead.
 */

const fs = require('fs');
const path = require('path');

let diskCache = null; // can't change while this deploy is running
let freshCache = null;
let freshCacheTime = 0;
const CACHE_TTL_MS = 60 * 1000;

// Mirrors `shortHash` in src/utils.js — keep in sync. FNV-style
// double-hash producing a stable 12-char hex id from a URL. Used so
// auction-lot share URLs map to the same `shortHash(url)` id the
// frontend uses.
function shortHash(str) {
  if (!str) return '';
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9e3779b9 | 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul((h2 ^ c) + ((h2 << 5) | 0), 0x85ebca6b);
  }
  const a = (h1 >>> 0).toString(16).padStart(8, '0');
  const b = (h2 >>> 0).toString(16).padStart(8, '0');
  return (a + b).slice(0, 12);
}

function readJson(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (e) { return null; }
}

const fromDisk = (fname) => readJson(path.join(process.cwd(), 'public', fname));

// Same address as DATA_ORIGIN in src/dataFetch.js (share.test.js checks).
const DATA_ORIGIN = 'https://pub-b71cbff49cc448ad9507e27a4253d6a3.r2.dev';

// Only the two files that gain items through the day. A failure or a slow
// answer means a generic preview card, never a broken link.
async function loadFresh() {
  const now = Date.now();
  if (freshCache && now - freshCacheTime < CACHE_TTL_MS) return freshCache;
  const blobs = {};
  await Promise.all(['listings.json', 'auction_lots.json'].map(async (fname) => {
    try {
      const r = await fetch(`${DATA_ORIGIN}/${fname}`, { signal: AbortSignal.timeout(5000) });
      if (r.ok) blobs[fname] = await r.json();
    } catch (e) { /* generic card */ }
  }));
  const out = flatten((fname) => blobs[fname] || null);
  if (out.length) { freshCache = out; freshCacheTime = now; }
  return out;
}

async function findItem(id) {
  if (!id) return null;
  if (!diskCache) diskCache = flatten(fromDisk);
  const hit = (list) => list.find((l) => l && l.id === id) || null;
  return hit(diskCache) || hit(await loadFresh());
}

function flatten(read) {
  const out = [];
  // 1. Dealer feed (already array-shaped, has `id`).
  const dealers = read('listings.json');
  if (Array.isArray(dealers)) {
    for (const d of dealers) if (d) out.push(d);
  }
  // 2. Auction lots (comprehensive scrape + manual archive). Both
  //    files are keyed `{url: lot_data}` — flatten into the same
  //    array shape as `listings.json` so the lookup-by-id below works
  //    uniformly. id is shortHash(url) to match the frontend's
  //    auctionLotItems projection in App.js.
  for (const fname of ['auction_lots.json', 'manual_archive_lots.json']) {
    const blob = read(fname);
    if (!blob || typeof blob !== 'object') continue;
    for (const url of Object.keys(blob)) {
      const data = blob[url] || {};
      out.push({
        id: shortHash(url),
        url,
        brand: data.maker || data.house || '',
        ref: data.title || '',
        title: data.title || '',
        img: data.cached_img_url || data.image || '',
        // Carry the source so OG copy can hint at what kind of share
        // this is ("Sotheby's lot", "Phillips lot") — currently the
        // OG description is site-wide, but a future iteration may
        // want this field.
        source: data.house || '',
      });
    }
  }
  // 3. Editorial-corpus projections that surface in Listings (sold-
  //    archive view) — Hairspring (Finds) + Hodinkee. Same id =
  //    shortHash(url) keying as the frontend projections in App.js
  //    (`hairspringFindsItems`, `hodinkeeShopItems`). Without these,
  //    shares of those listings fell through to the site-wide
  //    fallback OG card. Bug surfaced 2026-05-19.
  for (const fname of ['hairspring_finds.json', 'hodinkee_shop.json']) {
    const blob = read(fname);
    if (!blob || typeof blob !== 'object') continue;
    for (const url of Object.keys(blob)) {
      const data = blob[url] || {};
      out.push({
        id: shortHash(url),
        url,
        brand: data.brand || '',
        ref: data.reference_no || data.title || '',
        title: data.title || '',
        img: data.image || '',
        source: data.source || '',
      });
    }
  }
  return out;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

// Mirrors PROXIED_IMG_HOSTS in src/utils.js (and ALLOWED_HOSTS in
// api/img.js) — keep ALL THREE in sync. Image hosts that hot-link-
// protect won't render in the OG card unless we route them through
// /api/img which strips Referer + Accept. When adding a new
// hot-linked host, update this list, src/utils.js, and api/img.js
// (ALLOWED_HOSTS + REFERER_BY_HOST) together.
const PROXIED_IMG_HOSTS = ['watchfid.com', 'watchesoflancashire.com'];

function resolveOgImage(rawUrl, siteUrl) {
  if (!rawUrl) return `${siteUrl}/apple-touch-icon.png`;
  try {
    const u = new URL(rawUrl);
    if (PROXIED_IMG_HOSTS.some((h) => u.hostname.endsWith(h))) {
      return `${siteUrl}/api/img?u=${encodeURIComponent(rawUrl)}`;
    }
  } catch {
    // malformed URL — fall through to raw
  }
  return rawUrl;
}

module.exports = async function handler(req, res) {
  const q = req.query || {};
  const id = (q.listing || q.id || '').toString();
  const siteUrl = 'https://the-watch-list.app';

  // Per-type share metadata (2026-06-03, P-17/P-23/P-25). Guides and lists
  // aren't in any deployed JSON this function can read (guides are an
  // src/data module; lists live behind Supabase), so the SENDER passes the
  // preview metadata in the link: t=title, img=cover, n=item count,
  // k=article marker. Caller-provided, so it's escaped like everything else
  // and only ever influences the preview card — never app state.
  const metaTitle = (q.t || '').toString().slice(0, 120);
  const metaImg = (q.img || '').toString();
  const metaCount = parseInt(q.n, 10);
  const kind = (q.k || '').toString();
  const fromName = q.from ? `&from=${encodeURIComponent(q.from)}` : '';

  // Default fallback: site-wide preview, same shape the static
  // index.html had before this function existed.
  let ogImage = `${siteUrl}/apple-touch-icon.png`;
  let ogTitle = 'Watchlist · Vintage watches in one feed';
  let ogDesc = 'Aggregator for vintage watches from independent dealers and auction houses.';
  let twitterCard = 'summary';
  let redirectUrl;

  if (id.startsWith('list_')) {
    // ── Shared LIST (/share/list_<uuid>?t&n&img[&invite]) ──────────
    const rawId = id.slice(5);
    ogTitle = metaTitle ? `${metaTitle}: a list on Watchlist` : 'A list on Watchlist';
    ogDesc = Number.isFinite(metaCount) && metaCount > 0
      ? `${metaCount} watch${metaCount === 1 ? '' : 'es'} · a shared list of vintage watches`
      : 'A shared list of vintage watches';
    if (metaImg) { ogImage = resolveOgImage(metaImg, siteUrl); twitterCard = 'summary_large_image'; }
    const invite = q.invite ? `&invite=${encodeURIComponent(q.invite)}` : '';
    redirectUrl = `${siteUrl}/?list=${encodeURIComponent(rawId)}&shared=1${invite}${fromName}`;
  } else if (id.startsWith('ref_')) {
    // ── Shared REFERENCE GUIDE (/share/ref_<nodeId>?t&img) ─────────
    // Humans land directly ON the live guide page (the best receive
    // surface there is); bots get a guide-typed card.
    const nodeId = id.slice(4);
    ogTitle = metaTitle ? `${metaTitle} · Reference guide on Watchlist` : 'A reference guide on Watchlist';
    ogDesc = 'Collector reference guide: the marks, the variants, real examples.';
    if (metaImg) { ogImage = resolveOgImage(metaImg, siteUrl); twitterCard = 'summary_large_image'; }
    redirectUrl = `${siteUrl}/?tab=learn&sub=references&ref=${encodeURIComponent(nodeId)}${fromName}`;
  } else {
    // ── Listing / auction lot / article (the original path) ────────
    const item = await findItem(id);
    const img = (item && item.img) || metaImg;
    const title = (item && ([item.brand, item.ref].filter(Boolean).join(' ').trim() || item.title)) || metaTitle;
    if (item || metaTitle) {
      ogImage = resolveOgImage(img, siteUrl);
      if (kind === 'article') {
        // P-25: say it's an ARTICLE, carry the article header.
        ogTitle = title ? `${String(title).slice(0, 90)}: an article on Watchlist` : 'An article on Watchlist';
        ogDesc = 'Watch journalism, collected on Watchlist';
      } else if (title) {
        ogTitle = `${String(title).slice(0, 90)} · Watchlist`;
        // Mark-specified caption (2026-05-06): keep it about the site,
        // not the watch — recipient should know what app they're being
        // sent to before opening.
        ogDesc = 'Watchlist: Vintage watches in one feed';
      }
      twitterCard = img ? 'summary_large_image' : 'summary';
    }
    // Real browsers redirect to the SPA's share-receive surface
    // (ShareReceiver parses ?listing=&shared=1). `k` rides along so the
    // receive surface can type the copy ("shared an ARTICLE with you")
    // even when the item isn't resolvable client-side.
    const k = kind ? `&k=${encodeURIComponent(kind)}` : '';
    redirectUrl = `${siteUrl}/?listing=${encodeURIComponent(id)}&shared=1${k}${fromName}`;
  }

  // Canonical points at the SPA root so search engines don't index
  // /share/<id> as a separate page from the main app.
  const canonicalUrl = `${siteUrl}/`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(ogTitle)}</title>
<link rel="canonical" href="${escapeHtml(canonicalUrl)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Watchlist">
<meta property="og:title" content="${escapeHtml(ogTitle)}">
<meta property="og:description" content="${escapeHtml(ogDesc)}">
<meta property="og:image" content="${escapeHtml(ogImage)}">
<meta property="og:url" content="${escapeHtml(redirectUrl)}">
<meta name="twitter:card" content="${twitterCard}">
<meta name="twitter:title" content="${escapeHtml(ogTitle)}">
<meta name="twitter:description" content="${escapeHtml(ogDesc)}">
<meta name="twitter:image" content="${escapeHtml(ogImage)}">
<meta http-equiv="refresh" content="0;url=${escapeHtml(redirectUrl)}">
<style>body{font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Helvetica Neue',sans-serif;max-width:480px;margin:60px auto;padding:0 20px;color:#333;line-height:1.5}</style>
</head>
<body>
<p>Opening Watchlist…</p>
<p><a href="${escapeHtml(redirectUrl)}">Continue to Watchlist</a> if you're not redirected automatically.</p>
<script>window.location.replace(${JSON.stringify(redirectUrl)});</script>
</body>
</html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // Short edge cache so listings.json updates propagate to OG previews
  // within a minute — preview-bots tend to re-fetch on demand anyway.
  res.setHeader('Cache-Control', 'public, s-maxage=60, max-age=60');
  res.status(200).send(html);
};
