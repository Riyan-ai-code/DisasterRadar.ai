import React, { useEffect, useRef, useState, useMemo } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { fetchGlobalLiveTelemetry, predictFloodRisk, fetchActualHighShelters, fetchNearestAuthorities } from '../services/api';

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const BASEMAPS = {
  satellite: {
    label: 'Satellite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 18
  },
  terrain: {
    label: 'Topo',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 18
  }
};

export default function RiskMap({ stations, onSelectStation, onOpenMiraMap, activeLocation }) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const baseLayerRef = useRef(null);
  const radarLayerRef = useRef(null);
  const activeMarkerRef = useRef(null);
  const probeMarkerRef = useRef(null);
  const infraLayersRef = useRef([]);
  const layersGroupRef = useRef({
    markers: [],
    redZones: [],
    yellowZones: [],
    blueZones: [],
    greenZones: []
  });

  const [visibleZones, setVisibleZones] = useState({
    red: true,
    yellow: true,
    blue: true,
    green: true
  });
  const [basemap, setBasemap] = useState('satellite');
  const [showRadar, setShowRadar] = useState(false);
  const [scopeMode, setScopeMode] = useState('local'); // 'local' (50km) | 'all'

  const initialLat = activeLocation?.lat || 12.9716;
  const initialLng = activeLocation?.lng || 77.5946;

  // Scope stations to Local (50 km) or All Stations so counts match visible zones
  const scopedStations = useMemo(() => {
    if (!Array.isArray(stations)) return [];
    if (scopeMode === 'all' || !activeLocation?.lat || !activeLocation?.lng) {
      return stations;
    }
    const local = stations.filter(s => {
      const lat = Number(s.lat);
      const lng = Number(s.lng);
      if (isNaN(lat) || isNaN(lng)) return false;
      return haversineKm(activeLocation.lat, activeLocation.lng, lat, lng) <= 50;
    });
    return local.length > 0 ? local : stations;
  }, [stations, scopeMode, activeLocation?.lat, activeLocation?.lng]);

  // Compute local median elevation so inland cities (e.g. Bengaluru ~920m) highlight low-lying drainage basins
  const localMedianElev = useMemo(() => {
    const elevs = scopedStations
      .map(s => Number(s.elev))
      .filter(v => !isNaN(v))
      .sort((a, b) => a - b);
    if (elevs.length === 0) return 25;
    return elevs[Math.floor(elevs.length / 2)];
  }, [scopedStations]);

  const isDrainageBasin = (s, elev) => {
    const name = (s.name || '').toLowerCase();
    const namedWater =
      name.includes('creek') ||
      name.includes('basin') ||
      name.includes('hooghly') ||
      name.includes('mithi') ||
      name.includes('lake') ||
      name.includes('river') ||
      name.includes('valley') ||
      name.includes('canal');
    return elev <= 25 || (localMedianElev - elev >= 12) || namedWater;
  };

  // Compute live station counts matching scopedStations
  const zoneCounts = useMemo(() => {
    let red = 0, yellow = 0, blue = 0, green = 0;
    scopedStations.forEach(s => {
      const prob = Number(s.prob || 0);
      const elev = Number(s.elev || 15);
      const isSevere = prob >= 60 || s.risk === 'severe' || s.risk === 'high';
      const isMod = (prob >= 30 && prob < 60) || s.risk === 'moderate';
      const isSafe = prob < 30 || elev > 50 || s.risk === 'low';

      if (isSevere) red++;
      else if (isMod) yellow++;
      else if (isSafe) green++;

      if (isDrainageBasin(s, elev)) blue++;
    });
    return { red, yellow, blue, green };
  }, [scopedStations, localMedianElev]);

  // 1. Initialize Map Instance & Click-to-Probe Handler
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [initialLat, initialLng],
      zoom: 11,
      minZoom: 4,
      maxBounds: [[-85, -180], [85, 180]],
      maxBoundsViscosity: 1.0,
      zoomControl: true,
      attributionControl: false
    });

    baseLayerRef.current = L.tileLayer(BASEMAPS.satellite.url, {
      maxZoom: BASEMAPS.satellite.maxZoom
    }).addTo(map);

    map.on('click', async (e) => {
      const { lat, lng } = e.latlng;
      if (probeMarkerRef.current) {
        probeMarkerRef.current.remove();
      }

      const probeIcon = L.divIcon({
        className: 'probe-pin',
        html: '<div style="width:14px;height:14px;border-radius:50%;background:#38bdf8;border:2px solid #fff;box-shadow:0 0 10px #38bdf8;"></div>',
        iconSize: [14, 14],
        iconAnchor: [7, 7]
      });

      const marker = L.marker([lat, lng], { icon: probeIcon }).addTo(map);
      probeMarkerRef.current = marker;
      marker.bindPopup('<div style="font-family:Inter,sans-serif;font-size:11px;color:#0f172a;">Probing live hydrology & flood risk...</div>').openPopup();

      try {
        const telem = await fetchGlobalLiveTelemetry(lat, lng);
        const r24 = Number(telem?.rainfall24h ?? 0);
        const r72 = Number(telem?.rainfall72h ?? 0);
        const elev = Number(telem?.elevation ?? 25);
        const pred = await predictFloodRisk({
          rainfall24h: r24,
          rainfall72h: r72,
          temperature: Number(telem?.temperature ?? 26),
          humidity: Number(telem?.humidity ?? 70),
          windSpeed: Number(telem?.windSpeed ?? 10),
          pressure: Number(telem?.pressure ?? 1012),
          elevation: elev,
          slope: Number(telem?.slope ?? 2.5),
          soilMoisture: telem?.soilMoisture,
          riverDischarge: telem?.riverDischarge,
          latitude: lat,
          longitude: lng,
          location: `${lat.toFixed(3)}, ${lng.toFixed(3)}`
        });
        const prob = Number(pred?.probability ?? 0).toFixed(1);
        const riskColor = Number(prob) >= 60 ? '#dc2626' : Number(prob) >= 30 ? '#ca8a04' : '#059669';
        marker.setPopupContent(`
          <div style="font-family:Inter,sans-serif;min-width:170px;color:#0f172a;">
            <div style="font-weight:800;font-size:12px;margin-bottom:4px;">📍 Point Risk Probe</div>
            <div style="font-size:11px;margin-bottom:2px;">Flood Risk: <strong style="color:${riskColor};">${prob}% (${pred?.riskLevel || 'LOW'})</strong></div>
            <div style="font-size:11px;color:#334155;">⛰️ Elevation: <strong>${Math.round(elev)}m MSL</strong></div>
            <div style="font-size:11px;color:#334155;">🌧️ 24h Rain: <strong>${r24.toFixed(1)} mm</strong></div>
          </div>
        `);
      } catch {
        marker.setPopupContent('<div style="font-family:Inter,sans-serif;font-size:11px;color:#b91c1c;">Unable to probe live telemetry for this point.</div>');
      }
    });

    mapInstanceRef.current = map;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  // 1b. Switch Basemap Tiles
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    if (baseLayerRef.current) {
      baseLayerRef.current.remove();
    }
    const cfg = BASEMAPS[basemap] || BASEMAPS.satellite;
    baseLayerRef.current = L.tileLayer(cfg.url, { maxZoom: cfg.maxZoom }).addTo(map);
    baseLayerRef.current.bringToBack();
  }, [basemap]);

  // 1c. Toggle Live RainViewer Precipitation Radar Overlay
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    if (radarLayerRef.current) {
      radarLayerRef.current.remove();
      radarLayerRef.current = null;
    }
    if (!showRadar) return;

    let cancelled = false;
    fetch('https://api.rainviewer.com/public/weather-maps.json')
      .then(r => r.json())
      .then(data => {
        if (cancelled || !mapInstanceRef.current) return;
        const frames = data?.radar?.past || [];
        const latest = frames[frames.length - 1];
        if (latest?.path) {
          radarLayerRef.current = L.tileLayer(
            `https://tilecache.rainviewer.com${latest.path}/256/{z}/{x}/{y}/2/1_1.png`,
            { opacity: 0.55, zIndex: 400 }
          ).addTo(mapInstanceRef.current);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [showRadar]);

  // 2. Pan to activeLocation whenever it changes (without auto-opening popup)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !activeLocation?.lat || !activeLocation?.lng) return;
    if (scopeMode === 'local') {
      map.flyTo([activeLocation.lat, activeLocation.lng], 11, { duration: 0.8 });
    }

    if (activeMarkerRef.current) {
      activeMarkerRef.current.remove();
    }

    const activeIcon = L.divIcon({
      className: 'active-loc-beacon',
      html: `
        <div style="position:relative; width:34px; height:34px; display:flex; align-items:center; justify-content:center;">
          <div style="position:absolute; width:34px; height:34px; border-radius:50%; background:#38bdf8; opacity:0.35; animation:pulse 1.8s infinite;"></div>
          <div style="width:14px; height:14px; border-radius:50%; background:#0284c7; border:2.5px solid #ffffff; box-shadow:0 0 12px #38bdf8;"></div>
        </div>
      `,
      iconSize: [34, 34],
      iconAnchor: [17, 17]
    });

    activeMarkerRef.current = L.marker([activeLocation.lat, activeLocation.lng], { icon: activeIcon })
      .addTo(map)
      .bindTooltip(`📍 ${activeLocation.name}`, { direction: 'top', offset: [0, -12] });
  }, [activeLocation?.lat, activeLocation?.lng, activeLocation?.name, scopeMode]);

  // 2b. Overlay Nearest High-Ground Shelters & Nearest Emergency Authority
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !activeLocation?.lat || !activeLocation?.lng) return;

    let cancelled = false;
    infraLayersRef.current.forEach(l => l.remove());
    infraLayersRef.current = [];

    Promise.all([
      fetchActualHighShelters(activeLocation.lat, activeLocation.lng, activeLocation.name || '').catch(() => []),
      fetchNearestAuthorities(activeLocation.lat, activeLocation.lng, activeLocation.name || '').catch(() => [])
    ]).then(([shelters, authorities]) => {
      if (cancelled || !mapInstanceRef.current) return;

      (shelters || []).slice(0, 3).forEach((s) => {
        if (!s.lat || !s.lng) return;
        const icon = L.divIcon({
          className: 'exec-shelter-pin',
          html: '<div style="background:#059669;border:2px solid #fff;width:22px;height:22px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,0.5);">🏛️</div>',
          iconSize: [22, 22],
          iconAnchor: [11, 11]
        });
        const m = L.marker([s.lat, s.lng], { icon })
          .addTo(mapInstanceRef.current)
          .bindPopup(`<div style="font-family:Inter,sans-serif;font-size:11px;color:#0f172a;"><strong>🏛️ ${s.name}</strong><br/>${s.type}<br/>⛰️ ${s.elevation}m MSL ${s.relativeElevationM != null ? `(${s.relativeElevationM >= 0 ? '+' : ''}${s.relativeElevationM}m vs you)` : ''}</div>`);
        infraLayersRef.current.push(m);
      });

      const nearestAuth = (authorities || [])[0];
      if (nearestAuth?.lat && nearestAuth?.lng) {
        const aIcon = L.divIcon({
          className: 'exec-auth-pin',
          html: '<div style="background:#dc2626;border:2px solid #fff;width:22px;height:22px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,0.5);">🚨</div>',
          iconSize: [22, 22],
          iconAnchor: [11, 11]
        });
        const am = L.marker([nearestAuth.lat, nearestAuth.lng], { icon: aIcon })
          .addTo(mapInstanceRef.current)
          .bindPopup(`<div style="font-family:Inter,sans-serif;font-size:11px;color:#0f172a;"><strong>🚨 ${nearestAuth.name}</strong><br/>${nearestAuth.type} • ${nearestAuth.distanceKm} km<br/>📞 ${nearestAuth.contact}</div>`);
        infraLayersRef.current.push(am);
      }
    });

    return () => {
      cancelled = true;
      infraLayersRef.current.forEach(l => l.remove());
      infraLayersRef.current = [];
    };
  }, [activeLocation?.lat, activeLocation?.lng, activeLocation?.name]);

  // 3. Render Dynamic 4-Zones and Station Markers
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !Array.isArray(scopedStations) || scopedStations.length === 0) return;

    Object.values(layersGroupRef.current).forEach(group => {
      group.forEach(layer => layer.remove());
    });
    layersGroupRef.current = { markers: [], redZones: [], yellowZones: [], blueZones: [], greenZones: [] };

    const boundsLayers = [];
    const lowElevPoints = [];

    scopedStations.forEach(station => {
      const prob = Number(station.prob || 0);
      const elev = Number(station.elev || 15);
      const depth = Number(station.inundationDepthMeters || 0);
      const lat = Number(station.lat);
      const lng = Number(station.lng);

      if (isNaN(lat) || isNaN(lng)) return;

      const isSevere = prob >= 60 || station.risk === 'severe' || station.risk === 'high';
      const isModerate = (prob >= 30 && prob < 60) || station.risk === 'moderate';
      const isSafe = prob < 30 || elev > 50 || station.risk === 'low';
      const isWaterPath = isDrainageBasin(station, elev);

      if (isWaterPath) {
        lowElevPoints.push([lat, lng]);
      }

      if (isSevere && visibleZones.red) {
        const redRadius = Math.max(1800, Math.min(5200, prob * 48 + depth * 750));
        const redCircle = L.circle([lat, lng], {
          radius: redRadius,
          color: '#dc2626',
          fillColor: '#ef4444',
          fillOpacity: 0.32,
          weight: 2,
          dashArray: '5, 5'
        }).addTo(map);
        redCircle.bindTooltip(
          `<div style="font-family:Inter,sans-serif;font-size:11px;font-weight:700;color:#b91c1c;">🔴 RED ZONE: Critical Hazard (${prob}%)<br/><span style="font-size:10px;font-weight:500;color:#475569;">Depth: ${depth.toFixed(2)}m</span></div>`,
          { sticky: true }
        );
        layersGroupRef.current.redZones.push(redCircle);
        boundsLayers.push(redCircle);
      }

      if (isModerate && visibleZones.yellow) {
        const yellowRadius = Math.max(2200, prob * 45);
        const yellowCircle = L.circle([lat, lng], {
          radius: yellowRadius,
          color: '#ca8a04',
          fillColor: '#facc15',
          fillOpacity: 0.24,
          weight: 1.8
        }).addTo(map);
        yellowCircle.bindTooltip(
          `<div style="font-family:Inter,sans-serif;font-size:11px;font-weight:700;color:#854d0e;">🟡 YELLOW ZONE: Advisory (${prob}%)</div>`,
          { sticky: true }
        );
        layersGroupRef.current.yellowZones.push(yellowCircle);
        boundsLayers.push(yellowCircle);
      }

      if (isWaterPath && visibleZones.blue) {
        const blueBuffer = L.circle([lat, lng], {
          radius: 2000,
          color: '#0284c7',
          fillColor: '#38bdf8',
          fillOpacity: 0.26,
          weight: 1.5,
          dashArray: '3, 4'
        }).addTo(map);
        blueBuffer.bindTooltip(
          `<div style="font-family:Inter,sans-serif;font-size:11px;font-weight:700;color:#0369a1;">🔵 BLUE ZONE: Drainage / Low Basin (${elev.toFixed(0)}m)</div>`,
          { sticky: true }
        );
        layersGroupRef.current.blueZones.push(blueBuffer);
      }

      if (isSafe && visibleZones.green) {
        const greenRadius = Math.max(2400, Math.min(5000, elev * 4.0));
        const greenCircle = L.circle([lat, lng], {
          radius: greenRadius,
          color: '#059669',
          fillColor: '#10b981',
          fillOpacity: 0.16,
          weight: 1.6
        }).addTo(map);
        greenCircle.bindTooltip(
          `<div style="font-family:Inter,sans-serif;font-size:11px;font-weight:700;color:#047857;">🟢 GREEN ZONE: Low Risk (${prob}% • ${elev.toFixed(0)}m)</div>`,
          { sticky: true }
        );
        layersGroupRef.current.greenZones.push(greenCircle);
        boundsLayers.push(greenCircle);
      }

      let markerColor = '#10b981';
      if (isSevere) markerColor = '#ef4444';
      else if (isModerate) markerColor = '#eab308';
      else if (isWaterPath) markerColor = '#0284c7';

      const customIcon = L.divIcon({
        className: 'custom-leaflet-marker',
        html: `<div style="width: 14px; height: 14px; border-radius: 50%; background-color: ${markerColor}; border: 2.5px solid #ffffff; box-shadow: 0 2px 6px rgba(0,0,0,0.4); cursor: pointer;"></div>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7]
      });

      const marker = L.marker([lat, lng], { icon: customIcon }).addTo(map);
      const popupDiv = document.createElement('div');
      popupDiv.style.fontFamily = 'Inter, sans-serif';
      popupDiv.style.minWidth = '180px';
      const isSim = (station.status || '').toUpperCase() === 'SIMULATED';

      popupDiv.innerHTML = `
        <div style="font-weight: 700; font-size: 0.88rem; color: #0f172a; margin-bottom: 3px; display:flex; justify-content:space-between; align-items:center;">
          <span>${station.name}</span>
          <span style="font-size: 9px; padding: 1px 5px; border-radius: 3px; font-weight: 800; background: ${isSim ? '#fef3c7' : '#d1fae5'}; color: ${isSim ? '#b45309' : '#047857'};">
            ${isSim ? 'SIMULATED' : 'LIVE'}
          </span>
        </div>
        <div style="font-size: 0.76rem; color: #475569; margin-bottom: 2px;">
          Risk: <strong style="color: ${markerColor}; text-transform: uppercase;">${station.risk || 'EVAL'}</strong> (${prob}%)
        </div>
        <div style="font-size: 0.72rem; color: #334155; margin-bottom: 2px;">
          🌊 Inundation Depth: <strong>${depth.toFixed(2)}m</strong>
        </div>
        <div style="font-size: 0.72rem; color: #334155; margin-bottom: 2px;">
          ⛰️ Elevation: <strong>${elev.toFixed(0)}m</strong>
        </div>
        <div style="font-size: 0.68rem; color: #94a3b8; margin-bottom: 6px;">
          📡 ${station.source || 'Open-Meteo & Copernicus'}
        </div>
      `;

      const loadBtn = document.createElement('button');
      loadBtn.innerText = 'Load Parameters';
      loadBtn.style.cssText = 'width: 100%; padding: 5px 8px; font-size: 0.72rem; font-weight: 600; background: #0284c7; color: white; border: none; border-radius: 4px; cursor: pointer;';
      loadBtn.onclick = () => {
        onSelectStation(station);
        marker.closePopup();
      };

      popupDiv.appendChild(loadBtn);
      marker.bindPopup(popupDiv);

      layersGroupRef.current.markers.push(marker);
      boundsLayers.push(marker);
    });

    if (visibleZones.blue && lowElevPoints.length >= 2) {
      for (let i = 0; i < lowElevPoints.length - 1; i++) {
        const p1 = lowElevPoints[i];
        const p2 = lowElevPoints[i + 1];
        if (Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) < 1.2) {
          const streamLine = L.polyline([p1, p2], {
            color: '#0284c7',
            weight: 3.5,
            opacity: 0.65,
            dashArray: '6, 8'
          }).addTo(map);
          layersGroupRef.current.blueZones.push(streamLine);
        }
      }
    }

    if (boundsLayers.length > 0 && scopeMode === 'all') {
      try {
        const group = L.featureGroup(boundsLayers);
        map.fitBounds(group.getBounds().pad(0.12), { maxZoom: 11 });
      } catch {}
    } else if (activeLocation?.lat && activeLocation?.lng) {
      map.setView([activeLocation.lat, activeLocation.lng], 11);
    }

    return () => {
      Object.values(layersGroupRef.current).forEach(group => {
        group.forEach(layer => layer.remove());
      });
    };
  }, [scopedStations, onSelectStation, visibleZones, scopeMode, localMedianElev]);

  const toggleZone = (zoneKey) => {
    setVisibleZones(prev => ({ ...prev, [zoneKey]: !prev[zoneKey] }));
  };

  const handleRecenter = () => {
    if (mapInstanceRef.current && activeLocation?.lat && activeLocation?.lng) {
      setScopeMode('local');
      mapInstanceRef.current.flyTo([activeLocation.lat, activeLocation.lng], 11, { duration: 0.7 });
    }
  };

  return (
    <div className="card map-card" id="riskMapCard">
      <div className="map-card-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="card-title" style={{ marginBottom: 0 }}>4-Zone Risk Map</span>
          <button
            onClick={() => setScopeMode(prev => (prev === 'local' ? 'all' : 'local'))}
            style={{
              fontSize: '0.66rem',
              color: '#38bdf8',
              background: 'rgba(56,189,248,0.12)',
              padding: '2px 8px',
              borderRadius: '12px',
              border: '1px solid rgba(56,189,248,0.3)',
              fontWeight: 700,
              cursor: 'pointer'
            }}
            title="Toggle between Local 50km radius and All monitored stations"
          >
            {scopeMode === 'local' ? 'Local (50 km)' : 'All Stations'}
          </button>
        </div>

        {/* Dynamic Zone Filter Badges */}
        <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
          {[
            { key: 'red', label: `Red (${zoneCounts.red})`, color: '#ef4444', activeColor: '#f87171', bg: 'rgba(239, 68, 68, 0.22)' },
            { key: 'yellow', label: `Yellow (${zoneCounts.yellow})`, color: '#eab308', activeColor: '#fde047', bg: 'rgba(234, 179, 8, 0.22)' },
            { key: 'blue', label: `Blue (${zoneCounts.blue})`, color: '#0284c7', activeColor: '#38bdf8', bg: 'rgba(2, 132, 199, 0.25)' },
            { key: 'green', label: `Green (${zoneCounts.green})`, color: '#10b981', activeColor: '#34d399', bg: 'rgba(16, 185, 129, 0.22)' }
          ].map(z => (
            <button
              key={z.key}
              onClick={() => toggleZone(z.key)}
              style={{
                background: visibleZones[z.key] ? z.bg : 'rgba(255, 255, 255, 0.05)',
                color: visibleZones[z.key] ? z.activeColor : '#64748b',
                border: `1px solid ${visibleZones[z.key] ? z.color : 'rgba(255, 255, 255, 0.1)'}`,
                borderRadius: '6px',
                padding: '2px 7px',
                fontSize: '0.68rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: z.color }}></span>
              {z.label}
            </button>
          ))}
        </div>

        {/* Basemap, Radar & 3D Globe Controls */}
        <div style={{ display: 'flex', gap: '5px', alignItems: 'center', flexWrap: 'wrap' }}>
          {Object.entries(BASEMAPS).map(([k, cfg]) => (
            <button
              key={k}
              onClick={() => setBasemap(k)}
              style={{
                background: basemap === k ? '#0284c7' : '#0f172a',
                color: basemap === k ? '#ffffff' : '#94a3b8',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '5px',
                padding: '2px 7px',
                fontSize: '0.66rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              {cfg.label}
            </button>
          ))}
          <button
            onClick={() => setShowRadar(v => !v)}
            style={{
              background: showRadar ? 'rgba(56, 189, 248, 0.22)' : '#0f172a',
              color: showRadar ? '#38bdf8' : '#94a3b8',
              border: `1px solid ${showRadar ? '#38bdf8' : 'rgba(255,255,255,0.12)'}`,
              borderRadius: '5px',
              padding: '2px 7px',
              fontSize: '0.66rem',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            🌧️ Radar
          </button>
          <button
            onClick={handleRecenter}
            style={{
              background: '#0f172a',
              color: '#cbd5e1',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: '5px',
              padding: '2px 7px',
              fontSize: '0.66rem',
              fontWeight: 600,
              cursor: 'pointer'
            }}
            title="Recenter on active location"
          >
            🎯
          </button>
          <button
            onClick={onOpenMiraMap}
            style={{
              background: '#0e172a',
              color: '#38bdf8',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              borderRadius: '6px',
              padding: '3px 9px',
              fontSize: '0.72rem',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '5px'
            }}
          >
            <span>3D Globe Radar</span>
            <span>→</span>
          </button>
        </div>
      </div>

      <div className="map-container-wrapper" style={{ position: 'relative' }}>
        <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />

        {/* Unobtrusive Active Target Pill (Click-anywhere hint) */}
        {activeLocation?.name && (
          <div style={{
            position: 'absolute',
            top: '10px',
            left: '50px',
            zIndex: 800,
            background: 'rgba(11, 17, 32, 0.85)',
            backdropFilter: 'blur(6px)',
            border: '1px solid rgba(56, 189, 248, 0.3)',
            borderRadius: '6px',
            padding: '4px 10px',
            fontSize: '0.70rem',
            color: '#e2e8f0',
            pointerEvents: 'none'
          }}>
            📍 <strong style={{ color: '#38bdf8' }}>{activeLocation.name}</strong> • Click anywhere to probe risk
          </div>
        )}

        {(!stations || stations.length === 0) && (
          <div style={{
            position: 'absolute',
            inset: 0,
            background: 'rgba(11, 17, 32, 0.88)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            color: '#f8fafc',
            textAlign: 'center',
            padding: '20px'
          }}>
            <div style={{
              width: '38px',
              height: '38px',
              border: '3px solid rgba(56, 189, 248, 0.2)',
              borderTop: '3px solid #38bdf8',
              borderRadius: '50%',
              animation: 'spin 1s linear infinite',
              marginBottom: '12px'
            }} />
            <strong style={{ fontSize: '0.85rem', color: '#f8fafc', letterSpacing: '0.4px' }}>
              INGESTING REAL-TIME REGIONAL HYDRO-STATIONS
            </strong>
            <span style={{ fontSize: '0.74rem', color: '#94a3b8', marginTop: '4px' }}>
              Querying multi-station precipitation, Copernicus DEM and dynamic 4-zone synthesis...
            </span>
          </div>
        )}

        {/* Dynamic 4-Zone Floating Legend */}
        <div className="map-legend-box" style={{ background: 'rgba(11, 17, 32, 0.88)', backdropFilter: 'blur(8px)', border: '1px solid rgba(56, 189, 248, 0.25)', borderRadius: '8px', padding: '8px 12px' }}>
          <div className="legend-title" style={{ fontSize: '0.72rem', fontWeight: 800, color: '#f8fafc', marginBottom: '6px', letterSpacing: '0.04em' }}>
            DYNAMIC DISASTER ZONES
          </div>
          <div className="legend-items" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div className="legend-item" style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.70rem', color: '#f87171' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#ef4444', boxShadow: '0 0 6px #ef4444' }}></span>
              <span><strong>Red:</strong> Critical Inundation (&gt;60%)</span>
            </div>
            <div className="legend-item" style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.70rem', color: '#fde047' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#eab308', boxShadow: '0 0 6px #eab308' }}></span>
              <span><strong>Yellow:</strong> Warning & Waterlog (30-60%)</span>
            </div>
            <div className="legend-item" style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.70rem', color: '#38bdf8' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#0284c7', boxShadow: '0 0 6px #0284c7' }}></span>
              <span><strong>Blue:</strong> Hydrology & Low Basin</span>
            </div>
            <div className="legend-item" style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.70rem', color: '#34d399' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10b981', boxShadow: '0 0 6px #10b981' }}></span>
              <span><strong>Green:</strong> Safe High-Ground Haven (&lt;30%)</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
