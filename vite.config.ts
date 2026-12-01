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

export default defineConfig({
  plugins: [seoStaticAssetsPlugin()],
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
