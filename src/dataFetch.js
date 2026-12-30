// Where the app's data files come from.
//
// Scrapes copy public/*.json to Cloudflare R2 (publish_data.py), so new data
// reaches the site without a deploy: redeploying ~146 MB about 16 times a day
// filled Vercel's free 10 GB. The copy inside the deployed site is the backup.
// It can be older, but the page still works if R2 is down or rate-limiting us.
export const DATA_ORIGIN = "https://pub-b71cbff49cc448ad9507e27a4253d6a3.r2.dev";

// R2 only accepts browser reads from this host (its CORS policy), so previews
// and localhost use their own copy, which is also what you want when testing.
const LIVE_HOST = "the-watch-list.app";

// How long R2 gets to start answering before we use the backup.
const TIMEOUT_MS = 8000;

/** Drop-in for fetch("/x.json", opts): R2 first, then the site's own copy. */
export async function fetchData(path, opts, host = window.location.hostname) {
  if (host !== LIVE_HOST) return fetch(path, opts);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(DATA_ORIGIN + path, { ...opts, signal: ctl.signal });
    if (r.ok) return r;
  } catch {
    // Offline, blocked, rate-limited or too slow: the backup below.
  } finally {
    clearTimeout(timer);
  }
  return fetch(path, opts);
}
