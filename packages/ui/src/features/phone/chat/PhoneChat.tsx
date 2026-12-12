import type { ApprovalMode, ProviderId, ProviderUsage } from '@aieditor/shared';
import { useMemo, useRef, useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { usePref } from '../../../design/hooks/usePref.ts';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { Empty } from '../../../design/layout.tsx';
import { useAgents } from '../../../domains/agents/data.ts';
import { ModelControl } from '../../../domains/agents/ModelControl.tsx';
import { LimitCard } from '../../../domains/sessions/components/LimitCard.tsx';
import { NativeAsk, useAttention } from '../../../domains/sessions/components/NativeAttention.tsx';
import { PendingSends } from '../../../domains/sessions/components/PendingSends.tsx';
import { QuestionCard } from '../../../domains/sessions/components/QuestionCard.tsx';
import { SpawnCards } from '../../../domains/sessions/components/SpawnCard.tsx';
import { composerButton, sessionControlLock } from '../../../domains/sessions/composer.ts';
import {
  usePermissions,
  useSend,
  useSessionActions,
  useSessions,
  useSpawnRequests,
  useTranscript,
} from '../../../domains/sessions/data.ts';
import { statusText } from '../../../domains/sessions/list.ts';
import { isBusy, MODES, restoreDraft } from '../../../domains/sessions/logic.ts';
import { orderItems } from '../../../domains/sessions/timeline.ts';
import { useUsage } from '../../../domains/usage/data.ts';
import { compactWindows, usageWindowText } from '../../../domains/usage/logic.ts';
import { windowShort } from '../../../domains/usage/statusbar.ts';
import { useApp } from '../../../state/app.tsx';
import { PreviewOpener } from '../../../state/previewLink.ts';
import { inWorktree, phoneStateDot } from '../logic.ts';
import { BackButton } from '../PhoneHeader.tsx';
import type { PhoneNav } from '../PhoneMain.tsx';
import { ModeSheet, UsageSheet, YoloSheet } from '../sheets.tsx';
import { AskCard, Item, StaleCard } from './items.tsx';
import { PreviewSheet } from './PreviewSheet.tsx';
import { useTranscriptScroll } from './useTranscriptScroll.ts';
import './chat.css';

/* One session's chat (ph-chat): header, transcript, prompts, usage strip, composer and its sheets. */

export function PhoneChat({
  sessionId,
  staleReq,
  nav,
}: {
  sessionId: string;
  staleReq: string | null;
  nav: PhoneNav;
}) {
  const { api } = useApp();
  const { items, error } = useTranscript(sessionId);
  const { list: sessions } = useSessions();
  const s = useMemo(() => sessions.find((x) => x.id === sessionId) ?? null, [sessions, sessionId]);
  const { usage, settings } = useUsage();
  const spawns = useSpawnRequests(sessionId);
  const perms = usePermissions();
  const { agents, byBackend } = useAgents();
  const actions = useSessionActions(sessionId);
  const sends = useSend(sessionId);
  const attention = useAttention(sessionId);
  // Stored, so an unsent message survives the reload after an update on the computer.
  const [text, setText] = usePref(`phoneDraft.${sessionId}`, '');
  // The box may have been typed into while a send was on its way out (usePref's setter takes a value).
  const typed = useRef(text);
  typed.current = text;
  const [sheet, setSheet] = useState<'mode' | 'yolo' | 'usage' | null>(null);
  // A tapped `preview:` link: the file shows in a sheet over the chat, which stays mounted (and scrolled) below.
  const [peek, setPeek] = useState<string | null>(null);
  const [handoff] = useAction(async (provider: ProviderId) => {
    const n = await api.call('hub.handoff', { sessionId, provider });
    nav.chat(n.id);
  });
  // Same order as the desktop: queued / not-sent messages after the live turn, discarded hidden.
  const { main, pending } = useMemo(() => orderItems(items), [items]);
  const { streamRef, contentRef, onScroll, onExpand, jumpToLatest, following } = useTranscriptScroll(
    s !== null && !error,
  );
  const mine = perms.filter((p) => p.sessionId === sessionId);
  const stale = !!staleReq && !perms.some((p) => p.id === staleReq);
  const u = s
    ? (usage.find((x) => x.provider === s.provider && x.backend === s.backend) ??
      usage.find((x) => x.provider === s.provider))
    : undefined;
  const limited = !!u?.limitHit;
  const native = s?.backend === 'claude-native';

  if (error || !s) {
    return (
      <>
        <div className="phd">
          <BackButton onBack={nav.back} />
          <h1 className="ttl">Session</h1>
        </div>
        <div className="pbody">
          <Empty tone="t2">{error?.message ?? 'Loading…'}</Empty>
        </div>
      </>
    );
  }
  const providerOf = (id: string) => sessions.find((x) => x.id === id)?.provider ?? s.provider;
  const parent = s.parentId ? sessions.find((x) => x.id === s.parentId) : undefined;
  const yolo = s.mode === 'yolo';
  const busy = isBusy(s.state);
  const controlLock = sessionControlLock(s);
  const stop = () => void actions.cancel();

  // Same optimistic send as the desktop (shared hook): pending at once, and the text comes back when it
  // did not go out.
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    jumpToLatest();
    setText('');
    if (!(await sends.send(t))) setText(restoreDraft(typed.current, t));
  };
  const setMode = async (mode: ApprovalMode, confirmYolo?: boolean) => {
    if (await actions.setMode(mode, { confirmYolo: !!confirmYolo })) setSheet(null);
  };

  return (
    <PreviewOpener.Provider value={setPeek}>
      <div className="phd">
        <BackButton onBack={nav.back} />
        <Avatar provider={s.provider} size="l" />
        <div className="grow">
          <h1 className="ttl">{s.title}</h1>
          <div className="pchat-state">
            <span className={`dot ${limited ? 'err' : phoneStateDot(s.state, mine.length > 0)}`} />
            <span className="ell">{limited ? 'Paused' : statusText(s, mine.length > 0, parent).text}</span>
            {native && <span className="pchat-native">· Native</span>}
            {inWorktree(s.worktreePath) && <span className="pchat-native">· Worktree</span>}
          </div>
        </div>
      </div>
      <div className="pbody">
        <div className="pstream scroll" ref={streamRef} onScroll={onScroll} data-testid="ph-chat">
          <div className="ptranscript" ref={contentRef} onClickCapture={onExpand}>
            {[...main, ...pending].map((it) => (
              <Item key={it.id} it={it} nav={nav} providerOf={providerOf} sessionId={sessionId} />
            ))}
            <PendingSends
              phone
              pending={sends.pending}
              failed={sends.failed}
              onRetry={sends.retry}
              onDismiss={sends.dismiss}
            />
            {stale && <StaleCard />}
            {mine.map((p) =>
              p.questions ? (
                <QuestionCard key={p.id} req={p} provider={s.provider} layout="stack" />
              ) : (
                <AskCard key={p.id} p={p} />
              ),
            )}
            {spawns.length > 0 && <SpawnCards requests={spawns} phone />}
            {native && <NativeAsk attention={attention} onTerminal={() => {}} onCancelQueued={stop} />}
            {limited && u && <LimitCard s={s} usage={u} onHandoff={(p) => void handoff(p)} />}
          </div>
        </div>
        {!following && (
          <button type="button" className="btn pjump" onClick={jumpToLatest}>
            <Icon name="cd" size="s" />
            Jump to latest
          </button>
        )}
      </div>
      <div className="pcmp">
        <textarea
          rows={2}
          value={text}
          disabled={limited || !!controlLock}
          aria-label="Message"
          placeholder={controlLock ?? 'Write a message…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && busy && !controlLock) {
              e.preventDefault();
              stop();
            }
          }}
        />
        <div className="pcmp-actions">
          <ModelControl
            s={s}
            info={byBackend.get(s.backend)}
            presentation="sheet"
            lockedReason={controlLock}
            onStartNew={(preset) => nav.newSession(undefined, preset)}
          />
          <button
            type="button"
            className={`pmode${yolo ? ' yolo' : ''}${controlLock ? ' ag-locked' : ''}`}
            aria-label={`Approval mode: ${MODES[s.mode].label}`}
            title={controlLock}
            disabled={!!controlLock}
            onClick={() => setSheet('mode')}
            data-testid="ph-mode-chip"
          >
            <Icon name={MODES[s.mode].icon} size="s" />
            {MODES[s.mode].short}
            <Icon name={controlLock ? 'lock' : 'cd'} size="s" />
          </button>
          <UsageButton
            u={u}
            limited={limited}
            warnAt={settings?.usageWarnPct ?? 90}
            onOpen={() => setSheet('usage')}
          />
          <span className="sp" />
          {composerButton(busy, text, !controlLock) === 'stop' ? (
            <button type="button" className="send" onClick={stop} aria-label="Stop" data-testid="ph-stop">
              <Icon name="stop" />
            </button>
          ) : (
            <button
              type="button"
              className={`send${text.trim() && !limited && !controlLock ? '' : ' off'}`}
              disabled={!text.trim() || limited || !!controlLock}
              title={controlLock}
              onClick={send}
              aria-label="Send"
            >
              <Icon name="send" />
            </button>
          )}
        </div>
      </div>
      {sheet === 'mode' && (
        <ModeSheet
          s={s}
          info={byBackend.get(s.backend)}
          onPick={(m) => (m === 'yolo' ? setSheet('yolo') : setMode(m))}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'yolo' && (
        <YoloSheet s={s} onConfirm={() => setMode('yolo', true)} onCancel={() => setSheet('mode')} />
      )}
      {sheet === 'usage' && (
        <UsageSheet
          usage={usage}
          agents={agents}
          activeProvider={s.provider}
          sessionId={s.id}
          warnPct={settings?.usageWarnPct ?? 90}
          onClose={() => setSheet(null)}
        />
      )}
      {peek && <PreviewSheet path={peek} onClose={() => setPeek(null)} />}
    </PreviewOpener.Provider>
  );
}

function UsageButton({
  u,
  limited,
  warnAt,
  onOpen,
}: {
  u?: ProviderUsage | undefined;
  limited: boolean;
  warnAt: number;
  onOpen: () => void;
}) {
  const windows = compactWindows(u);
  const text = windows.length
    ? windows.map((w) => `${windowShort(w)} ${usageWindowText(w)}`).join(' · ')
    : 'Usage';
  const near = windows.some((w) => w.usedPct !== null && w.usedPct >= warnAt);
  return (
    <button
      type="button"
      className="pus"
      onClick={onOpen}
      data-testid="ph-usage-strip"
      aria-label={`Plan usage: ${text}`}
    >
      <Icon name="bolt" size="s" />
      <span className={limited ? 'bad-t' : near ? 'warn-t' : ''}>{text}</span>
    </button>
  );
}
