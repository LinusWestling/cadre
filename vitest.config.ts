import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { envVar } from './packages/shared/src/app.ts';

// Only stateless UI logic shares a module cache. New files stay isolated by default.
// Component mocks, fake clocks, global state and daemon cleanup all need fresh workers.
const pureUi = [
  'domains/agents/{effort,launch,login,providerStatus,knowledge/skillGroups}',
  'domains/connectors/logic',
  'domains/git/{bonsai,diffSelection,logic,navigation,reviewDiffs,tree}',
  'domains/onboarding/logic',
  'domains/preview/{runConfigRows,serverLabel,viewers/csv,viewport}',
  'domains/sessions/{activity,archive,archiving,askAi,attachments,attention,composer,images}',
  'domains/sessions/{lanes,list,nativeTrust,questions,repoGroups,slash,srcdocBase,task,taskOffers}',
  'domains/settings/prompts',
  'domains/terminal/logic',
  'features/{phone/phone,remote/logic,settings/limitOptions,settings/modeTable}',
  'state/{accentTone,checkout,previewLink,repoLabel,repoPill,settingsSections,toast,updateChip,updateNotes}',
  'tabs/agent/{composerDraft,draftRepo,finishBarState,hub/handoff,mapActivity,relaunchNotice,sessionSelection}',
  'tabs/agent/{sidebar/childMotion,native/nativeView,sidebar/layout,timeline/history,trail}',
  'tabs/preview/{navigation,preview}',
  'tabs/review/{branchPicker,comparison,conflict,gitignore,reviewSources,selection}',
].map((path) => `packages/ui/src/${path}.test.ts`);

export default defineConfig({
  resolve: {
    alias: {
      '@aieditor/shared/version': fileURLToPath(new URL('./packages/shared/src/version.ts', import.meta.url)),
      '@aieditor/shared': fileURLToPath(new URL('./packages/shared/src/index.ts', import.meta.url)),
    },
  },
  test: {
    projects: [
      { extends: true, test: { name: 'ui-logic', include: pureUi, isolate: false } },
      {
        extends: true,
        test: {
          name: 'isolated',
          exclude: pureUi,
          include: [
            'packages/*/src/**/*.test.ts',
            'packages/*/test/**/*.test.ts',
            'apps/*/src/**/*.test.ts',
            'scripts/**/*.test.ts',
          ],
        },
      },
    ],
    environment: 'node',
    testTimeout: 20_000,
    // A daemon under test must never start the agent CLIs installed on this computer (it did: account
    // reads of the real `kimi`, left running). Tests that need another launch pass their own env.
    env: { [envVar('MOCK_AGENTS')]: '1' },
    // A full run starts one ~0.4 GB worker per CPU core. Several agents testing at once filled the memory of
    // a 24 GB machine (about 300 workers) until macOS restarted it, so a local run uses at most four.
    ...(process.env.CI ? {} : { maxWorkers: 4 }),
  },
});
