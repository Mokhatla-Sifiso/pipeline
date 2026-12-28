import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const SCRIPT = path.resolve("scripts/smoke.mjs");
const FILE = path.join(mkdtempSync(path.join(tmpdir(), "smoke-")), "live-site.json");
const COMMIT = "a".repeat(40);
const NAMES = "Strict-Transport-Security X-Content-Type-Options X-Frame-Options Referrer-Policy X-XSS-Protection X-DNS-Prefetch-Control Cross-Origin-Opener-Policy Cross-Origin-Resource-Policy Permissions-Policy Content-Security-Policy";
const GOOD = {
  site: "https://www.example.com",
  versionPath: "/version",
  gateAction: "/api/enter",
  earlyFont: "body",
  pages: [{ path: "/", gated: true }, { path: "/open", gated: false }],
};
let server;

before(async () => {
  server = createServer((request, response) => {
    const headers = Object.fromEntries(NAMES.split(" ").map((name) => [name, "x"]));
    headers.Link = "</f/body.ab.woff2>; rel=preload; as=font";
    response.writeHead(request.url === "/gone" ? 404 : 200, headers);
    if (request.url === "/version") response.end(JSON.stringify({ status: "ok", commit: COMMIT }));
    else response.end(request.url === "/" ? '<form action="/api/enter">' : "open");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
});
after(() => server.close());

function run(settings, commit = COMMIT) {
  writeFileSync(FILE, typeof settings === "string" ? settings : JSON.stringify(settings));
  const env = { ...process.env, SETTINGS_FILE: FILE, EXPECTED_COMMIT: commit };
  const address = `http://127.0.0.1:${server.address().port}`;
  const child = spawn(process.execPath, [SCRIPT, "--address", address], { env });
  let said = "";
  child.stdout.on("data", (text) => (said += text));
  child.stderr.on("data", (text) => (said += text));
  return new Promise((done) => child.on("close", (status) => done({ status, said })));
}

test("good settings pass, with the gate and the font read", async () => {
  const { status, said } = await run(GOOD);
  assert.equal(status, 0);
  assert.match(said, /12 of 12 checks passed/);
});

test("another font or another gate fails", async () => {
  assert.equal((await run({ ...GOOD, earlyFont: "other" })).status, 1);
  assert.equal((await run({ ...GOOD, gateAction: "/api/other" })).status, 1);
});

test("a site without a gate and an early font is read", async () => {
  const pages = [{ path: "/open", gated: false }];
  const { status, said } = await run({ ...GOOD, gateAction: null, earlyFont: null, pages });
  assert.equal(status, 0);
  assert.match(said, /6 of 6 checks passed/);
});

test("words on a page and a missing page are read", async () => {
  const pages = [{ path: "/open", gated: false, words: ["open", "pe"] }];
  const settings = { ...GOOD, earlyFont: null, pages, missingPath: "/gone" };
  const { status, said } = await run(settings);
  assert.equal(status, 0);
  assert.match(said, /OK \S+\/open the words "open"/);
  assert.match(said, /OK \S+\/gone status 404, answered 404/);
  assert.match(said, /9 of 9 checks passed/);
});

test("words that are not on the page fail", async () => {
  const pages = [{ path: "/open", gated: false, words: ["open", "shut"] }];
  const { status, said } = await run({ ...GOOD, earlyFont: null, pages });
  assert.equal(status, 1);
  assert.match(said, /FAILED \S+\/open the words "shut"/);
});

test("a missing page that answers fails", async () => {
  const { status, said } = await run({ ...GOOD, missingPath: "/open" });
  assert.equal(status, 1);
  assert.match(said, /FAILED \S+\/open status 404, answered 200/);
});

const worded = (words) => ({ pages: [{ path: "/", gated: true, words }] });
const REFUSED = [
  ["not JSON", "{", /missing or is not JSON/],
  ["site with a path", { site: "https://www.example.com/a" }, /site must be/],
  ["site without https", { site: "http://www.example.com" }, /site must be/],
  ["version path", { versionPath: "//other" }, /versionPath must be/],
  ["gate action", { gateAction: "/a(b)+" }, /gateAction must be/],
  ["font name", { earlyFont: "a.b" }, /earlyFont must be/],
  ["no pages", { pages: [] }, /pages must list/],
  ["page without gated", { pages: [{ path: "/" }] }, /pages must list/],
  ["page path", { pages: [{ path: "open", gated: false }] }, /pages must list/],
  ["gated page without a gate", { gateAction: null }, /a page is gated/],
  ["words not a list", worded("open"), /words must list/],
  ["no words", worded([]), /words must list/],
  ["too many words", worded(Array(21).fill("a")), /words must list/],
  ["empty word", worded([" "]), /words must list/],
  ["long word", worded(["a".repeat(201)]), /words must list/],
  ["word of two lines", worded(["a\nb"]), /words must list/],
  ["word that is no text", worded([1]), /words must list/],
  ["missing path", { missingPath: "gone" }, /missingPath must be/],
];

for (const [name, change, reason] of REFUSED) {
  test(`refused: ${name}`, async () => {
    const { status, said } = await run(typeof change === "string" ? change : { ...GOOD, ...change });
    assert.equal(status, 1);
    assert.match(said, /Refused to start/);
    assert.match(said, reason);
  });
}
