# Cadre website

The Cloudflare Worker `cadre-website` serves the static pages in `website/public` at [cadre.norrbits.com](https://cadre.norrbits.com).
Wrangler manages its custom domain and TLS. The notification relay is a separate Worker.
Keep both workers.dev and preview URLs disabled. Preview the static site locally with
`python3 -m http.server 4138 --bind 127.0.0.1 --directory public`. The Worker redirects HTTP page
requests to HTTPS. Images, fonts and other static assets bypass the Worker.

## Publish and verify

- Run `npx vitest run scripts/package/website.test.ts` from the repository root.
- Run `npx --no-install electron scripts/test-website.mjs` there to check tour controls, playback and download attribution offline in Chromium.
- From this directory, use `npx wrangler@4 deploy --dry-run` to validate and `npx wrangler@4 deploy` for a manual release.
- Keep the homepage guide links, guide navigation, sitemap, click allowlist and Worker routes aligned.
  Keep both public site verification tags on the homepage and the IndexNow key file in the site root.
- After publishing, check the changed canonical URLs and [sitemap](https://cadre.norrbits.com/sitemap.xml).
  Notify [IndexNow](https://www.indexnow.org/documentation) of changed URLs only. Google and Bing can
  discover additional pages through their existing sitemap submissions.

## Pricing

Prices are shown in US dollars in the homepage HTML. The iPhone app and Connect are marked "Coming soon" until
visitors can download the app, and subscriptions are not available outside testing. Purchases start in the
app, never here. Both plans include a 14-day trial for new subscribers. The Monthly / Yearly switch is plain
CSS, so it works without JavaScript. Both buttons lead to `#download`. The phone apps link to `/terms/` and
`/privacy/`; keep those paths.

## Assets and downloads

The homepage and tour show Cadre with sample project data from mock-agent QA. No app process or account is required.
`iphone.webp` is the sessions screen of the `cadrePhone` app with the same mock projects, rendered in Chromium at
402 × 874 points. Its status bar and home indicator are drawn.
Keep screenshots and the Agent map video in `public/` and icon attribution in `public/credits.txt`.
Installer links resolve from the public GitHub release at page load. When a matching asset
is absent, the link opens the release page. Keep file names aligned with the release workflow.

In Cloudflare Workers Logs for `cadre-website`, filter for `download-click` and group counts by
`landing` and `platform`. These count link clicks, including release fallbacks, not installations.
The browser remembers only the first page path in session storage. If storage is unavailable it uses
the current path. The Worker logs only known paths and platforms. Invocation logs are disabled.
