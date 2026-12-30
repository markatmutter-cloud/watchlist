import fs from "fs";
import path from "path";
import { fetchData, DATA_ORIGIN } from "./dataFetch";

const LIVE = "the-watch-list.app";
const real = global.fetch;
afterEach(() => { global.fetch = real; jest.useRealTimers(); });

test("the live site reads R2 and passes the options through", async () => {
  global.fetch = jest.fn(async () => ({ ok: true, from: "r2" }));
  const r = await fetchData("/auctions.json", { cache: "no-cache" }, LIVE);
  expect(r.from).toBe("r2");
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(global.fetch.mock.calls[0][0]).toBe(`${DATA_ORIGIN}/auctions.json`);
  expect(global.fetch.mock.calls[0][1].cache).toBe("no-cache");
});

test.each([
  ["an error status", async () => ({ ok: false, status: 429 })],
  ["a network failure", async () => { throw new TypeError("Failed to fetch"); }],
])("falls back to the site's own copy on %s", async (_, r2) => {
  global.fetch = jest.fn((url) => url.startsWith(DATA_ORIGIN) ? r2() : Promise.resolve({ ok: true, from: "site" }));
  expect((await fetchData("/auctions.json", undefined, LIVE)).from).toBe("site");
});

test("falls back when R2 never answers", async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn((url, o) => url.startsWith(DATA_ORIGIN)
    ? new Promise((_, no) => o.signal.addEventListener("abort", () => no(new Error("aborted"))))
    : Promise.resolve({ ok: true, from: "site" }));
  const p = fetchData("/auctions.json", undefined, LIVE);
  jest.advanceTimersByTime(8001);
  expect((await p).from).toBe("site");
});

test("previews and localhost never touch R2", async () => {
  global.fetch = jest.fn(async () => ({ ok: true }));
  await fetchData("/auctions.json", undefined, "watchlist-git-x.vercel.app");
  expect(global.fetch.mock.calls.map((c) => c[0])).toEqual(["/auctions.json"]);
});

// A plain fetch() of a data file would quietly show old data once deploys stop
// following every scrape.
test("no source file fetches a data file directly", () => {
  const bad = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    if (!/\.jsx?$/.test(e.name) || /\.test\./.test(e.name) || e.name === "dataFetch.js") return;
    if (/(?<![\w.])fetch\(\s*([A-Z_]+_URL|["'`]\/[^"'`]*\.json)/.test(fs.readFileSync(p, "utf8"))) bad.push(p);
  });
  walk(__dirname);
  expect(bad).toEqual([]);
});
