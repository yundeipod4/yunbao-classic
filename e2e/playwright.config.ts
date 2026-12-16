import { defineConfig } from '@playwright/test';
import { sidecarBaseUrl } from './helpers/sidecar.js';

// Use Playwright's paired browser by default; system Chrome remains opt-in.
const browserChannel = process.env.CLUTCH_E2E_SYSTEM_CHROME === '1'
  ? { channel: 'chrome' as const }
  : {};

export default defineConfig({
  testDir: './tests',
  testIgnore: /tests\/desktop\/acceptance\.spec\.ts/,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  projects: [
    {
      name: 'api',
      testMatch: /tests\/(smoke|mvp-closed-loop|session-history|i18n|workspace-git)\.spec\.ts/,
      use: { baseURL: sidecarBaseUrl() },
    },
    {
      name: 'hybrid-api',
      testMatch: /tests\/hybrid-concurrent-sessions\.spec\.ts/,
      use: { baseURL: sidecarBaseUrl() },
    },
    {
      name: 'desktop',
      testMatch: /tests\/desktop\/(?!classic-kimi-detail|pet-settings-feedback|g2-(?:component-reference|working-indicator|notes-stability|museum-stability|workflow-stability|file-preview-data|session-menu|message-selection|reading-state|experts-ui|expert-trial|team-task-entry|app-startup|permission-rules)).*\.spec\.ts/,
      use: { mode: 'tauri', ...browserChannel },
    },
    {
      name: 'visual-browser',
      testMatch: /tests\/desktop\/(?:classic-kimi-detail|pet-settings-feedback|g2-(?:visual-gate|component-reference|working-indicator|notes-stability|museum-stability|workflow-stability|file-preview-data|session-menu|message-selection|reading-state|experts-ui|expert-trial|team-task-entry|app-startup|permission-rules))\.spec\.ts/,
      use: { mode: 'browser', ...browserChannel },
    },
    {
      name: 'visual-webkit',
      testMatch: /tests\/desktop\/(?:classic-kimi-detail|pet-settings-feedback|g2-(?:component-reference|working-indicator|notes-stability|museum-stability|workflow-stability|file-preview-data|session-menu|message-selection|reading-state|experts-ui|expert-trial|team-task-entry|app-startup|permission-rules))\.spec\.ts/,
      use: { browserName: 'webkit' },
    },
  ],
});
