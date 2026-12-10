import { useCallback, useEffect, useRef, useState } from 'react';
import Header from './components/Header.jsx';
import DashboardMap from './components/DashboardMap.jsx';
import Sidebar from './components/Sidebar.jsx';
import ReliefRequestModal from './components/ReliefRequestModal.jsx';
import ToastViewport from './components/ToastViewport.jsx';
import { useLiveState } from './hooks/useLiveState.js';
import { api } from './lib/api.js';

const DEMO_REQUEST = {
  region_id: 'R2',
  items: [
    { item: 'water_kits', qty: 500 },
    { item: 'medical_kits', qty: 200 },
  ],
  urgency: 'critical',
};

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export default function App() {
  const {
    state,
    loading,
    error,
    connection,
    flashingOrderId,
    lastReroute,
    refresh,
    waitForNextReroute,
  } = useLiveState();
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [demoBusy, setDemoBusy] = useState(false);
  const [toasts, setToasts] = useState([]);
  const toastTimers = useRef(new Map());
  const toastId = useRef(0);
  const rerouteToastKey = useRef('');

  const dismissToast = useCallback((id) => {
    clearTimeout(toastTimers.current.get(id));
    toastTimers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback((message, variant = 'success', action = null) => {
    const id = ++toastId.current;
    setToasts((current) => [{ id, message, variant, action }, ...current].slice(0, 3));
    toastTimers.current.set(id, setTimeout(() => dismissToast(id), action ? 12000 : 6000));
  }, [dismissToast]);

  const resetDemo = useCallback(async () => {
    setBusyAction('reset');
    try {
      await api('/api/simulate/reset', { method: 'POST' });
      refresh();
      notify('Demo reset to seeded state. Agent logs were retained.', 'success');
    } catch (actionError) {
      notify(actionError.message || 'Could not reset the flood simulation.', 'error');
    } finally {
      setBusyAction('');
    }
  }, [notify, refresh]);

  const runFlood = useCallback(async () => {
    setBusyAction('flood');
    try {
      await api('/api/simulate/flood', { method: 'POST' });
      notify('Severe flood risk added near Bellandur.', 'success');
    } catch (actionError) {
      notify(actionError.message || 'Could not simulate the flood.', 'error');
    } finally {
      setBusyAction('');
    }
  }, [notify]);

  const submitRequest = useCallback(async (payload) => {
    await api('/api/relief-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setShowRequestModal(false);
    notify('Relief request submitted. Agents are coordinating a response.', 'success');
  }, [notify]);

  const runDemo = useCallback(async () => {
    setDemoBusy(true);
    try {
      const created = await api('/api/relief-requests', {
        method: 'POST',
        body: JSON.stringify(DEMO_REQUEST),
      });
      const requestId = created?.request?.id;
      let requestStatus = created?.request?.status;

      for (let attempt = 0; requestId && requestStatus !== 'dispatched' && attempt < 18; attempt += 1) {
        if (requestStatus === 'failed') {
          throw new Error('The Varthur request could not be dispatched. Review agent activity for details.');
        }
        await sleep(1000);
        const snapshot = await api('/api/state');
        requestStatus = snapshot?.requests?.find((request) => request?.id === requestId)?.status;
      }

      if (requestStatus !== 'dispatched' && requestStatus !== 'delivered') {
        throw new Error('The Varthur request is still queued; the demo did not trigger a flood.');
      }

      notify('Varthur critical request dispatched. Flood simulation starts next.', 'success');
      await sleep(1200);
      const rerouteStartedAt = Date.now();
      await api('/api/simulate/flood', { method: 'POST' });
      await waitForNextReroute(rerouteStartedAt, 25000);
    } catch (demoError) {
      notify(demoError.message || 'The demo could not complete.', 'error', {
        label: 'Reset Demo',
        onClick: resetDemo,
      });
    } finally {
      setDemoBusy(false);
    }
  }, [notify, resetDemo, waitForNextReroute]);

  useEffect(() => {
    if (state.app_name) document.title = state.app_name;
  }, [state.app_name]);

  useEffect(() => {
    if (!lastReroute) return;
    const key = `${lastReroute.created_at}:${lastReroute.reasoning}`;
    if (rerouteToastKey.current === key) return;
    rerouteToastKey.current = key;
    const zoneReason = String(lastReroute.reasoning || '')
      .match(/Re-routed due to ([^.]+)/i)?.[1];
    notify(`Re-routed due to ${zoneReason || 'a new risk zone'}.`, 'success', {
      label: 'Reset Demo',
      onClick: resetDemo,
    });
  }, [lastReroute, notify, resetDemo]);

  useEffect(() => () => {
    for (const timer of toastTimers.current.values()) clearTimeout(timer);
    toastTimers.current.clear();
  }, []);

  return (
    <div className="dashboard-shell">
      <Header
        appName={state.app_name}
        connection={connection}
        busyAction={busyAction}
        demoBusy={demoBusy}
        onFlood={runFlood}
        onReset={resetDemo}
        onNewRequest={() => setShowRequestModal(true)}
        onRunDemo={runDemo}
      />

      {error && !loading && (
        <div className="sr-only" role="alert">
          Dashboard connection error: {error}
        </div>
      )}

      <main className="main-layout">
        <DashboardMap
          state={state}
          loading={loading}
          flashingOrderId={flashingOrderId}
        />
        <Sidebar
          state={state}
          loading={loading}
          error={error}
          onRetry={refresh}
        />
      </main>

      {showRequestModal && (
        <ReliefRequestModal
          regions={state.regions}
          onClose={() => setShowRequestModal(false)}
          onSubmit={submitRequest}
        />
      )}

      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
