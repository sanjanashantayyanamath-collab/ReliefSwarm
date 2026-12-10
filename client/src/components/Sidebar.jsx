import { useEffect, useState } from 'react';
import { formatItemName, formatRelativeTime } from '../lib/api.js';

const TABS = [
  { id: 'activity', label: 'Activity' },
  { id: 'requests', label: 'Requests' },
  { id: 'orders', label: 'Orders' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'weather', label: 'Weather' },
];

const AGENT_LABELS = {
  weather: 'Weather',
  fleet: 'Fleet',
  supply: 'Supply',
  route: 'Route',
  order: 'Order',
  commander: 'Commander',
};

const SEVERITIES = ['low', 'medium', 'high', 'severe'];
const SEVERITY_COLORS = {
  low: '#31b985',
  medium: '#e8b84c',
  high: '#ee8d45',
  severe: '#e85562',
};
const INITIAL_TIME = Date.now();

function PanelState({ kind, title, detail, onRetry }) {
  return (
    <div className={`panel-state ${kind === 'error' ? 'error' : ''}`} role={kind === 'error' ? 'alert' : 'status'}>
      {kind === 'loading' && <span className="loading-mark" aria-hidden="true" />}
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
      {kind === 'error' && (
        <button className="retry-button" type="button" onClick={onRetry}>Retry connection</button>
      )}
    </div>
  );
}

function EmptyState({ children = 'Nothing to show yet.' }) {
  return <PanelState kind="empty" title="All clear" detail={children} />;
}

function PanelHeading({ title, count, label }) {
  return (
    <div className="panel-heading">
      <h3>{title}</h3>
      <span className="panel-heading-meta">
        <span className="count-pill">{count}</span>
        {label}
      </span>
    </div>
  );
}

function ActivityFeed({ logs }) {
  const [now, setNow] = useState(INITIAL_TIME);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const sortedLogs = logs
    .filter((log) => log && typeof log === 'object')
    .slice()
    .sort((left, right) => (
      new Date(right.created_at ?? 0).getTime() - new Date(left.created_at ?? 0).getTime()
    ));

  return (
    <>
      <PanelHeading title="Agent activity" count={sortedLogs.length} label="recent" />
      {sortedLogs.length === 0
        ? <EmptyState>Agent decisions will appear here as the system processes events.</EmptyState>
        : (
          <div className="feed-list">
            {sortedLogs.map((log, index) => {
              const isReroute = log.event === 'order_rerouted'
                || String(log.reasoning ?? '').toLowerCase().includes('re-routed due to');
              const agent = AGENT_LABELS[log.agent] ? log.agent : 'commander';
              const createdAt = log.created_at || new Date().toISOString();
              return (
                <article
                  className={`feed-item ${isReroute ? 'reroute' : ''}`}
                  key={`${createdAt}-${log.event || 'event'}-${log.agent || 'agent'}-${index}`}
                >
                  <div className="feed-topline">
                    <span className={`agent-badge agent-${agent}`}>{AGENT_LABELS[agent]}</span>
                    <time className="feed-time" dateTime={createdAt}>
                      {formatRelativeTime(createdAt, now)}
                    </time>
                  </div>
                  <span className="feed-event">{log.event || 'Agent update'}</span>
                  <p className="feed-reasoning">{log.reasoning || 'No decision details were provided.'}</p>
                  <span className={`source-tag ${['llm', 'fallback'].includes(log.source) ? log.source : ''}`}>
                    {log.source || 'rules'}
                  </span>
                </article>
              );
            })}
          </div>
        )}
    </>
  );
}

function RequestsPanel({ requests, regions }) {
  const regionById = new Map(regions.map((region) => [region?.id, region]));
  const sorted = requests
    .filter((request) => request && typeof request === 'object')
    .slice()
    .sort((left, right) => new Date(right.created_at ?? 0) - new Date(left.created_at ?? 0));

  return (
    <>
      <PanelHeading title="Relief requests" count={sorted.length} label="total" />
      {sorted.length === 0
        ? <EmptyState>New requests will be listed here with their urgency and progress.</EmptyState>
        : (
          <div className="request-list">
            {sorted.map((request, index) => {
              const region = regionById.get(request.region_id);
              const urgency = ['low', 'medium', 'high', 'critical'].includes(request.urgency)
                ? request.urgency
                : 'low';
              const status = String(request.status || 'pending').toLowerCase();
              return (
                <article className="request-card" key={request.id || `${request.region_id}-${index}`}>
                  <div className="request-topline">
                    <span className="request-name">
                      {region?.name || request.region_id || 'Unknown region'}
                    </span>
                    <span className={`urgency-badge urgency-${urgency}`}>{urgency}</span>
                  </div>
                  <div className="request-meta">
                    <span className={`status-badge status-${status}`}>{status.replaceAll('_', ' ')}</span>
                    <span> · {request.id ? String(request.id).slice(0, 8) : 'Request'}</span>
                  </div>
                  <div className="item-list">
                    {(Array.isArray(request.items) ? request.items : []).map((item, itemIndex) => (
                      <span className="item-chip" key={`${item?.item || 'item'}-${itemIndex}`}>
                        {formatItemName(item?.item)} · {Number(item?.qty) || 0}
                      </span>
                    ))}
                    {(!Array.isArray(request.items) || request.items.length === 0) && (
                      <span className="item-chip">No items listed</span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
    </>
  );
}

function OrdersPanel({ orders, requests, regions, suppliers }) {
  const regionById = new Map(regions.map((region) => [region?.id, region]));
  const supplierById = new Map(suppliers.map((supplier) => [supplier?.id, supplier]));
  const requestById = new Map(requests.map((request) => [request?.id, request]));
  const sorted = orders
    .filter((order) => order && typeof order === 'object')
    .slice()
    .sort((left, right) => new Date(right.created_at ?? 0) - new Date(left.created_at ?? 0));

  return (
    <>
      <PanelHeading title="Orders & deliveries" count={sorted.length} label="total" />
      {sorted.length === 0
        ? <EmptyState>Dispatched shipments and completed deliveries will appear here.</EmptyState>
        : (
          <div className="order-list">
            {sorted.map((order, index) => {
              const request = requestById.get(order.request_id);
              const supplier = supplierById.get(order.supplier_id);
              const region = regionById.get(request?.region_id);
              const status = String(order.status || 'created').toLowerCase();
              return (
                <article className="order-card" key={order.id || `${order.vehicle_id}-${index}`}>
                  <div className="order-heading">
                    <span className="order-id">Order {String(order.id || '').slice(0, 8) || '—'}</span>
                    <span className={`status-badge status-${status}`}>{status.replaceAll('_', ' ')}</span>
                  </div>
                  <div className="order-route">
                    <span>{supplier?.name || order.supplier_id || 'Supplier'}</span>
                    <span aria-hidden="true">→</span>
                    <span>{region?.name || request?.region_id || 'Region'}</span>
                  </div>
                  <div className="order-meta">Vehicle: {order.vehicle_id || 'Unassigned'}</div>
                  <div className="item-list">
                    {(Array.isArray(order.items) ? order.items : []).map((item, itemIndex) => (
                      <span className="item-chip" key={`${item?.item || 'item'}-${itemIndex}`}>
                        {formatItemName(item?.item)} · {Number(item?.qty) || 0}
                      </span>
                    ))}
                    {(!Array.isArray(order.items) || order.items.length === 0) && (
                      <span className="item-chip">No item details</span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
    </>
  );
}

function InventoryPanel({ inventory, suppliers }) {
  const inventoryBySupplier = new Map();
  for (const row of inventory) {
    if (!row?.supplier_id) continue;
    const rows = inventoryBySupplier.get(row.supplier_id) ?? [];
    rows.push(row);
    inventoryBySupplier.set(row.supplier_id, rows);
  }
  const maxQty = Math.max(1, ...inventory.map((row) => Number(row?.qty) || 0));

  return (
    <>
      <PanelHeading title="Supplier inventory" count={inventory.length} label="stock lines" />
      {suppliers.length === 0 || inventory.length === 0
        ? <EmptyState>Supplier stock will appear here when the initial snapshot is available.</EmptyState>
        : (
          <div className="supplier-list">
            {suppliers.filter(Boolean).map((supplier, index) => {
              const rows = inventoryBySupplier.get(supplier.id) ?? [];
              return (
                <article className="supplier-card" key={supplier.id || index}>
                  <div className="inventory-heading">
                    <span className="supplier-name">{supplier.name || supplier.id || 'Supplier'}</span>
                    <span className="supplier-type">{supplier.type || 'depot'}</span>
                  </div>
                  {rows.length === 0
                    ? <div className="request-meta">No stock lines</div>
                    : rows.map((row, rowIndex) => {
                      const qty = Math.max(0, Number(row.qty) || 0);
                      const width = Math.max(2, Math.min(100, (qty / maxQty) * 100));
                      return (
                        <div className="stock-row" key={`${row.item || 'item'}-${row.id ?? rowIndex}`}>
                          <span className="stock-label">{formatItemName(row.item)}</span>
                          <span className="stock-track" aria-hidden="true">
                            <span
                              className={`stock-fill ${qty < 100 ? 'low' : ''}`}
                              style={{ width: `${width}%` }}
                            />
                          </span>
                          <span className="stock-qty">{qty.toLocaleString()}</span>
                        </div>
                      );
                    })}
                </article>
              );
            })}
          </div>
        )}
    </>
  );
}

function WeatherPanel({ zones }) {
  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0]));
  for (const zone of zones) {
    if (zone?.severity in counts) counts[zone.severity] += 1;
  }
  const sorted = zones.filter(Boolean).slice().sort((left, right) => (
    SEVERITIES.indexOf(right.severity) - SEVERITIES.indexOf(left.severity)
  ));

  return (
    <>
      <PanelHeading title="Weather risk" count={zones.length} label="active zones" />
      <div className="risk-summary-grid">
        {SEVERITIES.map((severity) => (
          <div className="risk-summary-card" key={severity}>
            <div className="risk-summary-heading">
              <span>{severity}</span>
              <span className="legend-dot" style={{ '--legend-color': SEVERITY_COLORS[severity] }} />
            </div>
            <strong
              className="risk-summary-count"
              style={{ '--risk-color': SEVERITY_COLORS[severity] }}
            >
              {counts[severity]}
            </strong>
          </div>
        ))}
      </div>
      {sorted.length === 0
        ? <EmptyState>No active weather or simulated risk zones.</EmptyState>
        : (
          <div className="risk-zone-list">
            {sorted.map((zone, index) => (
              <article
                className="risk-zone-card"
                key={zone.id || `${zone.severity}-${index}`}
                style={{ '--risk-color': SEVERITY_COLORS[zone.severity] ?? '#8da1b1' }}
              >
                <span className="risk-zone-dot" />
                <div className="risk-zone-copy">
                  <div className="risk-zone-name">{zone.name || zone.id || 'Risk zone'}</div>
                  <div className="risk-zone-meta">
                    {zone.severity || 'unknown'} · {zone.source || 'unknown source'}
                    {Number.isFinite(Number(zone.radius_km)) ? ` · ${zone.radius_km} km radius` : ''}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
    </>
  );
}

export default function Sidebar({
  state,
  loading,
  error,
  onRetry,
}) {
  const [activeTab, setActiveTab] = useState('activity');

  let panel;
  if (loading) {
    panel = <PanelState kind="loading" title="Loading panel" detail="Syncing the latest operations snapshot." />;
  } else if (error) {
    panel = <PanelState kind="error" title="Panel data unavailable" detail={error} onRetry={onRetry} />;
  } else if (activeTab === 'activity') {
    panel = <ActivityFeed logs={state.agent_logs} />;
  } else if (activeTab === 'requests') {
    panel = <RequestsPanel requests={state.requests} regions={state.regions} />;
  } else if (activeTab === 'orders') {
    panel = (
      <OrdersPanel
        orders={state.orders}
        requests={state.requests}
        regions={state.regions}
        suppliers={state.suppliers}
      />
    );
  } else if (activeTab === 'inventory') {
    panel = <InventoryPanel inventory={state.inventory} suppliers={state.suppliers} />;
  } else {
    panel = <WeatherPanel zones={state.risk_zones} />;
  }

  return (
    <aside className="sidebar-card" aria-label="Operations panels">
      <div className="sidebar-intro">
        <p className="eyebrow">Situation room</p>
        <h2 className="sidebar-heading">Operations feed</h2>
        <p className="sidebar-description">Live decisions, fleet status and supply movement</p>
      </div>
      <div className="sidebar-tabs" role="tablist" aria-label="Operations panels">
        {TABS.map((tab) => (
          <button
            className="sidebar-tab"
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls="operations-panel"
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <section
        className="sidebar-panel"
        id="operations-panel"
        role="tabpanel"
        aria-labelledby={`tab-${activeTab}`}
        tabIndex={0}
      >
        {panel}
      </section>
    </aside>
  );
}
