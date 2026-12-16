export type TabsProps<T extends string> = {
  value: T;
  options: readonly { id: T; label: string; testId?: string }[];
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
};

/** Fixed G2 underlined Tabs primitive; navigation geometry has one owner. */
export function Tabs<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
}: TabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`g2-tabs ${className}`.trim()}
    >
      {options.map((option) => {
        const selected = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={selected}
            data-testid={option.testId}
            onClick={() => onChange(option.id)}
            className={`g2-tabs-item${selected ? ' is-on' : ''}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
