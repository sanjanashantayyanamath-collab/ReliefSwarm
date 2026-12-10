import { memo, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Circle,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
} from 'react-leaflet';
import { formatItemName } from '../lib/api.js';

const BENGALURU_CENTER = [12.9716, 77.5946];
const SEVERITY_COLORS = {
  low: '#31b985',
  medium: '#e8b84c',
  high: '#ee8d45',
  severe: '#e85562',
};
function validCoordinate(lat, lng) {
  return lat !== null && lat !== undefined && lat !== ''
    && lng !== null && lng !== undefined && lng !== ''
    && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
}

function pinIcon(type, label, extra = '') {
  return L.divIcon({
    className: 'custom-map-icon',
    html: `<span class="map-pin ${type} ${extra}">${label}</span>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -14],
  });
}

const RiskZoneMarker = memo(function RiskZoneMarker({ zone }) {
  if (!validCoordinate(zone?.lat, zone?.lng)) return null;
  const color = SEVERITY_COLORS[zone.severity] ?? SEVERITY_COLORS.low;
  return (
    <Circle
      center={[Number(zone.lat), Number(zone.lng)]}
      radius={Math.max(100, (Number(zone.radius_km) || 1) * 1000)}
      pathOptions={{ color, fillColor: color, fillOpacity: 0.19, weight: 2 }}
    >
      <Popup>
        <div className="popup-title">{zone.severity || 'Unknown'} risk zone</div>
        <div className="popup-line">Source: {zone.source || 'unknown'}</div>
        <div className="popup-line">Radius: {Number(zone.radius_km) || 0} km</div>
      </Popup>
    </Circle>
  );
});

const SupplierMarker = memo(function SupplierMarker({ supplier, stock }) {
  if (!validCoordinate(supplier?.lat, supplier?.lng)) return null;
  const supplierType = String(supplier.type ?? '').toLowerCase();
  const iconClass = supplierType.includes('pharmacy')
    ? 'pharmacy'
    : supplierType.includes('fuel')
      ? 'fuel'
      : '';
  const symbol = iconClass === 'pharmacy' ? '+' : iconClass === 'fuel' ? 'F' : 'S';
  return (
    <Marker
      position={[Number(supplier.lat), Number(supplier.lng)]}
      icon={pinIcon('supplier', symbol, iconClass)}
      title={supplier.name || supplier.id || 'Supplier'}
    >
      <Popup>
        <div className="popup-title">{supplier.name || supplier.id || 'Supplier'}</div>
        <div className="popup-line">{supplier.type || 'Supplier depot'}</div>
        <div className="popup-stock">
          <strong>Stock</strong>
          {stock.length > 0
            ? stock.map((row) => (
              <div key={`${row.item}-${row.id ?? row.qty}`}>
                {formatItemName(row.item)}: {Number(row.qty) || 0}
              </div>
            ))
            : <div>No inventory listed</div>}
        </div>
      </Popup>
    </Marker>
  );
});

const RegionMarker = memo(function RegionMarker({ region, openCount }) {
  if (!validCoordinate(region?.lat, region?.lng)) return null;
  return (
    <Marker
      position={[Number(region.lat), Number(region.lng)]}
      icon={pinIcon('region', 'R')}
      title={region.name || region.id || 'Region'}
    >
      <Popup>
        <div className="popup-title">{region.name || region.id || 'Region'}</div>
        <div className="popup-line">Population: {(Number(region.population) || 0).toLocaleString()}</div>
        <div className="popup-line">Open requests: {openCount}</div>
      </Popup>
    </Marker>
  );
});

const VehicleMarker = memo(function VehicleMarker({ vehicle }) {
  const target = useMemo(
    () => [Number(vehicle?.lat), Number(vehicle?.lng)],
    [vehicle?.lat, vehicle?.lng],
  );
  const [position, setPosition] = useState(target);
  const currentPosition = useRef(target);
  const icon = useMemo(() => {
    const status = String(vehicle?.status ?? 'idle').toLowerCase();
    return pinIcon('vehicle', 'V', status);
  }, [vehicle?.status]);

  useEffect(() => {
    if (!target.every(Number.isFinite)) return undefined;
    const start = currentPosition.current;
    const end = target;
    const startedAt = performance.now();
    const duration = 850;
    let frameId;

    function animate(now) {
      const fraction = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - ((1 - fraction) ** 3);
      const next = [
        start[0] + ((end[0] - start[0]) * eased),
        start[1] + ((end[1] - start[1]) * eased),
      ];
      currentPosition.current = next;
      setPosition(next);
      if (fraction < 1) frameId = requestAnimationFrame(animate);
    }

    frameId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frameId);
  }, [target]);

  if (!validCoordinate(vehicle?.lat, vehicle?.lng) || !position.every(Number.isFinite)) return null;
  return (
    <Marker
      position={position}
      icon={icon}
      title={`${vehicle?.id || 'Vehicle'} ${vehicle?.status || 'unknown'}`}
    >
      <Popup>
        <div className="popup-title">{vehicle?.id || 'Vehicle'}</div>
        <div className="popup-line">Type: {vehicle?.type || 'unknown'}</div>
        <div className="popup-line">Capacity: {Number(vehicle?.capacity_units) || 0}</div>
        <div className="popup-line">Status: {vehicle?.status || 'unknown'}</div>
      </Popup>
    </Marker>
  );
});

const OrderRoute = memo(function OrderRoute({
  order,
  region,
  supplier,
  flash,
}) {
  const geometry = order?.route?.geometry;
  if (!Array.isArray(geometry) || geometry.length < 2) return null;
  const positions = geometry
    .filter((point) => Array.isArray(point) && validCoordinate(point[1], point[0]))
    .map(([lng, lat]) => [Number(lat), Number(lng)]);
  if (positions.length < 2) return null;

  return (
    <Polyline
      positions={positions}
      pathOptions={{
        color: flash ? '#ff9c5a' : '#278cbb',
        opacity: flash ? 0.98 : 0.7,
        weight: flash ? 7 : 4,
        dashArray: order.status === 'delayed' ? '6 8' : undefined,
        className: flash ? 'route-flash' : '',
      }}
    >
      <Popup>
        <div className="popup-title">Order {String(order.id || '').slice(0, 8)}</div>
        <div className="popup-line">
          {supplier?.name || order.supplier_id || 'Supplier'}
          {' → '}
          {region?.name || order.request_id || 'Region'}
        </div>
        <div className="popup-line">Vehicle: {order.vehicle_id || 'unassigned'}</div>
        <div className="popup-line">Status: {order.status || 'unknown'}</div>
      </Popup>
    </Polyline>
  );
});

function MapContents({
  riskZones,
  suppliers,
  regions,
  vehicles,
  orders,
  inventoryBySupplier,
  requestByRegion,
  requestById,
  regionById,
  supplierById,
  flashingOrderId,
}) {
  return (
    <>
      {riskZones.map((zone) => (
        <RiskZoneMarker key={zone.id} zone={zone} />
      ))}
      {suppliers.map((supplier) => (
        <SupplierMarker
          key={supplier.id}
          supplier={supplier}
          stock={inventoryBySupplier.get(supplier.id) ?? []}
        />
      ))}
      {regions.map((region) => (
        <RegionMarker
          key={region.id}
          region={region}
          openCount={requestByRegion.get(region.id) ?? 0}
        />
      ))}
      {orders
        .filter((order) => ['dispatched', 'delayed', 'created'].includes(order?.status))
        .map((order) => (
          <OrderRoute
            key={order.id}
            order={order}
            region={regionById.get(requestById.get(order.request_id)?.region_id)}
            supplier={supplierById.get(order.supplier_id)}
            flash={flashingOrderId === order.id}
          />
        ))}
      {vehicles.map((vehicle) => (
        <VehicleMarker key={vehicle.id} vehicle={vehicle} />
      ))}
    </>
  );
}

function DashboardMap({
  state,
  loading,
  flashingOrderId,
}) {
  const regions = useMemo(() => state.regions.filter(Boolean), [state.regions]);
  const suppliers = useMemo(() => state.suppliers.filter(Boolean), [state.suppliers]);
  const vehicles = useMemo(() => state.vehicles.filter(Boolean), [state.vehicles]);
  const riskZones = useMemo(() => state.risk_zones.filter(Boolean), [state.risk_zones]);
  const orders = useMemo(() => state.orders.filter(Boolean), [state.orders]);
  const inventoryBySupplier = useMemo(() => {
    const grouped = new Map();
    for (const row of state.inventory) {
      if (!row?.supplier_id) continue;
      const entries = grouped.get(row.supplier_id) ?? [];
      entries.push(row);
      grouped.set(row.supplier_id, entries);
    }
    return grouped;
  }, [state.inventory]);
  const regionById = useMemo(
    () => new Map(regions.map((region) => [region.id, region])),
    [regions],
  );
  const supplierById = useMemo(
    () => new Map(suppliers.map((supplier) => [supplier.id, supplier])),
    [suppliers],
  );
  const requestByRegion = useMemo(() => {
    const counts = new Map();
    for (const request of state.requests) {
      if (!request?.region_id || ['delivered', 'failed'].includes(request.status)) continue;
      counts.set(request.region_id, (counts.get(request.region_id) ?? 0) + 1);
    }
    return counts;
  }, [state.requests]);
  const requestById = useMemo(
    () => new Map(state.requests.map((request) => [request?.id, request])),
    [state.requests],
  );
  const movingCount = vehicles.filter((vehicle) => vehicle.status === 'en_route').length;
  const activeOrders = orders.filter((order) => (
    ['dispatched', 'delayed', 'created'].includes(order.status)
  )).length;

  return (
    <section className="map-card" aria-label="Bengaluru relief operations map">
      <div className="dashboard-map">
        <MapContainer center={BENGALURU_CENTER} zoom={10} scrollWheelZoom>
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <MapContents
            riskZones={riskZones}
            suppliers={suppliers}
            regions={regions}
            vehicles={vehicles}
            orders={orders}
            inventoryBySupplier={inventoryBySupplier}
            requestByRegion={requestByRegion}
            requestById={requestById}
            regionById={regionById}
            supplierById={supplierById}
            flashingOrderId={flashingOrderId}
          />
        </MapContainer>
      </div>

      <div className="map-topline">
        <div className="map-title-block">
          <p className="eyebrow">Live response map</p>
          <h2 className="map-title">Bengaluru &amp; surroundings</h2>
        </div>
        <div className="map-stats" aria-label="Map summary">
          <div className="map-stat"><span className="map-stat-dot" /> <strong>{vehicles.length}</strong> Fleet</div>
          <div className="map-stat"><span className="map-stat-dot green" /> <strong>{movingCount}</strong> Moving</div>
          <div className="map-stat"><strong>{activeOrders}</strong> Active orders</div>
        </div>
      </div>

      <div className="map-legend" aria-label="Map legend">
        <span className="map-legend-item"><i className="legend-dot" style={{ '--legend-color': '#57d2b4' }} /> Vehicle</span>
        <span className="map-legend-item"><i className="legend-dot" style={{ '--legend-color': '#5b86dc' }} /> Supplier</span>
        <span className="map-legend-item"><i className="legend-dot" style={{ '--legend-color': '#a8ddf1' }} /> Region</span>
        <span className="map-legend-item"><i className="legend-dot" style={{ '--legend-color': '#e85562' }} /> Severe risk</span>
      </div>

      {loading && <div className="map-loading" role="status">Loading live map…</div>}
    </section>
  );
}

export default memo(DashboardMap);
