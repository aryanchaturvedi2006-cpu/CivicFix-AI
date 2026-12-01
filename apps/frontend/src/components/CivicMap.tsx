import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { MapContainer, TileLayer, Marker, Popup, CircleMarker, Circle, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import { Crosshair, Loader2, AlertCircle } from 'lucide-react';
import toast from 'react-hot-toast';

export interface MapPoint {
  id?: string;
  trackingNumber?: string;
  latitude: number;
  longitude: number;
  title?: string;
  status?: string;
  address?: string;
  category?: string;
  priorityScore?: number | null;
  slaBreached?: boolean;
}

interface CivicMapProps {
  center?: [number, number];
  zoom?: number;
  height?: string;
  markers?: MapPoint[];
  selectable?: boolean;
  selectedPosition?: [number, number];
  onLocationSelect?: (coords: [number, number]) => void;
  showLocateMe?: boolean;
  onLocateSuccess?: (coords: [number, number], address?: string) => void;
}

export const JAIPUR_COORDINATES: [number, number] = [26.9124, 75.7873];

const CARTO_VOYAGER_BASE_URL = 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
const CARTO_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';
const OSM_FALLBACK_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const leafletMarkerIcon = L.icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
});

function LeafletMapController({
  center,
  zoom,
  markers,
  selectable,
}: {
  center: [number, number];
  zoom?: number;
  markers: MapPoint[];
  selectable: boolean;
}) {
  const map = useMap();

  useEffect(() => {
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 100);
    return () => clearTimeout(timer);
  }, [map]);

  useEffect(() => {
    if (!selectable && markers.length > 0) {
      const validPoints = markers.filter(
        (m) => typeof m.latitude === 'number' && typeof m.longitude === 'number'
      );
      if (validPoints.length === 1) {
        map.setView([validPoints[0].latitude, validPoints[0].longitude], Math.max(zoom ?? 13, 14), {
          animate: true,
        });
        return;
      }
      if (validPoints.length > 1) {
        const bounds = L.latLngBounds(
          validPoints.map((m) => [m.latitude, m.longitude] as [number, number])
        );
        map.fitBounds(bounds, { padding: [48, 48], maxZoom: 15, animate: true });
        return;
      }
    }
    map.flyTo(center, zoom ?? map.getZoom(), { animate: true, duration: 1.0 });
  }, [center, zoom, markers, selectable, map]);

  return null;
}

function LeafletPicker({
  position,
  setPosition,
}: {
  position: [number, number];
  setPosition: (p: [number, number]) => void;
}) {
  useMapEvents({
    click(e) {
      setPosition([e.latlng.lat, e.latlng.lng]);
    },
  });

  const markerRef = useRef<L.Marker | null>(null);
  const eventHandlers = useMemo(
    () => ({
      dragend() {
        const marker = markerRef.current;
        if (marker) {
          const latLng = marker.getLatLng();
          setPosition([latLng.lat, latLng.lng]);
        }
      },
    }),
    [setPosition]
  );

  return (
    <Marker
      draggable={true}
      eventHandlers={eventHandlers}
      position={position}
      ref={markerRef}
      icon={leafletMarkerIcon}
    >
      <Popup>
        <div style={{ fontSize: '13px' }}>
          <b>Selected Location</b>
          <br />
          {position[0].toFixed(5)}, {position[1].toFixed(5)}
          <br />
          <small className="muted">Click map or drag pin to adjust</small>
        </div>
      </Popup>
    </Marker>
  );
}

export function CivicMap({
  center = JAIPUR_COORDINATES,
  zoom = 13,
  height = '350px',
  markers = [],
  selectable = false,
  selectedPosition,
  onLocationSelect,
  showLocateMe = true,
  onLocateSuccess,
}: CivicMapProps) {
  const cartoApiKey = import.meta.env.VITE_CARTO_BASEMAPS_API_KEY?.trim() || '';
  const [tileError, setTileError] = useState(false);
  const [locating, setLocating] = useState(false);
  const [internalCenter, setInternalCenter] = useState<[number, number]>(selectedPosition || center);
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number; accuracy?: number } | null>(null);

  const useCarto = Boolean(cartoApiKey) && !tileError;
  const tileUrl = useCarto ? `${CARTO_VOYAGER_BASE_URL}?key=${encodeURIComponent(cartoApiKey)}` : OSM_FALLBACK_URL;
  const tileAttribution = useCarto ? CARTO_ATTRIBUTION : OSM_ATTRIBUTION;

  useEffect(() => {
    if (selectedPosition) {
      setInternalCenter(selectedPosition);
    }
  }, [selectedPosition]);

  const reverseGeocode = useCallback(async (lat: number, lng: number) => {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}`,
        { headers: { 'Accept-Language': 'en' } }
      );
      if (res.ok) {
        const data = await res.json();
        return data.display_name || undefined;
      }
    } catch {
      // Ignore geocode error
    }
    return undefined;
  }, []);

  const locateMe = useCallback(() => {
    if (locating) return;
    if (!navigator.geolocation) {
      toast.error('Geolocation is not supported by your browser or device');
      return;
    }

    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (result) => {
        setLocating(false);
        const next: [number, number] = [result.coords.latitude, result.coords.longitude];
        setInternalCenter(next);
        setUserLocation({
          lat: result.coords.latitude,
          lng: result.coords.longitude,
          accuracy: result.coords.accuracy,
        });
        if (selectable && onLocationSelect) {
          onLocationSelect(next);
        }
        toast.success('Current location detected');

        const addr = await reverseGeocode(next[0], next[1]);
        if (onLocateSuccess) {
          onLocateSuccess(next, addr);
        }
      },
      (error) => {
        setLocating(false);
        let errorMsg = 'Could not retrieve your location';
        if (error.code === error.PERMISSION_DENIED) {
          errorMsg = 'Location permission denied. Please enable permission in your browser.';
        } else if (error.code === error.POSITION_UNAVAILABLE) {
          errorMsg = 'Location unavailable. Please check your network or GPS.';
        } else if (error.code === error.TIMEOUT) {
          errorMsg = 'Location request timed out. Please try again or select on the map.';
        }
        toast.error(errorMsg);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }, [locating, selectable, onLocationSelect, reverseGeocode, onLocateSuccess]);

  return (
    <div className="civic-map-container" style={{ width: '100%', position: 'relative' }}>
      {showLocateMe && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
          <button
            type="button"
            className="btn btn-outline btn-small"
            onClick={locateMe}
            disabled={locating}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            {locating ? <Loader2 size={15} className="spin" /> : <Crosshair size={15} />}
            {locating ? 'Detecting GPS...' : 'Use my location'}
          </button>
          {selectable && selectedPosition && (
            <span style={{ fontSize: '12px', color: '#64748b' }}>
              Selected: {selectedPosition[0].toFixed(5)}, {selectedPosition[1].toFixed(5)}
            </span>
          )}
        </div>
      )}

      {!cartoApiKey && (
        <div style={{ padding: '6px 12px', background: '#fef3c7', border: '1px solid #fde68a', borderRadius: '6px', fontSize: '12px', color: '#92400e', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <AlertCircle size={14} />
          <span>VITE_CARTO_BASEMAPS_API_KEY is not configured. Using OpenStreetMap fallback tiles.</span>
        </div>
      )}

      {cartoApiKey && tileError && (
        <div style={{ padding: '6px 12px', background: '#fff1f2', border: '1px solid #fecdd3', borderRadius: '6px', fontSize: '12px', color: '#9f1239', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <AlertCircle size={14} />
          <span>CARTO basemap tiles failed to load (check API key). Switched to OpenStreetMap fallback.</span>
        </div>
      )}

      <div style={{ height, width: '100%', borderRadius: '12px', overflow: 'hidden', border: '1px solid var(--border, #e2e8eb)', boxShadow: 'var(--shadow-sm, 0 1px 3px rgba(15, 41, 66, 0.06))' }}>
        <MapContainer center={internalCenter} zoom={zoom} scrollWheelZoom zoomControl style={{ width: '100%', height: '100%' }}>
          <TileLayer
            key={useCarto ? 'carto' : 'osm'}
            attribution={tileAttribution}
            url={tileUrl}
            eventHandlers={{
              tileerror: () => {
                if (useCarto) setTileError(true);
              },
            }}
          />
          <LeafletMapController center={internalCenter} zoom={zoom} markers={markers} selectable={selectable} />
          {selectable && (
            <LeafletPicker
              position={selectedPosition || internalCenter}
              setPosition={(coords) => {
                setInternalCenter(coords);
                if (onLocationSelect) onLocationSelect(coords);
              }}
            />
          )}
          {userLocation && (
            <>
              {userLocation.accuracy && (
                <Circle
                  center={[userLocation.lat, userLocation.lng]}
                  radius={Math.min(userLocation.accuracy, 500)}
                  pathOptions={{ color: '#2563eb', fillColor: '#3b82f6', fillOpacity: 0.15, weight: 1 }}
                />
              )}
              <CircleMarker
                center={[userLocation.lat, userLocation.lng]}
                radius={8}
                pathOptions={{ color: '#ffffff', fillColor: '#2563eb', fillOpacity: 1, weight: 3 }}
              >
                <Popup>
                  <div style={{ fontSize: '12px' }}>
                    <b>Your Current Location</b>
                    {userLocation.accuracy && (
                      <div>Accuracy: ±{Math.round(userLocation.accuracy)}m</div>
                    )}
                  </div>
                </Popup>
              </CircleMarker>
            </>
          )}
          {!selectable &&
            markers.map((item) => {
              if (typeof item.latitude !== 'number' || typeof item.longitude !== 'number') return null;
              const statusColor = /resolved|verified/i.test(item.status || '')
                ? '#059669'
                : /reject/i.test(item.status || '')
                  ? '#dc2626'
                  : /progress|assigned/i.test(item.status || '')
                    ? '#d97706'
                    : '#0f766e';
              return (
                <CircleMarker
                  key={item.id || `${item.latitude}-${item.longitude}`}
                  center={[item.latitude, item.longitude]}
                  radius={9}
                  pathOptions={{ color: '#ffffff', fillColor: statusColor, fillOpacity: 0.95, weight: 2 }}
                >
                  <Popup>
                    <div style={{ maxWidth: '230px', fontSize: '13px' }}>
                      {item.trackingNumber && (
                        <div style={{ fontSize: '11px', fontWeight: 700, color: '#0f766e', marginBottom: '2px' }}>
                          {item.trackingNumber}
                        </div>
                      )}
                      <b style={{ display: 'block', marginBottom: '4px' }}>{item.title || 'Complaint'}</b>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '6px' }}>
                        {item.status && (
                          <span style={{ fontSize: '11px', fontWeight: 800, padding: '2px 6px', borderRadius: '12px', background: '#dbeafe', color: '#1d4ed8' }}>
                            {item.status.replaceAll('_', ' ')}
                          </span>
                        )}
                        {item.category && (
                          <span style={{ fontSize: '11px', padding: '2px 6px', borderRadius: '12px', background: '#f1f5f9', color: '#475569' }}>
                            {item.category.replaceAll('_', ' ')}
                          </span>
                        )}
                        {item.priorityScore != null && (
                          <span style={{ fontSize: '11px', padding: '2px 6px', borderRadius: '12px', background: '#fef3c7', color: '#92400e' }}>
                            Priority {item.priorityScore}
                          </span>
                        )}
                      </div>
                      {item.address && <p style={{ margin: '4px 0', color: '#64748b', fontSize: '12px' }}>{item.address}</p>}
                      {item.id && (
                        <a href={`/complaints/${item.id}`} style={{ color: '#0f766e', fontWeight: 700, textDecoration: 'none' }}>
                          View details &rarr;
                        </a>
                      )}
                    </div>
                  </Popup>
                </CircleMarker>
              );
            })}
        </MapContainer>
      </div>
    </div>
  );
}
