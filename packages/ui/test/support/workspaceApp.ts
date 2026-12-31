import { useApiContext } from '../../src/api/context.ts';
import { type AppearancePatch, defaults, mergeAppearance } from '../../src/state/appearance.ts';

// Vite substitute for the shell. The browser fixture never opens a daemon connection.
export function useApp() {
  return {
    ...useApiContext(),
    repos: [{ id: 'repo', name: 'Shop' }],
    labelOf: (repo: { name: string }) => repo.name,
    // The last saved patch, as the real provider publishes it.
    appearance: mergeAppearance(defaults, JSON.parse(document.body.dataset.look ?? '{}')),
    commitAppearance: async (patch: AppearancePatch) => {
      document.body.dataset.look = JSON.stringify(patch);
      document.body.dataset.applied = 'yes';
    },
    repo: document.querySelector('.phone.app') ? null : { id: document.body.dataset.repo ?? 'checkout' },
    setRepo: (repo: { id: string }) => {
      document.body.dataset.repo = repo.id;
    },
    setTab: (tab: string) => {
      document.body.dataset.tab = tab;
    },
  };
}
export const useAppOptional = useApp;
