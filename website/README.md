# Cadre website

The Cloudflare Worker `cadre-website` serves only `website/public` at [cadre.norrbits.com](https://cadre.norrbits.com).
Wrangler manages its custom domain and TLS. The notification relay is a separate Worker.
From this directory, use `npx wrangler@4 deploy --dry-run` to validate and
`npx wrangler@4 deploy` for a manual release. Keep both workers.dev and preview URLs disabled.
The `/docs` and `/docs/` paths redirect to the repository guide until dedicated docs are published.
Preview locally with `python3 -m http.server 4138 --bind 127.0.0.1 --directory public`.

The homepage and tour show Cadre with sample project data from mock-agent QA. No app process or account is required.
Keep screenshots and the Agent map video in `public/` and icon attribution in `public/credits.txt`.
Run `npx vitest run scripts/package/website.test.ts` from the repository root before deployment.
Run `npx --no-install electron scripts/test-website.mjs` there to check tour and playback controls offline in Chromium.
Installer links resolve from the public GitHub release at page load. When a matching asset
is absent, the link opens the release page. Keep file names aligned with the release workflow.
