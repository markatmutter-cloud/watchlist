#!/usr/bin/env python3
"""
Maunder Watches scraper — WooCommerce Store API, GBP.

UK dealer running WooCommerce on the standard /wp-json/wc/store/v1
endpoint. ~146 products today; same pattern as Watchurbia / Menta /
Grey & Patina but scoped to the "all-preowned-watches" category at
the API level so retail/strap inventory doesn't leak in.

CI block (B-66, 2026-06-12): Maunder's bot-protection began serving a
one-run HTTP 202 anti-bot interstitial to the GitHub Actions IP, which
flapped the source red (it also hit watchesoflancashire/wok the same
runs — same shared-CDN symptom). Fix is the proven watchcenter/Bonhams
treatment: swap plain `requests` for `curl_cffi` with `impersonate=
"chrome"` so the TLS/JA3 fingerprint matches a real browser and the
challenge doesn't fire. With a real Chrome JA3 the full Chrome UA is
no longer suspicious, so the old short-UA 403 workaround is unneeded.

Run: python3 maunderwatches_scraper.py
Output: maunderwatches_listings.csv
"""
import re
import sys

try:
    from curl_cffi import requests as cc
except ImportError:
    sys.exit("curl-cffi not installed — `pip install -r requirements-auctions.txt`")

IMPERSONATE = "chrome"

from scraper_lib import fetch_store_page, walk_pages, write_listings

BASE = "https://www.maunderwatches.co.uk"
API = f"{BASE}/wp-json/wc/store/v1/products"
HEADERS = {
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": f"{BASE}/",
}
SESSION = cc.Session(impersonate=IMPERSONATE)
SESSION.headers.update(HEADERS)

BRANDS = [
    "Rolex", "Omega", "Patek Philippe", "Tudor", "Breitling", "IWC",
    "Cartier", "Jaeger-LeCoultre", "Panerai", "Audemars Piguet",
    "Vacheron Constantin", "A. Lange", "Tag Heuer", "Heuer",
    "Longines", "Universal Geneve", "Movado", "Zenith", "Breguet",
    "Blancpain", "Tissot", "Ebel", "Hamilton", "Seiko",
    "Grand Seiko", "Bulova", "Mido", "Oris", "Junghans", "Chopard",
    "Piaget", "Girard-Perregaux", "Eberhard",
]


def detect_brand(name, categories=None):
    lower = name.lower()
    for b in BRANDS:
        if b.lower() in lower:
            return b
    for cat in categories or []:
        cname = (cat.get("name") or "").lower()
        for b in BRANDS:
            if b.lower() in cname:
                return b
    return "Other"


def strip_html(text):
    if not text:
        return ""
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"&amp;", "&", text)
    text = re.sub(r"&nbsp;", " ", text)
    text = re.sub(r"&#[0-9]+;", "", text)
    return re.sub(r"\s+", " ", text).strip()


PER_PAGE = 100


def fetch_page(page):
    """Maunder's Store API ignores the standard `page` parameter (every
    `page=N` returns the same first window), so this pages by `offset`."""
    return fetch_store_page(SESSION, API, {
        "per_page": PER_PAGE, "offset": (page - 1) * PER_PAGE, "status": "publish"}, timeout=30)


def get_all_listings():
    return walk_pages(fetch_page, per_page=PER_PAGE)


def parse_item(item):
    prices = item.get("prices") or {}
    price_raw = prices.get("price", "0")
    minor = int(prices.get("currency_minor_unit", 2) or 0)
    try:
        price = int(price_raw) // (10 ** minor) if minor else int(price_raw)
    except (ValueError, TypeError):
        price = 0

    images = item.get("images") or []
    img = images[0].get("src", "") if images else ""

    return {
        "title": item.get("name", ""),
        "brand": detect_brand(item.get("name", ""), item.get("categories")),
        "price": price,
        "url": item.get("permalink", ""),
        "img": img,
        "description": strip_html(item.get("short_description") or item.get("description") or "")[:2000],
        "source": "Maunder Watches",
        "sold": not item.get("is_in_stock", True),
    }


def main():
    print("Fetching Maunder Watches inventory (WooCommerce Store API)...")
    raw, complete = get_all_listings()
    print(f"\nTotal raw items: {len(raw)}")

    results = [parse_item(it) for it in raw]
    results = [r for r in results if r["price"] > 0]
    skipped = len(raw) - len(results)
    if skipped:
        print(f"Skipped {skipped} items with no price")

    out_file = "maunderwatches_listings.csv"
    if not write_listings(
            out_file, results, prior="data/maunderwatches.csv", complete=complete,
            seen_urls={it.get("permalink", "") for it in raw}):
        return

    if results:
        prices = [r["price"] for r in results]
        print(f"\n✓ Saved {len(results)} listings to {out_file} (GBP)")
        print(f"  Min: £{min(prices):,} | Max: £{max(prices):,} | Avg: £{sum(prices)//len(prices):,}")
        from collections import Counter
        for b, c in Counter(r["brand"] for r in results).most_common():
            print(f"  {b}: {c}")


if __name__ == "__main__":
    main()
