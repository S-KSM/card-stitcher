# Changelog

All notable changes to Card Stitcher are recorded here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows [SemVer](https://semver.org).

## [Unreleased]

### Security
- OpenCV.js, onnxruntime-web and the enhancement model are served by the site itself instead of outside hosts. This also makes "Better quality" enhance work: the model could not be fetched from GitHub by a browser.
- Added a Content-Security-Policy and `X-Frame-Options: DENY`.
- Raised Vite to 6.4 (GHSA-p4f5-76q4-ffq7) and stopped exposing the dev server to the network.

### Changed
- An API key is now forgotten when the tab or app closes unless "Keep key on this device" is ticked. Keys saved earlier stay saved.
- The app reloads once after an update, outside the editor.

### Fixed
- "Better quality" enhance faded or erased handwriting and plain paper. It now uses its model to find the card in the photo, including on backgrounds where "Fast" finds no corners, and leaves everything on the card as photographed.
- Deleting a card or a page left pictures in browser storage. Leftovers from before are cleared at start-up.
- The enhance window restarted a failed enhance forever and never showed the error. It now stops, shows the error and offers "Try again".
- After a failed download, both on-device enhancers kept failing until the page was reloaded. The next try now downloads again.
- "Fast" and "Better quality" enhance failed under `npm run dev`, because Vite's dev server starts `?worker` imports as module workers and OpenCV needs a classic one. The built site was not affected.
- Opening or reloading a card's own address showed a browser error page when the browser had lost the app's saved files. The page is now fetched from the site again.
- Photos could not be added in Safari's private windows, and nothing said so. They now add; like anything in a private window, they are gone after it closes.
- A photo that cannot be added, because the browser's storage is full or it cannot open the file, now gets a message under the import box instead of nothing.
- The app was a blank page in a browser set to block this site's data. It now says that it needs that data and how to allow it.

## [0.2.0] — 2026-04-22

### Added
- **LLM image-edit enhance backend** (`src/lib/enhance/llm.ts`). Two new options behind the existing `EnhanceBackend` interface: `llm-gemini` (`gemini-2.5-flash-image`) and `llm-openai` (`gpt-image-1`). Uses the user's existing BYOK provider keys — no new storage, no new server. Anthropic is skipped per PRD §B.5 (vision-in only, no image output). Non-destructive: originals stay in IDB and the enhance toggle still works.
- **Bound-card viewer feel.** `PageFlip.tsx` + `index.css` rewritten: stacked page edges beneath the active page, spine shadow down the left gutter, two-sided flipping page (front = old image, back = cream card paper), moving curl-shadow sweep across the revealed page, softer 720ms ease, deeper drop-shadow.
- **LLM progress cues in `EnhancePreviewModal`.** Shimmer placeholder on the preview panel, pulsing Sparkles icon, indeterminate terracotta progress bar, stage text that cycles with elapsed seconds ("Uploading…" → "Model is enhancing… (Xs)" → "Still working…").
- **API key guidance in Settings.** "Get key ↗" link per provider (Anthropic Console, OpenAI platform, Google AI Studio), per-provider hint about the required tier/plan, and a red "Needs a [provider] API key above" callout on the two LLM enhance backends when the matching key is missing.
- **Fidelity warning banner** on the enhance preview when an LLM backend is active — AI editing may redraw small details.

### Fixed
- **Classical / ONNX enhance crashed in dev** with `Uncaught SyntaxError: Unexpected token 'export'` in `cv-worker.ts`. Vite's `worker.format: 'iife'` only applied at build, so the dev server shipped the raw TS file — including the trailing `export {}` — to a classic Web Worker that can't parse ESM. `cv-client.ts` now imports the worker via Vite's `?worker` suffix, routing it through the worker plugin in both dev and prod.

### Changed
- `EnhanceBackendId` widened to `'classical' | 'onnx' | 'llm-gemini' | 'llm-openai'`. `ENHANCE_BACKENDS` gains entries for the new backends; `isLlmBackend()` helper exported from `src/lib/enhance`.
- Enhance preview modal hides "Adjust corners manually" when an LLM backend is selected (the model owns geometry) and shows the full backend label instead of the previous two-value ternary.
- `PROVIDERS` entries now include a `keyUrl` field pointing to each vendor's API-key creation page.

## [0.1.0] — initial web PWA

- React + Vite PWA shipping the core flow: import 2–8 scanned card pages, arrange via drag-and-drop, edit metadata, view with page-flip animation, export to PDF / animated GIF / ZIP.
- Client-side only: cards and blobs persisted via `idb-keyval`; no backend.
- BYOK LLM autofill across Anthropic, OpenAI, and Google Gemini.
- Enhance pipeline: `classical` (OpenCV.js via CDN in a Web Worker) and `onnx` (silueta via onnxruntime-web, ~45 MB first-use model download, cached by the service worker).
- Cloudflare Pages deploy via `wrangler pages deploy`.
