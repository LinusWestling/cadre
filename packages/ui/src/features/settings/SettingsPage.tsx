import { APP_NAME } from '@aieditor/shared';
import { type ReactNode, useEffect, useRef } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { PanelHeader } from '../../design/layout.tsx';
import { Pane } from '../../design/Pane.tsx';
import { CrashReportSettings, useCrashReportChoice } from '../../domains/settings/CrashReports.tsx';
import { ThemeControl } from '../../domains/settings/ThemeControl.tsx';
import { useApp } from '../../state/app.tsx';
import { desktop } from '../../state/desktop.ts';
import { overlays, useOverlays } from '../../state/overlays.ts';
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, type SettingsSection } from '../../state/settingsSections.ts';
import { useUpdate } from '../../state/update.ts';
import { AgentsSettings } from './AgentsSettings.tsx';
import { ApprovalsSettings } from './ApprovalsSettings.tsx';
import { IntegrationsSettings } from './IntegrationsSettings.tsx';
import { KnowledgeSettings } from './KnowledgeSettings.tsx';
import { LimitsSettings } from './LimitsSettings.tsx';

/** The settings pages (st-*): a side list and the page body. Replaces the tab body while open. */
export function SettingsPage({ remote }: { remote: ReactNode }) {
  const { settings } = useOverlays();
  const { api } = useApp();
  const update = useUpdate();
  // Privacy holds only the crash report switch, which a build without reporting does not have.
  const reporting = useCrashReportChoice() !== undefined;
  const groups = SETTINGS_GROUPS.map(({ label, sections }) => ({
    label,
    sections: sections.filter(([id]) => id !== 'privacy' || reporting),
  }));
  const open = settings !== null;
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (settings && scroll.current) scroll.current.scrollTop = 0;
  }, [settings]);
  // Esc leaves Settings unless something inside it (a field, a menu, a dialog) wants the key first.
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input,textarea,select,[contenteditable="true"],.xterm')) return;
      // Only what is on screen: a tab kept alive behind Settings may still hold a dialog's markup.
      const overlays_ = document.querySelectorAll<HTMLElement>('.veil,.pop,[role=dialog],[role=menu]');
      if ([...overlays_].some((el) => el.getClientRects().length > 0)) return;
      overlays.closeSettings();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [open]);
  if (!settings) return null;
  const page = SETTINGS_SECTIONS.find(([id]) => id === settings);
  const body = {
    appearance: <ThemeControl />,
    agents: <AgentsSettings />,
    approvals: <ApprovalsSettings />,
    limits: <LimitsSettings />,
    knowledge: <KnowledgeSettings />,
    integrations: <IntegrationsSettings />,
    remote,
    privacy: <CrashReportSettings />,
  }[settings];
  const version = (
    <div className="t3 xs sets-ver">
      {APP_NAME} {desktop?.appVersion ?? api.app?.version}
      {update.state === 'downloaded' && (
        <>
          {' · '}
          <button type="button" className="acc bare" onClick={() => overlays.setUpdate(true)}>
            {update.version} ready
          </button>
        </>
      )}
    </div>
  );
  return (
    <>
      <Pane as="aside" className="side sets" data-testid="settings-nav">
        <PanelHeader title={<b>Settings</b>} onBack={overlays.closeSettings} backLabel="Close settings" />
        <nav className="settings-nav-list" aria-label="Settings sections">
          {groups.map(({ label, sections }) => (
            <div className="settings-nav-group" key={label}>
              <h3>{label}</h3>
              {sections.map(([id, icon, name]) => (
                <button
                  type="button"
                  key={id}
                  className={`snav${settings === id ? ' on' : ''}`}
                  aria-current={settings === id ? 'page' : undefined}
                  onClick={() => overlays.openSettings(id)}
                >
                  <Icon name={icon} size="s" />
                  <span>{name}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <span className="sp" />
        {version}
      </Pane>
      <Pane className="grow" data-testid="settings-page">
        <div className="settings-compact-nav">
          <PanelHeader
            title="Settings"
            onBack={overlays.closeSettings}
            backLabel="Close settings"
            actions={
              <select
                className="in"
                aria-label="Settings section"
                value={settings}
                onChange={(event) => overlays.openSettings(event.currentTarget.value as SettingsSection)}
              >
                {groups.map(({ label, sections }) => (
                  <optgroup key={label} label={label}>
                    {sections.map(([id, , name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            }
          />
        </div>
        <div ref={scroll} className="fill settings-scroll" data-testid="settings-scroll">
          <div className="settings-body" data-section={settings} key={settings}>
            <header className="settings-hd">
              <h2>{page?.[2]}</h2>
            </header>
            {body}
            <div className="settings-compact-version">{version}</div>
          </div>
        </div>
      </Pane>
    </>
  );
}
