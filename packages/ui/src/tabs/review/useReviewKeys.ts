import { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { REVIEW_OPEN } from '../../state/reviewLink.ts';
import type { ChangedFile } from './changes.ts';
import type { View } from './ReviewBar.tsx';
import { type ReviewItem, type Selection, type Sidebar, stageStep, step } from './selection.ts';
import type { useGit } from './useGit.ts';
import { REVIEW_CMD, type ReviewCmd } from './util.ts';

type GitResult = ReturnType<ReturnType<typeof useGit>>;

export interface ReviewKeyState {
  active: boolean;
  revealSidebar: () => void;
  items: readonly ReviewItem[];
  sel: Selection | null;
  sidebar: Sidebar;
  effView: View;
  compact: boolean;
  changeByPath: ReadonlyMap<string, ChangedFile>;
  bulkAction: 'stage' | 'unstage' | undefined;
  stage: (paths: string[]) => GitResult;
  unstage: (paths: string[]) => GitResult;
  setSel: (s: Selection | null | ((cur: Selection | null) => Selection | null)) => void;
  clearFilter: () => void;
  toggleWrap: () => void;
  setView: (v: View) => void;
  showKeys: () => void;
}

const query = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

/**
 * Review without the mouse (see ShortcutsModal). Works whenever the review screen is active and focus
 * is not in a text field or dialog. Reads the latest state through a ref, so the listener is added once.
 */
export function useReviewKeys(state: ReviewKeyState) {
  const live = useRef(state);
  live.current = state;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const k = live.current;
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || !k.active) return;
      const t = e.target as HTMLElement | null;
      if (query('.veil')) return;
      if (t?.closest('input,textarea,select,[contenteditable="true"],.cm-editor,.pop,.xterm,[role=dialog]')) {
        if (e.key === 'Escape' && t.matches('[data-testid=file-filter]')) {
          if ((t as HTMLInputElement).value) k.clearFilter();
          else t.blur();
        }
        if (e.key === 'Escape' && t.matches('[data-testid=commit-message]')) {
          t.blur();
          query('[data-testid=file-row][aria-current=true]')?.focus();
        }
        return;
      }
      const onButton = !!t?.closest('button,a,[role=tab]');
      const inFiles = !!t?.closest('.flist');
      const go = (delta: number) => {
        if (k.sidebar === 'files') return;
        const n = step(k.items, k.sel, delta);
        if (n) k.setSel(n);
      };
      const stageSel = () => {
        if (k.sidebar !== 'changes' || k.bulkAction) return;
        const cur = k.sel;
        const s = stageStep(k.items, cur, k.changeByPath);
        if (!cur || !s) return;
        const op = s.action === 'stage' ? k.stage(s.paths) : k.unstage(s.paths);
        void op.then((result) => {
          const next = s.next;
          if (result?.ok && next) k.setSel((c) => (c?.path === cur.path ? next : c));
        });
      };
      const handled = (fn: () => void) => {
        fn();
        e.preventDefault();
      };
      const focusSidebar = (el: HTMLElement) => {
        flushSync(k.revealSidebar);
        el.focus();
      };
      switch (e.key) {
        case 'j':
          return handled(() => go(1));
        case 'k':
          return handled(() => go(-1));
        case 'ArrowDown':
          if (inFiles || t === document.body) return handled(() => go(1));
          return;
        case 'ArrowUp':
          if (inFiles || t === document.body) return handled(() => go(-1));
          return;
        case 's':
          return handled(stageSel);
        case ' ':
          if (inFiles && !onButton) return handled(stageSel);
          return;
        case 'c': {
          const box = query('[data-testid=commit-message]');
          if (box) return handled(() => focusSidebar(box));
          return;
        }
        case 'w':
          return handled(k.toggleWrap);
        case 'v':
          if (!k.compact && k.sidebar !== 'files')
            return handled(() => k.setView(k.effView === 'split' ? 'uni' : 'split'));
          return;
        case 'e':
          return handled(() => k.setView(k.effView === 'edit' ? 'uni' : 'edit'));
        case ']':
        case '[': {
          const btns = [...document.querySelectorAll<HTMLElement>('.review-diff [data-hunk-primary]')];
          if (btns.length === 0) return;
          const i = btns.indexOf(document.activeElement as HTMLElement);
          const n = btns[(i + (e.key === ']' ? 1 : -1) + btns.length) % btns.length] as HTMLElement;
          n.focus();
          n.scrollIntoView({ block: 'nearest' });
          return e.preventDefault();
        }
        case '/': {
          const f = query<HTMLInputElement>('[data-testid=file-filter]');
          if (f) return handled(() => focusSidebar(f));
          return;
        }
        case '?':
          return handled(k.showKeys);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  // Keep the selected file in view when the selection moves to a different path.
  const selectedPath = state.sel?.path;
  useEffect(() => {
    if (selectedPath)
      query('[data-testid=file-row][aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [selectedPath]);
}

/** Commands from the ⋯ menu, branch pill, toasts and the palette (`sendReviewCmd`), and "Open in review" requests. */
export function useReviewCommands(onCmd: (cmd: ReviewCmd) => void, onOpenRequest: () => void) {
  const live = useRef({ onCmd, onOpenRequest });
  live.current = { onCmd, onOpenRequest };
  useEffect(() => {
    const cmd = (e: Event) => live.current.onCmd((e as CustomEvent<ReviewCmd>).detail);
    const open = () => live.current.onOpenRequest();
    window.addEventListener(REVIEW_CMD, cmd);
    window.addEventListener(REVIEW_OPEN, open);
    // A request made while this tab was hidden (its listener was off) is still waiting: read it now.
    open();
    return () => {
      window.removeEventListener(REVIEW_CMD, cmd);
      window.removeEventListener(REVIEW_OPEN, open);
    };
  }, []);
}
