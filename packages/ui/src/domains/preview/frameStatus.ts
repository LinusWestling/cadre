export type DocumentSignal = {
  phase: 'connecting' | 'loading' | 'ready' | 'failed' | 'runtime' | 'path';
  status?: number;
  path?: string;
};
export interface PageState {
  phase: 'connecting' | 'loading' | 'ready' | 'failed' | 'cancelled';
  since: number;
  path: string;
  error?: string;
  runtime?: boolean;
}

export const initialPage = (since: number): PageState => ({ phase: 'connecting', since, path: '' });

export function documentChange(page: PageState, event: DocumentSignal, now: number): PageState {
  if (page.phase === 'cancelled') return page;
  const path = event.path ?? page.path;
  switch (event.phase) {
    case 'connecting':
      return { ...initialPage(now), path };
    case 'path':
      return { ...page, path };
    case 'runtime':
      return { ...page, runtime: true };
    case 'failed':
      return {
        ...page,
        path,
        phase: 'failed',
        error:
          event.status === 502
            ? 'Could not reach the dev server'
            : event.status
              ? `Server returned HTTP ${event.status}`
              : 'Connection failed',
      };
    // Browsers also fire load on an error document.
    case 'ready':
      return page.phase === 'failed' ? page : { ...page, phase: 'ready' };
    case 'loading':
      return { ...page, path, phase: page.phase === 'ready' ? 'ready' : 'loading' };
  }
}

export function pageLabel(page: PageState, seconds: number) {
  if (page.phase === 'ready') return page.runtime ? 'Page error' : 'Ready';
  if (page.phase === 'failed') return page.error;
  if (page.phase === 'cancelled') return 'Loading cancelled';
  if (seconds >= 10) return `Still loading · ${seconds}s`;
  return page.phase === 'connecting' ? 'Connecting…' : 'Loading page…';
}
export interface StepNotice {
  action: 'inspect' | 'click' | 'type' | 'wait' | 'capture';
  index?: number;
  total?: number;
}
export function activityLabel(step: StepNotice) {
  const action = {
    inspect: 'Inspecting page',
    click: 'Clicking',
    type: 'Typing',
    wait: 'Waiting for element',
    capture: 'Taking screenshot',
  }[step.action];
  return step.index ? `${action} · Step ${step.index} of ${step.total}` : action;
}
