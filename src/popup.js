"use strict";

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n || 0).toLocaleString();

function dayKey(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function lastDays(n) {
  const days = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d);
  }
  return days;
}

function renderStats(stats) {
  const byDay = stats?.byDay || {};
  const days = lastDays(7);
  const counts = days.map((d) => byDay[dayKey(d)] || 0);

  $("total").textContent = fmt(stats?.total);
  $("since").textContent = stats?.since
    ? `since ${new Date(stats.since + "T00:00").toLocaleDateString()}`
    : "";
  $("today").textContent = fmt(counts[counts.length - 1]);
  $("week").textContent = fmt(counts.reduce((a, b) => a + b, 0));

  const max = Math.max(1, ...counts);
  const chart = $("chart");
  chart.replaceChildren(
    ...days.map((d, i) => {
      const day = document.createElement("div");
      day.className = "day";
      day.title = `${d.toLocaleDateString()}: ${counts[i]} blocked`;

      const wrap = document.createElement("div");
      wrap.className = "bar-wrap";
      const bar = document.createElement("div");
      bar.className = "bar" + (counts[i] ? "" : " zero");
      bar.style.height = `${(counts[i] / max) * 100}%`;
      wrap.append(bar);

      const label = document.createElement("div");
      label.className = "day-label";
      label.textContent = d.toLocaleDateString(undefined, { weekday: "narrow" });

      day.append(wrap, label);
      return day;
    })
  );
}

function renderDeleted(list = []) {
  $("deleted-count").textContent = list.length ? `(${fmt(list.length)})` : "";
  $("deleted-empty").hidden = list.length > 0;
  $("clear-deleted").hidden = list.length === 0;
  $("deleted-list").replaceChildren(
    ...list.map((m) => {
      const el = (tag, cls, text) => {
        const e = document.createElement(tag);
        e.className = cls;
        e.textContent = text;
        return e;
      };
      const top = el("div", "msg-top", "");
      top.append(
        el("span", "msg-sender", m.sender || "Unknown sender"),
        el("span", "msg-date", new Date(m.deletedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }))
      );
      const summary = document.createElement("summary");
      summary.append(top, el("div", "msg-snippet", m.snippet || ""));
      const details = document.createElement("details");
      details.append(summary);
      if (m.body) details.append(el("p", "msg-body", m.body));
      const li = document.createElement("li");
      li.title = "Deleted from your LinkedIn inbox";
      li.append(details);
      return li;
    })
  );
}

async function loadTabCount() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const res = await chrome.tabs.sendMessage(tab.id, { type: "lip:getTabCount" });
    $("tab").textContent = fmt(res?.tabCount);
  } catch {
    $("tab").textContent = "–"; // not a LinkedIn tab
  }
}

async function load() {
  const { stats, deletedMessages } = await chrome.storage.local.get(["stats", "deletedMessages"]);
  renderStats(stats);
  renderDeleted(deletedMessages);
}

$("options").addEventListener("click", () => chrome.runtime.openOptionsPage());

$("reset").addEventListener("click", async () => {
  if (!confirm("Reset all LI Purity stats?")) return;
  await chrome.runtime.sendMessage({ type: "lip:reset" });
  load();
});

$("clear-deleted").addEventListener("click", async () => {
  if (!confirm("Clear the list of deleted messages? (They are already deleted on LinkedIn.)")) return;
  await chrome.runtime.sendMessage({ type: "lip:clear-deleted" });
  load();
});

// Live update while the popup is open and the feed is scrolling.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.stats) {
    renderStats(changes.stats.newValue);
    loadTabCount();
  }
  if (area === "local" && changes.deletedMessages) renderDeleted(changes.deletedMessages.newValue);
});

load();
loadTabCount();
