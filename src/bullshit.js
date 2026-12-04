/*
 * LI Purity — Bullshit Score (content script).
 *
 * Puts a 0–100 "bullshit" score on each feed post. The post text is sent to
 * the background worker, which asks OpenAI (with the user's own key) and
 * caches the answer. Posts are scored only when they get near the viewport.
 * Off unless enabled with an API key in the extension options.
 */
(() => {
  "use strict";

  // Feed post containers: new UI first, then the older one.
  const POST_SELECTOR = [
    "[role='listitem'][componentkey^='update-card-focus']",
    "div.feed-shared-update-v2[data-urn]",
  ].join(",");
  const TEXT_CANDIDATES = "p, span[dir='ltr'], .update-components-text, .feed-shared-text";
  const MIN_TEXT = 60;

  const results = new Map();   // postKey -> { score, reason } | { error }
  const requested = new Set(); // postKeys already sent
  let enabled = false;

  function postKey(post) {
    const ck = post.getAttribute("componentkey");
    if (ck) return ck.replace(/^update-card-focus/, "");
    return post.getAttribute("data-urn") || null;
  }

  // Profile and company links hold names and headlines ("CTO at … | Speaker |
  // …"), never the post itself. A card made only of those — "Recommended for
  // you", "Add to your feed" — has no post text and gets no score.
  const PROFILE_LINKS = "a[href*='/in/'], a[href*='/company/'], a[href*='/school/'], a[href*='/showcase/']";

  // The post's own text: the longest text block that has no paragraphs inside
  // and isn't part of a profile link.
  function postText(post) {
    let best = "";
    for (const el of post.querySelectorAll(TEXT_CANDIDATES)) {
      if (el.querySelector("p") || el.closest(".lip-bs") || el.closest(PROFILE_LINKS)) continue;
      const t = el.innerText?.trim() || el.textContent.trim();
      if (t.length > best.length) best = t;
    }
    return best.length >= MIN_TEXT ? best : "";
  }

  // Colour follows the verdict: KEEP (0–30) green, SKIP (31–60) amber, HIDE (61–100) red.
  const VERDICT_STATE = { KEEP: "keep", SKIP: "skip", HIDE: "hide" };

  function render(post, key) {
    const r = results.get(key);
    let badge = post.querySelector(":scope > .lip-bs");
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "lip-bs";
      post.setAttribute("data-lip-bs-host", "");
      post.append(badge);
    }
    if (!r) {
      badge.dataset.state = "loading";
      badge.textContent = "…";
      badge.title = "Bullshit Score: rating this post…";
    } else if (r.error) {
      badge.dataset.state = "error";
      badge.textContent = "?";
      badge.title = `Bullshit Score unavailable: ${r.error}`;
    } else {
      badge.dataset.state = VERDICT_STATE[r.verdict] || "skip";
      badge.textContent = String(r.score);
      badge.title = [
        `Bullshit Score ${r.score}/100 · ${r.verdict}`,
        r.reason,
        r.takeaway ? `Takeaway: ${r.takeaway}` : "Takeaway: none",
      ].filter(Boolean).join("\n\n");
    }
  }

  async function score(post) {
    const key = postKey(post);
    if (!key || requested.has(key)) return;
    const text = postText(post);
    if (!text) return;
    requested.add(key);
    render(post, key);

    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: "lip:bs-score", key, text });
    } catch {
      res = { ok: false, error: "Extension was reloaded — refresh the page" };
    }
    results.set(key, res?.ok
      ? { score: res.score, verdict: res.verdict, reason: res.reason, takeaway: res.takeaway }
      : { error: res?.error || "unknown error" });
    // The post node may have been re-rendered meanwhile; update every copy.
    for (const p of document.querySelectorAll(POST_SELECTOR)) {
      if (postKey(p) === key) render(p, key);
    }
  }

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) {
        io.unobserve(e.target);
        score(e.target);
      }
    }
  }, { rootMargin: "600px 0px" });

  const observed = new WeakSet();

  function scan() {
    for (const post of document.querySelectorAll(POST_SELECTOR)) {
      if (post.closest("[data-lip-hidden], [data-lip-collapsed]")) continue;
      const key = postKey(post);
      if (!key) continue;
      // LinkedIn re-renders posts; put the badge back if it was dropped.
      if (requested.has(key)) {
        if (!post.querySelector(":scope > .lip-bs")) render(post, key);
      } else if (!observed.has(post)) {
        observed.add(post);
        io.observe(post);
      }
    }
  }

  let timer = 0;
  const mo = new MutationObserver(() => {
    if (!timer) timer = setTimeout(() => { timer = 0; scan(); }, 300);
  });

  async function start() {
    try {
      const s = await chrome.runtime.sendMessage({ type: "lip:bs-settings" });
      enabled = !!s?.enabled;
    } catch {
      enabled = false;
    }
    if (!enabled) return;
    scan();
    mo.observe(document.body, { childList: true, subtree: true });
  }

  start();
})();
