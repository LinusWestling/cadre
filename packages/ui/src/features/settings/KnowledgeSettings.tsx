import { APP_NAME } from '@aieditor/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Disclosure, SettingsGroup } from '../../design/layout.tsx';
import { InstructionsView, MemoryView } from '../../domains/agents/knowledge/MemoryView.tsx';
import { PluginSkills } from '../../domains/agents/knowledge/PluginSkills.tsx';
import { SkillsView } from '../../domains/agents/knowledge/SkillsView.tsx';
import { usePlugins } from '../../domains/connectors/data.ts';
import type { PluginReview } from '../../domains/connectors/plugins.ts';
import { useApp } from '../../state/app.tsx';
import { overlays, useOverlays } from '../../state/overlays.ts';
import { PromptReviews, PromptSettings } from './PromptSettings.tsx';

function Topic({
  label,
  children,
  defaultOpen = false,
  keepMounted,
}: {
  label: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  keepMounted?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Disclosure label={label} open={open} keepMounted={keepMounted} onToggle={() => setOpen(!open)}>
      {children}
    </Disclosure>
  );
}

export function KnowledgeSettings({ preview }: { preview?: PluginReview }) {
  const { value: plugins, error } = usePlugins();
  const bundles =
    plugins?.filter((p) => p.manifest.skills.length && p.revision !== preview?.installed?.revision) ?? [];
  const { repo } = useApp();
  const { expandPrompts } = useOverlays();
  const promptLabel = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!expandPrompts) return;
    // Settings resets the page scroll on navigation. Reveal the shortcut target after that reset.
    const frame = requestAnimationFrame(() => {
      const button = promptLabel.current?.closest('button');
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [expandPrompts]);
  return (
    <>
      {preview && (
        <SettingsGroup title={preview.source === 'Installed' ? 'Bundled skills' : 'Review bundled skills'}>
          <PluginSkills manifest={preview.manifest} preview />
          <div className="settings-block">
            <button type="button" className="btn sm" onClick={() => overlays.openIntegrations()}>
              Back to plugin
            </button>
          </div>
        </SettingsGroup>
      )}
      <PromptReviews />
      <SettingsGroup title={repo ? `This repository · ${repo.name}` : 'This repository'} key={repo?.id}>
        {repo ? (
          <>
            <Topic label="Skills">
              <SkillsView scope="repo" />
            </Topic>
            <Topic label="Instruction files">
              <InstructionsView />
            </Topic>
            <Topic label="Repository memory" keepMounted>
              <MemoryView />
            </Topic>
          </>
        ) : (
          <div className="settings-block t2 sm">
            Open a repository to see its skills, instructions and memory.
          </div>
        )}
      </SettingsGroup>
      {!!bundles.length && (
        <SettingsGroup title={`${APP_NAME} plugin skills`}>
          {bundles.map((p) => (
            <PluginSkills key={p.revision} manifest={p.manifest} />
          ))}
        </SettingsGroup>
      )}
      {error && <div className="sm warn-t">Couldn’t load plugin skills. {error.message}</div>}
      <SettingsGroup title="On this computer">
        <Topic label="Installed skills">
          <SkillsView scope="user" />
        </Topic>
        <Topic
          defaultOpen={expandPrompts}
          label={
            <span className="stack gap-1" ref={promptLabel}>
              <span>{APP_NAME} prompts</span>
              <span className="t3 xs">Task tracking, model suggestions and prompt reviews.</span>
            </span>
          }
        >
          <PromptSettings />
        </Topic>
      </SettingsGroup>
    </>
  );
}
