import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';

const EMPTY_STATE = {
  app_name: null,
  regions: [],
  suppliers: [],
  inventory: [],
  vehicles: [],
  risk_zones: [],
  requests: [],
  orders: [],
  agent_logs: [],
};

const STREAM_EVENTS = [
  'agent_log',
  'vehicle_updated',
  'risk_zone_changed',
  'order_updated',
  'request_updated',
  'state_reset',
];

function normalizeSnapshot(snapshot) {
  return Object.fromEntries(
    Object.keys(EMPTY_STATE).map((key) => [
      key,
      key === 'app_name'
        ? (typeof snapshot?.[key] === 'string' ? snapshot[key] : null)
        : (Array.isArray(snapshot?.[key]) ? snapshot[key] : []),
    ]),
  );
}

function sortLogs(logs) {
  return logs
    .slice()
    .sort((left, right) => (
      new Date(right?.created_at ?? 0).getTime()
      - new Date(left?.created_at ?? 0).getTime()
    ))
    .slice(0, 100);
}

function sameGeometry(first, second) {
  if (!Array.isArray(first) || !Array.isArray(second)) return false;
  if (first.length !== second.length) return false;
  return first.every((point, index) => (
    Array.isArray(point)
    && Array.isArray(second[index])
    && point[0] === second[index][0]
    && point[1] === second[index][1]
  ));
}

function logKey(log) {
  return `${log?.created_at ?? ''}:${log?.agent ?? ''}:${log?.event ?? ''}:${log?.reasoning ?? ''}`;
}

export function useLiveState() {
  const [state, setState] = useState(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState('reconnecting');
  const [flashingOrderId, setFlashingOrderId] = useState(null);
  const [lastReroute, setLastReroute] = useState(null);
  const stateRef = useRef(EMPTY_STATE);
  const dispatchSeen = useRef(new Set());
  const rerouteWaiters = useRef(new Set());
  const flashTimer = useRef(null);
  const [reloadCount, setReloadCount] = useState(0);

  const updateState = useCallback((updater) => {
    const nextState = updater(stateRef.current);
    stateRef.current = nextState;
    setState(nextState);
  }, []);

  const refresh = useCallback(() => {
    setReloadCount((count) => count + 1);
  }, []);

  const waitForNextReroute = useCallback((afterTimestamp, timeoutMs = 30000) => (
    new Promise((resolve, reject) => {
      const current = stateRef.current;
      const existing = current.agent_logs.find((log) => (
        log?.event === 'order_rerouted'
        && new Date(log.created_at).getTime() >= afterTimestamp
      ));
      if (existing) {
        resolve(existing);
        return;
      }

      const waiter = {
        afterTimestamp,
        resolve,
        reject,
        timer: setTimeout(() => {
          rerouteWaiters.current.delete(waiter);
          reject(new Error('No route re-plan was reported before the demo timed out.'));
        }, timeoutMs),
      };
      rerouteWaiters.current.add(waiter);
    })
  ), []);

  useEffect(() => {
    let active = true;
    let source;
    let hasOpened = false;

    async function syncSnapshot(resolveMissedReroutes = false) {
      const snapshot = normalizeSnapshot(await api('/api/state'));
      if (!active) return;
      stateRef.current = snapshot;
      dispatchSeen.current = new Set(
        snapshot.orders
          .filter((order) => order?.status === 'dispatched')
          .map((order) => order.id),
      );
      setState(snapshot);
      setError('');
      setLoading(false);

      if (resolveMissedReroutes) {
        for (const waiter of rerouteWaiters.current) {
          const reroute = snapshot.agent_logs.find((log) => (
            log?.event === 'order_rerouted'
            && new Date(log.created_at).getTime() >= waiter.afterTimestamp
          ));
          if (!reroute) continue;
          clearTimeout(waiter.timer);
          rerouteWaiters.current.delete(waiter);
          setLastReroute({ ...reroute, received_at: Date.now() });
          waiter.resolve(reroute);
          break;
        }
      }
    }

    async function connect() {
      setLoading(true);
      setError('');
      setConnection('reconnecting');

      try {
        await syncSnapshot();
        if (!active) return;

        source = new EventSource('/api/stream');
        source.onopen = () => {
          if (!active) return;
          setConnection('live');
          if (hasOpened) {
            syncSnapshot(true).catch((syncError) => {
              if (active) {
                setError(syncError instanceof Error
                  ? syncError.message
                  : 'Could not refresh state after reconnecting.');
              }
            });
          }
          hasOpened = true;
        };
        source.onerror = () => {
          if (active) setConnection('reconnecting');
        };

        for (const eventName of STREAM_EVENTS) {
          source.addEventListener(eventName, (event) => {
            if (!active) return;
            let payload;
            try {
              payload = JSON.parse(event.data);
            } catch {
              setError('A live update could not be read. The stream will keep reconnecting.');
              return;
            }

            if (eventName === 'state_reset') {
              refresh();
              return;
            }

            if (eventName === 'agent_log') {
              const log = payload && typeof payload === 'object' ? payload : null;
              if (!log) return;
              updateState((current) => {
                if (current.agent_logs.some((existing) => logKey(existing) === logKey(log))) {
                  return current;
                }
                return { ...current, agent_logs: sortLogs([log, ...current.agent_logs]) };
              });

              if (log.event === 'order_rerouted') {
                setLastReroute({ ...log, received_at: Date.now() });
                for (const waiter of rerouteWaiters.current) {
                  if (new Date(log.created_at).getTime() >= waiter.afterTimestamp) {
                    clearTimeout(waiter.timer);
                    rerouteWaiters.current.delete(waiter);
                    waiter.resolve(log);
                    break;
                  }
                }
              }
              return;
            }

            if (eventName === 'vehicle_updated') {
              if (!payload || typeof payload.id !== 'string') return;
              updateState((current) => ({
                ...current,
                vehicles: [
                  payload,
                  ...current.vehicles.filter((vehicle) => vehicle?.id !== payload.id),
                ],
              }));
              return;
            }

            if (eventName === 'risk_zone_changed') {
              const zone = payload?.zone ?? payload;
              if (!zone || typeof zone.id !== 'string') return;
              updateState((current) => ({
                ...current,
                risk_zones: zone.active === false
                  ? current.risk_zones.filter((existing) => existing?.id !== zone.id)
                  : [
                    zone,
                    ...current.risk_zones.filter((existing) => existing?.id !== zone.id),
                  ],
              }));
              return;
            }

            if (eventName === 'request_updated') {
              if (!payload || typeof payload.id !== 'string') return;
              updateState((current) => ({
                ...current,
                requests: [
                  payload,
                  ...current.requests.filter((request) => request?.id !== payload.id),
                ],
              }));
              return;
            }

            if (eventName === 'order_updated') {
              if (!payload || typeof payload.id !== 'string') return;
              const previous = stateRef.current.orders.find((order) => order?.id === payload.id);
              if (payload.status === 'dispatched' && !dispatchSeen.current.has(payload.id)) {
                dispatchSeen.current.add(payload.id);
                const deductions = new Map(
                  (Array.isArray(payload.items) ? payload.items : []).map((item) => [
                    item.item,
                    Number(item.qty) || 0,
                  ]),
                );
                updateState((current) => ({
                  ...current,
                  inventory: current.inventory.map((row) => (
                    row?.supplier_id === payload.supplier_id && deductions.has(row.item)
                      ? { ...row, qty: Math.max(0, (Number(row.qty) || 0) - deductions.get(row.item)) }
                      : row
                  )),
                }));
              }

              if (previous?.route?.geometry && payload.route?.geometry
                && !sameGeometry(previous.route.geometry, payload.route.geometry)) {
                setFlashingOrderId(payload.id);
                clearTimeout(flashTimer.current);
                flashTimer.current = setTimeout(() => setFlashingOrderId(null), 6500);
              }

              updateState((current) => ({
                ...current,
                orders: [
                  payload,
                  ...current.orders.filter((order) => order?.id !== payload.id),
                ],
              }));
            }
          });
        }
      } catch (loadError) {
        if (!active) return;
        setError(loadError instanceof Error ? loadError.message : 'Could not load the dashboard state.');
        setLoading(false);
        setConnection('reconnecting');
      }
    }

    connect();
    return () => {
      active = false;
      source?.close();
    };
  }, [refresh, reloadCount, updateState]);

  useEffect(() => () => {
    clearTimeout(flashTimer.current);
    for (const waiter of rerouteWaiters.current) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Dashboard was closed before the re-route completed.'));
    }
    rerouteWaiters.current.clear();
  }, []);

  return {
    state,
    loading,
    error,
    connection,
    flashingOrderId,
    lastReroute,
    refresh,
    waitForNextReroute,
  };
}
