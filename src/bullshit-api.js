/*
 * LI Purity — Bullshit Score: OpenAI scoring, settings and cache.
 * Loaded by the background service worker (importScripts).
 *
 * Settings (chrome.storage.local "bsSettings"):
 *   { enabled: boolean, apiKey: string, model: string }
 * Cache (chrome.storage.local "bsCache"):
 *   { [postKey]: { score, reason, t } }
 */
"use strict";

const BS_DEFAULT_MODEL = "gpt-6-luna";
const BS_CACHE_MAX = 2000;
const BS_MAX_PARALLEL = 3;
const BS_MAX_CHARS = 3000;

const BS_PROMPT = `You rate LinkedIn posts on a "bullshit" scale from 0 to 100.

High scores: empty buzzwords, vague "thought leadership", humblebragging,
engagement bait ("Agree?", "Comment YES"), invented inspirational stories,
one-line-per-sentence "broetry", self-promotion dressed up as insight,
generic AI-written fluff, obvious statements presented as wisdom.

Low scores: concrete, specific, honest and useful content — real data,
real experience with details, genuine questions, clear announcements.

0 = no bullshit at all, 100 = pure bullshit.
Give the score and one short, dry, witty reason (at most 15 words, English).`;

const BS_SCHEMA = {
  type: "object",
  properties: {
    score: { type: "integer", description: "0 (none) to 100 (pure bullshit)" },
    reason: { type: "string", description: "At most 15 words" },
  },
  required: ["score", "reason"],
  additionalProperties: false,
};

async function bsGetSettings() {
  const { bsSettings = {} } = await chrome.storage.local.get("bsSettings");
  return { enabled: false, apiKey: "", model: BS_DEFAULT_MODEL, ...bsSettings };
}

class BsError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

// Pulls the model's text out of a Responses API result.
function bsOutputText(data) {
  if (typeof data.output_text === "string") return data.output_text;
  for (const item of data.output || []) {
    for (const part of item.content || []) {
      if (part.type === "output_text" && typeof part.text === "string") return part.text;
    }
  }
  return null;
}

async function bsCallOpenAI(text, { apiKey, model }) {
  let res;
  try {
    res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        input: [
          { role: "system", content: BS_PROMPT },
          { role: "user", content: text.slice(0, BS_MAX_CHARS) },
        ],
        text: { format: { type: "json_schema", name: "bullshit_score", strict: true, schema: BS_SCHEMA } },
        store: false,
      }),
    });
  } catch {
    throw new BsError("Can't reach OpenAI", "network");
  }

  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json())?.error?.message || ""; } catch {}
    if (res.status === 401) throw new BsError("OpenAI rejected the API key", "auth");
    if (res.status === 429) throw new BsError(detail || "OpenAI rate limit or quota reached", "rate");
    throw new BsError(`OpenAI error ${res.status}${detail ? `: ${detail}` : ""}`, "api");
  }

  const out = bsOutputText(await res.json());
  let parsed;
  try { parsed = JSON.parse(out); } catch { throw new BsError("Unexpected answer from OpenAI", "parse"); }
  const score = Math.max(0, Math.min(100, Math.round(Number(parsed.score))));
  if (!Number.isFinite(score)) throw new BsError("Unexpected answer from OpenAI", "parse");
  return { score, reason: String(parsed.reason || "").slice(0, 160) };
}

// ---- cache ----------------------------------------------------------------

let bsCacheQueue = Promise.resolve();

async function bsCacheGet(key) {
  const { bsCache = {} } = await chrome.storage.local.get("bsCache");
  return bsCache[key] || null;
}

function bsCachePut(key, value) {
  bsCacheQueue = bsCacheQueue.then(async () => {
    const { bsCache = {} } = await chrome.storage.local.get("bsCache");
    bsCache[key] = { ...value, t: Date.now() };
    const keys = Object.keys(bsCache);
    if (keys.length > BS_CACHE_MAX) {
      keys.sort((a, b) => bsCache[a].t - bsCache[b].t)
        .slice(0, keys.length - BS_CACHE_MAX)
        .forEach((k) => delete bsCache[k]);
    }
    await chrome.storage.local.set({ bsCache });
  }).catch((e) => console.error("[LI Purity] bs cache", e));
  return bsCacheQueue;
}

// ---- request queue: dedupe + limited parallelism ---------------------------

const bsInFlight = new Map();
let bsActive = 0;
const bsWaiting = [];

function bsSlot() {
  if (bsActive < BS_MAX_PARALLEL) { bsActive++; return Promise.resolve(); }
  return new Promise((resolve) => bsWaiting.push(resolve));
}
function bsRelease() {
  const next = bsWaiting.shift();
  if (next) next(); else bsActive--;
}

async function bsScore(key, text) {
  const cached = await bsCacheGet(key);
  if (cached) return { score: cached.score, reason: cached.reason, cached: true };

  if (bsInFlight.has(key)) return bsInFlight.get(key);
  const job = (async () => {
    const settings = await bsGetSettings();
    if (!settings.enabled) throw new BsError("Bullshit Score is off", "disabled");
    if (!settings.apiKey) throw new BsError("Add your OpenAI API key in the extension options", "nokey");
    await bsSlot();
    try {
      const result = await bsCallOpenAI(text, settings);
      await bsCachePut(key, result);
      return result;
    } finally {
      bsRelease();
    }
  })();
  bsInFlight.set(key, job);
  try { return await job; } finally { bsInFlight.delete(key); }
}

// Message handlers, wired up in background.js. Each returns a plain object.
async function bsHandleMessage(msg) {
  try {
    switch (msg.type) {
      case "lip:bs-settings": {
        const s = await bsGetSettings();
        return { enabled: s.enabled && !!s.apiKey };
      }
      case "lip:bs-score":
        return { ok: true, ...(await bsScore(msg.key, msg.text)) };
      case "lip:bs-test": {
        const s = await bsGetSettings();
        const settings = { ...s, ...msg.settings };
        if (!settings.apiKey) throw new BsError("Enter an API key first", "nokey");
        const r = await bsCallOpenAI(
          "Thrilled and humbled to announce that I woke up today. Agree? 👇 #grateful #leadership",
          settings
        );
        return { ok: true, ...r };
      }
      case "lip:bs-clear-cache":
        bsCacheQueue = bsCacheQueue.then(() => chrome.storage.local.remove("bsCache"));
        await bsCacheQueue;
        return { ok: true };
    }
  } catch (e) {
    return { ok: false, error: e.message, code: e.code || "error" };
  }
  return null;
}
