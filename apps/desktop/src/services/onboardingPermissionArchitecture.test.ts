import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

describe('onboarding permission ownership', () => {
  it('uses the same selectable and persisted modes as Chat', () => {
    const wizard = source('../components/onboarding/OnboardingWizard.tsx');
    const permissions = source('../components/onboarding/steps/PermissionsStep.tsx');
    const ready = source('../components/onboarding/steps/ReadyStep.tsx');

    expect(wizard).toContain('fetchPermissionMode');
    expect(wizard).toContain('savePermissionMode');
    expect(wizard).toContain('.then((savedMode) => setPermissionMode(savedMode))');
    expect(wizard).not.toContain('setPermissionMode(next);');
    expect(wizard).not.toContain('savePermissionMode(next).catch(() => {})');
    expect(wizard).toContain('permissionMode={permissionMode}');
    expect(permissions).toContain('onModeChange');
    expect(permissions).not.toContain('Only Ask before changes is active today');
    expect(ready).not.toContain('Full permission mode selection coming soon');
  });
});
