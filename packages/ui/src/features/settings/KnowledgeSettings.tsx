import { InstructionsView, MemoryView } from '../../domains/agents/knowledge/MemoryView.tsx';
import { SkillsView } from '../../domains/agents/knowledge/SkillsView.tsx';

export function KnowledgeSettings() {
  return (
    <>
      <SkillsView />
      <InstructionsView />
      <MemoryView />
    </>
  );
}
