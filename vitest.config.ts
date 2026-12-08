import { defineConfig } from 'vitest/config';

/** Unit suites that never touch the database — runnable without MongoDB. */
const pureTests = [
  'test/agent-runner.test.ts',
  'test/agentAuth.test.ts',
  'test/agentNames.test.ts',
  'test/authCookie.test.ts',
  'test/bearer.test.ts',
  'test/boundedMap.test.ts',
  'test/router.test.ts',
  'test/skillScope.test.ts',
  'test/canvasLayout.test.ts',
  'test/clientIpRelay.test.ts',
  'test/cloudBilling.test.ts',
  'test/companyPool.test.ts',
  'test/composioConnect.test.ts',
  'test/configDocs.test.ts',
  'test/entrypoint.test.ts',
  'test/examples.test.ts',
  'test/feedCursor.test.ts',
  'test/notifier.test.ts',
  'test/graphStore.pure.test.ts',
  'test/graphExtract.pure.test.ts',
  'test/graphSearch.pure.test.ts',
  'test/graphSources.pure.test.ts',
  'test/graphMerge.pure.test.ts',
  'test/graphAclSupersedes.pure.test.ts',
  'test/graphQuality.test.ts',
  'test/graphLayout.test.ts',
  'test/knowledgeDrawer.test.ts',
  'test/iconButton.test.ts',
  'test/forward.test.ts',
  'test/ghWrapper.test.ts',
  'test/gke-driver.test.ts',
  'test/hubBoundaries.test.ts',
  'test/hubMcpCache.test.ts',
  'test/hubPublicUrl.test.ts',
  'test/labels.test.ts',
  'test/presence.test.ts',
  'test/liveRefresh.test.ts',
  'test/mentions.test.ts',
  'test/panelClose.test.ts',
  'test/ponytailDebt.test.ts',
  'test/readThreadOnce.test.ts',
  'test/toolFields.test.ts',
  'test/publicFetch.test.ts',
  'test/retryingMemo.test.ts',
  'test/review73.test.ts',
  'test/roomStatus.test.ts',
  'test/shutdown.test.ts',
  'test/roomTemplates.test.ts',
  'test/slack-mrkdwn.test.ts',
  'test/vertex.test.ts',
  'test/webFetchTimeouts.test.ts',
  'test/panelLoading.test.ts',
  'test/activityIndexes.test.ts',
  'test/panelTabsNoReload.test.ts',
  'test/payer.test.ts',
  'test/pricingCta.test.ts',
  'test/webSearch.test.ts',
  'test/workers.test.ts',
  'test/siblingAgents.test.ts',
  'test/cloudAgentShrink.test.ts',
  'test/channelLoaderFallback.test.ts',
  'test/threadGrouping.test.ts',
  'test/agentChannelView.pure.test.ts',
];

const shared = {
  testTimeout: 30_000,
  hookTimeout: 30_000,
  // Billing and other Mongo writes land after the response; 1s (the default) is too short for them on a busy CI runner.
  expect: { poll: { timeout: 10_000 } },
  // No GCE metadata server locally; stops google-auth probing it.
  env: { METADATA_SERVER_DETECTION: 'none' },
};

export default defineConfig({
  resolve: { alias: { '@': new URL('./web', import.meta.url).pathname } },
  test: {
    // ponytail: modest coverage floors in CI (55/50/40/55); raise as suite coverage grows
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      thresholds: {
        lines: 55,
        functions: 50,
        branches: 40,
        statements: 55,
      },
    },
    projects: [
      {
        test: {
          ...shared,
          name: 'pure',
          include: pureTests,
        },
      },
      {
        test: {
          ...shared,
          name: 'mongo',
          include: ['test/**/*.test.ts'],
          exclude: pureTests,
          globalSetup: ['test/globalSetup.ts'],
        },
      },
    ],
  },
});
