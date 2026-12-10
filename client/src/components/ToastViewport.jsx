export default function ToastViewport({ toasts, onDismiss }) {
  if (toasts.length === 0) return null;

  return (
    <div className="toast-viewport" aria-live="polite" aria-relevant="additions">
      {toasts.map((toast) => (
        <article className={`toast-card ${toast.variant || ''}`} key={toast.id} role="status">
          <span className="toast-symbol" aria-hidden="true">
            {toast.variant === 'error' ? '!' : '✓'}
          </span>
          <div className="toast-copy">
            <div>{toast.message}</div>
            {toast.action && (
              <button
                className="toast-action"
                type="button"
                onClick={() => {
                  toast.action.onClick();
                  onDismiss(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            )}
          </div>
          <button
            className="toast-dismiss"
            type="button"
            aria-label="Dismiss notification"
            onClick={() => onDismiss(toast.id)}
          >
            ×
          </button>
        </article>
      ))}
    </div>
  );
}
