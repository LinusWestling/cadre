import type { AgentBackendInfo } from '@aieditor/shared';
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../../design/index.ts';
import { reducedMotion } from '../../../design/motion.ts';
import { knownTools, mentions, toolOf } from '../../../domains/connectors/tools.ts';
import { TextArea } from '../../../domains/TextArea.tsx';
import { AutomationAgent } from './AutomationAgent.tsx';
import { IntegrationMenu, IntegrationPill } from './IntegrationPill.tsx';
import { type Draft, writePrompt } from './model.ts';
import { Pick } from './parts.tsx';
import type { useToolSetup } from './useToolSetup.tsx';

/** The logo lifts from the word into its place in the box. */
function flyMark(word: Element, mark: Element) {
  const from = word.getBoundingClientRect();
  const to = mark.getBoundingClientRect();
  const x = from.x - to.x;
  const y = from.y - to.y;
  return mark.animate(
    [
      { transform: `translate(${x}px,${y}px) scale(1.25)`, opacity: 0.2 },
      { transform: `translate(${x * 0.4}px,${y * 0.75}px) scale(1.25)`, opacity: 1, offset: 0.45 },
      { transform: 'none' },
    ],
    { duration: 420, easing: 'cubic-bezier(.3,.7,.2,1)' },
  );
}

/** What runs, with everything about how on its lower edge. */
export function PromptBox({
  draft,
  agents,
  repos,
  tools,
  name,
  onChange,
}: {
  draft: Draft;
  agents: AgentBackendInfo[] | null;
  repos: readonly { id: string; label: string }[];
  tools: ReturnType<typeof useToolSetup>;
  /** A name field at the top of the box. */
  name?: ReactNode;
  /** A change on top of what the draft is by then: connecting an integration can take a while. */
  onChange: (change: (draft: Draft) => Draft) => void;
}) {
  const { connectors } = tools;
  const known = useMemo(() => knownTools(connectors), [connectors]);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  /** Opened from the pill, or by the @ at this place in the text. */
  const [menu, setMenu] = useState<{ at?: number }>();
  const { integration, auto, prompt } = draft;

  const arrived = useRef(integration);
  useLayoutEffect(() => {
    if (arrived.current === integration) return;
    arrived.current = integration;
    const word = box.current?.querySelector('mark');
    const mark = box.current?.querySelector('.auto-tool .cn-mark');
    if (!auto || !word || !mark?.animate || reducedMotion()) return;
    const flight = flyMark(word, mark);
    return () => flight.cancel();
  }, [integration, auto]);

  const back = () => (menu?.at === undefined ? pill.current : field.current)?.focus();
  const pick = (next: string | undefined) => {
    const at = menu?.at;
    // The name takes the place of the @ that asked for it.
    const named = ({ prompt: text }: Draft) =>
      at !== undefined && next && text[at] === '@'
        ? text.slice(0, at) + toolOf(next, connectors).label + text.slice(at + 1)
        : text;
    onChange((d) => ({ ...d, prompt: named(d), integration: next, auto: false }));
    back();
  };

  const parts: ReactNode[] = [];
  let end = 0;
  for (const m of mentions(prompt, known)) {
    if (m.name !== integration) continue;
    parts.push(prompt.slice(end, m.start), <mark key={m.start}>{prompt.slice(m.start, m.end)}</mark>);
    end = m.end;
  }
  parts.push(prompt.slice(end));

  return (
    <div className="auto-box" ref={box}>
      {name}
      <div className="auto-prompt">
        <div ref={highlight} aria-hidden="true">
          {parts}
          {'\n'}
        </div>
        <TextArea
          ref={field}
          aria-label="Prompt"
          placeholder="What should the agent do?"
          required
          maxLength={16000}
          value={prompt}
          onScroll={(e) => {
            if (highlight.current) highlight.current.scrollTop = e.currentTarget.scrollTop;
          }}
          onChange={(e) => {
            const { value, selectionEnd } = e.currentTarget;
            onChange((d) => writePrompt(d, value, known));
            const typed =
              value.length === prompt.length + 1 && /(?:^|\s)@$/.test(value.slice(0, selectionEnd));
            if (typed && connectors) setMenu({ at: selectionEnd - 1 });
          }}
          data-testid="automation-prompt"
        />
      </div>
      <div className="auto-pills">
        <IntegrationPill
          ref={pill}
          name={integration}
          connectors={connectors}
          open={!!menu}
          onOpen={() => setMenu(menu ? undefined : {})}
        />
        <AutomationAgent
          agents={agents}
          draft={draft}
          onChange={(patch) => onChange((d) => ({ ...d, ...patch }))}
        />
        <span className="auto-repo">
          <Icon name="read" size="s" />
          <Pick
            aria-label="Repository"
            value={draft.repoId}
            onChange={(e) => {
              const repoId = e.currentTarget.value;
              onChange((d) => ({ ...d, repoId }));
            }}
          >
            {!repos.some((r) => r.id === draft.repoId) && (
              <option value={draft.repoId} disabled>
                Choose repository
              </option>
            )}
            {repos.map((repo) => (
              <option key={repo.id} value={repo.id}>
                {repo.label}
              </option>
            ))}
          </Pick>
        </span>
      </div>
      <span className="vh" role="status">
        {auto && integration ? `${toolOf(integration, connectors).label} selected` : ''}
      </span>
      {menu && connectors && (
        <IntegrationMenu
          anchor={pill.current}
          name={integration}
          connectors={connectors}
          onPick={pick}
          onSetup={(next) => tools.prepare(next, pick)}
          onClose={() => {
            setMenu(undefined);
            back();
          }}
        />
      )}
    </div>
  );
}
