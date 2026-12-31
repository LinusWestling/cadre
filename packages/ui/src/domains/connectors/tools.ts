import type { Connector } from '@aieditor/shared';
import { connectorCatalog, entryOf, installedEntry } from './catalog.ts';

/** An integration as the user knows it: a connected server, or a service that can be connected. */
export interface Tool {
  /** The server's name in Integrations; for a service that is not connected, the name it will get. */
  name: string;
  label: string;
  /** How it is written in a text. */
  words: readonly string[];
}

/** Also an ordinary word, so only the capitalised name means the service. */
const ORDINARY = new Set(['Linear']);

const brandWords = (label: string) => (ORDINARY.has(label) ? [label] : [label, label.toLowerCase()]);
/** `web` or `docs` is a word in many prompts; `sentry-eu` is not. */
const distinct = (name: string) => /[A-Z0-9_-]/.test(name);

export function toolOf(name: string, connectors: readonly Connector[] | undefined): Tool {
  const connector = connectors?.find((c) => c.name === name);
  const entry = connector ? entryOf(connector) : connectorCatalog.find((e) => e.id === name);
  if (!entry) return { name, label: name, words: distinct(name) ? [name] : [] };
  // A second server of the same service keeps its own name, so the two can be told apart.
  const own = name.toLowerCase() === entry.id;
  // The service's words mean the server called like it, else the first one.
  const namesake = connectors?.find((c) => c.name.toLowerCase() === entry.id && entryOf(c) === entry);
  const first = !connector || !connectors || (namesake ?? installedEntry(entry, connectors)) === connector;
  return {
    name,
    label: own ? entry.name : name,
    words: [...(distinct(name) && !own ? [name] : []), ...(first ? brandWords(entry.name) : [])],
  };
}

export function knownTools(connectors: readonly Connector[] | undefined): Tool[] {
  const mine = (connectors ?? []).map((c) => toolOf(c.name, connectors));
  const others = connectorCatalog.filter((entry) => !installedEntry(entry, connectors ?? []));
  return [...mine, ...others.map((entry) => toolOf(entry.id, connectors))];
}

export interface Mention {
  name: string;
  start: number;
  end: number;
}

const literal = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every known tool in a text, in order. */
export function mentions(text: string, tools: readonly Tool[]): Mention[] {
  const byWord = new Map(tools.flatMap((tool) => tool.words.map((word) => [word, tool.name] as const)));
  if (!byWord.size) return [];
  const words = [...byWord.keys()].sort((a, b) => b.length - a.length).map(literal);
  const found = text.matchAll(new RegExp(`(?<![\\w/@.-])(?:${words.join('|')})(?![\\w-]|\\.\\w)`, 'g'));
  return [...found].map((m) => ({
    name: byWord.get(m[0]) ?? '',
    start: m.index,
    end: m.index + m[0].length,
  }));
}

/** The integration of a prompt. `auto`: the text named it, so removing the word takes it away again. */
export interface ToolPick {
  integration: string | undefined;
  auto: boolean;
}

/** After an edit: a tool the edit names is picked, unless there is one. What the text named before stays as chosen. */
export function noticeTool(pick: ToolPick, before: string, after: string, tools: readonly Tool[]): ToolPick {
  const named = mentions(after, tools).map((m) => m.name);
  if (pick.integration) {
    if (!pick.auto || named.includes(pick.integration)) return pick;
    return { integration: named[0], auto: !!named[0] };
  }
  const old = new Set(mentions(before, tools).map((m) => m.name));
  const added = named.find((name) => !old.has(name));
  return added ? { integration: added, auto: true } : pick;
}

/** What is left to do before an agent can use it, as the button says it. */
export function toolNeeds(name: string | undefined, connectors: readonly Connector[] | undefined) {
  if (!name || !connectors) return;
  const connector = connectors.find((c) => c.name === name);
  if (!connector) return 'Connect';
  if (!connector.enabled) return 'Turn on';
  return connector.keyRejected ? 'New key' : undefined;
}
