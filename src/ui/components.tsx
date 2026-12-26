import { LoaderCircle, X, type LucideIcon } from 'lucide-react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';

export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

// Hover styles skip disabled buttons, and also apply to links and labels drawn as buttons.
const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-action text-action-ink not-disabled:hover:opacity-90',
  secondary:
    'border border-line-strong bg-surface text-ink not-disabled:hover:border-faint not-disabled:hover:bg-hover',
  ghost: 'text-ink not-disabled:hover:bg-hover',
  danger:
    'border border-line-strong bg-surface text-danger not-disabled:hover:border-danger/50 not-disabled:hover:bg-danger/8',
};

/** The look of a button, for a link or a label that acts as one. */
export function buttonClass(variant: ButtonVariant = 'secondary'): string {
  return cx(
    'inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50',
    BUTTON_VARIANTS[variant],
  );
}

export function Button({
  variant = 'secondary',
  icon: Icon,
  busy = false,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  icon?: LucideIcon;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || busy}
      className={cx(buttonClass(variant), className)}
    >
      {busy ? (
        <LoaderCircle className="size-4 animate-spin" aria-hidden />
      ) : Icon ? (
        <Icon className="size-4" aria-hidden />
      ) : null}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  icon: Icon,
  className,
  tone = 'default',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  icon: LucideIcon;
  tone?: 'default' | 'strong';
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={cx(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        tone === 'strong'
          ? 'bg-action text-action-ink enabled:hover:opacity-90'
          : 'text-muted enabled:hover:bg-hover enabled:hover:text-ink',
        className,
      )}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cx('size-4 animate-spin text-muted', className)} aria-hidden />;
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  description?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-6 py-2.5">
      {/* peer: pointing at the label, which also flips the switch, marks the switch too. */}
      <label htmlFor={id} className={cx('peer min-w-0', !disabled && 'cursor-pointer')}>
        <span className="block text-sm font-medium text-ink">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-[13px] text-muted">{description}</span>
        ) : null}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50',
          checked
            ? 'bg-action enabled:hover:bg-action/85 enabled:peer-hover:bg-action/85'
            : 'bg-line-strong enabled:hover:bg-faint enabled:peer-hover:bg-faint',
        )}
      >
        <span
          className={cx(
            // left-0: without it the knob starts from the button's centred content.
            'absolute top-0.5 left-0 size-4 rounded-full bg-surface shadow-sm transition-transform',
            checked ? 'translate-x-[18px]' : 'translate-x-0.5',
          )}
        />
      </button>
    </div>
  );
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <select
      aria-label={label}
      title={label}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
      className={cx(
        'h-8 rounded-md border border-line-strong bg-surface px-2 text-[13px] text-ink transition-colors enabled:hover:border-faint',
        className,
      )}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export function ProgressBar({ value, label }: { value: number | null; label: string }) {
  return (
    <div
      className="h-1 w-full overflow-hidden rounded-full bg-sunken"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value ?? undefined}
    >
      <div
        className={cx(
          'h-full rounded-full bg-action transition-[width] duration-300',
          value == null && 'w-1/3 animate-pulse',
        )}
        style={
          value == null
            ? undefined
            : { width: value <= 0 ? '0%' : `${Math.max(2, Math.min(100, value))}%` }
        }
      />
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
  actions,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-8 py-10 text-center">
      <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-sunken text-muted">
        <Icon className="size-5" aria-hidden />
      </div>
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {children ? (
        <div className="mt-1.5 max-w-[300px] text-[13px] leading-relaxed text-muted">
          {children}
        </div>
      ) : null}
      {actions ? <div className="mt-4 flex flex-wrap justify-center gap-2">{actions}</div> : null}
    </div>
  );
}

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), audio[controls], video[controls]';

/** A modal panel. Keeps the keyboard inside, closes on Escape and returns focus to the opener. */
export function Sheet({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // Callers pass a new function whenever they render, which must not move the focus.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current();
      if (event.key !== 'Tab' || !panel.current) return;
      const fields = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const [first, last] = [fields[0], fields.at(-1)];
      const focused = document.activeElement;
      const outside = focused === panel.current || !panel.current.contains(focused);
      if (event.shiftKey ? outside || focused === first : focused === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus();
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={cx(
          'flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-xl border border-line bg-surface shadow-xl outline-none sm:rounded-xl',
          wide ? 'sm:max-w-3xl' : 'sm:max-w-lg',
        )}
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
          <IconButton label="Close" icon={X} onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      </div>
    </div>
  );
}

export interface MenuItem {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  disabled?: boolean;
  tone?: 'default' | 'danger';
}

/** Between a menu and its button, and between a menu and the edge of the window. */
const MENU_GAP = 4;
const MENU_MARGIN = 8;

/** Below the button, or else above it, or else where all of the menu is in the window. */
function placeMenu(button: DOMRect, { width, height }: DOMRect): { top: number; left: number } {
  const end = window.innerHeight - MENU_MARGIN;
  const below = button.bottom + MENU_GAP;
  const above = button.top - MENU_GAP - height;
  const fits = below + height <= end ? below : above >= MENU_MARGIN ? above : end - height;
  return {
    top: Math.max(MENU_MARGIN, fits),
    left: Math.max(MENU_MARGIN, button.right - width),
  };
}

/**
 * Accessible dropdown menu (button + list): arrow keys move, Escape and Tab
 * close it. It is placed in the window rather than in its list, which would
 * cut it off, and closes when the list moves away under it.
 */
export function Menu({
  label,
  icon,
  items,
}: {
  label: string;
  icon: LucideIcon;
  items: MenuItem[];
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const menuId = useId();

  useLayoutEffect(() => {
    const menu = list.current;
    if (!open || !root.current || !menu) return;
    const place = placeMenu(root.current.getBoundingClientRect(), menu.getBoundingClientRect());
    menu.style.top = `${place.top}px`;
    menu.style.left = `${place.left}px`;
  }, [open]);

  useEffect(() => {
    const element = root.current;
    if (!open || !element) return;
    // This is where the button is. The menu has its place in the window and takes up none here.
    const { top, left } = element.getBoundingClientRect();
    const closeOutside = (event: Event) => {
      if (!(event.target instanceof Node && element.contains(event.target))) setOpen(false);
    };
    // Not every scroll moves the button away. Browsers report one with the next picture they draw,
    // when a click right after it has opened the menu already. And when an entry is added above,
    // they scroll the list so that what is in view stays where it is, to within a pixel.
    const closeWhenMoved = () => {
      const now = element.getBoundingClientRect();
      if (Math.abs(now.top - top) > MENU_GAP || Math.abs(now.left - left) > MENU_GAP) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('scroll', closeWhenMoved, { capture: true });
    window.addEventListener('resize', closeOutside);
    list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('scroll', closeWhenMoved, { capture: true });
      window.removeEventListener('resize', closeOutside);
    };
  }, [open]);

  /** Back to the menu's button, which a dialog opened from the menu returns to as well. */
  const close = () => {
    setOpen(false);
    root.current?.querySelector<HTMLButtonElement>('button')?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const buttons = [
      ...(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []),
    ];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      close();
    } else if (event.key === 'Tab') {
      setOpen(false);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      buttons[(index + 1) % buttons.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
    }
  };

  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <IconButton
        label={label}
        icon={icon}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
      />
      {open ? (
        <ul
          id={menuId}
          ref={list}
          role="menu"
          className="fixed z-30 max-h-[calc(100vh-16px)] min-w-[200px] overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-lg"
        >
          {items.map((item) => (
            <li key={item.label} role="none">
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  close();
                  item.onSelect();
                }}
                className={cx(
                  'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] focus:bg-hover enabled:hover:bg-hover disabled:opacity-40',
                  item.tone === 'danger' ? 'text-danger' : 'text-ink',
                )}
              >
                <item.icon className="size-4 text-muted" aria-hidden />
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function Notice({
  tone = 'info',
  live = false,
  children,
  action,
}: {
  tone?: 'info' | 'warning' | 'danger';
  /** The answer to something the user did: screen readers read it out. */
  live?: boolean;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={live ? (tone === 'danger' ? 'alert' : 'status') : undefined}
      className={cx(
        'flex items-start gap-3 rounded-lg border px-3 py-2.5 text-[13px]',
        tone === 'danger'
          ? 'border-danger/30 bg-danger/5 text-ink'
          : tone === 'warning'
            ? 'border-warning/30 bg-warning/5 text-ink'
            : 'border-line bg-raised text-ink',
      )}
    >
      <div className="min-w-0 flex-1 leading-relaxed">{children}</div>
      {action}
    </div>
  );
}
