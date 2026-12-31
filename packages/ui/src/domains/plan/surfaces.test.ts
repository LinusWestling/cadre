import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the desktop Plan skin visible through all three views', () => {
  const css = ['plan.css', 'board.css', '../../domains/plan/notes.css']
    .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
    .join('\n');
  // The wallpaper token can contain gradients and URLs, which are invalid in color-mix.
  expect(css).not.toContain('var(--bg)');
  expect(css).not.toMatch(
    /^\.(plan-scroll|plan-notes|note-editor|plan-board|board-lanes)\s*\{[^}]*background:/m,
  );
});

it('gives each workspace and Plan mode an equal column independent of its label or badge', () => {
  const shell = readFileSync(new URL('../../design/app.css', import.meta.url), 'utf8');
  expect(shell).toMatch(
    /\.top \.tabs,\.seg\.navigation,\.settings-body \.seg\{[^}]*grid-auto-columns:minmax\(0,1fr\)/,
  );
  expect(readFileSync(new URL('PlanWorkspace.tsx', import.meta.url), 'utf8')).toContain('size="navigation"');
});

it('uses Plan fields for new and existing Board tasks and gives textareas vertical padding by default', () => {
  const editor = readFileSync(new URL('BoardEditor.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../design/components.css', import.meta.url), 'utf8');
  expect(editor.match(/className="plan-label"/g)).toHaveLength(3);
  expect(editor).toMatch(/<TextArea\s+className="plan-input"\s+rows=\{3\}/);
  expect(css).toMatch(/textarea\.in\s*\{[^}]*padding-block:var\(--s2\)/);
});

it('keeps phone tag controls at least 44px tall', () => {
  const css = readFileSync(new URL('../../domains/plan/notes.css', import.meta.url), 'utf8');
  expect(css).toMatch(
    /\.plan-notes\.mobile :is\([^)]*\.plan-select,\.plan-options>button\)\{min-height:44px/,
  );
});

it('keeps Agent access with the page actions and out of the view switch', () => {
  const tab = readFileSync(new URL('PlanWorkspace.tsx', import.meta.url), 'utf8');
  const tools = tab.indexOf('const tools = (');
  const actions = tab.indexOf('const pageActions = access && (');
  expect(tools).toBeGreaterThan(-1);
  expect(actions).toBeGreaterThan(tools);
  // The view switch ends at its own closing paren; the comment after it belongs to the actions.
  const viewSwitch = tab.slice(tools, actions);
  expect(viewSwitch.slice(0, viewSwitch.indexOf('\n  );'))).not.toContain('Agent access');
  const pageActions = tab.slice(actions, tab.indexOf('<div className="plan-toolbar">'));
  expect(pageActions).toContain('Agent access');
  expect(pageActions.indexOf('Agent access')).toBeLessThan(pageActions.indexOf('ref={slot}'));
});

it('names the access scope in a heading and summarises what a save would change', () => {
  const tab = readFileSync(new URL('PlanWorkspace.tsx', import.meta.url), 'utf8');
  const dialog = tab.slice(tab.indexOf('function Access('), tab.indexOf('export function PlanWorkspace'));
  expect(dialog).toContain('All repositories');
  expect(dialog).toContain('This repository');
  expect(dialog.indexOf('All repositories')).toBeLessThan(dialog.indexOf('This repository'));
  expect(dialog).toContain('plan-access-summary');
  expect(dialog).toContain('accessChanges(before, levels)');
});

it('gives a note row one outline: ink on hover and focus, accent while it is open', () => {
  const css = readFileSync(new URL('../../domains/plan/notes.css', import.meta.url), 'utf8');
  expect(css).toMatch(
    /\.note-row:not\(\.selected\):is\(:hover,:focus-within\)\{border-color:var\(--text\)\}/,
  );
  expect(css).toMatch(/\.note-row\.selected\{border-color:var\(--ac\)/);
  expect(css).not.toContain('.note-link:hover');
});

it('leads archived notes with Restore and keeps permanent deletion behind a selection', () => {
  const view = readFileSync(new URL('../../domains/plan/NotesView.tsx', import.meta.url), 'utf8');
  const dialog = view.slice(view.indexOf("title={'Archived notes"));
  expect(dialog).toMatch(/Restore[\s\S]*?<CopyButton label="Copy note"/);
  expect(view).not.toContain('Delete all');
  expect(view).toContain('Delete selected · {marked.length}');
  expect(view).toContain("label={'Select ' + n.title}");
});

it('keeps a to-do copy on the text line and out of the narrow row action column', () => {
  const css = readFileSync(new URL('plan.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.plan-item>\.copy-text\{flex:none\}/);
  expect(css).toMatch(/\.plan-item>\.btn:not\(\.copy-text\)\{grid-column:4;grid-row:1\}/);
});

it('gives a board card Copy and Archive in the top right and keeps movement in its footer', () => {
  const view = readFileSync(new URL('BoardView.tsx', import.meta.url), 'utf8');
  const top = view.slice(
    view.indexOf('className="board-top row"'),
    view.indexOf('className="board-controls row"'),
  );
  expect(top).toContain('Copy card');
  expect(top).toContain('icon="archive"');
  const controls = view.match(/className="board-controls row">([\s\S]*?)<\/div>/)?.[1] ?? '';
  expect(controls).toContain('to column');
  expect(controls).not.toContain('Copy');
  expect(controls).not.toContain('archive');
});

it('keeps Copy and Archive in the task dialog header, out of its footer', () => {
  const editor = readFileSync(new URL('BoardEditor.tsx', import.meta.url), 'utf8');
  const header = editor.slice(editor.indexOf('actions={'), editor.indexOf('footer={'));
  expect(header).toContain('Copy task');
  expect(header).toContain('Archive task');
  expect(header).toContain('dirty');
  const footer = editor.slice(editor.indexOf('footer={'), editor.indexOf('<div className="plan-stack">'));
  expect(footer).toContain('Cancel');
  expect(footer).not.toContain('Archive');
});
