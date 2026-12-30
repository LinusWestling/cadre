import { APP_NAME } from '@aieditor/shared';
import { usePref } from '../design/hooks/usePref.ts';
export type PlanMode = 'todos' | 'notes' | 'board';
export function usePlanMode() {
  return usePref<PlanMode>(`${APP_NAME}.plan.mode`, 'todos', (v) =>
    v === 'notes' || v === 'board' ? v : 'todos',
  );
}
