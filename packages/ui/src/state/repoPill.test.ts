import { describe, expect, it } from 'vitest';
import { repoPill } from './repoPill.ts';

const repo = { label: 'fitzap', path: '/dev/fitzap' };

describe('repoPill', () => {
  it('is locked on the Agent tab and names the open session’s repository, so it is always visible', () => {
    expect(repoPill('agent', repo, false)).toMatchObject({ text: 'fitzap', locked: true });
    expect(repoPill('agent', repo, false).title).toContain('/dev/fitzap');
  });
  it('shows no selection or stays blank while restoring', () => {
    expect(repoPill('agent', null, false)).toEqual({ text: 'Not selected', locked: true, title: undefined });
    expect(repoPill('agent', null, true)).toMatchObject({ text: ' ', locked: true });
  });
  it('is the repository switcher on Code review and Preview', () => {
    expect(repoPill('review', repo, false)).toEqual({ text: 'fitzap', locked: false, title: '/dev/fitzap' });
    expect(repoPill('preview', repo, false)).toMatchObject({ text: 'fitzap', locked: false });
  });
  it('asks for a repository when none is open, and stays blank while restoring', () => {
    expect(repoPill('review', null, false).text).toBe('Open a repository');
    expect(repoPill('review', null, true).text).toBe(' ');
  });
});
