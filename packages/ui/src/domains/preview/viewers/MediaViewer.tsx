import { useEffect, useRef, useState } from 'react';
import { useReady } from '../../../design/hooks/useHandover.ts';
import { Icon } from '../../../design/Icon.tsx';
import type { ViewerProps } from './types.ts';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function VideoViewer({ url, setTools, onReady }: ViewerProps) {
  const [info, setInfo] = useState('');
  const [rate, setRate] = useState(1);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    setTools(
      <>
        <span className="t3 xs">{info}</span>
        <button
          type="button"
          className="btn sm ghost"
          title="Playback speed"
          onClick={() => {
            const next = ({ 1: 1.5, 1.5: 2, 2: 0.5, 0.5: 1 } as Record<number, number>)[rate] ?? 1;
            setRate(next);
            if (ref.current) ref.current.playbackRate = next;
          }}
        >
          {rate}×
        </button>
      </>,
    );
  }, [info, rate, setTools]);
  return (
    <div className="canvas pv-svg-canvas">
      {/* biome-ignore lint/a11y/useMediaCaption: previewing arbitrary repo files, no captions exist */}
      <video
        ref={ref}
        src={url}
        controls
        data-testid="pv-video"
        onLoadedMetadata={(e) =>
          setInfo(
            `${fmt(e.currentTarget.duration)} · ${e.currentTarget.videoWidth} × ${e.currentTarget.videoHeight}`,
          )
        }
        onLoadedData={onReady}
        onError={onReady}
        className="pv-video"
      />
    </div>
  );
}

const BARS = 110;

/** Waveform + transport. Peaks come from decoding the file locally; if decoding fails the bars stay flat. */
export function AudioViewer({ url, setTools, onReady }: ViewerProps) {
  useReady(onReady, true);
  const ref = useRef<HTMLAudioElement>(null);
  const [peaks, setPeaks] = useState<number[]>(() => Array.from({ length: BARS }, () => 0.08));
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const buf = await (await fetch(url)).arrayBuffer();
      const ac = new AudioContext();
      const audio = await ac.decodeAudioData(buf);
      void ac.close();
      const ch = audio.getChannelData(0);
      const step = Math.max(1, Math.floor(ch.length / BARS));
      const p = Array.from({ length: BARS }, (_, i) => {
        let max = 0;
        for (let j = i * step; j < Math.min(ch.length, (i + 1) * step); j += 8)
          max = Math.max(max, Math.abs(ch[j] ?? 0));
        return max;
      });
      const top = Math.max(...p, 0.0001);
      if (live) setPeaks(p.map((x) => Math.max(0.06, x / top)));
      setTools(
        <span className="t3 xs">
          {fmt(audio.duration)} · {Math.round(audio.sampleRate / 100) / 10} kHz ·{' '}
          {audio.numberOfChannels === 1 ? 'mono' : 'stereo'}
        </span>,
      );
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [url, setTools]);

  const progress = dur ? t / dur : 0;
  return (
    <div className="canvas pv-svg-canvas">
      <div className="card pad stack pv-audio">
        {/* biome-ignore lint/a11y/useMediaCaption: previewing arbitrary repo files */}
        <audio
          ref={ref}
          src={url}
          loop={loop}
          data-testid="pv-audio"
          onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
        <div
          className="pv-wave"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            if (ref.current && dur) ref.current.currentTime = ((e.clientX - r.left) / r.width) * dur;
          }}
        >
          {peaks.map((h, i) => (
            <i
              // biome-ignore lint/suspicious/noArrayIndexKey: bars are positional
              key={i}
              className={i / BARS < progress ? 'played' : undefined}
              style={{ height: `${Math.round(h * 92)}%` }}
            />
          ))}
        </div>
        <div className="row">
          <button
            type="button"
            className="btn icon"
            onClick={() => (playing ? ref.current?.pause() : void ref.current?.play())}
          >
            <Icon name={playing ? 'stop' : 'play'} size="s" />
          </button>
          <span className="mono xs">
            {fmt(t)} / {fmt(dur)}
          </span>
          <span className="sp" />
          <button
            type="button"
            className={`btn sm ${loop ? '' : 'ghost'}`}
            onClick={() => setLoop((l) => !l)}
          >
            Loop
          </button>
        </div>
      </div>
    </div>
  );
}
