import { useEffect, useMemo, useState } from 'react';
import { useReady } from '../../../design/hooks/useHandover.ts';
import { Empty } from '../../../design/layout.tsx';
import { useFetched } from '../useSignedUrl.ts';
import { parseCsv } from './csv.ts';
import { Grid, GridFilter } from './Grid.tsx';
import type { ViewerProps } from './types.ts';

export function CsvViewer({ item, url, setTools, onReady }: ViewerProps) {
  const [filter, setFilter] = useState('');
  const { data, error } = useFetched<string>(url, 'text');
  const rows = useMemo(
    () => (data === undefined ? [] : parseCsv(data, item.path.endsWith('.tsv') ? '\t' : ',')),
    [data, item.path],
  );
  useEffect(() => {
    setTools(
      <>
        <span className="t3 xs">
          {Math.max(0, rows.length - 1)} rows · {rows[0]?.length ?? 0} columns
        </span>
        <GridFilter value={filter} onChange={setFilter} />
      </>,
    );
  }, [rows, filter, setTools]);
  useReady(onReady, data !== undefined || !!error);
  if (error) return <Empty tone="t2">Could not load: {error}</Empty>;
  return <Grid rows={rows} filter={filter} />;
}
