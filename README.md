<img src="icons/icon128.png" width="72" align="right" alt="">

# LI Purity

**Make LinkedIn browsing great again.** A small Chrome extension that strips ads and noise out of LinkedIn, and rates every post with a **Bullshit Score**.

[![CI](https://github.com/mejmo/LI-Purity/actions/workflows/ci.yml/badge.svg)](https://github.com/mejmo/LI-Purity/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/mejmo/LI-Purity?sort=semver)](https://github.com/mejmo/LI-Purity/releases/latest)
![Chrome](https://img.shields.io/badge/Chrome-extension-4285F4?logo=googlechrome&logoColor=white)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-16a34a)
![JavaScript](https://img.shields.io/badge/code-vanilla%20JS-F7DF1E?logo=javascript&logoColor=black)
![No tracking](https://img.shields.io/badge/tracking-none-0d9488)
![OpenAI](https://img.shields.io/badge/Bullshit%20Score-OpenAI-412991?logo=openai&logoColor=white)

![Before and after: promoted posts, sidebar ads, puzzles, the Premium upsell and sponsored messages are gone](docs/before-after.png)

## What it removes

- **Promoted posts** in the feed
- **Sidebar ads** and the **Today's puzzles** card
- The **Premium / Advertise on LinkedIn** upsell card
- **Sponsored messages**: hidden right away, then **permanently deleted** from your inbox on LinkedIn. InMail and normal conversations are never touched.

## 💩 Bullshit Score (optional)

<img src="docs/bullshit-score.png" width="620" alt="Two feed posts: a staged taxi-driver leadership story scored 84 in red with the reason, and a concrete latency write-up scored 9 in green">

Every feed post gets a 0–100 score in its top-right corner, rated by OpenAI for fake, performative and manipulative content: invented anecdotes, manufactured lessons, humblebrags, corporate theatre, engagement farming. Honest promotion, news, opinions and humour are left alone.

- 🟢 **0–50: keep**. Genuine, or at most mildly embellished.
- 🔴 **51–100: bullshit**. Performative, manufactured or manipulative.

Hover the score for a one-sentence reason.

**Turn it on:** click the extension icon → **💩 Bullshit Score settings**, tick the box, paste your own [OpenAI API key](https://platform.openai.com/api-keys) and click **Test key**. It uses `gpt-6-luna` (OpenAI's low-cost model) by default, scores only posts you scroll to, and caches every score, so each post is rated once. Your key stays in your browser; it is never part of this repository or the extension package.

## Stats

The toolbar badge shows how many ads were blocked in the current tab. Click the icon for totals: today, last 7 days, and all time.

<p>
  <img src="docs/popup-light.png" width="280" alt="Stats popup, light mode">
  &nbsp;
  <img src="docs/popup-dark.png" width="280" alt="Stats popup, dark mode">
</p>

## Install

1. Download `li-purity-<version>.zip` from the [latest release](https://github.com/mejmo/LI-Purity/releases/latest) and unzip it (or `git clone` this repository).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the folder.
4. Reload LinkedIn.

To update, pull or download the new version, then click the reload icon on the extension's card.

## Privacy

Everything runs locally in your browser and nothing is collected; stats are stored in Chrome's local extension storage.

The one exception is the optional Bullshit Score: when you turn it on, the text of the posts you scroll past is sent to OpenAI with your own API key, and nowhere else. The key stays in this browser.

## Development

```bash
npm install
npm test          # jsdom tests of the content script
npm run check     # manifest + syntax checks
```

**Releasing:** bump `version` in `manifest.json`, commit, then push a matching tag:

```bash
git tag v0.3.0 && git push origin v0.3.0
```

GitHub Actions tests it, builds `li-purity-<version>.zip` and attaches it to a GitHub release. If the `CWS_EXTENSION_ID` variable and the `CWS_CLIENT_ID` / `CWS_CLIENT_SECRET` / `CWS_REFRESH_TOKEN` secrets are set, it also uploads the ZIP to the Chrome Web Store and submits it for review.

## Debugging

In the LinkedIn tab's console run `localStorage.lipDebug = 1` and reload. Hidden feed items are then shown with a red outline instead of being removed.
