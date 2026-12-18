import {
  type AgentBackendInfo,
  type BackendId,
  modelLabel,
  PROVIDERS,
  type ProviderId,
} from '@aieditor/shared';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Segmented } from '../../design/controls.tsx';
import { useEscape } from '../../design/hooks/useEscape.ts';
import { usePopover } from '../../design/hooks/usePopover.ts';
import { usePref } from '../../design/hooks/usePref.ts';
import { Icon } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { ProviderDot } from '../../design/ProviderDot.tsx';
import { Sheet } from '../../design/Sheet.tsx';
import { useApp } from '../../state/app.tsx';
import { agentParts } from '../sessions/list.ts';
import { useSettings } from '../settings/data.ts';
import { AgentChoices } from './AgentChoices.tsx';
import { INSTALL } from './AgentConnect.tsx';
import { useModels } from './data.ts';
import { agentChip, effortLabel, effortName } from './effort.ts';
import { closesOnPick, filterModelGroup, menuSide, pickerView } from './logic.ts';
import { readHiddenModels, useHiddenModels } from './modelPrefs.ts';
import { draftDefaults, lastPickFor } from './picks.ts';
import { providerStatus } from './providerStatus.ts';
import type { AgentRole } from './suggestions.ts';
import './ModelPicker.css';

const IDS = Object.keys(PROVIDERS) as ProviderId[];
/** Width of the desktop menu (ModelPicker.css .ag-model-pop). */
const MENU_W = 300;

const BACKEND_NAME: Partial<Record<BackendId, string>> = {
  'claude-native': 'Native CLI',
  'claude-acp': 'ACP adapter',
  'antigravity-acp': 'Antigravity',
  'gemini-cli-acp': 'Gemini CLI',
};

/** The draft composer's agent · model chip: every harness's models in one menu. */
export function AgentPicker({
  agents,
  provider,
  model,
  infoFor,
  onBackend,
  onPick,
  effort,
  presentation,
}: {
  agents: AgentBackendInfo[] | null;
  provider: ProviderId;
  model: string | undefined;
  /** The backend a new session of this harness would use. */
  infoFor: (p: ProviderId) => AgentBackendInfo | undefined;
  onBackend: (p: ProviderId, backend: BackendId) => void;
  onPick: (provider: ProviderId, model: string | undefined) => void;
  /** Effort lives in the same menu (the chip says "Opus · Medium effort"). */
  effort?: { value: string | undefined; onChange: (effort: string) => void };
  /** `sheet`: the phone's bottom sheet. */
  presentation?: 'popover' | 'sheet';
}) {
  const role = useState<AgentRole>('Build');
  const { settings } = useSettings();
  const info = infoFor(provider);
  const models = useModels(info);
  const label = PROVIDERS[provider].label;
  const takesEffort = !!effort && (info?.efforts?.length ?? 0) > 0;
  const modelName = agentParts({ provider, model }, models ?? undefined).model;
  return (
    <ModelPicker
      providers={IDS}
      agentChoices={
        <AgentChoices
          draft
          role={role}
          agents={agents}
          infoFor={infoFor}
          selected={provider}
          onChoose={(p) => {
            if (p === provider) return;
            const target = infoFor(p);
            const hidden = readHiddenModels(p, target?.backend);
            onPick(p, draftDefaults(lastPickFor(p), target, settings, hidden).model);
          }}
        />
      }
      agents={agents}
      provider={provider}
      model={model}
      infoFor={infoFor}
      onBackend={onBackend}
      onPick={onPick}
      chip={agentChip(modelName, takesEffort ? effort?.value : undefined)}
      footer={
        takesEffort && effort ? (
          <div className="ag-ml-effort">
            <span className="cap">Effort</span>
            <EffortControl info={info} value={effort.value} onChange={effort.onChange} full />
            <span className="xs t3">Higher effort thinks longer and uses more of your plan.</span>
          </div>
        ) : undefined
      }
      chipClass="ag-picker"
      {...(presentation ? { presentation } : {})}
      chipTestId="agent-picker"
      menuTestId="agent-menu"
      ariaLabel={`Agent: ${label}${model ? `, model ${modelLabel(model, models ?? undefined)}` : ''}`}
    />
  );
}

/**
 * A chip that opens one list of models under their harness names. Headers and the Advanced rows keep
 * it open, and so does a model pick when the effort footer is there to set next. Type to filter, arrows to move, Enter to pick, Esc to close.
 */
export function ModelPicker({
  providers,
  agentChoices,
  agents,
  provider,
  model,
  infoFor,
  onBackend,
  onPick,
  chip,
  chipClass = '',
  chipTestId,
  menuTestId,
  ariaLabel,
  title,
  footer,
  presentation = 'popover',
  newChat = false,
  modelLockedReason,
}: {
  providers: ProviderId[];
  agentChoices?: ReactNode;
  agents: AgentBackendInfo[] | null;
  provider: ProviderId;
  model: string | undefined;
  infoFor: (p: ProviderId) => AgentBackendInfo | undefined;
  /** Set to offer the backend override of harnesses that have several. */
  onBackend?: (p: ProviderId, backend: BackendId) => void;
  onPick: (provider: ProviderId, model: string | undefined) => void;
  chip: string;
  chipClass?: string;
  chipTestId: string;
  menuTestId: string;
  ariaLabel?: string;
  title?: string;
  /** Under the list, e.g. the effort control. */
  footer?: ReactNode;
  presentation?: 'popover' | 'sheet';
  /** Other harnesses open a preselected draft instead of changing this session. */
  newChat?: boolean;
  /** The current harness's model rows stay visible but disabled. */
  modelLockedReason?: string | undefined;
}) {
  // Outside click closes it; Escape closes it and gives the focus back to the chip.
  const { open, setOpen, ref } = usePopover<HTMLDivElement>(presentation !== 'sheet');
  const [query, setQuery] = useState('');
  const [lastView, setLastView] = usePref('agent.pickerView', 'agents');
  const view = pickerView(!!agentChoices, lastView, query);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{
    top?: string;
    bottom?: string;
    left?: number;
    right?: number;
    maxHeight?: number;
  }>({});

  // Open above the whole composer, not over its text, and stay inside the window.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ref` is usePopover's stable ref; run on open only
  useLayoutEffect(() => {
    if (!open || presentation === 'sheet') return;
    const me = ref.current?.getBoundingClientRect();
    if (!me) return;
    const top = ref.current?.closest('.cmp')?.getBoundingClientRect().top ?? me.top;
    // The panel clips what leaves it: the room is what is left inside it, not inside the window.
    const clip = ref.current?.closest('.panel')?.getBoundingClientRect();
    const side = menuSide({
      chipTop: me.top,
      chipBottom: me.bottom,
      composerTop: top,
      clipTop: clip?.top ?? 0,
      clipBottom: clip?.bottom ?? window.innerHeight,
    });
    setPlace({
      ...(side.above
        ? { bottom: `calc(100% + ${Math.max(0, me.top - top) + 6}px)` }
        : { top: 'calc(100% + 6px)', bottom: 'auto' }),
      // Opens rightward from the chip when it fits (the draft's chip sits on the left), else leftward.
      ...(me.left + MENU_W + 8 <= window.innerWidth
        ? { left: 0 }
        : { right: Math.min(0, me.right - MENU_W - 8) }),
      maxHeight: side.maxHeight,
    });
    search.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  useEscape(close, open && presentation === 'popover');

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLSelectElement) return;
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    const rows = [
      ...(list.current?.querySelectorAll<HTMLButtonElement>(
        view === 'agents' ? '[data-nav]' : '[data-nav], button[aria-expanded]',
      ) ?? []),
    ];
    const inSearch = e.target === search.current;
    // The row that Enter / ArrowDown reach from the search box: the first match, else the current model.
    const lead =
      (query.trim() ? undefined : rows.find((r) => r.getAttribute('aria-checked') === 'true')) ??
      rows.find((r) => r.hasAttribute('data-model'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (inSearch) {
        (e.key === 'ArrowDown' ? (lead ?? rows[0]) : rows.at(-1))?.focus();
        return;
      }
      const next = rows.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1);
      (rows[next] ?? search.current)?.focus();
    } else if (e.key === 'Enter' && inSearch) {
      e.preventDefault();
      lead?.click();
    } else if (!inSearch && e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey) {
      search.current?.focus();
    }
  };

  const choices = (
    <>
      <input
        ref={search}
        className="ag-ml-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter models…"
        aria-label="Filter models"
        spellCheck={false}
        data-testid="model-filter"
      />
      {agentChoices && (
        <Segmented
          className="ag-ml-view"
          ariaLabel="Picker view"
          value={view}
          options={[
            { value: 'agents', label: 'Agents' },
            { value: 'models', label: 'Models' },
          ]}
          onChange={(next) => {
            if (next === 'agents') setQuery('');
            setLastView(next);
            if (presentation === 'popover') search.current?.focus();
          }}
        />
      )}
      <div ref={list} key={view} className="ag-ml-list">
        {view === 'agents'
          ? agentChoices
          : providers.map((p) => (
              <ProviderGroup
                key={p}
                p={p}
                agents={agents}
                info={infoFor(p)}
                query={query.trim()}
                selected={p === provider ? (model ?? null) : undefined}
                startNew={newChat && p !== provider}
                lockedReason={p === provider ? modelLockedReason : undefined}
                onBackend={onBackend}
                onPick={(m) => {
                  if (closesOnPick(!!footer, newChat && p !== provider)) close();
                  onPick(p, m);
                }}
              />
            ))}
      </div>
      {view === 'models' && footer}
    </>
  );

  return (
    <div
      ref={ref}
      className={`ag-agentpick${presentation === 'sheet' ? ' sheetpick' : ''}`}
      onBlur={(e) => {
        if (presentation === 'popover' && open && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={`pill ghost sm ag-cmp-agent ${chipClass}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        onClick={() => {
          setQuery('');
          setOpen((o) => !o);
        }}
        data-testid={chipTestId}
      >
        <ProviderDot provider={provider} />
        <span className="xs t2 ell">{chip}</span>
        <Icon name="cd" size="s" />
      </button>
      {open &&
        (presentation === 'sheet' ? (
          <Sheet
            title={agentChoices ? 'Agent, model & effort' : 'Model & effort'}
            onClose={close}
            tall
            testId={menuTestId}
          >
            <div className="ag-model-sheet" onKeyDown={onKeyDown}>
              {choices}
            </div>
          </Sheet>
        ) : (
          <div
            className="pop ag-model-pop"
            role="dialog"
            aria-label={agentChoices ? 'Choose an agent or model' : 'Choose a model'}
            style={place}
            onKeyDown={onKeyDown}
            // Clicks on headers and gaps keep the focus (and the keyboard) in the menu.
            onMouseDown={(e) => {
              if (e.target instanceof Element && e.target.closest('select, label')) return;
              // A preferences select may disappear on this click. Keep focus inside the picker.
              if (document.activeElement instanceof HTMLSelectElement) search.current?.focus();
              if (e.target !== search.current && e.target !== list.current) e.preventDefault();
            }}
            data-testid={menuTestId}
          >
            {choices}
          </div>
        ))}
    </div>
  );
}

/** One harness's collapsible models and optional backend override. */
function ProviderGroup({
  p,
  agents,
  info,
  query,
  selected,
  startNew,
  lockedReason,
  onBackend,
  onPick,
}: {
  p: ProviderId;
  agents: AgentBackendInfo[] | null;
  info: AgentBackendInfo | undefined;
  query: string;
  /** The current model when this is the current harness (null: its CLI default). */
  selected: string | null | undefined;
  startNew: boolean;
  lockedReason: string | undefined;
  onBackend: ((p: ProviderId, backend: BackendId) => void) | undefined;
  onPick: (model: string | undefined) => void;
}) {
  const { toast } = useApp();
  const [advanced, setAdvanced] = useState(false);
  const [foldedQuery, setFoldedQuery] = useState('');
  const [collapsed, setCollapsed] = usePref(`agent.modelsCollapsed.${p}`, false, (s) => s === 'true');
  const { settings } = useSettings();
  const { hidden } = useHiddenModels(p, info?.backend);
  const st = providerStatus(p, agents, settings);
  const off = agents !== null && !st.ok && selected === undefined;
  const models = useModels(off ? undefined : info);
  const { label } = PROVIDERS[p];
  const shown = filterModelGroup(label, models ?? [], hidden, query);
  if (!shown) return null;
  const backends = (agents ?? []).filter(
    (a) => a.provider === p && a.installed && settings?.backends[a.backend]?.enabled !== false,
  );
  const overridden = info && st.backend && info.backend !== st.backend;
  const row = (id: string | undefined, name: string, hint?: string) => {
    const on = selected === (id ?? null);
    return (
      // biome-ignore lint/a11y/useSemanticElements: a menu choice, not a form radio
      <button
        key={id ?? ''}
        type="button"
        role="radio"
        aria-checked={on}
        className={`mi${on ? ' on' : ''}${lockedReason ? ' off' : ''}`}
        title={lockedReason ?? hint}
        disabled={!!lockedReason}
        onClick={() => onPick(id)}
        onContextMenu={(e) => {
          if (!id) return;
          e.preventDefault();
          navigator.clipboard?.writeText(id).then(
            () => toast(`Copied ${id}`),
            () => {},
          );
        }}
        data-nav
        data-model
        data-testid={id ? `model-${id}` : `model-default-${p}`}
      >
        {on ? <Icon name="check" size="s" /> : <span />}
        <span className="sm ell">{name}</span>
        <span className="m">{startNew ? 'Start new chat with…' : ''}</span>
      </button>
    );
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a titled group of choices, not a form fieldset
    <div className={`ag-ml-group${off ? ' off' : ''}`} role="group" aria-label={label}>
      <Disclosure
        label={
          <span className="row gap-1h min0">
            <ProviderDot provider={p} />
            <span className="cap ell">{label}</span>
          </span>
        }
        meta={st.line}
        open={query ? query !== foldedQuery : !collapsed}
        onToggle={() => {
          if (query) setFoldedQuery(foldedQuery === query ? '' : query);
          else setCollapsed(!collapsed);
        }}
        testId={`agent-row-${p}`}
      >
        {off ? (
          <div className="ag-ml-note mono ell" title={INSTALL[p]}>
            {INSTALL[p]}
          </div>
        ) : models === null ? (
          <div className="ag-ml-note">Asking the CLI for its models…</div>
        ) : models.length === 0 ? (
          row(undefined, 'CLI default model', 'The CLI did not list its models')
        ) : shown.length ? (
          shown.map((m) => row(m.id, m.label, m.description ?? m.id))
        ) : (
          <div className="ag-ml-note">{query ? 'No models match' : 'No visible models'}</div>
        )}
      </Disclosure>
      {!collapsed && !off && !query && onBackend && backends.length > 1 && (
        <>
          <button
            type="button"
            className="ag-ml-adv"
            aria-expanded={advanced}
            onClick={() => setAdvanced((a) => !a)}
            data-nav
            data-testid={`advanced-${p}`}
          >
            <Icon name={advanced ? 'cd' : 'cr'} size="s" />
            Advanced
            {overridden ? ` · ${BACKEND_NAME[info.backend] ?? info.backend}` : ''}
          </button>
          {advanced && (
            <div className="ag-ml-backends">
              {backends.map((b) => (
                <button
                  key={b.backend}
                  type="button"
                  className={`chip${b.backend === info?.backend ? ' on' : ''}`}
                  aria-pressed={b.backend === info?.backend}
                  onClick={() => onBackend(p, b.backend)}
                  data-nav
                  data-testid={`backend-${b.backend}`}
                >
                  {BACKEND_NAME[b.backend] ?? b.backend}
                  {b.backend === st.backend ? ' (default)' : ''}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Reasoning effort next to the model chip: one click switches, only the levels the backend takes. */
export function EffortControl({
  info,
  value,
  onChange,
  full,
  disabledReason,
}: {
  info: AgentBackendInfo | undefined;
  value: string | undefined;
  onChange: (effort: string) => void;
  /** Full names ("Medium") where there is room, as in the agent menu. */
  full?: boolean;
  disabledReason?: string | undefined;
}) {
  const levels = info?.efforts ?? [];
  if (levels.length === 0) return null;
  const unverified = info?.effortsUnverified ? ' (list not verified with the CLI)' : '';
  return (
    <Segmented
      ariaLabel="Effort"
      className="ag-effort"
      testId="effort-control"
      value={value ?? ''}
      onChange={onChange}
      options={levels.map((l) => ({
        value: l,
        label: full ? effortName(l) : effortLabel(l),
        title: disabledReason ?? `Effort: ${l}${unverified}`,
        disabled: !!disabledReason,
        testid: `effort-${l}`,
      }))}
    />
  );
}
