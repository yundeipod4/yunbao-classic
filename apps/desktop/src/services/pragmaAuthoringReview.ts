import type { QuestionItem, YunbaoRunSnapshotInput } from '../types';

type Pending = NonNullable<NonNullable<YunbaoRunSnapshotInput['runtimeSource']>['pendingInteraction']>;
const inline = (text: string) => text.replace(/[\\`*_{}\[\]()#+.!|<>~-]/g, '\\$&').replace(/\r?\n/g, ' ');
const block = (text: string) => {
  const fence = '~'.repeat(Math.max(3, ...[...text.matchAll(/~+/g)].map(match => match[0].length + 1)));
  return `${fence}text\n${text}\n${fence}`;
};
const kindLabels: Record<string, string> = { Expert: '专家', ExpertTeam: '专家团', Capability: '能力', RuntimeProfile: '模型配置' };
const omissionLabels: Record<string, string> = { removed: '移除', defaulted: '恢复默认', preserved_unknown: '保留扩展字段' };
const severityLabels: Record<string, string> = { error: '错误', warning: '警告', info: '提示' };
const kindName = (kind: string) => kindLabels[kind] ?? kind;

/** Display only the retained prepared review. Its counts are not evidence of
 * execution, a complete definition, approval or successful publication. */
export function pragmaAuthoringReview(pending: Pending): Pick<QuestionItem, 'body' | 'disclosures'> {
  const review = pending.authoringReview;
  if (!review || review.status === 'unavailable') return {
    body: '无法读取本次保存内容。可以拒绝本次保存，请专家重新准备后再核对。',
    disclosures: [{ title: '读取详情', body: block(review?.status === 'unavailable' ? review.message : '原请求未附带变更审阅。') }],
  };
  const changes = review.changes;
  const definitions = changes.filter(item => !['Capability', 'RuntimeProfile'].includes(item.resourceKind));
  const dependencies = changes.filter(item => ['Capability', 'RuntimeProfile'].includes(item.resourceKind));
  const resourceLine = (item: typeof changes[number]) =>
    `- ${item.action === 'created' ? '新建' : '更新'} · ${kindName(item.resourceKind)} · ${inline(item.name)}`;
  const lines = definitions.map(resourceLine);
  const disclosures: NonNullable<QuestionItem['disclosures']> = [];
  if (dependencies.length) disclosures.push({ title: `关联能力与模型（${dependencies.length}）`, body: dependencies.map(resourceLine).join('\n') });
  const semantic = review.review;
  if (semantic) {
    const { summary, truncation } = semantic;
    if (changes.some(item => item.action === 'updated')) {
      lines.push(`\n已有定义的字段：新增 ${summary.fieldsAdded} · 修改 ${summary.fieldsChanged} · 移除 ${summary.fieldsRemoved}。`);
    }
    if (changes.some(item => item.action === 'created')) lines.push('\n新建定义不计入字段差异，需单独核对完整配置。');
    if (summary.errorCount || summary.warningCount) lines.push(`\n校验结果：${summary.errorCount} 项错误，${summary.warningCount} 项警告。`);
    if (!semantic.effectivePreviewAvailable) lines.push('\n有效配置预览不可用，请先核对后再决定。');
    if (truncation.fieldChanges.omitted || truncation.omittedFields.omitted || truncation.diagnostics.omitted) {
      lines.push('\n下方是部分变更摘要，不是完整配置。');
    }
    const nameFor = (ref: string) => changes.find(item => item.ref === ref)?.name ?? ref;
    const counts = (key: keyof typeof truncation) => `已显示 ${truncation[key].returned} / ${truncation[key].total} 项${truncation[key].omitted ? `，其余 ${truncation[key].omitted} 项未显示` : ''}。`;
    if (truncation.fieldChanges.total) disclosures.push({ title: '字段变更摘要', body: counts('fieldChanges') + '\n\n' + block(semantic.fieldChanges.map(item =>
      `${nameFor(item.ref)} · ${item.path.join('.')}\n${item.before ? `原值摘要：${item.before.preview}\n` : ''}${item.after ? `新值摘要：${item.after.preview}` : '已移除'}`).join('\n\n')) });
    if (truncation.omittedFields.total) disclosures.push({ title: '省略字段的处理', body: counts('omittedFields') + '\n\n' + block(semantic.omittedFields.map(item =>
      `${nameFor(item.ref)} · ${item.path.join('.')}：${omissionLabels[item.effect] ?? item.effect}`).join('\n')) });
    if (truncation.diagnostics.total) disclosures.push({ title: '校验提示', body: counts('diagnostics') + '\n\n' + block(semantic.diagnostics.map(item =>
      `${severityLabels[item.severity] ?? item.severity}：${item.message}`).join('\n\n')) });
  } else lines.push('\n原变更集没有语义明细，不能据此确认所有字段。');
  disclosures.push({ title: '变更来源', body: block(`基于修订：${review.projectRevision}\n变更集：${review.changeSetId}\n${changes.map(item => `${item.name}：${item.ref}`).join('\n')}`) });
  return { body: lines.join('\n'), disclosures };
}
