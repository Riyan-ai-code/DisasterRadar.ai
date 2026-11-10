import React, { useEffect, useRef, useState, useMemo } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export default function RiskMap({ stations, onSelectStation, onOpenMiraMap, activeLocation }) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const activeMarkerRef = useRef(null);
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

  const initialLat = activeLocation?.lat || 12.9716;
  const initialLng = activeLocation?.lng || 77.5946;

  // Compute live station counts per dynamic zone
  const zoneCounts = useMemo(() => {
    if (!Array.isArray(stations)) return { red: 0, yellow: 0, blue: 0, green: 0 };
    let red = 0, yellow = 0, blue = 0, green = 0;
    stations.forEach(s => {
      const prob = Number(s.prob || 0);
      const elev = Number(s.elev || 15);
      const isSevere = prob >= 60 || s.risk === 'severe' || s.risk === 'high';
      const isMod = (prob >= 30 && prob < 60) || s.risk === 'moderate';
      const isSafe = prob < 30 || elev > 50 || s.risk === 'low';

      if (isSevere) red++;
      else if (isMod) yellow++;
      else if (isSafe) green++;

      if (elev <= 25 || (s.name && (s.name.toLowerCase().includes('creek') || s.name.toLowerCase().includes('basin') || s.name.toLowerCase().includes('hooghly') || s.name.toLowerCase().includes('mithi')))) {
        blue++;
      }
    });
    return { red, yellow, blue, green };
  }, [stations]);

  // 1. Initialize Map Instance
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapInstanceRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [initialLat, initialLng],
      zoom: 11,
      zoomControl: true,
      attributionControl: false
    });

    // Dark-mode satellite compatible OpenStreetMap base
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);

    mapInstanceRef.current = map;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  // 2. Pan to activeLocation whenever it changes
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !activeLocation || !activeLocation.lat || !activeLocation.lng) return;
    map.flyTo([activeLocation.lat, activeLocation.lng], 11, { duration: 1.0 });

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
      .bindPopup(`<strong>📍 Active Target Location</strong><br/>${activeLocation.name}`)
      .openPopup();
  }, [activeLocation?.lat, activeLocation?.lng, activeLocation?.name]);

  // 3. Render Dynamic 4-Zones and Station Markers
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !Array.isArray(stations) || stations.length === 0) return;

    // Clean up previously rendered layers
    Object.values(layersGroupRef.current).forEach(group => {
      group.forEach(layer => layer.remove());
    });
    layersGroupRef.current = { markers: [], redZones: [], yellowZones: [], blueZones: [], greenZones: [] };

    const boundsLayers = [];

    // Drainage channel coordinate chains for blue hydrological corridors
    const lowElevPoints = [];

    stations.forEach(station => {
      const prob = Number(station.prob || 0);
      const elev = Number(station.elev || 15);
      const depth = Number(station.inundationDepthMeters || 0);
      const lat = Number(station.lat);
      const lng = Number(station.lng);

      if (isNaN(lat) || isNaN(lng)) return;

      const isSevere = prob >= 60 || station.risk === 'severe' || station.risk === 'high';
      const isModerate = (prob >= 30 && prob < 60) || station.risk === 'moderate';
      const isSafe = prob < 30 || elev > 50 || station.risk === 'low';
      const isWaterPath = elev <= 25 || (station.name && (station.name.toLowerCase().includes('creek') || station.name.toLowerCase().includes('basin') || station.name.toLowerCase().includes('hooghly') || station.name.toLowerCase().includes('mithi')));

      if (isWaterPath) {
        lowElevPoints.push([lat, lng]);
      }

      // --- 🔴 DYNAMIC RED ZONE (Critical / Evacuation) ---
      if (isSevere && visibleZones.red) {
        const redRadius = Math.max(1800, Math.min(5200, prob * 48 + depth * 750));
        
        // Hazard core buffer
        const redCircle = L.circle([lat, lng], {
          radius: redRadius,
          color: '#dc2626',
          fillColor: '#ef4444',
          fillOpacity: 0.32,
          weight: 2,
          dashArray: '5, 5'
        }).addTo(map);

        redCircle.bindTooltip(`
          <div style="font-family:Inter,sans-serif; font-size:11px; font-weight:700; color:#b91c1c;">
            🔴 RED ZONE: Critical Flood Hazard (${prob}%)<br/>
            <span style="font-size:10px; font-weight:500; color:#475569;">Depth: ${depth.toFixed(2)}m • Mandatory Evacuation</span>
          </div>
        `, { sticky: true });

        // Outer pulsing perimeter ring
        const outerRing = L.circle([lat, lng], {
          radius: redRadius * 1.35,
          color: '#ef4444',
          fillColor: '#f87171',
          fillOpacity: 0.10,
          weight: 1.5
        }).addTo(map);

        layersGroupRef.current.redZones.push(redCircle, outerRing);
        boundsLayers.push(redCircle);
      }

      // --- 🟡 DYNAMIC YELLOW ZONE (Moderate / Warning) ---
      if (isModerate && visibleZones.yellow) {
        const yellowRadius = Math.max(2200, prob * 45);
        const yellowCircle = L.circle([lat, lng], {
          radius: yellowRadius,
          color: '#ca8a04',
          fillColor: '#facc15',
          fillOpacity: 0.22,
          weight: 1.8
        }).addTo(map);

        yellowCircle.bindTooltip(`
          <div style="font-family:Inter,sans-serif; font-size:11px; font-weight:700; color:#854d0e;">
            🟡 YELLOW ZONE: Waterlogging Advisory (${prob}%)<br/>
            <span style="font-size:10px; font-weight:500; color:#475569;">Heightened flood readiness • Caution</span>
          </div>
        `, { sticky: true });

        layersGroupRef.current.yellowZones.push(yellowCircle);
        boundsLayers.push(yellowCircle);
      }

      // --- 🔵 DYNAMIC BLUE ZONE (Hydrological / Drainage Channels) ---
      if (isWaterPath && visibleZones.blue) {
        const blueBuffer = L.circle([lat, lng], {
          radius: 2000,
          color: '#0284c7',
          fillColor: '#38bdf8',
          fillOpacity: 0.25,
          weight: 1.5,
          dashArray: '3, 4'
        }).addTo(map);

        blueBuffer.bindTooltip(`
          <div style="font-family:Inter,sans-serif; font-size:11px; font-weight:700; color:#0369a1;">
            🔵 BLUE ZONE: Drainage / Water Flow Basin<br/>
            <span style="font-size:10px; font-weight:500; color:#475569;">Elevation: ${elev.toFixed(0)}m • Natural runoff channel</span>
          </div>
        `, { sticky: true });

        layersGroupRef.current.blueZones.push(blueBuffer);
      }

      // --- 🟢 DYNAMIC GREEN ZONE (Safe High-Ground Haven) ---
      if (isSafe && visibleZones.green) {
        const greenRadius = Math.max(2600, Math.min(6000, elev * 4.5));
        const greenCircle = L.circle([lat, lng], {
          radius: greenRadius,
          color: '#059669',
          fillColor: '#10b981',
          fillOpacity: 0.18,
          weight: 1.8
        }).addTo(map);

        greenCircle.bindTooltip(`
          <div style="font-family:Inter,sans-serif; font-size:11px; font-weight:700; color:#047857;">
            🟢 GREEN ZONE: Safe High-Ground Haven<br/>
            <span style="font-size:10px; font-weight:500; color:#475569;">Risk: ${prob}% • Elevation: ${elev.toFixed(0)}m • Designated Assembly</span>
          </div>
        `, { sticky: true });

        layersGroupRef.current.greenZones.push(greenCircle);
        boundsLayers.push(greenCircle);
      }

      // --- STATION MARKER PIN ---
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

      // Interactive Station Detail Popup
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

    // Draw Blue Water Drainage Conduits connecting adjacent low-lying stations
    if (visibleZones.blue && lowElevPoints.length >= 2) {
      for (let i = 0; i < lowElevPoints.length - 1; i++) {
        const p1 = lowElevPoints[i];
        const p2 = lowElevPoints[i + 1];
        // Only connect if reasonably close (< 120km)
        const dist = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
        if (dist < 1.2) {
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

    if (boundsLayers.length > 0) {
      if (activeLocation && activeLocation.lat && activeLocation.lng) {
        map.setView([activeLocation.lat, activeLocation.lng], 11);
      } else {
        try {
          const group = L.featureGroup(boundsLayers);
          map.fitBounds(group.getBounds().pad(0.12));
        } catch (err) {}
      }
    }

    return () => {
      Object.values(layersGroupRef.current).forEach(group => {
        group.forEach(layer => layer.remove());
      });
    };
  }, [stations, onSelectStation, activeLocation, visibleZones]);

  const toggleZone = (zoneKey) => {
    setVisibleZones(prev => ({ ...prev, [zoneKey]: !prev[zoneKey] }));
  };

  return (
    <div className="card map-card" id="riskMapCard">
      <div className="map-card-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="card-title" style={{ marginBottom: 0 }}>4-Zone Risk Map</span>
          <span style={{ fontSize: '0.68rem', color: '#94a3b8', background: 'rgba(56,189,248,0.12)', padding: '2px 8px', borderRadius: '12px', border: '1px solid rgba(56,189,248,0.25)', fontWeight: 600 }}>
            Dynamic Hydrology
          </span>
        </div>

        {/* Dynamic Zone Filter Badges */}
        <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
          <button
            onClick={() => toggleZone('red')}
            style={{
              background: visibleZones.red ? 'rgba(239, 68, 68, 0.22)' : 'rgba(255, 255, 255, 0.05)',
              color: visibleZones.red ? '#f87171' : '#64748b',
              border: `1px solid ${visibleZones.red ? '#ef4444' : 'rgba(255, 255, 255, 0.1)'}`,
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
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ef4444' }}></span>
            Red ({zoneCounts.red})
          </button>

          <button
            onClick={() => toggleZone('yellow')}
            style={{
              background: visibleZones.yellow ? 'rgba(234, 179, 8, 0.22)' : 'rgba(255, 255, 255, 0.05)',
              color: visibleZones.yellow ? '#fde047' : '#64748b',
              border: `1px solid ${visibleZones.yellow ? '#eab308' : 'rgba(255, 255, 255, 0.1)'}`,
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
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#eab308' }}></span>
            Yellow ({zoneCounts.yellow})
          </button>

          <button
            onClick={() => toggleZone('blue')}
            style={{
              background: visibleZones.blue ? 'rgba(2, 132, 199, 0.25)' : 'rgba(255, 255, 255, 0.05)',
              color: visibleZones.blue ? '#38bdf8' : '#64748b',
              border: `1px solid ${visibleZones.blue ? '#0284c7' : 'rgba(255, 255, 255, 0.1)'}`,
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
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#0284c7' }}></span>
            Blue ({zoneCounts.blue})
          </button>

          <button
            onClick={() => toggleZone('green')}
            style={{
              background: visibleZones.green ? 'rgba(16, 185, 129, 0.22)' : 'rgba(255, 255, 255, 0.05)',
              color: visibleZones.green ? '#34d399' : '#64748b',
              border: `1px solid ${visibleZones.green ? '#10b981' : 'rgba(255, 255, 255, 0.1)'}`,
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
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10b981' }}></span>
            Green ({zoneCounts.green})
          </button>
        </div>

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

      <div className="map-container-wrapper" style={{ position: 'relative' }}>
        <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />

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
              <span><strong>Blue:</strong> Hydrology & Drainage Flow</span>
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
