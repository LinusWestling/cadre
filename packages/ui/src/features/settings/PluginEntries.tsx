import type { Connector, InstalledPlugin } from '@aieditor/shared';
import { APP_NAME } from '@aieditor/shared';
import { Icon } from '../../design/Icon.tsx';
import { Glyph, SettingsGroup } from '../../design/layout.tsx';
import type { CheckState } from '../../domains/connectors/data.ts';
import { matchesReleaseKit, releaseKit } from '../../domains/connectors/plugins.ts';
import { IntegrationHealth } from './IntegrationDetails.tsx';

export function PluginRows({
  plugins,
  connectors,
  checks,
  onOpen,
}: {
  plugins: InstalledPlugin[];
  connectors: Connector[];
  checks: ReadonlyMap<string, CheckState>;
  onOpen: (p: InstalledPlugin) => void;
}) {
  return (
    <SettingsGroup title="Plugins">
      {plugins.map((p) => {
        const server = connectors.find(
          (c) => c.plugin?.id === p.manifest.id && c.plugin.revision === p.revision,
        );
        return (
          <button
            type="button"
            className="settings-row cn-entry"
            key={p.manifest.id}
            onClick={() => onOpen(p)}
            data-testid="plugin-row"
          >
            <Glyph icon="layers" size="l" />
            <span className="stack grow min0 cn-address">
              <b>{p.manifest.name}</b>
              <span className="sm t2">
                Plugin · {p.manifest.version} · {p.manifest.author}
              </span>
            </span>
            {server && <IntegrationHealth connector={server} check={checks.get(server.name)} />}
            <Icon name="cr" size="s" />
          </button>
        );
      })}
    </SettingsGroup>
  );
}

export function PluginTile({
  bundled,
  disabled,
  onOpen,
}: {
  bundled?: InstalledPlugin;
  disabled: boolean;
  onOpen: () => void;
}) {
  return (
    <article className="cn-tile stack gap-3 settings-surface">
      <div className="row gap-2">
        <Glyph icon="layers" size="l" />
        <div className="stack grow min0">
          <b>{releaseKit.name}</b>
          <span className="sm t2">
            {APP_NAME} plugin · {releaseKit.version}
          </span>
        </div>
        {bundled && (
          <span className="sm t2">{matchesReleaseKit(bundled.manifest) ? 'Installed' : 'ID in use'}</span>
        )}
      </div>
      <p className="m0 sm t2 grow">{releaseKit.description}</p>
      <div className="row wrap gap-2">
        <button type="button" className="btn sm" disabled={disabled} onClick={onOpen}>
          {bundled ? 'Manage' : 'Details'}
        </button>
      </div>
    </article>
  );
}
