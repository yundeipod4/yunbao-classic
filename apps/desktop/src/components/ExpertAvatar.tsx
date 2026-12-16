import type { CSSProperties } from 'react';
import { FORM_SRC, YUNBAO_FORMS } from '../assets/forms';
import type { Agent } from '../types';
import { YunbaoIcon } from './ui/YunbaoIcon';

/** One persisted avatar across collection, definition, favorites and current role. */
export function ExpertAvatar({ agent, size = 'card' }: { agent: Pick<Agent, 'avatar'>; size?: 'card' | 'detail' | 'menu' | 'dock' | 'shortcut' }) {
  // The SDK's explicit default uses the host brand; unknown chosen art stays unavailable.
  const avatar = agent.avatar === 'pragma.avatar.expert.default' ? 'yunbao-form:base' : agent.avatar;
  const form = YUNBAO_FORMS.find(item => avatar === `yunbao-form:${item.id}`);
  const custom = /^(?:data:image\/|https?:\/\/)/u.test(agent.avatar) ? agent.avatar : null;
  const unavailable = Boolean(agent.avatar && !form && !custom);
  return <span className="g2-expert-avatar" data-size={size} data-form={form?.id ?? (custom ? 'custom' : unavailable ? 'unavailable' : 'base')}
    style={{ '--expert-art-scale': form?.artHeightScale ?? 1 } as CSSProperties} aria-hidden="true">
    {unavailable ? <YunbaoIcon name="smart_toy" role="metadata" /> : <img src={form?.src ?? custom ?? FORM_SRC.base} draggable={false} alt="" />}
  </span>;
}
