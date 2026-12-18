import { useApp } from '../../state/app.tsx';
import { overlays } from '../../state/overlays.ts';
import { useAgentList } from '../agents/data.ts';
import { setupReady } from './logic.ts';

/** Recovery beside empty Review and Preview states, using the same setup surface as the draft. Nothing once an agent is ready. */
export function SetupActions() {
  const { api } = useApp();
  const { agents } = useAgentList();
  if (api.role !== 'desktop' || !agents || agents.some(setupReady)) return null;
  return (
    <button type="button" className="btn pri" onClick={overlays.openOnboarding}>
      Set up an agent
    </button>
  );
}
