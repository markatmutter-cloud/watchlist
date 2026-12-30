/** @jest-environment node */
import fs from "fs";
import path from "path";
import { DATA_ORIGIN } from "./dataFetch";

const file = path.resolve(__dirname, "../api/share.js");
const real = global.fetch;
let handler;

async function card(listing) {
  let html = "";
  const res = { setHeader() {}, status() { return res; }, send(h) { html = h; } };
  await handler({ query: { listing } }, res);
  return html;
}

beforeEach(() => { jest.resetModules(); handler = require("../api/share.js"); });
afterEach(() => { global.fetch = real; });

test("a watch in this deploy is found without calling R2", async () => {
  const known = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../public/listings.json"), "utf8")).find((l) => l.img && l.brand);
  global.fetch = jest.fn();
  expect(await card(known.id)).toContain("summary_large_image");
  expect(global.fetch).not.toHaveBeenCalled();
});

test("a watch newer than this deploy gets its card from R2", async () => {
  global.fetch = jest.fn(async (url) => ({ ok: true, json: async () => url.endsWith("/listings.json")
    ? [{ id: "brandnew0001", brand: "Heuer", ref: "2447", img: "https://x.test/a.jpg" }] : {} }));
  const html = await card("brandnew0001");
  expect(html).toContain("Heuer 2447 · Watchlist");
  expect(html).toContain("https://x.test/a.jpg");
});

test("R2 being down still gives a working link", async () => {
  global.fetch = jest.fn(async () => { throw new Error("down"); });
  expect(await card("nosuchwatch1")).toContain("listing=nosuchwatch1&amp;shared=1");
});

test("share.js and the app read the same address", () => {
  expect(fs.readFileSync(file, "utf8")).toContain(DATA_ORIGIN);
});
