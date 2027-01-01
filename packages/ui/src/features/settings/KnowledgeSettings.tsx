import { APP_NAME } from '@aieditor/shared';
import { SettingsGroup } from '../../design/layout.tsx';
import { MemoryView } from '../../domains/agents/knowledge/MemoryView.tsx';
import { SkillsView } from '../../domains/agents/knowledge/SkillsView.tsx';
import { useApp } from '../../state/app.tsx';
import { PromptReviews, PromptSettings } from './PromptSettings.tsx';

export function KnowledgeSettings() {
  const { repo } = useApp();
  return (
    <>
      <PromptReviews />
      <SettingsGroup title="Installed skills">
        <SkillsView />
      </SettingsGroup>
      {repo && <MemoryView key={repo.id} repo={repo} />}
      <SettingsGroup title={`${APP_NAME} prompts`}>
        <PromptSettings />
      </SettingsGroup>
    </>
  );
}
