/**
 * The subset of ACP v1 wire types this client reads (agentclientprotocol.com/protocol/v1, 2026-12).
 * Everything is optional-tolerant: agents differ, and unknown fields/values are ignored.
 */

export interface AcpAuthMethod {
  id: string;
  name?: string;
  description?: string | null;
  /** 'agent' (default) uses `authenticate`; 'terminal' runs the CLI's own login in a terminal. */
  type?: 'agent' | 'terminal' | 'env_var' | string;
  args?: string[];
  env?: Record<string, string>;
}

export interface AcpInitializeResult {
  protocolVersion: number;
  _meta?: { steering?: { supported?: boolean } };
  agentCapabilities?: {
    loadSession?: boolean;
    sessionCapabilities?: {
      list?: object | null;
      resume?: object | null;
      close?: object | null;
      delete?: object | null;
      fork?: object | null;
    };
    auth?: { status?: object | null };
    mcpCapabilities?: { http?: boolean; sse?: boolean };
  };
  authMethods?: AcpAuthMethod[];
  agentInfo?: { name?: string; title?: string; version?: string };
}

export interface AcpMode {
  id: string;
  name?: string;
  description?: string | null;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string | null;
  type?: 'select' | 'boolean' | string;
  currentValue?: string | boolean;
  options?: Array<
    { value: string; name?: string } | { group: string; options: Array<{ value: string; name?: string }> }
  >;
}

export interface AcpSessionSetup {
  sessionId?: string;
  modes?: { currentModeId?: string; availableModes?: AcpMode[] } | null;
  configOptions?: AcpConfigOption[] | null;
  models?: { currentModelId?: string; availableModels?: Array<{ modelId: string; name?: string }> } | null;
}

export type AcpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'resource_link'; uri: string; name?: string }
  | { type: string; [k: string]: unknown };

export type AcpToolContent =
  | { type: 'content'; content: AcpContentBlock }
  | { type: 'diff'; path: string; oldText?: string | null; newText: string }
  | { type: 'terminal'; terminalId: string };

export interface AcpToolCallFields {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: 'pending' | 'in_progress' | 'completed' | 'failed' | string;
  content?: AcpToolContent[] | null;
  locations?: Array<{ path: string; line?: number | null }> | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  _meta?: Record<string, unknown>;
}

export type AcpSessionUpdate =
  | {
      sessionUpdate: 'user_message_chunk' | 'agent_message_chunk' | 'agent_thought_chunk';
      content: AcpContentBlock;
      messageId?: string;
    }
  | ({ sessionUpdate: 'tool_call' } & AcpToolCallFields)
  | ({ sessionUpdate: 'tool_call_update' } & AcpToolCallFields)
  | { sessionUpdate: 'plan'; entries: Array<{ content: string; status?: string; priority?: string }> }
  | { sessionUpdate: 'current_mode_update'; currentModeId: string }
  | { sessionUpdate: 'config_option_update'; configOptions: AcpConfigOption[] }
  | { sessionUpdate: 'session_info_update'; title?: string | null }
  | {
      sessionUpdate: 'usage_update';
      used: number;
      size: number;
      cost?: { amount: number; currency: string } | null;
    }
  | {
      sessionUpdate: 'subagent_update';
      sessionId: string;
      title?: string | null;
      description?: string | null;
      cwd?: string | null;
      capabilities?: { cancel?: object | null } | null;
      state?: {
        state: string;
        stopReason?: string | null;
        error?: { code?: number; message?: string } | null;
      } | null;
    }
  | {
      sessionUpdate: 'session_message' | 'session_message_chunk';
      messageId: string;
      senderSessionId?: string | null;
      recipientSessionId?: string | null;
      content?: AcpContentBlock[] | AcpContentBlock | null;
    }
  | { sessionUpdate: string; [k: string]: unknown };

export interface AcpPermissionParams {
  sessionId: string;
  toolCall: AcpToolCallFields;
  options: Array<{
    optionId: string;
    name: string;
    kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
  }>;
}

export type AcpPermissionOutcome = {
  outcome: { outcome: 'cancelled' } | { outcome: 'selected'; optionId: string };
};

export interface AcpAuthStatus {
  state: 'authenticated' | 'unauthenticated' | 'not_required' | 'unknown' | string;
  accounts?: Array<{ label: string; active?: boolean }>;
}
