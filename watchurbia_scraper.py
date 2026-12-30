#!/usr/bin/env python3
"""
Watchurbia scraper — WooCommerce Store API, EUR.

Watchurbia (German vintage dealer) runs WooCommerce and exposes the
public Store API at /wp-json/wc/store/v1/products — no auth needed,
returns full inventory with prices, availability, images, categories.
Same pattern as Menta and Grey & Patina.

Run: python3 watchurbia_scraper.py
Output: watchurbia_listings.csv
"""
import re

import requests

from scraper_lib import fetch_store_page, walk_pages, write_listings

BASE = "https://watchurbia.com"
API = f"{BASE}/wp-json/wc/store/v1/products"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                  "AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": f"{BASE}/",
}
SESSION = requests.Session()
SESSION.headers.update(HEADERS)

BRANDS = [
    "Rolex", "Omega", "Patek Philippe", "Tudor", "Breitling", "IWC",
    "Cartier", "Jaeger-LeCoultre", "Panerai", "Audemars Piguet",
    "Vacheron Constantin", "A. Lange", "Heuer", "Tag Heuer",
    "Longines", "Universal Geneve", "Movado", "Zenith", "Breguet",
    "Blancpain", "Eberhard", "Girard-Perregaux", "Tissot", "Doxa",
    "Lemania", "Minerva", "Enicar", "Ebel", "Hamilton", "Seiko",
    "Grand Seiko", "Bulova", "Mido", "Oris", "Junghans", "Chopard",
    "Piaget", "Aquastar", "Gallet",
]


def detect_brand(name, categories=None):
    """Detect brand from name first, then fall back to category names —
    Watchurbia tags products with the brand as a category (e.g. 'Heuer'),
    so categories are a strong signal when the title is ambiguous."""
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


def fetch_page(page):
    """Filter at the API level to "Watches in Stock", the slug behind Mark's
    source URL (/product-category/watches-in-stock/). Without it the API also
    returns the sold archive (~138 products against a handful live). Sold items
    are still tracked by merge.py's state when they drop out of the scrape."""
    return fetch_store_page(SESSION, API, {
        "per_page": 100, "page": page, "status": "publish", "category": "watches-in-stock"}, timeout=20)


def get_all_listings():
    return walk_pages(fetch_page, per_page=100)


def parse_item(item):
    # WooCommerce price string + currency_minor_unit (cents on EUR/USD,
    # whole units on JPY etc.) — same handling as Menta and G&P.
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
        "description": strip_html(item.get("short_description") or item.get("description") or "")[:500],
        "source": "Watchurbia",
        "sold": not item.get("is_in_stock", True),
    }


def main():
    print("Fetching Watchurbia inventory (WooCommerce Store API)...")
    raw, complete = get_all_listings()
    print(f"\nTotal raw items: {len(raw)}")

    results = [parse_item(it) for it in raw]
    # Drop $0 placeholders (no public price) — same hygiene as elsewhere.
    results = [r for r in results if r["price"] > 0]
    skipped = len(raw) - len(results)
    if skipped:
        print(f"Skipped {skipped} items with no price")

    out_file = "watchurbia_listings.csv"
    if not write_listings(
            out_file, results, prior="data/watchurbia.csv", complete=complete,
            seen_urls={it.get("permalink", "") for it in raw}):
        return

    if results:
        prices = [r["price"] for r in results]
        print(f"\n✓ Saved {len(results)} listings to {out_file} (EUR)")
        print(f"  Min: €{min(prices):,} | Max: €{max(prices):,} | Avg: €{sum(prices)//len(prices):,}")
        from collections import Counter
        for b, c in Counter(r["brand"] for r in results).most_common():
            print(f"  {b}: {c}")


if __name__ == "__main__":
    main()
