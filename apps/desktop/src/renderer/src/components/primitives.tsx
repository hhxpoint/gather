import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { X } from 'lucide-react';

/* ---------------- overlay bookkeeping ---------------- */

export interface OverlayApi {
  pushOverlay(): void;
  popOverlay(): void;
  /** Register an Escape handler (LIFO). Returns its remover. */
  pushEscape(fn: () => void): () => void;
}

const OverlayContext = createContext<OverlayApi | null>(null);

export const OverlayProvider = OverlayContext.Provider;

export function useOverlayApi(): OverlayApi {
  const api = useContext(OverlayContext);
  if (!api) throw new Error('OverlayProvider missing');
  return api;
}

/** Register an open overlay: bumps depth and installs an Escape handler (LIFO). */
export function useOpenOverlay(escapeFn: () => void, active: boolean): void {
  const api = useOverlayApi();
  const fnRef = useRef(escapeFn);
  fnRef.current = escapeFn;
  useLayoutEffect(() => {
    if (!active) return;
    api.pushOverlay();
    const removeEscape = api.pushEscape(() => fnRef.current());
    return () => {
      removeEscape();
      api.popOverlay();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}

/* ---------------- modal ---------------- */

export interface ModalProps {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  narrow?: boolean;
}

export function Modal({ title, onClose, children, footer, narrow }: ModalProps): ReactNode {
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useOpenOverlay(onClose, true);

  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      const el = panelRef.current?.querySelector<HTMLElement>('input, textarea, select, button');
      el?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
      restoreRef.current?.focus?.();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Tab') return;
    const focusables = panelRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="overlay-backdrop"
      ref={backdropRef}
      onMouseDown={e => {
        if (e.target === backdropRef.current) onClose();
      }}
      onKeyDown={onKeyDown}
    >
      <div className={narrow ? 'modal narrow' : 'modal'} ref={panelRef} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/* ---------------- context menu ---------------- */

export interface MenuItem {
  label?: string;
  sep?: boolean;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  hint?: string;
  onSelect?: () => void;
}

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
  onClose?: () => void;
}

const MenuContext = createContext<{ show(state: MenuState): void } | null>(null);

export const MenuProvider = MenuContext.Provider;

export function useContextMenuApi(): { show(state: MenuState): void } {
  const api = useContext(MenuContext);
  if (!api) throw new Error('MenuProvider missing');
  return api;
}

export interface MenuHostProps {
  state: MenuState | null;
  onDismiss: () => void;
}

export function MenuHost({ state, onDismiss }: MenuHostProps): ReactNode {
  const api = useOverlayApi();
  const ref = useRef<HTMLDivElement>(null);
  const open = state !== null;
  useOpenOverlay(() => onDismiss(), open);

  useEffect(() => {
    if (!state) return;
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onDismiss();
    };
    const onScroll = (): void => onDismiss();
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [state, onDismiss]);

  useLayoutEffect(() => {
    if (!state || !ref.current) return;
    const el = ref.current;
    const r = el.getBoundingClientRect();
    let x = state.x;
    let y = state.y;
    if (x + r.width > window.innerWidth - 8) x = Math.max(8, window.innerWidth - r.width - 8);
    if (y + r.height > window.innerHeight - 8) y = Math.max(8, window.innerHeight - r.height - 8);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }, [state]);

  if (!state) return null;
  return (
    <div className="menu" ref={ref} role="menu" style={{ left: state.x, top: state.y }}>
      {state.items.map((item, i) =>
        item.sep ? (
          <div className="menu-sep" key={i} />
        ) : (
          <button
            key={i}
            className={item.danger ? 'menu-item danger' : 'menu-item'}
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              onDismiss();
              item.onSelect?.();
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {item.label}
              {item.hint ? <span style={{ color: 'var(--text-3)', marginLeft: 6, fontSize: 12 }}>{item.hint}</span> : null}
            </span>
            {item.shortcut ? <span className="k">{item.shortcut}</span> : null}
          </button>
        ),
      )}
    </div>
  );
}

/* ---------------- small controls ---------------- */

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={on ? 'switch on' : 'switch'}
      onClick={() => onChange(!on)}
    />
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label?: string;
  icon?: ReactNode;
  title?: string;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (v: T) => void;
}): ReactNode {
  return (
    <div className="segmented" role="tablist">
      {options.map(o => (
        <button
          key={o.value}
          role="tab"
          aria-selected={value === o.value}
          title={o.title ?? o.label}
          className={value === o.value ? 'on' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {o.label ? <span>{o.label}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ big, children }: { big?: ReactNode; children?: ReactNode }): ReactNode {
  return (
    <div className="empty-state">
      {big ? <div className="big">{big}</div> : null}
      {children}
    </div>
  );
}

export function Spinner(): ReactNode {
  return <span className="spinner" aria-label="加载中" />;
}

/** Clipboard helper with execCommand fallback for odd focus states. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** Debounced callback that stays stable across renders. */
export function useDebouncedCallback<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return useCallback((...args: A) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => fnRef.current(...args), ms);
  }, []);
}

export function formatCombo(combo: string): string {
  return combo
    .split('+')
    .map(p => {
      if (p === 'Mod') return 'Ctrl';
      if (p === 'Shift') return 'Shift';
      if (p === 'Alt') return 'Alt';
      return p;
    })
    .join('+');
}
