#!/usr/bin/env python3
"""
Amsterdam Watch Company (awco.nl) scraper — WooCommerce Store API, EUR.

AWCo is an Amsterdam dealer (vintage plus a handful of new watches and
special editions). The public Store API at /wp-json/wc/store/v1/products
needs no auth, but two quirks on their install shape this file:

  * The unfiltered catalog is ~2,700 products, nearly all of it the sold
    archive. We walk the three categories behind awco.nl/watches/ instead:
    vintage-watches (~330), newwatches and special-editions (~12 each).
    New pieces are kept on purpose: any vintage-only cutoff year would be
    arbitrary, and over-including beats a wrong filter (Mark, 2026-10-04).
    special-editions also holds AWCo-branded gifts (silk pocket squares),
    so anything filed under gifts or straps is dropped.
  * Their `stock_status` filter is broken: `stock_status=instock` reports
    MORE items than the unfiltered total and returns each product twice
    (a bad JOIN somewhere upstream). So we never use it — stock is
    checked client-side via `is_in_stock`, and rows are de-duplicated by
    product id (a product can also sit in more than one category).

Brand comes from the structured `pa_brand` attribute when present (AWCo
fills it consistently), falling back to a title match.

Run: python3 awco_scraper.py
Output: awco_listings.csv
"""
import html
import re
from collections import Counter

import requests

from scraper_lib import fetch_store_page, walk_pages, write_listings

BASE = "https://awco.nl"
API = f"{BASE}/wp-json/wc/store/v1/products"
CATEGORIES = ["vintage-watches", "newwatches", "special-editions"]
EXCLUDED_CATEGORIES = {"gifts", "straps"}
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                  "AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/120.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": f"{BASE}/",
}

SOURCE = "Amsterdam Watch Company"
OUTPUT = "awco_listings.csv"
PRIOR_CSV_PATH = "data/awco.csv"
# Truncation guard (CLAUDE.md "Resilience"): skip the write only when the
# result is BOTH under half the prior run AND under the absolute floor,
# so merge.py keeps prior state instead of false-flagging items as sold.

BRANDS = [
    "Rolex", "Omega", "Patek Philippe", "Tudor", "Breitling", "IWC",
    "Cartier", "Jaeger-LeCoultre", "Panerai", "Audemars Piguet",
    "Vacheron Constantin", "A. Lange", "Heuer", "Longines",
    "Universal Geneve", "Movado", "Zenith", "Breguet", "Blancpain",
    "Eberhard", "Girard-Perregaux", "Tissot", "Doxa", "Lemania",
    "Minerva", "Hamilton", "Chopard", "Piaget", "Corum", "Ulysse Nardin",
    "Squale", "Nomos", "Dornblüth", "Van der Klaauw", "Van der Gang",
    "Baume & Mercier", "Franck Muller", "F.P. Journe", "Seiko",
]


def detect_brand(title):
    lower = title.lower()
    for b in BRANDS:
        if b.lower() in lower:
            return b
    return "Other"


def attribute(item, name):
    """First term name of a product attribute (e.g. 'Brand'), or ''."""
    for attr in item.get("attributes") or []:
        if (attr.get("name") or "").lower() == name.lower():
            terms = attr.get("terms") or []
            if terms:
                return html.unescape(terms[0].get("name") or "").strip()
    return ""


def strip_html(text):
    if not text:
        return ""
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def get_category(category):
    print(f"Category: {category}")
    return walk_pages(lambda page: fetch_store_page(
        requests, API, {"per_page": 100, "page": page, "category": category},
        headers=HEADERS, timeout=30))


def get_all_listings():
    items, complete = [], True
    for category in CATEGORIES:
        batch, whole = get_category(category)
        items.extend(batch)
        complete = complete and whole
    return items, complete


def parse_item(item):
    title = strip_html(item.get("name", ""))
    prices = item.get("prices") or {}
    minor = int(prices.get("currency_minor_unit", 2) or 0)
    try:
        price = int(prices.get("price") or 0) // (10 ** minor)
    except (ValueError, TypeError):
        price = 0
    images = item.get("images") or []
    brand = attribute(item, "Brand") or detect_brand(title)
    return {
        "title": title,
        "brand": brand,
        "price": price,
        "url": item.get("permalink", ""),
        "img": images[0].get("src", "") if images else "",
        "description": strip_html(item.get("short_description") or item.get("description") or "")[:500],
        "source": SOURCE,
        "sold": not item.get("is_in_stock", True),
    }


def main():
    print(f"Fetching {SOURCE} inventory (WooCommerce Store API, categories={', '.join(CATEGORIES)})...")
    raw, complete = get_all_listings()
    print(f"\nTotal raw items: {len(raw)}")

    results = []
    seen = set()
    skipped = Counter()
    for item in raw:
        pid = item.get("id")
        if pid in seen:
            skipped["duplicate"] += 1
            continue
        seen.add(pid)
        cats = {c.get("slug") for c in item.get("categories") or []}
        if cats & EXCLUDED_CATEGORIES:
            skipped["gift/strap"] += 1
            continue
        parsed = parse_item(item)
        if parsed["sold"]:
            skipped["sold"] += 1
            continue
        if parsed["price"] <= 0:
            skipped["no price"] += 1
            continue
        results.append(parsed)
    if skipped:
        print("Skipped: " + ", ".join(f"{n} {k}" for k, n in skipped.items()))

    if not write_listings(
            OUTPUT, results, prior=PRIOR_CSV_PATH, complete=complete,
            seen_urls={it.get("permalink", "") for it in raw}):
        return

    prices = [r["price"] for r in results]
    print(f"\n✓ Saved {len(results)} listings to {OUTPUT} (EUR)")
    print(f"  Min: €{min(prices):,} | Max: €{max(prices):,} | Avg: €{sum(prices)//len(prices):,}")
    for b, c in Counter(r["brand"] for r in results).most_common():
        print(f"  {b}: {c}")


if __name__ == "__main__":
    main()
