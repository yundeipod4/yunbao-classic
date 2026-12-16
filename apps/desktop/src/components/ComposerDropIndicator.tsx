import { YunbaoIcon } from './ui/YunbaoIcon';

export function ComposerDropIndicator({ label }: { label: string }) {
  return (
    <div
      className="composer-drop-indicator"
      role="status"
      aria-live="polite"
    >
      <span className="composer-drop-indicator__mark" aria-hidden="true">
        <YunbaoIcon name="upload_file" />
      </span>
      <span className="composer-drop-indicator__label">{label}</span>
    </div>
  );
}
