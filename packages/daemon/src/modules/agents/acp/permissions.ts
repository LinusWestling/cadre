import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { HUB_MCP_NAME, type PermissionKind, type PermissionRequest } from '@aieditor/shared';
import { RpcFailure } from '../../../core/errors.ts';
import { isWithin } from '../../../core/paths.ts';
import type { Transcript } from './transcript.ts';
import type { AcpPermissionOutcome, AcpPermissionParams } from './types.ts';

const permKind = (call: AcpPermissionParams['toolCall'], cwd: string): PermissionKind => {
  const k = call.kind ?? '';
  const title = (call.title ?? '').toLowerCase();
  if (title.startsWith('mcp__') || title.includes(HUB_MCP_NAME)) return 'mcp';
  if (k === 'execute') return 'shell';
  if (k === 'fetch') return 'network';
  const outside = (call.locations ?? []).some((l) => path.isAbsolute(l.path) && !isWithin(cwd, l.path));
  if (outside) return 'outside-repo';
  if (k === 'edit' || k === 'delete' || k === 'move') return 'edit';
  return 'other';
};

function permDetail(call: AcpPermissionParams['toolCall'], cwd: string): PermissionRequest['detail'] {
  const raw = (call.rawInput ?? {}) as Record<string, unknown>;
  const d: PermissionRequest['detail'] = {};
  const cmd = raw.command ?? raw.cmd;
  if (typeof cmd === 'string') d.command = cmd;
  else if (Array.isArray(cmd)) d.command = cmd.map(String).join(' ');
  if (typeof raw.cwd === 'string') d.cwd = raw.cwd;
  else if (d.command) d.cwd = cwd;
  if (typeof raw.url === 'string') d.url = raw.url;
  const paths = (call.locations ?? []).map((l) =>
    isWithin(cwd, l.path) ? path.relative(cwd, l.path) : l.path,
  );
  if (paths.length) d.paths = paths;
  // Plan approval ("Ready to code?"): the card shows the CLI's own choices.
  if (call.kind === 'switch_mode') d.tool = 'switch_mode';
  return d;
}

const kindToAcp = (k: string | undefined): string | undefined => (k === 'hub' || k === 'agent' ? 'other' : k);

export class AcpPermissions {
  #pending = new Map<
    string,
    { resolve: (o: AcpPermissionOutcome) => void; t: Transcript; toolCallId?: string }
  >();

  get hasPending(): boolean {
    return this.#pending.size > 0;
  }

  request(p: AcpPermissionParams, t: Transcript | undefined, cwd: string): Promise<AcpPermissionOutcome> {
    if (!t) return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    if (p.toolCall?.toolCallId) t.ensureTool(p.toolCall);
    const toolCallId = p.toolCall?.toolCallId;
    const known = toolCallId ? t.toolCall(toolCallId) : undefined;
    if (t.sink.isYolo?.()) {
      // Yolo applies to this session only. Never persist an allow-always rule for future work.
      const once = p.options?.find((o) => o.kind === 'allow_once');
      if (!once) return Promise.resolve({ outcome: { outcome: 'cancelled' } });
      return Promise.resolve({ outcome: { outcome: 'selected', optionId: once.optionId } });
    }
    // The agent asking before it calls aieditor's own hub tools is a second prompt for what the hub
    // already asks about itself (spawn_session raises the spawn card, the rest only touch the user's
    // own sessions). Say yes here so the user answers once.
    if (known?.kind === 'hub' && known.title.toLowerCase().includes(HUB_MCP_NAME.toLowerCase())) {
      const yes =
        p.options?.find((o) => o.kind === 'allow_once') ?? p.options?.find((o) => o.kind === 'allow_always');
      if (yes) return Promise.resolve({ outcome: { outcome: 'selected', optionId: yes.optionId } });
    }
    t.awaitingPermission(toolCallId);
    const id = randomUUID();
    const req: Omit<PermissionRequest, 'sessionId'> = {
      id,
      ...(toolCallId ? { toolCallId } : {}),
      title: p.toolCall?.title || known?.title || 'Permission needed',
      kind: permKind({ ...p.toolCall, kind: p.toolCall?.kind ?? kindToAcp(known?.kind) }, cwd),
      detail: permDetail(p.toolCall ?? { toolCallId: '' }, cwd),
      options: (p.options ?? []).map((o) => ({ id: o.optionId, kind: o.kind, label: o.name })),
      source: 'acp',
      createdAt: new Date().toISOString(),
    };
    return new Promise((resolve) => {
      this.#pending.set(id, { resolve, t, ...(toolCallId ? { toolCallId } : {}) });
      t.sink.permission(req);
      t.sink.state('waiting', 'needs you');
    });
  }

  respond(requestId: string, optionId: string): void {
    const p = this.#pending.get(requestId);
    if (!p) throw new RpcFailure('not_found', 'no such permission request');
    this.#pending.delete(requestId);
    p.resolve({ outcome: { outcome: 'selected', optionId } });
  }

  cancelAll() {
    for (const [id, p] of this.#pending) {
      p.resolve({ outcome: { outcome: 'cancelled' } });
      p.t.sink.permissionGone(id, 'cancelled');
    }
    this.#pending.clear();
  }
}
