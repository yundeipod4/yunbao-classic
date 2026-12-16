import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ToolStep } from '../../types';
import { normalizeToolSteps } from '../../services/structuredStateNormalization';
import { ToolStepRenderer } from './ToolStepRenderer';

const t = (key: string) => ({
  Agent: '智能体',
  Edit: '编辑',
  Find: '查找',
  Read: '读取',
  Run: '运行',
  Search: '搜索',
  Write: '写入',
  Tools: '工具',
  Running: '运行中',
  Done: '完成',
  Failed: '失败',
  'View output': '在终端中查看',
  'Move to background': '移到后台',
  'Show details': '显示详情',
  'Hide details': '收起详情',
}[key] ?? key);

describe('ToolStepRenderer', () => {
  it('keeps the original wait receipt with the exact returned members, never in the terminal', () => {
    const result = JSON.stringify({ returnWhen: 'all', timedOut: false, pending: [], completed: [
      { invocationId: 'aa', status: 'succeeded', output: 'A 实测 62 ms\n旧值 71 ms' },
      { invocationId: 'bb', status: 'failed', error: 'B 没有材料' },
    ] });
    const step: ToolStep = { id: 'wait', kind: 'other', tool: 'wait_experts', title: 'wait_experts',
      status: 'completed', arguments: { invocationIds: ['aa', 'bb'] }, detail: '── result ──\n' + result,
      result: { status: 'complete', storage: 'inline', characters: result.length, retainedCharacters: result.length } };
    const render = (overrides: Partial<ToolStep>) => renderToStaticMarkup(
      <ToolStepRenderer step={{ ...step, ...overrides }} open t={t} onToggle={() => {}} onOpenOutput={() => {}} />,
    );
    const html = render({});
    expect(html).toContain('Wait for experts');
    expect(html).toContain('A 实测 62 ms\n旧值 71 ms');
    expect(html).toContain('>B 没有材料<');
    expect(html).toContain('Raw receipt');
    expect(html).toContain('aria-label="Copy raw receipt"');
    expect(html).toContain('invocationIds');
    expect(html).not.toContain('chat-open-tool-output');
    for (const change of [{ arguments: { invocationIds: ['cc'] } }, { tool: 'other__wait_experts' },
      { detail: '── result ──\n' + result.slice(0, -5) }]) {
      const partial = render(change);
      expect(partial).not.toContain('Raw receipt');
      expect(partial).toContain('A 实测 62 ms');
    }
  });
  it('does not turn a timed out wait into a failed member', () => {
    const body = JSON.stringify({ timedOut: true, completed: [], pending: [{ invocationId: 'working', status: 'running' }] });
    const step: ToolStep = { id: 'wait', kind: 'other', tool: 'wait_experts', title: 'wait_experts', status: 'completed',
      arguments: { invocationIds: ['working'] }, detail: '── result ──\n' + body,
      result: { status: 'complete', storage: 'inline', characters: body.length, retainedCharacters: body.length } };
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open t={t} onToggle={() => {}} />);
    expect(html).toContain('Wait timed out');
    expect(html).toContain(t('Running'));
    expect(html).not.toContain(t('Failed'));
  });
  it('keeps the native stop marker in the raw wait receipt without duplicating the stopped label', () => {
    const body = JSON.stringify({ timedOut: false, pending: [], completed: [
      { invocationId: 'stopped', status: 'interrupted', error: 'User requested stop' },
    ] });
    const step: ToolStep = { id: 'wait', kind: 'other', tool: 'wait_experts', title: 'wait_experts', status: 'completed',
      arguments: { invocationIds: ['stopped'] }, detail: '── result ──\n' + body,
      result: { status: 'complete', storage: 'inline', characters: body.length, retainedCharacters: body.length } };
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open t={t} onToggle={() => {}} />);
    const [summary, raw] = html.split('<details');
    expect(summary).toContain('Stopped');
    expect(summary).not.toContain('User requested stop');
    expect(raw).toContain('User requested stop');
  });
  it('shows a delegation task before the raw parameters without calling a queued receipt complete', () => {
    const body = JSON.stringify({ status: 'queued', invocationId: 'A', expertId: 'e' });
    const step: ToolStep = { id: 'spawn', kind: 'other', tool: 'spawn_expert', title: 'spawn_expert',
      status: 'completed', arguments: { expertId: 'e', task: '仅检查 A' }, detail: '── result ──\n' + body,
      result: { status: 'complete', storage: 'inline', characters: body.length, retainedCharacters: body.length } };
    const render = (open: boolean) => renderToStaticMarkup(<ToolStepRenderer step={step} open={open} t={t}
      onToggle={() => {}} onOpenOutput={() => {}} />);
    expect(render(false)).toContain('Delegate');
    expect(render(false)).toContain('>仅检查 A<');
    expect(render(false)).not.toContain('expertId');
    expect(render(true)).toContain('Queued');
    expect(render(true)).not.toContain('chat-open-tool-output');
  });
  it.each([
    ['running', 'Waiting for output…'], ['awaiting', 'Awaiting approval'],
    ['completed', 'No output'], ['failed', 'Failed'], ['cancelled', 'Cancelled'],
  ] as const)('uses the execution state for an empty read receipt: %s', (status, label) => {
    const step: ToolStep = { id: 'read-empty', tool: 'read_file', kind: 'read', status,
      title: 'Read', arguments: { path: 'sample.txt' } };
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}}
      onOpenOutput={() => {}} t={t} />);
    expect(html).toContain('>' + t(label) + '</pre>');
  });
  it.each(['skill', 'name', 'key'])('shows Skill %s and invocation args, retaining complete output separately', (key) => {
    const step: ToolStep = { id:'skill-args', kind:'read', tool:'Skill', status:'completed', title:'Skill',
      arguments:{[key]:'review',args:'  Review selected text\nkeep spaces  '},
      detail:'FULL SKILL BODY',result:{status:'complete',characters:15,retainedCharacters:15,turnId:'turn-skill'} };
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open workspaceRunId="run-skill" onToggle={() => {}} t={t} />);
    expect(html).toContain('review · Review selected text');
    expect(html).toContain('data-testid="skill-tool-arguments"');
    expect(html).toContain('  Review selected text\nkeep spaces  ');
    expect(html).toContain('aria-label="Copy arguments"');
    expect(html).toContain('tool-read-retained-result');
    expect(html).not.toContain('FULL SKILL BODY');
  });
  it.each([undefined, {status:'complete' as const,characters:0,retainedCharacters:0}, {status:'complete' as const,characters:0,retainedCharacters:0,turnId:'empty-turn'}])('does not create an empty Skill disclosure from argument JSON alone (%s)', result => {
    const step: ToolStep = {id:'skill-empty',kind:'read',tool:'Skill',status:'completed',title:'Skill',arguments:{skill:'review'},detail:'{"skill":"review"}'};
    const html=renderToStaticMarkup(<ToolStepRenderer step={{...step,result}} workspaceRunId="run-skill" open={false} onOpenOutput={() => {}} onToggle={() => {}} t={t} />);
    expect(html).not.toContain('class="tl-car"');
  });
  it.each([undefined, 'run-skill'])('preserves inline Skill evidence without a retained turn (%s)', workspaceRunId => {
    const step: ToolStep = {id:'skill-inline',kind:'read',tool:'read_skill',status:'completed',title:'Skill',arguments:{key:'review',path:'references/check.md'},detail:'── result ──\n' + 'ORIGINAL INLINE EVIDENCE'.repeat(400) + 'TAIL_EVIDENCE'};
    const html=renderToStaticMarkup(<ToolStepRenderer step={step} open workspaceRunId={workspaceRunId} onToggle={() => {}} t={t} />);
    expect(html).toContain('ORIGINAL INLINE EVIDENCE');
    expect(html).toContain('TAIL_EVIDENCE');
    expect(html).toContain('references/check.md');
    expect(html).toContain('skill-inline-result');
    expect(html).toContain('aria-label="Copy output"');
    expect(html).not.toContain('tool-read-retained-result');
  });
  it('keeps a withheld native Skill disclosure without exposing its preview', () => {
    const step: ToolStep = {id:'skill-withheld',kind:'read',tool:'Skill',status:'completed',title:'Skill',arguments:{skill:'review'},detail:'── result ──\nPRIVATE',result:{status:'withheld',characters:7,retainedCharacters:0}};
    const html=renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}} t={t} />);
    expect(html).toContain('class="tl-car"');
    expect(html).toContain('未保留返回正文');
    expect(html).not.toContain('PRIVATE');
  });
  it('shows the real Skill error and never exposes withheld output', () => {
    const step: ToolStep = {id:'skill-error',kind:'read',tool:'Skill',status:'failed',title:'Skill',arguments:{name:'review',args:'check'},detail:'── error ──\nDENIED'};
    const render=(value:ToolStep)=>renderToStaticMarkup(<ToolStepRenderer step={value} open workspaceRunId="run-skill" onToggle={() => {}} t={t} />);
    expect(render(step)).toContain('DENIED');
    const withheld=render({...step,result:{status:'withheld',characters:6,retainedCharacters:0,turnId:'turn-skill'}});
    expect(withheld).not.toContain('DENIED');
    expect(withheld).toContain('未保留返回正文');
  });
  it('displays the production Shell wire receipt through normalization and renderer', () => {
    const receipt = JSON.parse(readFileSync(new URL('../../../../../packages/shared-types/fixtures/shell-tool-receipt.json', import.meta.url), 'utf8'));
    const [step] = normalizeToolSteps([receipt]);
    expect(step.result).toEqual(receipt.result);
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}} t={t} />);
    expect(html).toContain('exit_code=0');
    expect(html).toContain('Copy output');
    expect(html).not.toContain('No output');
  });
  it('displays the production rejected Shell wire receipt', () => {
    const receipt=JSON.parse(readFileSync(new URL('../../../../../packages/shared-types/fixtures/shell-rejected-receipt.json',import.meta.url),'utf8'));
    const [step]=normalizeToolSteps([receipt]);
    const html=renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}} t={t} />);
    expect(html).toContain('invalid_tool_arguments: required command');
    expect(html).toContain('g2-tool-output-content is-error');
    expect(html).not.toContain('No output');
  });
  it('displays an unmarked retained background Shell launch receipt', () => {
    const detail = '{"ok":true,"job_id":"bg-original","status":"running"}';
    const step: ToolStep = {id:'launch',tool:'run_terminal_cmd',kind:'execute',status:'completed',title:'Run',
      arguments:{command:'fixture',background:true}, detail,
      result:{status:'complete',characters:detail.length,retainedCharacters:detail.length}};
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}} t={t} />);
    expect(html).toContain('bg-original');
    expect(html).not.toContain('No output');
  });
  it.each(['complete', 'truncated', 'withheld'] as const)('does not claim a %s Shell receipt has no output', (status) => {
    const step: ToolStep = {id:'bash-retained', tool:'Bash', kind:'execute', status:'completed',title:'Run',arguments:{command:'fixture'},
      result:{status,characters:2500,retainedCharacters:status==='withheld'?0:2500}};
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open workspaceRunId="test-run" onToggle={() => {}} t={t} />);
    expect(html).not.toContain('No output');
  });
  it('does not render or copy a withheld historical Shell preview', () => {
    const [step] = normalizeToolSteps([{id:'bash-withheld',tool:'Bash',kind:'execute',status:'completed',title:'Run',arguments:{command:'fixture'},
      detail:'exit_code=0\nPRIVATE_SENTINEL',result:{status:'withheld',characters:28,retainedCharacters:0,turnId:'turn-1',text:'PRIVATE_RETAINED_SENTINEL'}}]);
    expect(step.result).toEqual({status:'withheld',characters:28,retainedCharacters:0,turnId:'turn-1'});
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open workspaceRunId="test-run" onToggle={() => {}} t={t} />);
    expect(html).not.toContain('PRIVATE_SENTINEL');
    expect(html).not.toContain('Copy output');
    expect(html).not.toContain('No output');
  });
  it('labels a partial inline copy as preview even when the retained result is complete', () => {
    const step: ToolStep = {id:'bash-preview',tool:'Bash',kind:'execute',status:'completed',title:'Run',
      detail:'exit_code=0\npreview',result:{status:'complete',characters:2000,retainedCharacters:2000}};
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open workspaceRunId="test-run" onToggle={() => {}} t={t} />);
    expect(html).toContain('Copy output preview');
  });
  it.each(['Read', 'Grep', 'list_dir', 'Bash'])('omits the extra success tail for an ordinary %s disclosure', (tool) => {
    const html = renderToStaticMarkup(<ToolStepRenderer
      step={{id:'success',tool,kind:'other',status:'completed',title:tool}}
      open={false} onToggle={() => {}} t={t}
    />);
    expect(html).toContain('data-status="completed"');
    expect(html).not.toContain('class="tl-status');
  });

  it.each(['running', 'failed', 'cancelled', 'awaiting'] as const)('retains the %s tool status and original diagnostic', (status) => {
    const html = renderToStaticMarkup(<ToolStepRenderer
      step={{id:'status',tool:'Read',kind:'read',status,title:'Read',detail:'file.md\n── result ──\noriginal diagnostic'}}
      open onToggle={() => {}} t={t}
    />);
    expect(html).toContain('class="tl-status');
    expect(html).toContain(`data-status="${status}"`);
    expect(html).toContain('original diagnostic');
  });

  it.each(['failed', 'cancelled'] as const)('shows the reason for a %s Todo write without reporting proposed counts', (status) => {
    const step: ToolStep = {
      id: 'denied', tool: 'todo_write', kind: 'other', status, title: 'Update todos',
      arguments: { todos: [{ content: '未写入的计划', status: 'completed' }] },
      detail: 'attempt\n── error ──\nBlocked by ask mode',
    };
    for (const open of [false, true]) {
      const html = renderToStaticMarkup(<ToolStepRenderer step={step} open={open} onToggle={() => {}} t={t} />);
      expect(html).toContain(status === 'failed' ? 'Checklist update failed' : 'Checklist update cancelled');
      expect(html).not.toContain('tool-progress-chip');
      expect(html).not.toContain('g2-tool-chip');
      expect(html).not.toContain('未写入的计划');
      if (open) expect(html).toContain('Blocked by ask mode');
    }
  });

  it('retains the explicit Yunbao Todo execution tail', () => {
    const html = renderToStaticMarkup(<ToolStepRenderer
      step={{id:'todo',tool:'todo_write',kind:'other',status:'completed',title:'Todo',arguments:{todos:[]}}}
      open={false} onToggle={() => {}} t={t}
    />);
    expect(html).toContain('class="tl-status ok"');
  });

  it.each([['Read', 'lines'], ['Grep', 'results']] as const)('places %s content counts before the disclosure arrow', (tool, unit) => {
    const html = renderToStaticMarkup(<ToolStepRenderer
      step={{id:'counts',tool,kind:'other',status:'completed',title:tool,arguments:{path:'evidence.md',pattern:'evidence'},detail:'{}\n── result ──\none\ntwo'}}
      open={false} onToggle={() => {}} t={t}
    />);
    expect(html).toContain(`class="tl-faint">2 ${unit}</span>`);
    expect(html.indexOf(`2 ${unit}`)).toBeLessThan(html.indexOf('class="tl-car"'));
    expect(html.match(new RegExp(`2 ${unit}`, 'g'))).toHaveLength(1);
  });

  it.each(['Grep', 'search'])('separates the %s query and scope in the disclosure lead', (tool) => {
    const html = renderToStaticMarkup(<ToolStepRenderer
      step={{id:'scope',tool,kind:'search',status:'completed',title:tool,arguments:{pattern:'evidence',path:'src'},detail:'{}\n── result ──\nresult'}}
      open={false} onToggle={() => {}} t={t}
    />);
    expect(html).toContain('<span class="tl-mono">evidence</span><span class="tl-faint">src</span>');
    expect(html).not.toContain('evidence  in src');
  });

  it.each(['Read', 'Grep', 'web_search'])('does not count %s error text as content while retaining the failure', (tool) => {
    const html = renderToStaticMarkup(<ToolStepRenderer
      step={{id:'failed',tool,kind:'other',status:'failed',title:tool,detail:'{}\n── result ──\nError executing tool: denied'}}
      open onToggle={() => {}} t={t}
    />);
    expect(html).not.toContain('1 lines');
    expect(html).not.toContain('1 results');
    expect(html).toContain('Error executing tool: denied');
    expect(html).toContain('class="tl-status error"');
  });

  it('shows a completed empty native Read result as no output, not still waiting', () => {
    const step: ToolStep = { id: 'empty-read', tool: 'Read', kind: 'read', title: 'Read', status: 'completed',
      detail: 'evidence.md\n── result ──\n',
      result: { status: 'complete', characters: 0, retainedCharacters: 0, turnId: 'member-turn' } };
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}} t={t} />);
    expect(html).toContain('No output');
    expect(html).not.toContain('Waiting for output');
  });
  it('renders a complete native inline result beyond the retained-reader preview limit', () => {
    const text = `${'native evidence '.repeat(700)}INLINE_END_MARKER`;
    const step: ToolStep = { id: 'inline', tool: 'Read', kind: 'read', title: 'Read', status: 'completed',
      detail: `evidence.md\n── result ──\n${text}`,
      result: { status: 'complete', characters: text.length, retainedCharacters: text.length, turnId: 'member-turn' } };
    const inline = renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}} t={t} />);
    expect(inline).toContain('INLINE_END_MARKER');
    expect(inline).not.toContain('tool-read-retained-result');
    const retained = renderToStaticMarkup(<ToolStepRenderer step={step} open workspaceRunId="root" onToggle={() => {}} t={t} />);
    expect(retained).not.toContain('INLINE_END_MARKER');
    expect(retained).toContain('tool-read-retained-result');
  });

  it('uses the complete inline body for the original line-count chip', () => {
    const text = Array.from({ length: 800 }, (_, index) => `complete original evidence ${index}`).join('\n');
    const step: ToolStep = { id: 'count-lines', tool: 'Read', kind: 'read', title: 'Read', status: 'completed',
      detail: `evidence.md\n── result ──\n${text}`,
      result: { status: 'complete', characters: text.length, retainedCharacters: text.length, turnId: 'member-turn' } };
    const inline = renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}} t={t} />);
    expect(inline).toContain('800 lines');
    const retained = renderToStaticMarkup(<ToolStepRenderer step={step} open workspaceRunId="root" onToggle={() => {}} t={t} />);
    expect(retained).not.toContain('800 lines');
  });
  it.each(['complete', 'truncated', 'withheld'] as const)('offers %s retained text without misreporting absent inline preview as no output', (status) => {
    const step: ToolStep = {id:'result-1',tool:'remote__inspect',kind:'other',title:'Inspect',status:'completed',
      result:{status,characters:2400,retainedCharacters:status==='withheld'?0:2400,turnId:'turn-1'}};
    const render = (open: boolean, run?: string) => renderToStaticMarkup(
      <ToolStepRenderer step={step} open={open} workspaceRunId={run} onToggle={() => {}} t={t} />,
    );
    expect(render(true,'run-1')).toContain(status==='withheld'?'含敏感标记，未保留返回正文':'data-testid="tool-read-retained-result"');
    expect(render(true,'run-1')).not.toContain('No output');
    expect(render(false,'run-1')).not.toContain('data-testid="tool-read-retained-result"');
    expect(render(true)).not.toContain('data-testid="tool-read-retained-result"');
    expect(render(true,'run-1').match(/data-testid="agent-tool-step"/g)).toHaveLength(1);
  });

  it('keeps mixed MCP material under one disclosure and exposes the original file action', () => {
    const step: ToolStep = {id:'mixed', tool:'remote__plot', kind:'other', status:'completed', title:'Plot',
      detail:'Plot created', mcpResult:{content:[
        {type:'image', index:1, path:'.clutch/attachments/plot.png', mimeType:'image/png'},
        {type:'resource_link', index:2, uri:'mcp://fixture/report', notice:'未自动读取'},
      ], structuredContent:{count:3}}};
    const html = renderToStaticMarkup(<ToolStepRenderer step={step} open onToggle={() => {}} t={t} onOpenFile={() => {}} />);
    expect(html.match(/data-testid="agent-tool-step"/g)).toHaveLength(1);
    expect(html).toContain('data-testid="tool-artifact-open"');
    expect(html).toContain('.clutch/attachments/plot.png');
    expect(html).toContain('mcp://fixture/report');
    expect(html).not.toContain('href="mcp:');
    expect(html).toContain('&quot;count&quot;: 3');
    expect(html).not.toContain('No output');
    const closed = renderToStaticMarkup(<ToolStepRenderer step={step} open={false} onToggle={() => {}} t={t} />);
    expect(closed).not.toContain('data-testid="mcp-result-material"');
  });

  it('keeps list_dir file targets relative to the listed directory, not the workspace root', () => {
    const step: ToolStep = {
      id: 'ls-artifacts', tool: 'clutch-tools__list_dir', kind: 'list',
      status: 'completed', title: 'List', arguments: { path: '.clutch/artifacts' },
      detail: '.clutch/artifacts\n\n── result ──\nnotes/\nresult.md\n…and 3 more',
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={step} open onToggle={() => undefined} t={t} onOpenFile={() => undefined} />,
    );
    expect(html).toContain('data-path=".clutch/artifacts/result.md"');
    expect(html.match(/data-testid="tool-glob-result-open"/g)).toHaveLength(1);
    expect(html).toContain('notes/');
    expect(html).toContain('…and 3 more');
  });

  it.each(['(empty directory)', 'Error executing tool: not a directory'])('does not turn list feedback into file buttons: %s', (output) => {
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={{id:'ls-empty',tool:'list_dir',kind:'list',status:'completed',title:'List',
          arguments:{path:'.'},detail:'.\n\n── result ──\n'+output}}
        open onToggle={() => undefined} t={t} onOpenFile={() => undefined}
      />,
    );
    expect(html).not.toContain('data-testid="tool-glob-result-open"');
    expect(html).toContain(output);
  });

  it('keeps glob workspace-relative matches unchanged and disables missing preview capability', () => {
    const step: ToolStep = {id:'glob',tool:'Glob',kind:'list',status:'completed',title:'Find',
      arguments:{path:'src',pattern:'*.md'},detail:'*.md\n\n── result ──\nsrc/result.md'};
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={step} open onToggle={() => undefined} t={t} />,
    );
    expect(html).toContain('data-path="src/result.md"');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('src/src/result.md');
  });

  it('keeps fixed-G2 ToolLine, AgentCard, and Swarm card anatomy under separate owners', () => {
    const bash: ToolStep = {
      id: 'line-shell',
      kind: 'execute',
      tool: 'Bash',
      status: 'running',
      title: 'Run',
      arguments: { command: 'pnpm test' },
    };
    const agent: ToolStep = {
      id: 'row-shell',
      kind: 'other',
      tool: 'Agent',
      status: 'running',
      title: 'Agent',
      arguments: { description: 'Audit owner chain', prompt: 'Compare fixed G2.' },
    };
    const swarm: ToolStep = {
      id: 'standalone-shell',
      kind: 'other',
      tool: 'AgentSwarm',
      status: 'running',
      title: 'Agent swarm',
      arguments: { description: 'Parallel audit', items: [{}, {}] },
    };

    const lineHtml = renderToStaticMarkup(
      <ToolStepRenderer
        step={bash}
        open={false}
        onToggle={() => undefined}
        t={t}
      />,
    );
    const agentClosedHtml = renderToStaticMarkup(
      <ToolStepRenderer
        step={agent}
        open={false}
        onToggle={() => undefined}
        t={t}
        onOpenAgent={() => undefined}
      />,
    );
    const agentOpenHtml = renderToStaticMarkup(
      <ToolStepRenderer
        step={agent}
        open
        onToggle={() => undefined}
        t={t}
        onOpenAgent={() => undefined}
      />,
    );
    const swarmHtml = renderToStaticMarkup(
      <ToolStepRenderer step={swarm} open onToggle={() => undefined} t={t} />,
    );

    expect(lineHtml).toContain('data-tool-shell="line"');
    expect(lineHtml).toContain('class="tool-line expandable"');
    expect(lineHtml).toContain('class="tl-ic"');
    expect(lineHtml).toContain('class="tl-main"');
    expect(lineHtml).toContain('class="tl-tail"');
    expect(lineHtml).toMatch(/class="tl-body" inert=""/u);
    expect(lineHtml).not.toContain('stack-middle');

    expect(agentClosedHtml).toContain('data-tool-shell="standalone"');
    expect(agentClosedHtml).toContain('class="agent-card"');
    expect(agentClosedHtml).toContain('class="head-row"');
    expect(agentClosedHtml).toContain('class="head"');
    expect(agentClosedHtml).toContain('class="lead"');
    expect(agentClosedHtml).toContain('class="main"');
    expect(agentClosedHtml).toContain('class="task">Audit owner chain</span>');
    expect(agentClosedHtml).toContain('class="tail"');
    expect(agentClosedHtml).toContain('data-testid="tool-agent-open-detail"');
    expect(agentClosedHtml).toContain('data-testid="tool-disclosure"');
    expect(agentOpenHtml).not.toContain('class="tr-body');

    expect(swarmHtml).toContain('data-tool-shell="standalone"');
    expect(swarmHtml).toContain('class="g2-swarm-card"');
    expect(swarmHtml).toContain('data-testid="tool-disclosure"');
  });

  it('uses the fixed Dist 7px StatusDot contract for running and suspended tools', () => {
    const running: ToolStep = {
      id: 'running-status',
      kind: 'execute',
      tool: 'run_terminal_cmd',
      status: 'running',
      title: 'Run command',
      arguments: { command: 'pnpm test' },
    };
    const suspended: ToolStep = {
      id: 'suspended-status',
      kind: 'execute',
      tool: 'run_terminal_cmd',
      status: 'awaiting',
      title: 'Await approval',
      arguments: { command: 'pnpm build' },
    };
    const runningHtml = renderToStaticMarkup(
      <ToolStepRenderer step={running} open={false} onToggle={() => undefined} t={t} />,
    );
    const suspendedHtml = renderToStaticMarkup(
      <ToolStepRenderer step={suspended} open={false} onToggle={() => undefined} t={t} />,
    );
    const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

    expect(runningHtml).toContain('data-status-dot="running"');
    expect(suspendedHtml).toContain('data-status-dot="suspended"');
    expect(suspendedHtml).not.toContain('data-icon-name="warning"');
    expect(css).toMatch(/\.g2-status-dot\s*\{[^}]*width:\s*7px;[^}]*height:\s*7px;/s);
    expect(css).toMatch(/\.g2-status-dot--ok\s*\{[^}]*background:\s*var\(--yunbao-chat-state-success\)/s);
    expect(css).toMatch(/\.g2-status-dot--error\s*\{[^}]*background:\s*var\(--yunbao-chat-state-danger\)/s);
    expect(css).toMatch(/\.g2-status-dot--running::after\s*\{[^}]*animation:\s*g2-status-dot-pulse 1\.4s/s);
    expect(css).toMatch(/@keyframes g2-status-dot-pulse\s*\{[^}]*transform:\s*scale\(1\);[^}]*opacity:\s*1/s);
  });

  it('keeps the fixed Dist disclosure order and lets a running command expand before output arrives', () => {
    const shell: ToolStep = {
      id: 'shell-running-empty',
      kind: 'execute',
      tool: 'Bash',
      status: 'running',
      title: 'Run',
      arguments: { command: 'pnpm test' },
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={shell} open={false} onToggle={() => undefined} t={t} />,
    );

    expect(html).toContain('class="tl-car"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('disabled=""');
    expect(html.indexOf('class="tl-car"')).toBeLessThan(html.indexOf('class="tl-tail"'));
    expect(html.indexOf('data-status-dot="running"')).toBeGreaterThan(html.indexOf('class="tl-tail"'));
    const openHtml = renderToStaticMarkup(
      <ToolStepRenderer step={shell} open onToggle={() => undefined} t={t} />,
    );
    expect(openHtml).toContain('Waiting for output…');
    expect(openHtml).toContain('class="g2-tool-output-content is-empty"');
  });

  it('makes the fixed Dist Read filename a direct-open control in the row header', () => {
    const read: ToolStep = {
      id: 'read-header-open',
      kind: 'read',
      tool: 'Read',
      status: 'completed',
      title: 'Read',
      arguments: { path: 'src/components/ChatFeed.tsx', offset: 42, limit: 8 },
      detail: '{}\n\n── result ──\nline one\nline two',
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={read}
        open={false}
        onToggle={() => undefined}
        t={t}
        onOpenFile={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="tool-read-header-open"');
    expect(html).toContain('data-path="src/components/ChatFeed.tsx"');
    expect(html).toContain('data-line="42"');
    expect(html).toContain('>ChatFeed.tsx</button>');
    expect(html).toContain('src/components/');
    expect(html).toContain(':42-50');
  });

  it('routes edit tools to the fixed G2 detail panel while retaining the diff chip', () => {
    const edit: ToolStep = {
      id: 'edit',
      kind: 'edit',
      tool: 'apply_patch',
      status: 'completed',
      title: '修改 App.tsx',
      fileDiff: {
        path: 'src/App.tsx',
        status: 'M',
        diffs: [
          { lineNum: 1, type: 'deletion', text: 'const old = true;' },
          { lineNum: 1, type: 'addition', text: 'const next = true;' },
        ],
      },
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={edit}
        open
        onToggle={() => undefined}
        onOpenToolDiff={() => undefined}
        t={t}
      />,
    );

    expect(html).toContain('data-tool-renderer="edit"');
    expect(html).toContain('data-testid="tool-diff-chip"');
    expect(html).toContain('+1');
    expect(html).toContain('−1');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-testid="diff-summary-card"');
    expect(html).not.toContain('g2-tool-inline-diff');
  });

  it('moves the complete Bash command from the header into its expanded body', () => {
    const shell: ToolStep = {
      id: 'shell',
      kind: 'execute',
      tool: 'run_terminal_cmd',
      status: 'running',
      title: '运行测试',
      arguments: { command: 'pnpm test ' + '--fixture '.repeat(12) },
      detail: '{"command":"pnpm test"}\n\n── result ──\nRUN v3',
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={shell} open onToggle={() => undefined} t={t} />,
    );

    expect(html).toContain('data-tool-renderer="bash"');
    expect(html).not.toContain('data-testid="tool-shell-command"');
    expect(html).toContain('data-testid="tool-command-echo"');
    expect(html).toContain('pnpm test');
    expect(html).toContain('RUN v3');
    const closed = renderToStaticMarkup(<ToolStepRenderer step={shell} open={false} onToggle={() => undefined} t={t} />);
    expect(closed).toContain('data-testid="tool-shell-command"');
    expect(closed).toContain('pnpm test ' + '--fixture '.repeat(12).trimEnd());
    expect(closed).not.toContain('<code');
  });

  it('ports fixed G2 Grep and Glob result rows as direct-open file evidence', () => {
    const grep: ToolStep = {
      id: 'grep',
      kind: 'search',
      tool: 'Grep',
      status: 'completed',
      title: 'Grep',
      arguments: { pattern: 'owner', path: 'src' },
      detail: '{}\n\n── result ──\nsrc/App.tsx:42:owner',
    };
    const glob: ToolStep = {
      id: 'glob',
      kind: 'list',
      tool: 'Glob',
      status: 'completed',
      title: 'Glob',
      arguments: { pattern: '**/*.tsx', path: 'src' },
      detail: '{}\n\n── result ──\nsrc/App.tsx\nsrc/main.tsx',
    };
    const grepHtml = renderToStaticMarkup(
      <ToolStepRenderer step={grep} open onToggle={() => undefined} t={t} onOpenFile={() => undefined} />,
    );
    const globHtml = renderToStaticMarkup(
      <ToolStepRenderer step={glob} open onToggle={() => undefined} t={t} onOpenFile={() => undefined} />,
    );

    expect(grepHtml).toContain('data-testid="tool-grep-result-open"');
    expect(grepHtml).toContain('data-path="src/App.tsx"');
    expect(grepHtml).toContain('data-line="42"');
    expect(globHtml.match(/data-testid="tool-glob-result-open"/g)).toHaveLength(2);
    expect(globHtml).toContain('data-path="src/main.tsx"');
  });

  it('keeps semantic-input tools expandable and shows the fixed G2 empty output state', () => {
    const grep: ToolStep = {
      id: 'grep-waiting',
      kind: 'search',
      tool: 'Grep',
      status: 'running',
      title: 'Search',
      arguments: { pattern: 'owner', path: 'src' },
    };
    const read: ToolStep = {
      id: 'read-waiting',
      kind: 'read',
      tool: 'Read',
      status: 'running',
      title: 'Read',
      arguments: { path: 'src/App.tsx' },
    };
    const grepHtml = renderToStaticMarkup(
      <ToolStepRenderer step={grep} open onToggle={() => undefined} t={t} />,
    );
    const readHtml = renderToStaticMarkup(
      <ToolStepRenderer step={read} open onToggle={() => undefined} t={t} />,
    );

    expect(grepHtml).toContain('aria-expanded="true"');
    expect(grepHtml).toContain('Waiting for output…');
    expect(readHtml).toContain('aria-expanded="true"');
    expect(readHtml).toContain('Waiting for output…');
  });

  it('routes the fixed G2 ls alias through the same direct-open Glob renderer', () => {
    const list: ToolStep = {
      id: 'list',
      kind: 'list',
      tool: 'ls',
      status: 'completed',
      title: 'List',
      arguments: { path: 'src' },
      detail: '{}\n\n── result ──\nsrc/App.tsx\nsrc/main.tsx',
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={list}
        open
        onToggle={() => undefined}
        t={t}
        onOpenFile={() => undefined}
      />,
    );

    expect(html).toContain('data-tool-renderer="glob"');
    expect(html.match(/data-testid="tool-glob-result-open"/g)).toHaveLength(2);
    expect(html).toContain('data-path="src/App.tsx"');
  });

  it('keeps web search as text output but shows the full fetched URL in the body', () => {
    const search: ToolStep = {
      id: 'search',
      kind: 'search',
      tool: 'web_search',
      status: 'completed',
      title: 'Search',
      arguments: { query: 'fixed G2 contract' },
      detail: '{}\n\n── result ──\nhttps://example.com:42:not a workspace path',
    };
    const fetch: ToolStep = {
      id: 'fetch',
      kind: 'fetch',
      tool: 'WebFetch',
      status: 'completed',
      title: 'Fetch',
      arguments: { url: 'https://example.com/reference/full/path' },
      detail: '{}\n\n── result ──\nFetched',
    };
    const searchHtml = renderToStaticMarkup(
      <ToolStepRenderer step={search} open onToggle={() => undefined} t={t} onOpenFile={() => undefined} />,
    );
    const fetchHtml = renderToStaticMarkup(
      <ToolStepRenderer step={fetch} open onToggle={() => undefined} t={t} />,
    );

    expect(searchHtml).not.toContain('data-testid="tool-grep-result-open"');
    expect(fetchHtml).toContain('data-testid="tool-fetch-url"');
    expect(fetchHtml).toContain('https://example.com/reference/full/path');
  });

  it('renders Read and Agent rows from centralized metadata instead of step titles', () => {
    const read: ToolStep = {
      id: 'read',
      kind: 'read',
      tool: 'Read',
      status: 'completed',
      title: 'legacy read title',
      arguments: { path: 'src/App.tsx', offset: 4, limit: 6 },
      detail: '{}\n\n── result ──\none\ntwo',
    };
    const agent: ToolStep = {
      id: 'agent',
      kind: 'other',
      tool: 'Subagent',
      status: 'running',
      title: 'legacy agent title',
      arguments: { description: '审计消息流', subagent_type: 'explore' },
    };
    const readHtml = renderToStaticMarkup(
      <ToolStepRenderer step={read} open={false} onToggle={() => undefined} t={t} />,
    );
    const agentHtml = renderToStaticMarkup(
      <ToolStepRenderer step={agent} open={false} onToggle={() => undefined} t={t} />,
    );

    expect(readHtml).toContain('data-tool-glyph="file-text"');
    expect(readHtml).toContain('读取');
    expect(readHtml).toContain('>App.tsx</button>');
    expect(readHtml).toContain('class="tl-faint">src</span>');
    expect(readHtml).toContain('class="tl-faint">:4-10</span>');
    expect(readHtml).toContain('2 lines');
    expect(readHtml).not.toContain('legacy read title');
    expect(agentHtml).toContain('data-tool-renderer="agent"');
    expect(agentHtml).toContain('data-tool-glyph="sparkles"');
    expect(agentHtml).toContain('审计消息流');
    expect(agentHtml).toContain('class="type">explore</span>');
    expect(agentHtml).not.toContain('legacy agent title');
  });

  it('uses the dedicated fixed-G2 AgentCard instead of exposing prompt text in a generic row body', () => {
    const agent: ToolStep = {
      id: 'agent-detail',
      kind: 'other',
      tool: 'Task',
      status: 'running',
      title: 'Task',
      arguments: {
        description: '核对 Timeline owner',
        subagent_type: 'explore',
        prompt: '检查消息顺序和稳定 key',
      },
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={agent} open onToggle={() => undefined} t={t} />,
    );

    expect(html).toContain('data-tool-renderer="agent"');
    expect(html).toContain('data-testid="agent-card"');
    expect(html).toContain('class="agent-card"');
    expect(html).toContain('class="task">核对 Timeline owner</span>');
    expect(html).toContain('explore');
    expect(html).not.toContain('检查消息顺序和稳定 key');
    expect(html).toContain('data-testid="tool-disclosure"');
  });

  it('exposes the fixed-G2 Agent direct-open action only when Dock resolves the task', () => {
    const agent: ToolStep = {
      id: 'delegate-call-1',
      kind: 'other',
      tool: 'Agent',
      status: 'running',
      title: 'Agent',
      arguments: { description: 'Audit owner chain' },
    };
    const openable = renderToStaticMarkup(
      <ToolStepRenderer
        step={agent}
        open={false}
        onToggle={() => undefined}
        t={t}
        onOpenAgent={() => undefined}
      />,
    );
    const detached = renderToStaticMarkup(
      <ToolStepRenderer step={agent} open={false} onToggle={() => undefined} t={t} />,
    );

    expect(openable).toContain('data-testid="tool-agent-open-detail"');
    expect(openable).toContain('data-icon-name="arrow_forward"');
    expect(openable).toContain('data-g2-icon-name="arrow-right"');
    expect(openable).not.toContain('>Open detail<');
    expect(detached).not.toContain('data-testid="tool-agent-open-detail"');
  });

  it('renders AgentSwarm through the fixed G2 structured progress owner', () => {
    const swarm: ToolStep = {
      id: 'swarm-detail',
      kind: 'other',
      tool: 'AgentSwarm',
      status: 'completed',
      title: 'Agent swarm',
      arguments: {
        description: '并行核对消息 owner',
        items: [
          { id: 'source', description: '核对源码' },
          { id: 'tests', description: '核对 RED' },
        ],
      },
      detail: '{}\n\n── result ──\n<agent_swarm_result>\n<summary>completed: 1, failed: 1, aborted: 0</summary>\n<subagent outcome="completed" item="核对源码" agent_id="source">source ok</subagent>\n<subagent outcome="failed" item="核对 RED" agent_id="tests">test failed</subagent>\n</agent_swarm_result>',
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={swarm} open onToggle={() => undefined} t={t} />,
    );

    expect(html).toContain('data-tool-renderer="swarm"');
    expect(html).toContain('data-testid="swarm-tool-body"');
    expect(html).toContain('data-swarm-progress="2/2"');
    expect(html).toContain('data-swarm-phase="completed"');
    expect(html).toContain('data-swarm-phase="failed"');
    expect(html).toContain('source ok');
    expect(html).toContain('test failed');
  });

  it('renders live AgentSwarm members from the projected Dock snapshot', () => {
    const swarm: ToolStep = {
      id: 'swarm-live',
      kind: 'other',
      tool: 'AgentSwarm',
      status: 'running',
      title: 'Agent swarm',
      arguments: { description: 'Live audit', items: [{}, {}] },
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={swarm}
        open
        onToggle={() => undefined}
        t={t}
        swarmMembers={[
          {
            id: 'live-a',
            parentToolCallId: 'swarm-live',
            type: 'explore',
            title: '源码核对',
            currentStep: 'registry owner',
            status: 'running',
          },
          {
            id: 'live-b',
            parentToolCallId: 'swarm-live',
            type: 'implement',
            title: '测试核对',
            summary: 'RED complete',
            status: 'done',
          },
        ]}
      />,
    );

    expect(html).toContain('data-testid="tool-swarm-progress-chip"');
    expect(html).toContain('1/2');
    expect(html).toContain('源码核对');
    expect(html).toContain('registry owner');
    expect(html).toContain('测试核对');
  });

  it('keeps unknown tools auditable through the fixed G2 Generic owner', () => {
    const generic: ToolStep = {
      id: 'generic-tool',
      kind: 'other',
      tool: 'custom_probe',
      status: 'completed',
      title: 'Custom probe',
      arguments: { target: 'runtime-owner' },
      detail: '{"target":"runtime-owner"}\n\n── result ──\nprobe result',
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={generic} open onToggle={() => undefined} t={t} />,
    );

    expect(html).toContain('data-tool-renderer="generic"');
    expect(html).toContain('data-testid="generic-tool-body"');
    expect(html).toContain('runtime-owner');
    expect(html).toContain('probe result');
  });

  it('renders an orphan fixed-G2 plan tool through the dedicated Plan owner', () => {
    const plan: ToolStep = {
      id: 'plan-tool',
      kind: 'other',
      tool: 'ExitPlanMode',
      status: 'completed',
      title: 'Plan',
      arguments: {
        path: 'plans/ui-contract.md',
        plan: '# UI contract\n\n- Audit every renderer',
        review: {
          state: 'approved',
          selectedOption: 'Implement',
          feedback: 'Keep the fixed Dist geometry',
        },
      },
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={plan}
        open
        onToggle={() => undefined}
        t={t}
        onOpenFile={() => undefined}
      />,
    );

    expect(html).toContain('data-tool-renderer="plan"');
    expect(html).toContain('data-testid="tool-plan-body"');
    expect(html).toContain('data-testid="tool-plan-path"');
    expect(html).toContain('plans/ui-contract.md');
    expect(html).toContain('approved');
    expect(html).toContain('<pre class="tool-plan-text"># UI contract');
    expect(html).toContain('Audit every renderer');
    expect(html).not.toContain('tool-plan-review');
    expect(html).not.toContain('Keep the fixed Dist geometry');
    expect(html).not.toContain('data-tool-renderer="generic"');
  });

  it('projects a completed AskUser result as the fixed-G2 sealed receipt without the unselected options', () => {
    const question: ToolStep = {
      id: 'question-tool',
      kind: 'other',
      tool: 'AskUserQuestion',
      status: 'completed',
      title: 'Question',
      arguments: {
        questions: [{
          question: 'Which UI authority?',
          options: [
            { label: 'Fixed G2 Dist' },
            { label: 'Legacy shell' },
          ],
          multi_select: false,
        }],
      },
      detail: '{}\n\n── result ──\n{"answers":{"Which UI authority?":"Fixed G2 Dist"}}',
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={question} open onToggle={() => undefined} t={t} />,
    );

    expect(html).toContain('data-tool-renderer="question"');
    expect(html).toContain('data-tool-shell="standalone"');
    expect(html).toContain('data-testid="question-receipt"');
    expect(html).toContain('class="ask-receipt"');
    expect(html).toContain('class="rc-answer"');
    expect(html).toContain('Fixed G2 Dist');
    expect(html).not.toContain('Legacy shell');
    expect(html).not.toContain('data-testid="tool-disclosure"');
    expect(html).not.toContain('data-tool-renderer="generic"');
  });

  it('adds one inline move action only to the matched foreground shell row', () => {
    const shell: ToolStep = {
      id: 'shell',
      kind: 'execute',
      tool: 'run_terminal_cmd',
      status: 'running',
      title: '运行测试',
      arguments: { command: 'pnpm test' },
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer
        step={shell}
        open={false}
        onToggle={() => undefined}
        t={t}
        onMoveToBackground={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="foreground-shell-move-action"');
    expect(html).toContain('移到后台');
    expect(html.match(/data-testid="foreground-shell-move-action"/g)).toHaveLength(1);
  });

  it('renders Skill loading and Todo updates as visible G2 activity rows', () => {
    const skill: ToolStep = {
      id: 'skill',
      kind: 'read',
      tool: 'read_skill',
      status: 'completed',
      title: 'Read skill',
      arguments: { key: 'systematic-debugging' },
      detail: '{"key":"systematic-debugging"}\n\n── result ──\n# Systematic debugging',
    };
    const todo: ToolStep = {
      id: 'todo',
      kind: 'other',
      tool: 'todo_write',
      status: 'running',
      title: 'Update todos',
      arguments: {
        todos: [
          { id: 'one', content: '梳理消息契约', status: 'completed' },
          { id: 'two', content: '收口工具 owner', status: 'in_progress' },
        ],
      },
    };
    const skillHtml = renderToStaticMarkup(
      <ToolStepRenderer step={skill} open onToggle={() => undefined} t={t} />,
    );
    const todoHtml = renderToStaticMarkup(
      <ToolStepRenderer step={todo} open onToggle={() => undefined} t={t} />,
    );

    expect(skillHtml).toContain('data-tool-family="skill"');
    expect(skillHtml).toContain('data-testid="skill-tool-body"');
    expect(skillHtml).toContain('systematic-debugging');
    expect(todoHtml).toContain('data-tool-family="todo"');
    expect(todoHtml).toContain('data-testid="todo-tool-body"');
    expect(todoHtml).toContain('1 / 2');
    expect(todoHtml).toContain('circle-check-filled');
    expect(todoHtml).not.toContain('g2-tool-todo-bar');
    expect(todoHtml).toContain('梳理消息契约');
    expect(todoHtml).toContain('收口工具 owner');
  });

  it('renders completed media with the fixed G2 standalone preview instead of a generic tool row', () => {
    const image: ToolStep = {
      id: 'generated-image',
      kind: 'other',
      tool: 'GenerateImage',
      status: 'completed',
      title: 'Generate image',
      arguments: { prompt: 'coral cloud' },
      detail: '{"prompt":"coral cloud"}\n\n── result ──\n'
        + '{"url":"data:image/png;base64,YWJj","mime_type":"image/png",'
        + '"dimensions":"1024×1024"}',
    };
    const html = renderToStaticMarkup(
      <ToolStepRenderer step={image} open={false} onToggle={() => undefined} t={t} />,
    );

    expect(html).toContain('data-tool-renderer="media"');
    expect(html).toContain('data-testid="media-tool-preview"');
    expect(html).toContain('data-testid="media-tool-image"');
    expect(html).toContain('src="data:image/png;base64,YWJj"');
    expect(html).toContain('image/png · 1024×1024');
    expect(html).not.toContain('data-testid="tool-disclosure"');
  });

  it('renders Goal and WaitFor from registry-owned G2 semantics', () => {
    const goal: ToolStep = {
      id: 'goal-create',
      kind: 'other',
      tool: 'CreateGoal',
      status: 'completed',
      title: 'Goal',
      arguments: {
        objective: '完成 UI 契约',
        completionCriterion: '真实 User Gate 通过',
      },
    };
    const waitFor: ToolStep = {
      id: 'wait-agent',
      kind: 'other',
      tool: 'WaitFor',
      status: 'completed',
      title: 'Wait',
      arguments: { task_id: 'agent-7' },
      detail: '{"task_id":"agent-7"}\n\n── result ──\n'
        + '{"status":"completed","task_id":"agent-7",'
        + '"finished_description":"UI audit done","waited_ms":3100}',
    };
    const goalHtml = renderToStaticMarkup(
      <ToolStepRenderer step={goal} open onToggle={() => undefined} t={t} />,
    );
    const waitHtml = renderToStaticMarkup(
      <ToolStepRenderer step={waitFor} open onToggle={() => undefined} t={t} />,
    );

    expect(goalHtml).toContain('data-testid="goal-tool-body"');
    expect(goalHtml).toContain('class="g2-tool-goal-block"');
    expect(goalHtml).toContain('完成 UI 契约');
    expect(goalHtml).toContain('真实 User Gate 通过');
    expect(waitHtml).toContain('data-testid="wait-for-glance"');
    expect(waitHtml).toContain('Status: completed');
    expect(waitHtml).toContain('Task: agent-7');
    expect(waitHtml).toContain('UI audit done');
    expect(waitHtml).toContain('3.1s');
  });

  it('keeps Verification standalone and routes Diff through the fixed G2 ToolDisclosure entry', () => {
    const verification = {
      id: 'verify-inline',
      kind: 'other',
      tool: 'submit_verification',
      status: 'completed',
      title: 'Verification',
      verificationReport: {
        title: 'Focused checks',
        conclusion: 'passed',
        steps: [{ id: 'test', name: 'pnpm test', status: 'passed' }],
      },
    } as unknown as ToolStep;
    const diff = {
      id: 'diff-inline',
      kind: 'other',
      tool: 'submit_diff_summary',
      status: 'completed',
      title: 'Diff',
      diffSummary: {
        title: 'Changed files',
        files: [{ path: 'src/App.tsx', status: 'M' }],
      },
    } as unknown as ToolStep;
    const verificationHtml = renderToStaticMarkup(
      <ToolStepRenderer step={verification} open onToggle={() => undefined} t={t} />,
    );
    const diffHtml = renderToStaticMarkup(
      <ToolStepRenderer
        step={diff}
        open
        onToggle={() => undefined}
        onOpenToolDiff={() => undefined}
        t={t}
      />,
    );

    expect(verificationHtml).toContain('data-testid="verification-report-card"');
    expect(verificationHtml).not.toContain('data-testid="tool-disclosure"');
    expect(diffHtml).toContain('data-tool-renderer="diff"');
    expect(diffHtml).toContain('data-tool-shell="line"');
    expect(diffHtml).toContain('data-testid="tool-disclosure"');
    expect(diffHtml).not.toContain('class="tool-row');
    expect(diffHtml).not.toContain('data-testid="diff-summary-card"');
  });
});
