import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { LanguageProvider } from './LanguageContext';
import { WarningToasts } from './WarningToasts';

vi.stubGlobal('localStorage', {
  getItem: () => 'zh',
  setItem: () => undefined,
});

describe('fixed G2 warning toast stack', () => {
  it('renders runtime notices through the fixed G2 Toast owner', () => {
    const html = renderToStaticMarkup(
      <LanguageProvider>
        <WarningToasts
          notices={[{
            id: 'runtime-error:session_frozen',
            severity: 'error',
            title: 'Request failed',
            message: '会话已冻结，请恢复后再继续。',
            details: [{ label: 'code', value: 'session_frozen' }],
          }]}
          onDismiss={() => {}}
        />
      </LanguageProvider>,
    );

    expect(html).toContain('data-surface-owner="g2-warning-toasts"');
    expect(html).toContain('data-surface-owner="g2-toast"');
    expect(html).toContain('data-toast-variant="danger"');
    expect(html).toContain('请求失败');
    expect(html).toContain('会话已冻结，请恢复后再继续。');
    expect(html).toContain('显示详情');
  });

  it('locks the fixed G2 floating stack geometry and App ownership', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const mobileRules = css.slice(
      css.indexOf('@media (max-width: 640px) {\n  .g2-warning-toasts'),
      css.indexOf('.g2-orchestrator-notices'),
    );

    expect(css).toContain('.g2-warning-toasts {');
    expect(css).toContain('right: 16px;');
    expect(css).toContain('bottom: 84px;');
    expect(css).toContain('width: min(440px, calc(100vw - 32px));');
    expect(mobileRules).toContain('bottom: calc(var(--dock-h, 76px) + 8px);');
    expect(mobileRules).not.toContain('--yunbao-chat-dock-height');
    expect(app).toContain('notices={yunbaoRunSnapshot.notices}');
    expect(app).toContain('onDismiss={runtimeCommands.dismissRuntimeNotice}');
    expect(app).not.toContain('clutchStore.dismissRuntimeNotice');
  });
});
