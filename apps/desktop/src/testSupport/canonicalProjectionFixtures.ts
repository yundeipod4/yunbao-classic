import type { ChatMessage, ClutchState, YunbaoOrderedBlock, YunbaoRunStatus } from '../types';
import { adaptClutchStateToYunbaoRunSnapshot } from '../services/yunbaoRuntimeAdapter';

function runtimeStateForMessages(
  messages: readonly ChatMessage[],
  status: YunbaoRunStatus,
  patch: Partial<ClutchState>,
): ClutchState {
  return {
    run_id: 'run-test-canonical',
    workflow_id: '',
    current_instruction: '',
    active_node_id: '',
    active_agent: '云宝助手',
    status,
    messages: [...messages],
    terminal_logs: [],
    changed_files: [],
    ...patch,
  };
}

export function canonicalSnapshotForMessages(
  messages: readonly ChatMessage[],
  status: YunbaoRunStatus = 'idle',
  patch: Partial<ClutchState> = {},
) {
  return adaptClutchStateToYunbaoRunSnapshot(
    runtimeStateForMessages(messages, status, patch),
  );
}

export function canonicalBlocksForMessage(
  message: ChatMessage,
  status: YunbaoRunStatus = 'idle',
): readonly YunbaoOrderedBlock[] {
  return canonicalSnapshotForMessages([message], status).turns
    .flatMap((turn) => turn.blocks)
    .filter((block) => block.messageId === message.id);
}
