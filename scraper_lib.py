"""
Opt-in helpers shared across per-source scrapers.

Per CLAUDE.md: the per-dealer scraper file model is intentional — each
site has its own quirks (Bulang collection-scoping, Falco's
nonstandard fields, etc.) and a one-driver-fits-all model has been
explicitly rejected. These helpers exist for the boilerplate that
genuinely IS identical across sources (retrying transient 5xx, etc.)
without coercing scrapers into a uniform shape.

Use directly; don't subclass.
"""
from __future__ import annotations

import csv
import datetime as _dt
import html
import re
import sys
import time

import requests


def fetch_json_with_retry(
    url: str,
    *,
    params: dict | None = None,
    headers: dict | None = None,
    timeout: int = 20,
    retries: int = 3,
    backoff_base: int = 2,
) -> dict | list:
    """
    GET a URL and return parsed JSON. Retries on 5xx responses and
    network errors with exponential backoff (`backoff_base ** attempt`
    seconds between attempts). 4xx responses raise immediately — those
    are permanent and retrying won't help.

    Reference call site that originally motivated this: Falco Watches'
    products.json pagination (PR #530 hotfix). Apply at high-blast-
    radius fetch sites — pagination loops, full-catalog endpoints —
    where a single transient failure would otherwise zero out the
    source's data for the run and mark every previously-tracked item
    as sold via merge.py's disappearance logic.
    """
    last_exc: Exception | None = None
    for attempt in range(retries + 1):
        try:
            r = requests.get(url, params=params, headers=headers, timeout=timeout)
            # 4xx (auth / not-found / rate-limit) is permanent — raise now
            # so we don't waste retries. 5xx falls through to retry path.
            if 400 <= r.status_code < 500:
                r.raise_for_status()
            r.raise_for_status()
            return r.json()
        except requests.HTTPError as e:
            last_exc = e
            status = e.response.status_code if e.response is not None else 0
            if status and status < 500:
                raise
            print(f"  retry {attempt + 1}/{retries} after HTTP {status} on {url}")
        except requests.RequestException as e:
            last_exc = e
            print(f"  retry {attempt + 1}/{retries} after network error on {url}: {e}")
        if attempt < retries:
            time.sleep(backoff_base ** attempt)
    raise last_exc  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Auction date-label parsing
# ---------------------------------------------------------------------------
# Five auction-calendar scrapers each grew their own MONTHS dict and their
# own parse_date_range(). That duplication is not harmless: the shapes
# overlap just enough to look interchangeable while differing in exactly
# the places that break. The bug that prompted this — "7 - 8 November
# 2026" parsed as a ONE-day sale, because the leading day carries no month
# of its own and a naive day+month scan sees only "8 November".
#
# This qualifies under the CLAUDE.md rule for scraper_lib: genuinely
# identical boilerplate, not a config-driven driver. Per-house quirks stay
# in the per-house files; only the date grammar is shared.
#
# The union of shapes actually observed across the houses:
#
#   Antiquorum     "May 9th -10th, 2026"   month-first, ordinals, comma
#                  "April 23, 2026"
#   Bonhams        "28 April - 5 May"      day-first, NO year, can wrap
#                  "18 - 28 May" / "20 May"     Dec->Jan
#   Sotheby's      "9 - 10 May 2026"       day-first with year
#   Monaco Legend  "25 - 26 April 2026"    day-first with year
#   Phillips       "7 - 8 November 2026"   day-first with year
#                  "4 September 12pm - 11 September 2pm CEST 2026"

MONTH_NAMES = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5,
    "june": 6, "july": 7, "august": 8, "september": 9, "october": 10,
    "november": 11, "december": 12,
    # Abbreviations — Bonhams and Marteau both emit them in places.
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "jun": 6, "jul": 7,
    "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
}

# Timezone tokens that appear mid-label and must not be mistaken for
# month names or stray numbers.
_TZ_RE = re.compile(
    r"\b(CEST|CET|BST|GMT|UTC|HKT|JST|SGT|EST|EDT|ET|PST|PDT|PT|CST|CDT)\b",
    re.IGNORECASE,
)
_TIME_RE = re.compile(r"\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b", re.IGNORECASE)
_ORDINAL_RE = re.compile(r"(\d{1,2})(?:st|nd|rd|th)\b", re.IGNORECASE)
_YEAR_RE = re.compile(r"\b((?:19|20)\d{2})\b")


def normalise_date_label(label: str) -> str:
    """Strip the noise every house wraps its dates in.

    Entities and exotic spaces are load-bearing here: Monaco Legend's
    real markup contains "25 &#8211;&#8288;\xa026\xa0April 2026" — an
    en-dash entity, a word-joiner, and two non-breaking spaces in one
    cell. Phillips embeds times and timezones mid-range.
    """
    t = html.unescape(label or "")
    for dash in ("‐", "‑", "‒", "–", "—", "―"):
        t = t.replace(dash, "-")
    t = t.replace("⁠", " ").replace("\xa0", " ").replace("​", " ")
    t = _TIME_RE.sub(" ", t)
    t = _TZ_RE.sub(" ", t)
    t = _ORDINAL_RE.sub(r"\1", t)
    t = t.replace(",", " ")
    return re.sub(r"\s+", " ", t).strip()


def parse_auction_date_range(label, fallback_year=None, today=None):
    """Parse an auction date label -> (start_iso, end_iso), or (None, None).

    `fallback_year` covers Bonhams, whose landing page prints no year at
    all. When a range crosses a month boundary backwards (e.g.
    "26 December - 8 January") the end is rolled into the next year.
    """
    t = normalise_date_label(label)
    if not t:
        return (None, None)

    ym = _YEAR_RE.search(t)
    if ym:
        year = int(ym.group(1))
        t = (t[: ym.start()] + " " + t[ym.end():]).strip()
    else:
        year = fallback_year or (today or _dt.date.today()).year

    def _month(word):
        return MONTH_NAMES.get(word.lower())

    def _build(y1, mo1, d1, y2, mo2, d2):
        try:
            return (_dt.date(y1, mo1, d1).isoformat(),
                    _dt.date(y2, mo2, d2).isoformat())
        except ValueError:
            return (None, None)

    # Shape 1: "D - D Month" — one month shared by both days. Must be
    # tried FIRST; the leading day has no month attached, so the generic
    # scan below would see only the second pair and collapse the range.
    m = re.match(r"^(\d{1,2})\s*-\s*(\d{1,2})\s+([A-Za-z]+)\b", t)
    if m and _month(m.group(3)):
        mo = _month(m.group(3))
        return _build(year, mo, int(m.group(1)), year, mo, int(m.group(2)))

    # Shape 2: "Month D - D" — Antiquorum's order, same idea mirrored.
    m = re.match(r"^([A-Za-z]+)\s+(\d{1,2})\s*-\s*(\d{1,2})\b", t)
    if m and _month(m.group(1)):
        mo = _month(m.group(1))
        return _build(year, mo, int(m.group(2)), year, mo, int(m.group(3)))

    # Shape 3: general scan for (day, month) pairs in either order. Covers
    # single days and cross-month ranges, including Phillips' labels that
    # repeat the month on both sides.
    pairs = []
    for pm in re.finditer(r"\b(\d{1,2})\s+([A-Za-z]+)\b|\b([A-Za-z]+)\s+(\d{1,2})\b", t):
        if pm.group(1):
            day, mo = int(pm.group(1)), _month(pm.group(2))
        else:
            day, mo = int(pm.group(4)), _month(pm.group(3))
        if mo:
            pairs.append((day, mo))
    if not pairs:
        return (None, None)

    d1, mo1 = pairs[0]
    d2, mo2 = pairs[-1]
    # A backwards month boundary means the range crosses into next year
    # (Bonhams' "26 December - 8 January").
    y2 = year if mo2 >= mo1 else year + 1
    return _build(year, mo1, d1, y2, mo2, d2)


# ---------------------------------------------------------------------------
# Paginated catalogs: the walk, and writing the CSV safely
# ---------------------------------------------------------------------------
# Ten WooCommerce dealers each carried their own copy of the same page loop,
# and the copies had drifted: a page that failed late in the walk threw away
# everything already fetched in some (B-79, B-83), and was tolerated in others.
#
# Still not a driver. A dealer's file owns its URL, headers, session, params,
# parsing and what it skips; it hands `walk_pages` a function that gets ONE
# page. Only the loop, the retries and the write are shared.

LISTING_FIELDS = ["title", "brand", "price", "url", "img", "description", "source", "sold"]

# Skip the write when a snapshot is BOTH under half the prior run AND under
# this many rows (CLAUDE.md "Resilience"): merge.py then keeps prior state.
MIN_HEALTHY_RATIO = 0.5
ABSOLUTE_FLOOR = 25


def walk_pages(fetch_page, *, per_page: int = 100, pause: float = 0.5,
               attempts: int = 3, sleep=time.sleep) -> tuple[list, bool]:
    """Collect every page of a catalog -> (items, complete).

    `fetch_page(page)` (1-based) returns that page's list, or raises. ANY
    exception is retried, including a 200 whose body isn't JSON, which is what
    Watches of Knightsbridge's origin timeouts look like (B-97).

    Page 1 failing raises: nothing was learned. A later page failing keeps
    what is in hand and returns complete=False, and `write_listings` then
    protects the rows that were never reached.
    """
    items: list = []
    page = 1
    while True:
        print(f"Fetching page {page}...")
        batch, last_err = None, None
        for attempt in range(attempts):
            try:
                batch = fetch_page(page)
                if not isinstance(batch, list):
                    raise ValueError(f"expected a list, got {type(batch).__name__}")
                break
            except Exception as e:  # curl_cffi and requests share no base class
                batch, last_err = None, e
                if attempt < attempts - 1:
                    sleep(2 ** attempt)
        if batch is None:
            if page == 1:
                raise RuntimeError(f"page 1 failed after {attempts} attempts: {last_err}")
            print(f"  ! page {page} failed after {attempts} attempts ({last_err}); "
                  f"keeping {len(items)} items already fetched")
            return items, False
        items.extend(batch)
        if batch:
            print(f"  Got {len(batch)} items (total so far: {len(items)})")
        if len(batch) < per_page:
            return items, True
        page += 1
        sleep(pause)


def fetch_store_page(session, api: str, params: dict, *, headers=None, timeout: int = 30, **kw) -> list:
    """One GET that must be a 200 with a JSON body. `session` is anything with
    a .get: a requests session or module, or curl_cffi's."""
    r = session.get(api, params=params, headers=headers, timeout=timeout, **kw)
    if r.status_code != 200:
        raise RuntimeError(f"HTTP {r.status_code}")
    return r.json()


def _prior_rows(path: str) -> list[dict]:
    try:
        with open(path, encoding="utf-8", newline="") as f:
            return list(csv.DictReader(f))
    except (OSError, csv.Error):
        return []


def write_listings(output: str, rows: list[dict], *, prior: str, complete: bool = True,
                   seen_urls=(), fields: list[str] | None = None) -> bool:
    """Write a dealer's CSV, or leave the last good one alone. True if written.

    - Nothing parsed: exits 1, so the scrape-health gate sees it.
    - Suspiciously few (see MIN_HEALTHY_RATIO): no write, returns False.
    - complete=False: rows from the prior CSV that this walk never reached are
      carried over, so an unread page isn't mistaken for watches that sold.
      `seen_urls` is every URL the walk DID see, including ones the dealer's
      file then skipped as sold, which must not be carried.
    """
    fields = fields or LISTING_FIELDS
    if not rows:
        print("✗ No live listings parsed — failing so the health gate sees it.")
        sys.exit(1)
    before = _prior_rows(prior)
    carried: list[dict] = []
    if not complete:
        reached = set(seen_urls) | {r.get("url") for r in rows}
        carried = [{k: r.get(k, "") for k in fields}
                   for r in before if r.get("url") and r["url"] not in reached]
    total = len(rows) + len(carried)
    if before and total < ABSOLUTE_FLOOR and total < len(before) * MIN_HEALTHY_RATIO:
        print(f"\n⚠ Aborting write: {total} listings is below {int(MIN_HEALTHY_RATIO * 100)}% of the "
              f"prior {len(before)} and under the {ABSOLUTE_FLOOR}-item floor. Likely truncated "
              f"upstream, so {prior} is kept.")
        return False
    if carried:
        print(f"  carrying {len(carried)} listings over from {prior} (pages this walk never reached)")
    with open(output, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows + carried)
    return True
