import React, { useEffect, useMemo, useState } from 'react';
import type { SessionRecord } from '../services/runApi';
import { projectHandoffDetail } from '../services/handoffPresentation';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { G2StatusDot } from './ui/G2StatusDot';
import { PanelHeader } from './ui/PanelHeader';
import { YunbaoIcon } from './ui/YunbaoIcon';

interface HandoffDetailPanelProps {
  sessions: SessionRecord[];
  currentRunId: string;
  inspectedRunId: string;
  onInspect: (runId: string) => void;
  onSwitchSession: (runId: string) => void;
  onStartHandoff: (runId: string) => void;
  onFreeze: (runId: string, frozen: boolean) => void;
  onDetach: (runId: string) => void;
  onDelete: (runId: string) => void;
}

export const HandoffDetailPanel: React.FC<HandoffDetailPanelProps> = ({
  sessions,
  currentRunId,
  inspectedRunId,
  onInspect,
  onSwitchSession,
  onStartHandoff,
  onFreeze,
  onDetach,
  onDelete,
}) => {
  const projection = useMemo(() => projectHandoffDetail({
    sessions,
    currentRunId,
    inspectedRunId,
  }), [currentRunId, inspectedRunId, sessions]);
  const selected = projection.selected;
  const isRootSelected = selected?.relation === 'root';
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  useEffect(() => {
    setDetailsExpanded(false);
  }, [selected?.runId]);

  return (
    <section
      role="region"
      aria-label="任务交接关系"
      data-workspace-detail="handoff"
      data-surface-contract="handoff"
      data-handoff-surface="right-detail"
      className="g2-handoff-detail-panel"
    >
      <PanelHeader
        title="任务交接"
        subtitle={projection.headerSubtitle}
        closable={false}
        className="g2-handoff-header"
        data-text-role="heading"
      >
        <span className="g2-handoff-header-count" data-text-role="meta">
          {projection.countLabel}
        </span>
      </PanelHeader>

        <div className="g2-handoff-scroll">
          {projection.items.length === 0 ? (
            <div className="g2-handoff-empty">
              <span className="g2-handoff-empty-icon">
                <YunbaoIcon name="swap_horiz" role="metadata" />
              </span>
              <p data-text-role="control" className="g2-handoff-empty-title">尚未建立交接关系</p>
              <p data-text-role="meta" className="g2-handoff-empty-description">
                发起第一次交接后，关联会话会按任务走向显示在这里。
              </p>
            </div>
          ) : null}

          <div className="g2-subagent-grid g2-handoff-session-grid">
            {projection.items.map((item) => {
              return (
                <article
                  key={item.runId}
                  data-handoff-relation={item.relation}
                  data-current={item.current || undefined}
                  data-selected={item.selected ? 'true' : 'false'}
                  className={`g2-subagent-card is-openable${item.selected ? ' is-selected' : ''}${
                    item.frozen ? ' is-frozen' : ''
                  }`}
                >
                  <button
                    type="button"
                    className="g2-subagent-open"
                    aria-label={`查看第${item.segment}棒：${item.title}`}
                    aria-pressed={item.selected}
                    onClick={() => onInspect(item.runId)}
                  />
                  <div className="g2-subagent-content">
                    <div className="g2-subagent-top">
                      <span data-text-role="meta" className="g2-subagent-number">
                        {item.segmentIndex}
                      </span>
                      <span data-text-role="body" className="g2-subagent-name">
                        {item.title}
                      </span>
                    </div>
                    <p data-text-role="meta" className="g2-subagent-summary">
                      {item.summaryPreview}
                    </p>
                    <div data-text-role="meta" className="g2-subagent-foot">
                      <YunbaoIcon
                        name={item.relation === 'branch'
                          ? 'fork_right'
                          : item.relation === 'handoff'
                            ? 'account_tree'
                            : 'flag'}
                        role="metadata"
                        className="g2-subagent-kind-icon"
                      />
                      <span className="g2-handoff-relation">
                        {item.relationLabel}
                      </span>
                      <span className="g2-subagent-status">
                        <G2StatusDot status={item.status} />
                        {item.statusLabel}
                      </span>
                      {item.elapsedLabel ? (
                        <span className="g2-handoff-elapsed">{item.elapsedLabel}</span>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {selected ? (
            <Card className="g2-handoff-detail">
              <p data-text-role="meta" className="g2-handoff-detail-label">当前查看</p>
              <p data-text-role="body" className="g2-handoff-detail-title">
                {selected.title}
              </p>
              {selected.summaryFull ? (
                <>
                  <div
                    data-text-role="body"
                    className={`g2-handoff-detail-copy${detailsExpanded ? ' is-expanded' : ''}`}
                  >
                    {selected.summaryFull}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDetailsExpanded((expanded) => !expanded)}
                    data-text-role="control"
                    className="g2-handoff-expand"
                  >
                    {detailsExpanded ? '收起详情' : '展开完整详情'}
                    <YunbaoIcon
                      name="expand_more"
                      role="metadata"
                      className={`g2-handoff-expand-icon${detailsExpanded ? ' is-expanded' : ''}`}
                    />
                  </Button>
                </>
              ) : (
                <p data-text-role="meta" className="g2-handoff-detail-empty">
                  {isRootSelected ? '这是任务起点，可从这里发起新的交接。' : '该会话没有额外的交接摘要。'}
                </p>
              )}
            </Card>
          ) : null}
        </div>

        {selected ? (
          <footer className="g2-handoff-actions">
            {selected.runId !== currentRunId ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => onSwitchSession(selected.runId)}
                data-text-role="control"
              >
                <YunbaoIcon name="arrow_forward" role="metadata" />
                切换到此会话
              </Button>
            ) : null}
            <Button
              variant={selected.runId === currentRunId ? 'primary' : 'ghost'}
              size="sm"
              disabled={Boolean(selected.frozen)}
              onClick={() => {
                if (!selected.frozen) onStartHandoff(selected.runId);
              }}
              title={`从第${selected.segment ?? 1}棒发起交接`}
              data-text-role="control"
            >
              <YunbaoIcon name={selected.frozen ? 'lock' : 'add'} role="metadata" />
              {selected.frozen ? '恢复后可交接' : '发起交接'}
            </Button>
            <div className="g2-handoff-secondary-actions">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onFreeze(selected.runId, !selected.frozen)}
                data-text-role="control"
              >
                <YunbaoIcon name={selected.frozen ? 'play_arrow' : 'pause'} role="metadata" />
                {selected.frozen ? '恢复' : '冻结'}
              </Button>
              {!isRootSelected ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onDetach(selected.runId)}
                    data-text-role="control"
                  >
                    <YunbaoIcon name="call_split" role="metadata" />
                    拆分
                  </Button>
                  <Button
                    variant="danger-soft"
                    size="sm"
                    onClick={() => onDelete(selected.runId)}
                    data-text-role="control"
                  >
                    <YunbaoIcon name="delete" role="metadata" />
                    删除
                  </Button>
                </>
              ) : null}
            </div>
          </footer>
        ) : (
          <footer className="g2-handoff-actions">
            <Button
              variant="primary"
              size="sm"
              onClick={() => onStartHandoff(currentRunId)}
              title="从第一棒发起交接"
              data-text-role="control"
            >
              <YunbaoIcon name="add" role="metadata" />
              发起交接
            </Button>
          </footer>
        )}
    </section>
  );
};
