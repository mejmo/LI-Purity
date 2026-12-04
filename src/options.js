"use strict";

const $ = (id) => document.getElementById(id);
const DEFAULT_MODEL = "gpt-6-luna";

function status(text, kind = "") {
  $("status").textContent = text;
  $("status").className = kind;
}

function current() {
  return {
    enabled: $("enabled").checked,
    apiKey: $("apiKey").value.trim(),
    model: $("model").value.trim() || DEFAULT_MODEL,
  };
}

async function load() {
  const { bsSettings = {} } = await chrome.storage.local.get("bsSettings");
  $("enabled").checked = !!bsSettings.enabled;
  $("apiKey").value = bsSettings.apiKey || "";
  $("model").value = bsSettings.model || DEFAULT_MODEL;
}

$("save").addEventListener("click", async () => {
  const s = current();
  if (s.enabled && !s.apiKey) {
    status("Add an API key to turn the score on.", "err");
    return;
  }
  await chrome.storage.local.set({ bsSettings: s });
  status(s.enabled ? "Saved. Reload LinkedIn to see the scores." : "Saved. Bullshit Score is off.", "ok");
});

$("test").addEventListener("click", async () => {
  status("Asking OpenAI…");
  const r = await chrome.runtime.sendMessage({ type: "lip:bs-test", settings: current() });
  if (r?.ok) status(`Works ✓ Sample post scored ${r.score}/100 (${r.verdict}): “${r.reason}”`, "ok");
  else status(r?.error || "Test failed", "err");
});

$("clear").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "lip:bs-clear-cache" });
  status("Score cache cleared.", "ok");
});

$("showKey").addEventListener("click", () => {
  const input = $("apiKey");
  const hidden = input.type === "password";
  input.type = hidden ? "text" : "password";
  $("showKey").textContent = hidden ? "Hide" : "Show";
});

load();
