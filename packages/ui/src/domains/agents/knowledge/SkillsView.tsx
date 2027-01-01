import type { SkillInfo } from '@aieditor/shared';
import { useState } from 'react';
import { Dot } from '../../../design/Dot.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { Disclosure } from '../../../design/layout.tsx';
import { desktop } from '../../../state/desktop.ts';
import { skillKey, useSkills } from './data.ts';
import { canManageSkillLink, filterInstalledSkills, groupSkills } from './skillGroups.ts';

/** One skill opened: link state, warnings and file actions. */
function SkillBody({ s, busy, onLink }: { s: SkillInfo; busy: boolean; onLink: () => void }) {
  return (
    <>
      {canManageSkillLink(s) && (
        <div className="kn-line">
          <span className={s.claude === 'missing' ? 'xs grow warn-t' : 'xs grow'}>
            {s.claude === 'linked' ? 'Linked into Claude Code' : 'Not linked into Claude Code'}
          </span>
          <button type="button" className="btn sm" disabled={busy} onClick={onLink}>
            {s.claude === 'linked' ? 'Unlink' : 'Link'}
          </button>
        </div>
      )}
      {s.claude === 'conflict' && (
        <div className="xs warn-t">Hidden by a Claude Code skill with the same name.</div>
      )}
      {s.problems?.map((p) => (
        <div key={p} className="xs warn-t">
          {p}
        </div>
      ))}
      {s.allowedTools?.length ? (
        <div className="xs warn-t">Pre-approves in Claude: {s.allowedTools.join(', ')}</div>
      ) : null}
      <div className="kn-kv">
        <span className="t3">Path</span>
        <span className="mono ell" title={s.path}>
          {s.path}
        </span>
      </div>
      {(desktop?.openPath || desktop?.revealPath) && (
        <div className="row gap-1h">
          {desktop.openPath && (
            <button
              type="button"
              className="btn sm"
              onClick={() => void desktop?.openPath?.(/\.md$/i.test(s.name) ? s.path : `${s.path}/SKILL.md`)}
            >
              Open {/\.md$/i.test(s.name) ? 'file' : 'SKILL.md'}
            </button>
          )}
          {desktop.revealPath && (
            <button type="button" className="btn sm ghost" onClick={() => void desktop?.revealPath?.(s.path)}>
              Show folder
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** Every skill the agents can load, grouped by where it lives, filterable, one open at a time. */
export function SkillsView() {
  const { skills: all, error, link, busy } = useSkills(undefined);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');
  const [pluginOpen, setPluginOpen] = useState('');
  const shown = filterInstalledSkills(all ?? [], q);
  const { own, plugins } = groupSkills(shown);
  const renderSkills = (rows: SkillInfo[]) =>
    rows.map((s) => {
      const k = skillKey(s);
      const warn = s.claude === 'missing' || s.claude === 'conflict' || !!s.problems?.length;
      return (
        <Disclosure
          key={k}
          label={
            <span className="row min0">
              <span className="mono sm">{s.name}</span>
              <span className="t3 xs ell grow" title={s.description}>
                {s.description}
              </span>
            </span>
          }
          meta={warn ? <Dot tone="warn" /> : undefined}
          open={open === k}
          onToggle={() => setOpen(open === k ? '' : k)}
          testId="kn-skill-row"
        >
          <SkillBody s={s} busy={busy} onLink={() => void link(s, s.claude !== 'linked')} />
        </Disclosure>
      );
    });
  return (
    <>
      <div className="settings-block stack gap-2" data-testid="kn-installed-skills">
        <label className="in">
          <Icon name="search" size="s" />
          <input
            value={q}
            onChange={(e) => setQ(e.currentTarget.value)}
            placeholder="Filter"
            aria-label="Filter installed skills"
            className="grow min0"
          />
        </label>
        {error && (
          <div className="warn-t sm" role="alert">
            {error.message}
          </div>
        )}
        {!all && !error && (
          <div className="sm t2" role="status">
            Loading…
          </div>
        )}
        {all && !shown.length && <div className="sm t2">{q.trim() ? 'No matching skills' : 'No skills'}</div>}
      </div>
      {renderSkills(own)}
      {plugins.map(({ name, skills }) => (
        <Disclosure
          key={name}
          label={`${name} plugin`}
          meta={String(skills.length)}
          open={pluginOpen === name}
          onToggle={() => setPluginOpen(pluginOpen === name ? '' : name)}
        >
          {renderSkills(skills)}
        </Disclosure>
      ))}
    </>
  );
}
