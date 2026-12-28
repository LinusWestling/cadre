import type { GitCommit } from '@aieditor/shared';
import { useMemo, useState } from 'react';
import { useCommitPages } from '../../domains/git/data.ts';
import { ends, pickEnd, type Range, singleCommit } from './comparison.ts';

export function useHistory(active: boolean, repoId: string | undefined, head: string | null) {
  const [all, setAll] = useState(false);
  const pages = useCommitPages(active, head, all);
  const [choice, choose] = useState<{ key: string; range: Range }>();
  const key = JSON.stringify([repoId, head]);
  const first = pages.commits[0];
  const range = useMemo(
    () => (choice?.key === key ? choice.range : first ? singleCommit(first) : null),
    [choice, key, first],
  );
  const pair = range && ends(range);
  const byId = useMemo(() => new Map(pages.commits.map((c) => [c.oid, c])), [pages.commits]);
  function select(next: Range) {
    choose({ key, range: next });
  }
  return {
    ...pages,
    all,
    range,
    pair,
    byId,
    scope: (value: boolean) => {
      if (value !== all) {
        setAll(value);
        if (!value) choose(undefined);
      }
    },
    single: (c: GitCommit) => select(singleCommit(c)),
    pick: (side: 'from' | 'to', c: GitCommit) => {
      if (range && pair?.[side] !== c.oid) select(pickEnd(range, side, c));
    },
    swap: () => {
      if (range?.query.from && range.query.from !== range.query.to)
        choose((old) => {
          const current = old?.key === key ? old.range : range;
          return { key, range: { ...current, reversed: !current.reversed } };
        });
    },
    select,
  };
}
export type History = ReturnType<typeof useHistory>;
