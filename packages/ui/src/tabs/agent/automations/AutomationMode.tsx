import type { AgentBackendInfo, ApprovalMode, ProviderId } from '@aieditor/shared';
import { useState } from 'react';
import { resolveDraftMode } from '../../../domains/sessions/logic.ts';
import { useDefaultMode } from '../../../domains/settings/data.ts';
import { ModeMenu, ModePill, YoloConfirm } from '../Modes.tsx';

/** The composer's approval-mode menu for a schedule. No mode of its own means the default from Settings. */
export function AutomationMode({
  name,
  provider,
  info,
  mode,
  onChange,
}: {
  name: string;
  provider: ProviderId;
  info: AgentBackendInfo | undefined;
  mode: ApprovalMode | undefined;
  onChange: (mode: ApprovalMode | undefined) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [yoloAsk, setYoloAsk] = useState(false);
  const def = useDefaultMode(info?.backend);
  const current = mode ?? resolveDraftMode(null, undefined, def, info?.modes);
  const pick = (next: ApprovalMode | undefined) => {
    setOpen(false);
    if (next === 'yolo' && mode !== 'yolo') setYoloAsk(true);
    else onChange(next);
  };
  return (
    <>
      <span ref={setAnchor}>
        <ModePill automation mode={current} open={open} onClick={() => setOpen(!open)} />
      </span>
      {open && anchor && (
        <ModeMenu
          anchor={anchor}
          cur={current}
          info={info}
          provider={provider}
          inherit={{ on: !mode, onPick: () => pick(undefined) }}
          onPick={pick}
          onClose={() => setOpen(false)}
        />
      )}
      {yoloAsk && (
        <YoloConfirm
          automation
          title={name.trim() || 'New automation'}
          provider={provider}
          native={info?.modes.find((row) => row.mode === 'yolo')?.native}
          onCancel={() => setYoloAsk(false)}
          onConfirm={() => {
            setYoloAsk(false);
            onChange('yolo');
          }}
        />
      )}
    </>
  );
}
