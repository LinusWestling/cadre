import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { latest } from '../../api/latest.ts';
import { Menu, PortalPopover } from '../../design/Popover.tsx';
import type { useImportLookup } from './data.ts';
import type { Destination } from './importDefinition.ts';
import type { Definition } from './symbols.ts';

export function DiffCall({
  path,
  lookup,
  target,
  text,
  name,
  open,
}: {
  path: string;
  lookup: ReturnType<typeof useImportLookup>;
  target: Definition;
  text: string;
  name: string;
  open: (to: Destination) => void;
}) {
  const [jumps] = useState(latest);
  // A new source revision can reuse the same span at this column.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a target or lookup change invalidates pending jumps
  useLayoutEffect(() => jumps.cancel, [jumps, target, lookup]);
  const [verified, setVerified] = useState(false);
  useEffect(() => {
    let live = true;
    setVerified(false);
    if (target.imported)
      void lookup.verify(target.imported).then((ok) => {
        if (live) setVerified(ok);
      });
    return () => {
      live = false;
    };
  }, [lookup, target]);
  const ref = useRef<HTMLSpanElement>(null);
  const selectedBeforeClick = useRef(false);
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [hover, setHover] = useState(false);
  const [loading, setLoading] = useState(false);
  const [info, setInfo] = useState<Definition & { path?: string }>();
  useEffect(() => {
    if (!hover) return;
    let active = true;
    const timer = setTimeout(async () => {
      if (target.imported) setLoading(true);
      const found = target.imported && (await lookup.resolve(target.imported, () => active));
      if (active) {
        setLoading(false);
        setInfo(target.imported ? found : target);
      }
    }, 350);
    return () => {
      active = false;
      clearTimeout(timer);
      setLoading(false);
      setInfo(undefined);
    };
  }, [hover, target, lookup]);
  function jump() {
    const live = jumps.begin();
    if (target.imported) void lookup.resolve(target.imported, live, open);
    else open({ path, from: target.from, name });
  }
  // Colour only verified calls. A direct hover or jump can still resolve an import past
  // the automatic verification budget for this file.
  const resolved = !target.imported || verified || !!info;
  return (
    <>
      <span
        ref={ref}
        className={
          target.kind === 'value'
            ? 'syn-reference'
            : target.kind === 'type'
              ? 'syn-reference syn-type'
              : resolved
                ? 'syn-call'
                : 'syn-function'
        }
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onMouseDown={(event) => {
          // WebKit selects a word between mouse-down and contextmenu. Only a pre-existing
          // selection on this call belongs to the diff's Ask AI / Copy menu.
          const selection = window.getSelection();
          selectedBeforeClick.current =
            !!selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true);
        }}
        onContextMenu={(event) => {
          const selected = window.getSelection()?.toString().trim();
          if (selectedBeforeClick.current && selected) return;
          event.preventDefault();
          setHover(false);
          setMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        {text}
      </span>
      {menu && (
        <Menu
          at={menu}
          width={190}
          onClose={() => setMenu(undefined)}
          items={[{ label: 'Go to Definition', run: jump }]}
        />
      )}
      {hover && (info || loading) && (
        <PortalPopover
          anchor={ref.current}
          width={380}
          fit={180}
          onClose={() => setHover(false)}
          className="code-definition"
        >
          {info ? (
            <>
              <code>{info.signature}</code>
              {info.description && <p>{info.description}</p>}
              <span className="t3 xs">
                {info.path ?? path}:{info.line} · Right-click to go to definition
              </span>
            </>
          ) : (
            <span role="status">Loading definition…</span>
          )}
        </PortalPopover>
      )}
    </>
  );
}
