import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const sourceRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const PRODUCTION_MODULE = /\.(?:ts|tsx)$/;
const TEST_MODULE = /\.(?:test|spec)\.(?:ts|tsx)$/;
const RELATIVE_IMPORT = /(?:import|export)\s+(?:type\s+)?(?:[^'\"]*?\sfrom\s*)?['\"]([^'\"]+)['\"]/g;

function collectProductionModules(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const absolutePath = path.join(directory, name);
    if (statSync(absolutePath).isDirectory()) {
      return collectProductionModules(absolutePath);
    }
    if (!PRODUCTION_MODULE.test(name) || TEST_MODULE.test(name) || name.endsWith('.d.ts')) {
      return [];
    }
    return [absolutePath];
  });
}

function resolveRelativeModule(importer: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const unresolved = path.resolve(path.dirname(importer), specifier);
  const candidates = [
    unresolved,
    `${unresolved}.ts`,
    `${unresolved}.tsx`,
    path.join(unresolved, 'index.ts'),
    path.join(unresolved, 'index.tsx'),
  ];
  return candidates.find((candidate) => (
    PRODUCTION_MODULE.test(candidate)
    && !TEST_MODULE.test(candidate)
    && (() => {
      try {
        return statSync(candidate).isFile();
      } catch {
        return false;
      }
    })()
  )) ?? null;
}

function productionDependencyGraph(): Map<string, string[]> {
  const modules = collectProductionModules(sourceRoot);
  const moduleSet = new Set(modules);
  return new Map(modules.map((modulePath) => {
    const source = readFileSync(modulePath, 'utf8');
    const dependencies = Array.from(source.matchAll(RELATIVE_IMPORT), (match) => (
      resolveRelativeModule(modulePath, match[1])
    )).filter((dependency): dependency is string => (
      dependency !== null && moduleSet.has(dependency)
    ));
    return [modulePath, [...new Set(dependencies)]];
  }));
}

function findDependencyCycles(graph: Map<string, string[]>): string[][] {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const cycles = new Map<string, string[]>();

  function visit(modulePath: string): void {
    if (visited.has(modulePath)) return;
    if (visiting.has(modulePath)) {
      const cycleStart = stack.indexOf(modulePath);
      const cycle = [...stack.slice(cycleStart), modulePath];
      const members = cycle.slice(0, -1);
      const rotations = members.map((_, index) => (
        [...members.slice(index), ...members.slice(0, index)]
      ));
      const canonical = rotations
        .map((rotation) => rotation.join('\n'))
        .sort()[0];
      cycles.set(canonical, cycle);
      return;
    }

    visiting.add(modulePath);
    stack.push(modulePath);
    for (const dependency of graph.get(modulePath) ?? []) visit(dependency);
    stack.pop();
    visiting.delete(modulePath);
    visited.add(modulePath);
  }

  for (const modulePath of graph.keys()) visit(modulePath);
  return [...cycles.values()];
}

function relativeModule(modulePath: string): string {
  return path.relative(sourceRoot, modulePath);
}

describe('frontend production module architecture', () => {
  it('keeps the complete TypeScript production graph acyclic', () => {
    const cycles = findDependencyCycles(productionDependencyGraph())
      .map((cycle) => cycle.map(relativeModule).join(' -> '));

    expect(cycles).toEqual([]);
  });

  it('has one runtime Store and one WebSocket transport owner', () => {
    const modules = collectProductionModules(sourceRoot);
    const storeOwners = modules.filter((modulePath) => (
      readFileSync(modulePath, 'utf8').includes('new ClutchStateStore(')
    ));
    const socketOwners = modules.filter((modulePath) => (
      readFileSync(modulePath, 'utf8').includes('new WebSocket(')
    ));

    expect(storeOwners.map(relativeModule)).toEqual(['services/clutchState.ts']);
    expect(socketOwners.map(relativeModule)).toEqual(['services/clutchState.ts']);
  });

  it('keeps raw sidecar transport out of visible presentation components', () => {
    const offenders = collectProductionModules(path.join(sourceRoot, 'components'))
      .filter((modulePath) => modulePath.endsWith('.tsx'))
      .filter((modulePath) => (
        /from\s+['"][^'"]*services\/sidecarUrl['"]/u.test(
          readFileSync(modulePath, 'utf8'),
        )
      ))
      .map(relativeModule);

    expect(offenders).toEqual([]);
  });

  it('keeps inactive-run snapshots behind a service projection', () => {
    const offenders = collectProductionModules(path.join(sourceRoot, 'components'))
      .filter((modulePath) => modulePath.endsWith('.tsx'))
      .filter((modulePath) => (
        /services\/yunbaoRunSnapshotApi|\bYunbaoRunSnapshot\b/u.test(
          readFileSync(modulePath, 'utf8'),
        )
      ))
      .map(relativeModule);

    expect(offenders).toEqual([]);
  });

  it('projects main Chat and Notes through the same ChatFeed factory', () => {
    const appSource = readFileSync(path.join(sourceRoot, 'App.tsx'), 'utf8');
    const notesSource = readFileSync(
      path.join(sourceRoot, 'components', 'NotesMode.tsx'),
      'utf8',
    );

    expect(appSource.match(/<ChatFeed\b/g)).toHaveLength(1);
    expect(appSource).toContain("chatPane={renderChatFeed('absolute')}");
    expect(appSource.match(/renderChatFeed\('fixed'\)/g)).toHaveLength(1);
    expect(notesSource).not.toMatch(/from ['\"][^'\"]*clutchState['\"]/);
  });

  it('defers secondary content without suspending persistent dialog owners', () => {
    const appSource = readFileSync(path.join(sourceRoot, 'App.tsx'), 'utf8');
    const settingsSource = readFileSync(
      path.join(sourceRoot, 'components', 'SystemPreferencesModal.tsx'),
      'utf8',
    );
    const secondarySurfaces = new Map([
      ['NotesMode', './components/NotesMode'],
      ['YunbaoFeaturePanel', './components/YunbaoFeaturePanel'],
      ['HandoffCard', './components/HandoffCard'],
      ['OnboardingWizard', './components/onboarding/OnboardingWizard'],
    ]);

    for (const [component, modulePath] of secondarySurfaces) {
      expect(appSource).not.toMatch(
        new RegExp(`^import\\s+.*\\b${component}\\b.*from`, 'm'),
      );
      expect(appSource).toContain(`import('${modulePath}')`);
    }
    // These owners can be mounted while closed. Loading them lazily suspends
    // the workbench; replacing the settings Dialog also loses return focus.
    for (const component of ['SystemPreferencesModal', 'ContinuationPicker']) {
      expect(appSource).toMatch(
        new RegExp(`^import\\s+.*\\b${component}\\b.*from`, 'm'),
      );
      expect(appSource).not.toContain(`import('./components/${component}')`);
    }
    for (const component of [
      'AiToolsManager', 'SkillsRegistry', 'McpServerHub', 'ModelsManager',
      'YunbaoSettingsPanel', 'ArchivedSessionsSettings',
    ]) {
      expect(settingsSource).not.toMatch(
        new RegExp(`^import\\s+(?!type\\b).*\\b${component}\\b.*from`, 'm'),
      );
      expect(settingsSource).toContain(`import('./${component}')`);
    }
    const dialogStart = settingsSource.indexOf('<Dialog');
    const contentStart = settingsSource.indexOf('className={`g2-settings-content');
    const suspenseStart = settingsSource.indexOf('<React.Suspense');
    const suspenseEnd = settingsSource.indexOf('</React.Suspense>');
    expect(dialogStart).toBeGreaterThan(-1);
    expect(contentStart).toBeGreaterThan(dialogStart);
    expect(suspenseStart).toBeGreaterThan(contentStart);
    expect(suspenseEnd).toBeGreaterThan(suspenseStart);
    expect(settingsSource.indexOf('</Dialog>')).toBeGreaterThan(suspenseEnd);
    expect(appSource).toContain("from './services/themePresets'");
    expect(appSource).not.toContain("from './components/ThemeManager'");
  });
});
