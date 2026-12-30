import { fetchData } from "./dataFetch";
// Pure utility functions and constants. No React, no DOM access — safe
// to import from anywhere including non-component code.

// Days an item was on sale before going sold. Reads firstSeen and
// soldAt (both YYYY-MM-DD strings emitted by merge.py's update_state).
// Returns null when either is missing or unparseable. Inclusive count:
// firstSeen=2026-05-01 + soldAt=2026-05-05 → 4 days. Same-day returns 0.
//
// Used for the "Sold in 4d" chip on archived listings (Mark report
// 2026-05-09 — wants to see which dealers cycle inventory fastest).
export function daysOnSale(item) {
  if (!item || !item.firstSeen || !item.soldAt) return null;
  try {
    const a = new Date(item.firstSeen).getTime();
    const b = new Date(item.soldAt).getTime();
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    if (b < a) return null;
    return Math.round((b - a) / 86400000);
  } catch { return null; }
}

// Compact label for a days-on-sale duration: "1d", "12d", "6w", "4mo".
// Buckets so very-fresh sales read distinct from slow burns:
//   0-1   day → "<1d"
//   2-13  days → "Nd"
//   14-89 days → "Nw" (week-rounded)
//   90+   days → "Nmo" (month-rounded, n=days/30)
export function daysOnSaleLabel(days) {
  if (days == null || days < 0) return null;
  if (days === 0) return "same day";
  if (days < 2) return "1d";
  if (days < 14) return `${days}d`;
  if (days < 90) return `${Math.round(days / 7)}w`;
  return `${Math.round(days / 30)}mo`;
}

export const GLOBAL_MAX = 600000;
export const CURRENCY_SYM = { USD: "$", GBP: "£", EUR: "€", CHF: "CHF ", HKD: "HK$", JPY: "¥", DKK: "DKK " };

// USD-per-unit rates for client-side conversion to the user's primary
// display currency. Mirrors merge.py's FX dict (line 144) so backend
// + frontend agree on direction. Only the 4 currencies in v1's user
// picker (USD/GBP/EUR/HKD) need to be lookup-able as TARGETS;
// listings can arrive in any currency, but priceUSD is the canonical
// anchor — to convert, divide priceUSD by RATES[target].
//
// Rates are approximate; vintage-watch prices don't need fx-trader
// precision. Update this dict when the merge.py one moves.
export const FX_RATES_USD_PER = {
  USD: 1.0,
  GBP: 1.27,
  EUR: 1.08,
  HKD: 0.128,
  CHF: 1.13,
  JPY: 0.0067,
  CNY: 0.14,
  DKK: 0.145,
};

// Convert an item's price to a target display currency using priceUSD
// as the bridge. Returns the integer price in the target currency, or
// null if we can't compute it (priceUSD missing AND currency mismatch).
//
//   - If item.currency === target → return item.price (exact native).
//   - Else if priceUSD is set → priceUSD / RATES[target].
//   - Else → null (caller falls back to native).
export function priceIn(item, target) {
  if (!item || !target) return null;
  if (item.currency && item.currency.toUpperCase() === target) {
    return item.price ?? null;
  }
  if (item.priceUSD == null) return null;
  const rate = FX_RATES_USD_PER[target];
  if (!rate) return null;
  if (target === "USD") return Math.round(item.priceUSD);
  return Math.round(item.priceUSD / rate);
}

// Free-text search match. Splits the query into whitespace tokens and
// requires every token to appear (case-insensitively) somewhere in the
// item's brand+ref haystack. Word ORDER is irrelevant — "rolex gold"
// and "gold rolex" match the same listings.
//
// Pre-2026-04-30 this was an inline `.includes(q)` that treated the
// whole query as one substring; "rolex gold" would miss the listing
// "1978 Rolex 1675/8 Yellow Gold Tropical GMT" because "rolex" and
// "gold" aren't adjacent.
//
// Returns true on empty/whitespace-only queries (the search input
// being empty isn't a filter).
export function matchesSearch(item, query) {
  if (!query) return true;
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  // Description included so reference numbers that live in the body
  // text (e.g. live.antiquorum.swiss lots, where the title is just a
  // brand and "REF. ST 166.024" sits in the description) are findable.
  // HTML stripped via a quick regex — descriptions can carry <strong>
  // tags around field labels.
  const desc = ((item.description || "") + "").replace(/<[^>]+>/g, " ");
  // `source` included so a search matches the DEALER/house too (Mark
  // 2026-06-01 — searching a dealer name on Saved/Listings should work).
  const haystack = `${item.brand || ""} ${item.ref || ""} ${item.title || ""} ${item.source || ""} ${desc}`.toLowerCase();
  return tokens.every(t => haystack.includes(t));
}

// Hosts whose images we route through `/api/img` because they
// hot-link-protect (different mechanisms per dealer, but both refuse
// browser fetches with a cross-origin Referer):
//   - Watchfid: Apache returns 404 for cross-origin requests whose
//     Accept header includes image/webp.
//   - Watches of Lancashire: Cloudflare returns 403 (with `vary:
//     referer` in the response) when Referer != watchesoflancashire.com.
// The proxy strips the Accept and substitutes the dealer's own domain
// as Referer per REFERER_BY_HOST in api/img.js. Add new dealers here
// AND in api/img.js's ALLOWED_HOSTS together — the host allow-list
// in the proxy keeps it from being abused.
export const PROXIED_IMG_HOSTS = ["watchfid.com", "watchesoflancashire.com"];

// Brand-name variants we want to collapse onto a single canonical chip.
// Mirrors merge.py's BRAND_ALIASES so the frontend can normalize saved
// snapshots that were captured before merge.py learned the alias.
// (Watchlist saves a frozen snapshot of the listing into Supabase —
// those rows pre-date any merge-time normalization and need to be
// canonicalized at read.)
//
// Lookup is case-insensitive with whitespace runs collapsed. Add a
// new alias here AND in merge.py BRAND_ALIASES so frontend + backend
// stay in sync.
const BRAND_ALIASES = {
  // JLC
  "jaeger lecoultre":  "Jaeger-LeCoultre",
  "jaeger-lecoultre":  "Jaeger-LeCoultre",
  "jaeger le coultre": "Jaeger-LeCoultre",
  "jaegerlecoultre":   "Jaeger-LeCoultre",
  "lecoultre":         "Jaeger-LeCoultre",
  "le coultre":        "Jaeger-LeCoultre",
  // A. Lange & Söhne
  "a. lange":           "A. Lange & Söhne",
  "a lange":            "A. Lange & Söhne",
  "a. lange & söhne":   "A. Lange & Söhne",
  "a. lange & sohne":   "A. Lange & Söhne",
  "a. lange and söhne": "A. Lange & Söhne",
  "lange & söhne":      "A. Lange & Söhne",
  "lange & sohne":      "A. Lange & Söhne",
  // TAG Heuer
  "tag heuer":         "TAG Heuer",
  // Universal Genève
  "universal geneve":  "Universal Genève",
  "universal genève":  "Universal Genève",
  // Hermès
  "hermes":            "Hermès",
  "hermès":            "Hermès",
  // Tiffany & Co.
  "tiffany & co.":     "Tiffany & Co.",
  "tiffany & co":      "Tiffany & Co.",
  "tiffany and co.":   "Tiffany & Co.",
  "tiffany and co":    "Tiffany & Co.",
  // Girard-Perregaux
  "girard-perregaux":  "Girard-Perregaux",
  "girard perregaux":  "Girard-Perregaux",
  // Ulysse Nardin (also fixes "Ulysee" typo)
  "ulysse nardin":     "Ulysse Nardin",
  "ulysee nardin":     "Ulysse Nardin",
  // Franck Muller — excluded brand; aliases catch typos.
  "frank muller":      "Franck Muller",
  "franck muller":     "Franck Muller",
  "franck-muller":     "Franck Muller",

  // 2026-05-05 Mark cleanup pass — mirror merge.py BRAND_ALIASES.
  // Vacheron variants
  "vacheron":                "Vacheron Constantin",
  "vacheron constantin":     "Vacheron Constantin",
  "vacheron-constantin":     "Vacheron Constantin",
  "vacheron & constantin":   "Vacheron Constantin",
  "vacheron and constantin": "Vacheron Constantin",
  // Doxa — case fold
  "doxa":              "Doxa",
  // Nivada / Croton → one canonical
  "nivada":            "Nivada Grenchen",
  "nivada grenchen":   "Nivada Grenchen",
  "nivada-grenchen":   "Nivada Grenchen",
  "croton":            "Nivada Grenchen",
  // Favre-Leuba unhyphenated
  "favre leuba":       "Favre-Leuba",
  // Gerald Genta variants
  "gerald genta":      "Gerald Genta",
  "genta":             "Gerald Genta",
  // Bulgari / Bvlgari → one canonical
  "bvlgari":           "Bulgari",
};

// Brands kept in the data layer but pooled into the "Other" chip
// in the brand filter rail. Mark's call 2026-05-05: these brands
// have legitimate listings but they're not interesting enough to
// occupy a top-level chip — so we keep the original brand label
// on the item (preserving the data) and just collapse them in the
// UI. App.js's displayBrand checks this set after canonicalization.
//
// Frontend-only — merge.py and listings.json carry the original
// brand. Reverting any of these is a one-line edit here, not a
// re-scrape.
export const FORCE_OTHER_BRANDS = new Set([
  "Wittnauer", "Mulco", "Berd Vay'e", "Hanhart", "Illinois",
  "Elgin", "Marvin", "Wakmann", "Caravelle", "Pro Hunter",
]);

// Hard-excluded brands — applied at scrape-merge time in merge.py's
// EXCLUDED_BRANDS set; mirrored here for display in the Admin
// dashboard so Mark can see his accumulated curation rules without
// grepping the backend. Keep this list in lockstep with the
// merge.py copy (Mark spec 2026-05-22). Listings in these brands
// never make it into listings.json — frontend filters never see
// them.
export const EXCLUDED_BRANDS = new Set([
  "Franck Muller", "Hublot", "Gucci", "Harry Winston",
  "Corum", "Scatola Del Tempo",
]);

// Sold items in these brands are hidden from Listings > All sold
// UNLESS the user has hearted them (in which case the saved set
// keeps the entry visible). Mark's curation pass 2026-05-05 — the
// All Sold tab was getting cluttered with low-tier sold listings he
// has no interest in retaining post-sale. Heart-overrides are
// preserved because a user who explicitly hearted one of these
// before it sold should still be able to see it in their saved
// archive.
//
// Note: TAG Heuer is in the suppress set; bare Heuer (Jack Heuer
// era, vintage) is NOT. Same brand identity at the maison level
// but distinct collector value.
export const SUPPRESS_AT_SOLD_BRANDS = new Set([
  "Gerald Genta", "Panerai", "Tissot", "Bell & Ross", "TAG Heuer",
  "Girard-Perregaux", "Jaquet Droz", "Enigma", "Ebel",
]);

export function canonicalizeBrand(brand) {
  if (!brand) return brand;
  const key = String(brand).replace(/\s+/g, " ").trim().toLowerCase();
  return BRAND_ALIASES[key] || brand;
}

// Lightweight brand detector for surfaces that have a title but no
// scraper-set brand field — e.g. tracked auction lots projected into
// the unified Watchlist render. Mirrors merge.py BRANDS in spirit;
// kept narrower since the frontend just needs basic substring
// matching to hand off to the existing brand chip logic. Order
// matters where one brand is a substring of another (Grand Seiko
// before Seiko, TAG Heuer before Heuer, Patek Philippe before
// Philippe).
const FRONTEND_BRANDS = [
  "Patek Philippe", "Audemars Piguet", "Vacheron Constantin",
  "Jaeger-LeCoultre", "A. Lange & Söhne", "A. Lange",
  "Grand Seiko", "Seiko", "TAG Heuer", "Tag Heuer", "Heuer",
  "Universal Genève", "Universal Geneve", "Girard-Perregaux",
  "Tiffany & Co.", "F.P. Journe", "Baume & Mercier", "Daniel Roth",
  "Ulysse Nardin", "Ralph Lauren", "Roger Dubuis",
  "Rolex", "Omega", "Tudor", "Breitling", "IWC", "Cartier",
  "Panerai", "Longines", "Movado", "Czapek", "Urwerk", "Zenith",
  "Breguet", "Blancpain", "Tissot", "Eberhard", "Aquastar",
  "Hermès", "Hermes", "Bvlgari", "Bulgari", "Doxa", "Piaget", "Ebel",
  "Vulcain", "Favre-Leuba", "Lemania", "Yema", "Glycine",
  // Added 2026-05-05 for the brand-cleanup pass — Gerald Genta
  // titles in the auction-lot projection were landing in "Other"
  // because the brand wasn't on the substring list. Nivada Grenchen
  // (covers the Croton variant via canonicalizeBrand).
  "Gerald Genta", "Nivada Grenchen",
  // Added 2026-05-28 (B-26) — mirror merge.py BRANDS so projected
  // Richard Mille titles detect here too instead of falling to Other.
  "Richard Mille",
];
export function detectBrandFromTitle(title) {
  if (!title) return "Other";
  const lower = title.toLowerCase();
  for (const b of FRONTEND_BRANDS) {
    if (lower.includes(b.toLowerCase())) return b;
  }
  return "Other";
}

// Brand detection for auction-house lots, where the title may be a
// pure model description (Sotheby's: "Baignoire, Reference 866034 |
// A yellow gold ...") with the maker stashed elsewhere. Tries, in
// order: explicit `maker` field on the data dict, the title parser,
// the leading "<Maker> — " prefix on the description (Sotheby's
// idiom), and finally the description body. Returns "Other" only if
// every signal misses. Lifted out of the App.js projection on
// 2026-05-05 after Cartier-branded Sotheby's lots (Tank Cintrée,
// Tortue, Baignoire, etc.) were all landing in "Other".
export function detectAuctionLotBrand(data) {
  if (!data) return "Other";
  // 1. Explicit field set by the scraper (forward-looking — not
  //    every house populates this yet, but Sotheby's enumerator
  //    is being patched alongside this commit).
  if (data.maker) {
    const c = canonicalizeBrand(data.maker);
    if (c && c !== "Other") return c;
  }
  // 2. Title — works for Christie's ("CARTIER. AN ICONIC ..."),
  //    Phillips, dealer feeds, and any house that surfaces the
  //    brand in the listing headline.
  const fromTitle = detectBrandFromTitle(data.title || "");
  if (fromTitle !== "Other") return fromTitle;
  // 3. Sotheby's "<Maker> — <model>" description prefix. Em-dash
  //    is the canonical separator in the Sotheby's enumerator.
  const desc = data.description || "";
  const dashIdx = desc.indexOf(" — ");
  if (dashIdx > 0 && dashIdx <= 60) {
    const maker = desc.slice(0, dashIdx).trim();
    if (maker) {
      const c = canonicalizeBrand(maker);
      if (c && c !== "Other") return c;
      const fromMakerStr = detectBrandFromTitle(maker);
      if (fromMakerStr !== "Other") return fromMakerStr;
    }
  }
  // 4. Last resort — scan the description body. Catches cases
  //    where a non-dash description still mentions the brand.
  return detectBrandFromTitle(desc);
}

// Friendly "Sold today" / "Sold 5 days ago" / "Sold 2026-03-12" label
// for the secondary line on sold cards. Recent → relative; older →
// absolute date so the value reads clearly without arithmetic.
export function fmtSoldDate(dateStr) {
  if (!dateStr) return null;
  const date = String(dateStr).slice(0, 10);
  const days = daysAgo(date);
  if (days < 0 || days === 9999) return null;
  if (days === 0) return "Sold today";
  if (days === 1) return "Sold yesterday";
  if (days < 30) return `Sold ${days} days ago`;
  return `Sold ${date}`;
}

// Friendly "X days left" / "ended Y hours ago" countdown for auction
// cards. Mirrors AuctionsTab's render style so the chip looks the
// same wherever auction-format items appear (Watchlist, Calendar,
// future surfaces).
export function fmtCountdown(endIso) {
  if (!endIso) return "";
  const ms = new Date(endIso).getTime() - Date.now();
  if (Number.isNaN(ms)) return "";
  const past = ms < 0;
  const abs = Math.abs(ms);
  const days = Math.floor(abs / 86400000);
  const hours = Math.floor((abs % 86400000) / 3600000);
  const mins = Math.floor((abs % 3600000) / 60000);
  let label;
  if (days >= 1) label = `${days} day${days === 1 ? "" : "s"}`;
  else if (hours >= 1) label = `${hours} hour${hours === 1 ? "" : "s"}`;
  else label = `${mins} min${mins === 1 ? "" : "s"}`;
  return past ? `ended ${label} ago` : `${label} left`;
}

// Format an auction-currency price ("CHF 30,000"). Returns null if
// value is missing so callers can branch on truthy.
export function fmtLotPrice(val, currency) {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : parseFloat(val);
  if (Number.isNaN(n)) return null;
  return `${currency || ""} ${Math.round(n).toLocaleString()}`.trim();
}

// Tiny deterministic hash → 12-char hex. Used to mint stable item
// IDs from URLs so projected tracked-lot items share the dedup key
// with anything that reaches the same URL via another path. NOT
// a cryptographic hash; sufficient for "same URL → same id" within
// the app.
export function shortHash(str) {
  if (!str) return "";
  let h1 = 0x811c9dc5 | 0;       // FNV-ish, two hashes interleaved
  let h2 = 0x9e3779b9 | 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul((h2 ^ c) + ((h2 << 5) | 0), 0x85ebca6b);
  }
  const a = (h1 >>> 0).toString(16).padStart(8, "0");
  const b = (h2 >>> 0).toString(16).padStart(8, "0");
  return (a + b).slice(0, 12);
}

export function fmt(price, currency) {
  // Null-safe: kind='article' items have price:null (no transaction
  // attached to an editorial post) and can reach Card via the Home
  // "Recently hearted" strip if articles are filtered through. Without
  // this guard, null.toLocaleString() throws — bug surfaced in
  // production 2026-05-21 (Mark crash report). Returning "—" keeps the
  // price slot occupied so the layout doesn't shift.
  if (price == null) return "—";
  return (CURRENCY_SYM[currency] || "$") + price.toLocaleString();
}

export function fmtUSD(p) {
  if (p == null) return "—";
  return "$" + Math.round(p).toLocaleString();
}

// Sale-date formatters — shared by the auction calendar AND the
// sale-sectioned auctions grid (Phase 4). Format an ISO date
// ("2026-04-29") as "Apr 29"; returns null for falsy.
export function fmtShortDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// A sale's date range. Single-day → "Apr 29". Multi-day →
// "Apr 29 – May 13". Falls back to raw dateLabel or "Date TBD".
export function fmtSaleDateRange(a) {
  const start = fmtShortDate(a.dateStart);
  const end = fmtShortDate(a.dateEnd);
  const yr = (a.dateEnd || a.dateStart || "").slice(0, 4);
  const yrSuffix = /^\d{4}$/.test(yr) ? `, ${yr}` : "";
  if (start && end && end !== start) return `${start} – ${end}${yrSuffix}`;
  if (start) return `${start}${yrSuffix}`;
  return a.dateLabel || "Date TBD";
}

export function daysAgo(dateStr) {
  if (!dateStr) return 9999;
  // Parse "YYYY-MM-DD" as local-tz midnight, not UTC midnight. With the
  // default `new Date("2026-04-27")` parse, the day boundary lands at
  // 5pm PT (= midnight UTC), so NEW badges flip mid-afternoon. This
  // keeps the boundary at the user's actual midnight.
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!m) return 9999;
  const then = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.floor((today - then) / 86400000);
}

// Prefer firstSeen (from state.json) over the scrape-stamped date.
// Falls back for listings that predate the state-tracking change.
export function freshDate(item) {
  return item.firstSeen || item.date;
}

// Age-bucket label for date-grouped views (Available + Watchlist).
// Weekday-based for the last week so the labels feel natural in
// daily browsing — Mark's mental model is "what came in on
// Wednesday" rather than "what came in 2-3 days ago". Buckets:
//   - Today                   (0 days ago)
//   - Yesterday                (1)
//   - <weekday name>           (2-6 days ago — Monday / Tuesday / ...)
//   - Last week                (7-13)
//   - Older                    (14+)
// Caller decides which date field to feed in (firstSeen for live
// listings, savedAt for watchlist snapshots, etc.).
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export function ageBucketFromDate(dateStr) {
  const d = daysAgo(dateStr);
  if (d < 0 || d === 9999) return "Older";
  if (d === 0) return "Today";
  if (d === 1) return "Yesterday";
  if (d <= 6) {
    // Look up the actual weekday for this item's date so the label
    // is stable as today rolls forward.
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
    if (m) {
      const dt = new Date(+m[1], +m[2] - 1, +m[3]);
      return WEEKDAYS[dt.getDay()];
    }
    return "Older";
  }
  if (d <= 13) return "Last week";
  return "Older";
}

// ── Session-deduped JSON fetch ───────────────────────────────────────
// PageSpeed 2026-06-06: the editorial corpus meta JSONs (rolex_magazine
// 974KB, fratello 732KB, …) were each downloaded TWICE per visit — the
// Articles tab, the Home strip loader, and Search-all all fetch the same
// EDITORIAL_SOURCE_URLS independently. One module-level promise cache
// means each URL hits the network once per session; every consumer
// shares the result. Failures evict so a retry can succeed.
const _jsonFetchCache = new Map();
export function fetchJsonCached(url) {
  if (!_jsonFetchCache.has(url)) {
    const p = fetchData(url)
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .catch(err => { _jsonFetchCache.delete(url); throw err; });
    _jsonFetchCache.set(url, p);
  }
  return _jsonFetchCache.get(url);
}

export function imgSrc(url, width = 720) {
  if (!url) return url;
  try {
    const u = new URL(url);
    if (PROXIED_IMG_HOSTS.some(h => u.hostname.endsWith(h))) {
      return `/api/img?u=${encodeURIComponent(url)}`;
    }
    // Monaco Legend's CDN is Uploadcare. The scraper saves URLs as
    // bare UUIDs (`cdn.monacolegendauctions.com/<UUID>`) which return
    // 404 — Uploadcare requires a path operation suffix to serve the
    // image. Append `/-/format/auto/` so the CDN serves webp/avif when
    // the browser supports it (~30-50% smaller than the original
    // jpeg) plus `/-/resize/800x/` to downscale at the CDN edge.
    // Cheap perceived-perf win on the Live auctions tab.
    // Backend follow-up: update the Monaco scraper to write the
    // transformation suffix into the stored URL so this rewrite
    // becomes a no-op.
    if (u.hostname === "cdn.monacolegendauctions.com" && !u.pathname.includes("/-/")) {
      return url.replace(/\/?$/, "/-/resize/800x/-/format/auto/");
    }
    // Phillips' assets.phillips.com is Cloudinary-backed. Inserting
    // `/image/upload/c_limit,w_800,f_auto,q_auto/` before the asset
    // path triggers a server-side resize + format/quality auto. Drops
    // a 1.6 MB jpeg to ~125 KB at w=800 (verified 2026-05-22). Phillips
    // scrapes (post-2017 sales) all serve from this host.
    //
    // Note on Sotheby's brightspotcdn: the dims4 URLs are hash-signed
    // (the path segment after `/dims4/default/` is a signature), so
    // URL-side resize modifications return 500. The scraper would have
    // to request a smaller signed URL upstream — parked, no URL-only
    // transform possible.
    if (u.hostname === "assets.phillips.com" && !u.pathname.startsWith("/image/upload/")) {
      return `https://assets.phillips.com/image/upload/c_limit,w_800,f_auto,q_auto${u.pathname}${u.search}`;
    }
    // Jetpack Photon (i0/i1/i2.wp.com — Maunder Watches et al.) REJECTS
    // wsrv's fetcher with a 400 (Mark 2026-06-06: every Maunder card hit
    // the IMAGE NOT AVAILABLE placeholder). Photon is itself a resize
    // CDN, so use its native params instead — replace the stored query
    // (scrapers save `?fit=2560,1707&ssl=1` full-size hints) with a
    // width + quality. 306KB original → ~23KB at w=720 (verified).
    if (/^i[0-3]\.wp\.com$/.test(u.hostname)) {
      return `${u.origin}${u.pathname}?w=${width}&quality=72&ssl=1`;
    }
    // Don't double-wrap an already-proxied URL (idempotent across re-renders).
    if (u.hostname === "images.weserv.nl") return url;
    // Our own storage (Vercel Blob image cache + Supabase Storage) is left as-is
    // — Blob is size-controlled at cache time; Supabase holds user photo uploads.
    if (u.hostname.endsWith("blob.vercel-storage.com") || u.hostname.endsWith(".supabase.co")) {
      return url;
    }
    // Bonhams is Cloudflare-protected and blocks datacenter IPs (the same
    // reason its scraping runs on a residential host) — wsrv's fetcher gets a
    // 404, so serve Bonhams direct. Real visitors' browsers load it fine.
    if (u.hostname.endsWith("bonhams.com")) return url;
    // Christie's now blocks wsrv's datacenter fetcher too — wsrv returns a 404
    // "The requested URL timed out" while real browsers + a direct fetch get a
    // 200, same situation as Bonhams. Serve christies.com images direct.
    // (Mark 2026-06-02: every Christie's lot showed "IMAGE NOT AVAILABLE".)
    if (u.hostname.endsWith("christies.com")) return url;
    // Tropical Watch's CloudFront images are already small at source (~240px),
    // so the resizer only recompresses them (visible grain) for no size win —
    // serve direct. (Mark 2026-05-28: TW is a most-browsed dealer; thumbnailing
    // made it noticeably grainy where larger-source dealers stayed crisp.)
    if (u.hostname === "d29ueykkv8fpnq.cloudfront.net") return url;
    // Only fetchable http(s) remotes can be proxied — skips data:/blob: object
    // URLs and relative paths, which have no host wsrv could fetch.
    if (!u.hostname || (u.protocol !== "http:" && u.protocol !== "https:")) return url;
    // Every other host serves full-resolution images (Loupe This ~5MB each,
    // Shopify, Squarespace, Cloudfront, Hairspring …) with no
    // URL-param resize of their own — ~97% of images users load and the
    // dominant page-weight + slowness lever. Route them through wsrv.nl, a free
    // resize CDN that fetches the origin itself, so it adds ZERO bandwidth or
    // compute on our side (unlike a self-hosted resize function). Hot-link-
    // protected hosts are excluded above (wsrv can't send their required
    // Referer). `ssl:` is wsrv's https-origin prefix; `we` = no up-scaling.
    const noScheme = url.replace(/^https:\/\//, "ssl:").replace(/^http:\/\//, "");
    return `https://images.weserv.nl/?url=${encodeURIComponent(noScheme)}&w=${width}&output=webp&q=72&we`;
  } catch { /* malformed / relative URL — fall through to the raw value */ }
  return url;
}

// ── Feedback / bug-report mailto builder ─────────────────────────────
// Single source of truth for the "Suggest a dealer / Report a bug /
// Send feedback" mailto used in two places:
//   - AboutModal's feedback link (generic surface)
//   - User dropdown's "Report a bug" entry (in-context surface)
// Adding context inline (URL, currency, UA) means Mark + future
// reporters don't have to type the bug surface every time.
export const FEEDBACK_EMAIL = "hello@the-watch-list.app";

export function captureFeedbackContext({ primaryCurrency } = {}) {
  if (typeof window === "undefined") return [];
  const lines = [];
  try { lines.push(`URL: ${window.location.href}`); } catch {}
  if (primaryCurrency) lines.push(`Currency: ${primaryCurrency}`);
  try { lines.push(`Browser: ${navigator.userAgent}`); } catch {}
  return lines;
}

export function buildFeedbackMailto({
  subject = "Watchlist feedback",
  opening = "Suggest a dealer, report a bug, or share feedback:\n\n",
  contextLines = [],
} = {}) {
  const ctxBlock = contextLines.length
    ? `\n\nContext (helps with debugging, edit if you'd rather not share):\n${contextLines.join("\n")}\n`
    : "";
  const body = `${opening}${ctxBlock}`;
  return `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
