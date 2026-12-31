import type { Connector } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { knownTools, mentions, noticeTool, type Tool, toolNeeds, toolOf } from './tools.ts';

const server = (name: string, over: Partial<Connector> = {}): Connector => ({
  name,
  enabled: true,
  transport: 'http',
  url: `https://${name}.example.test/mcp`,
  env: [],
  headers: [],
  ...over,
});

const sentryUrl = 'https://mcp.sentry.dev/mcp';
/** The integrations named in a text, with nothing connected unless `connectors` says so. */
const names = (text: string, connectors?: readonly Connector[]) => named(text, knownTools(connectors));
const named = (text: string, tools: readonly Tool[]) => mentions(text, tools).map((m) => m.name);

describe('recognising an integration in a prompt', () => {
  it('finds a service by its name as written or in lower case', () => {
    expect(names('Check Sentry for new errors')).toEqual(['sentry']);
    expect(names('check sentry for new errors')).toEqual(['sentry']);
    expect(names('Sentry and PostHog')).toEqual(['sentry', 'posthog']);
  });

  it('needs the capital for a word that is also ordinary English', () => {
    expect(names('a linear story about growth')).toEqual([]);
    expect(names('a Linear story about growth')).toEqual(['linear']);
  });

  it('leaves a name alone inside an address, a path, an e-mail or a longer word', () => {
    for (const text of [
      'https://mcp.sentry.dev/mcp',
      'mcp.sentry.dev',
      'ops@sentry.io',
      'see /var/log/sentry/errors',
      'sentrys',
      'sentry2',
      'Sentry-like',
    ])
      expect(names(text), text).toEqual([]);
    // The end of a sentence is still the name.
    expect(names('Check Sentry.')).toEqual(['sentry']);
  });

  // BUG tools.ts:53: the lookbehind stops a name after `.`, `/` and `@`, but the lookahead lets a following
  // `.` through, so a domain written without a scheme and without a subdomain is read as the service.
  it('leaves a name alone in an address written without a scheme or a subdomain', () => {
    expect(names('sentry.io')).toEqual([]);
    expect(names('Check sentry.io for new errors')).toEqual([]);
  });

  it('marks where the name is, so it can be highlighted', () => {
    const [found] = mentions('check Sentry now', knownTools([]));
    expect(found).toEqual({ name: 'sentry', start: 6, end: 12 });
    expect('check Sentry now'.slice(found?.start ?? 0, found?.end ?? 0)).toBe('Sentry');
  });

  it('never finds a server of our own whose name is an ordinary word', () => {
    const docs = server('docs');
    expect(toolOf('docs', [docs]).words).toEqual([]);
    expect(names('read the docs', [docs])).toEqual([]);
    expect(names('read the Docs', [docs])).toEqual([]);
  });

  it('finds a server with a name of its own, and does not read it as the service', () => {
    const eu = server('sentry-eu', { url: sentryUrl });
    const tools = knownTools([eu]);
    expect(mentions('check sentry-eu', tools)).toEqual([{ name: 'sentry-eu', start: 6, end: 15 }]);
    expect(named('sentry-eu and sentry-eu', tools)).toEqual(['sentry-eu', 'sentry-eu']);
  });

  it('tells two servers of the same service apart', () => {
    const tools = knownTools([server('sentry', { url: sentryUrl }), server('sentry-eu', { url: sentryUrl })]);
    expect(named('check Sentry', tools)).toEqual(['sentry']);
    expect(named('check sentry', tools)).toEqual(['sentry']);
    expect(named('check sentry-eu', tools)).toEqual(['sentry-eu']);
  });

  // BUG tools.ts:29-36: the service's words go to whichever server of it the list holds first, and a server
  // whose own name is the service's loses every word when it is not that one. So it can never be named in a
  // prompt, and the name the user types picks the other server.
  it('still finds the server that is called like the service when the list holds another one first', () => {
    const tools = knownTools([server('sentry-eu', { url: sentryUrl }), server('sentry', { url: sentryUrl })]);
    expect(named('check sentry', tools)).toEqual(['sentry']);
    expect(named('check Sentry', tools)).toEqual(['sentry']);
    expect(named('check sentry-eu', tools)).toEqual(['sentry-eu']);
  });
});

describe('noticing what the prompt names', () => {
  const tools = knownTools([]);
  const nothing = { integration: undefined, auto: false };

  it('picks an integration the user types into an empty prompt', () => {
    expect(noticeTool(nothing, 'Check for new errors', 'Check Sentry for new errors', tools)).toEqual({
      integration: 'sentry',
      auto: true,
    });
  });

  it('keeps it while the word stays, and gives it up when the word goes', () => {
    const picked = { integration: 'sentry', auto: true };
    expect(noticeTool(picked, 'Check Sentry', 'Check Sentry please', tools)).toEqual(picked);
    expect(noticeTool(picked, 'Check Sentry', 'Check the errors', tools)).toEqual({
      integration: undefined,
      auto: false,
    });
  });

  it('moves to the name that is left when the picked word is deleted', () => {
    const picked = { integration: 'sentry', auto: true };
    expect(noticeTool(picked, 'Check Sentry and PostHog', 'Check PostHog', tools)).toEqual({
      integration: 'posthog',
      auto: true,
    });
  });

  it('leaves a choice made by hand alone, also against a name already in the text', () => {
    const byHand = { integration: 'posthog', auto: false };
    expect(noticeTool(byHand, 'Check Sentry', 'Check Sentry', tools)).toEqual(byHand);
    expect(noticeTool(byHand, 'Check Sentry', 'Check Sentry and Figma', tools)).toEqual(byHand);
    // Nothing chosen by hand: a name that was already there is not a new choice.
    const noneByHand = { integration: undefined, auto: false };
    expect(noticeTool(noneByHand, 'Check Sentry', 'Check Sentry', tools)).toEqual(noneByHand);
    // A name the user types afterwards is one.
    expect(noticeTool(noneByHand, 'Check Sentry', 'Check Sentry and Figma', tools)).toEqual({
      integration: 'figma',
      auto: true,
    });
  });
});

describe('what an integration still needs', () => {
  const on = server('sentry', { url: sentryUrl });

  it('says what the button has to do', () => {
    expect(toolNeeds('sentry', [on])).toBeUndefined();
    expect(toolNeeds('github', [on])).toBe('Connect');
    expect(toolNeeds('sentry', [{ ...on, enabled: false }])).toBe('Turn on');
    expect(toolNeeds('sentry', [{ ...on, keyRejected: true }])).toBe('New key');
    // A server that is off is off before its key matters.
    expect(toolNeeds('sentry', [{ ...on, enabled: false, keyRejected: true }])).toBe('Turn on');
  });

  it('asks for nothing while there is no integration or the list is still loading', () => {
    expect(toolNeeds(undefined, [on])).toBeUndefined();
    expect(toolNeeds('sentry', undefined)).toBeUndefined();
  });
});
