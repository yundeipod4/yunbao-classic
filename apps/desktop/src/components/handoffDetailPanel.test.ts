import { describe, expect, it } from 'vitest';
import { projectSerializedHandoffSummary } from '../services/handoffPresentation';

describe('readable handoff summary', () => {
  it('turns the stored handoff package into readable labelled sections', () => {
    const result = projectSerializedHandoffSummary(JSON.stringify({
      summary: {
        goal_and_requirements: '完成第六章成本测算。',
        progress: '已核对三档医院数量。',
        conclusions: '头部医院应为 6 家。',
      },
    }));

    expect(result.preview).toBe('已核对三档医院数量。');
    expect(result.full).toContain('【任务目标与要求】\n完成第六章成本测算。');
    expect(result.full).toContain('【进度】\n已核对三档医院数量。');
    expect(result.full).toContain('【关键结论】\n头部医院应为 6 家。');
  });

  it('keeps plain-text legacy summaries readable', () => {
    expect(projectSerializedHandoffSummary('已完成表格校对。')).toEqual({
      preview: '已完成表格校对。',
      full: '已完成表格校对。',
    });
  });
});
