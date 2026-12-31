/**
 * Wire protocol over the single WebSocket (`/ws`). Same for the desktop UI and the phone (D8).
 *
 * 1. Client opens `/ws` and sends `hello` within 5 s. No token in the URL.
 *    - desktop: `token` = the per-launch desktop token handed over by the Electron shell.
 *    - device:  `token` = the device token from pairing, or `pairing` to pair now.
 * 2. Daemon answers `welcome` (role decides which methods/topics are allowed) or closes 4401.
 * 3. Then `req`/`res` (correlated by id) and `event` frames.
 */

import type { AppInfo, ClientRole } from './domain/system.ts';
import type { EventMap, EventTopic } from './events.ts';
import type { MethodName } from './methods.ts';

export const PROTOCOL_VERSION = 2;
export const WS_PATH = '/ws';
export const HELLO_TIMEOUT_MS = 5000;

export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'bad_request'
  | 'not_found'
  | 'not_implemented'
  | 'conflict'
  | 'unsupported'
  | 'git_failed'
  | 'not_a_repo'
  | 'agent_failed'
  | 'rate_limited'
  | 'internal';

export interface RpcError {
  code: ErrorCode;
  message: string;
  data?: unknown;
}

export interface ClientHello {
  type: 'hello';
  protocol: number;
  token?: string;
  pairing?: { code: string; deviceName: string; kind: 'installed-app' | 'browser' };
}

export interface ServerWelcome {
  type: 'welcome';
  protocol: number;
  role: ClientRole;
  app: AppInfo;
  /** Supports consecutive request parts and deduplicated clientSendId retries. */
  requestParts?: boolean;
  deviceId?: string;
  /** Only in the welcome that completes pairing. The device stores it; the daemon keeps a hash. */
  deviceToken?: string;
}

/**
 * Sent to a pairing phone after a valid code, before `welcome`: the desktop must confirm that
 * both screens show the same words (ob-pair, ph-confirm). `welcome` follows on confirm; a reject
 * closes with 4403.
 */
export interface ServerPairing {
  type: 'pairing';
  pairingId: string;
  words: string[];
  expiresAt: string;
  /** The computer's name, so the phone can say where to confirm. */
  hostname?: string;
}

export interface RpcRequest {
  type: 'req';
  id: number;
  method: MethodName;
  params: unknown;
}

export type RpcResponse =
  | { type: 'res'; id: number; ok: true; result: unknown }
  | { type: 'res'; id: number; ok: false; error: RpcError };

export interface EventFrame<T extends EventTopic = EventTopic> {
  type: 'event';
  topic: T;
  data: EventMap[T];
  seq: number;
}

// One contiguous request per authenticated socket, never continued after a reconnect.
export const REQUEST_PART_CHARS = 192 * 1024;
export type ClientFrame = ClientHello | RpcRequest | { type: 'part'; data: string; more: boolean };
export type ServerFrame = ServerWelcome | ServerPairing | RpcResponse | EventFrame;

/** WebSocket close codes used by the daemon. */
export const CLOSE = {
  unauthorized: 4401,
  forbidden: 4403,
  protocol: 4400,
  revoked: 4410,
  /** Too many failed hellos from this client; retry later (the reason says when). */
  rateLimited: 4429,
} as const;

/** HTTP routes besides the UI's static files. */
export const HTTP = {
  health: '/api/health',
  /** Signed, path-scoped file URLs for the preview tab. */
  files: '/api/files/',
  /** Signed URLs for images attached to a chat message. */
  sessionImages: '/api/session-images/',
  /** Signed URLs for local files opened from a chat message. */
  sessionFiles: '/api/session-files/',
  /** Empty document that supplies the inherited policy of the desktop's HTML sandbox. */
  chatHtmlFrame: '/api/chat-html-frame',
  /** Claude native hooks (loopback only + per-session token). */
  claudeHooks: '/hooks/claude/',
  /**
   * The address in the pairing QR. It is wire format: the iPhone app, installed builds included, takes a direct
   * address only when its path is exactly `/install`. Opened in a browser it only says to use that app.
   */
  install: '/install',
} as const;
