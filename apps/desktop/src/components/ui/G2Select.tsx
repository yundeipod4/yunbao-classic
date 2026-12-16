import type {
  CSSProperties,
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { YunbaoIcon } from './YunbaoIcon';
import { useOpenMenuRef } from './menuPresence';

export type G2SelectOption = {
  value: string | number;
  label: string;
  description?: string;
  disabled?: boolean;
  group?: string;
  icon?: string;
};

type G2SelectProps = {
  id?: string;
  testId?: string;
  value: string | number;
  options: G2SelectOption[];
  onChange: (value: string | number) => void;
  ariaLabel: string;
  placeholder?: string;
  size?: 'sm' | 'md';
  disabled?: boolean;
  error?: boolean;
  className?: string;
};

type G2SelectAnchorRect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width'>;

export type G2SelectMenuPlacement = {
  style: CSSProperties;
  flipUp: boolean;
};

/** Direct-dist Select viewport placement (gap 4px, margin 8px). */
export function computeG2SelectMenuPlacement({
  anchor,
  menuHeight,
  viewportWidth,
  viewportHeight,
  gap = 4,
  margin = 8,
  minWidth = 0,
}: {
  anchor: G2SelectAnchorRect;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  margin?: number;
  minWidth?: number;
}): G2SelectMenuPlacement {
  const availableBelow = viewportHeight - margin - (anchor.bottom + gap);
  const availableAbove = anchor.top - gap - margin;
  const flipUp = availableBelow < menuHeight && availableAbove > availableBelow;
  const available = flipUp ? availableAbove : availableBelow;
  const width = Math.min(Math.max(anchor.width, minWidth), Math.max(0, viewportWidth - (margin * 2)));
  const left = Math.min(
    Math.max(anchor.left, margin),
    Math.max(margin, viewportWidth - margin - width),
  );
  const style: CSSProperties = {
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
  };

  if (available < menuHeight) {
    style.maxHeight = `${Math.max(0, Math.round(available))}px`;
  }
  if (flipUp) {
    style.top = 'auto';
    style.bottom = `${Math.round(viewportHeight - anchor.top + gap)}px`;
  } else {
    style.top = `${Math.round(anchor.bottom + gap)}px`;
    style.bottom = 'auto';
  }

  return { style, flipUp };
}

export function nextG2SelectEnabledIndex(
  options: readonly G2SelectOption[],
  startIndex: number,
  direction: 1 | -1,
): number {
  if (options.length === 0) return -1;
  let index = startIndex;
  for (let step = 0; step < options.length; step += 1) {
    index = (index + direction + options.length) % options.length;
    if (!options[index]?.disabled) return index;
  }
  return -1;
}

function firstEnabledIndex(options: readonly G2SelectOption[]): number {
  return options.findIndex((option) => !option.disabled);
}

function lastEnabledIndex(options: readonly G2SelectOption[]): number {
  for (let index = options.length - 1; index >= 0; index -= 1) {
    if (!options[index]?.disabled) return index;
  }
  return -1;
}

/** Exact React owner for the active direct-dist Select primitive. */
export function G2Select({
  id,
  testId,
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = '',
  size = 'md',
  disabled = false,
  error = false,
  className = '',
}: G2SelectProps) {
  const reactId = useId();
  const menuId = `g2-select-${reactId.replace(/:/gu, '')}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [listRef, attachMenu] = useOpenMenuRef<HTMLDivElement>();
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuPointerDownRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});

  const selectedIndex = useMemo(
    () => options.findIndex((option) => String(option.value) === String(value ?? '')),
    [options, value],
  );
  const selectedOption = options[selectedIndex];
  const displayLabel = selectedOption?.label ?? placeholder;
  const hasDescription = options.some(option => option.description);

  const updatePlacement = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = listRef.current;
    if (!trigger || !menu) return;
    menu.style.maxHeight = '';
    setMenuStyle(computeG2SelectMenuPlacement({
      anchor: trigger.getBoundingClientRect(),
      menuHeight: menu.offsetHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      minWidth: hasDescription ? 360 : 0,
    }).style);
  }, [hasDescription]);

  const scrollIndexIntoView = useCallback((index: number) => {
    const menu = listRef.current;
    const option = optionRefs.current[index];
    if (!menu || !option) return;
    menu.scrollTop = option.offsetTop - ((menu.clientHeight - option.offsetHeight) / 2);
  }, []);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    menuPointerDownRef.current = false;
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  const openMenu = useCallback(() => {
    if (disabled || open) return;
    // WebKit does not focus buttons on pointer activation. Keep keyboard
    // ownership on the combobox so Escape dismisses this menu, not its Dialog.
    triggerRef.current?.focus({ preventScroll: true });
    const initialIndex = selectedIndex >= 0 ? selectedIndex : firstEnabledIndex(options);
    setActiveIndex(initialIndex);
    setOpen(true);
  }, [disabled, open, options, selectedIndex]);

  const selectOption = useCallback((option: G2SelectOption) => {
    if (option.disabled) return;
    if (String(option.value) !== String(value ?? '')) onChange(option.value);
    closeMenu(true);
  }, [closeMenu, onChange, value]);

  const moveActive = useCallback((direction: 1 | -1) => {
    const initialIndex = open
      ? activeIndex
      : (selectedIndex >= 0 ? selectedIndex : firstEnabledIndex(options));
    if (!open) setOpen(true);
    const nextIndex = nextG2SelectEnabledIndex(options, initialIndex, direction);
    setActiveIndex(nextIndex);
    requestAnimationFrame(() => scrollIndexIntoView(nextIndex));
  }, [activeIndex, open, options, scrollIndexIntoView, selectedIndex]);

  const handleTriggerKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!open) openMenu();
      else if (options[activeIndex]) selectOption(options[activeIndex]);
      return;
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      closeMenu();
      return;
    }
    if ((event.key === 'PageUp' || event.key === 'PageDown') && open) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const nextIndex = event.key === 'Home'
        ? firstEnabledIndex(options)
        : lastEnabledIndex(options);
      setActiveIndex(nextIndex);
      requestAnimationFrame(() => scrollIndexIntoView(nextIndex));
    }
  }, [activeIndex, closeMenu, moveActive, open, openMenu, options, scrollIndexIntoView, selectOption]);

  const handleFocusOut = useCallback((event: ReactFocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (
      next instanceof Node
      && (rootRef.current?.contains(next) || listRef.current?.contains(next))
    ) return;
    requestAnimationFrame(() => {
      if (!open || menuPointerDownRef.current) return;
      const active = document.activeElement;
      if (
        active
        && (rootRef.current?.contains(active) || listRef.current?.contains(active))
      ) return;
      closeMenu();
    });
  }, [closeMenu, open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    // Place the portalled menu before its first paint, like the donor's nextTick.
    updatePlacement();
    const frame = requestAnimationFrame(() => scrollIndexIntoView(activeIndex));
    return () => cancelAnimationFrame(frame);
  }, [activeIndex, open, options.length, scrollIndexIntoView, updatePlacement]);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return;
      closeMenu();
    };
    const handlePointerUp = () => {
      const shouldRestoreFocus = menuPointerDownRef.current;
      menuPointerDownRef.current = false;
      if (shouldRestoreFocus && open) triggerRef.current?.focus();
    };
    const handleScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && listRef.current?.contains(target)) return;
      updatePlacement();
    };
    document.addEventListener('pointerdown', handlePointerDown, { passive: true });
    document.addEventListener('pointerup', handlePointerUp, { passive: true });
    document.addEventListener('pointercancel', handlePointerUp, { passive: true });
    document.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', updatePlacement);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('pointerup', handlePointerUp);
      document.removeEventListener('pointercancel', handlePointerUp);
      document.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', updatePlacement);
    };
  }, [closeMenu, open, updatePlacement]);

  useEffect(() => {
    if (!open) return undefined;
    const preventOutsideMenuScroll = (event: WheelEvent | TouchEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || !listRef.current?.contains(target)) {
        event.preventDefault();
      }
    };
    document.addEventListener('wheel', preventOutsideMenuScroll, { capture: true, passive: false });
    document.addEventListener('touchmove', preventOutsideMenuScroll, { capture: true, passive: false });
    return () => {
      document.removeEventListener('wheel', preventOutsideMenuScroll, { capture: true });
      document.removeEventListener('touchmove', preventOutsideMenuScroll, { capture: true });
    };
  }, [open]);

  const classes = [
    'g2-select',
    `g2-select--${size}`,
    error ? 'has-error' : '',
    open ? 'is-open' : '',
    disabled ? 'is-disabled' : '',
    className,
  ].filter(Boolean).join(' ');

  const menu = open && typeof document !== 'undefined'
    ? createPortal(
      <div
        id={menuId}
        ref={attachMenu}
        className="g2-select__menu"
        style={menuStyle}
        role="listbox"
        data-surface-owner="g2-select-menu"
        onPointerDown={() => {
          menuPointerDownRef.current = true;
        }}
        onBlur={handleFocusOut}
        onKeyDown={handleTriggerKeyDown}
      >
        {options.map((option, index) => (
          <Fragment key={`${option.group ?? ''}:${String(option.value)}`}>
            {option.group && option.group !== options[index - 1]?.group ? (
              <div className="g2-select__group">{option.group}</div>
            ) : null}
            <button
              ref={(element) => {
                optionRefs.current[index] = element;
              }}
              type="button"
              className={[
                'g2-select__option',
                index === selectedIndex ? 'is-selected' : '',
                index === activeIndex ? 'is-active' : '',
                option.description ? 'g2-select__option--with-description' : '',
              ].filter(Boolean).join(' ')}
              role="option"
              aria-selected={index === selectedIndex}
              disabled={option.disabled}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => selectOption(option)}
            >
              <YunbaoIcon className="g2-select__check" name="check" role="metadata" />
              {option.icon ? (
                <img className="g2-select__icon g2-select__icon--option" src={option.icon} alt="" />
              ) : null}
              {option.description ? <span className="g2-select__option-content">
                <span>{option.label}</span>
                <span className="g2-select__option-description">{option.description}</span>
              </span> : <span>{option.label}</span>}
            </button>
          </Fragment>
        ))}
      </div>,
      document.body,
    )
    : null;

  return (
    <div ref={rootRef} className={classes} data-surface-owner="g2-select">
      <button
        id={id}
        ref={triggerRef}
        data-testid={testId}
        className="g2-select__trigger"
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-controls={menuId}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        onBlur={handleFocusOut}
      >
        <span className={`g2-select__value${selectedOption ? '' : ' is-placeholder'}`}>
          {selectedOption?.icon ? (
            <img className="g2-select__icon" src={selectedOption.icon} alt="" />
          ) : null}
          <span className="g2-select__value-text">{displayLabel}</span>
        </span>
        <YunbaoIcon className="g2-select__chevron" name="keyboard_arrow_down" role="metadata" />
      </button>
      {menu}
    </div>
  );
}
