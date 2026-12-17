import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unzipSync, zipSync } from "fflate";
import { chromium, webkit } from "playwright";
import { zstdRawFrame } from "../src/engine/apkg-engine.ts";
import { PACKAGE_LIMITS } from "../src/engine/limits.ts";
import { decodeMediaEntries, encodeMediaEntries } from "../src/engine/protobuf.ts";
import { decompressZstdToBytes } from "../src/engine/zstd.ts";

const root = path.resolve(import.meta.dirname, "..");
const fixturesDir = path.join(root, "fixtures");
const screenshotDir = process.env.BROWSER_SCREENSHOT_DIR || null;
const PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function startPreviewServer() {
  const proc = spawn(
    process.execPath,
    [path.join(root, "node_modules/vite/bin/vite.js"), "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort", "--bypass-lock"],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] }
  );
  return proc;
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Preview server did not start at ${url} within ${timeoutMs}ms`);
}

function attachNetworkAndErrorGuards(page, allowedOrigin) {
  const state = {
    externalRequests: [],
    nonGetRequests: [],
    workerOrWasmRequests: [],
    pageErrors: [],
    consoleErrors: [],
  };

  page.on("request", (req) => {
    const url = req.url();
    if (url.startsWith("blob:") || url.startsWith("data:") || url.startsWith("about:")) {
      return;
    }
    const parsed = new URL(url);
    if (parsed.origin !== allowedOrigin) {
      state.externalRequests.push(`${req.method()} ${url}`);
    }
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      state.nonGetRequests.push(`${req.method()} ${url}`);
    }
    if (/apkg\.worker.*\.js$/i.test(parsed.pathname) || /\.wasm$/i.test(parsed.pathname)) {
      state.workerOrWasmRequests.push(parsed.pathname);
    }
  });

  page.on("pageerror", (err) => state.pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      state.consoleErrors.push(msg.text());
    }
  });

  return state;
}

async function saveShot(page, name) {
  if (!screenshotDir) return;
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name), fullPage: true });
}

async function testHubAndLazyLoading(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  for (const route of ["/", "/anki-deck-editor/", "/anki-deck-inspector/", "/anki-deck-diff/", "/anki-apkg-to-csv/"]) {
    guards.workerOrWasmRequests.length = 0;
    await page.goto(`${BASE_URL}${route}`, { waitUntil: "networkidle" });
    assert.equal(guards.workerOrWasmRequests.length, 0, `${route}: worker/wasm must not load before file selection`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `${route}: horizontal overflow on desktop`);
  }

  await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  // Interactive hero card flip check
  await page.click("#hero-card-flip");
  const isFlipped = await page.evaluate(() =>
    document.getElementById("hero-card-flip")?.classList.contains("is-flipped")
  );
  assert.equal(isFlipped, true, "Hero study card should flip on click");
  await saveShot(page, "hub-desktop.png");

  assert.deepEqual(guards.externalRequests, []);
  assert.deepEqual(guards.nonGetRequests, []);
  assert.deepEqual(guards.pageErrors, []);
  assert.deepEqual(guards.consoleErrors, []);
  await context.close();
}

async function testEditorDesktopAndKeyboard(browser, tmpDownloads) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  await page.goto(`${BASE_URL}/anki-deck-editor/`, { waitUntil: "networkidle" });
  assert.equal(guards.workerOrWasmRequests.length, 0, "Worker must be lazy before open");

  // Open m1-modern.apkg
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "m1-modern.apkg"));
  await page.waitForSelector("#editor-shell:not([hidden])");
  await page.waitForSelector("#note-list .note-list-btn");

  assert.ok(guards.workerOrWasmRequests.length >= 1, "Worker/WASM should load when file is selected");

  // Desktop side-by-side check
  const layout = await page.evaluate(() => {
    const listBox = document.querySelector(".note-list-panel").getBoundingClientRect();
    const edBox = document.querySelector(".note-editor-panel").getBoundingClientRect();
    return {
      listRight: listBox.right,
      listTop: listBox.top,
      edLeft: edBox.left,
      edTop: edBox.top,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  assert.equal(layout.overflow, false, "No horizontal overflow in desktop editor");
  assert.ok(layout.edLeft >= layout.listRight - 1, `Expected side-by-side desktop layout: edLeft=${layout.edLeft}, listRight=${layout.listRight}`);

  // Verify icon-only far-right theme menu (Dark Mode, Light Mode, Auto) without horizontal overflow
  const themeBtnCheck = await page.evaluate(() => {
    const nav = document.querySelector(".site-nav")?.getBoundingClientRect();
    const btn = document.getElementById("theme-toggle");
    const box = btn?.getBoundingClientRect();
    return {
      text: (btn?.textContent || "").trim(),
      toRightOfNav: Boolean(nav && box && box.left >= nav.right - 1),
    };
  });
  assert.equal(themeBtnCheck.text, "", "Theme toggle button must be icon-only with no visible text");
  assert.equal(themeBtnCheck.toRightOfNav, true, "Theme toggle must sit to the right of primary nav");

  await page.click("#theme-toggle");
  await page.waitForSelector("#theme-menu:popover-open");
  const menuOptions = await page.locator("#theme-menu .theme-option").allTextContents();
  assert.deepEqual(menuOptions.map((s) => s.trim()), ["Dark Mode", "Light Mode", "Auto"]);

  await page.click('#theme-menu [data-theme-choice="dark"]');
  assert.equal(
    await page.evaluate(() => document.querySelector('meta[name="color-scheme"]')?.getAttribute("content")),
    "dark"
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    false,
    "No horizontal overflow in dark mode"
  );

  await page.click("#theme-toggle");
  await page.click('#theme-menu [data-theme-choice="light"]');
  assert.equal(
    await page.evaluate(() => document.querySelector('meta[name="color-scheme"]')?.getAttribute("content")),
    "light"
  );

  await page.click("#theme-toggle");
  await page.click('#theme-menu [data-theme-choice="auto"]');
  assert.equal(
    await page.evaluate(() => document.querySelector('meta[name="color-scheme"]')?.getAttribute("content")),
    "light dark"
  );

  // Verify inline audio player loads local Blob audio for [sound:...] notes
  await page.fill("#search-input", "tag:m1-basic-media");
  await page.click("#search-submit-btn");
  await page.waitForSelector("#note-fields-container .audio-chip .audio-play-btn");
  await page.click("#note-fields-container .audio-chip .audio-play-btn");
  await page.waitForFunction(() => {
    const label = document.querySelector("#note-fields-container .audio-chip .audio-time")?.textContent || "";
    return label !== "Play" && label !== "Loading…";
  });

  // Search by tag and verify
  await page.fill("#search-input", "tag:m1-opt-rev-on");
  await page.click("#search-submit-btn");
  await page.waitForFunction(() => {
    const items = document.querySelectorAll("#note-list .note-list-btn");
    return (
      items.length === 1 &&
      (items[0].textContent || "").includes("m1-opt-rev-on") &&
      document.querySelectorAll("#note-fields-container .note-content").length === 1
    );
  });

  // Verify Add Reverse is locked read-only while Front/Back are editable
  const lockCheck = await page.evaluate(() => {
    const textareas = Array.from(document.querySelectorAll("#note-fields-container textarea"));
    const lockedPres = Array.from(document.querySelectorAll("#note-fields-container .note-content"));
    return {
      editableCount: textareas.length,
      lockedCount: lockedPres.length,
      allText: document.querySelector("#note-fields-container").textContent || "",
    };
  });
  assert.equal(lockCheck.editableCount, 2, "Optional reversed note should have 2 editable textareas (Front & Back)");
  assert.equal(lockCheck.lockedCount, 1, "Optional reversed note should have 1 locked Add Reverse field");
  assert.ok(lockCheck.allText.includes("locked"), "Expected explicit lock reason for Add Reverse");

  // Edit Back field & preserve draft across navigation
  const firstTextarea = page.locator("#note-fields-container textarea").nth(1);
  const origBack = await firstTextarea.inputValue();
  await firstTextarea.fill(`${origBack} [browser-edited]`);
  await page.waitForSelector("#deck-drafts-pill:not([hidden])");

  // Reset filters -> navigate to Cloze note via keyboard
  await page.click("#reset-filters-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length >= 10);

  // Focus first note in list and test ArrowDown + Enter
  const firstNoteBtn = page.locator("#note-list .note-list-btn").first();
  await firstNoteBtn.focus();
  await page.keyboard.press("ArrowDown");
  const focusedMatchesSecond = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll("#note-list .note-list-btn"));
    return document.activeElement === btns[1];
  });
  assert.equal(focusedMatchesSecond, true, "ArrowDown should move focus to second note");

  // Search invalid Cloze edit -> verify export button disabled
  await page.fill("#search-input", "tag:m1-cloze-standard");
  await page.click("#search-submit-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 1);
  const clozeField = page.locator("#note-fields-container textarea").first();
  const origCloze = await clozeField.inputValue();
  await clozeField.fill("{{c99::invalid cloze number}}");
  await page.waitForSelector("#deck-errors-pill:not([hidden])");
  assert.equal(await page.isDisabled("#export-batch-btn"), true, "Export must be disabled when validation error exists");

  // Undo note changes -> error clears & previous draft remains
  await page.click("#undo-note-btn");
  await page.waitForFunction(() => document.getElementById("deck-errors-pill").hidden === true);
  assert.equal(await clozeField.inputValue(), origCloze);
  assert.equal(await page.isDisabled("#export-batch-btn"), false, "Export should re-enable after undo");

  // Edit Cloze validly & verify inline word diff + review diffs modal
  await clozeField.fill(`${origCloze} [edited]`);
  await page.waitForFunction(() => {
    const btn = document.getElementById("review-diffs-btn");
    return btn && btn.textContent.includes("(2)");
  });
  await page.waitForSelector("#note-diff-list ins.diff-ins");
  const hasInlineIns = await page.locator("#note-diff-list ins.diff-ins").count();
  assert.ok(hasInlineIns >= 1, "Expected inline diff <ins> highlight in note diff preview");
  await saveShot(page, "editor-desktop.png");

  // Quick filter chips check (Cloze & Edited) after resetting search query
  await page.click("#reset-filters-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length >= 10);
  await page.click('.filter-chip[data-filter="cloze"]');
  await page.waitForFunction(() => {
    const btns = Array.from(document.querySelectorAll("#note-list .note-list-btn"));
    return btns.length === 10;
  });
  await page.click('.filter-chip[data-filter="edited"]');
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 2);
  await page.click('.filter-chip[data-filter="all"]');
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length >= 10);

  // Debounced live search check (typing without clicking Search)
  await page.fill("#search-input", "m1-opt-rev-on");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 1);
  await page.click("#reset-filters-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length >= 10);

  await page.click("#review-diffs-btn");
  await page.waitForSelector("#diff-dialog[open]");
  const diffCount = await page.locator("#diff-dialog-list .diff-review-item").count();
  assert.equal(diffCount, 2, "Expected 2 drafted diffs in Review diffs dialog");
  await saveShot(page, "editor-diff-dialog.png");

  // Download edited .apkg from dialog and verify clean post-export state
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#diff-dialog-export"),
  ]);
  const dlPath = path.join(tmpDownloads, download.suggestedFilename());
  await download.saveAs(dlPath);
  assert.ok(fs.statSync(dlPath).size > 1000, "Downloaded .apkg should be non-empty");
  await page.waitForFunction(() => {
    const title = document.getElementById("batch-status-title")?.textContent || "";
    const btn = document.getElementById("export-batch-btn")?.textContent || "";
    return title === "All edits exported" && btn === "Download .apkg";
  });

  // Clearing right after export (with no unexported changes) must close cleanly without replace-dialog
  await page.click("#clear-deck-btn");
  await page.waitForSelector("#editor-shell", { state: "hidden" });

  // Reopen m1-modern.apkg for Preview, Bulk Replace & dirty-guard checks
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "m1-modern.apkg"));
  await page.waitForSelector("#editor-shell:not([hidden])");
  await page.waitForSelector("#note-list .note-list-btn");

  // Stage 2: Safe Live Card Preview (Cloze AST hide/reveal + zero external requests)
  await page.fill("#search-input", "tag:m1-cloze-standard");
  await page.click("#search-submit-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 1);
  await page.click("#mode-preview-btn");
  await page.waitForSelector("#note-preview-container:not([hidden])");
  const previewHiddenText = await page.locator("#note-preview-container mark").first().textContent();
  assert.equal(previewHiddenText, "[...]", "Cloze preview should mask active deletion");
  await page.locator("#note-preview-container button.button-primary").click();
  const previewRevealBtnText = await page
    .locator("#note-preview-container button.button-primary")
    .textContent();
  assert.equal(previewRevealBtnText, "Hide answer", "Cloze reveal toggle must switch to Hide answer");
  await page.click("#mode-edit-btn");
  await page.waitForSelector("#note-fields-container:not([hidden])");
  await page.click("#reset-filters-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length >= 10);

  // Stage 2: Bulk Find & Replace modal (preview, apply, draft-aware search, undo bulk replace)
  await page.click("#open-bulk-replace-btn");
  await page.waitForSelector("#bulk-replace-dialog[open]");
  await page.fill("#bulk-find-input", "the ");
  await page.fill("#bulk-replace-input", "the stage2 ");
  await page.selectOption("#bulk-scope-select", "all");
  await page.click("#bulk-preview-btn");
  await page.waitForFunction(() => !(document.getElementById("bulk-apply-btn")?.hasAttribute("disabled")));
  await page.click("#bulk-apply-btn");
  await page.waitForSelector("#bulk-replace-dialog", { state: "hidden" });
  await page.waitForSelector("#undo-bulk-btn:not([hidden])");

  // Draft-aware search finds bulk-replaced token
  await page.fill("#search-input", "stage2");
  await page.click("#search-submit-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length >= 1);

  // Undo bulk replace restores drafts & search no longer matches stage2
  await page.click("#undo-bulk-btn");
  await page.waitForFunction(() => document.getElementById("undo-bulk-btn")?.hidden === true);
  await page.waitForSelector("#empty-search-msg:not([hidden])");
  await page.click("#reset-filters-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length >= 10);

  // Make an unexported edit to test replace-deck confirmation dialog
  const firstDirtyTa = page.locator("#note-fields-container textarea").first();
  await firstDirtyTa.fill(`${await firstDirtyTa.inputValue()} [dirty-guard-test]`);
  await page.waitForSelector("#deck-drafts-pill:not([hidden])");

  // Test replace-deck confirmation dialog when unsaved drafts exist
  await page.click("#clear-deck-btn");
  await page.waitForSelector("#replace-dialog[open]");
  await page.click("#replace-keep-btn");
  await page.waitForSelector("#replace-dialog", { state: "hidden" });
  assert.equal(await page.isHidden("#editor-shell"), false, "Keeping drafts must keep editor open");

  // Confirm discard
  await page.click("#clear-deck-btn");
  await page.waitForSelector("#replace-dialog[open]");
  await page.click("#replace-confirm-btn");
  await page.waitForSelector("#editor-shell", { state: "hidden" });

  // Phase 3 Editor checks: RTL dir="auto", Tag Editor, Bulk Tags, IndexedDB draft recovery, Pair Handoff to Diff
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "m1-modern.apkg"));
  await page.waitForSelector("#editor-shell:not([hidden])");
  await page.waitForSelector("#note-fields-container textarea");
  const allAutoDir = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#note-fields-container textarea")).every(
      (ta) => ta.getAttribute("dir") === "auto"
    )
  );
  assert.equal(allAutoDir, true, "All field textareas must set dir='auto'");

  await page.fill("#note-tag-input", "browser-tag-test");
  await page.click("#note-tag-add-btn");
  await page.waitForFunction(() =>
    document.getElementById("note-tags-list")?.textContent?.includes("browser-tag-test")
  );

  await page.click("#open-bulk-tags-btn");
  await page.waitForSelector("#bulk-tags-dialog[open]");
  await page.selectOption("#bulk-tag-action", "add");
  await page.fill("#bulk-tag-input", "bulk-browser-tag");
  await page.click("#bulk-tags-preview-btn");
  await page.waitForFunction(() => !(document.getElementById("bulk-tags-apply-btn")?.hasAttribute("disabled")));
  await page.click("#bulk-tags-apply-btn");
  await page.waitForSelector("#bulk-tags-dialog", { state: "hidden" });

  // Wait for debounced IndexedDB auto-save, reload, reopen same deck, and restore drafts
  await page.waitForTimeout(950);
  await page.reload({ waitUntil: "networkidle" });
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "m1-modern.apkg"));
  await page.waitForSelector("#draft-recovery-banner:not([hidden])");
  await page.click("#restore-drafts-btn");
  await page.waitForSelector("#draft-recovery-banner", { state: "hidden" });
  await page.waitForFunction(() => {
    const title = document.getElementById("batch-status-title")?.textContent || "";
    return title !== "" && title !== "No unsaved edits";
  });

  let dialogTriggered = false;
  page.on("dialog", (dlg) => {
    dialogTriggered = true;
    void dlg.dismiss();
  });

  // Hand off edited deck pair directly to Deck Diff (must not trigger beforeunload prompt)
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/anki-deck-diff/"),
    page.click("#editor-compare-diff-btn"),
  ]);
  assert.equal(dialogTriggered, false, "Compare in Diff must not trigger beforeunload prompt");
  await page.waitForSelector("#diff-results-shell:not([hidden])");
  await page.waitForFunction(() => {
    const tagsText = document.getElementById("diff-stat-tags")?.textContent || "";
    const cards = document.querySelectorAll("#diff-entries-list .diff-entry-card").length;
    return /\d+\s+tag-only update/.test(tagsText) && !tagsText.startsWith("0 ") && cards >= 1;
  });

  // Short laptop viewport (1265x689) Editor batch-bar occlusion + Preview image rendering check
  await page.setViewportSize({ width: 1265, height: 689 });
  await page.goto(`${BASE_URL}/anki-deck-editor/`, { waitUntil: "networkidle" });
  await page.click("#try-sample-btn");
  await page.waitForSelector("#editor-shell:not([hidden])");
  await page.waitForSelector('#note-list .note-list-btn');
  await page.click('.filter-chip[data-filter="cloze"]');
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 1);
  await page.click("#reset-filters-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 8);
  await page.locator("#note-list .note-list-btn").first().click();

  // Verify Note 1 preview renders packaged blob image and Note 8 renders explicit missing-image badge
  await page.click("#mode-preview-btn");
  await page.waitForSelector("#note-preview-container img.preview-img");
  const previewImgInfo = await page.evaluate(() => {
    const img = document.querySelector("#note-preview-container img.preview-img");
    return img ? { src: img.getAttribute("src") || "", complete: img.complete, w: img.naturalWidth } : null;
  });
  assert.ok(
    previewImgInfo && previewImgInfo.src.startsWith("blob:") && previewImgInfo.w > 0,
    `Expected blob image preview with naturalWidth > 0, got ${JSON.stringify(previewImgInfo)}`
  );

  await page.fill("#search-input", "front:傘");
  await page.click("#search-submit-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 1);
  await page.waitForSelector("#note-preview-container .preview-missing-media");
  await page.click("#mode-edit-btn");

  assert.deepEqual(guards.externalRequests, []);
  assert.deepEqual(guards.nonGetRequests, []);
  assert.deepEqual(guards.pageErrors, []);
  assert.deepEqual(guards.consoleErrors, []);
  await context.close();
}

async function testEditorMobileTouch(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  await page.goto(`${BASE_URL}/anki-deck-editor/`, { waitUntil: "networkidle" });

  // Open mobile popover menu via tap
  await page.tap(".menu-button");
  const menuOpen = await page.evaluate(() => document.getElementById("site-menu").matches(":popover-open"));
  assert.equal(menuOpen, true, "Mobile menu popover should open on tap");
  await page.keyboard.press("Escape");

  // Open m1-legacy-anki2.apkg
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "m1-legacy-anki2.apkg"));
  await page.waitForSelector("#editor-shell:not([hidden])");
  await page.waitForSelector("#note-list .note-list-btn");

  const mobileLayout = await page.evaluate(() => {
    const listBox = document.querySelector(".note-list-panel").getBoundingClientRect();
    const edBox = document.querySelector(".note-editor-panel").getBoundingClientRect();
    const exportBtnBox = document.getElementById("export-batch-btn").getBoundingClientRect();
    return {
      listBottom: listBox.bottom,
      edTop: edBox.top,
      exportBtnHeight: exportBtnBox.height,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  assert.equal(mobileLayout.overflow, false, "No horizontal overflow on 390px mobile editor");
  assert.ok(
    mobileLayout.edTop >= mobileLayout.listBottom - 2,
    `Expected stacked mobile layout: edTop=${mobileLayout.edTop}, listBottom=${mobileLayout.listBottom}`
  );
  assert.ok(mobileLayout.exportBtnHeight >= 44, `Expected >=44px touch target, got ${mobileLayout.exportBtnHeight}`);
  await saveShot(page, "editor-mobile.png");

  assert.deepEqual(guards.externalRequests, []);
  assert.deepEqual(guards.nonGetRequests, []);
  assert.deepEqual(guards.pageErrors, []);
  assert.deepEqual(guards.consoleErrors, []);
  await context.close();
}

async function testInspectorDesktopAndCorrupt(browser, tmpDownloads) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  await page.goto(`${BASE_URL}/anki-deck-inspector/`, { waitUntil: "networkidle" });
  assert.equal(guards.workerOrWasmRequests.length, 0, "Inspector worker must be lazy");

  // Inspect m1-modern.apkg (contains missing media references)
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "m1-modern.apkg"));
  await page.waitForSelector("#inspector-shell:not([hidden])");

  const summary = await page.evaluate(() => {
    const handoffBtn = document.querySelector(".table-handoff-link");
    const handoffStyle = handoffBtn ? getComputedStyle(handoffBtn) : null;
    return {
      format: document.getElementById("stat-format").textContent,
      techDetails: document.getElementById("inspector-tech-details")?.textContent || "",
      decksCount: document.querySelectorAll("#decks-table-body tr").length,
      notetypesCount: document.querySelectorAll("#notetypes-table-body tr").length,
      missingBadge: document.getElementById("missing-media-badge").textContent,
      missingItems: Array.from(document.querySelectorAll("#missing-media-list li")).map((li) => li.textContent),
      cardStateSegs: document.querySelectorAll("#card-states-bar .state-seg").length,
      unusedBadge: document.getElementById("unused-media-badge")?.textContent || "",
      duplicatesBadge: document.getElementById("duplicates-badge")?.textContent || "",
      hasAuditMdBtn: Boolean(document.getElementById("download-audit-md-btn")),
      hasAuditJsonBtn: Boolean(document.getElementById("download-audit-json-btn")),
      handoffBg: handoffStyle?.backgroundColor || "",
      handoffBorderTop: handoffStyle?.borderTopStyle || "",
    };
  });
  assert.ok(summary.format.includes("Supported modern deck"));
  assert.ok(summary.techDetails.includes("anki21b"));
  assert.ok(summary.techDetails.includes("Schema 18"));
  assert.ok(summary.decksCount >= 1);
  assert.ok(summary.notetypesCount >= 4);
  assert.ok(summary.missingItems.length >= 1, "Expected missing media filenames from m1-modern.apkg");
  assert.ok(summary.cardStateSegs >= 1, "Expected card states bar segments");
  assert.ok(summary.unusedBadge.length > 0, "Expected unused media audit badge");
  assert.ok(summary.duplicatesBadge.length > 0, "Expected duplicates audit badge");
  assert.equal(summary.hasAuditMdBtn, true);
  assert.equal(summary.hasAuditJsonBtn, true);
  assert.equal(summary.handoffBg, "rgba(0, 0, 0, 0)", "Table handoff link must have transparent background");
  assert.equal(summary.handoffBorderTop, "none", "Table handoff link must have no button border");
  await saveShot(page, "inspector-desktop.png");

  const [auditMdDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#download-audit-md-btn"),
  ]);
  const auditMdPath = path.join(tmpDownloads, auditMdDownload.suggestedFilename());
  await auditMdDownload.saveAs(auditMdPath);
  const auditMdText = fs.readFileSync(auditMdPath, "utf8");
  assert.ok(auditMdText.includes("# Anki Deck Audit Report:"));

  assert.equal(await page.locator("#inspector-open-diff-link").count(), 1);

  // Inspect package with unused media -> filter & prune unused media download
  {
    const origModern = new Uint8Array(fs.readFileSync(path.join(fixturesDir, "modern-fsrs.apkg")));
    const entries = unzipSync(origModern);
    const idxBytes = decompressZstdToBytes(entries.media, PACKAGE_LIMITS.maxMediaIndexBytes, "media");
    const mediaList = decodeMediaEntries(idxBytes);
    for (let k = 0; k < 5; k++) {
      const payload = new TextEncoder().encode(`orphan-ui-unused-media-payload-${k}`);
      const nextIdx = String(mediaList.length);
      mediaList.push({ name: `orphan-ui-${k}.bin`, size: payload.byteLength });
      entries[nextIdx] = zstdRawFrame(payload);
    }
    entries.media = zstdRawFrame(encodeMediaEntries(mediaList));
    const bloatedBytes = zipSync(entries);
    const bloatedPath = path.join(tmpDownloads, "bloated-inspector-test.apkg");
    fs.writeFileSync(bloatedPath, bloatedBytes);

    await page.setInputFiles("#apkg-file", bloatedPath);
    await page.waitForSelector("#unused-media-filter-wrap:not([hidden])");
    await page.waitForSelector("#prune-unused-media-btn:not([hidden])");
    await page.fill("#unused-media-filter", "orphan-ui-3");
    await page.waitForFunction(() => {
      const items = Array.from(document.querySelectorAll("#unused-media-list li")).map((li) => li.textContent || "");
      return items.length === 1 && items[0].includes("orphan-ui-3.bin");
    });
    const [prunedDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#prune-unused-media-btn"),
    ]);
    const prunedPath = path.join(tmpDownloads, prunedDownload.suggestedFilename());
    await prunedDownload.saveAs(prunedPath);
    const prunedSize = fs.statSync(prunedPath).size;
    assert.ok(prunedSize > 0 && prunedSize < bloatedBytes.byteLength, "Expected smaller pruned .apkg download");
  }

  // Inspect corrupt package -> actionable guidance + collapsible technical error code
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "corrupt-not-zip.apkg"));
  await page.waitForSelector("#error-card:not([hidden])");
  const errTitle = await page.textContent("#error-card-title");
  const errSafety = await page.textContent("#error-card .error-safety-callout");
  const errStepsCount = await page.locator("#error-card .error-steps-list li").count();
  const errCode = await page.textContent("#error-code-badge");
  const errMsg = await page.textContent("#error-card-message");
  assert.ok(errTitle?.includes("Could not open"), `Expected plain-language error title, got ${errTitle}`);
  assert.ok(errSafety?.toLowerCase().includes("safe"), `Expected safety callout, got ${errSafety}`);
  assert.ok(errStepsCount >= 2, `Expected at least 2 recovery steps, got ${errStepsCount}`);
  assert.equal(errCode, "NOT_A_ZIP");
  assert.ok(errMsg && errMsg.length > 10);

  assert.deepEqual(guards.externalRequests, []);
  assert.deepEqual(guards.nonGetRequests, []);
  assert.deepEqual(guards.pageErrors, []);
  assert.deepEqual(guards.consoleErrors, []);
  await context.close();
}

async function testPhase1SampleAndHubHandoff(browser) {
  // 1. Mobile 390px horizontal overflow check on homepage
  {
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    const mobilePage = await mobileCtx.newPage();
    const mobileGuards = attachNetworkAndErrorGuards(mobilePage, BASE_URL);
    await mobilePage.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    assert.equal(mobileGuards.workerOrWasmRequests.length, 0, "Mobile homepage must be lazy");
    const mobileOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert.equal(mobileOverflow, false, "No horizontal overflow on 390px mobile homepage");
    await mobilePage.tap("#hub-sample-btn");
    await mobilePage.waitForSelector("#hub-quick-summary:not([hidden])");
    const postSampleMobileOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert.equal(postSampleMobileOverflow, false, "No horizontal overflow on 390px homepage after quick summary");
    assert.deepEqual(mobileGuards.externalRequests, []);
    assert.deepEqual(mobileGuards.nonGetRequests, []);
    assert.deepEqual(mobileGuards.pageErrors, []);
    assert.deepEqual(mobileGuards.consoleErrors, []);
    await mobileCtx.close();
  }

  // 2. Desktop homepage -> sample -> handoff to Editor, and Inspector -> sample -> handoff to Editor
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  assert.equal(guards.workerOrWasmRequests.length, 0, "Homepage must not load worker/wasm before interaction");

  await page.click("#hub-sample-btn");
  await page.waitForSelector("#hub-quick-summary:not([hidden])");
  const hubFormat = await page.textContent("#hub-format-tag");
  const hubTechDetails = await page.textContent("#hub-tech-details");
  const hubMedia = await page.textContent("#hub-media-pill");
  assert.ok(hubFormat?.includes("Supported modern deck"), `Expected plain-language format in hub tag, got ${hubFormat}`);
  assert.ok(hubTechDetails?.includes("anki21b") && hubTechDetails?.includes("Schema 18"), `Expected technical details in collapsible section, got ${hubTechDetails}`);
  assert.ok(hubMedia?.includes("2 missing"), `Expected 2 missing media in hub badge, got ${hubMedia}`);

  await Promise.all([
    page.waitForURL((url) => url.pathname === "/anki-deck-editor/"),
    page.click("#hub-open-editor-btn"),
  ]);
  await page.waitForSelector("#editor-shell:not([hidden])");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 8);
  const handoffFileName = await page.textContent("#file-picker-name");
  assert.equal(
    handoffFileName?.trim(),
    "japanese-essentials.apkg",
    "Editor file picker indicator must display the handed-off filename instead of No file chosen"
  );
  const editorSearchAfterHandoff = await page.evaluate(() => window.location.search);
  assert.equal(editorSearchAfterHandoff, "", "Handoff query param must be cleaned after editor pickup");

  // Homepage Tool modes panel (.pane-right .tools .tool) hands off loaded deck cleanly
  await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
  await page.click("#hub-sample-btn");
  await page.waitForSelector("#hub-quick-summary:not([hidden])");
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/anki-deck-inspector/"),
    page.click('.pane-right .tools .tool[data-tool-route="/anki-deck-inspector/"]'),
  ]);
  await page.waitForSelector("#inspector-shell:not([hidden])");

  // Inspector -> Export to CSV / JSON transfers deck cleanly
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/anki-apkg-to-csv/"),
    page.click("#inspector-open-exporter-link"),
  ]);
  await page.waitForSelector("#exporter-shell:not([hidden])");
  await page.waitForFunction(() => document.querySelectorAll("#preview-table-body tr").length === 8);

  await page.goto(`${BASE_URL}/anki-deck-inspector/`, { waitUntil: "networkidle" });
  await page.click("#try-sample-btn");
  await page.waitForSelector("#inspector-shell:not([hidden])");
  const missingNames = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#missing-media-list li")).map((li) => li.textContent)
  );
  assert.ok(missingNames.includes("missing-kasa-audio.mp3"));
  assert.ok(missingNames.includes("missing-umbrella-sketch.png"));

  await Promise.all([
    page.waitForURL((url) => url.pathname === "/anki-deck-editor/"),
    page.click("#inspector-open-editor-link"),
  ]);
  await page.waitForSelector("#editor-shell:not([hidden])");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 8);

  assert.deepEqual(guards.externalRequests, []);
  assert.deepEqual(guards.nonGetRequests, []);
  assert.deepEqual(guards.pageErrors, []);
  assert.deepEqual(guards.consoleErrors, []);
  await context.close();
}

async function testExporterPage(browser, tmpDownloads) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  await page.goto(`${BASE_URL}/anki-apkg-to-csv/`, { waitUntil: "networkidle" });
  assert.equal(guards.workerOrWasmRequests.length, 0, "Exporter worker must be lazy before open");

  await page.click("#try-sample-btn");
  await page.waitForSelector("#exporter-shell:not([hidden])");
  await page.waitForFunction(() => document.querySelectorAll("#preview-table-body tr").length === 8);

  const [csvDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#download-table-btn"),
  ]);
  const csvPath = path.join(tmpDownloads, csvDownload.suggestedFilename());
  await csvDownload.saveAs(csvPath);
  const csvBuf = fs.readFileSync(csvPath);
  assert.equal(csvBuf[0], 0xef, "Expected UTF-8 BOM in downloaded CSV");
  assert.equal(csvBuf[1], 0xbb);
  assert.equal(csvBuf[2], 0xbf);
  assert.ok(csvBuf.toString("utf8").includes("komorebi"));

  await page.fill("#exp-search-input", "komorebi");
  await page.waitForFunction(() => document.querySelectorAll("#preview-table-body tr").length === 1);
  await page.fill("#exp-search-input", "");
  await page.waitForFunction(() => document.querySelectorAll("#preview-table-body tr").length === 8);

  await page.check("#opt-anki-headers");
  const [ankiHeaderDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#download-table-btn"),
  ]);
  const ankiCsvPath = path.join(tmpDownloads, `anki-headers-${ankiHeaderDownload.suggestedFilename()}`);
  await ankiHeaderDownload.saveAs(ankiCsvPath);
  const ankiCsvText = fs.readFileSync(ankiCsvPath, "utf8");
  assert.ok(ankiCsvText.includes("#separator:comma"), "Expected #separator:comma Anki import header");
  await page.uncheck("#opt-anki-headers");
  assert.equal(await page.locator("#exp-open-diff-btn").count(), 1);

  await page.selectOption("#export-format", "json");
  await page.waitForFunction(() =>
    document.getElementById("download-table-btn")?.textContent?.includes("JSON")
  );
  await saveShot(page, "exporter-desktop.png");

  await Promise.all([
    page.waitForURL((url) => url.pathname === "/anki-deck-editor/"),
    page.click("#exp-open-editor-btn"),
  ]);
  await page.waitForSelector("#editor-shell:not([hidden])");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 8);

  assert.deepEqual(guards.externalRequests, []);
  assert.deepEqual(guards.nonGetRequests, []);
  assert.deepEqual(guards.pageErrors, []);
  assert.deepEqual(guards.consoleErrors, []);
  await context.close();
}

async function testDeckDiffPage(browser, tmpDownloads) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  await page.goto(`${BASE_URL}/anki-deck-diff/`, { waitUntil: "networkidle" });
  assert.equal(guards.workerOrWasmRequests.length, 0, "Deck Diff worker must be lazy before compare");

  await page.click("#try-sample-diff-btn");
  await page.waitForSelector("#diff-results-shell:not([hidden])");

  const diffStats = await page.evaluate(() => ({
    modified: document.getElementById("diff-stat-modified")?.textContent,
    added: document.getElementById("diff-stat-added")?.textContent,
    removed: document.getElementById("diff-stat-removed")?.textContent,
    entries: document.querySelectorAll("#diff-entries-list .diff-entry-card").length,
    hasInlineDiff:
      document.querySelectorAll("#diff-entries-list del, #diff-entries-list ins").length >= 1,
  }));
  assert.equal(diffStats.modified, "2 notes");
  assert.equal(diffStats.added, "+0");
  assert.equal(diffStats.removed, "-0");
  assert.equal(diffStats.entries, 2, "Expected 2 diff entry cards for sample diff");
  assert.equal(diffStats.hasInlineDiff, true, "Expected inline word diff highlights");
  await saveShot(page, "deck-diff-desktop.png");

  const [mdDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#download-diff-md-btn"),
  ]);
  const mdPath = path.join(tmpDownloads, mdDownload.suggestedFilename());
  await mdDownload.saveAs(mdPath);
  const mdText = fs.readFileSync(mdPath, "utf8");
  assert.ok(mdText.includes("# Anki Deck Diff Report"));

  // Check mobile 390px layout on Deck Diff page
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(
    () => !document.getElementById("site-header")?.classList.contains("is-wide")
  );
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(mobileOverflow, false, "Deck Diff 390px mobile layout must not overflow horizontally");

  assert.deepEqual(guards.externalRequests, []);
  assert.deepEqual(guards.nonGetRequests, []);
  assert.deepEqual(guards.pageErrors, []);
  assert.deepEqual(guards.consoleErrors, []);
  await context.close();
}

async function testScaleAndPagination(browser, label, mobile = false, tmpDownloads) {
  const context = await browser.newContext(
    mobile
      ? {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          hasTouch: true,
          isMobile: true,
          acceptDownloads: true,
        }
      : { viewport: { width: 1280, height: 800 }, acceptDownloads: true }
  );
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  await page.goto(`${BASE_URL}/anki-deck-editor/`, { waitUntil: "networkidle" });

  const sizes = [
    { name: "5 MiB", file: "scale/scale-5mib.apkg" },
    { name: "25 MiB", file: "scale/scale-25mib.apkg" },
    { name: "50 MiB", file: "scale/scale-50mib.apkg" },
  ];

  const results = [];
  for (const s of sizes) {
    const t0 = Date.now();
    await page.setInputFiles("#apkg-file", path.join(fixturesDir, s.file));
    await page.waitForSelector("#editor-shell:not([hidden])", { timeout: 60000 });
    await page.waitForSelector("#note-list .note-list-btn", { timeout: 30000 });
    const openMs = Date.now() - t0;

    // Verify 50-note pagination on first scale package
    if (s.name === "5 MiB") {
      const page1Count = await page.locator("#note-list .note-list-btn").count();
      assert.equal(page1Count, 50, "Expected 50-note batch page size");
      await page.click("#next-page-btn");
      await page.waitForFunction(() => document.getElementById("page-indicator")?.textContent?.includes("Page 2"));
    }

    // Search + edit + download
    await page.fill("#search-input", "Scale");
    await page.click("#search-submit-btn");
    await page.waitForSelector('#note-list:not([aria-busy="true"]) .note-list-btn');
    await page.waitForFunction(() => {
      const heading = document.getElementById("active-note-heading")?.textContent ?? "";
      const subtitle = document.getElementById("active-note-subtitle")?.textContent ?? "";
      return heading.length > 0 && heading !== "Select a note" && /ID \d+/.test(subtitle);
    });
    const ta = page.locator("#note-fields-container textarea").first();
    await ta.waitFor({ state: "visible" });
    const prevVal = await ta.inputValue();
    await ta.fill(`${prevVal} [scale-ok]`);
    await page.waitForSelector("#deck-drafts-pill:not([hidden])");

    const tExp = Date.now();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 60000 }),
      page.click("#export-batch-btn"),
    ]);
    const outPath = path.join(tmpDownloads, `${label}-${s.name.replace(/\s+/g, "")}-${download.suggestedFilename()}`);
    await download.saveAs(outPath);
    const exportMs = Date.now() - tExp;

    assert.ok(fs.statSync(outPath).size > 1024 * 1024, `${s.name} export should preserve media`);
    results.push({ size: s.name, openMs, exportMs, exportedBytes: fs.statSync(outPath).size });

    // Discard drafts before opening next size
    await page.click("#clear-deck-btn");
    await page.waitForSelector("#editor-shell", { state: "hidden" });
  }

  assert.deepEqual(guards.externalRequests, []);
  assert.deepEqual(guards.nonGetRequests, []);
  assert.deepEqual(guards.pageErrors, []);
  assert.deepEqual(guards.consoleErrors, []);
  await context.close();
  return results;
}

const tmpDownloads = fs.mkdtempSync(path.join(os.tmpdir(), "anki-browser-gate-"));
const previewProc = startPreviewServer();
let chromiumBrowser;
let webkitBrowser;

try {
  await waitForServer(BASE_URL);
  chromiumBrowser = await chromium.launch({ headless: true });
  webkitBrowser = await webkit.launch({ headless: true });

  await testHubAndLazyLoading(chromiumBrowser);
  await testPhase1SampleAndHubHandoff(chromiumBrowser);
  await testEditorDesktopAndKeyboard(chromiumBrowser, tmpDownloads);
  await testEditorMobileTouch(chromiumBrowser);
  await testInspectorDesktopAndCorrupt(chromiumBrowser, tmpDownloads);
  await testExporterPage(chromiumBrowser, tmpDownloads);
  await testDeckDiffPage(chromiumBrowser, tmpDownloads);

  const chromiumScale = await testScaleAndPagination(chromiumBrowser, "chromium", false, tmpDownloads);
  const webkitMobileScale = await testScaleAndPagination(webkitBrowser, "webkit-mobile", true, tmpDownloads);

  console.log("Chromium Desktop 5/25/50 MiB:", JSON.stringify(chromiumScale));
  console.log("WebKit Mobile 5/25/50 MiB:", JSON.stringify(webkitMobileScale));
  console.log("ALL BROWSER, MOBILE, SCALE (5/25/50 MiB), AND PRIVACY GATE CHECKS PASSED");
} finally {
  if (chromiumBrowser) await chromiumBrowser.close().catch(() => {});
  if (webkitBrowser) await webkitBrowser.close().catch(() => {});
  previewProc.kill("SIGTERM");
  fs.rmSync(tmpDownloads, { recursive: true, force: true });
}
