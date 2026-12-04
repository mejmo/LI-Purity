"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadPage, sleep } = require("./helpers");

// ---- content side: badges ---------------------------------------------------

// jsdom has no IntersectionObserver: report everything as visible at once.
function fakeIntersectionObserver(window) {
  window.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; }
    observe(el) { setTimeout(() => this.cb([{ isIntersecting: true, target: el }]), 0); }
    unobserve() {}
  };
}

const LONG = "Thrilled to announce that after 10 years of hustle I have learned that success is a journey. Agree?";
const FEED = `<main><div data-testid="mainFeed">
  <div role="listitem" componentkey="update-card-focusAAA"><p>Jane Doe</p><p>${LONG}</p></div>
  <div role="listitem" componentkey="update-card-focusBBB"><p>Recommended for you</p>
    <a href="https://www.linkedin.com/in/someone/"><p>Ralf Example</p><p>Problem-Solver @ Big Corp | Agentic Coding &amp; AI Enablement | Open-source founder | Speaker</p></a>
    <a href="https://www.linkedin.com/company/acme/"><p>Acme Corp — We build the future of cloud-native, AI-first, developer-centric platforms.</p></a></div>
  <div role="listitem" componentkey="update-card-focusCCC"><p>We measured p99 latency across 40 services and cut it by 31% by switching the connection pool.</p></div>
</div></main>`;

const badge = (document, key) =>
  document.querySelector(`[componentkey='update-card-focus${key}'] > .lip-bs`);

test("badges: scores posts with text, shows score and reason", async () => {
  const { document, sent } = loadPage(FEED, {
    script: "bullshit.js",
    beforeScript: fakeIntersectionObserver,
    respond: (m) => {
      if (m.type === "lip:bs-settings") return { enabled: true };
      if (m.type === "lip:bs-score") {
        return m.key === "AAA"
          ? { ok: true, score: 88, verdict: "HIDE", reason: "Hustle-flavoured nothing." }
          : { ok: true, score: 12, verdict: "KEEP", reason: "Actual numbers." };
      }
    },
  });
  await sleep(100);

  const asked = sent.filter((m) => m.type === "lip:bs-score");
  assert.deepEqual(asked.map((m) => m.key).sort(), ["AAA", "CCC"], "recommendation card (only profile headlines) is skipped");
  assert.equal(asked.find((m) => m.key === "AAA").text, LONG, "sends the post text, not the author line");

  assert.equal(badge(document, "AAA").textContent, "88", "just the number");
  assert.equal(badge(document, "AAA").dataset.state, "hide");
  assert.equal(badge(document, "AAA").title, "Bullshit Score 88/100 · HIDE\n\nHustle-flavoured nothing.");
  assert.equal(badge(document, "CCC").dataset.state, "keep");
  assert.equal(badge(document, "BBB"), null);
});

test("badges: shows the error and does nothing when disabled", async () => {
  const err = loadPage(FEED, {
    script: "bullshit.js",
    beforeScript: fakeIntersectionObserver,
    respond: (m) => (m.type === "lip:bs-settings" ? { enabled: true } : { ok: false, error: "OpenAI rejected the API key" }),
  });
  await sleep(100);
  assert.equal(badge(err.document, "AAA").textContent, "?");
  assert.match(badge(err.document, "AAA").title, /rejected the API key/);

  const off = loadPage(FEED, {
    script: "bullshit.js",
    beforeScript: fakeIntersectionObserver,
    respond: (m) => (m.type === "lip:bs-settings" ? { enabled: false } : undefined),
  });
  await sleep(100);
  assert.equal(off.document.querySelectorAll(".lip-bs").length, 0);
  assert.equal(off.sent.filter((m) => m.type === "lip:bs-score").length, 0);
});

test("badges: re-added after LinkedIn re-renders a post", async () => {
  const { document } = loadPage(FEED, {
    script: "bullshit.js",
    beforeScript: fakeIntersectionObserver,
    respond: (m) => (m.type === "lip:bs-settings" ? { enabled: true } : { ok: true, score: 51, verdict: "HIDE", reason: "Meh." }),
  });
  await sleep(100);
  const post = document.querySelector("[componentkey='update-card-focusAAA']");
  post.replaceWith(post.cloneNode(true)); // fresh node, badge copied…
  document.querySelector("[componentkey='update-card-focusAAA'] > .lip-bs").remove(); // …then dropped
  await sleep(500);
  assert.equal(badge(document, "AAA").textContent, "51");
  assert.equal(badge(document, "AAA").dataset.state, "hide", "above 50 is HIDE (red)");
});

// ---- background side: OpenAI call, cache, errors -----------------------------

function loadApi({ settings, fetchImpl }) {
  const store = { bsSettings: settings };
  const calls = [];
  const ctx = {
    console,
    chrome: {
      storage: {
        local: {
          get: async (k) => ({ [k]: store[k] && JSON.parse(JSON.stringify(store[k])) }),
          set: async (o) => Object.assign(store, o),
          remove: async (k) => { delete store[k]; },
        },
      },
    },
    fetch: async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body), auth: opts.headers.Authorization }); return fetchImpl(); },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "bullshit-api.js"), "utf8"), ctx);
  return { handle: (m) => ctx.bsHandleMessage(m), calls, store };
}

const call0Schema = (api) => api.calls[0].body.text.format.schema.required;

const okResponse = (obj) => ({
  ok: true,
  status: 200,
  json: async () => ({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(obj) }] }] }),
});

test("api: calls OpenAI once per post, then serves the cache", async () => {
  const api = loadApi({
    settings: { enabled: true, apiKey: "sk-test", model: "gpt-6-luna" },
    fetchImpl: () => okResponse({ score: 140, verdict: "KEEP", reason: "Peak fluff." }),
  });

  const first = await api.handle({ type: "lip:bs-score", key: "AAA", text: LONG });
  assert.equal(first.ok, true);
  assert.equal(first.score, 100, "clamped to 0–100");
  assert.equal(first.reason, "Peak fluff.");
  assert.equal(first.verdict, "HIDE", "verdict follows the score thresholds, not the model");
  assert.deepEqual(call0Schema(api), ["score", "verdict", "reason"]);

  const call = api.calls[0];
  assert.equal(call.url, "https://api.openai.com/v1/responses");
  assert.equal(call.auth, "Bearer sk-test");
  assert.equal(call.body.model, "gpt-6-luna");
  assert.equal(call.body.text.format.type, "json_schema");
  assert.equal(call.body.input[1].content, LONG);

  const again = await api.handle({ type: "lip:bs-score", key: "AAA", text: LONG });
  assert.equal(again.cached, true);
  assert.equal(again.verdict, "HIDE");
  assert.ok(api.store.bsCache["v3:AAA"], "cache key carries the prompt version");
  assert.equal(api.calls.length, 1);
});

test("api: verdict is HIDE only above 50", async () => {
  for (const [score, verdict] of [[0, "KEEP"], [50, "KEEP"], [51, "HIDE"], [100, "HIDE"]]) {
    const api = loadApi({
      settings: { enabled: true, apiKey: "sk-test" },
      fetchImpl: () => okResponse({ score, verdict: "KEEP", reason: "x" }),
    });
    assert.equal((await api.handle({ type: "lip:bs-score", key: "K", text: LONG })).verdict, verdict, `score ${score}`);
  }
});

test("api: clear errors for no key, off, and a bad key", async () => {
  const nokey = loadApi({ settings: { enabled: true, apiKey: "" }, fetchImpl: () => okResponse({}) });
  assert.equal((await nokey.handle({ type: "lip:bs-score", key: "X", text: LONG })).code, "nokey");
  assert.equal(nokey.calls.length, 0);

  const off = loadApi({ settings: { enabled: false, apiKey: "sk-test" }, fetchImpl: () => okResponse({}) });
  assert.equal((await off.handle({ type: "lip:bs-settings" })).enabled, false);

  const bad = loadApi({
    settings: { enabled: true, apiKey: "sk-bad" },
    fetchImpl: () => ({ ok: false, status: 401, json: async () => ({ error: { message: "Incorrect API key" } }) }),
  });
  const r = await bad.handle({ type: "lip:bs-score", key: "X", text: LONG });
  assert.equal(r.ok, false);
  assert.equal(r.code, "auth");
});
