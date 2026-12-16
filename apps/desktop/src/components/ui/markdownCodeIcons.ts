import icons from './markdownCodeIcons.json';

// Offline subset of Material Icon Theme and Lucide. No network icon lookup.
export const MARKDOWN_CODE_ICONS = icons;

const aliases = new Map(Object.entries({
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript',
  golang: 'go', py: 'python', rb: 'ruby', sh: 'shell', bash: 'shell',
  zsh: 'shell', shellscript: 'shell', bat: 'shell', batch: 'shell',
  ps1: 'powershell', plaintext: 'plain', text: 'plain', txt: 'plain',
  'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', 'objective-c': 'objectivec',
  'objective-c++': 'objectivecpp', yml: 'yaml', md: 'markdown', rs: 'rust', kt: 'kotlin',
}));

// These are the published labels after language canonicalization, including
// its explicit capitalization (e.g. typescript -> TypeScript).
const labels = new Map(Object.entries({
  javascript: 'JavaScript', typescript: 'TypeScript', jsx: 'JSX', tsx: 'TSX', html: 'HTML', css: 'CSS',
  scss: 'SCSS', json: 'JSON', python: 'Python', go: 'Go', java: 'Java', c: 'C',
  cpp: 'C++', csharp: 'C#', php: 'PHP', sql: 'SQL', yaml: 'YAML',
  d2: 'D2', d2lang: 'D2', '': 'Plain Text', plain: 'Plain Text',
}));

export function markdownCodeHeader(language: string) {
  const token = language.trim().split(/\s+/)[0].split(':')[0].toLowerCase();
  const canonical = aliases.get(token) ?? token;
  const iconName = `code-language-${canonical || 'plain'}`;
  return {
    label: labels.get(canonical) ?? canonical.charAt(0).toUpperCase() + canonical.slice(1),
    icon: Object.prototype.hasOwnProperty.call(icons, iconName)
      ? iconName as keyof typeof icons
      : 'code-language-unknown' as const,
  };
}
