import type { SessionSummary } from '@aieditor/shared';
import { useContext, useEffect, useRef, useState } from 'react';
import { Toggle } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { usePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { PortalPopover } from '../../design/Popover.tsx';
import { useApp, useView } from '../../state/app.tsx';
import { samePath } from '../../state/checkout.ts';
import { useDevServers } from './data.ts';
import { devLogKey } from './devLogs.ts';
import { cardTrigger, liveShortcut, PreviewDock, previewServer } from './workspace.ts';

export function PreviewCard({
  session,
  anchor,
  onClose,
}: {
  session: SessionSummary;
  anchor: HTMLElement | null;
  onClose: () => void;
}) {
  const dock = useContext(PreviewDock);
  const { repo, pending } = useView();
  const { conn } = useApp();
  const repoId =
    conn === 'open' && !pending && repo && samePath(repo.path, session.worktreePath) ? repo.id : undefined;
  const [auto, setAuto] = usePref<boolean>('preview.autoOpen', false, (v) => v === 'true');
  const request = dock?.activity?.sessionId === session.id ? dock.activity : undefined;
  const launch = session.recent?.find(
    (t) =>
      t.status === 'running' &&
      /\b(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:dev|start|serve)|vite|next dev|python3? -m http\.server)\b/i.test(
        t.title,
      ),
  );
  const [inspected, inspect] = useState<string>();
  const trigger = cardTrigger(request, launch?.id);
  const activity = trigger === 'launch' ? undefined : request;
  // Managed servers publish state. Scan for outside processes only after preview activity.
  useEffect(() => {
    if (anchor || launch) inspect(repoId);
  }, [anchor, repoId, launch]);
  const show = !!anchor || !!trigger || inspected === repoId || dock?.request?.sessionId === session.id;
  const servers = useDevServers(!dock?.split || anchor ? repoId : undefined, show);
  const server = previewServer(servers.data, activity);
  const { reload } = servers;
  const launchId = launch?.id;
  useEffect(() => {
    if (!launchId || !repoId || !show || dock?.split) return;
    // The launcher often announces the command just before its port opens.
    const timer = setTimeout(reload, 1600);
    return () => clearTimeout(timer);
  }, [launchId, repoId, show, dock?.split, reload]);
  const opened = useRef<string>(undefined);
  const open = dock?.open;
  const close = dock?.close;
  useEffect(() => () => close?.(), [close]);
  useEffect(() => {
    if (
      !auto ||
      !open ||
      !repoId ||
      activity?.phase !== 'acting' ||
      activity.repoId !== repoId ||
      opened.current === activity.requestId ||
      activity.configs.length !== 1
    )
      return;
    opened.current = activity.requestId;
    open({ sessionId: session.id, repoId, configId: activity.configs[0], logs: false });
  }, [auto, activity, open, repoId, session.id]);
  if (!repoId || !dock) return null;
  const handle = (logs: boolean) => {
    onClose();
    dock.open({ repoId, sessionId: session.id, configId: server?.configId ?? activity?.configs[0], logs });
  };
  const failed = activity?.phase === 'failed' || server?.status === 'crashed';
  return (
    <>
      {!dock.split && liveShortcut(server, repoId) && (
        <button
          type="button"
          className="pv-live"
          aria-label="Open development preview"
          title={server?.localUrl ?? 'Open development preview'}
          onClick={() => handle(false)}
        >
          <Dot tone="ok" />
          <span>Preview</span>
          <Icon name="ext" size="s" />
        </button>
      )}
      {anchor && (
        <PortalPopover anchor={anchor} onClose={onClose} align="right" width={310} fit={180}>
          <div className="stack gap-3 pv-controls xs">
            <div className="row">
              <Dot tone={failed ? 'warn' : server?.status === 'running' ? 'run' : 'wait'} />
              <div className="grow min0">
                <b>Development preview</b>
                <div className="ell t2">
                  {server?.localUrl ??
                    (servers.error
                      ? 'Discovery failed'
                      : servers.loading && !servers.data?.length
                        ? 'Looking for servers…'
                        : server?.status === 'starting'
                          ? 'Starting server…'
                          : server?.status === 'crashed'
                            ? 'Server stopped'
                            : 'No running server')}
                  {failed ? ' · Check Preview' : activity?.phase === 'acting' ? ' · Waiting for Preview' : ''}
                </div>
              </div>
            </div>
            <div className="row gap-1h t2" title="Open Preview when this chat’s agent requests control">
              Auto-open for agent requests
              <span className="sp" />
              <Toggle
                size="s"
                label="Automatically open Preview for agent requests"
                on={auto}
                onChange={setAuto}
              />
            </div>
            <div className="row">
              <span className="sp" />
              {devLogKey(server) && (
                <button type="button" className="btn sm ghost" onClick={() => handle(true)}>
                  View logs
                </button>
              )}
              <button type="button" className="btn sm" onClick={() => handle(false)}>
                Open Preview
              </button>
            </div>
          </div>
        </PortalPopover>
      )}
    </>
  );
}
