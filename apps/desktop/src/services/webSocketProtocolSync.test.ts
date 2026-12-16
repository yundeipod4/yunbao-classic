import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const workspaceRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
);
const backendRoot = path.join(workspaceRoot, 'services', 'orchestrator', 'src');
const storePath = path.join(
  workspaceRoot,
  'apps',
  'desktop',
  'src',
  'services',
  'clutchState.ts',
);
const sharedTypesPath = path.join(workspaceRoot, 'packages', 'shared-types', 'index.ts');

function pythonFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const absolutePath = path.join(directory, name);
    if (statSync(absolutePath).isDirectory()) return pythonFiles(absolutePath);
    return name.endsWith('.py') ? [absolutePath] : [];
  });
}

function matches(source: string, pattern: RegExp): Set<string> {
  return new Set(Array.from(source.matchAll(pattern), (match) => match[1]));
}

describe('backend and desktop WebSocket protocol', () => {
  it('consumes and types every event emitted by the backend', () => {
    const backendSource = pythonFiles(backendRoot)
      .map((sourcePath) => readFileSync(sourcePath, 'utf8'))
      .join('\n');
    const emitted = matches(
      backendSource,
      /["']event["']\s*:\s*["']([a-z_]+)["']/g,
    );
    const storeSource = readFileSync(storePath, 'utf8');
    const consumed = matches(
      storeSource,
      /envelope\.event\s*===\s*["']([a-z_]+)["']/g,
    );
    const sharedTypes = readFileSync(sharedTypesPath, 'utf8');
    const declared = matches(sharedTypes, /\|\s*'([a-z_]+)'/g);

    expect([...emitted].filter((event) => !consumed.has(event)).sort()).toEqual([]);
    expect([...emitted].filter((event) => !declared.has(event)).sort()).toEqual([]);
  });

  it('keeps every desktop WebSocket action connected to a backend handler', () => {
    const desktopActionSources = [
      storePath,
      path.join(workspaceRoot, 'apps', 'desktop', 'src', 'App.tsx'),
      path.join(
        workspaceRoot,
        'apps',
        'desktop',
        'src',
        'components',
        'ChatFeed.tsx',
      ),
    ].map((sourcePath) => readFileSync(sourcePath, 'utf8')).join('\n');
    const sent = matches(desktopActionSources, /action:\s*'([a-z_]+)'/g);
    const backendMain = readFileSync(
      path.join(backendRoot, 'main.py'),
      'utf8',
    );
    const handled = matches(
      backendMain,
      /payload\.get\("action"\)\s*==\s*"([a-z_]+)"/g,
    );

    expect([...sent].filter((action) => !handled.has(action)).sort()).toEqual([]);
  });
});
