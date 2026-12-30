# Cadre website

The Cloudflare Worker `cadre-website` serves only `website/public` at [cadre.norrbits.com](https://cadre.norrbits.com).
Wrangler manages its custom domain and TLS. The notification relay is a separate Worker.
From this directory, use `npx wrangler@4 deploy --dry-run` to validate and
`npx wrangler@4 deploy` for a manual release. Keep both workers.dev and preview URLs disabled.
The `/docs` and `/docs/` paths redirect to the repository guide until dedicated docs are published.
Preview locally with `python3 -m http.server 4138 --bind 127.0.0.1 --directory public`.

The tour shows actual screenshots from the mock-agent QA project. No app process or account is required.
Installer links resolve from the public GitHub release at page load. When a matching asset
is absent, the link opens the release page. Keep file names aligned with the release workflow.
