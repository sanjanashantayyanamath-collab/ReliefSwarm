export default function Header({
  appName,
  connection,
  busyAction,
  demoBusy,
  onFlood,
  onReset,
  onNewRequest,
  onRunDemo,
}) {
  const isLive = connection === 'live';

  return (
    <header className="topbar">
      <div className="brand-lockup">
        <div className="brand-mark" aria-hidden="true">RS</div>
        <div>
          <h1 className="brand-title">{appName || 'Operations dashboard'}</h1>
          <p className="brand-subtitle">Relief operations center</p>
        </div>
      </div>

      <div className="header-actions">
        <div
          className={`live-indicator ${isLive ? 'is-live' : ''}`}
          role="status"
          aria-live="polite"
          aria-label={isLive ? 'Live updates connected' : 'Reconnecting to live updates'}
        >
          <span className="live-dot" aria-hidden="true" />
          {isLive ? 'Live' : 'Reconnecting'}
        </div>
        <button
          className="action-button demo"
          type="button"
          onClick={onRunDemo}
          disabled={demoBusy || Boolean(busyAction)}
        >
          <span className="button-icon" aria-hidden="true">▷</span>
          {demoBusy ? 'Running demo…' : 'Run Demo'}
        </button>
        <button
          className="action-button"
          type="button"
          onClick={onFlood}
          disabled={Boolean(busyAction) || demoBusy}
        >
          <span className="button-icon" aria-hidden="true">⌁</span>
          {busyAction === 'flood' ? 'Simulating…' : 'Simulate Flood'}
        </button>
        <button
          className="action-button"
          type="button"
          onClick={onReset}
          disabled={Boolean(busyAction) || demoBusy}
        >
          <span className="button-icon" aria-hidden="true">↺</span>
          {busyAction === 'reset' ? 'Resetting…' : 'Reset Demo'}
        </button>
        <button
          className="action-button primary new-request"
          type="button"
          onClick={onNewRequest}
          disabled={demoBusy}
        >
          <span className="button-icon" aria-hidden="true">＋</span>
          New Relief Request
        </button>
      </div>
    </header>
  );
}
