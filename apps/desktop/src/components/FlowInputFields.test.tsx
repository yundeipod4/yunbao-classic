import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FlowInputFields } from './FlowInputFields';
import { ExpertTeamTaskDialog } from './ExpertTeamTaskDialog';
import type { ExpertFlowTaskDraft } from '@yunbao/workstation-shared-types';

describe('Flow schema fields preserve native types with Yunbao controls', () => {
  it('labels nested and repeated values and keeps optional fields absent', () => {
    const html = renderToStaticMarkup(<FlowInputFields schema={{ type: 'object', additionalProperties: false, required: ['count', 'rows'], properties: {
      count: { type: 'integer', description: '需要核查的数量' }, optional: { type: 'string' }, rows: { type: 'array', items: { type: 'boolean' } },
    } }} value={{ count: '', rows: [false, true] }} onChange={() => {}} />);
    expect(html).toContain('需要核查的数量');
    expect(html).toContain('aria-label="输入.count"');
    expect(html).toContain('step="1"');
    expect(html).toContain('输入.rows[1]');
    expect(html).toContain('填写 optional（可选）');
    expect(html).not.toContain('aria-label="输入.optional"');
  });
  it('routes Flow to preparation, not the coordinator/team-definition form', () => {
    const initial: ExpertFlowTaskDraft = { executorKind: 'flow', source: { projectId: 'workmethods', revision: 1, ref: 'flow:1111111111111111' },
      workspaceId: 'project', name: '材料核查', description: '', inputSchema: null, flowInput: {}, members: [] };
    const html = renderToStaticMarkup(<ExpertTeamTaskDialog initial={initial} agents={[]} models={[]} skillKeys={[]} createsNewDraft={false} onClose={() => {}} onPrepare={async () => true} />);
    expect(html).toContain('准备流程任务');
    expect(html).toContain('此流程无需额外输入');
    expect(html).not.toContain('协调专家');
    expect(html).not.toContain('保存为可复用团队');
  });
});
