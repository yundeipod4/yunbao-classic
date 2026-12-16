import { isMap, isScalar, parseDocument, stringify } from 'yaml';

function formatValue(value: unknown): string {
  if (value === null || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return stringify(value).trimEnd();
}

/** Fixed 2.1.1 XQe/kU. Invalid metadata remains visible as source, never executed. */
export function parseFrontmatter(source: string): { key: string; value: string; tags: string[] | null }[] | null {
  if (source.length > 65536) return null;
  try {
    const document = parseDocument(source, { schema: 'core' });
    if (document.errors.length || document.warnings.length || !isMap(document.contents)
      || !document.contents.items.every(({ key }) => isScalar(key) && typeof key.value === 'string')) return null;
    const fields = document.toJS({ mapAsMap: true, maxAliasCount: 0 }) as Map<string, unknown>;
    if (fields.size === 0) return null;
    return Array.from(fields, ([key, value]) => ({ key, value: formatValue(value),
      tags: Array.isArray(value) && value.length > 0 && value.every(item => item === null || typeof item !== 'object')
        ? value.map(formatValue) : null }));
  } catch {
    // Native raw-source fallback also covers rejected aliases during toJS.
    return null;
  }
}
