const linksInText = /https:\/\/[^\s<>()]+/gi;
const trimPunctuation = (token: string) => token.replace(/[.,;:!?]+$/, '');

export function removeIntegrationLink(text: string, url: string) {
  return text.replace(linksInText, (token) =>
    trimPunctuation(token) === url ? token.slice(url.length) : token,
  );
}

/** The original link stays in the draft and is sent only with the message. No URL preview requests. */
export function integrationLinks(text: string) {
  const links = new Map<string, string>();
  for (const match of text.matchAll(linksInText)) {
    const raw = trimPunctuation(match[0]);
    const url = URL.parse(raw);
    if (!url || url.username || url.password || url.port) continue;
    const host = url.hostname;
    const path = url.pathname;
    const issue = path.match(/^\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)\/?$/);
    const sentry = path.match(/\/issues\/(\d+)\/?$/);
    const insight = path.match(/\/(insights|dashboard)\/([\w-]+)\/?$/);
    if (host === 'github.com' && issue) links.set(raw, issue[1] + ' #' + issue[3]);
    if ((host === 'sentry.io' || host.endsWith('.sentry.io')) && sentry)
      links.set(raw, 'Sentry #' + sentry[1]);
    if (host.endsWith('.posthog.com') && insight) links.set(raw, 'PostHog · ' + insight[2]);
    if (links.size === 5) break;
  }
  return [...links];
}
