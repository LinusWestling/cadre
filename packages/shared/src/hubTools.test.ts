import { describe, expect, it } from 'vitest';
import { BACKEND_PROVIDER, PROVIDER_IDS, PROVIDERS } from './domain/agents.ts';
import { HUB_TOOLS } from './hubTools.ts';
import { METHODS } from './methods.ts';

describe('HUB_TOOLS', () => {
  it('spawn_session names exactly the providers it accepts', () => {
    const listed = /provider \(([^)]*)\)/.exec(HUB_TOOLS.spawn_session.description)?.[1].split(', ');
    expect(listed).toEqual([...PROVIDER_IDS]);
  });

  it.each(['grok', 'muse', 'copilot', 'mistral'] as const)(
    'accepts %s in sessions and hub spawns',
    (provider) => {
      const backend = `${provider}-acp` as const;
      const target = { provider, backend };
      expect(PROVIDERS[provider]?.backends).toEqual([backend]);
      expect(BACKEND_PROVIDER[backend]).toBe(provider);
      expect(
        HUB_TOOLS.spawn_session.input.parse({ ...target, title: 'Review', task: 'Review changes' }),
      ).toMatchObject(target);
      expect(
        METHODS['session.create'].params.parse({ ...target, repoId: 'repo', worktree: 'main' }),
      ).toMatchObject(target);
    },
  );

  it('maps MiniMax to its ACP backend and exposes both through spawn and session creation', () => {
    const target = { provider: 'minimax', backend: 'minimax-acp' };
    expect(PROVIDERS.minimax).toEqual({ label: 'MiniMax Code', monogram: 'Mx', backends: ['minimax-acp'] });
    expect(BACKEND_PROVIDER['minimax-acp']).toBe('minimax');
    expect(
      HUB_TOOLS.spawn_session.input.parse({ ...target, title: 'Review', task: 'Review changes' }),
    ).toMatchObject(target);
    expect(
      METHODS['session.create'].params.parse({ ...target, repoId: 'repo', worktree: 'main' }),
    ).toMatchObject(target);
  });
});
