import { describe, expect, it } from 'vitest';

import {
  applyComposerPickerSelection,
  collectComposerSkillInvocations,
  removeComposerPickerTrigger,
} from './composerPickerSelection';

describe('collectComposerSkillInvocations', () => {
  it('recognizes an explicit command after Chinese sentence punctuation', () => {
    expect(collectComposerSkillInvocations(
      '这是虚构科研验收，不操作云资源。/skill:yunbao-builtin/ctyun-research\n只读材料，不执行命令。',
    )).toEqual(['yunbao-builtin/ctyun-research']);
    for (const punctuation of ['，', '。', '；', '！', '？', '：', '、']) {
      expect(collectComposerSkillInvocations(`现在${punctuation}/skill:checks/review${punctuation}只读核对`))
        .toEqual(['checks/review']);
    }
  });

  it('does not turn paths, URLs or punctuated quoted commands into invocations', () => {
    expect(collectComposerSkillInvocations([
      '/docs/skill:path/example https://example.com/skill:url/example',
      'abc/skill:attached/example',
      '“参考。/skill:quoted/example” 「示例：/skill:quoted/other」',
      '> 参考。/skill:blockquote/example',
      '    示例。/skill:indented/example',
      '`示例。/skill:inline/example`',
      '```text', '示例。/skill:fenced/example', '```',
    ].join('\n'))).toEqual([]);
  });

  it('keeps exact picker keys in order without inferring display names or role bindings', () => {
    const selected = applyComposerPickerSelection('核对', null, '/', '/skill:%2Fmethods/evidence');
    expect(collectComposerSkillInvocations(`${selected}/skill:checks/review /skill:%2Fmethods/evidence`))
      .toEqual(['%2Fmethods/evidence', 'checks/review']);
    expect(collectComposerSkillInvocations('使用证据专家和 review 方法 /docs/readme.md /kyzs'))
      .toEqual([]);
  });

  it('does not invoke commands shown as code, quoted examples, or Markdown quotations', () => {
    expect(collectComposerSkillInvocations([
      '> 原回复 /skill:quoted/example',
      '```text', '/skill:fenced/example', '```',
      '~~~', '/skill:tilde/example', '~~~',
      '示例 `/skill:inline/example` 和 "/skill:quoted/example"',
      '「使用 /skill:chinese/example」',
      '现在 /skill:actual/evidence',
    ].join('\n'))).toEqual(['actual/evidence']);
  });

  it('reads only input text, not serialized note or side-chat materials', () => {
    const input = '请核对 /skill:actual/evidence';
    const material = '\n> 材料 /skill:material/other';
    expect(collectComposerSkillInvocations(input)).toEqual(['actual/evidence']);
    expect(collectComposerSkillInvocations(material)).toEqual([]);
  });
});

describe('applyComposerPickerSelection', () => {
  it('appends a plus-menu selection without truncating earlier paths or hashes', () => {
    expect(applyComposerPickerSelection(
      '检查 docs/design.md 和 #既有标记',
      null,
      '/',
      '/skill:review',
    )).toBe('检查 docs/design.md 和 #既有标记 /skill:review ');
  });

  it('only replaces the active typed trigger range', () => {
    expect(applyComposerPickerSelection(
      '保留 /docs/spec.md\n/rev',
      17,
      '/',
      '/skill:review',
    )).toBe('保留 /docs/spec.md\n/skill:review ');
  });

  it('fails closed when the remembered trigger no longer matches the draft', () => {
    expect(applyComposerPickerSelection(
      '用户在加载期间继续输入',
      0,
      '#',
      '#会话',
    )).toBe('用户在加载期间继续输入 #会话 ');
  });

  it('removes only a typed session trigger and preserves plus-menu drafts', () => {
    expect(removeComposerPickerTrigger('检查 #旧标记 后的内容', null, '#')).toBe(
      '检查 #旧标记 后的内容',
    );
    expect(removeComposerPickerTrigger('保留 #旧标记\n#当前', 8, '#')).toBe(
      '保留 #旧标记 ',
    );
  });

  it('removes the current file trigger without consuming earlier mentions', () => {
    expect(removeComposerPickerTrigger('保留 @旧引用\n@报告', 8, '@')).toBe('保留 @旧引用 ');
    expect(removeComposerPickerTrigger('保留 @旧引用', null, '@')).toBe('保留 @旧引用');
  });
});
