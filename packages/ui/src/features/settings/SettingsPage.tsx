import { APP_NAME } from '@aieditor/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { PanelHeader } from '../../design/layout.tsx';
import type { PluginReview } from '../../domains/connectors/plugins.ts';
import { ThemeControl } from '../../domains/settings/ThemeControl.tsx';
import { useApp } from '../../state/app.tsx';
import { desktop } from '../../state/desktop.ts';
import { overlays, useOverlays } from '../../state/overlays.ts';
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, type SettingsSection } from '../../state/settingsSections.ts';
import { useUpdate } from '../../state/update.ts';
import { AgentsSettings } from './AgentsSettings.tsx';
import { ApprovalsSettings } from './ApprovalsSettings.tsx';
import { AutomationsSettings } from './AutomationsSettings.tsx';
import { IntegrationsSettings } from './IntegrationsSettings.tsx';
import { KnowledgeSettings } from './KnowledgeSettings.tsx';
import { LimitsSettings } from './LimitsSettings.tsx';
import { NotificationsSettings } from './NotificationsSettings.tsx';

import { PromptFaq } from './PromptSettings.tsx';

/** The settings pages (st-*): a side list and the page body. Replaces the tab body while open. */
export function SettingsPage({ remote }: { remote: ReactNode }) {
  const { settings } = useOverlays();
  // The round trip to Skills & guidance retains only the public review, never form credentials.
  const [preview, setPreview] = useState<PluginReview>();
  useEffect(() => {
    if (settings !== 'knowledge') setPreview(undefined);
  }, [settings]);
  const { api } = useApp();
  const update = useUpdate();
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
    appearance: <ThemeControl grouped />,
    agents: <AgentsSettings />,
    approvals: <ApprovalsSettings />,
    limits: <LimitsSettings />,
    notifications: <NotificationsSettings />,
    knowledge: <KnowledgeSettings preview={preview} />,
    integrations: (
      <IntegrationsSettings
        resume={preview}
        onPreview={(review) => {
          setPreview(review);
          overlays.openSettings('knowledge');
        }}
      />
    ),
    automations: <AutomationsSettings />,
    remote,
    faq: <PromptFaq />,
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
      <aside className="panel side sets" data-testid="settings-nav">
        <PanelHeader title={<b>Settings</b>} onBack={overlays.closeSettings} backLabel="Close settings" />
        <nav className="settings-nav-list" aria-label="Settings sections">
          {SETTINGS_GROUPS.map(({ label, sections }) => (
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
      </aside>
      <section className="panel grow" data-testid="settings-page">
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
                {SETTINGS_GROUPS.map(({ label, sections }) => (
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
          <div className="settings-body" key={settings}>
            {settings !== 'integrations' && (
              <header className="settings-hd">
                <span className="settings-path">
                  {page?.[4]} / {page?.[2]}
                </span>
                <h2>{page?.[2]}</h2>
                <span className="t3 xs">{page?.[3]}</span>
              </header>
            )}
            {body}
            <div className="settings-compact-version">{version}</div>
          </div>
        </div>
      </section>
    </>
  );
}
