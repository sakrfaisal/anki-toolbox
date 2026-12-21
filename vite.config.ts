import fs from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

const DEFAULT_SITE_ORIGIN = "https://app.ankitoolbox.workers.dev";
const DEFAULT_CF_WEB_ANALYTICS_TOKEN = "dc866226379c455d8750c4b8451ea140";

function normalizeOrigin(raw: string | undefined): string {
  const candidate = (raw ?? DEFAULT_SITE_ORIGIN).trim().replace(/\/+$/, "");
  return candidate || DEFAULT_SITE_ORIGIN;
}

const CANONICAL_ROUTES: Record<string, string> = {
  "/index.html": "/",
  "/anki-deck-editor/index.html": "/anki-deck-editor/",
  "/anki-deck-inspector/index.html": "/anki-deck-inspector/",
  "/anki-apkg-to-csv/index.html": "/anki-apkg-to-csv/",
  "/anki-deck-diff/index.html": "/anki-deck-diff/",
};

const ROUTE_APP_NAMES: Record<string, string> = {
  "/": "Anki Toolbox — Private Browser Tools for Anki Decks",
  "/anki-deck-editor/": "Anki Deck Editor",
  "/anki-deck-inspector/": "Anki Deck Inspector",
  "/anki-apkg-to-csv/": "Anki APKG to CSV Converter",
  "/anki-deck-diff/": "Anki Deck Diff",
};

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function extractFaqEntities(html: string): {
  "@type": "Question";
  name: string;
  acceptedAnswer: { "@type": "Answer"; text: string };
}[] {
  const sectionMatch = /<section\b[^>]*class="[^"]*\bfaq-section\b[^"]*"[^>]*>([\s\S]*?)<\/section>/i.exec(
    html
  );
  if (!sectionMatch) return [];

  const items: {
    "@type": "Question";
    name: string;
    acceptedAnswer: { "@type": "Answer"; text: string };
  }[] = [];

  const detailsRe =
    /<details\b[^>]*>\s*<summary>([\s\S]*?)<\/summary>\s*<p>([\s\S]*?)<\/p>\s*<\/details>/gi;
  let match: RegExpExecArray | null;
  while ((match = detailsRe.exec(sectionMatch[1])) !== null) {
    const question = decodeBasicHtmlEntities(match[1]);
    const answer = decodeBasicHtmlEntities(match[2]);
    if (question && answer) {
      items.push({
        "@type": "Question",
        name: question,
        acceptedAnswer: {
          "@type": "Answer",
          text: answer,
        },
      });
    }
  }
  return items;
}

function seoStaticAssetsPlugin(): Plugin {
  const origin = normalizeOrigin(process.env.SITE_ORIGIN || process.env.VITE_SITE_URL);
  const rawAnalyticsToken = process.env.CF_WEB_ANALYTICS_TOKEN;
  const cfAnalyticsToken =
    rawAnalyticsToken === undefined
      ? DEFAULT_CF_WEB_ANALYTICS_TOKEN
      : rawAnalyticsToken.trim().toLowerCase() === "off"
        ? ""
        : rawAnalyticsToken.trim();
  let outDir = "dist";

  return {
    name: "anki-toolbox-seo-static-assets",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const routePath = CANONICAL_ROUTES[ctx.path];
        if (!routePath) {
          return html;
        }
        const canonicalUrl = `${origin}${routePath}`;
        const titleMatch = /<title>([^<]+)<\/title>/i.exec(html);
        const descMatch = /<meta\s+name="description"\s+content="([^"]+)"/i.exec(html);
        const title = titleMatch?.[1] ?? "Anki Toolbox";
        const desc = descMatch?.[1] ?? "";

        const ogImageUrl = `${origin}/og-image.png`;
        const tags = [
          {
            tag: "meta",
            attrs: { name: "robots", content: "index, follow" },
            injectTo: "head" as const,
          },
          {
            tag: "link",
            attrs: { rel: "canonical", href: canonicalUrl },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { property: "og:type", content: "website" },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { property: "og:title", content: title },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { property: "og:url", content: canonicalUrl },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { property: "og:image", content: ogImageUrl },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { property: "og:image:width", content: "1200" },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { property: "og:image:height", content: "630" },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: {
              property: "og:image:alt",
              content:
                "Anki Toolbox — Private browser editor, inspector, and CSV converter for Anki .apkg decks",
            },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { name: "twitter:card", content: "summary_large_image" },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { name: "twitter:title", content: title },
            injectTo: "head" as const,
          },
          {
            tag: "meta",
            attrs: { name: "twitter:image", content: ogImageUrl },
            injectTo: "head" as const,
          },
          ...(desc
            ? [
                {
                  tag: "meta",
                  attrs: { property: "og:description", content: desc },
                  injectTo: "head" as const,
                },
                {
                  tag: "meta",
                  attrs: { name: "twitter:description", content: desc },
                  injectTo: "head" as const,
                },
              ]
            : []),
          {
            tag: "script",
            attrs: { type: "application/ld+json" },
            children: (() => {
              const faqEntities = extractFaqEntities(html);
              const graph: Record<string, unknown>[] = [
                {
                  "@type": "WebApplication",
                  name: ROUTE_APP_NAMES[routePath] ?? title,
                  url: canonicalUrl,
                  description: desc,
                  applicationCategory: "EducationalApplication",
                  operatingSystem: "Any",
                  browserRequirements: "Requires JavaScript and WebAssembly",
                  isAccessibleForFree: true,
                  offers: {
                    "@type": "Offer",
                    price: "0",
                    priceCurrency: "USD",
                  },
                  author: {
                    "@type": "Person",
                    name: "Sakhr",
                    url: "https://sakhr.vercel.app/",
                    sameAs: ["https://github.com/sakrfaisal"],
                  },
                },
              ];
              if (faqEntities.length > 0) {
                graph.push({
                  "@type": "FAQPage",
                  mainEntity: faqEntities,
                });
              }
              return JSON.stringify({
                "@context": "https://schema.org",
                "@graph": graph,
              }).replace(/</g, "\\u003c");
            })(),
            injectTo: "head" as const,
          },
          ...(cfAnalyticsToken
            ? [
                {
                  tag: "script",
                  children: `(()=>{if(location.hostname==="localhost"||location.hostname==="127.0.0.1")return;const s=document.createElement("script");s.type="module";s.src="https://static.cloudflareinsights.com/beacon.min.js";s.setAttribute("data-cf-beacon",${JSON.stringify(JSON.stringify({ token: cfAnalyticsToken }))});document.body.appendChild(s);})();`,
                  injectTo: "body" as const,
                },
              ]
            : []),
        ];

        return { html, tags };
      },
    },
    closeBundle() {
      const distRoot = resolve(import.meta.dirname, outDir);
      if (!fs.existsSync(distRoot)) return;

      const robotsTxt = [
        "User-agent: *",
        "Allow: /",
        "",
        `Sitemap: ${origin}/sitemap.xml`,
        "",
      ].join("\n");
      fs.writeFileSync(resolve(distRoot, "robots.txt"), robotsTxt, "utf8");

      const urlEntries = Object.values(CANONICAL_ROUTES)
        .map((route) => `  <url>\n    <loc>${origin}${route}</loc>\n  </url>`)
        .join("\n");
      const sitemapXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        urlEntries,
        "</urlset>",
        "",
      ].join("\n");
      fs.writeFileSync(resolve(distRoot, "sitemap.xml"), sitemapXml, "utf8");
    },
  };
}

const NAV_ITEMS: { href: string; label: string }[] = [
  { href: "/", label: "Overview" },
  { href: "/anki-deck-editor/", label: "Deck Editor" },
  { href: "/anki-deck-inspector/", label: "Deck Inspector" },
  { href: "/anki-apkg-to-csv/", label: "APKG to CSV" },
  { href: "/anki-deck-diff/", label: "Deck Diff" },
];

const FOOTER_CAPTIONS: Record<string, string> = {
  "/": "client-side <code>.apkg</code> tools",
  "/anki-deck-editor/": "client-side <code>.apkg</code> editor",
  "/anki-deck-inspector/": "client-side <code>.apkg</code> inspector",
  "/anki-apkg-to-csv/": "client-side <code>.apkg</code> to CSV converter",
  "/anki-deck-diff/": "client-side <code>.apkg</code> diff tool",
  "/404.html": "client-side <code>.apkg</code> tools",
};

function resolveRouteFromPath(rawPath: string): string {
  if (rawPath === "/404.html") return "/404.html";
  if (rawPath === "/index.html" || rawPath === "/") return "/";
  const normalized = rawPath.replace(/\/index\.html$/, "/");
  return FOOTER_CAPTIONS[normalized] ? normalized : "/";
}

const HEAD_THEME_SNIPPET = `<script>
      try {
        var s = localStorage.getItem("anki-toolbox-color-scheme");
        var content = s === "light" || s === "dark" ? s : s === "auto" ? "light dark" : "dark";
        document.querySelector('meta[name="color-scheme"]').content = content;
      } catch (e) {}
    </script>`;

function buildSharedHeader(activeRoute: string): string {
  const navLinks = NAV_ITEMS.map((item) => {
    const current = item.href === activeRoute ? ' aria-current="page"' : "";
    return `            <li><a href="${item.href}"${current}><span class="nav-led" aria-hidden="true"></span>${item.label}</a></li>`;
  }).join("\n");

  return `<header class="masthead" id="site-header">
      <div class="header-inner">
        <a class="brand" href="/">
          <svg class="brand-mark" width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <rect class="bm-tile" x="0.5" y="0.5" width="35" height="35" rx="9" fill="#151C24" stroke="#242F3D"/>
            <path class="bm-shine" d="M6 6.4h24" stroke="#FFFFFF" stroke-opacity=".08"/>
            <path class="bm-layer-back" d="M18 15.1 26.9 20.1 18 25.1 9.1 20.1 18 15.1Z" fill="#070C11" stroke="#2A3644" stroke-width=".9" stroke-linejoin="round"/>
            <path class="bm-layer-mid" d="M18 10.4 26.9 15.4 18 20.4 9.1 15.4 18 10.4Z" fill="#0C1319" stroke="#2E3B4A" stroke-width=".9" stroke-linejoin="round"/>
            <path class="bm-facet-left" d="M9.1 15.4 18 20.4 18 10.4 9.1 15.4Z" fill="#EEF2F6"/>
            <path class="bm-facet-right" d="M26.9 15.4 18 20.4 18 10.4 26.9 15.4Z" fill="#38BDF8"/>
            <path class="bm-seam" d="M18 10.4 18 20.4" stroke="#0E1319" stroke-width="1.2"/>
            <path class="bm-spark" d="M26.4 7.3l.6 1.95 1.95.6-1.95.6-.6 1.95-.6-1.95-1.95-.6 1.95-.6.6-1.95Z" fill="#EEF2F6"/>
          </svg>
          <span class="brand-name">Anki <span>Toolbox</span></span>
        </a>

        <nav class="site-nav" aria-label="Primary">
          <button
            class="menu-button"
            type="button"
            popovertarget="site-menu"
            popovertargetaction="toggle"
            aria-controls="site-menu"
            aria-expanded="false"
          >
            <span>Menu</span>
          </button>
          <ul id="site-menu" class="site-menu" popover="auto">
${navLinks}
          </ul>
        </nav>

        <div class="header-right">
          <div class="privacy">
            <span class="privacy-dot" aria-hidden="true"></span>
            <span>On-Device WASM · <b>0 B</b></span>
          </div>

          <div class="theme-menu-wrap">
            <button
              id="theme-toggle"
              class="theme-toggle"
              type="button"
              popovertarget="theme-menu"
              popovertargetaction="toggle"
              aria-controls="theme-menu"
              aria-haspopup="menu"
              aria-expanded="false"
              aria-label="Theme: Dark Mode"
              title="Theme"
            >
              <svg class="theme-icon theme-icon-moon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z" />
              </svg>
              <svg class="theme-icon theme-icon-sun" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
              </svg>
            </button>
            <div id="theme-menu" class="theme-menu" role="menu" popover="auto" aria-label="Color theme">
              <button type="button" class="theme-option" role="menuitemradio" data-theme-choice="dark" aria-checked="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z" />
                </svg>
                <span>Dark Mode</span>
              </button>
              <button type="button" class="theme-option" role="menuitemradio" data-theme-choice="light" aria-checked="false">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
                </svg>
                <span>Light Mode</span>
              </button>
              <button type="button" class="theme-option" role="menuitemradio" data-theme-choice="auto" aria-checked="false">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="2" y="3" width="20" height="14" rx="2" />
                  <path d="M8 21h8M12 17v4" />
                </svg>
                <span>Auto</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>`;
}

function buildSharedFooter(activeRoute: string): string {
  const caption = FOOTER_CAPTIONS[activeRoute] ?? FOOTER_CAPTIONS["/"];
  const links = NAV_ITEMS.map((item) => {
    const current = item.href === activeRoute ? ' aria-current="page"' : "";
    return `        <a href="${item.href}"${current}>${item.label}</a>`;
  }).join("\n");

  return `<footer class="site-footer">
      <div class="foot-main">
        <div class="foot-brand">
          <svg class="foot-mark" width="22" height="22" viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <rect class="fm-tile" x="0.5" y="0.5" width="35" height="35" rx="9" fill="#151C24" stroke="#242F3D"/>
            <path class="fm-layer-back" d="M18 15.1 26.9 20.1 18 25.1 9.1 20.1 18 15.1Z" fill="#070C11" stroke="#2A3644" stroke-width=".9" stroke-linejoin="round"/>
            <path class="fm-layer-mid" d="M18 10.4 26.9 15.4 18 20.4 9.1 15.4 18 10.4Z" fill="#0C1319" stroke="#2E3B4A" stroke-width=".9" stroke-linejoin="round"/>
            <path class="fm-facet-left" d="M9.1 15.4 18 20.4 18 10.4 9.1 15.4Z" fill="#EEF2F6"/>
            <path class="fm-facet-right" d="M26.9 15.4 18 20.4 18 10.4 26.9 15.4Z" fill="#38BDF8"/>
            <path class="fm-seam" d="M18 10.4 18 20.4" stroke="#0E1319" stroke-width="1.2"/>
          </svg>
          <span class="fn">Anki Toolbox</span>
          <span class="fs">${caption}</span>
        </div>
        <nav class="footer-links" aria-label="Footer">
${links}
        </nav>
        <span class="foot-ver">Built by <a class="foot-author" href="https://sakhr.vercel.app/" target="_blank" rel="noopener noreferrer author">Sakhr</a> · Anki 23.10+</span>
      </div>
    </footer>`;
}

function sharedHtmlPartialsPlugin(): Plugin {
  return {
    name: "anki-toolbox-shared-html-partials",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        const activeRoute = resolveRouteFromPath(ctx.path);
        return html
          .replace("<!-- @include:head-theme -->", HEAD_THEME_SNIPPET)
          .replace("<!-- @include:header -->", buildSharedHeader(activeRoute))
          .replace("<!-- @include:footer -->", buildSharedFooter(activeRoute));
      },
    },
  };
}

export default defineConfig({
  plugins: [sharedHtmlPartialsPlugin(), seoStaticAssetsPlugin()],
  build: {
    target: "esnext",
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        editor: resolve(import.meta.dirname, "anki-deck-editor/index.html"),
        inspector: resolve(import.meta.dirname, "anki-deck-inspector/index.html"),
        exporter: resolve(import.meta.dirname, "anki-apkg-to-csv/index.html"),
        diff: resolve(import.meta.dirname, "anki-deck-diff/index.html"),
        notFound: resolve(import.meta.dirname, "404.html"),
      },
    },
  },
  worker: {
    format: "es",
  },
});
