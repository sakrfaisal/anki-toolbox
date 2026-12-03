#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname, "..");
const outPath = path.join(root, "public", "og-image.png");
const fontsDir = path.join(root, "public", "fonts");

function fontFace(family, file, weight) {
  const data = fs.readFileSync(path.join(fontsDir, file)).toString("base64");
  return `@font-face {
        font-family: '${family}';
        font-style: normal;
        font-weight: ${weight};
        font-display: block;
        src: url(data:font/woff2;base64,${data}) format('woff2');
      }`;
}

const faces = [
  fontFace("Space Grotesk", "space-grotesk-latin.woff2", "600 700"),
  fontFace("Plus Jakarta Sans", "plus-jakarta-sans-latin.woff2", "400 700"),
  fontFace("JetBrains Mono", "jetbrains-mono-latin.woff2", "400 600"),
].join("\n");

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>
      ${faces}

      * { box-sizing: border-box; }

      html, body { margin: 0; padding: 0; }

      body {
        width: 1200px;
        height: 630px;
        overflow: hidden;
        position: relative;
        background: #0E1319;
        color: #EEF2F6;
        font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif;
        -webkit-font-smoothing: antialiased;
        text-rendering: optimizeLegibility;
      }

      /* anodized slate canvas + cool cyan top wash */
      .glow {
        position: absolute;
        inset: 0;
        background:
          radial-gradient(760px 340px at 50% -130px, rgba(56, 189, 248, 0.17), rgba(56, 189, 248, 0) 72%),
          radial-gradient(620px 320px at 96% 108%, rgba(56, 189, 248, 0.06), rgba(56, 189, 248, 0) 70%);
        pointer-events: none;
      }

      /* machined top hairline */
      .glow::after {
        content: "";
        position: absolute;
        inset: 0 0 auto 0;
        height: 1px;
        background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.09) 22%, rgba(255, 255, 255, 0.09) 78%, transparent);
      }

      .frame {
        position: relative;
        z-index: 1;
        width: 100%;
        height: 100%;
        padding: 0 64px;
        display: grid;
        grid-template-columns: 600px 428px;
        gap: 44px;
        align-items: center;
      }

      .left { display: flex; flex-direction: column; }

      .brand {
        display: flex;
        align-items: center;
        gap: 15px;
      }

      .mark {
        width: 46px;
        height: 46px;
        display: block;
        filter: drop-shadow(0 8px 18px rgba(0, 0, 0, 0.45));
      }

      .wordmark {
        font-family: 'Plus Jakarta Sans', sans-serif;
        font-weight: 700;
        font-size: 25px;
        letter-spacing: -0.025em;
        color: #EEF2F6;
      }

      .wordmark b {
        font-weight: 700;
        color: #8B9BB0;
      }

      h1 {
        margin: 30px 0 0;
        font-family: 'Space Grotesk', sans-serif;
        font-weight: 700;
        font-size: 54px;
        line-height: 1.07;
        letter-spacing: -0.033em;
        color: #EEF2F6;
      }

      h1 .pkg {
        font-family: 'JetBrains Mono', monospace;
        font-weight: 500;
        font-size: 0.82em;
        letter-spacing: -0.045em;
        color: #38BDF8;
        padding: 0 0.02em;
      }

      .sub {
        margin: 22px 0 0;
        max-width: 536px;
        font-size: 19px;
        line-height: 1.55;
        letter-spacing: -0.005em;
        font-weight: 400;
        color: #8B9BB0;
      }

      .sub b { color: #C3CFDB; font-weight: 500; }

      .pills {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-top: 28px;
      }

      .pill {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        height: 34px;
        padding: 0 13px;
        border-radius: 9px;
        font-family: 'JetBrains Mono', monospace;
        font-size: 13px;
        font-weight: 500;
        letter-spacing: -0.01em;
        color: #A8C7DC;
        background: rgba(56, 189, 248, 0.09);
        border: 1px solid rgba(56, 189, 248, 0.26);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
      }

      .pill.status {
        color: #C3CFDB;
        background: rgba(52, 211, 153, 0.09);
        border-color: rgba(52, 211, 153, 0.3);
      }

      .pill.status b { color: #34D399; font-weight: 600; }

      .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #34D399;
        box-shadow: 0 0 8px rgba(52, 211, 153, 0.85);
      }

      .spec {
        margin-top: 30px;
        padding-top: 17px;
        border-top: 1px solid rgba(36, 47, 61, 0.9);
        font-family: 'JetBrains Mono', monospace;
        font-size: 11px;
        letter-spacing: 0.012em;
        color: #64778C;
        display: flex;
        align-items: center;
        gap: 14px;
      }

      .spec span { display: inline-flex; align-items: center; gap: 14px; }
      .spec i { width: 3px; height: 3px; border-radius: 50%; background: #45576B; font-style: normal; }

      /* ---- machined mini workbench preview ---- */
      .art { position: relative; }

      .art::before {
        content: "";
        position: absolute;
        inset: 18px -10px -14px 14px;
        border-radius: 18px;
        background: linear-gradient(180deg, rgba(21, 28, 36, 0.72), rgba(10, 14, 20, 0.55));
        border: 1px solid rgba(36, 47, 61, 0.55);
      }

      .bench {
        position: relative;
        border-radius: 16px;
        background: #151C24;
        border: 1px solid #242F3D;
        box-shadow:
          inset 0 1px 0 rgba(255, 255, 255, 0.06),
          0 26px 60px rgba(0, 0, 0, 0.5);
        overflow: hidden;
      }

      .bench-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 0 16px;
        height: 46px;
        background: linear-gradient(180deg, #1A232D, #151C24);
        border-bottom: 1px solid #242F3D;
      }

      .file {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-family: 'JetBrains Mono', monospace;
        font-size: 11.5px;
        letter-spacing: -0.02em;
        color: #C3CFDB;
        white-space: nowrap;
      }

      .file::before {
        content: "";
        width: 7px;
        height: 7px;
        border-radius: 2px;
        background: #38BDF8;
        box-shadow: 0 0 8px rgba(56, 189, 248, 0.7);
      }

      .ram {
        font-family: 'JetBrains Mono', monospace;
        font-size: 8.5px;
        letter-spacing: 0.08em;
        color: #7DD8FF;
        background: rgba(56, 189, 248, 0.1);
        border: 1px solid rgba(56, 189, 248, 0.24);
        border-radius: 5px;
        padding: 4px 6px;
        white-space: nowrap;
      }

      .bench-body { padding: 18px 18px 16px; }

      .meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-family: 'JetBrains Mono', monospace;
        font-size: 8.5px;
        letter-spacing: 0.055em;
        color: #64778C;
      }

      .meta .kept { color: #34D399; letter-spacing: 0.02em; }

      .jp-row {
        display: flex;
        align-items: baseline;
        gap: 12px;
        margin-top: 10px;
      }

      .jp {
        font-family: 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', sans-serif;
        font-size: 42px;
        line-height: 1;
        font-weight: 600;
        color: #EEF2F6;
        letter-spacing: 0.02em;
      }

      .romaji {
        font-family: 'JetBrains Mono', monospace;
        font-size: 12px;
        color: #8B9BB0;
        letter-spacing: -0.01em;
      }

      .cloze-row {
        display: flex;
        align-items: center;
        gap: 9px;
        margin-top: 13px;
      }

      .tag {
        font-family: 'JetBrains Mono', monospace;
        font-size: 8.5px;
        letter-spacing: 0.06em;
        color: #64778C;
      }

      .cloze {
        font-family: 'JetBrains Mono', monospace;
        font-size: 14px;
        font-weight: 500;
        color: #F59E0B;
        background: rgba(245, 158, 11, 0.12);
        border: 1px solid rgba(245, 158, 11, 0.32);
        border-radius: 5px;
        padding: 4px 8px;
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
      }

      .audio {
        display: inline-flex;
        margin-top: 9px;
        font-family: 'JetBrains Mono', monospace;
        font-size: 9.5px;
        color: #93A6BA;
        background: #0A0E14;
        border: 1px solid #1E2936;
        border-radius: 4px;
        padding: 3px 7px;
      }

      .rule {
        height: 1px;
        margin: 17px 0 14px;
        background: #202B38;
      }

      .diff {
        margin: 9px 0 0;
        font-size: 15px;
        line-height: 1.5;
        letter-spacing: -0.005em;
        color: #DCE5EE;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 3px;
      }

      del {
        text-decoration: line-through;
        text-decoration-thickness: 1px;
        text-decoration-color: rgba(251, 113, 133, 0.75);
        color: #FB7185;
        background: rgba(251, 113, 133, 0.14);
        border-radius: 3px;
        padding: 1px 4px;
      }

      ins {
        text-decoration: none;
        color: #34D399;
        background: rgba(52, 211, 153, 0.12);
        border-radius: 3px;
        padding: 1px 4px;
      }

      .arrow {
        font-family: 'JetBrains Mono', monospace;
        font-size: 12px;
        color: #64778C;
        padding: 0 3px;
      }

      .bench-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        height: 40px;
        padding: 0 16px;
        background: #10171F;
        border-top: 1px solid #242F3D;
        font-family: 'JetBrains Mono', monospace;
        font-size: 9.5px;
        letter-spacing: -0.005em;
        color: #8B9BB0;
      }

      .bench-foot .lhs { display: inline-flex; align-items: center; gap: 7px; }
      .bench-foot .em { width: 4px; height: 4px; border-radius: 50%; background: #34D399; box-shadow: 0 0 6px rgba(52, 211, 153, 0.8); }
      .bench-foot .ready { color: #7DD8FF; }
    </style>
  </head>
  <body>
    <div class="glow"></div>
    <div class="frame">
      <div class="left">
        <div class="brand">
          <svg class="mark" viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <rect x="0.5" y="0.5" width="35" height="35" rx="9" fill="#151C24" stroke="#242F3D"/>
            <path d="M6 6.4h24" stroke="#FFFFFF" stroke-opacity=".08"/>
            <path d="M18 15.1 26.9 20.1 18 25.1 9.1 20.1 18 15.1Z" fill="#070C11" stroke="#2A3644" stroke-width=".9" stroke-linejoin="round"/>
            <path d="M18 10.4 26.9 15.4 18 20.4 9.1 15.4 18 10.4Z" fill="#0C1319" stroke="#2E3B4A" stroke-width=".9" stroke-linejoin="round"/>
            <path d="M9.1 15.4 18 20.4 18 10.4 9.1 15.4Z" fill="#EEF2F6"/>
            <path d="M26.9 15.4 18 20.4 18 10.4 26.9 15.4Z" fill="#38BDF8"/>
            <path d="M18 10.4 18 20.4" stroke="#0E1319" stroke-width="1.2"/>
            <path d="M26.4 7.3l.6 1.95 1.95.6-1.95.6-.6 1.95-.6-1.95-1.95-.6 1.95-.6.6-1.95Z" fill="#EEF2F6"/>
          </svg>
          <span class="wordmark">Anki Toolbox</span>
        </div>

        <h1>Local-first workbench<br />for Anki <span class="pkg">.apkg</span> decks.</h1>

        <p class="sub">
          Inspect schemas, repair notes without touching review history, audit missing media, and export clean CSVs — all in <b>tab memory</b>.
        </p>

        <div class="pills">
          <span class="pill status"><span class="dot"></span>On-Device WASM · <b>0 B</b></span>
          <span class="pill">Deck Editor</span>
          <span class="pill">Inspector</span>
          <span class="pill">CSV</span>
          <span class="pill">Deck Diff</span>
        </div>

        <div class="spec">
          <span>FSRS + SM-2<i></i>revlog preserved<i></i>zero uploads</span>
        </div>
      </div>

      <div class="art">
        <div class="bench">
          <div class="bench-bar">
            <span class="file">Japanese_Essentials.apkg</span>
            <span class="ram">TAB MEMORY</span>
          </div>

          <div class="bench-body">
            <div class="meta">
              <span>FRONT · NOTE #1042</span>
              <span class="kept">2 REVIEWS KEPT</span>
            </div>

            <div class="jp-row">
              <span class="jp">木漏れ日</span>
              <span class="romaji">komorebi</span>
            </div>

            <div class="cloze-row">
              <span class="tag">CLOZE</span>
              <span class="cloze">{{c1::sunlight}}</span>
            </div>

            <span class="audio">[sound:komorebi.mp3]</span>

            <div class="rule"></div>

            <div class="meta">
              <span>BACK · WORD DIFF</span>
              <span>SCHEMA 18</span>
            </div>

            <p class="diff">
              <span>Sunlight</span>
              <del>thru</del>
              <span class="arrow">→</span>
              <ins>through</ins>
              <span>leaves.</span>
            </p>
          </div>

          <div class="bench-foot">
            <span class="lhs"><span class="em"></span>Original revlog preserved</span>
            <span class="ready">Ready to export</span>
          </div>
        </div>
      </div>
    </div>
  </body>
</html>`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(async () => {
    await (document.fonts && document.fonts.ready);
  });
  await page.screenshot({ path: outPath, type: "png" });
  console.log(`Generated ${outPath} (${fs.statSync(outPath).size} bytes)`);
} finally {
  await browser.close();
}
