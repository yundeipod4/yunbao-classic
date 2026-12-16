import { YunbaoIcon } from './ui/YunbaoIcon';
import { IconButton } from './ui/IconButton';

export function ArtifactRevisionTrigger({
  running,
  onClick,
}: {
  running: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      size="md"
      label="提出修改意见"
      title="提出修改意见"
      disabled={running}
      className={`artifact-revision-trigger ${
        running ? 'artifact-revision-trigger--active' : ''
      }`}
      onClick={onClick}
    >
      <span className="artifact-revision-trigger__icon">
        <YunbaoIcon name="edit_document" />
      </span>
      {running && (
        <span
          aria-hidden="true"
          className="artifact-revision-trigger__status-dot"
        />
      )}
    </IconButton>
  );
}
