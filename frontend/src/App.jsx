import React, { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import Sidebar from './components/Sidebar';
import Header from './components/Header';
import TopMetrics from './components/TopMetrics';
import ExecutiveLiveBriefing from './components/ExecutiveLiveBriefing';
import RiskMap from './components/RiskMap';
import ModelPerformance from './components/ModelPerformance';
import RecentPredictions from './components/RecentPredictions';
import InfoBanner from './components/InfoBanner';
import Modal from './components/Modal';
import SplineAiGuardian from './components/SplineAiGuardian';
import InstallAppModal from './components/InstallAppModal';
import LocationTransparencyBanner from './components/LocationTransparencyBanner';

const GlobeRiskMap = lazy(() => import('./components/GlobeRiskMap'));
const HistoricalDataView = lazy(() => import('./components/HistoricalDataView'));
const AlertsReportsView = lazy(() => import('./components/AlertsReportsView'));
const AboutProjectView = lazy(() => import('./components/AboutProjectView'));
const ModelPerformanceView = lazy(() => import('./components/ModelPerformanceView'));
const PredictRiskView = lazy(() => import('./components/PredictRiskView'));
const AiExplainerView = lazy(() => import('./components/AiExplainerView'));
const FloodPreventionChatbotView = lazy(() => import('./components/FloodPreventionChatbotView'));
const EvacuationRouteView = lazy(() => import('./components/EvacuationRouteView'));
const CycloneMonitorView = lazy(() => import('./components/CycloneMonitorView'));
const TimelineForecastView = lazy(() => import('./components/TimelineForecastView'));

import {
  predictFloodRisk,
  fetchStations,
  fetchModelPerformance,
  fetchRecentPredictions,
  fetchLiveWeatherByLocationOrCoords,
  reverseGeocodeCoords,
  fetchIpLocation,
  withSynthesized25Params
} from './services/api';

export default function App() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopSidebarHidden, setDesktopSidebarHidden] = useState(false);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [selectedCycloneIdForView, setSelectedCycloneIdForView] = useState(null);
  const [modalState, setModalState] = useState({ isOpen: false, type: null });
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState(false);

  // 1. Dynamic User Home Location (Auto-detected via IP/GPS or saved user choice)
  const DEFAULT_HOME_LOCATION = {
    name: 'Bengaluru, Karnataka',
    country: 'India',
    lat: 12.9716,
    lng: 77.5946,
    elevation: 900
  };

  const [homeLocation, setHomeLocation] = useState(() => {
    try {
      const saved = localStorage.getItem('disasterradar_home_location');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.lat && parsed?.name && !parsed.name.toLowerCase().includes('kharupetia')) {
          return parsed;
        }
      }
    } catch (e) {}
    return DEFAULT_HOME_LOCATION;
  });

  // 2. Explored Location (for inspecting other cities/towns without changing home)
  const [exploredLocation, setExploredLocation] = useState(null);

  // 3. Location Mode Tab: 'myLocation' | 'explore'
  const [locationTab, setLocationTab] = useState('myLocation');

  // Active Geographic Zone for Risk Map and Telemetry
  const activeLocation = (locationTab === 'myLocation' || !exploredLocation) ? homeLocation : exploredLocation;

  const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);

  // Input Parameters State (Initialized dynamically)
  const [params, setParams] = useState({
    rainfall24h: 0.0,
    rainfall72h: 0.0,
    temperature: 24.5,
    humidity: 65,
    windSpeed: 10,
    pressure: 1012,
    elevation: 900,
    slope: 2.5,
    drainageCapacity: 45,
    ndwi: -0.25,
    latitude: 12.9716,
    longitude: 77.5946,
    location: 'Bengaluru, Karnataka'
  });

  // Current Prediction State (computed dynamically from ML model)
  const [prediction, setPrediction] = useState({
    probability: 0.0,
    riskLevel: 'LOW',
    riskClass: 'low',
    recommendation: 'SAFE: Environmental conditions well within absorption thresholds. Continue routine hydrological monitoring.',
    location: 'Bengaluru, Karnataka',
    latitude: 12.9716,
    longitude: 77.5946,
    riskFactors: [
      { name: 'Humidity', value: 12, color: '#eab308' },
      { name: 'Rainfall (72h)', value: 5, color: '#ef4444' },
      { name: 'Rainfall (24h)', value: 4, color: '#f97316' },
      { name: 'Elevation', value: 3, color: '#a3e635' },
      { name: 'Temperature', value: 2, color: '#84cc16' }
    ]
  });

  // Dashboard Telemetry and Model Data
  const [stations, setStations] = useState([]);
  const [modelMetrics, setModelMetrics] = useState(null);
  const [recentPredictions, setRecentPredictions] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isFetchingRealTelemetry, setIsFetchingRealTelemetry] = useState(false);
  const [telemetrySyncStatus, setTelemetrySyncStatus] = useState('');

  // Unified Location & Live Telemetry Synchronizer for ALL tabs
  // CRITICAL: NEVER overwrite homeLocation here! homeLocation is only updated via handleUpdateHomeLocation
  const handleLocationTelemetrySync = useCallback(async (newLoc, newParams = null, newPred = null, isExploreMode = null) => {
    if (!newLoc) return;

    // Check if newLoc matches the user's permanent home coordinates
    const isActuallyHome = Math.abs(Number(newLoc.lat) - Number(homeLocation.lat)) < 0.005 &&
                           Math.abs(Number(newLoc.lng) - Number(homeLocation.lng)) < 0.005;

    // Any location that is not home is treated as EXPLORE mode
    const isExploring = isExploreMode === true ? true : (isExploreMode === false ? false : !isActuallyHome);

    if (isExploring) {
      setLocationTab('explore');
      setExploredLocation(newLoc);
    } else {
      setLocationTab('myLocation');
      // Keep home location safe and untouched
    }

    if (newParams && newPred) {
      setParams(newParams);
      setPrediction(newPred);
      setIsFetchingRealTelemetry(false);
      return;
    }

    // Keep actively fetching real data for the requested location until loaded
    setIsFetchingRealTelemetry(true);
    setTelemetrySyncStatus(`Fetching real-time Open-Meteo & Copernicus telemetry for ${newLoc.name}...`);
    try {
      const live = await fetchLiveWeatherByLocationOrCoords({
        latitude: newLoc.lat,
        longitude: newLoc.lng,
        location: newLoc.name
      });
      if (live) {
        const elevVal = !isNaN(Number(live.elevation)) ? Number(live.elevation) : 48.0;
        const r24Val = !isNaN(Number(live.rainfall24h)) ? Number(live.rainfall24h) : 0.0;
        const updated = withSynthesized25Params({
          twi: live.twi,
          ndvi: live.ndvi,
          urbanizationIndex: live.urbanizationIndex,
          infrastructureDecay: live.infrastructureDecay,
          disasterUnpreparedness: live.disasterUnpreparedness,
          upstreamAreaKm2: live.upstreamAreaKm2,
          soilMoisture: live.soilMoisture,
          waterLevel: live.waterLevel,
          rainfall24h: r24Val,
          rainfall72h: !isNaN(Number(live.rainfall72h)) ? Number(live.rainfall72h) : 0.0,
          currentRainfall: live.currentRainfall,
          isRaining: live.isRaining,
          temperature: live.temperature,
          humidity: live.humidity,
          windSpeed: live.windSpeed || 12,
          pressure: live.pressure || 1012,
          elevation: elevVal,
          slope: !isNaN(Number(live.slope)) ? Number(live.slope) : undefined,
          drainageCapacity: !isNaN(Number(live.drainageCapacity)) ? Number(live.drainageCapacity) : undefined,
          ndwi: !isNaN(Number(live.ndwi)) ? Number(live.ndwi) : undefined,
          latitude: newLoc.lat,
          longitude: newLoc.lng,
          location: newLoc.name,
          dataSource: live.dataSource || live.source || 'Open-Meteo Global API',
          retrievedAtUtc: live.retrievedAtUtc || new Date().toISOString(),
          observationTimestamp: live.observationTimestamp || new Date().toISOString(),
          dataQualityStatus: live.dataQualityStatus || 'VALIDATED',
          featureLineage: live.featureLineage || {
            rainfall_24h: 'Open-Meteo hourly.precipitation',
            rainfall_72h: 'Open-Meteo hourly.precipitation',
            elevation: 'Open-Meteo elevation'
          }
        });
        setParams(updated);
        const pred = await predictFloodRisk(updated);
        if (pred) setPrediction(pred);
        setTelemetrySyncStatus(`✓ Live telemetry loaded for ${newLoc.name}`);
        setTimeout(() => setTelemetrySyncStatus(''), 4000);
      }
    } catch (err) {
      console.warn('Real-time sync error for location:', err);
      setTelemetrySyncStatus('⚠️ Sync error, retrying...');
    } finally {
      setIsFetchingRealTelemetry(false);
    }
  }, [homeLocation.lat, homeLocation.lng]);

  // Tab 1: Switch back to User's Home Location
  const handleSwitchToMyLocation = async () => {
    setLocationTab('myLocation');
    setExploredLocation(null);
    await handleLocationTelemetrySync(homeLocation, null, null, false);
  };

  // Tab 2: Switch to Exploring another city/town (preserves home location safely)
  const handleSwitchToExplore = async (locToExplore = null) => {
    setLocationTab('explore');
    if (locToExplore) {
      setExploredLocation(locToExplore);
      await handleLocationTelemetrySync(locToExplore, null, null, true);
    } else if (exploredLocation) {
      await handleLocationTelemetrySync(exploredLocation, null, null, true);
    }
    // If no explored location is selected yet, let the user search first without forcing any default!
  };

  // Update User's Home Location permanently (ONLY via explicit "Not your location? Change it" / Set as Home)
  const handleUpdateHomeLocation = async (newHome) => {
    if (!newHome || !newHome.lat) return;
    const homeObj = {
      ...newHome,
      isUserExplicitHome: true
    };
    setHomeLocation(homeObj);
    try {
      localStorage.setItem('disasterradar_home_location', JSON.stringify(homeObj));
      localStorage.setItem('disasterradar_user_location', JSON.stringify(homeObj));
    } catch (e) {}
    setLocationTab('myLocation');
    await handleLocationTelemetrySync(homeObj, null, null, false);
  };

  // Initial Data Fetch & Automatic IP/Device Location Resolution
  useEffect(() => {
    async function loadData() {
      let targetHome = homeLocation;
      try {
        const savedLoc = localStorage.getItem('disasterradar_home_location');
        if (savedLoc) {
          const parsed = JSON.parse(savedLoc);
          if (parsed?.name && parsed.name.toLowerCase().includes('kharupetia') && !parsed?.isUserExplicitHome) {
            localStorage.removeItem('disasterradar_home_location');
            localStorage.removeItem('disasterradar_user_location');
          } else if (parsed?.lat && parsed?.name) {
            targetHome = parsed;
          }
        } else {
          const ipLoc = await fetchIpLocation();
          if (ipLoc && ipLoc.lat && ipLoc.name) {
            targetHome = {
              name: ipLoc.name,
              country: ipLoc.country || 'India',
              lat: ipLoc.lat,
              lng: ipLoc.lng,
              elevation: 50
            };
            setHomeLocation(targetHome);
          }
        }
      } catch (e) {}

      const [stationList, perfData, recentData] = await Promise.all([
        fetchStations(),
        fetchModelPerformance(),
        fetchRecentPredictions()
      ]);
      setStations(Array.isArray(stationList) ? stationList : []);
      setModelMetrics(perfData);
      setRecentPredictions(recentData);

      // Fetch live real telemetry directly for resolved home location
      await handleLocationTelemetrySync(targetHome, null, null, false);
    }
    loadData();
  }, []);

  // Handle Input Changes
  const handleParamChange = (field, value) => {
    setParams(prev => ({
      ...prev,
      [field]: value
    }));
    // Note: Do not mutate homeLocation here; manual parameter changes belong strictly to simulation
  };

  // Handle Prediction Action (calls FastAPI POST /api/predict)
  const handlePredict = async () => {
    setIsLoading(true);
    try {
      const result = await predictFloodRisk(params);
      setPrediction(result);

      // Prepend to recent list with clean location name
      const now = new Date();
      const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
      let locLabel = params.location || 'Active Station';
      if (locLabel.startsWith('Device Location (')) {
        locLabel = `Device (${params.latitude ? Number(params.latitude).toFixed(2) : '12.96'}°N, ${params.longitude ? Number(params.longitude).toFixed(2) : '77.71'}°E)`;
      } else {
        locLabel = locLabel.split(',')[0];
      }

      const newRecent = {
        time: timeStr,
        location: locLabel,
        probability: result.probability,
        riskLevel: result.riskLevel
      };
      setRecentPredictions(prev => {
        const filtered = prev.filter(p => !(p.location === newRecent.location && Math.abs(p.probability - newRecent.probability) < 0.05 && p.time === newRecent.time));
        return [newRecent, ...filtered.slice(0, 5)];
      });
    } catch (err) {
      console.error('Prediction failed:', err);
    } finally {
      setIsLoading(false);
    }
  };

  // Handle Station selection from Map
  const handleSelectStation = (station) => {
    setLocationTab('explore');
    setExploredLocation({
      name: station.name,
      country: 'Karnataka, India',
      lat: station.lat,
      lng: station.lng,
      elevation: station.elev
    });

    const updatedParams = {
      rainfall24h: station.r24,
      rainfall72h: station.r72,
      temperature: station.temp,
      humidity: station.hum,
      windSpeed: 12,
      pressure: 1005,
      elevation: station.elev,
      latitude: station.lat,
      longitude: station.lng,
      location: `${station.name}, Karnataka`
    };
    setParams(updatedParams);

    // Run prediction for that station
    predictFloodRisk(updatedParams).then(res => {
      setPrediction(res);
    });
  };

  // Tab Navigation Handling
  const handleSelectTab = (tabId) => {
    setActiveTab(tabId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };


  const handleGlobePredict = (locData) => {
    setLocationTab('explore');
    setExploredLocation({
      name: locData.name,
      country: locData.country || '',
      lat: locData.lat,
      lng: locData.lng,
      elevation: locData.elev ?? locData.elevation ?? 15
    });

    const updatedParams = {
      rainfall24h: locData.r24 ?? locData.rainfall24h ?? 0.0,
      rainfall72h: locData.r72 ?? locData.rainfall72h ?? 0.0,
      currentRainfall: locData.currentRainfall ?? locData.current_rainfall ?? 0.0,
      isRaining: Boolean(locData.isRaining ?? locData.is_raining),
      temperature: locData.temp ?? locData.temperature ?? 25,
      humidity: locData.hum ?? locData.humidity ?? 60,
      windSpeed: locData.wind ?? locData.windSpeed ?? 10,
      pressure: locData.pressure ?? 1013,
      elevation: locData.elev ?? locData.elevation ?? 15,
      latitude: locData.lat,
      longitude: locData.lng,
      location: locData.country ? `${locData.name}, ${locData.country}` : locData.name
    };
    setParams(updatedParams);
    setActiveTab('dashboard');
    setIsLoading(true);
    predictFloodRisk(updatedParams).then(res => {
      setPrediction(res);
      setIsLoading(false);
      setTimeout(() => {
        document.getElementById('inputParamsCard')?.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    });
  };


  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.innerWidth <= 992) {
      setSidebarOpen(prev => !prev);
    } else {
      setDesktopSidebarHidden(prev => !prev);
      setTimeout(() => {
        window.dispatchEvent(new Event('resize'));
      }, 180);
    }
  };

  // Global 3D Interactive Tilt & Holographic Spotlight Engine
  useEffect(() => {
    let activeCard = null;
    const SELECTOR = '.card, .metric-card, .command-hero-section, .hud-card, .about-box';

    const resetCard = (el) => {
      if (!el) return;
      el.style.setProperty('--rx', '0deg');
      el.style.setProperty('--ry', '0deg');
      el.style.setProperty('--tz', '0px');
      el.style.setProperty('--glare-alpha', '0');
      el.classList.remove('is-3d-hovered');
    };

    const handlePointerMove = (e) => {
      // Update global ambient 3D cursor parallax coordinates
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      document.documentElement.style.setProperty('--global-mx', `${((e.clientX / vw) * 100).toFixed(1)}%`);
      document.documentElement.style.setProperty('--global-my', `${((e.clientY / vh) * 100).toFixed(1)}%`);

      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;

      // Keep interactive maps and WebGL canvases flat while dragging/panning inside them
      if (target.closest('.leaflet-container, canvas, input[type="range"]')) {
        if (activeCard) {
          resetCard(activeCard);
          activeCard = null;
        }
        return;
      }

      const card = target.closest(SELECTOR);
      if (activeCard && activeCard !== card) {
        resetCard(activeCard);
        activeCard = null;
      }

      if (card) {
        activeCard = card;
        const rect = card.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const x = e.clientX - rect.left;
          const y = e.clientY - rect.top;
          const nx = (x / rect.width) * 2 - 1;
          const ny = (y / rect.height) * 2 - 1;
          // Scale max tilt angle softly based on card size so large panels tilt gently and small cards pop
          const maxDeg = rect.width > 650 ? 2.4 : (rect.width > 380 ? 4.2 : 6.5);
          const rx = (-ny * maxDeg).toFixed(2);
          const ry = (nx * maxDeg).toFixed(2);
          card.style.setProperty('--mx', `${x.toFixed(0)}px`);
          card.style.setProperty('--my', `${y.toFixed(0)}px`);
          card.style.setProperty('--rx', `${rx}deg`);
          card.style.setProperty('--ry', `${ry}deg`);
          card.style.setProperty('--tz', '8px');
          card.style.setProperty('--glare-alpha', '1');
          card.classList.add('is-3d-hovered');
        }
      }
    };

    const handlePointerLeaveWindow = () => {
      if (activeCard) {
        resetCard(activeCard);
        activeCard = null;
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('blur', handlePointerLeaveWindow);
    document.addEventListener('mouseleave', handlePointerLeaveWindow);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('blur', handlePointerLeaveWindow);
      document.removeEventListener('mouseleave', handlePointerLeaveWindow);
      if (activeCard) resetCard(activeCard);
    };
  }, []);

  return (
    <div className="app-container">
      {/* LEFT SIDEBAR */}
      <Sidebar
        isOpen={sidebarOpen}
        isDesktopHidden={desktopSidebarHidden}
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenModal={(type) => setModalState({ isOpen: true, type })}
        onDownloadApp={() => setIsDownloadModalOpen(true)}
      />

      {/* MAIN WRAPPER */}
      <main className="main-wrapper">
        <Header
          onToggleSidebar={handleToggleSidebar}
          isSidebarHidden={desktopSidebarHidden}
          onOpenAlerts={() => setActiveTab('alerts')}
          onOpenProfile={() => setActiveTab('about')}
          onDownloadApp={() => setIsDownloadModalOpen(true)}
          activeLocation={activeLocation}
          homeLocation={homeLocation}
          locationTab={locationTab}
          onSwitchToMyLocation={handleSwitchToMyLocation}
          onSwitchToExplore={handleSwitchToExplore}
          isFetchingRealTelemetry={isFetchingRealTelemetry}
          onLocationChange={handleLocationTelemetrySync}
        />

        {/* Real-time Telemetry Ingestion Banner */}
        {isFetchingRealTelemetry && (
          <div style={{
            background: 'rgba(2, 132, 199, 0.16)',
            borderBottom: '1px solid rgba(56, 189, 248, 0.35)',
            padding: '8px 24px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '0.82rem',
            color: '#38bdf8',
            fontWeight: 600,
            zIndex: 40
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="live-pulsing-dot" style={{ background: '#38bdf8', width: '8px', height: '8px' }} />
              <span>{telemetrySyncStatus || `Ingesting real-time Open-Meteo & Copernicus telemetry for ${activeLocation.name}...`}</span>
            </div>
            <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>Live Planetary Stream</span>
          </div>
        )}

        {/* Persistent Telemetry Transparency Banner (Source, Status, Inundation Depth) */}
        {activeTab !== 'chatbot' && (
          <LocationTransparencyBanner
            activeLocation={activeLocation}
            params={params}
            prediction={prediction}
            isFetchingRealTelemetry={isFetchingRealTelemetry}
            onLocationChange={handleLocationTelemetrySync}
            externalModalOpen={isLocationModalOpen}
            onCloseExternalModal={() => setIsLocationModalOpen(false)}
          />
        )}

        <Suspense fallback={<div style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>Loading module...</div>}>
        {activeTab === 'cyclone' ? (
          /* TROPICAL CYCLONE MONITOR & NIO FORECAST CONE VIEW */
          <CycloneMonitorView
            initialCycloneId={selectedCycloneIdForView}
            onBackToDashboard={() => setActiveTab('dashboard')}
            onSelectLocationForFloodPredict={handleGlobePredict}
          />
        ) : activeTab === 'map' ? (
          /* 3D WORLD GLOBE & CARTOGRAPHIC GIS ATLAS VIEW */
          <GlobeRiskMap
            onBackToDashboard={() => setActiveTab('dashboard')}
            onSelectLocationForPredict={handleGlobePredict}
            activeLocation={activeLocation}
            currentParams={params}
            currentPrediction={prediction}
            onLocationChange={handleLocationTelemetrySync}
            onOpenHistoryModal={() => setActiveTab('historical')}
          />
        ) : activeTab === 'evacuation' ? (
          /* SATELLITE ROAD BLOCKAGE & OFFLINE EVACUATION NAVIGATOR — STRICTLY LOCKED TO USER'S SET HOME LOCATION */
          <EvacuationRouteView
            onBackToDashboard={() => setActiveTab('dashboard')}
            activeLocation={homeLocation}
            homeLocation={homeLocation}
            exploredLocation={exploredLocation}
            locationTab={locationTab}
            onSwitchToMyLocation={handleSwitchToMyLocation}
            onOpenChangeHomeLocation={() => {
              setLocationTab('myLocation');
              setIsLocationModalOpen(true);
            }}
            homePrediction={prediction}
            homeParams={params}
            onDownloadApp={() => setIsDownloadModalOpen(true)}
          />
        ) : activeTab === 'predict' ? (
          /* FULL-PAGE PRODUCTION PREDICT RISK STUDIO */
          <PredictRiskView
            currentLocation={activeLocation}
            homeLocation={homeLocation}
            exploredLocation={exploredLocation}
            locationTab={locationTab}
            onSwitchToMyLocation={handleSwitchToMyLocation}
            onSwitchToExplore={handleSwitchToExplore}
            onUpdateHomeLocation={handleUpdateHomeLocation}
            params={params}
            prediction={prediction}
            onBackToDashboard={() => setActiveTab('dashboard')}
            onLocationChange={handleLocationTelemetrySync}
            onOpenPerformance={() => setActiveTab('performance')}
            onOpenTimeline={() => setActiveTab('timeline')}
          />
        ) : activeTab === 'performance' ? (
          /* FULL-PAGE INTERACTIVE MODEL PERFORMANCE & EVALUATION STUDIO */
          <ModelPerformanceView
            metrics={modelMetrics}
            onBackToDashboard={() => setActiveTab('dashboard')}
            onOpenPredict={() => setActiveTab('predict')}
          />
        ) : activeTab === 'historical' ? (
          /* FULL-PAGE HISTORICAL DATA & DISASTER REGISTRY VIEW */
          <HistoricalDataView
            currentLocation={activeLocation}
            onBackToDashboard={() => setActiveTab('dashboard')}
            onOpenCyclone={(cycId) => {
              if (cycId) setSelectedCycloneIdForView(cycId);
              setActiveTab('cyclone');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        ) : activeTab === 'alerts' || activeTab === 'reports' ? (
          /* FULL-PAGE ALERTS SCORING & 7-DAY RAINFALL REPORTS VIEW */
          <AlertsReportsView
            currentLocation={activeLocation}
            params={params}
            prediction={prediction}
            onBackToDashboard={() => setActiveTab('dashboard')}
            onLocationChange={handleLocationTelemetrySync}
            onOpenCyclone={(cycId) => {
              if (cycId) setSelectedCycloneIdForView(cycId);
              setActiveTab('cyclone');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        ) : activeTab === 'explainer' ? (
          /* FULL-PAGE AI EXPLAINER & EVACUATION PROTOCOLS + SYLLABUS AUDIT (CO4 | L6) */
          <AiExplainerView
            currentLocation={activeLocation}
            params={params}
            prediction={prediction}
            onBackToDashboard={() => setActiveTab('dashboard')}
            onOpenPredict={() => setActiveTab('predict')}
            onOpenMap={() => setActiveTab('map')}
            onOpenPerformance={() => setActiveTab('performance')}
          />
        ) : activeTab === 'chatbot' ? (
          /* DEDICATED FULL-PAGE FLOOD PREVENTION AI CHATBOT (POWERED BY GOOGLE GEMINI) */
          <FloodPreventionChatbotView
            currentLocation={activeLocation}
            params={params}
            prediction={prediction}
            onBackToDashboard={() => setActiveTab('dashboard')}
            onOpenPredict={() => setActiveTab('predict')}
            onOpenMap={() => setActiveTab('map')}
          />
        ) : activeTab === 'about' ? (
          /* FULL-PAGE ABOUT PROJECT & ARCHITECTURE GUIDE VIEW */
          <AboutProjectView
            onBackToDashboard={() => setActiveTab('dashboard')}
          />
        ) : (
          /* STANDARD DASHBOARD VIEW */

          <div className="dashboard-content">
            {/* HERO DISASTER RADAR & ANTHROPOMORPHIC 3D AI RESCUE GUARDIAN */}
            <section className="command-hero-section">
              <div className="command-hero-left">
                <div className="hero-eyebrow">
                  <span className="live-pulsing-dot" />
                  <span>SATELLITE METEOROLOGICAL INTELLIGENCE</span>
                </div>
                <h2 className="hero-main-title">
                  Predict Flood Risk <span style={{ color: '#38bdf8' }}>Before It Becomes a Disaster.</span>
                </h2>
                <p className="hero-description">
                  Real-time meteorological, hydrological, and geospatial intelligence powered by a calibrated 25-feature RF + XGBoost ensemble. Ingesting live Open-Meteo weather & soil moisture, GloFAS river discharge, Copernicus DEM, and OpenStreetMap infrastructure.
                </p>
                <div className="hero-cta-group">
                  <button className="primary-cta-btn" onClick={() => handleSelectTab('predict')}>
                    <span>⚡ Predict Risk Studio</span>
                  </button>
                  <button className="secondary-cta-btn" onClick={() => handleSelectTab('cyclone')} style={{ borderColor: 'rgba(56, 189, 248, 0.45)', color: '#38bdf8' }}>
                    <span>🌀 Cyclone & Coastal Risk</span>
                  </button>
                  <button className="secondary-cta-btn" onClick={() => handleSelectTab('map')}>
                    <span>🌐 3D World Globe & GIS</span>
                  </button>
                  <button className="secondary-cta-btn" onClick={() => handleSelectTab('evacuation')} style={{ borderColor: 'rgba(16, 185, 129, 0.4)', color: '#10b981' }}>
                    <span>🛡️ Offline Evacuation & Roads</span>
                  </button>
                </div>
                <div className="hero-features-strip">
                  <span>✓ 25 Hydrological & Geospatial Features</span>
                  <span>✓ 60% RF + 40% XGBoost Ensemble</span>
                  <span>✓ Live Weather, Soil, River & DEM</span>
                </div>
              </div>
              <div className="command-hero-right">
                <SplineAiGuardian
                  probability={prediction.probability}
                  riskLevel={prediction.riskLevel}
                  rainfall24h={params.rainfall24h}
                  elevation={params.elevation}
                  location={params.location}
                />
              </div>
            </section>

            {/* TOP 4 METRICS CARDS */}
            <TopMetrics
              probability={prediction.probability}
              riskLevel={prediction.riskLevel}
              location={prediction.location}
              latitude={prediction.latitude}
              longitude={prediction.longitude}
              recommendation={prediction.recommendation}
              prediction={prediction}
              locationTab={locationTab}
              homeLocation={homeLocation}
              onSwitchToMyLocation={handleSwitchToMyLocation}
              onOpenExplainer={() => setActiveTab('explainer')}
            />


            {/* TWO-COLUMN GRID */}
            <div className="main-grid">
              {/* LEFT COLUMN: Input Parameters & Top Risk Factors */}
              <div className="left-column">
                <ExecutiveLiveBriefing
                  params={params}
                  prediction={prediction}
                  homeLocation={homeLocation}
                  activeLocation={activeLocation}
                  locationTab={locationTab}
                  onSwitchToMyLocation={handleSwitchToMyLocation}
                  onRefreshLive={() => handleLocationTelemetrySync(activeLocation, null, null, locationTab === 'explore')}
                  isLoading={isLoading || isFetchingRealTelemetry}
                  onOpenPredictStudio={() => handleSelectTab('predict')}
                  onOpenEvacuation={() => handleSelectTab('evacuation')}
                  onOpenCyclone={() => handleSelectTab('cyclone')}
                />
              </div>

              {/* RIGHT COLUMN: Risk Map, Model Performance & Recent Predictions */}
              <div className="right-column">
                <RiskMap
                  stations={stations}
                  onSelectStation={handleSelectStation}
                  onOpenMiraMap={() => setActiveTab('map')}
                  activeLocation={activeLocation}
                />

                <div className="bottom-split-grid">
                  <ModelPerformance
                    metrics={modelMetrics}
                    onOpenFullPerformance={() => setActiveTab('performance')}
                  />
                  <RecentPredictions predictions={recentPredictions} />
                </div>

              </div>
            </div>

            {/* FOOTER BANNER */}
            <InfoBanner />
          </div>
        )}
        </Suspense>
      </main>

      {/* REUSABLE MODAL (FOR FLOATING AUDIT/INSPECTIONS) */}
      <Modal
        isOpen={modalState.isOpen}
        type={modalState.type}
        onClose={() => setModalState({ isOpen: false, type: null })}
        currentLocation={activeLocation}
        params={params}
        prediction={prediction}
        onLocationChange={handleLocationTelemetrySync}
      />

      {/* DEDICATED PWA & MOBILE/PC APP INSTALLATION MODAL */}
      <InstallAppModal
        isOpen={isDownloadModalOpen}
        onClose={() => setIsDownloadModalOpen(false)}
      />

      {/* FLOATING FLOODGUARD AI CHATBOT SUMMON LAUNCHER */}
      {activeTab !== 'chatbot' && (
        <button
          onClick={() => handleSelectTab('chatbot')}
          style={{
            position: 'fixed',
            bottom: '24px',
            right: '28px',
            background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
            color: '#ffffff',
            border: '1px solid rgba(56, 189, 248, 0.4)',
            borderRadius: '30px',
            padding: '12px 20px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            fontSize: '0.9rem',
            fontWeight: 800,
            cursor: 'pointer',
            boxShadow: '0 8px 25px rgba(2, 132, 199, 0.55)',
            zIndex: 99,
            transition: 'all 0.2s ease'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.transform = 'translateY(-2px) scale(1.04)';
            e.currentTarget.style.boxShadow = '0 12px 30px rgba(2, 132, 199, 0.75)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.transform = 'translateY(0) scale(1)';
            e.currentTarget.style.boxShadow = '0 8px 25px rgba(2, 132, 199, 0.55)';
          }}
        >
          <span style={{ fontSize: '1.25rem' }}>🛡️</span>
          <span>Ask FloodGuard AI</span>
          <span style={{
            background: '#ffffff',
            color: '#0284c7',
            borderRadius: '12px',
            padding: '2px 8px',
            fontSize: '0.7rem',
            fontWeight: 800
          }}>
            Gemini
          </span>
        </button>
      )}

    </div>
  );
}
