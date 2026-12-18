// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isComposing } from './keys';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { tNow, useT, type MessageKey } from './i18n';
import { ApiError } from './api';
import { isUnreachable } from './offline';

/* ---------------- Toasts ---------------- */

interface Toast {
  id: number;
  text: string;
  /** 'warn': something the user should read (shown longer), such as a sync conflict. */
  kind: 'info' | 'warn' | 'err';
}

const ToastContext = createContext<(text: string, kind?: Toast['kind']) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const tr = useT();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const push = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = next.current++;
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'warn' ? 12000 : kind === 'err' ? 7000 : 3500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'info' ? '' : t.kind}`}>
            {t.kind === 'err' ? <XCircle size={16} /> : t.kind === 'warn' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
            <span style={{ flex: 1 }}>{t.text}</span>
            <button className="icon-btn small" style={{ color: 'inherit' }} aria-label={tr('common.close')} onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** Server errors with a message of their own in every language. */
const CODE_MESSAGES: Record<string, MessageKey> = {
  'backup-not-zip': 'error.backupNotZip',
  'backup-not-inkplot': 'error.backupNotInkplot',
  'backup-damaged': 'error.backupDamaged',
  'backup-too-large': 'error.backupTooLarge',
  'backup-invalid': 'error.backupInvalid',
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError && isUnreachable(e)) return tNow('error.unreachable');
  if (e instanceof ApiError && e.status === 412) return tNow('error.changedElsewhere');
  if (e instanceof ApiError && e.code === 'auth-required') return tNow('error.loginRequired');
  if (e instanceof ApiError && e.code && e.code in CODE_MESSAGES) return tNow(CODE_MESSAGES[e.code]!);
  if (e instanceof Error) return e.message;
  return String(e);
}

/* ---------------- Dialog ---------------- */

export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    (first ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (isComposing(e)) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab' && el) {
        const items = [...el.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.hasAttribute('disabled'));
        if (!items.length) return;
        const firstEl = items[0]!;
        const lastEl = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      prev?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} tabIndex={-1}>
        <div className="dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button className="icon-btn" data-close aria-label={t('common.close')} onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Promise-based confirmation dialog. */
interface ConfirmOptions {
  danger?: boolean;
  confirmLabel?: string;
  /** Default: "Delete" for danger, else a generic confirmation title. */
  title?: string;
}
const ConfirmContext = createContext<(message: string, opts?: ConfirmOptions) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [state, setState] = useState<(ConfirmOptions & { message: string; resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback(
    (message: string, opts: ConfirmOptions = {}) => new Promise<boolean>((resolve) => setState({ message, ...opts, resolve })),
    [],
  );
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {state && (
        <Dialog
          title={state.title ?? (state.danger ? t('common.delete') : t('common.confirmTitle'))}
          onClose={() => close(false)}
          footer={
            <>
              <button className="btn" onClick={() => close(false)}>
                {t('common.cancel')}
              </button>
              <button className={`btn ${state.danger ? 'danger' : 'primary'}`} onClick={() => close(true)}>
                {state.confirmLabel ?? (state.danger ? t('common.delete') : t('common.yes'))}
              </button>
            </>
          }
        >
          <p className="confirm-message">{state.message}</p>
        </Dialog>
      )}
    </ConfirmContext.Provider>
  );
}

/* ---------------- Context menu ---------------- */

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
}
export type MenuEntry = MenuItem | 'separator';

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.min(x, window.innerWidth - r.width - 8), y: Math.min(y, window.innerHeight - r.height - 8) });
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [x, y]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (isComposing(e)) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const btns = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        const n = e.key === 'ArrowDown' ? (i + 1) % btns.length : (i - 1 + btns.length) % btns.length;
        btns[n]?.focus();
      }
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  return (
    <div className="menu" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it === 'separator' ? (
          <hr key={i} />
        ) : (
          <button
            key={i}
            role="menuitem"
            disabled={it.disabled}
            style={it.danger ? { color: 'var(--danger)' } : undefined}
            onClick={() => {
              onClose();
              it.onSelect();
            }}
          >
            {it.icon}
            <span>{it.label}</span>
            {it.shortcut && <span className="shortcut">{it.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}

/* ---------------- Inputs ---------------- */

/** Numeric input that commits on blur/Enter, supports arrow-key nudging and keeps typing state local. */
export function NumField({
  label,
  value,
  onChange,
  step = 1,
  min,
  max,
  digits = 2,
  disabled,
  title,
  suffix,
  allowEmpty,
}: {
  label?: string;
  value: number | null;
  onChange: (v: number | null) => void;
  step?: number;
  min?: number;
  max?: number;
  digits?: number;
  disabled?: boolean;
  title?: string;
  suffix?: string;
  allowEmpty?: boolean;
}) {
  const fmt = (v: number | null) => (v === null || !Number.isFinite(v) ? '' : String(Math.round(v * 10 ** digits) / 10 ** digits));
  const [text, setText] = useState(fmt(value));
  const [focused, setFocused] = useState(false);
  const id = useId();
  // Follow external value changes while not editing (derived-state pattern).
  const [seen, setSeen] = useState<{ value: number | null; focused: boolean }>({ value, focused });
  if (seen.value !== value || seen.focused !== focused) {
    setSeen({ value, focused });
    if (!focused) setText(fmt(value));
  }
  const clamp = (v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
  const commit = (s: string) => {
    const trimmed = s.trim().replace(',', '.');
    if (trimmed === '') {
      if (allowEmpty) onChange(null);
      else setText(fmt(value));
      return;
    }
    const v = Number(trimmed);
    if (!Number.isFinite(v)) {
      setText(fmt(value));
      return;
    }
    const c = clamp(v);
    onChange(c);
    setText(fmt(c));
  };
  return (
    <div className="num-field" title={title}>
      {label && <label htmlFor={id}>{label}</label>}
      <input
        id={id}
        inputMode="decimal"
        value={text}
        disabled={disabled}
        aria-label={title ?? label}
        onFocus={(e) => {
          setFocused(true);
          e.currentTarget.select();
        }}
        onBlur={(e) => {
          setFocused(false);
          commit(e.currentTarget.value);
        }}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (isComposing(e)) return;
          if (e.key === 'Enter') {
            commit(e.currentTarget.value);
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            setText(fmt(value));
            e.currentTarget.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const base = Number(text.replace(',', '.')) || 0;
            const s = step * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
            const v = clamp(Math.round((base + s) * 1e6) / 1e6);
            setText(fmt(v));
            onChange(v);
          }
          e.stopPropagation();
        }}
      />
      {suffix && <span style={{ paddingRight: 6, color: 'var(--text-faint)', fontSize: 12 }}>{suffix}</span>}
    </div>
  );
}

export function Notice({ kind = 'info', children }: { kind?: 'info' | 'warn' | 'err' | 'ok'; children: ReactNode }) {
  const Icon = kind === 'err' ? XCircle : kind === 'warn' ? AlertTriangle : kind === 'ok' ? CheckCircle2 : Info;
  return (
    <div className={`notice ${kind}`} role={kind === 'err' ? 'alert' : undefined}>
      <Icon size={16} />
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}

export function Empty({ icon, title, hint, children }: { icon: ReactNode; title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <strong>{title}</strong>
      {hint && <p style={{ maxWidth: 420 }}>{hint}</p>}
      {children}
    </div>
  );
}

export function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: T;
  /** `lang` marks a label in another language (e.g. language names) for screen readers. */
  options: { value: T; label: string; title?: string; lang?: string }[];
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} title={o.title} lang={o.lang} disabled={disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Open a file picker and resolve the selected file (or null). */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

export function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [q]);
  return m;
}
