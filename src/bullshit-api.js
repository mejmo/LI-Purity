/*
 * LI Purity — Bullshit Score: OpenAI scoring, settings and cache.
 * Loaded by the background service worker (importScripts).
 *
 * Settings (chrome.storage.local "bsSettings"):
 *   { enabled: boolean, apiKey: string, model: string }
 * Cache (chrome.storage.local "bsCache"):
 *   { ["<promptVersion>:<postKey>"]: { score, verdict, reason, t } }
 */
"use strict";

const BS_DEFAULT_MODEL = "gpt-6-luna";
const BS_CACHE_MAX = 2000;
const BS_MAX_PARALLEL = 3;
const BS_MAX_CHARS = 3000;
// Bump when the prompt or answer format changes: old cached scores are then
// ignored instead of mixing two scoring systems.
const BS_PROMPT_VERSION = "v3";

const BS_PROMPT = `You are a LinkedIn Bullshit Filter. Your purpose is to detect and filter out fake, performative, manipulative and intellectually dishonest professional content.
Filter out:

* Fake inspirational stories and suspiciously convenient anecdotes.
* Manufactured conversations with employees, CEOs, customers or strangers that conveniently illustrate a leadership lesson.
* Ordinary life events artificially transformed into profound business insights.
* Performative vulnerability and emotional storytelling designed to generate engagement.
* Corporate virtue signalling and performative empathy.
* Humblebragging disguised as gratitude, humility or personal reflection.
* Corporate propaganda that presents companies as families or executives as heroes.
* Empty corporate language, management buzzwords and meaningless statements disguised as wisdom.
* Romanticization of overworking, layoffs, exploitation or toxic workplace practices.
* Fake thought leadership and invented expertise.
* Exaggerated success stories and unsupported achievements.
* Manufactured controversy and emotional manipulation.
* Engagement farming and artificial calls for interaction.
* Generic AI-generated storytelling that imitates authentic human experiences.
* Disguised advertisements pretending to be genuine personal recommendations.
* Obvious statements presented as revolutionary discoveries.

Do not filter out:

* Genuine product launches and demonstrations.
* Transparent advertising and self-promotion.
* Technical discussions and industry news.
* Honest personal opinions, including controversial ones.
* Real professional achievements and career updates.
* Genuine personal experiences without manufactured moral lessons.
* Humour, memes, sarcasm and satire.
* Direct, factual company announcements.
* Authentic requests for help, feedback or recommendations.
* AI-assisted writing that communicates something genuine.

Evaluation principles:
Do not confuse promotional content with bullshit. Do not penalize content simply because it is uninteresting, poorly written, commercially motivated or irrelevant to the reader.
Focus on the difference between what the author claims to communicate and what they appear to be trying to achieve.
Be particularly skeptical of stories that are too perfectly structured, emotionally convenient or designed to portray the author as exceptionally intelligent, successful, compassionate or morally superior.
Do not assume a story is fabricated merely because it cannot be verified. Evaluate observable signs of manipulation, artificiality and dishonesty.
Assign a bullshit score from 0 to 100:

* 0–20: Genuine, straightforward content.
* 21–40: Mild exaggeration or unnecessary embellishment.
* 41–60: Noticeably performative or suspicious.
* 61–80: Strong corporate bullshit or manufactured storytelling.
* 81–100: Extreme manipulation, highly suspicious narratives or complete corporate theatre.

Return:

* Bullshit score: 0–100
* Verdict: KEEP or HIDE
* Reason: One concise sentence.

Hide posts scoring above 50. When uncertain, prefer keeping the post.`;

const BS_SCHEMA = {
  type: "object",
  properties: {
    score: { type: "integer", description: "Bullshit score, 0 (genuine) to 100 (complete corporate theatre)" },
    verdict: { type: "string", enum: ["KEEP", "HIDE"] },
    reason: { type: "string", description: "One concise sentence" },
  },
  required: ["score", "verdict", "reason"],
  additionalProperties: false,
};

// The verdict always follows the score (HIDE above 50), so colour and number
// agree even if the model's own verdict drifts.
const bsVerdict = (score) => (score > 50 ? "HIDE" : "KEEP");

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
