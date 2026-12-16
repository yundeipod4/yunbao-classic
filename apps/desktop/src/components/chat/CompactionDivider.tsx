export type CompactionDividerProps = {
  turnId: string;
  label: string;
  viewLabel: string;
  onOpen?: () => void;
};

/** Fixed G2 compaction turn: a separator, never an assistant message bubble. */
export function CompactionDivider({
  turnId,
  label,
  viewLabel,
  onOpen,
}: CompactionDividerProps) {
  return (
    <div
      className="compact-divider turn-anchor"
      data-turn-id={turnId}
      role="separator"
    >
      <span className="cd-line" aria-hidden="true" />
      {onOpen ? (
        <button type="button" className="cd-label cd-btn" onClick={onOpen}>
          <span>{label}</span>
          <span className="cd-view">{viewLabel}</span>
        </button>
      ) : (
        <span className="cd-label">{label}</span>
      )}
      <span className="cd-line" aria-hidden="true" />
    </div>
  );
}
