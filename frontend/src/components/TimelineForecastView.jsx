import React, { useState, useEffect } from 'react';
import { fetch7DayClimatologyForecast, fetchTimelineForecast } from '../services/api';

export default function TimelineForecastView({
  parameters,
  params,
  locationName,
  currentLocation,
  prediction,
  onBackToDashboard,
  onOpenPredict
}) {
  // Unify props
  const effectiveParams = parameters || params || {
    location: currentLocation?.name || 'Bengaluru, Karnataka',
    latitude: currentLocation?.lat || 12.9716,
    longitude: currentLocation?.lng || 77.5946,
    elevation: currentLocation?.elevation || 900,
    drainageCapacity: 45,
    rainfall24h: 0.0,
    rainfall72h: 0.0,
    temperature: 25.0,
    humidity: 65.0,
    windSpeed: 12.0
  };
  const effectiveLocation = locationName || currentLocation?.name || effectiveParams?.location || 'Monitored Sector';

  // Active Forecast Mode: '7day' (2-year baseline + 7-day future) | '48hour' (catchment hydrodynamics)
  const [forecastMode, setForecastMode] = useState('7day');

  // 7-Day Climatology State
  const [climatologyData, setClimatologyData] = useState(null);
  const [climatologyLoading, setClimatologyLoading] = useState(false);
  const [climatologyError, setClimatologyError] = useState(null);
  const [selectedScenario, setSelectedScenario] = useState('synoptic'); // 'synoptic' | 'monsoon_surge' | 'recession'
  const [selectedDayIndex, setSelectedDayIndex] = useState(1);

  // 48-Hour Hydrodynamic Timeline State
  const [timelineData, setTimelineData] = useState(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineError, setTimelineError] = useState(null);
  const [rainfallTrend, setRainfallTrend] = useState('DECAYING');
  const [upstreamArea, setUpstreamArea] = useState(15.0);

  // Fetch 7-Day Climatology Forecast
  useEffect(() => {
    let isMounted = true;
    async function load7DayForecast() {
      setClimatologyLoading(true);
      setClimatologyError(null);
      try {
        const payload = {
          ...effectiveParams,
          location: effectiveLocation,
          latitude: effectiveParams.latitude ?? currentLocation?.lat,
          longitude: effectiveParams.longitude ?? currentLocation?.lng
        };
        const data = await fetch7DayClimatologyForecast(payload, selectedScenario === 'synoptic' ? null : selectedScenario);
        if (isMounted) {
          setClimatologyData(data);
          // Default selected day to peak day or day 1
          if (data?.summary?.peak_day_index) {
            setSelectedDayIndex(data.summary.peak_day_index);
          }
        }
      } catch (err) {
        if (isMounted) setClimatologyError(err.message || 'Failed to load 7-day climatology forecast');
      } finally {
        if (isMounted) setClimatologyLoading(false);
      }
    }

    load7DayForecast();
    return () => { isMounted = false; };
  }, [effectiveLocation, effectiveParams.latitude, effectiveParams.longitude, effectiveParams.rainfall24h, selectedScenario]);

  // Fetch 48-Hour Catchment Timeline
  useEffect(() => {
    let isMounted = true;
    async function load48hTimeline() {
      if (forecastMode !== '48hour') return;
      setTimelineLoading(true);
      setTimelineError(null);
      try {
        const data = await fetchTimelineForecast(effectiveParams, upstreamArea, rainfallTrend);
        if (isMounted) setTimelineData(data);
      } catch (err) {
        if (isMounted) setTimelineError(err.message || 'Failed to load 48-hour hydrodynamic forecast');
      } finally {
        if (isMounted) setTimelineLoading(false);
      }
    }

    load48hTimeline();
    return () => { isMounted = false; };
  }, [forecastMode, effectiveParams, upstreamArea, rainfallTrend]);

  const baseline = climatologyData?.climatology_baseline_2year;
  const days = climatologyData?.seven_day_forecast || [];
  const summary = climatologyData?.summary;
  const selectedDay = days.find(d => d.dayIndex === selectedDayIndex) || days[0];

  const catchment = timelineData?.catchment_hydrodynamics;
  const timelinePoints = timelineData?.forecast_timeline || [];

  return (
    <div style={{ maxWidth: '1440px', margin: '0 auto', padding: '16px' }}>
      {/* Top Header Navigation Strip */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '20px',
          paddingBottom: '16px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          {onBackToDashboard && (
            <button
              onClick={onBackToDashboard}
              style={{
                background: 'rgba(30, 41, 59, 0.8)',
                border: '1px solid #334155',
                color: '#e2e8f0',
                padding: '7px 14px',
                borderRadius: '8px',
                fontSize: '0.82rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <span>←</span> Dashboard
            </button>
          )}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <h2 style={{ margin: 0, fontSize: '1.45rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '-0.02em' }}>
                Hydrological Forecast & 2-Year Climatology Engine
              </h2>
              <span
                style={{
                  fontSize: '0.70rem',
                  fontWeight: 800,
                  color: '#38bdf8',
                  background: 'rgba(56, 189, 248, 0.15)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  padding: '3px 8px',
                  borderRadius: '6px'
                }}
              >
                730-DAY CALIBRATED
              </span>
            </div>
            <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: '#94a3b8' }}>
              Monitoring: <strong style={{ color: '#e2e8f0' }}>{effectiveLocation}</strong>
              {effectiveParams.elevation !== undefined && (
                <span style={{ marginLeft: '8px', color: '#64748b' }}>
                  (MSL Elev: {effectiveParams.elevation}m | Lat: {Number(effectiveParams.latitude).toFixed(3)}°, Lng: {Number(effectiveParams.longitude).toFixed(3)}°)
                </span>
              )}
            </p>
          </div>
        </div>

        {/* View Mode Switcher */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#0f172a', padding: '4px', borderRadius: '10px', border: '1px solid #1e293b' }}>
          <button
            onClick={() => setForecastMode('7day')}
            style={{
              background: forecastMode === '7day' ? 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' : 'transparent',
              color: forecastMode === '7day' ? '#ffffff' : '#94a3b8',
              border: 'none',
              borderRadius: '7px',
              padding: '7px 14px',
              fontSize: '0.82rem',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: forecastMode === '7day' ? '0 2px 8px rgba(2, 132, 199, 0.4)' : 'none'
            }}
          >
            <span>📅</span> 7-Day Climatology Trajectory
          </button>
          <button
            onClick={() => setForecastMode('48hour')}
            style={{
              background: forecastMode === '48hour' ? 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' : 'transparent',
              color: forecastMode === '48hour' ? '#ffffff' : '#94a3b8',
              border: 'none',
              borderRadius: '7px',
              padding: '7px 14px',
              fontSize: '0.82rem',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: forecastMode === '48hour' ? '0 2px 8px rgba(2, 132, 199, 0.4)' : 'none'
            }}
          >
            <span>⏳</span> 48-Hour Runoff Surge
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* MODE 1: 7-DAY CLIMATOLOGY FORECAST & 2-YEAR HISTORICAL BASELINE           */}
      {/* ========================================================================= */}
      {forecastMode === '7day' && (
        <div>
          {/* Scenario Filter & Simulation Controls */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
              background: 'rgba(15, 23, 42, 0.75)',
              border: '1px solid rgba(56, 189, 248, 0.2)',
              borderRadius: '10px',
              padding: '12px 16px',
              marginBottom: '16px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '0.80rem', color: '#94a3b8', fontWeight: 600 }}>Meteorological Scenario:</span>
              {[
                { id: 'synoptic', label: '🌤️ Synoptic Baseline' },
                { id: 'monsoon_surge', label: '⛈️ Cloudburst Surge (+250%)' },
                { id: 'recession', label: '☀️ Drought / Recession' }
              ].map(sc => (
                <button
                  key={sc.id}
                  onClick={() => setSelectedScenario(sc.id)}
                  style={{
                    background: selectedScenario === sc.id ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
                    border: selectedScenario === sc.id ? '1px solid #38bdf8' : '1px solid transparent',
                    color: selectedScenario === sc.id ? '#38bdf8' : '#94a3b8',
                    padding: '5px 11px',
                    borderRadius: '6px',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  {sc.label}
                </button>
              ))}
            </div>

            {onOpenPredict && (
              <button
                onClick={onOpenPredict}
                style={{
                  background: 'rgba(30, 41, 59, 0.9)',
                  border: '1px solid #475569',
                  color: '#e2e8f0',
                  padding: '5px 12px',
                  borderRadius: '6px',
                  fontSize: '0.76rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                ⚙️ Adjust Telemetry Inputs in Studio
              </button>
            )}
          </div>

          {/* 2-Year Historical Climatology Baseline Strip */}
          {baseline && (
            <div
              style={{
                background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.95) 0%, rgba(10, 16, 28, 0.95) 100%)',
                border: '1px solid rgba(56, 189, 248, 0.3)',
                borderRadius: '12px',
                padding: '16px 20px',
                marginBottom: '18px',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '1.15rem' }}>📊</span>
                  <span style={{ fontSize: '0.92rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '-0.01em' }}>
                    2-Year Historical Climatological Baseline (730 Days Window)
                  </span>
                  <span style={{ fontSize: '0.66rem', color: '#64748b', background: 'rgba(255,255,255,0.05)', padding: '2px 6px', borderRadius: '4px' }}>
                    IMD & Copernicus ERA5 Ground-Truth
                  </span>
                </div>
                <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                  Baseline Profile: <strong style={{ color: '#38bdf8' }}>{baseline.location}</strong>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
                  gap: '12px'
                }}
              >
                <div style={{ background: 'rgba(2, 6, 23, 0.6)', border: '1px solid rgba(255, 255, 255, 0.06)', borderRadius: '8px', padding: '10px' }}>
                  <div style={{ fontSize: '0.64rem', color: '#94a3b8', textTransform: 'uppercase', fontWeight: 700 }}>Annual Mean</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#38bdf8', marginTop: '2px' }}>
                    {baseline.annual_mean_rainfall_mm} <span style={{ fontSize: '0.70rem', color: '#64748b' }}>mm/yr</span>
                  </div>
                  <div style={{ fontSize: '0.64rem', color: '#64748b', marginTop: '2px' }}>Total 2-Yr: {Math.round(baseline.annual_mean_rainfall_mm * 2)}mm</div>
                </div>

                <div style={{ background: 'rgba(2, 6, 23, 0.6)', border: '1px solid rgba(255, 255, 255, 0.06)', borderRadius: '8px', padding: '10px' }}>
                  <div style={{ fontSize: '0.64rem', color: '#94a3b8', textTransform: 'uppercase', fontWeight: 700 }}>Daily Mean (μ)</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#e2e8f0', marginTop: '2px' }}>
                    {baseline.daily_mean_mm} <span style={{ fontSize: '0.70rem', color: '#64748b' }}>mm/day</span>
                  </div>
                  <div style={{ fontSize: '0.64rem', color: '#64748b', marginTop: '2px' }}>Std Dev (σ): {baseline.daily_std_mm}mm</div>
                </div>

                <div style={{ background: 'rgba(2, 6, 23, 0.6)', border: '1px solid rgba(255, 255, 255, 0.06)', borderRadius: '8px', padding: '10px' }}>
                  <div style={{ fontSize: '0.64rem', color: '#94a3b8', textTransform: 'uppercase', fontWeight: 700 }}>P50 / P75 Norm</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#10b981', marginTop: '2px' }}>
                    {baseline.p50_mm} / {baseline.p75_mm} <span style={{ fontSize: '0.70rem', color: '#64748b' }}>mm</span>
                  </div>
                  <div style={{ fontSize: '0.64rem', color: '#64748b', marginTop: '2px' }}>Median baseline</div>
                </div>

                <div style={{ background: 'rgba(2, 6, 23, 0.6)', border: '1px solid rgba(234, 179, 8, 0.25)', borderRadius: '8px', padding: '10px' }}>
                  <div style={{ fontSize: '0.64rem', color: '#eab308', textTransform: 'uppercase', fontWeight: 700 }}>P90 Heavy Threshold</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#eab308', marginTop: '2px' }}>
                    {baseline.p90_mm} <span style={{ fontSize: '0.70rem', color: '#64748b' }}>mm</span>
                  </div>
                  <div style={{ fontSize: '0.64rem', color: '#94a3b8', marginTop: '2px' }}>Top 10% daily deluges</div>
                </div>

                <div style={{ background: 'rgba(2, 6, 23, 0.6)', border: '1px solid rgba(249, 115, 22, 0.35)', borderRadius: '8px', padding: '10px' }}>
                  <div style={{ fontSize: '0.64rem', color: '#f97316', textTransform: 'uppercase', fontWeight: 700 }}>P95 Warning Deluge</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#f97316', marginTop: '2px' }}>
                    {baseline.p95_mm} <span style={{ fontSize: '0.70rem', color: '#64748b' }}>mm</span>
                  </div>
                  <div style={{ fontSize: '0.64rem', color: '#f97316', marginTop: '2px' }}>Top 5% severe storms</div>
                </div>

                <div style={{ background: 'rgba(2, 6, 23, 0.6)', border: '1px solid rgba(239, 68, 68, 0.4)', borderRadius: '8px', padding: '10px' }}>
                  <div style={{ fontSize: '0.64rem', color: '#ef4444', textTransform: 'uppercase', fontWeight: 700 }}>P99 Extreme Cloudburst</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#ef4444', marginTop: '2px' }}>
                    {baseline.p99_mm} <span style={{ fontSize: '0.70rem', color: '#64748b' }}>mm</span>
                  </div>
                  <div style={{ fontSize: '0.64rem', color: '#ef4444', marginTop: '2px' }}>Top 1% record storms</div>
                </div>

                <div style={{ background: 'rgba(2, 6, 23, 0.6)', border: '1px solid rgba(255, 255, 255, 0.06)', borderRadius: '8px', padding: '10px' }}>
                  <div style={{ fontSize: '0.64rem', color: '#94a3b8', textTransform: 'uppercase', fontWeight: 700 }}>Max 2-Yr 24h Record</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#f8fafc', marginTop: '2px' }}>
                    {baseline.max_historical_24h_mm} <span style={{ fontSize: '0.70rem', color: '#64748b' }}>mm</span>
                  </div>
                  <div style={{ fontSize: '0.64rem', color: '#64748b', marginTop: '2px' }}>Monsoon Months: {baseline.monsoon_months?.join(', ')}</div>
                </div>
              </div>
            </div>
          )}

          {/* Weekly Summary & Synthesis Banner */}
          {summary && (
            <div
              style={{
                background: summary.weekly_risk_status === 'CRITICAL'
                  ? 'linear-gradient(135deg, rgba(239, 68, 68, 0.15) 0%, rgba(15, 23, 42, 0.8) 100%)'
                  : (summary.weekly_risk_status === 'ELEVATED'
                    ? 'linear-gradient(135deg, rgba(234, 179, 8, 0.12) 0%, rgba(15, 23, 42, 0.8) 100%)'
                    : 'linear-gradient(135deg, rgba(16, 185, 129, 0.10) 0%, rgba(15, 23, 42, 0.8) 100%)'),
                border: `1px solid ${summary.weekly_risk_status === 'CRITICAL' ? '#ef4444' : (summary.weekly_risk_status === 'ELEVATED' ? '#eab308' : '#10b981')}44`,
                borderRadius: '10px',
                padding: '14px 18px',
                marginBottom: '18px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '12px'
              }}
            >
              <div style={{ maxWidth: '820px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span
                    style={{
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      color: summary.weekly_risk_status === 'CRITICAL' ? '#ef4444' : (summary.weekly_risk_status === 'ELEVATED' ? '#eab308' : '#10b981'),
                      background: 'rgba(0,0,0,0.4)',
                      padding: '3px 8px',
                      borderRadius: '4px',
                      border: `1px solid ${summary.weekly_risk_status === 'CRITICAL' ? '#ef4444' : (summary.weekly_risk_status === 'ELEVATED' ? '#eab308' : '#10b981')}66`
                    }}
                  >
                    STATUS: {summary.weekly_risk_status}
                  </span>
                  <span style={{ fontSize: '0.86rem', fontWeight: 800, color: '#f8fafc' }}>
                    7-Day Synoptic Outlook & Action Directive
                  </span>
                </div>
                <p style={{ margin: '6px 0 0', fontSize: '0.80rem', color: '#cbd5e1', lineHeight: 1.45 }}>
                  {summary.weekly_narrative}
                </p>
              </div>

              <div style={{ display: 'flex', gap: '16px', alignItems: 'center' }}>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '0.64rem', color: '#94a3b8', textTransform: 'uppercase', fontWeight: 700 }}>Peak Risk Day</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#ef4444' }}>
                    {summary.peak_day_name || `Day +${summary.peak_day_index}`} ({summary.peak_probability}%)
                  </div>
                </div>
                <div style={{ textAlign: 'right', borderLeft: '1px solid rgba(255,255,255,0.1)', paddingLeft: '14px' }}>
                  <div style={{ fontSize: '0.64rem', color: '#94a3b8', textTransform: 'uppercase', fontWeight: 700 }}>7-Day Total Rain</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>
                    {summary.total_7day_rainfall_mm} mm
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Loading & Error States */}
          {climatologyLoading && (
            <div style={{ textAlign: 'center', padding: '36px', color: '#94a3b8', fontSize: '0.90rem' }}>
              <div style={{ fontSize: '1.8rem', marginBottom: '8px' }}>🛰️</div>
              Computing 7-day probabilistic trajectory with 2-year Copernicus/IMD climatology baseline...
            </div>
          )}

          {climatologyError && (
            <div style={{ background: 'rgba(239, 68, 68, 0.15)', border: '1px solid #ef4444', color: '#fca5a5', padding: '12px 16px', borderRadius: '8px', fontSize: '0.85rem', marginBottom: '16px' }}>
              ⚠️ {climatologyError}
            </div>
          )}

          {/* 7-Day Dynamic Cards Grid (Day +1 to Day +7) */}
          {!climatologyLoading && days.length > 0 && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: '#f8fafc' }}>
                  📅 7-Day Ahead Inundation Trajectory Cards
                </div>
                <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                  Click any card to inspect high-resolution hydrological telemetry
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: '12px',
                  marginBottom: '20px'
                }}
              >
                {days.map((d) => {
                  const isSelected = d.dayIndex === selectedDayIndex;
                  return (
                    <div
                      key={d.dayIndex}
                      onClick={() => setSelectedDayIndex(d.dayIndex)}
                      style={{
                        background: isSelected
                          ? 'rgba(15, 23, 42, 0.95)'
                          : 'rgba(15, 23, 42, 0.65)',
                        border: isSelected
                          ? `2px solid ${d.zoneColor}`
                          : `1px solid ${d.zoneColor}44`,
                        borderRadius: '10px',
                        padding: '14px',
                        cursor: 'pointer',
                        transition: 'all 0.18s ease',
                        boxShadow: isSelected ? `0 0 16px ${d.zoneColor}44` : 'none',
                        position: 'relative',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between'
                      }}
                    >
                      {/* Card Header: Day & Zone Badge */}
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '6px' }}>
                          <div>
                            <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#f8fafc' }}>
                              Day +{d.dayIndex}
                            </div>
                            <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>
                              {d.dayName}
                            </div>
                          </div>
                          <span
                            style={{
                              fontSize: '0.62rem',
                              fontWeight: 800,
                              color: d.zoneColor,
                              background: 'rgba(0, 0, 0, 0.45)',
                              border: `1px solid ${d.zoneColor}88`,
                              padding: '2px 6px',
                              borderRadius: '4px'
                            }}
                          >
                            {d.zoneBadge}
                          </span>
                        </div>

                        {/* Probability & Conformal Interval */}
                        <div style={{ margin: '8px 0' }}>
                          <div style={{ fontSize: '1.65rem', fontWeight: 900, color: d.zoneColor, lineHeight: 1 }}>
                            {d.floodProbability}%
                          </div>
                          {d.conformalInterval && (
                            <div style={{ fontSize: '0.64rem', color: '#94a3b8', marginTop: '4px' }}>
                              95% CI: [{Math.round(Array.isArray(d.conformalInterval) ? d.conformalInterval[0] : (d.conformalInterval.lower ?? 0))}% – {Math.round(Array.isArray(d.conformalInterval) ? d.conformalInterval[1] : (d.conformalInterval.upper ?? 100))}%]
                            </div>
                          )}
                        </div>

                        {/* Rain & Inundation Depth */}
                        <div style={{ background: 'rgba(2, 6, 23, 0.5)', padding: '6px 8px', borderRadius: '6px', marginBottom: '8px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.70rem', color: '#cbd5e1' }}>
                            <span>🌧️ 24h Rain:</span>
                            <strong style={{ color: '#38bdf8' }}>{d.rainfall24hMm} mm</strong>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.70rem', color: '#cbd5e1', marginTop: '2px' }}>
                            <span>🌊 Depth:</span>
                            <strong style={{ color: d.inundationDepthMeters >= 0.45 ? '#ef4444' : (d.inundationDepthMeters >= 0.15 ? '#f59e0b' : '#38bdf8') }}>
                              {d.inundationDepthMeters} m
                            </strong>
                          </div>
                        </div>

                        {/* Anomaly Badge */}
                        {d.exceedsP95 && (
                          <div
                            style={{
                              fontSize: '0.60rem',
                              fontWeight: 800,
                              color: '#f97316',
                              background: 'rgba(249, 115, 22, 0.15)',
                              border: '1px dashed #f97316',
                              padding: '2px 5px',
                              borderRadius: '4px',
                              marginBottom: '6px',
                              textAlign: 'center'
                            }}
                          >
                            ⚠️ Exceeds 2-Yr P95
                          </div>
                        )}
                      </div>

                      {/* Directive Snippet */}
                      <div
                        style={{
                          fontSize: '0.66rem',
                          color: '#94a3b8',
                          lineHeight: 1.3,
                          borderTop: '1px solid rgba(255,255,255,0.06)',
                          paddingTop: '6px',
                          minHeight: '34px'
                        }}
                      >
                        {d.lifeSafetyDirective?.length > 60
                          ? d.lifeSafetyDirective.slice(0, 58) + '...'
                          : d.lifeSafetyDirective}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Selected Day Deep Dive Telemetry & Evacuation Directive */}
              {selectedDay && (
                <div
                  style={{
                    background: 'linear-gradient(180deg, #0b1120 0%, #070d18 100%)',
                    border: `1px solid ${selectedDay.zoneColor}55`,
                    borderRadius: '12px',
                    padding: '18px 22px',
                    marginBottom: '20px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <span style={{ fontSize: '1.25rem' }}>🎯</span>
                      <h4 style={{ margin: 0, fontSize: '1.10rem', fontWeight: 800, color: '#f8fafc' }}>
                        Day +{selectedDay.dayIndex} Detailed Forecast ({selectedDay.dayName})
                      </h4>
                      <span
                        style={{
                          fontSize: '0.68rem',
                          fontWeight: 800,
                          color: selectedDay.zoneColor,
                          background: 'rgba(0,0,0,0.4)',
                          border: `1px solid ${selectedDay.zoneColor}`,
                          padding: '3px 8px',
                          borderRadius: '4px'
                        }}
                      >
                        {selectedDay.zoneBadge}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#94a3b8' }}>
                      Climatological Anomaly: <strong style={{ color: selectedDay.exceedsP95 ? '#f97316' : '#38bdf8' }}>{selectedDay.historicalAnomalyLabel}</strong> ({selectedDay.historicalAnomalyRatio}x 2-year daily mean)
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                      gap: '14px',
                      marginBottom: '14px'
                    }}
                  >
                    <div style={{ background: 'rgba(15, 23, 42, 0.7)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
                      <div style={{ fontSize: '0.68rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Inundation Threat Level</div>
                      <div style={{ fontSize: '1.30rem', fontWeight: 900, color: selectedDay.zoneColor, marginTop: '2px' }}>
                        {selectedDay.floodProbability}%
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                        Risk Class: {selectedDay.riskLevel} ({selectedDay.zoneName})
                      </div>
                    </div>

                    <div style={{ background: 'rgba(15, 23, 42, 0.7)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
                      <div style={{ fontSize: '0.68rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Projected Precipitation</div>
                      <div style={{ fontSize: '1.30rem', fontWeight: 900, color: '#38bdf8', marginTop: '2px' }}>
                        {selectedDay.rainfall24hMm} mm
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                        72h Antecedent Rain: {selectedDay.rainfall72hMm} mm
                      </div>
                    </div>

                    <div style={{ background: 'rgba(15, 23, 42, 0.7)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
                      <div style={{ fontSize: '0.68rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Physical Inundation Depth</div>
                      <div style={{ fontSize: '1.30rem', fontWeight: 900, color: selectedDay.inundationDepthMeters >= 0.45 ? '#ef4444' : '#f59e0b', marginTop: '2px' }}>
                        {selectedDay.inundationDepthMeters} meters
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#cbd5e1', marginTop: '2px' }}>
                        {selectedDay.depthTier}
                      </div>
                    </div>

                    <div style={{ background: 'rgba(15, 23, 42, 0.7)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.06)' }}>
                      <div style={{ fontSize: '0.68rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Runoff Hydrodynamics</div>
                      <div style={{ fontSize: '1.10rem', fontWeight: 800, color: '#e2e8f0', marginTop: '2px' }}>
                        {selectedDay.flowVelocity}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '2px' }}>
                        MSL Elev: {effectiveParams.elevation}m
                      </div>
                    </div>
                  </div>

                  {/* Life Safety Directive */}
                  <div
                    style={{
                      background: 'rgba(15, 23, 42, 0.9)',
                      border: `1px solid ${selectedDay.zoneColor}44`,
                      borderRadius: '8px',
                      padding: '12px 16px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px'
                    }}
                  >
                    <span style={{ fontSize: '1.30rem' }}>🛡️</span>
                    <div>
                      <div style={{ fontSize: '0.70rem', fontWeight: 800, color: selectedDay.zoneColor, textTransform: 'uppercase' }}>
                        Mandatory Life Safety & Municipal Protection Directive
                      </div>
                      <div style={{ fontSize: '0.82rem', color: '#f8fafc', fontWeight: 600, marginTop: '2px' }}>
                        {selectedDay.lifeSafetyDirective}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODE 2: 48-HOUR HYDRODYNAMIC CATCHMENT RUNOFF ROUTING                     */}
      {/* ========================================================================= */}
      {forecastMode === '48hour' && (
        <div
          className="card"
          style={{
            background: 'linear-gradient(180deg, #0b1120 0%, #070d18 100%)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            borderRadius: '12px',
            padding: '20px',
            boxShadow: '0 12px 36px rgba(0, 0, 0, 0.6)'
          }}
        >
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '1.25rem' }}>⏳</span>
                <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#f8fafc', letterSpacing: '-0.01em' }}>
                  Multi-Horizon Inundation Timeline (+3h to +48h)
                </h3>
                <span
                  style={{
                    fontSize: '0.65rem',
                    fontWeight: 800,
                    color: '#38bdf8',
                    background: 'rgba(56, 189, 248, 0.15)',
                    border: '1px solid rgba(56, 189, 248, 0.3)',
                    padding: '2px 8px',
                    borderRadius: '6px'
                  }}
                >
                  CATCHMENT HYDRODYNAMICS
                </span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: '#94a3b8' }}>
                Couples acute rainfall with upstream river basin runoff arrival lag and drainage dissipation for {effectiveLocation}.
              </p>
            </div>

            {/* Storm Trend Selector */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'rgba(15, 23, 42, 0.8)', padding: '4px', borderRadius: '8px', border: '1px solid #1e293b' }}>
              <span style={{ fontSize: '0.72rem', color: '#94a3b8', padding: '0 6px', fontWeight: 600 }}>Trend:</span>
              {[
                { id: 'DECAYING', label: '🌤️ Decaying' },
                { id: 'PERSISTENT', label: '🌧️ Persistent' },
                { id: 'INTENSIFYING', label: '⛈️ Intensifying' }
              ].map(trend => (
                <button
                  key={trend.id}
                  onClick={() => setRainfallTrend(trend.id)}
                  style={{
                    background: rainfallTrend === trend.id ? '#0284c7' : 'transparent',
                    color: rainfallTrend === trend.id ? '#ffffff' : '#94a3b8',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {trend.label}
                </button>
              ))}
            </div>
          </div>

          {/* Upstream Catchment Summary Banner */}
          {catchment && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '12px',
                background: 'rgba(15, 23, 42, 0.65)',
                border: '1px solid rgba(56, 189, 248, 0.18)',
                borderRadius: '8px',
                padding: '12px 14px',
                marginBottom: '16px'
              }}
            >
              <div>
                <div style={{ fontSize: '0.68rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                  Upstream Basin Area
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#e2e8f0', marginTop: '2px' }}>
                  {catchment.upstream_area_km2} km²
                  <span style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 500, marginLeft: '6px' }}>
                    (L ≈ {catchment.catchment_length_km} km)
                  </span>
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.68rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                  Runoff Arrival Lag (Tc)
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8', marginTop: '2px' }}>
                  ~{catchment.transit_time_hours} Hours
                  <span style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 500, marginLeft: '6px' }}>
                    to peak wave
                  </span>
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.68rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                  Peak Discharge (Q)
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#f59e0b', marginTop: '2px' }}>
                  {catchment.peak_flow_m3s} m³/s
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.68rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>
                  Peak Threat Window
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#ef4444', marginTop: '2px' }}>
                  {timelineData?.peak_threat_horizon} ({timelineData?.peak_probability}%)
                </div>
              </div>
            </div>
          )}

          {/* Loading & Error States */}
          {timelineLoading && (
            <div style={{ textAlign: 'center', padding: '24px', color: '#94a3b8', fontSize: '0.85rem' }}>
              Simulating kinematic wave runoff routing across horizons...
            </div>
          )}

          {timelineError && (
            <div style={{ background: 'rgba(239, 68, 68, 0.15)', border: '1px solid #ef4444', color: '#fca5a5', padding: '10px 14px', borderRadius: '6px', fontSize: '0.8rem', marginBottom: '14px' }}>
              ⚠️ {timelineError}
            </div>
          )}

          {/* Multi-Horizon Cards Grid */}
          {!timelineLoading && timelinePoints.length > 0 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '12px'
              }}
            >
              {timelinePoints.map((pt, idx) => {
                const isCritical = pt.risk_level === 'CRITICAL' || pt.probability >= 70;
                const isHigh = !isCritical && (pt.risk_level === 'HIGH' || pt.probability >= 50);
                const isModerate = !isCritical && !isHigh && pt.probability >= 30;

                const cardColor = isCritical ? '#ef4444' : (isHigh ? '#f97316' : (isModerate ? '#eab308' : '#10b981'));
                const cardBg = isCritical ? 'rgba(239, 68, 68, 0.08)' : (isHigh ? 'rgba(249, 115, 22, 0.08)' : 'rgba(15, 23, 42, 0.7)');

                return (
                  <div
                    key={idx}
                    style={{
                      background: cardBg,
                      border: `1px solid ${cardColor}44`,
                      borderRadius: '10px',
                      padding: '14px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      transition: 'transform 0.15s ease',
                      position: 'relative',
                      overflow: 'hidden'
                    }}
                  >
                    {/* Top Bar */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                      <span style={{ fontSize: '0.85rem', fontWeight: 800, color: '#f8fafc', fontFamily: 'JetBrains Mono, monospace' }}>
                        {pt.horizon_label}
                      </span>
                      <span
                        style={{
                          fontSize: '0.62rem',
                          fontWeight: 800,
                          color: cardColor,
                          background: 'rgba(0,0,0,0.4)',
                          padding: '2px 6px',
                          borderRadius: '4px',
                          border: `1px solid ${cardColor}66`
                        }}
                      >
                        {pt.risk_level}
                      </span>
                    </div>

                    {/* Probability & Physical Depth */}
                    <div style={{ margin: '6px 0 10px' }}>
                      <div style={{ fontSize: '1.45rem', fontWeight: 900, color: cardColor, lineHeight: 1 }}>
                        {pt.probability}%
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px' }}>
                        <span style={{ fontSize: '0.78rem', color: '#e2e8f0', fontWeight: 700 }}>
                          🌊 {pt.inundation_depth_meters} m
                        </span>
                        <span style={{ fontSize: '0.65rem', color: '#94a3b8' }}>
                          ({pt.simulated_rainfall_mm}mm rain)
                        </span>
                      </div>
                      <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '2px' }}>
                        {pt.depth_tier}
                      </div>
                    </div>

                    {/* Upstream Surge Flag */}
                    {pt.surge_inflow_active && (
                      <div
                        style={{
                          fontSize: '0.62rem',
                          fontWeight: 800,
                          color: '#fbbf24',
                          background: 'rgba(245, 158, 11, 0.15)',
                          border: '1px dashed #f59e0b',
                          borderRadius: '4px',
                          padding: '3px 6px',
                          marginBottom: '8px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                      >
                        <span>⚡</span> Runoff Arrival Window
                      </div>
                    )}

                    {/* Directive Snippet */}
                    <div
                      style={{
                        fontSize: '0.68rem',
                        color: '#cbd5e1',
                        lineHeight: 1.35,
                        borderTop: '1px solid rgba(255,255,255,0.08)',
                        paddingTop: '6px',
                        minHeight: '38px'
                      }}
                      title={pt.life_safety_directive}
                    >
                      {pt.life_safety_directive?.length > 70
                        ? pt.lifeSafetyDirective?.slice(0, 68) + '...'
                        : pt.life_safety_directive}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
