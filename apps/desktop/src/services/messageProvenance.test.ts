import { describe, expect, it } from 'vitest';

import type { ChatMessage } from '../types';
import {
  isFailedChatMessage,
  isLegacyOperationalMessage,
  legacyApprovalMergeKey,
} from './messageProvenance';

const job = {
  id: 'job-1',
  command: 'pnpm test',
  title: 'pnpm test',
  status: 'done' as const,
};

describe('message provenance compatibility boundary', () => {
  it('isolates persisted Monitor transport rows from genuine assistant content', () => {
    expect(isLegacyOperationalMessage({
      id: 'monitor-1',
      agent: 'Monitor',
      text: '[Monitor] Background job finished: pnpm test',
      bgJob: job,
    })).toBe(true);
    expect(isLegacyOperationalMessage({
      id: 'monitor-content',
      agent: 'Monitor',
      text: 'The job produced a report.',
      bgJob: job,
    })).toBe(false);
  });

  it('prefers explicit status and contains old badge inference in one place', () => {
    expect(isFailedChatMessage({
      id: 'failed-current',
      agent: '云宝助手',
      text: '',
      status: 'FAILED',
    })).toBe(true);
    expect(isFailedChatMessage({
      id: 'failed-legacy',
      agent: '云宝助手',
      text: '旧会话',
      badgeText: 'NEEDS REVIEW',
    })).toBe(true);
    expect(isFailedChatMessage({
      id: 'complete',
      agent: '云宝助手',
      text: '完成',
      status: 'COMPLETED',
    })).toBe(false);
  });

  it('contains old Supervisor approval dedupe keys without making the store a UI owner', () => {
    const legacy = {
      id: 'approval-1',
      agent: 'Supervisor',
      text: '',
      approvalKey: 'tool:read',
    } as ChatMessage & { approvalKey: string };
    expect(legacyApprovalMergeKey(legacy)).toBe('tool:read');
    expect(legacyApprovalMergeKey({
      id: 'current',
      agent: '云宝助手',
      text: '',
    })).toBeNull();
  });
});
