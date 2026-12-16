import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type LiveDistArtifact = {
  readonly path: string;
  readonly sha256: string;
};

// All active component comparisons read the actual fixed 2.4.0 release.
// Historical reports retain their original version outside this test source.
const referenceVersion = '2.4.0';
const referenceRelease = 'f26e4d91ef8d5d233f6c20b42a150f96924d4f5e';
const distRootPath = resolve(
  homedir(),
  'Library',
  'Caches',
  'kimi-code',
  'web',
  referenceVersion,
  'darwin-arm64',
  referenceRelease,
  'dist-web',
);
const distRootUrl = pathToFileURL(`${distRootPath}/`);
export const G2_LIVE_DIST_ROOT = distRootPath;

function sha256(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function requiredAssetPath(indexHtml: string, pattern: RegExp, label: string): string {
  const path = indexHtml.match(pattern)?.[1];
  if (!path) {
    throw new Error(`Official Kimi Web ${referenceVersion} dist-web index.html does not declare ${label}`);
  }
  return path.replace(/^\//u, '');
}

function readArtifact(path: string): { readonly bytes: Buffer; readonly artifact: LiveDistArtifact } {
  const bytes = readFileSync(new URL(path, distRootUrl));
  return {
    bytes,
    artifact: { path, sha256: sha256(bytes) },
  };
}

export const G2_LIVE_DIST_INDEX = readFileSync(new URL('index.html', distRootUrl), 'utf8');
const scriptPath = requiredAssetPath(
  G2_LIVE_DIST_INDEX,
  /<script[^>]+src=["']([^"']*\/assets\/index-[^"']+\.js)["']/u,
  'the application script',
);
const stylesheetPath = requiredAssetPath(
  G2_LIVE_DIST_INDEX,
  /<link[^>]+href=["']([^"']+\.css)["']/u,
  'the application stylesheet',
);
const script = readArtifact(scriptPath);
const stylesheet = readArtifact(stylesheetPath);
const boot = readArtifact('boot.js');

/**
 * Test-only facts read from the requested 2.4.0 bytes. A recorded
 * manifest can describe this bundle, but it is never allowed to select an
 * older copied script or stylesheet for presentation contract tests.
 */
export const G2_LIVE_DIST_MANIFEST = {
  authority: {
    kind: 'official-versioned-dist-web',
    conflictRule: 'direct-dist-web-wins',
    referenceVersion,
  },
  artifacts: {
    index: { path: 'index.html', sha256: sha256(G2_LIVE_DIST_INDEX) },
    boot: boot.artifact,
    script: script.artifact,
    stylesheet: stylesheet.artifact,
  },
} as const;

export const G2_LIVE_DIST_JS = script.bytes.toString('utf8');
export const G2_LIVE_DIST_CSS = stylesheet.bytes.toString('utf8');

type CssNode = {
  type: string;
  name?: string;
  params?: string;
  parent?: CssNode;
  selectors?: string[];
  nodes?: CssNode[];
  prop?: string;
  value?: string;
  important?: boolean;
};
// Use the parser already owned by the declared Vite build dependency, not a
// second CSS grammar or an additional package/lockfile owner.
const require = createRequire(import.meta.url);
const postcss = createRequire(require.resolve('vite'))('postcss') as {
  parse(css: string): { walkRules(visitor: (rule: CssNode) => void): void };
};

/** Ordered declarations, not computed styles. Only Vue scope attributes are normalized. */
export function g2LiveCssDeclarations(selector: string, property: string, css = G2_LIVE_DIST_CSS) {
  const declarations: Array<{ value: string; important: boolean; conditions: string[] }> = [];
  postcss.parse(css).walkRules(rule => {
    if (!rule.selectors?.some(item => item.replace(/\[data-v-[a-z\d]+\]/gu, '').trim() === selector)) return;
    const conditions: string[] = [];
    for (let parent = rule.parent; parent; parent = parent.parent) {
      if (parent.type === 'atrule') conditions.unshift(`@${parent.name} ${parent.params}`.trim());
    }
    for (const node of rule.nodes ?? []) {
      if (node.type === 'decl' && node.prop === property) {
        declarations.push({ value: node.value!, important: Boolean(node.important), conditions });
      }
    }
  });
  if (!declarations.length) throw new Error(`Kimi ${referenceVersion} has no CSS declaration for ${selector} ${property}`);
  return declarations;
}
