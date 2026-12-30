import { useApiContext } from '../../src/api/context.ts';

// Vite substitute for the shell. The browser fixture never opens a daemon connection.
export function useApp() {
  return {
    ...useApiContext(),
    repo: { id: document.body.dataset.repo ?? 'checkout' },
    setRepo: (repo: { id: string }) => {
      document.body.dataset.repo = repo.id;
    },
    setTab: (tab: string) => {
      document.body.dataset.tab = tab;
    },
  };
}
export const useAppOptional = useApp;
