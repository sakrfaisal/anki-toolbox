import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const distDir = path.join(root, "dist");
const PORT = 4181;
const PREVIEW_URL = `http://127.0.0.1:${PORT}`;
const DEFAULT_ORIGIN = "https://app.ankitoolbox.workers.dev";

function normalizeOrigin(raw) {
  return (raw || DEFAULT_ORIGIN).trim().replace(/\/+$/, "");
}

function assertExists(filePath, message) {
  assert.ok(fs.existsSync(filePath), message || `Expected file to exist: ${filePath}`);
}

function startPreviewServer() {
  return spawn(
    process.execPath,
    [path.join(root, "node_modules/vite/bin/vite.js"), "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort", "--bypass-lock"],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] }
  );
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
  throw new Error(`Preview server did not respond at ${url}`);
}

function extractTag(html, regex) {
  const match = regex.exec(html);
  return match ? match[1].trim() : null;
}

function verifyStaticOutputs(expectedOrigin) {
  assertExists(path.join(root, "wrangler.jsonc"), "wrangler.jsonc must exist");
  const wranglerRaw = fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8");
  const wrangler = JSON.parse(wranglerRaw);
  assert.equal(wrangler.workers_dev, true);
  assert.equal(wrangler.assets?.directory, "./dist");
  assert.equal(wrangler.assets?.html_handling, "auto-trailing-slash");
  assert.equal(wrangler.assets?.not_found_handling, "404-page");

  assertExists(path.join(distDir, "_headers"), "dist/_headers must exist");
  assertExists(path.join(distDir, "robots.txt"), "dist/robots.txt must exist");
  assertExists(path.join(distDir, "sitemap.xml"), "dist/sitemap.xml must exist");
  assertExists(path.join(distDir, "404.html"), "dist/404.html must exist");

  const headersTxt = fs.readFileSync(path.join(distDir, "_headers"), "utf8");
  assert.ok(headersTxt.includes("X-Content-Type-Options: nosniff"));
  assert.ok(headersTxt.includes("Referrer-Policy: no-referrer"));

  const robotsTxt = fs.readFileSync(path.join(distDir, "robots.txt"), "utf8");
  assert.ok(robotsTxt.includes("User-agent: *"));
  assert.ok(robotsTxt.includes("Allow: /"));
  assert.ok(robotsTxt.includes(`Sitemap: ${expectedOrigin}/sitemap.xml`));

  const sitemapXml = fs.readFileSync(path.join(distDir, "sitemap.xml"), "utf8");
  assert.ok(sitemapXml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(sitemapXml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));

  const expectedLocs = [
    `${expectedOrigin}/`,
    `${expectedOrigin}/anki-deck-editor/`,
    `${expectedOrigin}/anki-deck-inspector/`,
    `${expectedOrigin}/anki-apkg-to-csv/`,
    `${expectedOrigin}/anki-deck-diff/`,
  ];
  const locs = Array.from(sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)).map((m) => m[1]);
  assert.deepEqual(locs, expectedLocs, "sitemap.xml must list exact canonical URLs only");
  assert.equal(sitemapXml.includes("404.html"), false, "404.html must not appear in sitemap.xml");

  const notFoundHtml = fs.readFileSync(path.join(distDir, "404.html"), "utf8");
  assert.ok(notFoundHtml.includes('content="noindex"'), "404.html must have noindex");
  assert.ok(notFoundHtml.includes('href="/anki-deck-editor/"'));
  assert.ok(notFoundHtml.includes('href="/anki-deck-inspector/"'));
  assert.ok(notFoundHtml.includes('href="/anki-deck-diff/"'));
  assert.ok(notFoundHtml.includes('href="/anki-apkg-to-csv/"'));
}

async function verifyPreviewCrawlability(expectedOrigin) {
  const routes = [
    { path: "/", linksTo: ["/anki-deck-editor/", "/anki-deck-inspector/", "/anki-deck-diff/", "/anki-apkg-to-csv/"] },
    { path: "/anki-deck-editor/", linksTo: ["/", "/anki-deck-inspector/", "/anki-deck-diff/", "/anki-apkg-to-csv/"] },
    { path: "/anki-deck-inspector/", linksTo: ["/", "/anki-deck-editor/", "/anki-deck-diff/", "/anki-apkg-to-csv/"] },
    { path: "/anki-deck-diff/", linksTo: ["/", "/anki-deck-editor/", "/anki-deck-inspector/", "/anki-apkg-to-csv/"] },
    { path: "/anki-apkg-to-csv/", linksTo: ["/", "/anki-deck-editor/", "/anki-deck-inspector/", "/anki-deck-diff/"] },
  ];

  const titles = new Set();
  const descriptions = new Set();

  for (const route of routes) {
    const res = await fetch(`${PREVIEW_URL}${route.path}`);
    assert.equal(res.status, 200, `Expected HTTP 200 for ${route.path}`);
    const html = await res.text();

    assert.ok(html.includes('<html lang="en">'), `${route.path} must declare lang="en"`);
    assert.ok(html.includes('href="/favicon.svg"'), `${route.path} must link /favicon.svg`);
    assert.ok(
      html.includes('<meta name="color-scheme" content="light dark"'),
      `${route.path} must declare color-scheme meta`
    );

    const ldJsonMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(html);
    assert.ok(ldJsonMatch, `${route.path} must contain JSON-LD structured data`);
    const ldJson = JSON.parse(ldJsonMatch[1]);
    assert.ok(Array.isArray(ldJson["@graph"]), `${route.path} JSON-LD must include @graph`);
    assert.ok(
      ldJson["@graph"].some((n) => n["@type"] === "WebApplication"),
      `${route.path} JSON-LD must include WebApplication`
    );
    assert.ok(
      ldJson["@graph"].some((n) => n["@type"] === "FAQPage" && Array.isArray(n.mainEntity) && n.mainEntity.length >= 3),
      `${route.path} JSON-LD must include FAQPage with questions`
    );
    const title = extractTag(html, /<title>([^<]+)<\/title>/i);
    const desc = extractTag(html, /<meta\s+name="description"\s+content="([^"]+)"/i);
    const canonical = extractTag(html, /<link\s+rel="canonical"\s+href="([^"]+)"/i);
    const robotsMeta = extractTag(html, /<meta\s+name="robots"\s+content="([^"]+)"/i);

    assert.ok(title && title.length >= 15, `${route.path} missing meaningful <title>`);
    assert.ok(desc && desc.length >= 40, `${route.path} missing meaningful meta description`);
    assert.equal(canonical, `${expectedOrigin}${route.path}`, `${route.path} canonical mismatch`);
    assert.equal(robotsMeta, "index, follow", `${route.path} must be indexable`);

    assert.equal(titles.has(title), false, `Duplicate title across routes: ${title}`);
    assert.equal(descriptions.has(desc), false, `Duplicate description across routes: ${desc}`);
    titles.add(title);
    descriptions.add(desc);

    for (const target of route.linksTo) {
      assert.ok(
        html.includes(`href="${target}"`),
        `${route.path} must cross-link to ${target}`
      );
    }
  }

  const robotsRes = await fetch(`${PREVIEW_URL}/robots.txt`);
  assert.equal(robotsRes.status, 200);
  const sitemapRes = await fetch(`${PREVIEW_URL}/sitemap.xml`);
  assert.equal(sitemapRes.status, 200);
}

// 1. Verify current dist/ with default origin (or configured SITE_ORIGIN)
const currentOrigin = normalizeOrigin(process.env.SITE_ORIGIN || process.env.VITE_SITE_URL);
verifyStaticOutputs(currentOrigin);

const preview = startPreviewServer();
try {
  await waitForServer(PREVIEW_URL);
  await verifyPreviewCrawlability(currentOrigin);
} finally {
  preview.kill("SIGTERM");
}

// 2. Verify configurable SITE_ORIGIN override rebuilds canonical, robots.txt, and sitemap.xml cleanly
const customOrigin = "https://anki-toolbox-preview.example.workers.dev";
const customBuild = spawnSync("npm", ["run", "build"], {
  cwd: root,
  env: { ...process.env, SITE_ORIGIN: customOrigin },
  encoding: "utf8",
});
assert.equal(customBuild.status, 0, `Custom SITE_ORIGIN build failed: ${customBuild.stderr}`);
verifyStaticOutputs(customOrigin);

// 3. Restore default dist build
const defaultBuild = spawnSync("npm", ["run", "build"], {
  cwd: root,
  env: { ...process.env, SITE_ORIGIN: currentOrigin },
  encoding: "utf8",
});
assert.equal(defaultBuild.status, 0, `Default SITE_ORIGIN rebuild failed: ${defaultBuild.stderr}`);
verifyStaticOutputs(currentOrigin);

console.log("ALL STATIC LAUNCH PAGES, SEO CANONICALS, SITEMAP, AND CRAWLABILITY CHECKS PASSED");
