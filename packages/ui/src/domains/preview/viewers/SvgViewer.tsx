import { useEffect, useState } from 'react';
import { Segmented } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { useFetched } from '../useSignedUrl.ts';
import type { ViewerProps } from './types.ts';

/** SVG is only ever shown through <img>: scripts inside never run. Source is shown as inert text. */
export function SvgViewer({ item, url, setTools, onReady }: ViewerProps) {
  const [mode, setMode] = useState<'render' | 'source'>('render');
  const src = useFetched<string>(mode === 'source' ? url : undefined, 'text');
  useEffect(() => {
    setTools(
      <>
        <Segmented
          value={mode}
          onChange={setMode}
          ariaLabel="View"
          options={[
            { value: 'render', label: 'Render' },
            { value: 'source', label: 'Source' },
          ]}
        />
        <span className="chip">
          <Icon name="shield" size="s" />
          scripts disabled
        </span>
      </>,
    );
  }, [mode, setTools]);
  if (mode === 'source')
    return (
      <div className="fill pv-scroll">
        <pre
          className="term pv-src"
          data-testid="pv-svg-source"
          data-file-text={src.data === undefined ? undefined : true}
        >
          {src.data ?? src.error ?? 'Loading…'}
        </pre>
      </div>
    );
  return (
    <div className="canvas pv-svg-canvas">
      <div className="pv-svg-card">
        <img src={url} alt={item.path} data-testid="pv-svg" onLoad={onReady} onError={onReady} />
      </div>
    </div>
  );
}
