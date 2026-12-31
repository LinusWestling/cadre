/**
 * Orchestration UI (W4), mounted by the Agent tab (W2):
 * - <ReportActions child /> for worktrees linked to session reports
 * - <AutoDelegateControl session sessions menuButton /> in the chat header
 * - <ChildBreadcrumb session sessions onOpenSession /> in a child's chat header (ag-child)
 * - <HandoffHost sessions /> in the Agent tab opens <HandoffDialog> on `requestHandoff` (the composer's model menu)
 */
export { AutoDelegateControl } from './AutoDelegate.tsx';
export { ChildBreadcrumb } from './ChildBreadcrumb.tsx';
export { HandoffDialog } from './HandoffDialog.tsx';
export { HANDOFF_EVENT, type HandoffEventDetail, HandoffHost, requestHandoff } from './HandoffHost.tsx';
export { ReportActions } from './ReportActions.tsx';
export { liveHubChildren, reportedChildren, useRepoSessions, useSpawnRequests } from './useHub.ts';
