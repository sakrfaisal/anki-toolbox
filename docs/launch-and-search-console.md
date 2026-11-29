# Cloudflare Workers Static Assets Deployment & Search Console Runbook

## 1. Static Assets Configuration

- **Worker Config:** `wrangler.jsonc` serves `./dist` with:
  - `"workers_dev": true`
  - `"assets.directory": "./dist"`
  - `"assets.html_handling": "auto-trailing-slash"`
  - `"assets.not_found_handling": "404-page"`
- **Pages Included in `./dist`:**
  - `/` (`index.html`) — Overview hub linking to both tools
  - `/anki-deck-editor/` (`anki-deck-editor/index.html`) — Client-side language-learner deck editor
  - `/anki-deck-inspector/` (`anki-deck-inspector/index.html`) — Client-side package & missing-media inspector
  - `/404.html` — Custom 404 page (`noindex`)
  - `/robots.txt`, `/sitemap.xml`, `/_headers`

## 2. Configuring Origin and Deploying to `workers.dev`

Local Wrangler credentials (`~/.wrangler` / `CLOUDFLARE_API_TOKEN`) are not pre-configured in this workspace. When ready to publish from your authenticated machine:

1. Authenticate Wrangler:
   ```sh
   npx wrangler login
   ```
2. Build with your actual assigned `workers.dev` origin so `<link rel="canonical">`, `og:url`, `robots.txt`, and `sitemap.xml` match the live subdomain exactly:
   ```sh
   SITE_ORIGIN="https://anki-toolbox.<your-subdomain>.workers.dev" npm run build
   ```
   (Optional: update `"name"` in `wrangler.jsonc` if you use a different Worker name.)
3. Verify crawlability & SEO tags locally before deploying:
   ```sh
   SITE_ORIGIN="https://anki-toolbox.<your-subdomain>.workers.dev" npm run verify:launch
   ```
4. Deploy to Cloudflare Workers Static Assets (`workers.dev`):
   ```sh
   npx wrangler deploy
   ```
5. Smoke-check the live `workers.dev` preview URL:
   - Confirm `HTTP 200` on `/`, `/anki-deck-editor/`, `/anki-deck-inspector/`, `/robots.txt`, and `/sitemap.xml`.
   - Confirm `HTTP 404` returns `/404.html` for an unknown path.
   - Verify `<link rel="canonical">` on each page matches its exact `https://...workers.dev/.../` URL.

---

## 3. Google Search Console Registration & Crawl Verification

After approving and deploying the live `workers.dev` URL:

1. Open **Google Search Console** -> **Add property** -> **URL prefix** -> enter `https://anki-toolbox.<your-subdomain>.workers.dev/`.
2. Verify ownership using the **HTML tag** or **HTML file** method in `public/` and re-deploy.
3. Submit the sitemap under **Indexing -> Sitemaps**:
   - Enter `sitemap.xml` -> **Submit**.
   - Confirm status shows **Success** with 3 discovered URLs (`/`, `/anki-deck-editor/`, `/anki-deck-inspector/`).
4. Run **URL Inspection -> Test Live URL** for:
   - `https://anki-toolbox.<your-subdomain>.workers.dev/`
   - `https://anki-toolbox.<your-subdomain>.workers.dev/anki-deck-editor/`
   - `https://anki-toolbox.<your-subdomain>.workers.dev/anki-deck-inspector/`
   Confirm **Page is indexable**, **Google-selected canonical** matches the declared canonical, and no mobile usability errors occur.

---

## 4. Post-Launch Measurement Plan (Before Pricing Tests)

Keep the product **100% free** at launch while measuring discovery and core editing reliability:

1. **Discovery (Google Search Console):**
   - Track weekly impressions, clicks, CTR, and indexed status for `/anki-deck-editor/` and `/anki-deck-inspector/` across language-learner search queries (`edit anki apkg online`, `inspect anki deck missing media`, `edit anki cloze browser`).
2. **Edit & Export Reliability (Short User Sessions):**
   - Run short moderated/unmoderated learner sessions (opening real `.anki21b`/`.anki21`/`.anki2` decks, searching, editing Basic & Cloze, reviewing diffs, and re-importing into Anki Desktop/Mobile).
   - Measure: time-to-first-open, edit completion rate, validation-error recovery rate, and round-trip re-import success rate.
3. **Feature Prioritization (Data-Driven Roadmap):**
   - Use Search Console demand + session friction logs to rank the next free/pro capabilities in order:
     1. **Bulk find-and-replace** across filtered notes
     2. **Duplicate note detection / removal**
     3. **Bulk reverse-card generation**
   - Defer pricing/monetization tests until free discovery and edit/export reliability gates pass consistently.
