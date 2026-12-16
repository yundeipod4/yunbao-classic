import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExpertAvatar } from './ExpertAvatar';
import type { Agent } from '../types';

const image = (avatar: string) => renderToStaticMarkup(<ExpertAvatar agent={{ avatar } as Agent} />);

describe('persisted expert artwork', () => {
  it('adapts the native default to the same normalized Yunbao artwork', () => {
    const html = image('pragma.avatar.expert.default');
    expect(html).toContain('data-form="base"');
    expect(html).toContain('<img');
    expect(html).not.toContain('data-form="unavailable"');
  });

  it('does not substitute a different cloud for an unknown form', () => {
    const html = image('yunbao-form:no-longer-available');
    expect(html).toContain('data-form="unavailable"');
    expect(html).not.toContain('<img');
  });

  it('keeps exact legacy upload and URL avatars without converting to a form', () => {
    expect(image('data:image/png;base64,AAAA')).toContain('src="data:image/png;base64,AAAA"');
    expect(image('https://example.org/old.png')).toContain('src="https://example.org/old.png"');
  });

  it('renders one normalized declared form', () => {
    const html = image('yunbao-form:f_05');
    expect(html).toContain('data-form="f_05"');
    expect(html).toContain('--expert-art-scale:');
  });
});
