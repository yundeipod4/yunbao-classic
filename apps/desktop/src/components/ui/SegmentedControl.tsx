import { YunbaoIcon, type YunbaoIconName } from './YunbaoIcon';

export interface SegmentedControlOption<T extends string> {
  id: T;
  label: string;
  icon?: YunbaoIconName;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  options: readonly SegmentedControlOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'xs' | 'sm' | 'md';
  disabled?: boolean;
}

/** React translation of the 2.1.1 dist primitive: selection is owned by each button. */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  size = 'md',
  disabled = false,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`ui-seg ui-seg--${size}${disabled ? ' ui-seg--disabled' : ''}`}
      data-ui-owner="ui-seg"
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="tab"
          aria-selected={value === option.id}
          disabled={disabled}
          onClick={() => onChange(option.id)}
          className={`ui-seg__item${value === option.id ? ' is-on' : ''}`}
        >
          {option.icon ? <YunbaoIcon name={option.icon} role="metadata" className="ui-seg__icon" /> : null}
          {option.label}
        </button>
      ))}
    </div>
  );
}
