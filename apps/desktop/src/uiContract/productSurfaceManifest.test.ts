import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  PRODUCT_SURFACE_COVERAGE,
  PRODUCT_SURFACE_MANIFEST,
} from './productSurfaceManifest';
import { G2_LIVE_DIST_CSS, G2_LIVE_DIST_JS } from '../testSupport/g2LiveDistTestReference';

describe('Yunbao product surface coverage manifest', () => {
  it('covers every user-visible product surface in the corrective convergence', () => {
    expect(PRODUCT_SURFACE_COVERAGE).toBe('all-reachable-presentation');
    expect(PRODUCT_SURFACE_MANIFEST.map((item) => item.id)).toEqual([
      'shell-navigation',
      'timeline',
      'chat-dock',
      'background-work',
      'annotation',
      'message-selection',
      'side-chat',
      'handoff',
      'workspace-overlays',
      'structured-cards',
      'agent-settings',
      'workflow',
      'command-activity',
      'onboarding',
      'notes',
      'museum',
      'shared-ui-primitives',
    ]);

    const primaryModules = new Map<string, string>();
    for (const item of PRODUCT_SURFACE_MANIFEST) {
      expect(item.presentationAuthority).toBe('direct-dist-generated-abi');
      expect([
        'exact-adopt',
        'g2-primitive-composition',
      ]).toContain(item.presentationAdoption);
      expect(
        item.g2Evidence.length,
        `${item.id} must cite active direct-dist selectors, components or assets`,
      ).toBeGreaterThan(0);
      expect(
        item.dataAuthorities.length,
        `${item.id} must declare the non-presentation data boundary`,
      ).toBeGreaterThan(0);
      expect(
        item.projectionOwner,
        `${item.id} must declare one projection/composition owner`,
      ).toMatch(/^apps\/desktop\/src\//u);
      expect(item.owners.length, `${item.id} must have an active owner`).toBeGreaterThan(0);
      expect(
        new Set(item.owners).size,
        `${item.id} must not register the same owner more than once`,
      ).toBe(item.owners.length);
      expect(
        new Set(item.members).size,
        `${item.id} must not register the same member more than once`,
      ).toBe(item.members.length);
      expect(item.typography.length, `${item.id} must declare typography roles`).toBeGreaterThan(0);
      expect(item.surface.length, `${item.id} must declare surface roles`).toBeGreaterThan(0);
      expect(item.icon.length, `${item.id} must declare icon roles`).toBeGreaterThan(0);
      expect(item.responsive.length, `${item.id} must declare responsive gates`).toBeGreaterThan(0);
      expect(item.evidence).toEqual(['source', 'test', 'build', 'install', 'user']);
      for (const modulePath of [...item.owners, ...item.members]) {
        const previousSurface = primaryModules.get(modulePath);
        expect(
          previousSurface,
          `${modulePath} has two primary surface owners: ${previousSurface} and ${item.id}`,
        ).toBeUndefined();
        primaryModules.set(modulePath, item.id);
        const moduleUrl = new URL(`../../../../${modulePath}`, import.meta.url);
        expect(
          existsSync(fileURLToPath(moduleUrl)),
          `${item.id} presentation module does not exist: ${modulePath}`,
        ).toBe(true);
      }
    }
  });

  it('keeps message multi-select separate from the annotation product surface', () => {
    const byId = new Map(PRODUCT_SURFACE_MANIFEST.map((surface) => [surface.id, surface]));
    const selectionOwner = 'apps/desktop/src/components/chat/MessageSelectionToolbar.tsx';

    expect(byId.get('annotation')?.owners).not.toContain(selectionOwner);
    expect(byId.get('message-selection')?.owners).toEqual([selectionOwner]);
    expect(byId.get('message-selection')?.presentationAdoption)
      .toBe('g2-primitive-composition');
    expect(byId.get('message-selection')?.dataAuthorities).toEqual(
      expect.arrayContaining(['yunbao-product-data', 'presentation-local-state']),
    );
  });

  it('adapts G2 session/task detail mechanics without transferring Yunbao handoff data', () => {
    const handoff = PRODUCT_SURFACE_MANIFEST.find((surface) => surface.id === 'handoff');

    expect(handoff?.presentationAdoption).toBe('g2-primitive-composition');
    expect(handoff?.projectionOwner).toBe(
      'apps/desktop/src/services/handoffPresentation.ts',
    );
    expect(handoff?.g2Evidence).toEqual(expect.arrayContaining([
      '.se',
      '.sg-grid',
      'detailPanel',
      'PanelHeader',
    ]));
    expect(handoff?.dataAuthorities).toEqual(['yunbao-product-data']);
  });

  it('separates direct-dist presentation from Runtime and Yunbao Product/Data ownership', () => {
    const byId = new Map(PRODUCT_SURFACE_MANIFEST.map((surface) => [surface.id, surface]));

    for (const id of [
      'timeline',
      'chat-dock',
      'background-work',
      'structured-cards',
      'command-activity',
    ] as const) {
      expect(byId.get(id)?.dataAuthorities).toContain('yunbao-runtime-port');
    }

    for (const id of [
      'annotation',
      'side-chat',
      'handoff',
      'workflow',
      'notes',
      'museum',
    ] as const) {
      expect(byId.get(id)?.dataAuthorities).toContain('yunbao-product-data');
    }

    for (const id of ['annotation', 'notes', 'museum'] as const) {
      expect(byId.get(id)?.presentationAdoption)
        .toBe('g2-primitive-composition');
    }
    for (const id of ['side-chat', 'handoff', 'workflow'] as const) {
      expect(byId.get(id)?.presentationAdoption).toBe('g2-primitive-composition');
    }

    for (const surface of PRODUCT_SURFACE_MANIFEST) {
      expect(surface.dataAuthorities).not.toContain('clutch-state');
      expect(surface.dataAuthorities).not.toContain('g2-daemon');
    }
  });

  it('gives every Runtime message surface the same projectChatFeedState projection owner', () => {
    type MessageProjectionContract = {
      messageProjection?: string;
      messageProjectionOwner?: string | null;
    };
    const byId = new Map(PRODUCT_SURFACE_MANIFEST.map((surface) => [surface.id, surface]));
    const canonicalMessageSurfaces = [
      'timeline',
      'chat-dock',
      'background-work',
      'workspace-overlays',
      'structured-cards',
      'command-activity',
    ] as const;

    for (const id of canonicalMessageSurfaces) {
      const surface = byId.get(id) as typeof PRODUCT_SURFACE_MANIFEST[number]
        & MessageProjectionContract;
      expect(surface.messageProjection, id).toBe('project-chat-feed');
      expect(surface.messageProjectionOwner, id)
        .toBe('apps/desktop/src/components/chatFeedProjection.ts');
    }

    const sideChat = byId.get('side-chat') as typeof PRODUCT_SURFACE_MANIFEST[number]
      & MessageProjectionContract;
    expect(sideChat.messageProjection).toBe('ephemeral-product-stream');
    expect(sideChat.messageProjectionOwner)
      .toBe('apps/desktop/src/components/chat/useScratchDiscussionController.ts');

    for (const surface of PRODUCT_SURFACE_MANIFEST) {
      const contract = surface as typeof surface & MessageProjectionContract;
      if (canonicalMessageSurfaces.includes(surface.id as typeof canonicalMessageSurfaces[number])) {
        continue;
      }
      if (surface.id === 'side-chat') continue;
      expect(contract.messageProjection, surface.id).toBe('not-applicable');
      expect(contract.messageProjectionOwner, surface.id).toBeNull();
    }

    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    expect(app.match(/createChatFeedProjector\(/gu)).toHaveLength(1);
    expect(app).toContain('projection={chatFeedProjection}');
    expect(app).toContain('commandSnapshot={chatFeedProjection.commandActivity}');
    expect(app).toContain('messageEnvelopes={chatFeedProjection.messageEnvelopes}');
    expect(app).toContain('canonicalTurns={chatFeedProjection.canonicalTurns}');

    for (const sourcePath of [
      '../components/ChatFeed.tsx',
      '../components/ChatFeedWorkingIdentity.tsx',
      '../components/ChatMessageStructuredContent.tsx',
      '../components/chat/ActivityRun.tsx',
      '../components/chat/ChatDock.tsx',
      '../components/RightPanel.tsx',
      '../components/chat/CommandActivityOverview.tsx',
    ]) {
      const source = readFileSync(new URL(sourcePath, import.meta.url), 'utf8');
      expect(source, sourcePath).not.toMatch(
        /\b(?:ClutchState|YunbaoRunSnapshot)\b|assistant_stream|content_blocks|tool_steps|background_jobs/u,
      );
    }

    const chatFeed = readFileSync(new URL('../components/ChatFeed.tsx', import.meta.url), 'utf8');
    expect(chatFeed).toContain('projection: ChatFeedStateProjection;');
    expect(chatFeed).toContain('projection: chatFeedProjection,');
    expect(chatFeed).toContain('projection={chatFeedProjection.dock}');
  });

  it('backs every G2 evidence claim with the active direct-dist executable bytes', () => {
    const activeDist = [G2_LIVE_DIST_JS, G2_LIVE_DIST_CSS].join('\n');

    for (const surface of PRODUCT_SURFACE_MANIFEST) {
      for (const evidence of surface.g2Evidence) {
        expect(
          activeDist.includes(evidence),
          `${surface.id} cites a selector absent from active direct-dist: ${evidence}`,
        ).toBe(true);
      }
    }
  });

  it('keeps the installed user gate explicit instead of treating automated evidence as completion', () => {
    for (const item of PRODUCT_SURFACE_MANIFEST) {
      expect(item.userGate).toBe('open');
    }
  });
});
