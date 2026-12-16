import React, { useEffect, useState } from 'react';
import type { DispatchLogEntry } from '../../types';
import {
  isHandoffDispatchEntry,
  buildHandoffSendToBarTextFromEntry,
  isDispatchEntryTargetPending,
  findLaneForDispatchTarget,
} from '../../services/commandDispatchUtils';
import type { CommandActivitySnapshot } from '../../services/commandActivityRuntime';
import { yunbaoRuntimePort } from '../../services/yunbaoRuntimeComposition';
import { useLanguage } from '../LanguageContext';
import { formatDispatchTime } from '../../services/formatTime';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { Badge } from '../ui/Badge';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';

interface CommandActivityOverviewProps {
  entries: readonly DispatchLogEntry[];
  commandSnapshot: CommandActivitySnapshot;
  runtimeAvailable?: boolean;
  readOnly?: boolean;
  onOpenWorkspaceFile?: (path: string) => void;
}

export const CommandActivityOverview: React.FC<CommandActivityOverviewProps> = ({
  entries,
  commandSnapshot,
  runtimeAvailable = true,
  readOnly = false,
  onOpenWorkspaceFile,
}) => {
  const commandRuntime = yunbaoRuntimePort.commands;
  const { t } = useLanguage();
  const lanes = commandSnapshot.lanes;
  const pendingInject = commandSnapshot.pendingInject;
  const [, setPtyTick] = useState(0);

  useEffect(() => {
    if (readOnly || !runtimeAvailable) return undefined;
    const laneIds = new Set<string>();
    for (const entry of entries) {
      const lane = findLaneForDispatchTarget(lanes, entry.target, entry.lane_sessions);
      if (lane) laneIds.add(lane.lane_id);
    }
    const unsubs = [...laneIds].map((laneId) =>
      commandRuntime.onPtyStatusChangeForLane(laneId, () => {
        setPtyTick((n) => n + 1);
      }),
    );
    const globalUnsub = commandRuntime.onPtyStatusChange(() => {
      setPtyTick((n) => n + 1);
    });
    return () => {
      unsubs.forEach((unsub) => unsub());
      globalUnsub();
    };
  }, [entries, lanes, readOnly, runtimeAvailable]);

  if (entries.length === 0) {
    return (
      <p className="g2-overview-dispatch-empty" role="status">
        {t('No dispatch records yet')}
      </p>
    );
  }

  return (
    <>
      <ul data-testid="overview-dispatch-log" className="g2-overview-dispatch-list">
        {entries.map((entry) => {
          const showHandoff = isHandoffDispatchEntry(entry);
          // Image#198：只读（历史会话/归档）不显示「正在打开终端」——进程早已结束，
          // pending 判定基于的 lane/PTY 状态对历史会话无意义
          const targetPending = readOnly || !runtimeAvailable
            ? false
            : isDispatchEntryTargetPending(
                entry,
                lanes,
                pendingInject,
                (laneId) => commandRuntime.getLanePtyStatus(laneId),
              );
          let pendingStepText = t('Starting command session…');
          if (entry.step_status === 'generating_handoff') {
            pendingStepText = t('Generating handoff summary…');
          } else if (entry.step_status === 'injecting_goal') {
            pendingStepText = t('Injecting task goal…');
          } else if (pendingInject?.lane_id) {
            const targetLane = findLaneForDispatchTarget(
              lanes,
              entry.target,
              entry.lane_sessions,
            );
            if (targetLane?.lane_id === pendingInject.lane_id) {
              pendingStepText = t('Injecting task goal…');
            }
          }
          return (
            <li
              key={entry.id}
              className={`g2-overview-dispatch-row${targetPending ? ' is-pending' : ''}`}
            >
              <article className="g2-overview-dispatch-main">
                <div className="g2-overview-dispatch-summary">
                  <div className="g2-overview-dispatch-header">
                    <span className="g2-overview-dispatch-time">
                      {formatDispatchTime(entry.time)}
                    </span>
                    <div className="g2-overview-dispatch-badges">
                      {entry.step_status === 'cancelled' ? <Badge variant="neutral" size="sm">{t('Cancelled')}</Badge> : null}
                      {targetPending ? (
                        <Badge variant="info" size="sm">
                          <YunbaoIcon name="progress_activity" role="metadata" spin />
                          {pendingStepText}
                        </Badge>
                      ) : null}
                      <Badge variant="neutral" size="sm">
                        {entry.input_mode === 'graph' ? t('Graph') : t('Natural')}
                      </Badge>
                    </div>
                  </div>
                  <div className="g2-overview-dispatch-route">
                    <span className="g2-overview-dispatch-source">
                      {entry.sources_label}
                    </span>
                    <YunbaoIcon
                      name="arrow_forward"
                      role="metadata"
                      className="g2-overview-dispatch-route-icon"
                    />
                    <span
                      className={`g2-overview-dispatch-target${targetPending ? ' is-pending' : ''}`}
                    >
                      {entry.target}
                    </span>
                  </div>
                  <p className="g2-overview-dispatch-prompt">
                    {entry.prompt}
                  </p>
                </div>
                {entry.handoff_error ? (
                  <Banner variant="danger" className="g2-overview-dispatch-error">
                    {t('Handoff summary fallback used')}: {entry.handoff_error}
                  </Banner>
                ) : null}
                {showHandoff ? (
                  <div className="g2-overview-dispatch-handoff">
                    <p
                      className="g2-overview-dispatch-file"
                      title={entry.handoff_file || entry.handoff_path}
                    >
                      {entry.handoff_file || entry.handoff_path}
                    </p>
                    <div className="g2-overview-dispatch-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="g2-overview-dispatch-action"
                        onClick={() => onOpenWorkspaceFile?.(entry.handoff_path)}
                      >
                        <YunbaoIcon name="description" role="metadata" />
                        {t('Preview handoff')}
                      </Button>
                      {!readOnly ? (
                        <Button
                          variant="primary"
                          size="sm"
                          className="g2-overview-dispatch-action"
                          onClick={() => {
                            window.dispatchEvent(
                              new CustomEvent('orchestrator-fill-bar', {
                                detail: { text: buildHandoffSendToBarTextFromEntry(entry) },
                              }),
                            );
                          }}
                        >
                          <YunbaoIcon name="send" role="metadata" />
                          {t('Send to Bar')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </article>
            </li>
          );
        })}
      </ul>
    </>
  );
};
