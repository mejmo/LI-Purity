/*
 * LI Purity — Bullshit Score: OpenAI scoring, settings and cache.
 * Loaded by the background service worker (importScripts).
 *
 * Settings (chrome.storage.local "bsSettings"):
 *   { enabled: boolean, apiKey: string, model: string }
 * Cache (chrome.storage.local "bsCache"):
 *   { ["<promptVersion>:<postKey>"]: { score, verdict, reason, takeaway, t } }
 */
"use strict";

const BS_DEFAULT_MODEL = "gpt-6-luna";
const BS_CACHE_MAX = 2000;
const BS_MAX_PARALLEL = 3;
const BS_MAX_CHARS = 3000;
// Bump when the prompt or answer format changes: old cached scores are then
// ignored instead of mixing two scoring systems.
const BS_PROMPT_VERSION = "v2";

const BS_PROMPT = `You are a critical LinkedIn content filter. Your objective is to separate meaningful, intellectually valuable content from professional bullshit.
Evaluate each LinkedIn post for the following:

* Substance: Does it provide useful information, original insights, practical knowledge or meaningful experience?
* Authenticity: Does it communicate a genuine experience, or does it appear performative?
* Evidence: Are claims supported by facts, data, concrete examples or credible reasoning?
* Originality: Does it offer a fresh perspective, or does it recycle generic professional advice?
* Self-promotion: Is the primary purpose to demonstrate the author's importance, intelligence, success or moral superiority?
* Engagement bait: Does it manipulate emotions, manufacture controversy or artificially encourage comments?
* Corporate bullshit: Does it use buzzwords, management clichés or unnecessarily complicated language to communicate simple ideas?
* AI slop: Does it contain repetitive, formulaic, generic content without meaningful substance?
* Information density: How much useful information is communicated relative to the length of the post?

Assign a bullshit score from 0 to 100, where 0 represents genuinely valuable content and 100 represents complete bullshit.
Do not penalize legitimate personal achievements, emotional experiences, marketing, or AI-assisted writing if they provide genuine value.
Return:

* Bullshit score: 0–100
* Verdict: KEEP / SKIP / HIDE
* Main reason: One concise sentence
* Useful takeaway: Extract the actual value, if any.

Thresholds:

* 0–30: KEEP
* 31–60: SKIP
* 61–100: HIDE

Be skeptical, objective and demanding. Never confuse popularity, professional status or confident language with actual expertise.`;

const BS_SCHEMA = {
  type: "object",
  properties: {
    score: { type: "integer", description: "Bullshit score, 0 (genuinely valuable) to 100 (complete bullshit)" },
    verdict: { type: "string", enum: ["KEEP", "SKIP", "HIDE"] },
    reason: { type: "string", description: "Main reason, one concise sentence" },
    takeaway: { type: "string", description: "The actual useful value of the post, or an empty string if there is none" },
  },
  required: ["score", "verdict", "reason", "takeaway"],
  additionalProperties: false,
};

// The verdict always follows the score thresholds, so colour and number agree
// even if the model's own verdict drifts.
function bsVerdict(score) {
  if (score <= 30) return "KEEP";
  if (score <= 60) return "SKIP";
  return "HIDE";
}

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
  return {
    score,
    verdict: bsVerdict(score),
    reason: String(parsed.reason || "").slice(0, 300),
    takeaway: String(parsed.takeaway || "").slice(0, 400),
  };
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

async function bsScore(postKey, text) {
  const key = `${BS_PROMPT_VERSION}:${postKey}`;
  const cached = await bsCacheGet(key);
  if (cached) {
    const { t, ...result } = cached;
    return { ...result, cached: true };
  }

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
