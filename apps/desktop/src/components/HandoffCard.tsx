import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TaskNoteMaterial } from '../types';
import { taskNoteMaterialLabel } from '../services/taskNoteMaterial';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { G2Select } from './ui/G2Select';
import { G2Spinner } from './ui/G2Spinner';
import { SegmentedControl } from './ui/SegmentedControl';
import { Textarea } from './ui/Textarea';
import { generateHandoffSummary } from '../services/runApi';
import type { HandoffSection } from '../services/handoffSections';
import {
  handoffEditorSections,
  manualHandoffPackage,
  serializeHandoffDraft,
  serializeHandoffSummarySections,
} from '../services/handoffPresentation';

/**
 * 云宝定制（#65 handoff H1/H2，#69 分节心智升级）：任务交接卡——会话级整任务交接
 * （与消息分享/@接续三分）。打开即生成交接视角摘要（六节：任务目标/计划/进度/工程
 * 上下文/结论/注意），用户可逐节编辑修剪，选 agent 后交接到新窗口（新段落链，摘要随
 * 首条注入）。原地压缩=H3。
 *
 * #69 保留 Clutch 交接摘要的分节语义（parseHandoffSections），但交接卡要
 * 可编辑——每节一个平面编辑区（标题小标 + textarea body）。有原包时只改六节正文，
 * 来源与固定选材沿原包传给 onHandoff；旧文本与原地压缩保留【标题】协议。
 * 空态给"手动写交接"入口（空六节卡自填，非 error 挡死）。
 *
 * Presentation is owned by the fixed G2 Dialog / Textarea /
 * Select / SegmentedControl / Button primitives; Clutch only supplies the
 * handoff semantics and payload.
 */

/** 后端六节固定标题（handoff_core.SECTION_TITLES）——空态手动写交接时填六空节。 */
const SIX_SECTION_TITLES = [
  '任务目标与要求',
  '任务计划',
  '进度（已完成/进行中）',
  '工程上下文（文件/命令/约定/环境）',
  '关键结论与约定',
  '注意事项与坑',
] as const;

const HANDOFF_MODE_OPTIONS = [
  { id: 'new_window', label: '交接到新窗口' },
  { id: 'compact', label: '原地压缩继续' },
] as const;

const HANDOFF_MODE_DESCRIPTION = {
  new_window: '当前这棒标记已交接，摘要带到新一棒并列查看。',
  compact: '不开新窗：历史替换为摘要和最近几条；完整对话仍可在历史·云图回看。',
} as const;

/** Keep backend bracket anchors authoritative so a user's Markdown headings
 * inside a section remain body content instead of becoming extra cards. */
function HandoffSectionEditor({
  value,
  manualMode,
  onChange,
}: {
  value: string;
  manualMode: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Textarea
      value={value}
      onChange={(event) => onChange(event.target.value)}
      rows={Math.min(8, Math.max(3, value.split('\n').length))}
      spellCheck={false}
      placeholder={manualMode ? '在此填写这一节的内容…' : '（空节）'}
      data-text-role="body"
      className="g2-handoff-section-editor"
    />
  );
}

function HandoffSummarySection({
  section,
  manualMode,
  onChange,
}: {
  section: HandoffSection;
  manualMode: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <section className="g2-handoff-summary-section" role="group" aria-label={section.title}>
      <div data-text-role="meta" className="g2-handoff-summary-label">
        {section.title}
      </div>
      <HandoffSectionEditor
        value={section.body}
        manualMode={manualMode}
        onChange={onChange}
      />
    </section>
  );
}

export function HandoffCard({
  runId,
  agents,
  currentAgentId,
  modelId,
  material,
  sourceTitle,
  onClose,
  onHandoff,
}: {
  runId: string;
  agents: { id: string; name: string; logo?: string; agentType?: string }[];
  currentAgentId: string;
  modelId?: string;
  material?: TaskNoteMaterial;
  sourceTitle?: string;
  onClose: () => void;
  onHandoff: (summary: string, agentId: string, mode: 'new_window' | 'compact') => void | Promise<void>;
}) {
  const [sections, setSections] = useState<HandoffSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [manualMode, setManualMode] = useState(false); // 空态手动写交接
  const [agentId, setAgentId] = useState(currentAgentId);
  const [submitting, setSubmitting] = useState(false);
  const [mode, setMode] = useState<'new_window' | 'compact'>('new_window');
  const [packageJson, setPackageJson] = useState<string>();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const alive = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const close = useCallback(() => {
    if (!submittingRef.current) onCloseRef.current();
  }, []);

  useEffect(() => {
    let cancelled = false;
    alive.current = true;
    const controller = new AbortController();
    setSections([]);
    setPackageJson(undefined);
    setError(null);
    setSubmitError(null);
    setLoading(true);
    setManualMode(false);
    (async () => {
      try {
        if (!modelId) throw new Error('当前任务没有可用模型，请手动写交接；不会使用隐藏的默认模型。');
        const result = await generateHandoffSummary(runId, { modelId, material, signal: controller.signal });
        if (cancelled) return;
        const nextSections = handoffEditorSections(result.summary, result.package);
        setPackageJson(result.package);
        setSections(nextSections);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
      alive.current = false;
      controller.abort();
    };
  }, [runId, modelId, material]);

  /** 进入手动写交接：六空节卡，用户自填。 */
  const startManual = () => {
    setManualMode(true);
    setError(null);
    const raw = material ? manualHandoffPackage(runId, material) : undefined;
    setPackageJson(raw);
    setSections(raw ? handoffEditorSections('', raw) : SIX_SECTION_TITLES.map((title) => ({ title, body: '' })));
  };

  const updateSectionBody = (idx: number, body: string) => {
    setSections((prev) => prev.map((s, i) => (i === idx ? { ...s, body } : s)));
  };

  const reassembled = useMemo(() => serializeHandoffSummarySections(sections), [sections]);
  const hasContent = reassembled.trim().length > 0;

  const start = async () => {
    if (!hasContent || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onHandoff(mode === 'compact' ? reassembled.trim() : serializeHandoffDraft(sections, packageJson), agentId, mode);
    } catch (err) {
      if (alive.current) setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      submittingRef.current = false;
      if (alive.current) setSubmitting(false);
    }
  };

  return (
    <Dialog
      title="任务交接"
      description={sourceTitle ? `交接任务：${sourceTitle} · ${runId}` : '把任务连同上下文交给下一棒继续'}
      closeLabel="关闭任务交接"
      closeDisabled={submitting}
      onClose={close}
      size="lg"
      height="fixed"
      panelClassName="g2-handoff-dialog"
      bodyClassName="g2-handoff-dialog__body"
      purpose="handoff"
      footer={(
        <>
          <Button variant="ghost" disabled={submitting} onClick={close}>{material ? '返回选材' : '取消'}</Button>
          <Button
            variant="inverted"
            onClick={() => void start()}
            disabled={loading || !hasContent || submitting}
            loading={submitting}
          >
            开始交接
          </Button>
        </>
      )}
    >
      <div
        data-surface-contract="handoff"
        data-handoff-surface="dialog"
        className="g2-handoff-dialog__scroll"
        inert={submitting}
      >
          {material ? <p data-text-role="meta" className="g2-handoff-mode-hint">固定引用：{taskNoteMaterialLabel(material)}。原正文与来源随交接保留；只编辑下方摘要，不将记录当作执行或验收证明。</p> : null}
          {submitError ? <p role="alert" className="task-record-error">{submitError}</p> : null}
          <section className="g2-handoff-field is-summary">
            <div data-text-role="meta" className="g2-handoff-field__label">
              交接摘要 · 可逐节编辑修剪
            </div>
            {loading ? (
              <div className="g2-handoff-summary-state is-loading" role="status">
                <G2Spinner size="md" label="正在整理任务上下文" />
                <span data-text-role="control" className="g2-handoff-summary-state__copy">
                  正在整理任务上下文…
                </span>
              </div>
            ) : error && !manualMode ? (
              <div className="g2-handoff-summary-state is-error" role="alert">
                <p data-text-role="control" className="g2-handoff-summary-state__copy">{error}</p>
                <Button
                  variant="secondary"
                  onClick={startManual}
                  className="g2-handoff-summary-manual"
                >
                  手动写交接 →
                </Button>
              </div>
            ) : sections.length > 0 ? (
              <div className="g2-handoff-summary-list">
                {sections.map((section, idx) => (
                  <HandoffSummarySection
                    key={`${section.title}-${idx}`}
                    section={section}
                    manualMode={manualMode}
                    onChange={(value) => updateSectionBody(idx, value)}
                  />
                ))}
              </div>
            ) : (
              <div className="g2-handoff-summary-state is-empty" role="status">
                <p data-text-role="control" className="g2-handoff-summary-state__copy">
                  没有可交接的内容——对话太短或摘要为空
                </p>
                <Button
                  variant="secondary"
                  onClick={startManual}
                  className="g2-handoff-summary-manual"
                >
                  手动写交接 →
                </Button>
              </div>
            )}
          </section>

          <section className="g2-handoff-field">
            <div data-text-role="meta" className="g2-handoff-field__label">
              交接给
            </div>
            <G2Select
              value={agentId}
              ariaLabel="选择交接智能体"
              options={agents.map((agent) => ({
                value: agent.id,
                label: `${agent.name}${agent.id === currentAgentId ? '（当前）' : ''}`,
              }))}
              onChange={(value) => setAgentId(String(value))}
            />
          </section>

          <section className="g2-handoff-field">
            <div data-text-role="meta" className="g2-handoff-field__label">
              方式
            </div>
            <SegmentedControl<'new_window' | 'compact'>
              value={mode}
              options={material ? HANDOFF_MODE_OPTIONS.filter(option => option.id === 'new_window') : HANDOFF_MODE_OPTIONS}
              ariaLabel="交接方式"
              onChange={setMode}
            />
            <p data-text-role="meta" className="g2-handoff-mode-hint">
              {HANDOFF_MODE_DESCRIPTION[mode]}
            </p>
          </section>
      </div>
    </Dialog>
  );
}
