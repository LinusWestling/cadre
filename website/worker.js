const pages = new Set([
  '/',
  '/docs/',
  '/guides/claude-code-and-codex/',
  '/features/git-worktrees/',
  '/integrations/shared-mcp/',
  '/features/mobile/',
  '/compare/conductor/',
  '/privacy/',
  '/terms/',
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === 'http:') {
      url.protocol = 'https:';
      return Response.redirect(url, 308);
    }
    if (url.pathname !== '/download-click') return env.ASSETS.fetch(request);
    if (
      request.method !== 'POST' ||
      request.headers.get('Origin') !== url.origin ||
      Number(request.headers.get('Content-Length') ?? Infinity) > 160
    )
      return new Response(null, { status: 400 });
    const event = await request.json().catch(() => null);
    if (!Array.isArray(event) || !pages.has(event[0]) || !['mac', 'linux', 'win'].includes(event[1])) {
      return new Response(null, { status: 400 });
    }
    console.log({ event: 'download-click', landing: event[0], platform: event[1] });
    return new Response(null, { status: 204 });
  },
};
