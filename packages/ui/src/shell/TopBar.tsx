import type { GitStatus, RepoInfo } from '@aieditor/shared';
import { usePopover } from '../design/hooks/usePopover.ts';
import { Icon } from '../design/Icon.tsx';
import { RollingNumber } from '../design/RollingNumber.tsx';
import { PaletteButton } from '../features/palette/Palette.tsx';
import { RemotePill } from '../features/remote/RemotePill.tsx';
import { TerminalButton } from '../features/terminal/Terminal.tsx';
import { type TabId, useApp } from '../state/app.tsx';
import { overlays, useOverlays } from '../state/overlays.ts';
import { usePlanMode } from '../state/plan.ts';
import { repoPill } from '../state/repoPill.ts';
import { BranchPill } from '../tabs/review/BranchPill.tsx';
import { GitToasts } from '../tabs/review/gitToast.tsx';
import { ProfileMenu } from './ProfileMenu.tsx';
import { UpdateChip } from './Prompts.tsx';
import { RepoSwitcher } from './RepoSwitcher.tsx';
import { StatusIsland } from './StatusIsland.tsx';

/**
 * The shell's top bar (sh-* screens): repo + branch, the tabs, palette, terminal, remote, profile. `home` is the
 * open repository; `useApp().repo` is the checkout Code review shows, which may be a session's own copy of it.
 */
export function TopBar({ status, home }: { status: GitStatus | undefined; home: RepoInfo | null }) {
  const { repo, restoring, tab, setTab, labelOf, chatPath } = useApp();
  const { settings } = useOverlays();
  const switcher = usePopover();
  const profile = usePopover();
  const head = status?.branch ?? repo?.head;
  const changed = status ? status.entries.length : 0;
  // The Agent tab spans every repository: the pill is locked (it names the open session's repository). An open
  // chat says its own branch; without one the branch is shown here, read-only.
  const onAgent = !settings && tab === 'agent';
  const [mode] = usePlanMode();
  const inPlan = tab === 'plan';
  const pill =
    inPlan && mode !== 'board'
      ? { locked: true, text: 'All repositories', title: undefined }
      : repoPill(
          onAgent ? 'agent' : tab,
          home && { label: labelOf(home), path: (onAgent ? home : (repo ?? home)).path },
          restoring,
        );
  const tabs: Array<[TabId, string, string, number]> = [
    ['agent', 'Agent', 'workspaceAgent', 0],
    ['plan', 'Plan', 'plan', 0],
    ['review', 'Code review', 'branch', changed],
    ['preview', 'Preview', 'workspacePreview', 0],
  ];
  return (
    <div className="top">
      <div className="l">
        <div ref={switcher.ref} className="rel">
          <button
            type="button"
            className="pill"
            onClick={switcher.toggle}
            disabled={pill.locked}
            data-testid="repo-pill"
            title={pill.title}
          >
            {(onAgent || (inPlan && mode === 'board')) && home?.kind === 'folder' && (
              <Icon name="folder" size="s" />
            )}
            <b className="ell" style={{ maxWidth: 160 }}>
              {pill.text}
            </b>
            {!pill.locked && <Icon name="cd" size="s" />}
          </button>
          {switcher.open && !pill.locked && <RepoSwitcher onClose={() => switcher.setOpen(false)} />}
        </div>
        <GitToasts />
        {onAgent
          ? !chatPath &&
            repo &&
            repo.kind !== 'folder' &&
            head && (
              <span
                className="pill ghost mono desk"
                title={`The main checkout is on ${head.branch ?? 'a detached HEAD'}`}
                data-testid="agent-branch"
              >
                <Icon name="branch" size="s" />
                <span className="ell bp-head">
                  {head.branch ?? `detached ${head.oid?.slice(0, 7) ?? ''}`}
                </span>
              </span>
            )
          : !inPlan && repo && repo.kind !== 'folder' && <BranchPill head={head} />}
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(([id, label, icon, badge]) => (
          <button
            type="button"
            role="tab"
            key={id}
            aria-label={label}
            title={badge > 999 ? `${label} (${badge})` : label}
            aria-selected={!settings && tab === id}
            className={!settings && tab === id ? 'on' : ''}
            onClick={() => {
              overlays.closeSettings();
              setTab(id);
            }}
          >
            <Icon name={icon} />
            <span className="tl">{id === 'review' ? 'Review' : label}</span>
            {badge > 0 && (
              <span className="badge">
                <RollingNumber key={repo?.id} value={badge > 999 ? '999+' : badge} />
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="r">
        {/* The island is for the other screens: on the Agent tab the sidebar says the same. */}
        <div className="top-live">
          {!onAgent && <StatusIsland />}
          <UpdateChip />
        </div>
        <PaletteButton />
        <TerminalButton />
        <RemotePill />
        <div ref={profile.ref} className="rel">
          <button
            type="button"
            className="me-btn"
            title="Account and settings"
            aria-label="Account and settings"
            aria-expanded={profile.open}
            onClick={profile.toggle}
            data-testid="profile-btn"
          >
            <span className="ring" />
            <span className="face">
              <Icon name="user" />
            </span>
          </button>
          {profile.open && <ProfileMenu onClose={() => profile.setOpen(false)} />}
        </div>
      </div>
    </div>
  );
}
