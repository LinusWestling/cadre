# Cadre website

The standalone Vercel project `cadre-website` serves only `website/public`.
Keep the Vercel project root at `website` if enabling Git deployments. From this directory,
use `npx vercel link --project cadre-website` once and `npx vercel deploy --prod` for manual releases.
Preview locally with `python3 -m http.server 4138 --bind 127.0.0.1 --directory public`.

The tour shows actual screenshots from the mock-agent QA project. No app process or account is required.
Installer links resolve from the public GitHub release at page load. When a matching asset
is absent, the link opens the release page. Keep file names aligned with the release workflow.
