import type { GitStatus } from '@aieditor/shared';
import { usePopover } from '../design/hooks/usePopover.ts';
import { Icon } from '../design/Icon.tsx';
import { RollingNumber } from '../design/RollingNumber.tsx';
import { PaletteButton } from '../features/palette/Palette.tsx';
import { RemotePill } from '../features/remote/RemotePill.tsx';
import { TerminalButton } from '../features/terminal/Terminal.tsx';
import { type TabId, useApp } from '../state/app.tsx';
import { overlays, useOverlays } from '../state/overlays.ts';
import { repoPill } from '../state/repoPill.ts';
import { BranchPill } from '../tabs/review/BranchPill.tsx';
import { GitToasts } from '../tabs/review/gitToast.tsx';
import { ProfileMenu } from './ProfileMenu.tsx';
import { UpdateChip } from './Prompts.tsx';
import { RepoSwitcher } from './RepoSwitcher.tsx';
import { StatusIsland } from './StatusIsland.tsx';

/** The shell's top bar (sh-* screens): repo + branch, the 3 tabs, palette, terminal, remote, profile. */
export function TopBar({ status }: { status: GitStatus | undefined }) {
  const { repo, restoring, tab, setTab, labelOf } = useApp();
  const { settings } = useOverlays();
  const switcher = usePopover();
  const profile = usePopover();
  const head = status?.branch ?? repo?.head;
  const changed = status ? status.entries.length : 0;
  // The Agent tab spans every repository: the pill is locked (it names the open session's repository) and the
  // branch is shown read-only, since switching it under a working agent is the agent's call.
  const onAgent = !settings && tab === 'agent';
  const pill = repoPill(
    onAgent ? 'agent' : tab,
    repo && { label: labelOf(repo), path: repo.path },
    restoring,
  );
  const tabs: Array<[TabId, string, string, number]> = [
    ['agent', 'Agent', 'agent', 0],
    ['review', 'Code review', 'commit', changed],
    ['preview', 'Preview', 'eye', 0],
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
            {onAgent && repo?.kind === 'folder' && <Icon name="folder" size="s" />}
            <b className="ell" style={{ maxWidth: 160 }}>
              {pill.text}
            </b>
            {!pill.locked && <Icon name="cd" size="s" />}
          </button>
          {switcher.open && !pill.locked && <RepoSwitcher onClose={() => switcher.setOpen(false)} />}
        </div>
        {/* BranchPill hosts the git toasts; on the Agent tab they are mounted on their own. */}
        {onAgent ? (
          <>
            {repo && repo.kind !== 'folder' && head && (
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
            )}
            <GitToasts />
          </>
        ) : (
          repo && repo.kind !== 'folder' && <BranchPill head={head} />
        )}
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(([id, label, icon, badge]) => (
          <button
            type="button"
            role="tab"
            key={id}
            aria-label={label}
            title={label}
            aria-selected={!settings && tab === id}
            className={!settings && tab === id ? 'on' : ''}
            onClick={() => {
              overlays.closeSettings();
              setTab(id);
            }}
          >
            <Icon name={icon} size="s" />
            <span className="tl">{label}</span>
            {badge > 0 && (
              <span className="badge">
                <RollingNumber key={repo?.id} value={badge} />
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
