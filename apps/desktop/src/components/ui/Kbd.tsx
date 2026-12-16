import type { HTMLAttributes } from 'react';

export interface KbdProps extends HTMLAttributes<HTMLSpanElement> {
  keys: readonly string[];
}

/** Direct React translation of the Kbd primitive loaded by dist-web. */
export function Kbd({ keys, className = '', ...props }: KbdProps) {
  return (
    <span className={`ui-kbd ${className}`.trim()} {...props}>
      {keys.map((key, index) => (
        <kbd className="ui-kbd__key" key={`${key}-${index}`}>{key}</kbd>
      ))}
    </span>
  );
}
