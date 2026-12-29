import type { DevServerState, EventMap } from '@aieditor/shared';
import { createContext, useCallback, useEffect, useState } from 'react';
import { useEvent } from '../../api/hooks.ts';
import { useMedia } from '../../design/hooks/useMedia.ts';
import { useApp } from '../../state/app.tsx';
import { takePreview } from '../../state/previewLink.ts';

export type Activity = EventMap['devserver.activity'];
export interface OpenServer {
  repoId: string;
  sessionId: string;
  configId?: string | undefined;
  logs: boolean;
}

export function cardTrigger(
  activity: Activity | undefined,
  launchId: string | undefined,
  dismissed?: { requestId: string | undefined; launchId: string | undefined },
) {
  const freshRequest = activity && activity.requestId !== dismissed?.requestId;
  if (freshRequest && (activity.phase === 'acting' || activity.phase === 'finding')) return 'request';
  if (launchId && launchId !== dismissed?.launchId) return 'launch';
  return freshRequest ? 'request' : undefined;
}

export function previewServer(states: DevServerState[] | undefined, activity: Activity | undefined) {
  const wanted = activity?.configs ?? [];
  const eligible = states?.filter((s) => !wanted.length || wanted.includes(s.configId));
  return (
    eligible?.find((s) => s.status === 'running') ??
    eligible?.find((s) => s.status === 'starting') ??
    eligible?.find((s) => s.status === 'crashed')
  );
}

export function usePreviewDock(repoId: string | undefined) {
  const { tab, setTab, conn } = useApp();
  const wide = useMedia('(min-width: 1140px)');
  const [request, setRequest] = useState<OpenServer>();
  const [activity, setActivity] = useState<Activity>();
  const [beside, setBeside] = useState(false);
  const close = useCallback(() => {
    setBeside(false);
    setRequest(undefined);
  }, []);
  useEvent('devserver.activity', (event) => setActivity(event));
  useEffect(() => {
    if (conn !== 'open') setActivity(undefined);
  }, [conn]);
  useEffect(() => {
    if (request && request.repoId !== repoId) close();
    else if (tab !== 'agent') setBeside(false);
  }, [request, repoId, tab, close]);
  const open = useCallback(
    (target: OpenServer, full = false) => {
      if (target.repoId !== repoId) return;
      takePreview();
      setRequest(target);
      setBeside(wide && !full);
      if (!wide || full) setTab('preview');
    },
    [repoId, wide, setTab],
  );
  const split = !!request && beside && tab === 'agent' && wide && request.repoId === repoId;
  return {
    open,
    close,
    split,
    request: request?.repoId === repoId ? request : undefined,
    activity: activity?.repoId === repoId ? activity : undefined,
  };
}
export const PreviewDock = createContext<ReturnType<typeof usePreviewDock> | null>(null);
