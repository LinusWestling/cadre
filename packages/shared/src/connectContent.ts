import type { MethodName } from './methods.ts';

/**
 * How one frame travels. `ordered` keeps the exact order of a direct connection. `bulk` is only for request-scoped
 * content whose order cannot matter to a live view. Anything not listed here is ordered and uncompressed.
 */
export interface ConnectTravel {
  lane: 'ordered' | 'bulk';
  /** From 4 KiB, always alone in its own compression context. Never for a reply that can carry a credential. */
  compress?: boolean;
  /** Waits for earlier bulk frames with the same key, such as Stop after a prompt with an image. */
  after?: string;
}

const listed: ConnectTravel = { lane: 'ordered', compress: true };
const text: ConnectTravel = { lane: 'bulk', compress: true };
const binary: ConnectTravel = { lane: 'bulk' };

const replies: Partial<Record<MethodName, ConnectTravel>> = {
  'session.get': listed,
  'session.list': listed,
  'session.listPage': listed,
  'git.status': listed,
  'git.trackedDiff': text,
  'fs.list': text,
  'fs.read': text,
};

/** The images here are already compressed. */
const textual = /^(?:text\/|application\/(?:json|xml|javascript|x-ndjson)\b|image\/svg\+xml)/;

/** Desktop: the successful reply to this method. Errors are always ordered and uncompressed. */
export function connectReplyTravel(method: string, result?: unknown): ConnectTravel {
  if (method === 'session.fileData') {
    const { mimeType } = (result ?? {}) as { mimeType?: unknown };
    return typeof mimeType === 'string' && textual.test(mimeType) ? text : binary;
  }
  return (Object.hasOwn(replies, method) && replies[method as MethodName]) || { lane: 'ordered' };
}

/** Phone: a request. Nothing a phone sends is compressed. */
export function connectRequestTravel(method: string, params?: unknown): ConnectTravel {
  const { sessionId, images } = (params ?? {}) as { sessionId?: unknown; images?: unknown };
  const attached = method === 'session.prompt' && Array.isArray(images) && images.length > 0;
  return {
    lane: attached ? 'bulk' : 'ordered',
    ...(typeof sessionId === 'string' ? { after: sessionId } : {}),
  };
}
