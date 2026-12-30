"""The shared page walk and CSV write (scraper_lib.walk_pages / write_listings),
and every dealer that uses them, driven through its real main().

What these protect: a page that fails late must not discard the pages already in
hand (B-79, B-83), and must not make merge.py think the unread watches sold.
"""
import csv
import importlib

import pytest

pytest.importorskip("curl_cffi")

import scraper_lib as sl  # noqa: E402

# name -> (attribute the scraper fetches through, page size)
DEALERS = {
    "menta": ("requests", 100),
    "greyandpatina": ("SESSION", 100),
    "lunaroyster": ("SESSION", 100),
    "maunderwatches": ("SESSION", 100),
    "classicheuer": ("SESSION", 100),
    "watchurbia": ("SESSION", 100),
    "watchcenter": ("SESSION", 50),
    "watchesofknightsbridge": ("cf_requests", 50),
    "awco": ("requests", 100),
    "amsterdamvintagewatches": ("requests", 100),
}


def item(n, in_stock=True):
    return {
        "id": n,
        "name": f"Rolex Submariner {n}",
        "permalink": f"https://dealer.test/product/watch-{n}/",
        "prices": {"price": "500000", "currency_minor_unit": 2, "currency_code": "EUR"},
        "images": [{"src": f"https://dealer.test/{n}.jpg"}],
        "categories": [], "attributes": [], "tags": [],
        "description": "A watch", "short_description": "", "is_in_stock": in_stock,
    }


class Resp:
    def __init__(self, payload, status=200):
        self.payload, self.status_code, self.text = payload, status, ""

    def json(self):
        if isinstance(self.payload, Exception):
            raise self.payload
        return self.payload


class FakeSite:
    """`bad` maps a page number to what it returns instead of its items."""

    def __init__(self, items, bad=None):
        self.items, self.bad, self.calls = items, bad or {}, []

    def get(self, url, params=None, **kw):
        if not params:
            return Resp("")  # a homepage warm-up, or a detail page
        size = params["per_page"]
        page = params["offset"] // size + 1 if "offset" in params else params["page"]
        self.calls.append(page)
        if page in self.bad:
            return self.bad[page]
        if params.get("category") in ("newwatches", "special-editions"):
            return Resp([])  # AWCo walks three categories; the stock is in the first
        return Resp(self.items[(page - 1) * size: page * size])


@pytest.fixture
def run(monkeypatch, tmp_path):
    """run(name, site, prior=[...]) -> the rows written, or None if nothing was."""
    monkeypatch.chdir(tmp_path)
    (tmp_path / "data").mkdir()
    monkeypatch.setattr(sl.time, "sleep", lambda *_: None)
    monkeypatch.setitem(sl.walk_pages.__kwdefaults__, "sleep", lambda *_: None)

    def _run(name, site, prior=()):
        mod = importlib.import_module(f"{name}_scraper")
        attr, _ = DEALERS[name]
        real = getattr(mod, attr)
        if attr == "SESSION":
            monkeypatch.setattr(mod, attr, site)
        else:
            monkeypatch.setattr(real, "get", site.get)
        if prior:
            with open(tmp_path / "data" / f"{name}.csv", "w", newline="") as f:
                w = csv.DictWriter(f, fieldnames=sl.LISTING_FIELDS)
                w.writeheader()
                w.writerows({"title": f"prior {u}", "url": u, "price": 1} for u in prior)
        mod.main()
        out = tmp_path / f"{name}_listings.csv"
        if not out.exists():
            return None
        with open(out, newline="") as f:
            return list(csv.DictReader(f))

    return _run


@pytest.mark.parametrize("name", DEALERS)
def test_a_clean_walk_writes_the_whole_catalog(run, name):
    size = DEALERS[name][1]
    rows = run(name, FakeSite([item(n) for n in range(size + 5)]))
    assert len(rows) == size + 5


@pytest.mark.parametrize("name", DEALERS)
@pytest.mark.parametrize("failure", [Resp(None, 502), Resp(ValueError("not JSON"))],
                         ids=["502", "2xx that is not JSON"])
def test_a_dropped_page_keeps_the_rest_and_carries_what_it_missed(run, name, failure):
    size = DEALERS[name][1]
    stock = [item(n) for n in range(size + 5)]
    unread = "https://dealer.test/product/unread/"
    site = FakeSite(stock, bad={2: failure})
    rows = run(name, site, prior=[unread])
    urls = [r["url"] for r in rows]
    assert len(rows) == size + 1, "page 1's watches plus the one it never reached"
    assert unread in urls
    assert site.calls.count(2) == 3, "three attempts before giving up on a page"


@pytest.mark.parametrize("name", DEALERS)
def test_a_dead_site_raises_and_writes_nothing(run, name, tmp_path):
    with pytest.raises(RuntimeError, match="page 1 failed"):
        run(name, FakeSite([], bad={1: Resp(None, 503)}), prior=["https://dealer.test/a/"])
    assert not (tmp_path / f"{name}_listings.csv").exists()


@pytest.mark.parametrize("name", DEALERS)
def test_an_empty_catalog_exits_non_zero(run, name, tmp_path):
    with pytest.raises(SystemExit) as e:
        run(name, FakeSite([]))
    assert e.value.code == 1
    assert not (tmp_path / f"{name}_listings.csv").exists()


def test_a_transient_failure_is_retried_through(run):
    site = FakeSite([item(n) for n in range(30)])
    real, tries = site.get, []

    def flaky(url, params=None, **kw):
        if params and not tries:
            tries.append(1)
            return Resp(None, 502)
        return real(url, params=params, **kw)
    site.get = flaky
    assert len(run("lunaroyster", site)) == 30


def test_a_severely_short_catalog_keeps_the_prior_file(run):
    prior = [f"https://dealer.test/old-{n}/" for n in range(33)]
    assert run("lunaroyster", FakeSite([item(n) for n in range(5)]), prior=prior) is None


def test_an_unremarkable_drop_is_written(run):
    prior = [f"https://dealer.test/old-{n}/" for n in range(33)]
    assert len(run("lunaroyster", FakeSite([item(n) for n in range(30)]), prior=prior)) == 30


def test_a_watch_the_walk_saw_as_sold_is_not_carried_over(run):
    stock = [item(0, in_stock=False)] + [item(n) for n in range(1, 105)]
    rows = run("lunaroyster", FakeSite(stock, bad={2: Resp(None, 502)}),
               prior=[item(0)["permalink"]])
    assert item(0)["permalink"] not in [r["url"] for r in rows]


def test_a_complete_walk_never_carries(run):
    rows = run("lunaroyster", FakeSite([item(n) for n in range(30)]),
               prior=["https://dealer.test/sold-since/"])
    assert "https://dealer.test/sold-since/" not in [r["url"] for r in rows]
