import type { PermissionRequest, SessionSummary } from '@aieditor/shared';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildTree } from '../../../domains/sessions/list.ts';
import { anchorPermissions, sidebarSessions } from '../../../domains/sessions/subagents.ts';
import { directBranches } from '../AgentMap.tsx';
import { writeRepoFolds } from '../scope.ts';
import { RepositoryGroup } from './RepositoryGroup.tsx';
import { type RowEnv, SessionRow } from './SessionRow.tsx';
import { useSidebarState } from './useSidebarState.ts';

vi.mock('../../../design/hooks/usePref.ts', () => ({
  usePref: (_key: string, fallback: string) => [fallback, vi.fn()],
}));

vi.mock('../../../domains/sessions/components/PermissionButtons.tsx', () => ({
  usePermissionAnswer: () => ({ answer: vi.fn(), sent: null, failed: false }),
  AnswerFailed: () => null,
}));

const at = '2026-12-26T14:00:00.000Z';
const makeSession = (id: string, patch: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  repoId: 'repo',
  worktreePath: '/repo',
  title: id,
  state: 'idle',
  provider: 'claude',
  backend: 'claude-native',
  mode: 'accept-edits',
  origin: 'user',
  depth: 0,
  autoDelegate: false,
  createdAt: at,
  updatedAt: at,
  ...patch,
});
const title = 'Compare the full desktop session title at narrow widths with the widest model label';
const parent = makeSession('parent', { title, model: 'claude-opus-5-5', effort: 'high' });
const child = makeSession('Hub child', { parentId: parent.id, origin: 'hub', state: 'running' });
const agent = makeSession('Sub-agent row', { parentId: parent.id, origin: 'subagent', state: 'running' });
const approval: PermissionRequest = {
  id: 'approval',
  sessionId: child.id,
  kind: 'shell',
  source: 'acp',
  title: 'Run a command',
  detail: { command: 'npm test' },
  options: [
    { id: 'allow', kind: 'allow_once', label: 'Allow once' },
    { id: 'deny', kind: 'reject_once', label: 'Deny' },
  ],
  createdAt: at,
};

const noop = () => {};
function Branch({
  every,
  selected = parent.id,
  expanded,
  requests = [],
  spawnId,
  leaving,
}: {
  every: SessionSummary[];
  selected?: string;
  expanded?: boolean;
  requests?: PermissionRequest[];
  spawnId?: string;
  leaving?: string;
}) {
  const byId = new Map(every.map((s) => [s.id, s]));
  const sidebar = useSidebarState(selected, byId);
  const perms = anchorPermissions(requests, byId);
  const approvals = spawnId ? [...perms, { sessionId: spawnId, createdAt: at }] : perms;
  const env: RowEnv = {
    handoffs: new Set(),
    every,
    ranks: new Map(),
    byBackend: new Map(),
    selected,
    perms,
    requests: new Map(requests.map((p) => [p.id, p])),
    approvals,
    permSet: new Set(approvals.map((p) => p.sessionId)),
    byId,
    autoResumes: new Map(),
    tags: new Map(),
    now: Date.parse(at),
    q: '',
    repoName: new Map(),
    kidsOpen: expanded === undefined ? sidebar.kidsOpen : () => expanded,
    finOpen: sidebar.finOpen,
    toggleKids: sidebar.toggleKids,
    toggleFinished: sidebar.toggleFinished,
    onSelect: noop,
    onPress: noop,
    onCancelPress: noop,
    reviewApproval: noop,
    onArchive: noop,
    onUnarchive: noop,
    onDelete: noop,
    picked: null,
    togglePick: noop,
    onArchiveFinished: noop,
    leaving: new Set(leaving ? [leaving] : []),
    openMenu: noop,
  };
  return createElement(SessionRow, {
    env,
    tree: buildTree(sidebarSessions(every)),
    s: every[0]!,
    depth: 0,
    inArchive: false,
    matchedAbove: false,
  });
}

describe('desktop session cards', () => {
  it('says it is being archived and offers nothing else meanwhile', () => {
    const html = renderToStaticMarkup(createElement(Branch, { every: [parent], leaving: parent.id }));
    expect(html).toContain('Archiving…');
    expect(html).toContain(' leaving"');
    expect(html).not.toContain('data-testid="session-archive"');
  });

  it('starts a branch collapsed with the full title, model, effort and both kinds of subs counted', () => {
    const html = renderToStaticMarkup(createElement(Branch, { every: [parent, child, agent] }));
    expect(html).toContain('class="sx-node folded multi"');
    expect(html).toContain('class="sx-row t-run on"');
    expect(html).toContain(`>${title}</button>`);
    expect(html).toContain('Opus 5.5');
    expect(html).toContain('Effort </span>high');
    expect(html).toContain('2 of 2 active · 1 sub-session, 1 sub-agent');
    expect(html).toMatch(/aria-expanded="false" aria-controls="([^"]+)"[^>]+data-testid="subs-toggle"/);
    const id = html.match(/aria-expanded="false" aria-controls="([^"]+)"[^>]+data-testid="subs-toggle"/)?.[1];
    expect(html).toContain(`class="sx-kids" role="group" id="${id}" hidden`);
    expect(html).not.toContain('>Hub child</button>');
    expect(html).not.toContain('>Sub-agent row</button>');
  });

  it('stacks sub-sessions and sub-agents below their parent and marks the selected child', () => {
    const html = renderToStaticMarkup(
      createElement(Branch, { every: [parent, child, agent], selected: child.id, expanded: true }),
    );
    expect(html).toMatch(/aria-level="2" aria-selected="true"[^>]+>Hub child<\/button>/);
    expect(html).toMatch(/aria-expanded="true"[^>]+data-testid="subs-toggle"/);
    expect(html).toMatch(/aria-level="2" aria-selected="false"[^>]+>Sub-agent row<\/button>/);
    expect(html).toContain('0 subs');
  });

  it('shows finished sessions on the first expansion, with an explicit default effort', () => {
    const finished = { ...child, state: 'done' as const };
    const html = renderToStaticMarkup(createElement(Branch, { every: [parent, finished], expanded: true }));
    expect(html).toContain('>Hub child</button>');
    expect(html).toContain('Default effort');
  });

  it('unfolds a session with only sub-agents, and guesses no effort for them', () => {
    const fold = renderToStaticMarkup(createElement(Branch, { every: [parent, agent] }));
    expect(fold).toContain('1 of 1 active · 1 sub-agent');
    expect(fold).toContain('data-testid="subs-toggle"');
    const html = renderToStaticMarkup(createElement(Branch, { every: [parent, agent], expanded: true }));
    expect(html).toContain('>Sub-agent row</button>');
    expect(html).not.toContain('Default effort');
  });

  it('offers no Archive on a working sub-agent: only its parent can stop it', () => {
    const acts = (child: SessionSummary) =>
      renderToStaticMarkup(createElement(Branch, { every: [parent, child], expanded: true })).split(
        'data-testid="session-archive"',
      ).length - 1;
    expect(acts(agent)).toBe(1);
    expect(acts({ ...agent, state: 'done' })).toBe(2);
  });

  it('shows a sub-agent’s own request on its row', () => {
    const request = { ...approval, sessionId: agent.id };
    const html = renderToStaticMarkup(
      createElement(Branch, { every: [parent, agent], requests: [request], expanded: true }),
    );
    expect(html).toContain('>Allow once</button>');
  });

  it('keeps a selected child and its approval discoverable after the branch closes', () => {
    const html = renderToStaticMarkup(
      createElement(Branch, {
        every: [parent, child],
        selected: child.id,
        requests: [approval],
        expanded: false,
      }),
    );
    expect(html).toContain('contains selected session');
    expect(html).toContain('class="sx-row t-need"');
    expect(html).toContain('1 sub needs approval');
    expect(html).not.toContain('>Hub child</button>');
  });

  it('offers inline Allow once only for a tool request owned by the selected session', () => {
    const render = (request: PermissionRequest) =>
      renderToStaticMarkup(createElement(Branch, { every: [parent, agent], requests: [request] }));
    const own = { ...approval, sessionId: parent.id };
    expect(render(own)).toContain('Needs approval');
    expect(render(own)).toContain('>Allow once</button>');
    expect(render({ ...own, detail: { tool: 'switch_mode' } })).not.toContain('inline-ask');
    const question: PermissionRequest = { ...own, kind: 'question', questions: [] };
    expect(render(question)).toContain('Question');
    expect(render(question)).not.toContain('inline-ask');
    expect(render({ ...own, sessionId: agent.id })).not.toContain('inline-ask');
  });

  it('routes a spawn approval to the parent chat without inline tool controls', () => {
    const html = renderToStaticMarkup(createElement(Branch, { every: [parent], spawnId: parent.id }));
    expect(html).toContain('Needs approval');
    expect(html).toContain('Start a sub-session');
    expect(html).not.toContain('inline-ask');
  });

  it('uses the stopped card treatment when a stopped session has no live process', () => {
    const stopped = { ...parent, state: 'stopped' as const, statusLine: 'Interrupted on exit' };
    const html = renderToStaticMarkup(createElement(Branch, { every: [stopped], selected: 'other' }));
    expect(html).toContain('class="sx-row t-bad"');
    expect(html).toContain('Stopped');
    expect(html).toContain('Interrupted on exit');
  });
});

it('keeps repository attention and New controls available when the framed group is folded', () => {
  const html = renderToStaticMarkup(
    createElement(
      RepositoryGroup,
      {
        name: 'Repository',
        folder: true,
        current: true,
        folded: true,
        needs: true,
        running: false,
        summary: '1 needs you',
        onToggle: noop,
        onNew: noop,
        onReview: noop,
        draft: null,
      },
      'Hidden session',
    ),
  );
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('Repository, contains selected session');
  expect(html).toContain('1 needs you in Repository, review next approval');
  expect(html).toContain('New session in Repository');
  expect(html).not.toContain('Hidden session');
});

function ApprovalShortcut() {
  const target = makeSession('Approval target', { parentId: child.id, state: 'waiting' });
  const byId = new Map([parent, child, target].map((s) => [s.id, s]));
  // Advance one interaction per render, without relying on selection effects firing again.
  const ui = useSidebarState(target.id, byId);
  const [step, advance] = useState(0);
  if (step === 0) {
    ui.foldGroup(target.repoId, true);
    ui.filter.setQuery('Compare');
  } else if (step === 1) {
    ui.toggleKids(child.id, false);
    ui.toggleKids(parent.id, false);
  } else if (step === 2) {
    expect(ui.q).toBe('compare');
    expect(ui.kidsOpen(child.id)).toBe(false);
    ui.revealApproval(target.id);
  } else {
    expect(ui.q).toBe('');
    expect(ui.repoFolds[target.repoId]?.open).toBe(true);
    expect(ui.kidsOpen(parent.id)).toBe(true);
    expect(ui.kidsOpen(child.id)).toBe(true);
    return 'visible';
  }
  advance(step + 1);
  return null;
}

it('clears a nonmatching search and reveals the already-selected approval across both fold states', () => {
  expect(renderToStaticMarkup(createElement(ApprovalShortcut))).toBe('visible');
});

it('maps the session’s live hub children and sub-agents without archived or nested rows', () => {
  const nested = makeSession('nested', { parentId: child.id });
  expect(
    directBranches([parent, child, agent, nested, { ...child, id: 'old', archived: true }], parent.id),
  ).toEqual([child, agent]);
});

function RestoredFolds() {
  const ui = useSidebarState(parent.id, new Map([[parent.id, parent]]));
  expect(ui.repoFolds[parent.repoId]).toEqual({ open: false, revealedFor: parent.id });
  expect(ui.repoFolds.other?.open).toBe(true);
  return null;
}

it('restores individual choices without reopening a folded repo for the initial selection', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    setItem: (k: string, v: string) => storage.set(k, v),
    getItem: (k: string) => storage.get(k) ?? null,
  });
  try {
    writeRepoFolds({ [parent.repoId]: true, other: false });
    renderToStaticMarkup(createElement(RestoredFolds));
  } finally {
    vi.unstubAllGlobals();
  }
});
