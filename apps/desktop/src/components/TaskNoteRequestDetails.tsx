import { useMemo, useState, type CSSProperties } from 'react';
import type { ModelInputComposition, ModelRequestMeasurement, ModelRequestMeasurements } from '@yunbao/workstation-shared-types';
import { Button } from './ui/Button';

const statuses = { completed: '已返回', failed: '失败', cancelled: '已取消' };
const failurePhases = { connect: '连接', response_headers: '响应头', stream_read: '流读取',
  json_read: 'JSON 读取', parse: '解析', cancel: '取消', unknown: '未知' };
const retryReasons = {
  stream_http_fallback: '流式请求收到可重试 HTTP 状态，改用 JSON',
  stream_transport_fallback: '流式响应前传输失败，改用 JSON',
  retryable_http_status: '收到可重试 HTTP 状态',
  pre_response_transport: '响应前传输失败',
  readonly_stream_interrupted: '回复中断后重新请求',
  readonly_empty_response: '未收到正文，已重新请求',
};

const inputLabels = { system: '系统消息', user: '用户消息', assistant: '助手消息', tool: '工具结果',
  tool_calls: '工具调用参数', tool_definitions: '工具定义', other: '其他消息' };

const sourceLabels = { message: '消息正文', attachment: '附件正文', task_record: '任务记录选材／经验', tool_result: '工具结果', prompt_layer: '系统提示层', compaction: '压缩摘要' };
const promptLayerLabels: Record<string, string> = {
  system: '身份与运行规则', env: '环境', long_term_memory: '用户长期记忆', explicit_preferences: '显式偏好',
  notes: '笔记上下文', protocol: 'Agent 协议', output_contract: '交付约定', rules: '项目规则',
  project_memory: '项目记忆', task_state: '任务状态', mode: '权限模式', deliverable: '交付提醒',
  conversation_style: '对话风格', tools: '工具约束', skills: 'Skill 目录／提示', mcp_resources: '固定资源', suffix: '附加提示',
};
const sourceLabel = (source: Pick<InputSource, 'kind' | 'id'>) => source.kind === 'prompt_layer'
  ? `${sourceLabels[source.kind]} · ${promptLayerLabels[source.id] ?? source.id}` : sourceLabels[source.kind];

type InputSource = NonNullable<ModelInputComposition['sources']>['items'][number];
type SourceSize = { count: number; characters: number };
type SourceChange = Pick<InputSource, 'kind' | 'id'> & {
  change: 'added' | 'removed' | 'changed'; before: SourceSize; after: SourceSize;
};
type SourceComparison = { state: 'unavailable'; reason: 'first' | 'missing' | 'truncated' | 'purpose' | 'order' } | {
  state: 'compared'; changes: SourceChange[]; beforeCharacters: number; afterCharacters: number;
  untrackedBefore: number; untrackedAfter: number; missingRequests: number; modelChanged: boolean;
};

/** Compare explicit assembly identities, not message positions or inferred content. */
export function compareInputSources(previous: ModelRequestMeasurement | undefined, current: ModelRequestMeasurement): SourceComparison {
  if (!previous) return { state: 'unavailable', reason: 'first' };
  if (previous.id === current.id || previous.sequence >= current.sequence) return { state: 'unavailable', reason: 'order' };
  if (previous.purpose !== current.purpose) return { state: 'unavailable', reason: 'purpose' };
  const before = previous.inputComposition?.sources;
  const after = current.inputComposition?.sources;
  if (!before || !after) return { state: 'unavailable', reason: 'missing' };
  if (before.omitted || after.omitted) return { state: 'unavailable', reason: 'truncated' };
  const aggregate = (items: InputSource[]) => {
    const sizes = new Map<string, Pick<InputSource, 'kind' | 'id'> & SourceSize>();
    for (const item of items) {
      const key = JSON.stringify([item.kind, item.id]);
      const size = sizes.get(key);
      sizes.set(key, { kind: item.kind, id: item.id, count: (size?.count ?? 0) + 1, characters: (size?.characters ?? 0) + item.characters });
    }
    return sizes;
  };
  const beforeSizes = aggregate(before.items);
  const afterSizes = aggregate(after.items);
  const changes: SourceChange[] = [];
  for (const key of new Set([...beforeSizes.keys(), ...afterSizes.keys()])) {
    const left = beforeSizes.get(key);
    const right = afterSizes.get(key);
    if (left?.count === right?.count && left?.characters === right?.characters) continue;
    const identity = right ?? left!;
    changes.push({ kind: identity.kind, id: identity.id, change: !left ? 'added' : !right ? 'removed' : 'changed',
      before: { count: left?.count ?? 0, characters: left?.characters ?? 0 },
      after: { count: right?.count ?? 0, characters: right?.characters ?? 0 } });
  }
  return { state: 'compared', changes,
    beforeCharacters: before.items.reduce((sum, item) => sum + item.characters, 0),
    afterCharacters: after.items.reduce((sum, item) => sum + item.characters, 0),
    untrackedBefore: before.unattributedMessages, untrackedAfter: after.unattributedMessages,
    missingRequests: current.sequence - previous.sequence - 1,
    modelChanged: previous.provider !== current.provider || previous.model !== current.model };
}

const unavailableComparison = {
  first: '没有前一项已保留请求，无法比较来源变化。', missing: '前后请求未完整保留来源清单，无法比较。',
  truncated: '来源清单有容量截断，不能把未保留项算作移除。', purpose: '前后请求用途不同，不比较来源变化。',
  order: '请求身份或顺序不适合比较，未推断来源变化。',
};
const changeLabels = { added: '新增', removed: '移除', changed: '次数／规模变化' };

function InputSourceChanges({ previous, current }: { previous?: ModelRequestMeasurement; current: ModelRequestMeasurement }) {
  const comparison = useMemo(() => compareInputSources(previous, current), [previous, current]);
  const [visited, setVisited] = useState(false);
  const [limit, setLimit] = useState(20);
  if (comparison.state === 'unavailable') return <p className="task-record-meta">{unavailableComparison[comparison.reason]}</p>;
  const maximum = Math.max(1, comparison.beforeCharacters, comparison.afterCharacters);
  return <details onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>与请求 {previous!.sequence} 比较 · 来源变化</summary>
    {visited ? <div role="group" aria-label="已知来源变化" className="task-input-composition">
      <p>{(['added', 'removed', 'changed'] as const).map(kind => `${changeLabels[kind]} ${comparison.changes.filter(item => item.change === kind).length}`).join(' · ')}</p>
      <dl>{[[`请求 ${previous!.sequence}`, comparison.beforeCharacters], [`请求 ${current.sequence}`, comparison.afterCharacters]].map(([label, characters]) => <div key={label}>
        <dt>{label}</dt><dd>已知来源 {Number(characters).toLocaleString()} 字符</dd>
        <div className="task-input-bar" aria-hidden="true"><span style={{ '--input-ratio': Number(characters) / maximum } as CSSProperties} /></div>
      </div>)}</dl>
      <p className="task-record-meta">无来源标识的消息 {comparison.untrackedBefore} → {comparison.untrackedAfter}。</p>
      {comparison.missingRequests ? <p className="task-record-meta">两项之间缺少 {comparison.missingRequests} 个请求，仅比较端点，无法定位中途变化。</p> : null}
      {comparison.modelChanged ? <p className="task-record-meta">模型或供应商已变化，字符规模不代表相同 token 或费用。</p> : null}
      {!comparison.changes.length ? <p className="task-record-meta">已知来源的标识、纳入次数及字符规模未变化；未比较角色或正文。</p> : null}
      <ol>{comparison.changes.slice(0, limit).map(item => <li key={JSON.stringify([item.kind, item.id])} data-input-change={item.change}>
        <p><strong>{changeLabels[item.change]} · {sourceLabel(item)}</strong></p>
        <p className="task-record-meta">{item.id}</p>
        <p>{item.before.count} → {item.after.count} 次纳入 · {item.before.characters.toLocaleString()} → {item.after.characters.toLocaleString()} 字符</p>
      </li>)}</ol>
      {comparison.changes.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 项变化</Button> : null}
      <p className="task-record-meta">只比较明确组装的来源；位置变化不算新增。系统提示比较父层规模，层内文件变化需展开核对。次数不是工具调用数；字符不含包装及未标识内容，不是完整输入或实际 token 分配，也不能判断材料价值、变化原因或是否送达厂商。</p>
    </div> : null}
  </details>;
}

function InputComponents({ components }: { components: NonNullable<InputSource['components']> }) {
  const [visited, setVisited] = useState(false);
  const [limit, setLimit] = useState(20);
  const labels = { rule_file: '规则文件', skill_catalog: 'Skill 目录项', skill_body: 'Skill 正文' };
  return <details onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>层内来源 · {components.items.length}</summary>
    {visited ? <>
      <p className="task-record-meta">已计入所属提示层，不重复累加。容量省略 {components.omitted} 项；缺失的旧明细不从当前文件补齐。</p>
      <ol>{components.items.slice(0, limit).map((item, index) => <li key={`${item.kind}:${item.id}:${index}`} data-input-component={item.kind}>
        <p>{labels[item.kind]} · {item.characters.toLocaleString()} 字符{item.truncated ? ' · 正文已截取' : ''}</p>
        <p className="task-record-meta">{item.id}</p>
      </li>)}</ol>
      {components.items.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 个层内来源</Button> : null}
      <p className="task-record-meta">规则／正文字符为实际纳入片段，目录项含名称与描述。纳入不等于遵循；这里不提供当前文件作为历史原文。</p>
    </> : null}
  </details>;
}

function InputSources({ sources }: { sources: ModelInputComposition['sources'] }) {
  const [visited, setVisited] = useState(false);
  const [limit, setLimit] = useState(20);
  if (!sources) return <p className="task-record-meta">此请求未保留材料来源，不能从消息类别反推。</p>;
  return <details onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>明确加入的来源 · {sources.items.length}</summary>
    {visited ? <>
      <p className="task-record-meta">无来源标识的消息 {sources.unattributedMessages} · 容量省略 {sources.omitted} 项。</p>
      <ol>{sources.items.slice(0, limit).map((source, index) => <li key={`${source.messageIndex}:${source.kind}:${source.id}:${index}`} data-input-source={source.kind}>
        <p><strong>{sourceLabel(source)}</strong> · {source.characters.toLocaleString()} 字符</p>
        <p className="task-record-meta">请求位置 {source.messageIndex + 1} · {source.id}</p>
        {source.role ? <>
          <p className="task-record-meta">角色 ID {source.role.expertId} · 执行配置 ID {source.role.executionAgentId}</p>
          <p className="task-record-meta">{source.role.definitionUpdatedAt ? `定义更新时间 ${source.role.definitionUpdatedAt}` : '定义更新时间未保留'}</p>
        </> : source.kind === 'prompt_layer' && source.id === 'protocol'
          ? <p className="task-record-meta">此请求未保留角色信息，不从当前专家库补齐。</p> : null}
        {source.components ? <InputComponents components={source.components} /> : null}
      </li>)}</ol>
      {sources.items.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 个来源</Button> : null}
      <p className="task-record-meta">仅实际组装时保留的来源。字符数不含材料包装、分隔符和协议开销，不是 token 分摊；有来源也不表示该消息已完整细分，不能据此判断材料是否有效。</p>
      {sources.items.some(item => item.kind === 'prompt_layer') ? <p className="task-record-meta">系统提示按实际组装层计量，不展示隐藏正文；层内来源仅显示当次保留的明细，旧请求可能未采集。角色纳入不等于模型已遵循。Skill 目录／提示已加入不等于正文已读取或正确遵循，按需读取仍看工具证据。</p> : null}
    </> : null}
  </details>;
}

function InputComposition({ composition }: { composition?: ModelInputComposition }) {
  if (!composition) return <p className="task-record-meta">此请求未保留输入组成，不能从总 token 反推。</p>;
  const maximum = Math.max(1, ...composition.parts.map(part => part.estimatedTokens));
  return <div role="group" aria-label="输入组成 · 文字估算" className="task-input-composition">
    <p><strong>输入组成</strong> · 文字估算</p>
    <dl>{composition.parts.map(part => <div key={part.kind}>
      <dt>{inputLabels[part.kind]}</dt>
      <dd>{part.items} 项 · {part.characters.toLocaleString()} 字符 · 估算 {part.estimatedTokens.toLocaleString()} token</dd>
      <div className="task-input-bar" aria-hidden="true"><span style={{ '--input-ratio': part.estimatedTokens / maximum } as CSSProperties} /></div>
    </div>)}</dl>
    {!composition.parts.length ? <p className="task-record-meta">未计入可估算文字。</p> : null}
    <p className="task-record-meta">{composition.unmeasuredBlocks ? `非文本块 ${composition.unmeasuredBlocks} 项未计量。` : '未发现非文本块。'}条长仅比较文字估算，不是厂商用量分配。</p>
    <InputSources sources={composition.sources} />
    <details><summary>估算口径与缺口</summary>
      <p className="task-record-meta">发送前统一消息分类；中文字符约 1 token，其他字符约 0.25 token，逐项取整。不含协议结构开销及多模态用量；工具调用参数和工具定义按 JSON 文本估算。来源清单只补充已记录的组装出处；层内明细不另计规模，未标识材料仍有缺口，输入较大不等于浪费。</p>
    </details>
  </div>;
}

function RequestDetail({ request, previous }: { request: ModelRequestMeasurement; previous?: ModelRequestMeasurement }) {
  const [open, setOpen] = useState(false);
  return <details data-model-request={request.id} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>请求 {request.sequence} · {request.model} · {statuses[request.status]} · {request.attempts.length} 次传输</summary>
    {open ? <>
      <p className="task-record-meta">{request.provider} · 用途 {request.purpose} · 请求 ID {request.id}</p>
      <InputComposition composition={request.inputComposition} />
      <InputSourceChanges previous={previous} current={request} />
      <ol>{request.attempts.map(attempt => <li key={attempt.number} data-model-attempt={attempt.number}>
        <p>传输 {attempt.number} · {attempt.transport} · {statuses[attempt.status]}{attempt.httpStatus !== undefined ? ` · HTTP ${attempt.httpStatus}` : ''}</p>
        <p className="task-record-meta">{attempt.startedAt} · 调用耗时 {Number(attempt.elapsedMs.toFixed(3))} ms</p>
        {attempt.errorType ? <p className="task-record-meta">错误类别：{attempt.errorType}</p> : null}
        {attempt.providerError ? <p className="task-record-meta">
          接口错误 · {{ stream: '流式响应', json: 'JSON 响应', http: 'HTTP 拒绝' }[attempt.providerError.source]}
          {attempt.providerError.code ? ` · 代码 ${attempt.providerError.code}` : ''}
          {attempt.providerError.type ? ` · 类型 ${attempt.providerError.type}` : ''}
          {attempt.providerError.reportedStatus !== undefined ? ` · 接口报告状态 ${attempt.providerError.reportedStatus}` : ''}
          {!attempt.providerError.code && !attempt.providerError.type ? ' · 未提供可保留的错误代码和类型' : ''}
        </p> : null}
        {attempt.providerError && attempt.providerResponseHeaders ? Object.entries(attempt.providerResponseHeaders).map(([name, value]) =>
          <p key={name} className="task-record-meta">响应标识 {name}：{value}</p>) : null}
        {attempt.providerError && attempt.providerResponseIds?.length ? <p className="task-record-meta">响应 ID：{attempt.providerResponseIds.join(' · ')}</p> : null}
        {attempt.failurePhase ? <p className="task-record-meta">失败阶段：{failurePhases[attempt.failurePhase]}</p> : null}
        {attempt.retryReason ? <p className="task-record-meta">重试原因：{retryReasons[attempt.retryReason]}。这是重试决定，实际是否发出以下一条传输记录为准。</p> : null}
        {attempt.usage === null ? <p className="task-record-meta">用量未返回，不能按 0 计算。</p> : <>
          <p>输入 {attempt.usage.inputTokens ?? '未知'} · 输出 {attempt.usage.outputTokens ?? '未知'} token</p>
          {attempt.usage.format === 'openai_images' ? <>
            <p className="task-record-meta">图像生成口径 · 输入子项：文字 {attempt.usage.inputTextTokens ?? '未知'} · 图片 {attempt.usage.inputImageTokens ?? '未知'}</p>
            <p className="task-record-meta">输出子项：文字 {attempt.usage.outputTextTokens ?? '未知'} · 图片 {attempt.usage.outputImageTokens ?? '未知'}；子项已包含在对应总量中，不重复相加。</p>
          </> : <p className="task-record-meta">{attempt.usage.format} 口径 · 缓存读取 {attempt.usage.cacheReadTokens ?? '未知'} · 缓存写入 {attempt.usage.cacheWriteTokens ?? '未知'} · 推理 {attempt.usage.reasoningTokens ?? '未知'}</p>}
        </>}
      </li>)}</ol>
    </> : null}
  </details>;
}

type CliTurn = NonNullable<ModelRequestMeasurements['cliTurns']>[number];

function CliInputMessages({ messages }: { messages: NonNullable<CliTurn['inputMessages']> }) {
  const [visited, setVisited] = useState(false);
  const [limit, setLimit] = useState(20);
  const maximum = Math.max(1, ...messages.items.map(item => item.usage?.inputTokens ?? 0));
  return <details onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>主循环输入 · 已保留 {messages.items.length} 条消息</summary>
    {visited ? <div className="task-input-composition" role="group" aria-label="CLI 逐消息输入">
      <p className="task-record-meta">按首次收到顺序、同一消息 ID 去重。蓝条只比较本回合已知输入 token，缓存已包含；不是耗时、材料价值或当前上下文占用。</p>
      <p className="task-record-meta">容量省略 {messages.omittedReports} 次报告（可能重复）；不包含子代理。逐消息输出是占位值，不展示、不累加到回合汇总。</p>
      <dl>{messages.items.slice(0, limit).map((item, index) => <div key={item.messageId} data-cli-input-message={item.messageId}>
        <dt>{index + 1} · {item.model ?? '模型未保留'}</dt>
        <dd>输入 {item.usage?.inputTokens ?? '未知'} token</dd>
        {item.usage?.inputTokens !== undefined ? <div className="task-input-bar" aria-hidden="true"><span style={{ '--input-ratio': item.usage.inputTokens / maximum } as CSSProperties} /></div> : null}
        <p className="task-record-meta">消息 {item.messageId} · <span className="task-input-cache">缓存读取 {item.usage?.cacheReadTokens ?? '未知'}</span> · <span className="task-input-cache">缓存写入 {item.usage?.cacheWriteTokens ?? '未知'}</span></p>
      </div>)}</dl>
      {limit < messages.items.length ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 条输入消息</Button> : null}
    </div> : null}
  </details>;
}

/** A read-only view of the original measurements; no sampling or token totals. */
function CliModelUsage({ snapshot }: { snapshot: NonNullable<CliTurn['modelUsage']> }) {
  const [visited, setVisited] = useState(false);
  const [limit, setLimit] = useState(20);
  const maximum = Math.max(1, ...snapshot.items.map(item => item.usage?.inputTokens ?? 0));
  return <details onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>按模型用量 · 已保留 {snapshot.items.length} 个模型</summary>
    {visited ? <div className="task-input-composition" role="group" aria-label="CLI 按模型用量">
      <p className="task-record-meta">最近可信的调用累计快照，包含子代理，不与主循环用量相加。蓝条比较已知输入，缓存已包含；不是当前上下文、模型价值或费用。</p>
      <p className="task-record-meta">容量省略 {snapshot.omittedModels} 个模型；缺结束报告或发生崩溃时，此快照不代表最终完整用量。无法按模型推断具体子代理归属。</p>
      <dl>{snapshot.items.slice(0, limit).map(item => <div key={item.model} data-cli-model={item.model}>
        <dt>{item.model}</dt>
        <dd>输入 {item.usage?.inputTokens ?? '未知'} · 输出 {item.usage?.outputTokens ?? '未知'} token</dd>
        {item.usage?.inputTokens !== undefined ? <div className="task-input-bar" aria-hidden="true"><span style={{ '--input-ratio': item.usage.inputTokens / maximum } as CSSProperties} /></div> : null}
        <p className="task-record-meta"><span className="task-input-cache">缓存读取 {item.usage?.cacheReadTokens ?? '未知'}</span> · <span className="task-input-cache">缓存写入 {item.usage?.cacheWriteTokens ?? '未知'}</span></p>
      </div>)}</dl>
      {limit < snapshot.items.length ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 个模型</Button> : null}
    </div> : null}
  </details>;
}

function CliTurnDetail({ turn }: { turn: NonNullable<ModelRequestMeasurements['cliTurns']>[number] }) {
  const [visited, setVisited] = useState(false);
  return <details data-cli-turn={turn.id} onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>{turn.engine === 'codex' ? 'Codex' : 'Claude Code'} · {{ not_reported: '未收到结束报告', reported_completed: 'CLI 报告完成', reported_failed: 'CLI 报告失败' }[turn.outcome]}</summary>
    {visited ? <>
      <p className="task-record-meta">Shell 回合 {turn.id}；CLI 完成不代表任务已验收。</p>
      {turn.usage ? <>
        <p>输入 {turn.usage.inputTokens ?? '未知'} · 输出 {turn.usage.outputTokens ?? '未知'} token</p>
        <p className="task-record-meta">缓存读取 {turn.usage.cacheReadTokens ?? '未知'} · 缓存写入 {turn.usage.cacheWriteTokens ?? '未知'} · 推理 {turn.usage.reasoningTokens ?? '未知'}；均为子项，不重复相加。</p>
      </> : <p className="task-record-meta">没有可信回合用量，不能按零消耗计算，也不能据此判断已停止。</p>}
      {turn.limitation ? <p className="task-record-meta">{turn.limitation === 'crash_usage_unreliable' ? '进程崩溃报告的用量可能被清零，未作为真实零值保存。' : '此用量不含触发预算上限的最后响应，不能当作完整回合总量。'}</p> : null}
      {turn.engine === 'claude' ? turn.inputMessages
        ? <CliInputMessages messages={turn.inputMessages} />
        : <p className="task-record-meta">此回合未保留逐消息输入，不能从回合汇总还原。</p> : null}
      {turn.engine === 'claude' ? turn.modelUsage
        ? <CliModelUsage snapshot={turn.modelUsage} />
        : <p className="task-record-meta">未保留包含子代理的按模型用量，不能从主循环汇总还原。</p> : null}
    </> : null}
  </details>;
}

export function TaskNoteRequestDetails({ measured }: { measured: ModelRequestMeasurements }) {
  const [limit, setLimit] = useState(20);
  const [cliLimit, setCliLimit] = useState(20);
  return <div role="group" aria-label="已保存模型请求" className="task-record-requests">
    {measured.requests.length || measured.omitted || measured.incomplete || !measured.cliTurns?.length ? <>
    <p><strong>模型请求 · 已保留 {measured.requests.length} 项</strong></p>
    <p className="task-record-meta">容量省略 {measured.omitted} 项 · 未返回 {measured.incomplete} 项；未返回不等于零消耗或已停止。</p>
    <p className="task-record-meta">仅已保存的调用，非完整任务用量或费用。缓存是输入子项、推理是输出子项，不重复相加。调用耗时不含重试等待，不是整段任务耗时。</p>
    {measured.requests.slice(0, limit).map((request, index) => <RequestDetail key={request.id} request={request} previous={measured.requests[index - 1]} />)}
    {measured.requests.length > limit ? <Button variant="ghost" size="sm" onClick={() => setLimit(value => value + 20)}>再显示 20 个请求</Button> : null}
    </> : null}
    {measured.cliTurns?.length || measured.cliOmitted ? <>
      <p><strong>CLI 回合用量 · 已保留 {measured.cliTurns?.length ?? 0} 项</strong></p>
      <p className="task-record-meta">CLI 报告的回合汇总，不是单次请求、当前上下文占用或全任务账单。内部请求次数、重试、耗时及输入组成未提供；容量省略 {measured.cliOmitted ?? 0} 项。</p>
      {measured.cliTurns?.slice(0, cliLimit).map(turn => <CliTurnDetail key={turn.id} turn={turn} />)}
      {(measured.cliTurns?.length ?? 0) > cliLimit ? <Button variant="ghost" size="sm" onClick={() => setCliLimit(value => value + 20)}>再显示 20 个 CLI 回合</Button> : null}
    </> : null}
  </div>;
}
