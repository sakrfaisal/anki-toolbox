#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname, "..");
const outPath = path.join(root, "public", "og-image.png");

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        width: 1200px;
        height: 630px;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #281a45;
        color: #ffffff;
        display: grid;
        grid-template-columns: 1.28fr 0.72fr;
        align-items: center;
        gap: 44px;
        padding: 58px 68px;
        position: relative;
        overflow: hidden;
      }
      .glow {
        position: absolute;
        inset: -120px auto auto -80px;
        width: 520px;
        height: 520px;
        border-radius: 50%;
        background: radial-gradient(circle, rgba(169, 149, 210, 0.22), transparent 70%);
        pointer-events: none;
      }
      .left {
        display: flex;
        flex-direction: column;
        gap: 22px;
        position: relative;
        z-index: 1;
      }
      .brand-row {
        display: inline-flex;
        align-items: center;
        gap: 16px;
        font-size: 26px;
        font-weight: 760;
        letter-spacing: -0.03em;
      }
      .brand-mark {
        width: 48px;
        height: 48px;
        border-radius: 14px;
        background: #3a2763;
        border: 1px solid rgba(255, 255, 255, 0.16);
        display: grid;
        place-items: center;
        position: relative;
      }
      .brand-mark::before,
      .brand-mark::after {
        content: "";
        position: absolute;
        width: 24px;
        height: 16px;
        border-radius: 4px;
      }
      .brand-mark::before {
        background: #a995d2;
        transform: translateY(-4px) rotate(-17deg);
      }
      .brand-mark::after {
        background: #e1f6a9;
        transform: translateY(4px) rotate(9deg);
      }
      h1 {
        margin: 0;
        font-size: 62px;
        line-height: 1.03;
        letter-spacing: -0.04em;
        font-weight: 800;
      }
      .subtitle {
        margin: 0;
        color: #e2d9f1;
        font-size: 25px;
        line-height: 1.4;
        max-width: 34ch;
      }
      .badges {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        margin-top: 8px;
      }
      .badge {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 10px 16px;
        border-radius: 12px;
        font-size: 18px;
        font-weight: 700;
        background: rgba(255, 255, 255, 0.1);
        border: 1px solid rgba(255, 255, 255, 0.22);
        color: #ffffff;
      }
      .badge.lime {
        background: #e1f6a9;
        color: #233415;
        border-color: #e1f6a9;
      }
      .dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: #8fd43f;
      }
      .art {
        position: relative;
        height: 410px;
        display: grid;
        place-items: center;
      }
      .card {
        position: absolute;
        width: 310px;
        height: 205px;
        border-radius: 22px;
        padding: 24px;
        display: flex;
        flex-direction: column;
      }
      .card-back {
        background: #e1f6a9;
        color: #233415;
        transform: translate(22px, 68px) rotate(9deg);
        box-shadow: 0 24px 48px rgba(14, 9, 26, 0.5);
      }
      .card-front {
        background: #eee6fc;
        color: #291d43;
        transform: translate(-24px, -54px) rotate(-10deg);
        box-shadow: 0 26px 52px rgba(14, 9, 26, 0.58);
      }
      .label {
        font-size: 15px;
        font-weight: 780;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        opacity: 0.68;
      }
      .word {
        margin-top: auto;
        font-size: 46px;
        font-weight: 800;
        letter-spacing: -0.02em;
      }
      .reading {
        font-size: 20px;
        font-weight: 600;
        opacity: 0.78;
      }
      .answer {
        margin-top: auto;
        font-size: 26px;
        font-weight: 750;
        line-height: 1.25;
      }
    </style>
  </head>
  <body>
    <div class="glow"></div>
    <div class="left">
      <div class="brand-row">
        <span class="brand-mark"></span>
        <span>Anki Toolbox</span>
      </div>
      <h1>Fix, inspect, and convert Anki decks locally.</h1>
      <p class="subtitle">
        Edit Basic &amp; Cloze notes, audit missing media, and export .apkg files to CSV, TSV, JSON, or printable PDF right in your browser.
      </p>
      <div class="badges">
        <span class="badge lime">APKG to CSV / PDF</span>
        <span class="badge">Deck Editor</span>
        <span class="badge">Deck Inspector</span>
        <span class="badge"><span class="dot"></span>Zero network uploads</span>
      </div>
    </div>
    <div class="art">
      <div class="card card-back">
        <span class="label">Back</span>
        <span class="answer">Sunlight through leaves.</span>
      </div>
      <div class="card card-front">
        <span class="label">Front</span>
        <span class="word">木漏れ日</span>
        <span class="reading">komorebi</span>
      </div>
    </div>
  </body>
</html>`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(html, { waitUntil: "load" });
  await page.screenshot({ path: outPath, type: "png" });
  console.log(`Generated ${outPath} (${fs.statSync(outPath).size} bytes)`);
} finally {
  await browser.close();
}
