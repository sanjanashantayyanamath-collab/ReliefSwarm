const EARTH_RADIUS_KM = 6371;

export function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDelta = toRadians(lat2 - lat1);
  const longitudeDelta = toRadians(lng2 - lng1);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(lat1))
      * Math.cos(toRadians(lat2))
      * Math.sin(longitudeDelta / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(haversine));
}

export function findIntersectingRiskZones(geometry, zones) {
  const riskyZones = zones.filter(
    (zone) => zone.severity === 'high' || zone.severity === 'severe',
  );

  return riskyZones.filter((zone) => geometry.some(([lng, lat]) => (
    haversineDistanceKm(lat, lng, zone.lat, zone.lng) <= zone.radius_km
  )));
}

export function routeIsUnsafe(geometry, zones) {
  return findIntersectingRiskZones(geometry, zones).length > 0;
}
