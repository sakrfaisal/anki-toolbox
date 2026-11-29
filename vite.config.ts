import fs from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

const DEFAULT_SITE_ORIGIN = "https://anki-toolbox.workers.dev";

function normalizeOrigin(raw: string | undefined): string {
  const candidate = (raw ?? DEFAULT_SITE_ORIGIN).trim().replace(/\/+$/, "");
  return candidate || DEFAULT_SITE_ORIGIN;
}

const CANONICAL_ROUTES: Record<string, string> = {
  "/index.html": "/",
  "/anki-deck-editor/index.html": "/anki-deck-editor/",
  "/anki-deck-inspector/index.html": "/anki-deck-inspector/",
};

function seoStaticAssetsPlugin(): Plugin {
  const origin = normalizeOrigin(process.env.SITE_ORIGIN || process.env.VITE_SITE_URL);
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
          ...(desc
            ? [
                {
                  tag: "meta",
                  attrs: { property: "og:description", content: desc },
                  injectTo: "head" as const,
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
        notFound: resolve(import.meta.dirname, "404.html"),
      },
    },
  },
  worker: {
    format: "es",
  },
});
