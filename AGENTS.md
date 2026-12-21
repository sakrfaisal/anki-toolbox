# AGENTS.md

## Project Overview

**Anki Toolbox** is a client-side, privacy-first browser toolkit for Anki `.apkg` decks built with TypeScript, Vite 8, Web Workers, `ankipack`, `sql.js`, `fflate`, and `fzstd`.

All deck parsing, inspection, editing, diffing, and export happen locally inside the browser. Never transmit user deck data to any server.

## Active Routes

- `/` (`index.html`) — Hub overview
- `/anki-deck-editor/` (`anki-deck-editor/index.html`) — Deck editor
- `/anki-deck-inspector/` (`anki-deck-inspector/index.html`) — Package & missing-media inspector
- `/anki-apkg-to-csv/` (`anki-apkg-to-csv/index.html`) — APKG to CSV converter
- `/anki-deck-diff/` (`anki-deck-diff/index.html`) — Deck diff tool

## Key Commands

- **Install** (Node.js 22.18+): `npm ci`
- **Dev server**: `npm run dev`
- **Typecheck & build**: `npm run typecheck && npm run build`
- **Verification gates**:
  - `npm run verify:engine`
  - `npm run verify:fixtures`
  - `npm run verify:compat`
  - `npm run verify:browser`
  - `npm run verify:launch`
  - `npm run verify:all` (runs typecheck, build, and all verification scripts)
- **Headless Anki Python verification** (uses `.venv`, Anki `26.9.4`):
  - `.venv/bin/python scripts/generate_fixtures.py`
  - `.venv/bin/python scripts/verify_fixtures_contract.py`
  - `.venv/bin/python scripts/verify_anki_contract.py`

## Deployment & Hosting

- Hosted on **Cloudflare Workers Static Assets** configured in `wrangler.jsonc` (`name: "app"`, `assets.directory: "./dist"`).
- Canonical production origin: `https://app.ankitoolbox.workers.dev` (`DEFAULT_SITE_ORIGIN` in `vite.config.ts`).
- `CF_WEB_ANALYTICS_TOKEN` has a default in `vite.config.ts`; move it to environment-only before making the repository public.
- Never run `wrangler deploy` or `git push` automatically without explicit user approval.

## Git & Repository Hygiene

- Default branch: `main`
- GitHub remote: `sakrfaisal/anki-toolbox` (private)
- Keep root scratch plans and QA reports (`PLAN.md`, `QA_REPORT_*.md`, `completion_report.md`, `enhancement_plan.md`) untracked and out of commits unless explicitly requested.
- Local artifacts (`.DS_Store`, `.wrangler/`, `.venv`, `node_modules`, `dist`, `fixtures`, `.tmp-test`, `__pycache__`, `.playwright-cli`) are ignored via `.gitignore`.
