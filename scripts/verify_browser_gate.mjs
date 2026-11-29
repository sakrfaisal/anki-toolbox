import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";

const root = path.resolve(import.meta.dirname, "..");
const fixturesDir = path.join(root, "fixtures");
const screenshotDir = process.env.BROWSER_SCREENSHOT_DIR || null;
const PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function startPreviewServer() {
  const proc = spawn(
    process.execPath,
    [path.join(root, "node_modules/vite/bin/vite.js"), "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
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

  for (const route of ["/", "/anki-deck-editor/", "/anki-deck-inspector/"]) {
    guards.workerOrWasmRequests.length = 0;
    await page.goto(`${BASE_URL}${route}`, { waitUntil: "networkidle" });
    assert.equal(guards.workerOrWasmRequests.length, 0, `${route}: worker/wasm must not load before file selection`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `${route}: horizontal overflow on desktop`);
  }

  await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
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

  // Search by tag and verify
  await page.fill("#search-input", "tag:m1-opt-rev-on");
  await page.click("#search-submit-btn");
  await page.waitForFunction(() => document.querySelectorAll("#note-list .note-list-btn").length === 1);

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

  // Edit Cloze validly & review diffs modal
  await clozeField.fill(`${origCloze} [edited]`);
  await page.waitForFunction(() => {
    const btn = document.getElementById("review-diffs-btn");
    return btn && btn.textContent.includes("(2)");
  });
  await saveShot(page, "editor-desktop.png");

  await page.click("#review-diffs-btn");
  await page.waitForSelector("#diff-dialog[open]");
  const diffCount = await page.locator("#diff-dialog-list .diff-review-item").count();
  assert.equal(diffCount, 2, "Expected 2 drafted diffs in Review diffs dialog");
  await saveShot(page, "editor-diff-dialog.png");

  // Download edited .apkg from dialog
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#diff-dialog-export"),
  ]);
  const dlPath = path.join(tmpDownloads, download.suggestedFilename());
  await download.saveAs(dlPath);
  assert.ok(fs.statSync(dlPath).size > 1000, "Downloaded .apkg should be non-empty");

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

async function testInspectorDesktopAndCorrupt(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const guards = attachNetworkAndErrorGuards(page, BASE_URL);

  await page.goto(`${BASE_URL}/anki-deck-inspector/`, { waitUntil: "networkidle" });
  assert.equal(guards.workerOrWasmRequests.length, 0, "Inspector worker must be lazy");

  // Inspect m1-modern.apkg (contains missing media references)
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "m1-modern.apkg"));
  await page.waitForSelector("#inspector-shell:not([hidden])");

  const summary = await page.evaluate(() => ({
    format: document.getElementById("stat-format").textContent,
    decksCount: document.querySelectorAll("#decks-table-body tr").length,
    notetypesCount: document.querySelectorAll("#notetypes-table-body tr").length,
    missingBadge: document.getElementById("missing-media-badge").textContent,
    missingItems: Array.from(document.querySelectorAll("#missing-media-list li")).map((li) => li.textContent),
  }));
  assert.ok(summary.format.includes("anki21b"));
  assert.ok(summary.decksCount >= 1);
  assert.ok(summary.notetypesCount >= 4);
  assert.ok(summary.missingItems.length >= 1, "Expected missing media filenames from m1-modern.apkg");
  await saveShot(page, "inspector-desktop.png");

  // Inspect corrupt package -> clear diagnostic error
  await page.setInputFiles("#apkg-file", path.join(fixturesDir, "corrupt-not-zip.apkg"));
  await page.waitForSelector("#error-card:not([hidden])");
  const errCode = await page.textContent("#error-code-badge");
  const errMsg = await page.textContent("#error-card-message");
  assert.equal(errCode, "NOT_A_ZIP");
  assert.ok(errMsg && errMsg.length > 10);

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
      return /^Note \d+/.test(heading);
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
    await page.waitForSelector("#replace-dialog[open]");
    await page.click("#replace-confirm-btn");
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
  await testEditorDesktopAndKeyboard(chromiumBrowser, tmpDownloads);
  await testEditorMobileTouch(chromiumBrowser);
  await testInspectorDesktopAndCorrupt(chromiumBrowser);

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
