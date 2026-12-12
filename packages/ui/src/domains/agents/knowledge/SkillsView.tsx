import { PROVIDERS, type ProviderId, type SkillInfo } from '@aieditor/shared';
import { useState } from 'react';
import { Dot } from '../../../design/Dot.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { Disclosure } from '../../../design/layout.tsx';
import { useApp } from '../../../state/app.tsx';
import { desktop } from '../../../state/desktop.ts';
import { callName, skillKey, useSkills } from './data.ts';
import { canManageSkillLink, groupSkills, othersRead } from './skillGroups.ts';

/** One skill opened: link state, problems, how to call it, who uses it, where it lives. */
function SkillBody({ s, busy, onLink }: { s: SkillInfo; busy: boolean; onLink: () => void }) {
  return (
    <>
      {canManageSkillLink(s) && (
        <div className="kn-line warn-t">
          <span className="xs grow">
            {s.claude === 'linked' ? 'Linked into Claude Code' : 'Not linked into Claude Code'}
          </span>
          <button type="button" className="btn sm" disabled={busy} onClick={onLink}>
            {s.claude === 'linked' ? 'Unlink' : 'Link for Claude'}
          </button>
        </div>
      )}
      {s.claude === 'conflict' && (
        <div className="xs warn-t">Claude Code has its own skill of this name, so it won’t see this one.</div>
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
        <span className="t3">Call it</span>
        <span>
          <span className="mono">{callName(s)}</span>
          <span className="t3">
            {' '}
            in Claude Code
            {othersRead(s) ? '; other agents pick it from its description' : ''}
          </span>
        </span>
        <span className="t3">Used by</span>
        <span>
          {s.linkedInto.length
            ? s.linkedInto.map((p) => PROVIDERS[p as ProviderId]?.label ?? p).join(', ')
            : 'no agent yet'}
        </span>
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
  const { repo } = useApp();
  const { skills: all, error, link, busy } = useSkills(repo?.id);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');
  const [pluginOpen, setPluginOpen] = useState('');
  const shown = (all ?? []).filter(
    (s) => !q || `${s.name} ${s.description}`.toLowerCase().includes(q.trim().toLowerCase()),
  );
  const { own, plugins } = groupSkills(shown);
  const groups: Array<[string, SkillInfo[]]> = [
    [repo ? `This repo · ${repo.name}` : 'This repo', own.filter((s) => s.scope === 'repo' && !s.source)],
    ['Your skills · every agent', own.filter((s) => s.scope === 'user' && !s.source)],
    ['Claude Code only', own.filter((s) => s.source === 'claude')],
  ];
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
              <span className="t3 xs ell grow">{s.description}</span>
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
    <div className="card pad stack gap-2" data-testid="kn-skills">
      <b className="sm">Skills</b>
      <label className="in">
        <Icon name="search" size="s" />
        <input
          value={q}
          onChange={(e) => setQ(e.currentTarget.value)}
          placeholder="Filter skills"
          aria-label="Filter skills"
          className="grow min0"
        />
      </label>
      {error && <div className="warn-t sm">{error.message}</div>}
      {all && !all.length && (
        <div className="t3 sm">
          No skills yet. Put a folder with a SKILL.md in <span className="mono">~/.agents/skills</span> or the
          repo’s <span className="mono">.agents/skills</span>.
        </div>
      )}
      {!all && !error && <div className="t3 sm">Loading skills…</div>}
      {all?.length && !shown.length ? <div className="t3 sm">No matching skills.</div> : null}
      {groups.map(([label, rows]) =>
        rows.length ? (
          <div key={label} className="stack gap-1">
            <span className="cap">{label}</span>
            {renderSkills(rows)}
          </div>
        ) : null,
      )}
      {plugins.length > 0 && (
        <div className="stack gap-1">
          <span className="cap">Claude plugins</span>
          {plugins.map(({ name, skills }) => (
            <Disclosure
              key={name}
              label={name}
              meta={String(skills.length)}
              open={pluginOpen === name}
              onToggle={() => setPluginOpen(pluginOpen === name ? '' : name)}
            >
              {renderSkills(skills)}
            </Disclosure>
          ))}
        </div>
      )}
    </div>
  );
}
