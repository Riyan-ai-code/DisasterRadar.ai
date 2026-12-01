import React from 'react';

export default function ExecutiveLiveBriefing({
  params,
  prediction,
  homeLocation,
  activeLocation,
  locationTab = 'myLocation',
  onSwitchToMyLocation,
  onRefreshLive,
  isLoading,
  onOpenPredictStudio,
  onOpenEvacuation,
  onOpenCyclone
}) {
  const r24 = Number(params?.rainfall24h ?? 0).toFixed(1);
  const r72 = Number(params?.rainfall72h ?? 0).toFixed(1);
  const elev = Math.round(Number(params?.elevation ?? 0));
  const slope = Number(params?.slope ?? 0).toFixed(1);
  const temp = Number(params?.temperature ?? 0).toFixed(1);
  const hum = Math.round(Number(params?.humidity ?? 0));
  const press = Math.round(Number(params?.pressure ?? 1012));

  const soilVal = params?.soilMoisture ?? prediction?.soilMoisture;
  const riverVal = params?.riverDischarge ?? prediction?.riverDischarge;
  const rfProb = prediction?.rfProbability ?? prediction?.rf_probability;
  const xgbProb = prediction?.xgbProbability ?? prediction?.xgb_probability;

  const tiles = [
    {
      label: 'Rainfall (24h / 72h)',
      value: `${r24} / ${r72} mm`,
      sub: Number(r24) >= 50 ? 'Heavy precipitation band' : Number(r24) >= 10 ? 'Active rainband' : 'Dry / light trace',
      accent: Number(r24) >= 50 ? '#ef4444' : Number(r24) >= 10 ? '#38bdf8' : '#10b981'
    },
    {
      label: 'Soil Saturation (0–1cm)',
      value: soilVal !== undefined && soilVal !== null ? `${Number(soilVal).toFixed(3)} m³/m³` : 'Synced (Live)',
      sub: 'Open-Meteo Land Surface',
      accent: '#38bdf8'
    },
    {
      label: 'River Discharge (GloFAS)',
      value: riverVal !== undefined && riverVal !== null ? `${Number(riverVal).toFixed(1)} m³/s` : 'Synced (Live)',
      sub: 'Copernicus Flood API',
      accent: '#818cf8'
    },
    {
      label: 'Elevation & Slope',
      value: `${elev} m MSL`,
      sub: `${slope}° terrain gradient (DEM)`,
      accent: elev <= 15 ? '#f59e0b' : '#10b981'
    },
    {
      label: 'Atmospheric State',
      value: `${temp}°C • ${hum}% RH`,
      sub: `Surface Pressure: ${press} hPa`,
      accent: '#94a3b8'
    },
    {
      label: 'Ensemble Split (RF / XGB)',
      value: rfProb !== undefined && xgbProb !== undefined
        ? `${Math.round(rfProb)}% / ${Math.round(xgbProb)}%`
        : `${Math.round(prediction?.probability ?? 0)}% Combined`,
      sub: '60% Random Forest + 40% XGBoost',
      accent: '#34d399'
    }
  ];

  return (
    <section
      className="card"
      style={{
        background: '#0b1120',
        border: '1px solid rgba(56, 189, 248, 0.2)',
        borderRadius: '14px',
        padding: '18px',
        boxShadow: '0 8px 30px rgba(0, 0, 0, 0.45)'
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '0.72rem', fontWeight: 800, letterSpacing: '0.08em', color: '#38bdf8', textTransform: 'uppercase' }}>
              Live Hydrological Briefing
            </span>
            <span style={{
              fontSize: '0.62rem',
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: '4px',
              background: locationTab === 'explore' ? 'rgba(245,158,11,0.16)' : 'rgba(16,185,129,0.16)',
              color: locationTab === 'explore' ? '#fbbf24' : '#34d399',
              border: `1px solid ${locationTab === 'explore' ? 'rgba(245,158,11,0.35)' : 'rgba(16,185,129,0.35)'}`
            }}>
              {locationTab === 'explore' ? 'EXPLORE MODE' : 'HOME MONITOR'}
            </span>
          </div>
          <div style={{ fontSize: '0.96rem', fontWeight: 700, color: '#f8fafc', marginTop: '3px' }}>
            {activeLocation?.name || homeLocation?.name || 'Active Monitored Zone'}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {locationTab === 'explore' && onSwitchToMyLocation && (
            <button
              onClick={onSwitchToMyLocation}
              style={{
                background: 'rgba(16, 185, 129, 0.14)',
                border: '1px solid rgba(16, 185, 129, 0.4)',
                color: '#34d399',
                borderRadius: '6px',
                padding: '6px 10px',
                fontSize: '0.72rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              ⌂ Return Home
            </button>
          )}
          <button
            onClick={onRefreshLive}
            disabled={isLoading}
            style={{
              background: '#0f172a',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              color: '#38bdf8',
              borderRadius: '6px',
              padding: '6px 12px',
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: isLoading ? 'wait' : 'pointer'
            }}
          >
            {isLoading ? 'Syncing...' : '↻ Refresh Live'}
          </button>
        </div>
      </div>

      {/* 6-Tile Executive KPI Snapshot */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px', marginBottom: '14px' }}>
        {tiles.map((t) => (
          <div
            key={t.label}
            style={{
              background: '#0f172a',
              border: '1px solid rgba(255,255,255,0.06)',
              borderTop: `2px solid ${t.accent}`,
              borderRadius: '8px',
              padding: '10px 12px'
            }}
          >
            <div style={{ fontSize: '0.68rem', color: '#94a3b8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              {t.label}
            </div>
            <div style={{ fontSize: '0.96rem', fontWeight: 800, color: '#f8fafc', marginTop: '4px', fontFamily: 'JetBrains Mono, monospace' }}>
              {t.value}
            </div>
            <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '2px' }}>
              {t.sub}
            </div>
          </div>
        ))}
      </div>

      {/* Executive Quick Actions */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', paddingTop: '10px', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
        <button
          onClick={onOpenPredictStudio}
          style={{
            flex: 1,
            minWidth: '160px',
            background: 'linear-gradient(135deg, #0284c7, #0369a1)',
            border: '1px solid rgba(56, 189, 248, 0.4)',
            color: '#ffffff',
            borderRadius: '8px',
            padding: '8px 12px',
            fontSize: '0.75rem',
            fontWeight: 700,
            cursor: 'pointer'
          }}
        >
          ⚡ Open What-If Simulator →
        </button>
        <button
          onClick={onOpenEvacuation}
          style={{
            background: 'rgba(16, 185, 129, 0.14)',
            border: '1px solid rgba(16, 185, 129, 0.4)',
            color: '#34d399',
            borderRadius: '8px',
            padding: '8px 12px',
            fontSize: '0.75rem',
            fontWeight: 700,
            cursor: 'pointer'
          }}
        >
          🛡️ Shelters & Authorities
        </button>
        <button
          onClick={onOpenCyclone}
          style={{
            background: 'rgba(56, 189, 248, 0.12)',
            border: '1px solid rgba(56, 189, 248, 0.3)',
            color: '#38bdf8',
            borderRadius: '8px',
            padding: '8px 12px',
            fontSize: '0.75rem',
            fontWeight: 700,
            cursor: 'pointer'
          }}
        >
          🌀 Cyclone Watch
        </button>
      </div>
    </section>
  );
}
