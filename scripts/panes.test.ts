import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const src = new URL('../packages/ui/src/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, src), 'utf8');
/** Onboarding cards arrive over the wallpaper by design. */
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /^(design|shell|tabs|domains|features)\/.*(?<!\.test)\.tsx?$/.test(file))
  .filter((file) => !file.startsWith('features/onboarding/'));
const screens = sources.filter((file) => !file.startsWith('design/'));

it('pins every property that could bare the wallpaper, above any animation', () => {
  const rule = /\.pane,\s*\.panes\s*\{([^}]*)\}/.exec(read('design/panes.css'))?.[1];
  const pinned = [...(rule ?? '').matchAll(/([\w-]+):\s*[\w]+\s*!important/g)].map((match) => match[1]);
  expect(pinned.sort()).toEqual([
    'clip-path',
    'filter',
    'mask',
    'opacity',
    'rotate',
    'scale',
    'transform',
    'translate',
  ]);
  expect(read('main.tsx')).toContain("import './design/panes.css';");
});

it('leaves drawing a pane to the kit, so a screen cannot have one that moves', () => {
  expect(screens.length).toBeGreaterThan(100);
  // `panel` as a class name in any string: "panel grow", 'panel', `panel rail${x}`. Not the icon of that name.
  const own = sources.filter((file) =>
    /(?<!(?:icon|name)=)(["'`])(?:[a-z][\w-]* )*panel(?=["'`$ ])/.test(read(file)),
  );
  expect(own, 'use Pane from design/Pane.tsx').toEqual(['design/Pane.tsx']);
  // The setup card moves, so only onboarding may use it.
  expect(screens.filter((file) => read(file).includes('SetupPanel'))).toEqual([]);
});

it('keeps the Agent surface outside session keys, loading states and hidden drafts', () => {
  const agent = read('tabs/agent/AgentTab.tsx');
  const workspace = agent.match(/<WorkspacePane>([\s\S]*?)<\/WorkspacePane>/g);
  expect(workspace, 'use one unkeyed WorkspacePane in AgentTab').toHaveLength(1);
  for (const view of ['Chat', 'DraftChat', 'SwitchingChat', 'NativeSessionView', 'Automations']) {
    expect(workspace?.[0]).toContain(`<${view}`);
  }
  const styles = read('design/panes.css');
  expect(styles).toMatch(/\.workspace-pane\s*\{[^}]*background-color:\s*var\(--glass\)\s*!important/);
  expect(styles).toMatch(/\.workspace-pane\s*\{[^}]*backdrop-filter:\s*var\(--skin-filter\)\s*!important/);
});

it('reveals what is in a pane, never the pane: screens go through PaneContent or Modal', () => {
  expect(screens.filter((file) => read(file).includes('useReveal'))).toEqual([]);
});

it('keeps the workspace tab label class to the top bar, so no screen can stretch it', () => {
  const label = /<span className="([\w-]+)">\{id === 'review'/.exec(read('shell/TopBar.tsx'))?.[1];
  expect(label).toBeTruthy();
  const styled = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.css') && new RegExp(`\\.${label}(?![\\w-])`).test(read(file)));
  expect(styled).toEqual(['design/app.css']);
});

it('renders the entrance beside the laid-out workspace as a pointer-transparent overlay', () => {
  const shell = read('shell/Shell.tsx');
  expect(shell).toMatch(/<Panes className="body"[\s\S]*?<\/Panes>[\s\S]*?{entrance && <WorkspaceEntrance/);
  const css = read('features/onboarding/onboarding.css');
  expect(css).toMatch(
    /\.setup-departure,\.workspace-entrance\{[^}]*position:absolute[^}]*pointer-events:none/,
  );
});

it('covers the wallpaper before the handshake and through restoration', () => {
  expect(read('shell/Shell.tsx')).toMatch(
    /setup === undefined\) \{\s*return \(\s*<div className="win app startup"/,
  );
  expect(read('design/panes.css')).toMatch(/\.win\.app\.startup\s*\{\s*background:\s*var\(--skin-base\)/);
});
