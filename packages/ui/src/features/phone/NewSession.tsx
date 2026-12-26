import { type ApprovalMode, type BackendId, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { usePref, writePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { useAgentList } from '../../domains/agents/data.ts';
import { clampEffort } from '../../domains/agents/effort.ts';
import { AgentPicker } from '../../domains/agents/ModelPicker.tsx';
import { useHiddenModels } from '../../domains/agents/modelPrefs.ts';
import {
  type DraftPreset,
  draftBackend,
  draftDefaults,
  draftProvider,
  lastPickFor,
  rememberBackend,
  rememberPick,
} from '../../domains/agents/picks.ts';
import { backendReady, providerStatus } from '../../domains/agents/providerStatus.ts';
import { MODES, resolveDraftMode } from '../../domains/sessions/logic.ts';
import { useDefaultMode, useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { AttachButton, AttachedImages, keepAttachments, useAttachments } from './Attachments.tsx';
import type { PhoneNav } from './nav.ts';
import { ModeSheet, RepoSheet, SheetRow, YoloSheet } from './sheets.tsx';
import { useFloatSpace } from './useFloatSpace.ts';

const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

/** ph-new: the message first. Project, agent and approval mode come preset and are one tap away. */
export function NewSession({ nav, preset }: { nav: PhoneNav; preset?: DraftPreset | undefined }) {
  const { api, repo, labelOf } = useApp();
  const { agents } = useAgentList();
  const { settings } = useSettings();
  const text = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = text.current;
    box?.focus({ preventScroll: true });
    // Go on where a kept draft ends.
    box?.setSelectionRange(box.value.length, box.value.length);
  }, []);
  // Stored, so a half-written task survives leaving the page or an update on the computer.
  const [prompt, setPrompt] = usePref('phoneDraft.new', '');
  const att = useAttachments('new');
  const [sheet, setSheet] = useState<'where' | 'mode' | 'yolo' | null>(null);
  const floatRef = useFloatSpace();

  const [pick, setPick] = useState<{
    provider: ProviderId;
    model: string | undefined;
    effort: string | undefined;
  } | null>(preset ? { provider: preset.provider, model: preset.model, effort: preset.effort } : null);
  const provider = pick?.provider ?? draftProvider(agents, settings?.defaultProvider);
  const [chosen, setChosen] = useState<Partial<Record<ProviderId, BackendId | undefined>>>(() =>
    Object.fromEntries(
      PROVIDER_IDS.map((p) => [p, p === preset?.provider ? preset.backend : lastPickFor(p).backend]),
    ),
  );
  const infoFor = (p: ProviderId) => draftBackend(p, agents, chosen[p]);
  const info = infoFor(provider);
  const last = useMemo(() => lastPickFor(provider), [provider]);
  const { hidden } = useHiddenModels(provider, info?.backend);
  const defaults = draftDefaults(last, info, settings, hidden);
  const model = pick?.provider === provider && !hidden.has(pick.model ?? '') ? pick.model : defaults.model;
  const wanted = pick?.provider === provider ? pick.effort : defaults.effort;
  const effort = clampEffort(wanted, info?.efforts, info?.defaultEffort);

  // The computer's default for this agent (Settings → Approvals), unless picked here.
  const configured = useDefaultMode(info?.backend);
  const [picked, setPicked] = useState<{ provider: ProviderId; mode: ApprovalMode } | null>(null);
  const mode = resolveDraftMode(
    picked?.provider === provider ? picked.mode : null,
    undefined,
    configured,
    info?.modes,
  );
  const yolo = mode === 'yolo';

  const folder = repo?.kind === 'folder';
  const [ownCopy, setOwnCopy] = useState(true);
  const own = !folder && ownCopy;
  const st = backendReady(info);
  const blocked = !repo
    ? 'Choose a project first'
    : agents && !st.ok
      ? st.signedOut
        ? `Sign in to ${PROVIDERS[provider].label} on your computer`
        : `${PROVIDERS[provider].label} is not installed on your computer`
      : undefined;

  const [start, busy] = useAction(async () => {
    const task = prompt.trim();
    if (!repo || !info || blocked || !task || att.reading) return;
    const base = {
      repoId: repo.id,
      provider,
      backend: info.backend,
      mode,
      worktree: own ? ('new' as const) : ('main' as const),
      ...(model ? { model } : {}),
      ...(effort && info.efforts?.includes(effort) ? { effort } : {}),
    };
    // Pictures ride on the message (session.create takes text only).
    const images = att.images;
    const s = await api.call('session.create', images.length ? base : { ...base, prompt: task });
    rememberPick(provider, model, effort);
    if (images.length) {
      try {
        await api.call('session.prompt', { sessionId: s.id, text: task, images });
      } catch (e) {
        // The session exists: keep the message in its own box instead of starting a second one.
        writePref(`phoneDraft.${s.id}`, task);
        keepAttachments(s.id, images);
        att.setImages(() => []);
        setPrompt('');
        nav.chat(s.id, true);
        throw e;
      }
    }
    att.setImages(() => []);
    setPrompt('');
    nav.chat(s.id, true);
  });

  return (
    <>
      <header className="phd">
        <button type="button" className="pround quiet" onClick={nav.back} aria-label="Close">
          <Icon name="x" size="l" />
        </button>
        <h1 className="ttl grow">New session</h1>
      </header>
      <label className="pnew" data-testid="ph-new">
        <span>What should it do?</span>
        <textarea
          ref={text}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe the task…"
        />
      </label>
      <div className="pnew-f" ref={floatRef}>
        <AttachedImages att={att} />
        <div className="pchips">
          <button
            type="button"
            className="pchip"
            onClick={() => setSheet('where')}
            data-testid="ph-new-where"
          >
            <Icon name={folder ? 'folder' : 'branch'} size="s" />
            <span className="ell">
              {repo ? `${labelOf(repo)}${folder ? '' : own ? ', own copy' : ', project folder'}` : 'Project'}
            </span>
          </button>
          <AgentPicker
            agents={agents}
            provider={provider}
            model={model}
            infoFor={infoFor}
            presentation="sheet"
            onBackend={(p, b) => {
              if (b === infoFor(p)?.backend) return;
              if (p === provider) setPick({ provider, model: undefined, effort: wanted });
              const other = b === providerStatus(p, agents).backend ? undefined : b;
              setChosen((c) => ({ ...c, [p]: other }));
              rememberBackend(p, other);
            }}
            onPick={(p, m) => {
              const prev = lastPickFor(p);
              const to = infoFor(p);
              const e =
                (m ? prev.efforts?.[m] : undefined) ??
                (p === provider
                  ? wanted
                  : (prev.effort ?? (to && settings?.backends[to.backend]?.defaultEffort) ?? wanted));
              setPick({ provider: p, model: m, effort: e });
            }}
            effort={{ value: effort, onChange: (e) => setPick({ provider, model, effort: e }) }}
          />
          <button
            type="button"
            className={`pchip${yolo ? ' yolo' : ''}`}
            onClick={() => setSheet('mode')}
            aria-label={`Approval mode: ${MODES[mode].label}`}
            data-testid="ph-new-mode"
          >
            <Icon name={MODES[mode].icon} size="s" />
            {MODES[mode].label}
          </button>
        </div>
        {blocked && <div className="xs warn-t">{blocked}</div>}
        <div className="pnew-go">
          <AttachButton att={att} />
          <button
            type="button"
            className={`btn lg ${yolo ? 'danger fillb' : 'pri'}`}
            disabled={busy || !info || !!blocked || !prompt.trim() || att.reading}
            onClick={() => void start()}
            data-testid="ph-start"
          >
            {busy ? 'Starting…' : yolo ? 'Start in Yolo' : 'Start'}
            {!busy && <Icon name={yolo ? 'bolt' : 'up'} size="s" />}
          </button>
        </div>
      </div>
      {sheet === 'where' && (
        <RepoSheet onClose={() => setSheet(null)}>
          {repo && !folder && (
            <>
              <div className="cap psheet-cap">Where it works</div>
              <SheetRow
                icon="branch"
                title="Its own copy"
                text="A separate branch and folder. You merge the changes on your computer"
                on={ownCopy}
                onClick={() => setOwnCopy(true)}
                testId="ph-own"
              />
              <SheetRow
                icon="folder"
                title="The project folder"
                text="Changes your files directly, on the branch that is checked out"
                on={!ownCopy}
                onClick={() => setOwnCopy(false)}
                testId="ph-main"
              />
            </>
          )}
        </RepoSheet>
      )}
      {sheet === 'mode' && (
        <ModeSheet
          mode={mode}
          provider={provider}
          info={info}
          scope="New session"
          onPick={(m) => {
            if (m === 'yolo') return setSheet('yolo');
            setPicked({ provider, mode: m });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'yolo' && (
        <YoloSheet
          provider={provider}
          onCancel={() => setSheet('mode')}
          onConfirm={() => {
            setPicked({ provider, mode: 'yolo' });
            setSheet(null);
          }}
        />
      )}
    </>
  );
}
