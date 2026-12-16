import { WorkingIndicator } from './chat/WorkingIndicator';

export type ChatFeedWorkingIdentityProps = {
  t: (key: string) => string;
  deliveryPhase?: 'executing' | 'model' | 'tools' | 'settling';
};

/** Fixed-G2 trailing identity row; it never owns narration, thinking or tools. */
export function ChatFeedWorkingIdentity({ t, deliveryPhase }: ChatFeedWorkingIdentityProps) {
  return (
    <div
      className="sending-placeholder"
      data-testid="chat-feed-working-identity"
      data-chat-frame-surface="working-identity"
      data-reference-layout="trailing-working-identity"
      data-presentation="open-working"
    >
      <WorkingIndicator
        state="working"
        label={t(deliveryPhase === 'settling' ? 'Syncing results…' : 'Working…')}
      />
    </div>
  );
}
