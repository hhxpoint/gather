import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../store/workspace';

export function ToastHost(): ReactNode {
  const ws = useWorkspace();
  const toast = ws.toasts[0] ?? null;
  const [paused, setPaused] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!toast) return;
    setPaused(false);
    if (timerRef.current) clearTimeout(timerRef.current);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [toast?.id]);

  useEffect(() => {
    if (!toast || paused) return;
    timerRef.current = setTimeout(() => ws.dismissToast(), toast.undo ? 6000 : 3500);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [toast, paused, ws]);

  if (!toast) return null;
  return (
    <div className="toast-host">
      <div
        key={toast.id}
        className="toast"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        role="status"
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{toast.message}</span>
        {toast.undo ? (
          <button
            className="undo-btn"
            onClick={() => {
              ws.dismissToast();
              void ws.runUndo(toast.undo?.batchId);
            }}
          >
            撤销
          </button>
        ) : null}
      </div>
    </div>
  );
}
