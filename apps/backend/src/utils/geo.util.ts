/**
 * Geographic calculation utilities.
 */

/**
 * Calculates the great-circle distance between two geographic coordinates
 * in meters using the standard Haversine formula.
 *
 * @param lat1 Latitude of point 1 in decimal degrees (-90 to 90)
 * @param lon1 Longitude of point 1 in decimal degrees (-180 to 180)
 * @param lat2 Latitude of point 2 in decimal degrees (-90 to 90)
 * @param lon2 Longitude of point 2 in decimal degrees (-180 to 180)
 * @returns Distance in meters
 */
export function calculateHaversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  if (lat1 === lat2 && lon1 === lon2) {
    return 0;
  }

  const EARTH_RADIUS_METRES = 6371000;
  const toRadians = (deg: number) => (deg * Math.PI) / 180;

  const phi1 = toRadians(lat1);
  const phi2 = toRadians(lat2);
  const deltaPhi = toRadians(lat2 - lat1);
  const deltaLambda = toRadians(lon2 - lon1);

  const sinDeltaPhi2 = Math.sin(deltaPhi / 2);
  const sinDeltaLambda2 = Math.sin(deltaLambda / 2);

  const a =
    sinDeltaPhi2 * sinDeltaPhi2 +
    Math.cos(phi1) * Math.cos(phi2) * sinDeltaLambda2 * sinDeltaLambda2;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));

  return EARTH_RADIUS_METRES * c;
}
