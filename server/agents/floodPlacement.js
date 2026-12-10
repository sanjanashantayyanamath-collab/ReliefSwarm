import { haversineDistanceKm } from './geo.js';

const EARTH_RADIUS_KM = 6371;

function projectToSegment(point, start, end) {
  const latitudeScale = Math.cos((point[1] * Math.PI) / 180);
  const startX = start[0] * latitudeScale;
  const endX = end[0] * latitudeScale;
  const pointX = point[0] * latitudeScale;
  const deltaX = endX - startX;
  const deltaY = end[1] - start[1];
  const lengthSquared = deltaX ** 2 + deltaY ** 2;
  const fraction = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((pointX - startX) * deltaX
      + (point[1] - start[1]) * deltaY) / lengthSquared));

  return {
    point: [
      start[0] + ((end[0] - start[0]) * fraction),
      start[1] + ((end[1] - start[1]) * fraction),
    ],
    fraction,
  };
}

function pointAtDistance(geometry, cumulativeDistances, targetDistance) {
  for (let index = 0; index < geometry.length - 1; index += 1) {
    const segmentStart = cumulativeDistances[index];
    const segmentEnd = cumulativeDistances[index + 1];
    if (targetDistance > segmentEnd && index < geometry.length - 2) continue;

    const segmentLength = segmentEnd - segmentStart;
    const fraction = segmentLength === 0
      ? 0
      : Math.max(0, Math.min(1, (targetDistance - segmentStart) / segmentLength));
    return [
      geometry[index][0] + ((geometry[index + 1][0] - geometry[index][0]) * fraction),
      geometry[index][1] + ((geometry[index + 1][1] - geometry[index][1]) * fraction),
    ];
  }

  return geometry.at(-1);
}

export function pointHalfwayAlongRemainingRoute(geometry, currentPosition) {
  if (!Array.isArray(geometry) || geometry.length < 2
    || !Number.isFinite(currentPosition?.lat)
    || !Number.isFinite(currentPosition?.lng)) {
    return null;
  }

  const validGeometry = geometry.every((point) => (
    Array.isArray(point)
    && point.length === 2
    && Number.isFinite(point[0])
    && Number.isFinite(point[1])
  ));
  if (!validGeometry) return null;

  const cumulativeDistances = [0];
  for (let index = 0; index < geometry.length - 1; index += 1) {
    const start = geometry[index];
    const end = geometry[index + 1];
    cumulativeDistances.push(
      cumulativeDistances[index] + haversineDistanceKm(start[1], start[0], end[1], end[0]),
    );
  }

  const totalDistance = cumulativeDistances.at(-1);
  if (totalDistance <= 0) return null;

  const currentPoint = [currentPosition.lng, currentPosition.lat];
  let closestDistance = Number.POSITIVE_INFINITY;
  let progressDistance = 0;
  for (let index = 0; index < geometry.length - 1; index += 1) {
    const projection = projectToSegment(currentPoint, geometry[index], geometry[index + 1]);
    const distance = haversineDistanceKm(
      currentPoint[1],
      currentPoint[0],
      projection.point[1],
      projection.point[0],
    );
    if (distance < closestDistance) {
      closestDistance = distance;
      progressDistance = cumulativeDistances[index]
        + ((cumulativeDistances[index + 1] - cumulativeDistances[index]) * projection.fraction);
    }
  }

  const remainingDistance = totalDistance - progressDistance;
  if (remainingDistance <= 0.001) return null;

  return pointAtDistance(
    geometry,
    cumulativeDistances,
    progressDistance + (remainingDistance * 0.5),
  );
}
