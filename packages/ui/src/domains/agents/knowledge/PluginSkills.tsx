import type { PluginManifest } from '@aieditor/shared';
import { APP_NAME } from '@aieditor/shared';
import { useState } from 'react';
import { Disclosure } from '../../../design/layout.tsx';

/** Text skills travel with their plugin. They have no folder or per-CLI links to manage. */
export function PluginSkills({
  manifest: m,
  preview = false,
}: {
  manifest: PluginManifest;
  preview?: boolean;
}) {
  const [open, setOpen] = useState(preview);
  return (
    <Disclosure
      label={
        <span className="cn-address">
          {m.name} · {m.version}
        </span>
      }
      meta={String(m.skills.length)}
      open={open}
      onToggle={() => setOpen(!open)}
    >
      <div className="stack gap-3 sm cn-address">
        <span className="t2">
          Ask an agent for a skill by name, or describe the task. {APP_NAME} includes these instructions in
          the first regular prompt after launch.
        </span>
        {m.skills.map((s) => (
          <div key={s.name} className="stack gap-1">
            <b className="mono">
              {m.id}/{s.name}
            </b>
            <span className="t2">{s.description}</span>
            <span className="pre-wrap">{s.instructions}</span>
          </div>
        ))}
      </div>
    </Disclosure>
  );
}
