import { describe, expect, it } from 'vitest';
import { closesOnPick, filterModelGroup, menuBounds, menuSide, visibleModels } from './logic.ts';

const opus = { id: 'opus-4', label: 'Opus' };
const sonnet = { id: 'sonnet-4', label: 'Sonnet' };
const haiku = { id: 'haiku-4', label: 'Haiku' };
const models = [opus, sonnet, haiku];
const hidden = new Set([opus.id, sonnet.id]);

describe('model visibility', () => {
  it('shows all models by default and includes new IDs automatically', () => {
    expect(visibleModels(models, new Set())).toEqual(models);
    expect(visibleModels(models, hidden)).toEqual([haiku]);
  });

  it('excludes hidden models from the picker and its search', () => {
    expect(filterModelGroup('Claude Code', models, hidden, '')).toEqual([haiku]);
    expect(filterModelGroup('Claude Code', models, hidden, ' sonNET-4 ')).toBeNull();
    expect(filterModelGroup('Claude Code', models, hidden, 'sonnet')).toBeNull();
  });

  it('matches a provider name or a visible model label or ID', () => {
    expect(filterModelGroup('Claude Code', models, hidden, 'claude')).toEqual([haiku]);
    expect(filterModelGroup('Claude Code', models, hidden, 'Haiku')).toEqual([haiku]);
    expect(filterModelGroup('Claude Code', models, hidden, 'haiku-4')).toEqual([haiku]);
    expect(filterModelGroup('Claude Code', models, hidden, 'gpt')).toBeNull();
  });

  it('keeps an empty provider group when all its models are hidden', () => {
    expect(filterModelGroup('Claude Code', models, new Set(models.map((m) => m.id)), '')).toEqual([]);
  });
});

describe('closesOnPick', () => {
  it('keeps the menu open when effort can be set next', () => {
    expect(closesOnPick(true, false)).toBe(false);
  });
  it('closes without an effort control', () => {
    expect(closesOnPick(false, false)).toBe(true);
  });
  it('closes when the pick starts a new chat with another harness', () => {
    expect(closesOnPick(true, true)).toBe(true);
  });
});

describe('menuSide', () => {
  it('opens above the composer when the whole menu fits there', () => {
    expect(
      menuSide({ chipTop: 700, chipBottom: 724, composerTop: 640, clipTop: 60, clipBottom: 780 }),
    ).toEqual({ above: true, maxHeight: 480 });
  });
  it('opens below the chip when the composer sits near the top (a new session in a short window)', () => {
    // The screenshot case: 140 px above the composer, the rest of the panel below the chip.
    const side = menuSide({ chipTop: 287, chipBottom: 311, composerTop: 203, clipTop: 62, clipBottom: 760 });
    expect(side).toEqual({ above: false, maxHeight: 435 });
  });
  it('opens over a tall draft when search and effort would squeeze out the model list', () => {
    const side = menuSide({ chipTop: 514, chipBottom: 542, composerTop: 118, clipTop: 0, clipBottom: 726 });
    expect(side).toEqual({ above: true, maxHeight: 480, overlap: true });
  });
  it('keeps the height valid when even the trigger margins cannot fit', () => {
    const side = menuSide({ chipTop: 70, chipBottom: 98, composerTop: 60, clipTop: 60, clipBottom: 100 });
    expect(side.maxHeight).toBe(0);
  });
  it('never asks for more height than the side it picked has', () => {
    const side = menuSide({ chipTop: 250, chipBottom: 274, composerTop: 200, clipTop: 60, clipBottom: 400 });
    expect(side).toEqual({ above: true, maxHeight: 176, overlap: true });
  });
});

describe('model menu inside a resizable chat panel', () => {
  it('aligns with the trigger while the panel has room', () => {
    expect(menuBounds(168, 81, 950)).toEqual({ left: 0, width: 300 });
  });

  it('slides left of the trigger when an inspector narrows the chat', () => {
    expect(menuBounds(168, 81, 444)).toEqual({ left: -32, width: 300 });
  });

  it('narrows the menu when both edges would clip', () => {
    expect(menuBounds(168, 81, 351)).toEqual({ left: -79, width: 254 });
  });
});
