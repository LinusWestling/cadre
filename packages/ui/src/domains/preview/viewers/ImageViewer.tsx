import { useEffect, useState } from 'react';
import { Segmented } from '../../../design/controls.tsx';
import { formatBytes } from '../useSignedUrl.ts';
import type { ViewerProps } from './types.ts';

export function ImageViewer({ item, url, setTools, onReady }: ViewerProps) {
  const [fit, setFit] = useState(true);
  const [dim, setDim] = useState<string>('');
  useEffect(() => {
    setTools(
      <>
        <span className="t3 xs">
          {dim} {dim && '·'} {formatBytes(item.size)}
        </span>
        <Segmented
          value={fit ? 'fit' : 'full'}
          onChange={(v) => setFit(v === 'fit')}
          ariaLabel="Zoom"
          options={[
            { value: 'fit', label: 'Fit' },
            { value: 'full', label: '1:1' },
          ]}
        />
      </>,
    );
  }, [fit, dim, item.size, setTools]);
  return (
    <div className={`canvas pv-image-canvas${fit ? ' fit' : ''}`}>
      <img
        src={url}
        alt={item.path}
        data-testid="pv-image"
        decoding="sync"
        onLoad={(e) => {
          setDim(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`);
          onReady();
        }}
        onError={onReady}
        className={`pv-img ${fit ? 'fit' : 'full'}`}
      />
    </div>
  );
}
