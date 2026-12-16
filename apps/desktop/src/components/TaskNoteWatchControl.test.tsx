import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TaskNoteWatchControl } from './TaskNoteWatchControl';

describe('bounded check method in the approved reader', () => {
  it('defaults to a closed, manual disclosure without starting or configuring anything', () => {
    const configure = vi.fn();
    const html = renderToStaticMarkup(<TaskNoteWatchControl runId="run-a" modelId="chosen" watch={null} canEnable onConfigure={configure} />);
    expect(html).toContain('检查方式 · 手动');
    expect(html).not.toContain('开启本次持续观察');
    expect(html).not.toContain('<button');
    expect(configure).not.toHaveBeenCalled();
  });
  it('keeps remaining requests visible without flooding the initial reader with settings', () => {
    const html = renderToStaticMarkup(<TaskNoteWatchControl runId="run-a" modelId="changed-selection" canEnable={false} onConfigure={async () => {}} watch={{
      enabled: true, model_id: 'authorized-model', remaining: 2, reason: null,
      limits: { input_tokens: 27904, output_tokens: 16384, max_checks: 4 },
    }} />);
    expect(html).toContain('持续观察，剩余 2 次');
    expect(html).not.toContain('changed-selection');
    expect(html).not.toContain('每次输入');
  });
});
