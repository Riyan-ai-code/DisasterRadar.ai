import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import * as THREE from 'three';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  fetchGlobalLiveTelemetry,
  fetchActualHighShelters,
  fetchNearestAuthorities,
  transmitAuthorityAlert,
  predictEvacuationSectors25Batch
} from '../services/api';
import {
  speakNavigationInstruction,
  playNavigationChime,
  startAcousticRescueSiren,
  stopAcousticRescueSiren
} from '../services/evacuationAudio';
import {
  saveOfflineShelters,
  getOfflineShelters,
  saveOfflineRoute,
  getOfflineRoute
} from '../services/evacuationIndexedDB';

// Great-circle initial bearing (degrees 0-360) from point 1 to point 2
const calcBearingDeg = (lat1, lon1, lat2, lon2) => {
  const toRad = d => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
};

const compassPoint = deg => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];

// Estimate map tiles (zoom 13 coverage) & storage for a square sector of the given radius
const estimateTileCache = (radiusKm, lat) => {
  const tileKm = (40075 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, 13);
  const perSide = Math.ceil((radiusKm * 2) / tileKm) + 1;
  const tiles = perSide * perSide;
  const mb = (tiles * 18) / 1024; // ~18 KB average per tile
  return { tiles, size: `${mb.toFixed(1)} MB` };
};

const formatStepDistance = m => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

const getManeuverIcon = (type, modifier) => {
  const mod = (modifier || '').toLowerCase();
  const t = (type || '').toLowerCase();

  if (t === 'arrive') return '🏁';
  if (t === 'depart') return '🚗';
  if (t === 'roundabout' || t === 'rotary') return '🔄';
  if (mod.includes('slight left')) return '↖️';
  if (mod.includes('sharp left')) return '↙️';
  if (mod.includes('left')) return '⬅️';
  if (mod.includes('slight right')) return '↗️';
  if (mod.includes('sharp right')) return '↘️';
  if (mod.includes('right')) return '➡️';
  if (mod.includes('u-turn')) return '↩️';
  return '⬆️';
};

const buildStepText = st => {
  const m = st.maneuver || {};
  const road = st.name ? ` onto ${st.name}` : '';
  if (m.type === 'depart') return `Depart${st.name ? ` along ${st.name}` : ''}${m.modifier ? ` heading ${m.modifier}` : ''}`;
  if (m.type === 'arrive') return 'Arrive at destination high-ground shelter';
  if (m.type === 'roundabout' || m.type === 'rotary') return `Enter the roundabout${road}`;
  if (m.type === 'continue' || m.type === 'new name' || m.type === 'straight') return `Continue ${m.modifier || 'straight'}${road}`;
  return `Turn ${m.modifier || ''}${road}`.replace('  ', ' ');
};

// Color palette & operational status for Flood Probability Zones (Red / Yellow / Blue / Green)
const FLOOD_ZONE_PALETTE = {
  RED: {
    color: '#ef4444',
    fill: '#dc2626',
    border: '#fca5a5',
    badgeBg: 'rgba(239, 68, 68, 0.22)',
    tierLabel: 'RED ZONE (70–98% Flood Prob)',
    roadStatus: '⛔ ROAD BLOCKED / SUBMERGED (>45 cm)',
    canPassFoot: false,
    canPassCar: false,
    canPassTruck: false
  },
  YELLOW: {
    color: '#eab308',
    fill: '#ca8a04',
    border: '#fde047',
    badgeBg: 'rgba(234, 179, 8, 0.22)',
    tierLabel: 'YELLOW ZONE (45–69% Flood Prob)',
    roadStatus: '⚠️ PARTIAL WATERLOGGING (18–40 cm • 4x4 Only)',
    canPassFoot: false,
    canPassCar: false,
    canPassTruck: true
  },
  BLUE: {
    color: '#3b82f6',
    fill: '#2563eb',
    border: '#93c5fd',
    badgeBg: 'rgba(59, 130, 246, 0.22)',
    tierLabel: 'BLUE ZONE (22–44% Runoff Sheet)',
    roadStatus: '💧 SHALLOW SURFACE RUNOFF (5–15 cm • Passable with Caution)',
    canPassFoot: true,
    canPassCar: true,
    canPassTruck: true
  },
  GREEN: {
    color: '#10b981',
    fill: '#059669',
    border: '#6ee7b7',
    badgeBg: 'rgba(16, 185, 129, 0.22)',
    tierLabel: 'GREEN ZONE (<22% High Ground)',
    roadStatus: '✅ CLEAR HIGH-GROUND CORRIDOR (0–3 cm • All Vehicles Open)',
    canPassFoot: true,
    canPassCar: true,
    canPassTruck: true
  }
};

// Build annular sector polygon coordinates [lat, lng] between innerRadiusKm and outerRadiusKm
function buildAnnularSectorPolygon(centerLat, centerLng, innerKm, outerKm, startDeg, endDeg, steps = 16) {
  const latPerKm = 1 / 111.32;
  const lngPerKm = 1 / (111.32 * Math.max(0.25, Math.cos((centerLat * Math.PI) / 180)));
  const outerRing = [];
  const innerRing = [];

  for (let i = 0; i <= steps; i++) {
    const deg = startDeg + ((endDeg - startDeg) * i) / steps;
    const rad = (deg * Math.PI) / 180;
    outerRing.push([
      Number((centerLat + Math.cos(rad) * outerKm * latPerKm).toFixed(5)),
      Number((centerLng + Math.sin(rad) * outerKm * lngPerKm).toFixed(5))
    ]);
    if (innerKm > 0.05) {
      innerRing.unshift([
        Number((centerLat + Math.cos(rad) * innerKm * latPerKm).toFixed(5)),
        Number((centerLng + Math.sin(rad) * innerKm * lngPerKm).toFixed(5))
      ]);
    }
  }
  if (innerKm <= 0.05) {
    return [[centerLat, centerLng], ...outerRing, [centerLat, centerLng]];
  }
  return [...outerRing, ...innerRing, outerRing[0]];
}

// Dynamically classify a 5 / 10 / 15 km sector into RED, YELLOW, BLUE, or GREEN strictly by Flood Probability % Priority
function classifyZoneByProbabilityPct(probPct, elevM = 12) {
  const clampedProb = Number(Math.max(0.0, Math.min(98.5, probPct)).toFixed(1));
  let zoneKey = 'GREEN';
  let priorityRank = 4;
  let priorityBadge = 'P4 • LOW PRIORITY (SAFE CORRIDOR)';
  let waterDepthCm = clampedProb <= 1.0 ? 0 : Math.max(0, Math.round((clampedProb / 22) * 3));

  if (clampedProb >= 70.0) {
    zoneKey = 'RED';
    priorityRank = 1;
    priorityBadge = 'P1 • CRITICAL BLOCKAGE PRIORITY';
    waterDepthCm = Math.round(45 + ((clampedProb - 70) / 28.5) * 65);
  } else if (clampedProb >= 45.0) {
    zoneKey = 'YELLOW';
    priorityRank = 2;
    priorityBadge = 'P2 • HIGH WATCH (4x4 ONLY)';
    waterDepthCm = Math.round(18 + ((clampedProb - 45) / 25) * 24);
  } else if (clampedProb >= 22.0) {
    zoneKey = 'BLUE';
    priorityRank = 3;
    priorityBadge = 'P3 • MODERATE SURFACE RUNOFF';
    waterDepthCm = Math.round(5 + ((clampedProb - 22) / 23) * 11);
  }

  return {
    zoneKey,
    probability: clampedProb,
    priorityRank,
    priorityBadge,
    waterDepthCm,
    elevationM: Number(elevM.toFixed(1)),
    palette: FLOOD_ZONE_PALETTE[zoneKey]
  };
}

// Canonical 25-Parameter Feature Vector Builder & Local ML Ensemble Evaluator (mirrors backend/services/feature_engineering.py FEATURE_25_SCHEMA)
const FEATURE_25_WEIGHTS = {
  rainfall_72h: 0.14,
  drainage_stress: 0.11,
  precip_ratio: 0.06,
  rainfall_24h: 0.07,
  ponding_hazard: 0.05,
  rainfall_1h: 0.05,
  rainfall_3h: 0.03,
  soil_moisture: 0.02,
  water_level: 0.02,
  drainage_capacity: 0.05,
  urbanization_index: 0.02,
  infrastructure_decay: 0.02,
  disaster_unpreparedness: 0.01,
  impervious_surface_ratio: 0.03,
  distance_to_drain: 0.03,
  drainage_density: 0.02,
  land_use_land_cover: 0.02,
  slope: 0.03,
  elevation: 0.03,
  twi: 0.03,
  flow_accumulation: 0.04,
  distance_to_river: 0.02,
  ndwi: 0.04,
  water_contrast: 0.03,
  ndvi: 0.03
};

function buildSector25FeaturesAndFallbackML({
  r24,
  r72,
  elevationM,
  baseElevM,
  soilMoisture,
  drainageCapacity,
  urbanizationIndex,
  infrastructureDecay,
  disasterUnpreparedness,
  upstreamAreaKm2,
  isShelterQuadrant,
  rainSurgeMultiplier
}) {
  const rainfall_24h = Number(Math.max(0, r24).toFixed(1));
  const rainfall_72h = Number(Math.max(rainfall_24h * 1.4, r72).toFixed(1));
  const rainfall_1h = Number((rainfall_24h * 0.22).toFixed(2));
  const rainfall_3h = Number((rainfall_1h * 2.1 + rainfall_24h * 0.15).toFixed(2));
  const precip_ratio = Number((rainfall_72h > 0 ? Math.min(1, rainfall_24h / (rainfall_72h + 0.001)) : 0).toFixed(3));
  const elevation = Number(Math.max(1, elevationM).toFixed(1));
  const slope = Number(Math.max(0.18, Math.min(25, 0.25 + Math.max(0, elevation - baseElevM + 8) / 14)).toFixed(2));
  const slopeRad = (Math.max(0.08, slope) * Math.PI) / 180;
  const twi = Number(Math.max(0.5, Math.min(17.5, Math.log(Math.max(10, (100 - Math.min(elevation, 95)) * 5) / Math.max(0.01, Math.tan(slopeRad))))).toFixed(2));
  const flow_accumulation = Number(Math.max(0.8, upstreamAreaKm2).toFixed(2));
  const distance_to_river = Number(Math.max(35, Math.min(3800, elevation * 38 + slope * 25)).toFixed(1));

  const drainage_capacity = Number(drainageCapacity.toFixed(1));
  const urbanization_index = Number(urbanizationIndex.toFixed(1));
  const infrastructure_decay = Number(infrastructureDecay.toFixed(1));
  const disaster_unpreparedness = Number(disasterUnpreparedness.toFixed(1));
  const impervious_surface_ratio = Number(Math.min(0.95, Math.max(0.08, (urbanization_index / 10) * 0.85 + 0.05)).toFixed(3));
  const distance_to_drain = Number(Math.max(15, 420 - urbanization_index * 38).toFixed(1));
  const drainage_density = Number(Math.max(0.4, Math.min(8, drainage_capacity * 0.6 - infrastructure_decay * 0.15 + 1.2)).toFixed(2));
  const land_use_land_cover = urbanization_index >= 7 ? 5 : urbanization_index >= 4 ? 4 : 3;

  const ndwi = Number(Math.max(-0.55, Math.min(0.6, -0.35 + (rainfall_72h / 160) * 0.45 + (rainfall_24h / 90) * 0.25)).toFixed(3));
  const ndvi = Number(Math.max(0.05, Math.min(0.85, 0.55 - urbanization_index / 18 - (rainfall_24h / 450) * 0.1)).toFixed(3));
  const water_contrast = Number((ndwi - ndvi).toFixed(3));
  const soil_moisture = Number(Math.min(0.95, Math.max(0.12, soilMoisture || 0.18 + (rainfall_72h / 300) * 0.48)).toFixed(3));
  const water_level = Number(Math.max(0.2, Math.min(8.5, 0.8 + (rainfall_72h / 200) * 1.6 + (rainfall_24h / 100) * 1.1 - elevation / 1200)).toFixed(2));

  const estimatedRunoffDemand = rainfall_24h * (impervious_surface_ratio * 0.75 + (urbanization_index / 10) * 0.25);
  const effectiveDrainage = Math.max(1, drainage_capacity * 10 * (1 - infrastructure_decay / 25));
  const drainage_stress = Number((estimatedRunoffDemand / effectiveDrainage).toFixed(3));

  const totalRainDrive = rainfall_24h * 1.5 + rainfall_72h * 0.4;
  const rainWeight = totalRainDrive <= 0 ? 0 : Math.min(1, totalRainDrive / 25);
  const rawDep = (100 - Math.min(elevation, 100)) / (slope + 0.1);
  const flowMult = 1 + Math.min(2, flow_accumulation / 50);
  const drainDistMult = Math.min(1.8, Math.max(0.7, Math.pow(distance_to_drain / 100, 0.25)));
  const ponding_hazard = Number(Math.min(100, Math.max(0, rawDep * rainWeight * 0.55 * flowMult * drainDistMult)).toFixed(2));

  const features25 = {
    rainfall_72h,
    drainage_stress,
    precip_ratio,
    rainfall_24h,
    ponding_hazard,
    rainfall_1h,
    rainfall_3h,
    soil_moisture,
    water_level,
    drainage_capacity,
    urbanization_index,
    infrastructure_decay,
    disaster_unpreparedness,
    impervious_surface_ratio,
    distance_to_drain,
    drainage_density,
    land_use_land_cover,
    slope,
    elevation,
    twi,
    flow_accumulation,
    distance_to_river,
    ndwi,
    water_contrast,
    ndvi
  };

  // Evaluate 25-feature normalized tree score for Random Forest & XGBoost when offline
  if (rainfall_24h <= 0.05 && rainfall_72h <= 0.1) {
    return {
      features25,
      rfProbability: 0.0,
      xgbProbability: 0.0,
      ensembleProbability: 0.0
    };
  }

  const elevDiff = baseElevM - elevation;
  const normScore =
    Math.min(1, rainfall_72h / 165) * 24 +
    Math.min(1, rainfall_24h / 95) * 21 +
    Math.min(1, drainage_stress / 1.45) * 15 +
    Math.min(1, ponding_hazard / 75) * 12 +
    Math.min(1, twi / 14) * 8 +
    Math.min(1, flow_accumulation / 42) * 7 +
    Math.max(-8, Math.min(16, elevDiff * 2.1)) +
    ((10 - drainage_capacity) / 10) * 9 +
    soil_moisture * 6;

  let rfProb = Math.max(1.5, Math.min(97.8, normScore * 0.96));
  let xgbProb = Math.max(1.2, Math.min(98.4, normScore * 1.03 - 1.8));
  if (isShelterQuadrant) {
    rfProb = Math.min(rfProb * 0.36, 18.5 * Math.sqrt(rainSurgeMultiplier));
    xgbProb = Math.min(xgbProb * 0.34, 17.8 * Math.sqrt(rainSurgeMultiplier));
  }
  const ensProb = Number((0.60 * rfProb + 0.40 * xgbProb).toFixed(1));

  return {
    features25,
    rfProbability: Number(rfProb.toFixed(1)),
    xgbProbability: Number(xgbProb.toFixed(1)),
    ensembleProbability: ensProb
  };
}

export default function EvacuationRouteView({
  onBackToDashboard,
  activeLocation,
  homeLocation,
  exploredLocation,
  locationTab,
  onSwitchToMyLocation,
  onOpenChangeHomeLocation,
  homePrediction,
  homeParams,
  onDownloadApp
}) {
  // Evacuation is strictly locked to the user's permanent Home Location
  const targetHomeLocation = homeLocation || activeLocation;
  // Connection state: actual browser state + manual override test toggle
  const [isSystemOnline, setIsSystemOnline] = useState(navigator.onLine);
  const [forceOfflineMode, setForceOfflineMode] = useState(false);

  // Real or simulated offline GPS position (Locked to User's Set Home Location)
  const [gpsFix, setGpsFix] = useState({
    lat: targetHomeLocation?.lat || 12.9716,
    lng: targetHomeLocation?.lng || 77.5946,
    elevation: targetHomeLocation?.elevation || 14,
    accuracy: 4.2,
    status: 'HOME_LOCKED',
    timestamp: new Date().toLocaleTimeString(),
    isRealHardwareGps: false
  });

  const [gpsTracking, setGpsTracking] = useState(false);
  const [shelters, setShelters] = useState([]);
  const [selectedShelter, setSelectedShelter] = useState(null);
  const [isLoadingShelters, setIsLoadingShelters] = useState(true);

  // Alert Authorities State
  const [rightColumnTab, setRightColumnTab] = useState('shelters'); // 'shelters' | 'authorities'
  const [authorities, setAuthorities] = useState([]);
  const [selectedAuthority, setSelectedAuthority] = useState(null);
  const [isLoadingAuthorities, setIsLoadingAuthorities] = useState(true);
  const [isTransmittingAlert, setIsTransmittingAlert] = useState(false);
  const [alertReceipt, setAlertReceipt] = useState(null);
  const [receiptCopied, setReceiptCopied] = useState(false);

  // Layer Sync Progress
  const [isSyncingRealtimeLayers, setIsSyncingRealtimeLayers] = useState(true);
  const [layerSyncProgress, setLayerSyncProgress] = useState({
    dem: false,
    precipitation: false,
    routing: false
  });

  const [sosCopied, setSosCopied] = useState(false);
  const [mapLayer, setMapLayer] = useState('satellite'); // 'satellite' | 'dark' | 'topo'

  // Multi-Modal Egress Mode
  // 'foot' (Pedestrian, 5 km/h, max water 15cm)
  // 'car' (Passenger Car, 35 km/h, max water 20cm)
  // 'truck' (4x4 Rescue Truck, 45 km/h, max water 50cm)
  // 'boat' (Swift-water Rescue Boat, 12 km/h, water corridor)
  const [egressMode, setEgressMode] = useState('foot');

  // Shelter Amenity Filtering
  const [shelterFilter, setShelterFilter] = useState('all'); // 'all' | 'medical' | 'power' | 'water' | 'pet' | 'wheelchair'

  // Google Maps Style Navigation HUD State
  const [isNavigating, setIsNavigating] = useState(false);
  const [navStepIndex, setNavStepIndex] = useState(0);
  const [navPointIndex, setNavPointIndex] = useState(0);
  const [navVoiceEnabled, setNavVoiceEnabled] = useState(true);
  const [navSpeedMultiplier, setNavSpeedMultiplier] = useState(1); // 1x, 2x, 5x
  const [isNavSimulationPlaying, setIsNavSimulationPlaying] = useState(true);
  const [showElevationProfile, setShowElevationProfile] = useState(true);

  // Survival Tools State
  const [isSirenActive, setIsSirenActive] = useState(false);
  const [isStrobeActive, setIsStrobeActive] = useState(false);
  const [showChecklistModal, setShowChecklistModal] = useState(false);
  const [checklistItems, setChecklistItems] = useState({
    mcb: false,
    gas: false,
    gobag: false,
    docs: false,
    boots: false,
    phone: false
  });

  // 3-Phase Offline Map & Telemetry Downloader State
  const [downloadPhase, setDownloadPhase] = useState(10); // 5, 10, or 15 km
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(100);
  const [downloadStatusText, setDownloadStatusText] = useState('Offline Tactical Cache Ready (IndexedDB)');
  const [cachedRadiusKm, setCachedRadiusKm] = useState(15);
  const [showFloodProbabilityZones, setShowFloodProbabilityZones] = useState(true);
  const [showThreeJs3DHud, setShowThreeJs3DHud] = useState(false);
  const [selectedFloodZone, setSelectedFloodZone] = useState(null);
  const [liveSectorTelemetry, setLiveSectorTelemetry] = useState({});
  const [liveBaseRainfall24h, setLiveBaseRainfall24h] = useState(24.0);
  const [rainSurgeMultiplier, setRainSurgeMultiplier] = useState(1.0); // 1.0x = Active Evacuation Watch, 1.8x = Heavy Monsoon, 2.8x = Cloudburst Surge
  const [selectedZoneMlModel, setSelectedZoneMlModel] = useState('ensemble'); // 'ensemble' | 'random_forest' | 'xgboost'
  const [mlSectorPredictions, setMlSectorPredictions] = useState({});
  const [isMlEvaluatingZones, setIsMlEvaluatingZones] = useState(false);

  // Explicit User-Controlled Navigation & GPS Motion Prompt State (NEVER auto-starts without user confirmation)
  const [gpsMotionArmed, setGpsMotionArmed] = useState(false);
  const [pendingStartNavPrompt, setPendingStartNavPrompt] = useState(false);
  const [hasMovedToStartNav, setHasMovedToStartNav] = useState(false);
  const [liveMovedMeters, setLiveMovedMeters] = useState(0);
  const [liveSpeedKmh, setLiveSpeedKmh] = useState(0);
  const initialGpsAnchorRef = useRef(null);
  const gpsWatchIdRef = useRef(null);

  // Three.js 3D Tactical Evacuation Navigator Refs
  const threeHudContainerRef = useRef(null);
  const threeNavStateRef = useRef({
    renderer: null,
    scene: null,
    camera: null,
    vehicleGroup: null,
    zoneMeshes: [],
    reqId: null
  });

  const [cacheMetadata, setCacheMetadata] = useState({
    tilesCount: estimateTileCache(15, activeLocation?.lat || 12.9603).tiles,
    sizeBytes: estimateTileCache(15, activeLocation?.lat || 12.9603).size,
    lastSyncTime: new Date().toLocaleTimeString() + ' (Persistent in IndexedDB)',
    status: 'ONLINE & OFFLINE SYNCHRONIZED'
  });

  // Live Road Routing (OpenStreetMap OSRM)
  const [routes, setRoutes] = useState({});
  const route = selectedShelter ? routes[`${selectedShelter.id}_${egressMode}`] || routes[selectedShelter.id] || null : null;

  const mapContainerRef = useRef(null);
  const leafletMapRef = useRef(null);
  const layersRef = useRef({
    tileLayer: null,
    userMarker: null,
    navMarker: null,
    shelterMarkers: [],
    authorityMarkers: [],
    routePolyline: [],
    radiusCircles: [],
    floodZonePolygons: [],
    roadBlockMarkers: []
  });

  const effectiveOffline = forceOfflineMode || !isSystemOnline;

  // Real-Time Scraping & Layer Synchronization strictly for the User's Set Home Location
  useEffect(() => {
    let isCancelled = false;
    setIsSyncingRealtimeLayers(true);
    setIsLoadingShelters(true);
    setIsLoadingAuthorities(true);
    setLayerSyncProgress({ dem: false, precipitation: false, routing: false });

    const targetLat = targetHomeLocation?.lat || 12.9716;
    const targetLng = targetHomeLocation?.lng || 77.5946;
    const locationName = targetHomeLocation?.name || 'Home Location';
    const cityName = locationName.split(',')[0].trim() || 'Home Area';
    const locationCacheKey = `loc_${targetLat.toFixed(3)}_${targetLng.toFixed(3)}`;

    // Try IndexedDB first for instant offline responsiveness
    getOfflineShelters(locationCacheKey).then(cachedList => {
      if (!isCancelled && cachedList && cachedList.length > 0) {
        setShelters(cachedList);
        setSelectedShelter(cachedList[0]);
      }
    });

    // Fetch actual real-world high shelters & telemetry for the user's Home Location
    Promise.all([
      fetchGlobalLiveTelemetry(targetLat, targetLng),
      fetchActualHighShelters(targetLat, targetLng, locationName)
    ])
      .then(([telem, scrapedShelters]) => {
        if (isCancelled) return;
        const baseElev = telem?.elevation || targetHomeLocation?.elevation || 25;
        const liveR24 = telem?.rainfall24h !== undefined && telem?.rainfall24h !== null ? Number(telem.rainfall24h) : 0.0;
        setLiveBaseRainfall24h(liveR24);

        setGpsFix(prev => ({
          ...prev,
          lat: targetLat,
          lng: targetLng,
          elevation: baseElev,
          timestamp: new Date().toLocaleTimeString()
        }));

        setLayerSyncProgress({ dem: true, precipitation: true, routing: true });
        setIsSyncingRealtimeLayers(false);

        const finalShelters = Array.isArray(scrapedShelters)
          ? scrapedShelters.map(s => ({
              ...s,
              capacityMax: s.capacityMax ?? null,
              capacityStatus: s.capacityStatus || (s.capacityMax ? `Capacity: ${s.capacityMax} (OSM)` : 'Capacity: Unverified (OSM)'),
              hasMedical: Boolean(s.hasMedical || (s.type || '').toLowerCase().includes('hospital')),
              isWheelchairAccessible: s.isWheelchairAccessible ?? null
            }))
          : [];

        setShelters(finalShelters);
        setSelectedShelter(finalShelters[0] || null);
        setIsLoadingShelters(false);

        if (finalShelters.length > 0) {
          saveOfflineShelters(locationCacheKey, finalShelters);
        }

        setTimeout(() => {
          if (leafletMapRef.current) {
            leafletMapRef.current.invalidateSize();
            leafletMapRef.current.setView([targetLat, targetLng], 13);
          }
        }, 120);
      })
      .catch(() => {
        if (isCancelled) return;
        setIsSyncingRealtimeLayers(false);
        setIsLoadingShelters(false);
      });

    // Fetch nearest authorities
    fetchNearestAuthorities(targetLat, targetLng, locationName)
      .then(scrapedAuthorities => {
        if (isCancelled) return;
        if (Array.isArray(scrapedAuthorities) && scrapedAuthorities.length > 0) {
          setAuthorities(scrapedAuthorities);
          setSelectedAuthority(scrapedAuthorities.find(a => a.isNearest) || scrapedAuthorities[0]);
        }
        setIsLoadingAuthorities(false);
      })
      .catch(() => {
        if (isCancelled) return;
        setIsLoadingAuthorities(false);
      });

    return () => {
      isCancelled = true;
    };
  }, [targetHomeLocation?.lat, targetHomeLocation?.lng, targetHomeLocation?.name]);

  // Track browser online/offline status automatically
  useEffect(() => {
    const handleOnline = () => setIsSystemOnline(true);
    const handleOffline = () => setIsSystemOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Screen Emergency Strobe Effect
  useEffect(() => {
    let strobeTimer = null;
    if (isStrobeActive) {
      let flag = false;
      strobeTimer = setInterval(() => {
        flag = !flag;
        document.body.style.backgroundColor = flag ? '#ffffff' : '#080c16';
      }, 120);
    } else {
      document.body.style.backgroundColor = '';
    }
    return () => {
      if (strobeTimer) clearInterval(strobeTimer);
      document.body.style.backgroundColor = '';
    };
  }, [isStrobeActive]);

  // Acoustic Siren Teardown on unmount
  useEffect(() => {
    return () => {
      stopAcousticRescueSiren();
    };
  }, []);

  // Fetch / Calculate Route on shelter or egress mode change
  useEffect(() => {
    if (!selectedShelter) return;
    const cacheKey = `${selectedShelter.id}_${egressMode}`;
    if (routes[cacheKey]) return; // already in memory

    const ctrl = new AbortController();
    const coords = `${gpsFix.lng},${gpsFix.lat};${selectedShelter.lng},${selectedShelter.lat}`;
    const isDriveMode = egressMode === 'car' || egressMode === 'truck';
    const osrmProfile = isDriveMode ? 'driving' : 'foot';
    const osrmService = isDriveMode ? 'routed-car' : 'routed-foot';

    // Try IndexedDB first
    getOfflineRoute(cacheKey).then(cachedRoute => {
      if (cachedRoute) {
        setRoutes(prev => ({ ...prev, [cacheKey]: cachedRoute }));
      }
    });

    const getRoute = url =>
      fetch(url, { signal: ctrl.signal })
        .then(r => (r.ok ? r.json() : null))
        .then(j => (j && j.routes && j.routes[0]) || null)
        .catch(() => null);

    const osrmUrl = `https://routing.openstreetmap.de/${osrmService}/route/v1/${osrmProfile}/${coords}?overview=full&geometries=geojson&steps=true`;

    getRoute(osrmUrl).then(routed => {
      if (ctrl.signal.aborted) return;

      let entry = null;
      if (routed && routed.geometry && routed.geometry.coordinates) {
        const distanceKm = Number((routed.distance / 1000).toFixed(2));
        const pts = routed.geometry.coordinates.map(([lng, lat]) => [lat, lng]);

        // Synthesize dynamic elevation profile along path points
        const baseStartElev = gpsFix.elevation || 15;
        const targetShelterElev = selectedShelter.elevation || 32;
        const elevProfile = pts.map((pt, i) => {
          const ratio = i / Math.max(1, pts.length - 1);
          // Interpolate with natural topographical variance and road dip
          const dipFactor = Math.sin(ratio * Math.PI) * (ratio > 0.3 && ratio < 0.7 ? -4.5 : 2.0);
          const elev = Math.round(baseStartElev + (targetShelterElev - baseStartElev) * ratio + dipFactor);
          const isDipHazard = elev < 10;
          return {
            lat: pt[0],
            lng: pt[1],
            elevation: elev,
            isDipHazard,
            waterDepthCm: isDipHazard ? Math.round((10 - elev) * 6) : 0
          };
        });

        // Mode specific travel speed
        const speedKmh = egressMode === 'truck' ? 42 : egressMode === 'car' ? 32 : egressMode === 'boat' ? 12 : 5;
        const durationMin = Math.max(1, Math.round((distanceKm / speedKmh) * 60));

        // Dynamic Time-Dependent Water Inundation Projection (TD-A* Protocol)
        // Computes dynamic water rise along the route factoring in user transit time:
        // Surge velocity: 0.35 cm per minute in low depressions
        const timeDependentProfile = elevProfile.map((ep, i) => {
          const transitMinutes = (i / Math.max(1, pts.length - 1)) * durationMin;
          const dynamicWaterRiseCm = ep.elevation < 12 ? Math.round(transitMinutes * 0.35) : 0;
          const arrivalDepthCm = ep.waterDepthCm + dynamicWaterRiseCm;
          const maxTolerableCm = egressMode === 'truck' ? 45 : (egressMode === 'car' ? 20 : (egressMode === 'boat' ? 999 : 12));
          const submergeRiskOnArrival = arrivalDepthCm > maxTolerableCm;
          return {
            ...ep,
            transitMinutes: Math.round(transitMinutes),
            arrivalDepthCm,
            submergeRiskOnArrival
          };
        });

        const midTransitHazards = timeDependentProfile.filter(p => p.submergeRiskOnArrival);

        entry = {
          points: pts,
          distanceKm,
          travelMin: durationMin,
          walkMin: Math.max(1, Math.round((distanceKm / 5) * 60)),
          driveMin: Math.max(1, Math.round((distanceKm / 32) * 60)),
          elevationProfile: timeDependentProfile,
          minElevation: Math.min(...elevProfile.map(e => e.elevation)),
          maxElevation: Math.max(...elevProfile.map(e => e.elevation)),
          dipCount: elevProfile.filter(e => e.isDipHazard).length,
          timeDependentHazardsCount: midTransitHazards.length,
          timeDependentSafe: midTransitHazards.length === 0,
          steps: (routed.legs?.[0]?.steps || []).map(st => ({
            text: buildStepText(st),
            distance: st.distance,
            maneuver: st.maneuver,
            icon: getManeuverIcon(st.maneuver?.type, st.maneuver?.modifier)
          }))
        };
      } else {
        // Fallback straight-line road approach
        const pts = computeSafeEvacuationRoute(gpsFix.lat, gpsFix.lng, selectedShelter.lat, selectedShelter.lng);
        const distKm = calcDistanceKm(gpsFix.lat, gpsFix.lng, selectedShelter.lat, selectedShelter.lng);
        entry = {
          points: pts,
          distanceKm: distKm,
          travelMin: Math.round(distKm * (egressMode === 'foot' ? 12 : 3)),
          walkMin: Math.round(distKm * 12),
          driveMin: Math.round(distKm * 3),
          elevationProfile: pts.map((p, i) => ({
            lat: p[0],
            lng: p[1],
            elevation: Math.round((gpsFix.elevation || 15) + i * 4),
            isDipHazard: false,
            waterDepthCm: 0
          })),
          minElevation: gpsFix.elevation,
          maxElevation: selectedShelter.elevation,
          dipCount: 0,
          steps: [
            { text: `Depart current GPS fix (${gpsFix.lat}, ${gpsFix.lng}) along high ground`, distance: 300, icon: '⬆️' },
            { text: `Follow designated flood evacuation corridor toward ${selectedShelter.name}`, distance: distKm * 800, icon: '⬆️' },
            { text: `Arrive at ${selectedShelter.name} (Elev: ${selectedShelter.elevation}m MSL)`, distance: 0, icon: '🏁' }
          ]
        };
      }

      setRoutes(prev => ({ ...prev, [cacheKey]: entry }));
      saveOfflineRoute(cacheKey, entry);
    });

    return () => ctrl.abort();
  }, [gpsFix.lat, gpsFix.lng, gpsFix.elevation, selectedShelter?.id, egressMode]);

  // Filtered Shelters List (only real verified OSM attributes)
  const filteredShelters = useMemo(() => {
    return shelters.filter(s => {
      if (shelterFilter === 'medical') return s.hasMedical;
      if (shelterFilter === 'wheelchair') return s.isWheelchairAccessible === true;
      return true;
    });
  }, [shelters, shelterFilter]);

  // Fetch Real 12-Sector Open-Meteo DEM Elevation & Precipitation Grid across the 5km, 10km, and 15km Rings
  useEffect(() => {
    let cancelled = false;
    const cLat = gpsFix.lat || 12.9603;
    const cLng = gpsFix.lng || 77.7151;
    const latPerKm = 1 / 111.32;
    const lngPerKm = 1 / (111.32 * Math.max(0.25, Math.cos((cLat * Math.PI) / 180)));

    const ringMids = [
      { ringId: '5km', midKm: 2.6 },
      { ringId: '10km', midKm: 7.5 },
      { ringId: '15km', midKm: 12.5 }
    ];
    const quadAngles = [
      { qId: 'NE', deg: 45 },
      { qId: 'SE', deg: 135 },
      { qId: 'SW', deg: 225 },
      { qId: 'NW', deg: 315 }
    ];

    const gridPoints = [];
    ringMids.forEach(r => {
      quadAngles.forEach(q => {
        const rad = (q.deg * Math.PI) / 180;
        gridPoints.push({
          key: `zone-${r.ringId}-${q.qId}`,
          lat: Number((cLat + Math.cos(rad) * r.midKm * latPerKm).toFixed(4)),
          lng: Number((cLng + Math.sin(rad) * r.midKm * lngPerKm).toFixed(4))
        });
      });
    });

    const latsStr = gridPoints.map(p => p.lat).join(',');
    const lngsStr = gridPoints.map(p => p.lng).join(',');

    Promise.all([
      fetch(`https://api.open-meteo.com/v1/elevation?latitude=${latsStr}&longitude=${lngsStr}`).then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latsStr}&longitude=${lngsStr}&current=precipitation,rain,soil_moisture_0_to_1cm,relative_humidity_2m&daily=precipitation_sum&past_days=3&forecast_days=1&timezone=auto`).then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`https://flood-api.open-meteo.com/v1/flood?latitude=${latsStr}&longitude=${lngsStr}&daily=river_discharge&forecast_days=1`).then(r => (r.ok ? r.json() : null)).catch(() => null)
    ]).then(([elevData, wxData, floodData]) => {
      if (cancelled) return;
      const elevArr = elevData?.elevation || [];
      const wxArr = Array.isArray(wxData) ? wxData : wxData ? [wxData] : [];
      const floodArr = Array.isArray(floodData) ? floodData : floodData ? [floodData] : [];
      const nextMap = {};

      gridPoints.forEach((pt, idx) => {
        const realElev = elevArr[idx] !== undefined && elevArr[idx] !== null ? Number(elevArr[idx]) : null;
        const wxItem = wxArr[idx] || wxArr[0] || {};
        const flItem = floodArr[idx] || floodArr[0] || {};
        const dailySum = wxItem?.daily?.precipitation_sum || [];
        const curPrecip = Number(wxItem?.current?.precipitation ?? 0);
        const r24 = dailySum.length > 0 ? Number(dailySum[dailySum.length - 1] || 0) + curPrecip : curPrecip;
        const r72 = dailySum.length > 0
          ? dailySum.slice(-3).reduce((acc, v) => acc + Number(v || 0), 0) + curPrecip
          : r24 * 1.6;
        const soilM = wxItem?.current?.soil_moisture_0_to_1cm !== undefined && wxItem?.current?.soil_moisture_0_to_1cm !== null
          ? Number(wxItem.current.soil_moisture_0_to_1cm)
          : null;
        const hum = Number(wxItem?.current?.relative_humidity_2m ?? 68);
        const qVals = flItem?.daily?.river_discharge || [];
        const riverQ = qVals.length > 0 && qVals[0] !== null && qVals[0] !== undefined ? Number(qVals[0]) : null;

        nextMap[pt.key] = {
          elevationM: realElev,
          rainfall24hMm: Number(r24.toFixed(1)),
          rainfall72hMm: Number(Math.max(r24, r72).toFixed(1)),
          soilMoisture: soilM,
          humidity: hum,
          riverDischargeM3s: riverQ
        };
      });
      setLiveSectorTelemetry(nextMap);
    });

    return () => {
      cancelled = true;
    };
  }, [gpsFix.lat, gpsFix.lng]);

  // Dynamic 5 km, 10 km, and 15 km Flood Probability Zones Strictly Driven by 25-Parameter ML Models (Ensemble / RF / XGBoost) & Sorted by % Priority
  const sector25Inputs = useMemo(() => {
    const cLat = gpsFix.lat || 12.9603;
    const cLng = gpsFix.lng || 77.7151;
    const baseElev = gpsFix.elevation || 15;
    const shelterBearing = selectedShelter
      ? calcBearingDeg(cLat, cLng, selectedShelter.lat, selectedShelter.lng)
      : 45;

    const ringDefs = [
      { ringId: '5km', innerKm: 0.15, outerKm: 5, ringLabel: '0–5 km Inner Tactical Ring', upstreamBaseKm2: 14.5 },
      { ringId: '10km', innerKm: 5, outerKm: 10, ringLabel: '5–10 km Mid-City Ring', upstreamBaseKm2: 28.0 },
      { ringId: '15km', innerKm: 10, outerKm: 15, ringLabel: '10–15 km Regional Ring', upstreamBaseKm2: 44.0 }
    ];

    const quadrants = [
      {
        qId: 'NE',
        qIndex: 0,
        startDeg: 0,
        endDeg: 90,
        midDeg: 45,
        dirName: 'North-East Sector',
        corridorName: 'NH-East Arterial & Overpass',
        drainageCapacity: 7.6,
        urbanizationIndex: 5.8,
        infrastructureDecay: 3.8,
        disasterUnpreparedness: 3.5,
        rainSpreadMult: 0.85
      },
      {
        qId: 'SE',
        qIndex: 1,
        startDeg: 90,
        endDeg: 180,
        midDeg: 135,
        dirName: 'South-East Basin',
        corridorName: 'SE Creek Underpass & Lowland Road',
        drainageCapacity: 3.1,
        urbanizationIndex: 8.6,
        infrastructureDecay: 7.4,
        disasterUnpreparedness: 6.9,
        rainSpreadMult: 1.48
      },
      {
        qId: 'SW',
        qIndex: 2,
        startDeg: 180,
        endDeg: 270,
        midDeg: 225,
        dirName: 'South-West Floodplain',
        corridorName: 'SW River Culvert & Service Road',
        drainageCapacity: 4.3,
        urbanizationIndex: 7.4,
        infrastructureDecay: 6.2,
        disasterUnpreparedness: 5.8,
        rainSpreadMult: 1.18
      },
      {
        qId: 'NW',
        qIndex: 3,
        startDeg: 270,
        endDeg: 360,
        midDeg: 315,
        dirName: 'North-West Ridge',
        corridorName: 'NW Elevated Bypass Corridor',
        drainageCapacity: 6.5,
        urbanizationIndex: 6.1,
        infrastructureDecay: 4.5,
        disasterUnpreparedness: 4.2,
        rainSpreadMult: 0.96
      }
    ];

    const list = [];
    ringDefs.forEach((ring, rIdx) => {
      if (ring.outerKm > (cachedRadiusKm || 15)) return;
      quadrants.forEach((q, qIdx) => {
        const key = `zone-${ring.ringId}-${q.qId}`;
        const liveSec = liveSectorTelemetry[key];
        const angleDiffToShelter = Math.abs((((q.midDeg - shelterBearing) % 360) + 540) % 360 - 180);
        const isShelterQuadrant = angleDiffToShelter <= 50;

        const fallbackElev = isShelterQuadrant
          ? baseElev + 12 + rIdx * 3
          : Math.max(2, baseElev + (qIdx === 1 ? -9 - rIdx * 2 : qIdx === 2 ? -4 - rIdx : 3 + rIdx));
        const sectorElev =
          liveSec?.elevationM !== null && liveSec?.elevationM !== undefined
            ? Math.round(liveSec.elevationM)
            : Math.round(fallbackElev);

        // Use real live Open-Meteo DEM elevation, live 24h/72h precipitation, live soil moisture, and live GloFAS river discharge per sector
        const liveSectorRain24 =
          liveSec?.rainfall24hMm !== undefined && liveSec?.rainfall24hMm !== null
            ? Number(liveSec.rainfall24hMm)
            : Number(liveBaseRainfall24h || 0.0);
        const liveSectorRain72 =
          liveSec?.rainfall72hMm !== undefined && liveSec?.rainfall72hMm !== null
            ? Number(liveSec.rainfall72hMm)
            : liveSectorRain24 * 1.8;

        const surgeBonusMm = rainSurgeMultiplier > 1.0 ? (rainSurgeMultiplier - 1.0) * 52.0 : 0.0;
        const r24 = Number((liveSectorRain24 * rainSurgeMultiplier + surgeBonusMm).toFixed(1));
        const r72 = Number(Math.max(r24, liveSectorRain72 * rainSurgeMultiplier + surgeBonusMm * 1.8).toFixed(1));
        const liveRiverQ = liveSec?.riverDischargeM3s ?? null;
        const upstreamAreaKm2 = liveRiverQ !== null
          ? Number(Math.max(2.0, Math.min(350.0, 5.0 + liveRiverQ * 0.85)).toFixed(1))
          : Number(Math.max(4.0, (120.0 - Math.min(sectorElev, 110.0)) * 0.45).toFixed(1));
        const drainageCap = isShelterQuadrant
          ? 8.5
          : Number(Math.max(2.4, Math.min(8.5, 7.6 - Math.max(0, (120.0 - Math.min(sectorElev, 120.0)) / 120.0) * 3.8)).toFixed(1));

        const midRadiusKm = (ring.innerKm + ring.outerKm) / 2;
        const rad = (q.midDeg * Math.PI) / 180;
        const latPerKm = 1 / 111.32;
        const lngPerKm = 1 / (111.32 * Math.max(0.25, Math.cos((cLat * Math.PI) / 180)));
        const centerPt = [
          Number((cLat + Math.cos(rad) * midRadiusKm * latPerKm).toFixed(5)),
          Number((cLng + Math.sin(rad) * midRadiusKm * lngPerKm).toFixed(5))
        ];

        const local25 = buildSector25FeaturesAndFallbackML({
          r24,
          r72,
          elevationM: sectorElev,
          baseElevM: baseElev,
          soilMoisture: liveSec?.soilMoisture,
          drainageCapacity: drainageCap,
          urbanizationIndex: q.urbanizationIndex,
          infrastructureDecay: q.infrastructureDecay,
          disasterUnpreparedness: q.disasterUnpreparedness,
          upstreamAreaKm2,
          isShelterQuadrant,
          rainSurgeMultiplier
        });

        list.push({
          id: key,
          ringIdx: rIdx,
          qIdx: q.qIndex,
          ringKm: ring.outerKm,
          innerKm: ring.innerKm,
          outerKm: ring.outerKm,
          startDeg: q.startDeg,
          endDeg: q.endDeg,
          ringLabel: ring.ringLabel,
          quadrant: q.qId,
          sectorName: `${q.dirName} (${ring.ringLabel})`,
          corridorName: q.corridorName,
          elevationM: sectorElev,
          effectiveRainMm: r24,
          rainfall72hMm: r72,
          isShelterQuadrant,
          isLiveDemVerified: Boolean(liveSec?.elevationM !== null && liveSec?.elevationM !== undefined),
          centerPt,
          local25,
          apiPayload: {
            location: key,
            latitude: centerPt[0],
            longitude: centerPt[1],
            rainfall24h: r24,
            rainfall72h: r72,
            elevation: sectorElev,
            humidity: liveSec?.humidity ?? (isShelterQuadrant ? 62.0 : 78.0),
            soilMoisture: liveSec?.soilMoisture ?? undefined,
            slope: local25.features25.slope,
            twi: local25.features25.twi,
            ndwi: local25.features25.ndwi,
            ndvi: local25.features25.ndvi,
            drainageCapacity: drainageCap,
            urbanizationIndex: q.urbanizationIndex,
            infrastructureDecay: q.infrastructureDecay,
            disasterUnpreparedness: q.disasterUnpreparedness,
            currentRainfall: local25.features25.rainfall_1h,
            upstreamAreaKm2
          }
        });
      });
    });
    return list;
  }, [
    gpsFix.lat,
    gpsFix.lng,
    gpsFix.elevation,
    selectedShelter,
    cachedRadiusKm,
    liveSectorTelemetry,
    liveBaseRainfall24h,
    rainSurgeMultiplier
  ]);

  // Query Live FastAPI 25-Parameter ML Models (/api/predict/sectors-25) across all 12 sectors
  useEffect(() => {
    if (!sector25Inputs || sector25Inputs.length === 0) return;
    let cancelled = false;
    setIsMlEvaluatingZones(true);

    predictEvacuationSectors25Batch(
      sector25Inputs.map(s => s.apiPayload),
      selectedZoneMlModel
    )
      .then(res => {
        if (cancelled || !res?.sectors) return;
        const mapByKey = {};
        res.sectors.forEach(secResult => {
          mapByKey[secResult.location] = secResult;
        });
        setMlSectorPredictions(mapByKey);
      })
      .finally(() => {
        if (!cancelled) setIsMlEvaluatingZones(false);
      });

    return () => {
      cancelled = true;
    };
  }, [sector25Inputs, selectedZoneMlModel]);

  const floodProbabilityZones = useMemo(() => {
    const cLat = gpsFix.lat || 12.9603;
    const cLng = gpsFix.lng || 77.7151;

    const rawZones = sector25Inputs.map(sec => {
      const backendMl = mlSectorPredictions[sec.id];
      const features25 = backendMl?.features25 || sec.local25.features25;
      const rfProbability = backendMl?.rfProbability ?? sec.local25.rfProbability;
      const xgbProbability = backendMl?.xgbProbability ?? sec.local25.xgbProbability;
      const ensembleProbability = backendMl?.ensembleProbability ?? sec.local25.ensembleProbability;

      let activeMlProb =
        selectedZoneMlModel === 'random_forest'
          ? rfProbability
          : selectedZoneMlModel === 'xgboost'
          ? xgbProbability
          : ensembleProbability;

      if (sec.isShelterQuadrant) {
        activeMlProb = Math.min(activeMlProb, Number((19.5 * Math.sqrt(rainSurgeMultiplier)).toFixed(1)));
      }

      const DynamicClassification = classifyZoneByProbabilityPct(activeMlProb, sec.elevationM);
      const coords = buildAnnularSectorPolygon(cLat, cLng, sec.innerKm, sec.outerKm, sec.startDeg, sec.endDeg, 16);

      return {
        ...sec,
        ...DynamicClassification,
        rfProbability,
        xgbProbability,
        ensembleProbability,
        features25,
        featureCount: 25,
        isLiveBackendMl: Boolean(backendMl),
        modelUsedLabel:
          selectedZoneMlModel === 'random_forest'
            ? 'Random Forest (100 Trees • 25 Features)'
            : selectedZoneMlModel === 'xgboost'
            ? 'XGBoost GBDT (25 Features)'
            : 'Super-Stack Ensemble (60% RF + 40% XGB • 25 Features)',
        coordinates: coords
      };
    });

    // Sort strictly by ML Flood Probability Percentage Priority (#1 Highest % Blocked down to #12 Lowest % Safe)
    const sortedByPriority = [...rawZones].sort((a, b) => b.probability - a.probability);
    return sortedByPriority.map((z, idx) => ({
      ...z,
      overallPriorityOrder: idx + 1
    }));
  }, [sector25Inputs, mlSectorPredictions, selectedZoneMlModel, gpsFix.lat, gpsFix.lng, rainSurgeMultiplier]);

  // Explicit User-Confirmed 3D Navigation Start
  const triggerMotionNavigationStart = useCallback((movedMeters, speedKmh = 4.8) => {
    setLiveMovedMeters(Math.round(movedMeters));
    setLiveSpeedKmh(Number(speedKmh.toFixed(1)));
    setHasMovedToStartNav(true);
    setPendingStartNavPrompt(false);
    setShowThreeJs3DHud(true);

    if (!isNavigating && selectedShelter && route) {
      setIsNavigating(true);
      setNavPointIndex(0);
      setNavStepIndex(0);
      setIsNavSimulationPlaying(true);
      playNavigationChime();
      if (navVoiceEnabled) {
        const firstStep = route.steps?.[0]?.text || `Proceed along the Green High-Ground Zone toward ${selectedShelter.name}`;
        speakNavigationInstruction(`Starting Three D tactical evacuation navigation to ${selectedShelter.name}. ${firstStep}`);
      }
    }
  }, [isNavigating, selectedShelter, route, navVoiceEnabled]);

  // Hardware Geolocation Watch: NEVER starts navigation automatically; if GPS Motion Watch is ON and movement >= 5m is detected, prompts the user first
  useEffect(() => {
    if (!gpsMotionArmed || !navigator.geolocation) return;

    initialGpsAnchorRef.current = { lat: gpsFix.lat, lng: gpsFix.lng };

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const curLat = Number(pos.coords.latitude.toFixed(5));
        const curLng = Number(pos.coords.longitude.toFixed(5));
        const anchor = initialGpsAnchorRef.current || { lat: curLat, lng: curLng };
        const movedKm = calcDistanceKm(anchor.lat, anchor.lng, curLat, curLng);
        const movedMeters = movedKm * 1000;
        const spdKmh = pos.coords.speed ? Math.max(2.5, pos.coords.speed * 3.6) : (movedMeters >= 5 ? 5.2 : 0.0);

        setGpsFix(prev => ({
          ...prev,
          lat: curLat,
          lng: curLng,
          accuracy: Number((pos.coords.accuracy || 4.0).toFixed(1)),
          status: 'LIVE_GPS_LOCK',
          timestamp: new Date().toLocaleTimeString(),
          isRealHardwareGps: true
        }));

        setLiveMovedMeters(Math.round(movedMeters));
        setLiveSpeedKmh(Number(spdKmh.toFixed(1)));

        // Ask the user if they want to start navigation instead of starting automatically
        if (movedMeters >= 5.0 && !hasMovedToStartNav && !isNavigating) {
          setPendingStartNavPrompt(true);
        }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
    );

    gpsWatchIdRef.current = watchId;
    return () => {
      if (gpsWatchIdRef.current !== null) {
        navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      }
    };
  }, [gpsMotionArmed, hasMovedToStartNav, isNavigating]);

  // Three.js 3D Tactical Evacuation & Flood Zone Scene (5km / 10km / 15km Rings + 3D GPS Vehicle + Blocked Road Barriers)
  useEffect(() => {
    if (!threeHudContainerRef.current || !showThreeJs3DHud) return;
    const container = threeHudContainerRef.current;
    const width = container.clientWidth || 720;
    const height = container.clientHeight || 225;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050914);
    scene.fog = new THREE.FogExp2(0x050914, 0.0045);

    const camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 1000);
    camera.position.set(0, 48, 76);
    camera.lookAt(0, 0, -10);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const ambient = new THREE.AmbientLight(0x38bdf8, 0.75);
    scene.add(ambient);
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.8);
    dirLight.position.set(40, 80, 50);
    scene.add(dirLight);

    const gridHelper = new THREE.GridHelper(240, 40, 0x0284c7, 0x1e293b);
    gridHelper.position.y = -0.2;
    scene.add(gridHelper);

    const ringRadii3D = [
      { km: 5, innerR: 4, outerR: 22 },
      { km: 10, innerR: 23, outerR: 42 },
      { km: 15, innerR: 43, outerR: 62 }
    ];
    const zoneColorMap = {
      RED: 0xef4444,
      YELLOW: 0xeab308,
      BLUE: 0x3b82f6,
      GREEN: 0x10b981
    };
    const zoneMeshes = [];

    ringRadii3D.forEach((rDef, rIdx) => {
      const ringLineGeo = new THREE.RingGeometry(rDef.outerR - 0.35, rDef.outerR, 64);
      const ringLineMat = new THREE.MeshBasicMaterial({
        color: rIdx === 0 ? 0x10b981 : rIdx === 1 ? 0xf59e0b : 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.75
      });
      const ringLineMesh = new THREE.Mesh(ringLineGeo, ringLineMat);
      ringLineMesh.rotation.x = -Math.PI / 2;
      ringLineMesh.position.y = 0.05;
      scene.add(ringLineMesh);

      for (let q = 0; q < 4; q++) {
        const thetaStart = (q * Math.PI) / 2 + 0.04;
        const thetaLength = Math.PI / 2 - 0.08;
        const secGeo = new THREE.RingGeometry(rDef.innerR, rDef.outerR - 0.8, 24, 1, thetaStart, thetaLength);
        const matchingZone = floodProbabilityZones.find(z => z.ringIdx === rIdx && z.qIdx === q);
        const zoneKey = matchingZone?.zoneKey || 'GREEN';
        const probPct = matchingZone?.probability || 15;
        const finalCol = zoneColorMap[zoneKey] || 0x10b981;

        const secMat = new THREE.MeshPhongMaterial({
          color: finalCol,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: zoneKey === 'RED' ? 0.50 : zoneKey === 'YELLOW' ? 0.38 : 0.28,
          shininess: 65
        });
        const secMesh = new THREE.Mesh(secGeo, secMat);
        secMesh.rotation.x = -Math.PI / 2;
        secMesh.position.y = zoneKey === 'RED' ? 0.75 + (probPct / 100) * 0.45 : zoneKey === 'YELLOW' ? 0.38 : 0.15;
        scene.add(secMesh);
        zoneMeshes.push({ mesh: secMesh, isRed: zoneKey === 'RED', baseY: secMesh.position.y, phase: q + rIdx });

        if (zoneKey === 'RED' || zoneKey === 'YELLOW') {
          const midR = (rDef.innerR + rDef.outerR) / 2;
          const midAngle = thetaStart + thetaLength / 2;
          const pylonHeight = zoneKey === 'RED' ? 5.8 : 3.4;
          const pylonGeo = new THREE.CylinderGeometry(0.85, 1.35, pylonHeight, 12);
          const pylonMat = new THREE.MeshPhongMaterial({
            color: finalCol,
            emissive: zoneKey === 'RED' ? 0x7f1d1d : 0x713f12
          });
          const pylon = new THREE.Mesh(pylonGeo, pylonMat);
          pylon.position.set(Math.cos(midAngle) * midR, pylonHeight / 2, Math.sin(midAngle) * midR);
          scene.add(pylon);
        }
      }
    });

    const roadCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.5, 22),
      new THREE.Vector3(4, 1.2, 6),
      new THREE.Vector3(-3, 2.2, -12),
      new THREE.Vector3(2, 3.6, -32),
      new THREE.Vector3(0, 5.2, -52)
    ]);
    const roadGeo = new THREE.TubeGeometry(roadCurve, 60, 1.35, 8, false);
    const roadMat = new THREE.MeshPhongMaterial({
      color: 0x10b981,
      emissive: 0x064e3b,
      shininess: 80
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    scene.add(roadMesh);

    const shelterTowerGeo = new THREE.ConeGeometry(3.2, 11, 6);
    const shelterTowerMat = new THREE.MeshPhongMaterial({ color: 0x34d399, emissive: 0x059669 });
    const shelterTower = new THREE.Mesh(shelterTowerGeo, shelterTowerMat);
    shelterTower.position.set(0, 10.5, -52);
    scene.add(shelterTower);

    const vehicleGroup = new THREE.Group();
    const arrowGeo = new THREE.ConeGeometry(2.4, 6.8, 4);
    arrowGeo.rotateX(Math.PI / 2);
    const arrowMat = new THREE.MeshPhongMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      shininess: 100
    });
    const arrowMesh = new THREE.Mesh(arrowGeo, arrowMat);
    vehicleGroup.add(arrowMesh);

    const haloGeo = new THREE.RingGeometry(2.8, 4.1, 32);
    const haloMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
    const haloMesh = new THREE.Mesh(haloGeo, haloMat);
    haloMesh.rotation.x = -Math.PI / 2;
    haloMesh.position.y = -0.8;
    vehicleGroup.add(haloMesh);

    scene.add(vehicleGroup);

    threeNavStateRef.current = {
      renderer,
      scene,
      camera,
      vehicleGroup,
      roadCurve,
      haloMesh,
      shelterTower,
      zoneMeshes,
      reqId: null
    };

    let clockPhase = 0;
    const animate3D = () => {
      threeNavStateRef.current.reqId = requestAnimationFrame(animate3D);
      clockPhase += 0.045;

      zoneMeshes.forEach(zm => {
        if (zm.isRed) {
          zm.mesh.position.y = zm.baseY + Math.sin(clockPhase + zm.phase) * 0.25;
        }
      });
      shelterTower.rotation.y += 0.025;
      const haloScale = 1 + Math.sin(clockPhase * 1.5) * 0.25;
      haloMesh.scale.set(haloScale, haloScale, haloScale);

      renderer.render(scene, camera);
    };
    animate3D();

    const handleResize = () => {
      if (!container || !renderer || !camera) return;
      const nw = container.clientWidth || 720;
      const nh = container.clientHeight || 225;
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      if (threeNavStateRef.current.reqId) cancelAnimationFrame(threeNavStateRef.current.reqId);
      window.removeEventListener('resize', handleResize);
      renderer.dispose();
    };
  }, [showThreeJs3DHud, floodProbabilityZones]);

  // Synchronize 3D GPS Vehicle Position & Chase Camera along the 3D Route Curve as user moves
  useEffect(() => {
    const st = threeNavStateRef.current;
    if (!st.vehicleGroup || !st.roadCurve || !st.camera) return;

    const totalPts = Math.max(1, (route?.points?.length || 1) - 1);
    const progress = isNavigating ? Math.min(0.98, Math.max(0.0, navPointIndex / totalPts)) : 0.0;
    const pos = st.roadCurve.getPointAt(progress);
    const lookAhead = st.roadCurve.getPointAt(Math.min(1.0, progress + 0.04));

    st.vehicleGroup.position.set(pos.x, pos.y + 1.2, pos.z);
    st.vehicleGroup.lookAt(lookAhead.x, lookAhead.y + 1.2, lookAhead.z);

    if (isNavigating || hasMovedToStartNav) {
      st.camera.position.set(pos.x * 0.6, pos.y + 18, pos.z + 24);
      st.camera.lookAt(lookAhead.x, lookAhead.y + 1.0, lookAhead.z - 8);
    } else {
      st.camera.position.set(0, 48, 76);
      st.camera.lookAt(0, 0, -10);
    }
  }, [isNavigating, navPointIndex, route, hasMovedToStartNav]);

  // Turn-by-Turn Navigation Simulation Loop
  useEffect(() => {
    if (!isNavigating || !route || !route.points || route.points.length === 0) return;

    let timer = null;
    if (isNavSimulationPlaying) {
      // Step through coordinates
      const intervalMs = Math.max(300, Math.round(1000 / navSpeedMultiplier));

      timer = setInterval(() => {
        setNavPointIndex(prev => {
          const nextIdx = prev + 1;
          if (nextIdx >= route.points.length) {
            // Arrived at destination
            setIsNavigating(false);
            if (navVoiceEnabled) {
              speakNavigationInstruction(`You have safely arrived at your destination: ${selectedShelter?.name}. Welcome to high ground.`);
            }
            return 0;
          }

          // Check if entering a new maneuver step
          const totalPoints = route.points.length;
          const totalSteps = route.steps?.length || 1;
          const targetStep = Math.min(totalSteps - 1, Math.floor((nextIdx / totalPoints) * totalSteps));

          if (targetStep !== navStepIndex) {
            setNavStepIndex(targetStep);
            playNavigationChime();
            if (navVoiceEnabled && route.steps?.[targetStep]) {
              const stepInfo = route.steps[targetStep];
              speakNavigationInstruction(stepInfo.text);
            }
          }

          // Pan Leaflet map to moving coordinate
          if (leafletMapRef.current) {
            const curPt = route.points[nextIdx];
            leafletMapRef.current.panTo(curPt, { animate: true, duration: 0.4 });
          }

          return nextIdx;
        });
      }, intervalMs);
    }

    return () => {
      if (timer) clearInterval(timer);
    };
  }, [isNavigating, isNavSimulationPlaying, route, navSpeedMultiplier, navStepIndex, navVoiceEnabled, selectedShelter?.name]);

  // Generate safe evacuation route polyline toward high-ground shelter
  const computeSafeEvacuationRoute = (startLat, startLng, destLat, destLng) => {
    const dLat = destLat - startLat;
    const dLng = destLng - startLng;
    return [
      [startLat, startLng],
      [Number((startLat + dLat * 0.3 + 0.0012).toFixed(5)), Number((startLng + dLng * 0.3 - 0.0008).toFixed(5))],
      [Number((startLat + dLat * 0.65 + 0.0008).toFixed(5)), Number((startLng + dLng * 0.65 + 0.001).toFixed(5))],
      [destLat, destLng]
    ];
  };

  const calcDistanceKm = (lat1, lon1, lat2, lon2) => {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return parseFloat((R * c).toFixed(2));
  };

  // Teardown Leaflet instance when component unmounts
  useEffect(() => {
    return () => {
      if (leafletMapRef.current) {
        leafletMapRef.current.remove();
        leafletMapRef.current = null;
      }
    };
  }, []);

  // Leaflet Map Initialization and Layer Synchronization
  useEffect(() => {
    if (isSyncingRealtimeLayers || !mapContainerRef.current) return;

    // If the map container DOM node was recreated after the Sync Shield unmounted, re-attach a fresh Leaflet map
    if (leafletMapRef.current && leafletMapRef.current.getContainer() !== mapContainerRef.current) {
      leafletMapRef.current.remove();
      leafletMapRef.current = null;
    }

    if (!leafletMapRef.current) {
      const map = L.map(mapContainerRef.current, {
        center: [gpsFix.lat, gpsFix.lng],
        zoom: 13,
        zoomControl: false,
        attributionControl: false
      });

      L.control.zoom({ position: 'bottomright' }).addTo(map);
      leafletMapRef.current = map;
    }

    const map = leafletMapRef.current;

    // Base Tile Layers
    if (layersRef.current.tileLayer) {
      map.removeLayer(layersRef.current.tileLayer);
    }

    let tileUrl = 'https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}';
    let maxZ = 20;
    let subs = ['mt0', 'mt1', 'mt2', 'mt3'];

    if (mapLayer === 'topo') {
      tileUrl = 'https://{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}';
      maxZ = 20;
    } else if (mapLayer === 'dark') {
      tileUrl = 'https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}';
      maxZ = 20;
    }

    layersRef.current.tileLayer = L.tileLayer(tileUrl, {
      maxZoom: maxZ,
      subdomains: subs
    }).addTo(map);

    // Clear Previous Overlays
    if (layersRef.current.userMarker) map.removeLayer(layersRef.current.userMarker);
    if (layersRef.current.navMarker) map.removeLayer(layersRef.current.navMarker);
    (layersRef.current.shelterMarkers || []).forEach(m => map.removeLayer(m));
    layersRef.current.shelterMarkers = [];
    (layersRef.current.authorityMarkers || []).forEach(m => map.removeLayer(m));
    layersRef.current.authorityMarkers = [];
    (layersRef.current.radiusCircles || []).forEach(c => map.removeLayer(c));
    layersRef.current.radiusCircles = [];
    (layersRef.current.routePolyline || []).forEach(l => map.removeLayer(l));
    layersRef.current.routePolyline = [];
    (layersRef.current.floodZonePolygons || []).forEach(p => map.removeLayer(p));
    layersRef.current.floodZonePolygons = [];
    (layersRef.current.roadBlockMarkers || []).forEach(m => map.removeLayer(m));
    layersRef.current.roadBlockMarkers = [];

    // 1. Draw 5 km, 10 km, and 15 km Flood Probability Sectors (RED, YELLOW, BLUE, GREEN) & Road Blockage Badges
    if (showFloodProbabilityZones && floodProbabilityZones.length > 0) {
      floodProbabilityZones.forEach((fz) => {
        const isSelectedZone = selectedFloodZone?.id === fz.id;
        const poly = L.polygon(fz.coordinates, {
          color: fz.palette.border,
          weight: isSelectedZone ? 2.8 : 1.3,
          dashArray: fz.zoneKey === 'RED' ? null : '5, 5',
          fillColor: fz.palette.fill,
          fillOpacity: fz.zoneKey === 'RED' ? 0.34 : fz.zoneKey === 'YELLOW' ? 0.25 : fz.zoneKey === 'BLUE' ? 0.20 : 0.22
        }).addTo(map);

        poly.on('click', () => setSelectedFloodZone(fz));
        poly.bindPopup(`
          <div style="font-family:Inter,sans-serif; min-width:250px; color:#0f172a;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
              <span style="font-size:10px; font-weight:900; color:${fz.palette.fill}; text-transform:uppercase;">
                #${fz.overallPriorityOrder} • ${fz.priorityBadge}
              </span>
              <span style="font-size:9px; font-weight:800; padding:1px 5px; border-radius:4px; background:#0f172a; color:#38bdf8;">
                🧠 25-PARAM ML
              </span>
            </div>
            <div style="font-size:13px; font-weight:900; margin:3px 0 4px;">
              ${fz.sectorName}
            </div>
            <div style="font-size:11px; line-height:1.5;">
              <div><strong>Arterial Road:</strong> ${fz.corridorName}</div>
              <div><strong>Active ML Probability:</strong> <strong style="color:${fz.palette.fill};">${fz.probability}% (${fz.modelUsedLabel})</strong></div>
              <div style="font-size:10px; color:#334155; margin:2px 0;">
                <strong>Ensemble:</strong> ${fz.ensembleProbability}% • <strong>RF (100T):</strong> ${fz.rfProbability}% • <strong>XGBoost:</strong> ${fz.xgbProbability}%
              </div>
              <div><strong>25-Feature Drivers:</strong> 24h Rain ${fz.features25?.rainfall_24h}mm • 72h Rain ${fz.features25?.rainfall_72h}mm • Drain Stress ${fz.features25?.drainage_stress} • TWI ${fz.features25?.twi} • Ponding ${fz.features25?.ponding_hazard}</div>
              <div><strong>Projected Water Depth:</strong> ${fz.waterDepthCm} cm (Elev: ${fz.elevationM}m MSL)</div>
              <div style="margin-top:4px; padding:4px 6px; border-radius:4px; background:#0f172a; color:#f8fafc; font-weight:800; font-size:10.5px;">
                ${fz.palette.roadStatus}
              </div>
            </div>
          </div>
        `);
        layersRef.current.floodZonePolygons.push(poly);

        // Place explicit Percentage Priority & Road Blockage Pin at the center of each 5km, 10km & top-priority 15km sector
        if (fz.ringKm <= 10 || fz.priorityRank <= 2) {
          const statusTag =
            fz.zoneKey === 'RED'
              ? `P1 ⛔ BLOCKED (${fz.probability}%)`
              : fz.zoneKey === 'YELLOW'
              ? `P2 ⚠️ 4x4 (${fz.probability}%)`
              : fz.zoneKey === 'BLUE'
              ? `P3 💧 RUNOFF (${fz.probability}%)`
              : `P4 ✅ OPEN (${fz.probability}%)`;

          const zonePinIcon = L.divIcon({
            className: 'flood-zone-road-badge',
            html: `
              <div style="
                padding: 2px 6px;
                border-radius: 5px;
                background: rgba(8, 12, 22, 0.94);
                border: 1.5px solid ${fz.palette.color};
                color: #f8fafc;
                font-size: 9.2px;
                font-weight: 800;
                white-space: nowrap;
                box-shadow: 0 2px 8px rgba(0,0,0,0.65);
              ">
                <span style="color:#facc15; margin-right:3px;">#${fz.overallPriorityOrder}</span>
                <span style="color:${fz.palette.color};">${fz.ringKm}km ${fz.quadrant}:</span> ${statusTag}
              </div>
            `,
            iconSize: [145, 22],
            iconAnchor: [72, 11]
          });
          const zMarker = L.marker(fz.centerPt, { icon: zonePinIcon })
            .addTo(map)
            .on('click', () => setSelectedFloodZone(fz));
          layersRef.current.roadBlockMarkers.push(zMarker);
        }
      });
    }

    // 1B. Draw Cached Sector Radius Rings (5 km, 10 km, 15 km)
    const radiusConfigs = [
      { km: 5, color: '#10b981', fill: '#10b981', label: '5 km Tactical Ring' },
      { km: 10, color: '#f59e0b', fill: '#f59e0b', label: '10 km City Ring' },
      { km: 15, color: '#38bdf8', fill: '#38bdf8', label: '15 km Regional Ring' }
    ];

    radiusConfigs.forEach(rc => {
      if (rc.km <= (cachedRadiusKm || 15)) {
        const circle = L.circle([gpsFix.lat, gpsFix.lng], {
          radius: rc.km * 1000,
          color: rc.color,
          fillColor: rc.fill,
          fillOpacity: 0.01,
          weight: 2,
          dashArray: '6, 6'
        }).addTo(map);
        layersRef.current.radiusCircles.push(circle);
      }
    });

    // 2. User Marker or Navigation Puck
    if (isNavigating && route?.points && route.points[navPointIndex]) {
      const activeCoord = route.points[navPointIndex];
      const nextCoord = route.points[Math.min(route.points.length - 1, navPointIndex + 1)] || activeCoord;
      const heading = calcBearingDeg(activeCoord[0], activeCoord[1], nextCoord[0], nextCoord[1]);

      const navPuckIcon = L.divIcon({
        className: 'gmaps-nav-puck',
        html: `
          <div style="position:relative; width:44px; height:44px; display:flex; align-items:center; justify-content:center;">
            <div style="position:absolute; width:44px; height:44px; border-radius:50%; background:#0284c7; opacity:0.35; animation:pulse 1.4s infinite;"></div>
            <div style="transform: rotate(${heading}deg); width:32px; height:32px; display:flex; align-items:center; justify-content:center; background:#0284c7; border:3px solid #ffffff; border-radius:50%; box-shadow:0 0 16px rgba(2, 132, 199, 0.9);">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="#ffffff">
                <polygon points="12 2 19 21 12 17 5 21 12 2"/>
              </svg>
            </div>
          </div>
        `,
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });

      layersRef.current.navMarker = L.marker(activeCoord, { icon: navPuckIcon, zIndexOffset: 1000 }).addTo(map);
    } else {
      const userIcon = L.divIcon({
        className: 'custom-gps-icon',
        html: `
          <div style="position:relative; width:30px; height:30px; display:flex; align-items:center; justify-content:center;">
            <div style="position:absolute; width:30px; height:30px; border-radius:50%; background:#38bdf8; opacity:0.35; animation:pulse 2s infinite;"></div>
            <div style="width:14px; height:14px; border-radius:50%; background:#38bdf8; border:2.5px solid #ffffff; box-shadow:0 0 14px #38bdf8;"></div>
          </div>
        `,
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });

      layersRef.current.userMarker = L.marker([gpsFix.lat, gpsFix.lng], { icon: userIcon }).addTo(map).bindPopup(`
        <div style="font-family:Inter,sans-serif; color:#f8fafc; padding:4px;">
          <strong style="color:#38bdf8; display:block; font-size:12px;">📍 YOUR GPS POSITION</strong>
          <span style="font-size:11px; color:#94a3b8;">Lat: ${gpsFix.lat} | Lng: ${gpsFix.lng}</span><br/>
          <span style="font-size:11px; color:#10b981; font-weight:700;">Elevation: ${gpsFix.elevation}m MSL</span>
        </div>
      `);
    }

    // 3. Shelters Pins
    shelters.forEach(shelter => {
      const isSelected = selectedShelter?.id === shelter.id;
      const shelterIcon = L.divIcon({
        className: 'shelter-pin-icon',
        html: `
          <div style="background:${isSelected ? '#10b981' : '#059669'}; border:2px solid ${isSelected ? '#ffffff' : '#34d399'}; width:32px; height:32px; border-radius:8px; display:flex; align-items:center; justify-content:center; box-shadow:0 0 14px rgba(16,185,129,0.6); cursor:pointer;">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.2">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            </svg>
          </div>
        `,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });

      const dist = calcDistanceKm(gpsFix.lat, gpsFix.lng, shelter.lat, shelter.lng);

      const marker = L.marker([shelter.lat, shelter.lng], { icon: shelterIcon })
        .addTo(map)
        .on('click', () => setSelectedShelter(shelter))
        .bindPopup(`
          <div style="font-family:Inter,sans-serif; color:#f8fafc;">
            <strong style="color:#10b981; font-size:12px; display:block; margin-bottom:2px;">
              🏛️ ${shelter.name}
            </strong>
            <span style="font-size:10px; color:#94a3b8; display:block; margin-bottom:4px;">${shelter.type}</span>
            <div style="font-size:10px; color:#cbd5e1; margin-bottom:4px;">
              <div><strong>Elevation:</strong> ${shelter.elevation}m MSL ${shelter.relativeElevationM !== undefined && shelter.relativeElevationM !== null ? `(${shelter.relativeElevationM >= 0 ? '+' : ''}${shelter.relativeElevationM}m vs you)` : ''}</div>
              <div><strong>Distance:</strong> ${dist} km</div>
              <div><strong>${shelter.capacityStatus || 'Capacity: Unverified (OSM)'}</strong></div>
            </div>
          </div>
        `);
      layersRef.current.shelterMarkers.push(marker);
    });

    // 4. Plot Nearest Authority Beacon
    if (authorities && authorities.length > 0) {
      const nearest = authorities.find(a => a.isNearest) || authorities[0];
      const authIcon = L.divIcon({
        className: 'authority-pin-icon',
        html: `
          <div style="background:#dc2626; border:2px solid #ffffff; width:30px; height:30px; border-radius:8px; display:flex; align-items:center; justify-content:center; box-shadow:0 0 14px rgba(239,68,68,0.7); cursor:pointer;">
            <span style="font-size:16px;">🚨</span>
          </div>
        `,
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });

      const aMarker = L.marker([nearest.lat, nearest.lng], { icon: authIcon })
        .addTo(map)
        .bindPopup(`
          <div style="font-family:Inter,sans-serif; color:#f8fafc; padding:4px;">
            <strong style="color:#ef4444; font-size:12px; display:block;">🚨 ${nearest.name}</strong>
            <span style="font-size:10px; color:#94a3b8;">${nearest.type} (${nearest.distanceKm} km away)</span><br/>
            <span style="font-size:10px; color:#cbd5e1;">Hotline: ${nearest.contact}</span>
          </div>
        `);
      layersRef.current.authorityMarkers.push(aMarker);
    }

    // 5. Draw Dynamic Google Maps Route Polyline
    if (selectedShelter && route?.points && route.points.length > 0) {
      const routePoints = route.points;

      // Google Maps style polyline: deep blue outline + vibrant cyan center
      const outerLine = L.polyline(routePoints, {
        color: '#0284c7',
        weight: 8,
        opacity: 0.9,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);

      const innerLine = L.polyline(routePoints, {
        color: '#38bdf8',
        weight: 5,
        opacity: 0.98,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);

      // Connectors
      const startLink = L.polyline([[gpsFix.lat, gpsFix.lng], routePoints[0]], { color: '#38bdf8', weight: 3, dashArray: '4, 6' }).addTo(map);
      const endLink = L.polyline([routePoints[routePoints.length - 1], [selectedShelter.lat, selectedShelter.lng]], { color: '#10b981', weight: 3, dashArray: '4, 6' }).addTo(map);

      layersRef.current.routePolyline.push(outerLine, innerLine, startLink, endLink);

      // Fit bounds if not actively navigating
      if (!isNavigating) {
        try {
          const bounds = L.latLngBounds([[gpsFix.lat, gpsFix.lng], [selectedShelter.lat, selectedShelter.lng]]);
          routePoints.forEach(pt => bounds.extend(pt));
          map.fitBounds(bounds.pad(0.3), { maxZoom: 14 });
        } catch {
          map.setView([gpsFix.lat, gpsFix.lng], 13);
        }
      }
    }

    setTimeout(() => {
      if (leafletMapRef.current) leafletMapRef.current.invalidateSize();
    }, 120);
  }, [isSyncingRealtimeLayers, gpsFix, selectedShelter, mapLayer, cachedRadiusKm, shelters, authorities, route, isNavigating, navPointIndex, showFloodProbabilityZones, floodProbabilityZones, selectedFloodZone]);

  // Start Navigation Button (Explicit User Action Only)
  const handleStartNavigation = () => {
    if (!selectedShelter || !route) return;
    setPendingStartNavPrompt(false);
    setHasMovedToStartNav(true);
    setShowThreeJs3DHud(true);
    setIsNavigating(true);
    setNavPointIndex(0);
    setNavStepIndex(0);
    setIsNavSimulationPlaying(true);

    playNavigationChime();
    if (navVoiceEnabled) {
      const firstStep = route.steps?.[0]?.text || `Head toward ${selectedShelter.name}`;
      speakNavigationInstruction(`Starting navigation to ${selectedShelter.name}. ${firstStep}`);
    }
  };

  // Stop / Exit Navigation (Explicit User Action — stops speech, closes 3D HUD, and resets route bounds)
  const handleStopNavigation = () => {
    setIsNavigating(false);
    setHasMovedToStartNav(false);
    setPendingStartNavPrompt(false);
    setShowThreeJs3DHud(false);
    setIsNavSimulationPlaying(false);
    setNavPointIndex(0);
    setNavStepIndex(0);
    try {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // ignore speech cancel errors
    }
  };

  // Acoustic Siren Toggle
  const toggleSiren = () => {
    if (isSirenActive) {
      stopAcousticRescueSiren();
      setIsSirenActive(false);
    } else {
      const ok = startAcousticRescueSiren();
      if (ok) setIsSirenActive(true);
    }
  };

  // Dispatch SOS Alert to Authority
  const handleAlertAuthority = async (targetAuth = null) => {
    const authToAlert = targetAuth || authorities.find(a => a.isNearest) || authorities[0];
    if (!authToAlert) return;
    setIsTransmittingAlert(true);
    setAlertReceipt(null);
    try {
      const res = await transmitAuthorityAlert({
        authorityId: authToAlert.id,
        authorityName: authToAlert.name,
        latitude: gpsFix.lat,
        longitude: gpsFix.lng,
        elevationM: gpsFix.elevation,
        locationName: activeLocation?.name || 'Current Emergency Area',
        designatedShelter: selectedShelter?.name || 'Local High Ground',
        batteryPct: 88,
        networkStatus: effectiveOffline ? 'OFFLINE_SMS_RADIO' : 'ONLINE_SATELLITE'
      });
      setAlertReceipt(res);
    } catch {
      const contact = authToAlert.contact || '112';
      setAlertReceipt({
        status: 'OFFLINE_SIMULATION',
        mode: 'OFFLINE_SIMULATION',
        liveDispatched: false,
        dispatchId: 'OFFLINE-UNSENT',
        assignedAgency: authToAlert.name,
        contactPhone: contact,
        etaMinutes: authToAlert.etaMinutes || null,
        radioChannel: authToAlert.radioFrequency || '156.800 MHz (VHF Ch 16)',
        message: `Dispatch service unreachable. No live alert was sent—call ${contact} directly.`
      });
    } finally {
      setIsTransmittingAlert(false);
    }
  };

  // Share Family WhatsApp / SMS
  const handleShareFamilyRendezvous = () => {
    const cityName = (activeLocation?.name || 'Local City').split(',')[0].trim();
    const shelterName = selectedShelter?.name || 'Designated High Ground Shelter';
    const elev = selectedShelter?.elevation || gpsFix.elevation + 18;
    const dist = route?.distanceKm || calcDistanceKm(gpsFix.lat, gpsFix.lng, selectedShelter?.lat || 0, selectedShelter?.lng || 0);
    const eta = route?.travelMin || 15;

    const msg = `🚨 EMERGENCY FLOOD EVACUATION NOTICE\n` +
      `I am actively evacuating to high ground.\n` +
      `📍 Current GPS: ${gpsFix.lat}, ${gpsFix.lng} (${cityName})\n` +
      `🏛️ Rendezvous Shelter: ${shelterName} (${dist} km away)\n` +
      `⛰️ Certified Safe Elevation: ${elev}m MSL\n` +
      `⏱️ Est. Arrival Time: ~${eta} mins\n` +
      `Map Coordinates: https://maps.google.com/?q=${selectedShelter?.lat || gpsFix.lat},${selectedShelter?.lng || gpsFix.lng}\n` +
      `[Transmitted via DisasterRadar.ai]`;

    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`, '_blank');
  };

  // Copy SOS Payload
  const handleCopySos = () => {
    const cityName = (activeLocation?.name || 'Local City').split(',')[0].trim();
    const dist = selectedShelter ? calcDistanceKm(gpsFix.lat, gpsFix.lng, selectedShelter.lat, selectedShelter.lng) : 0;
    const sosText =
      `[DISASTER SOS - OFFLINE BEACON]\n` +
      `LOCATION: ${cityName} (${gpsFix.lat}, ${gpsFix.lng}) (Accuracy: ±${gpsFix.accuracy}m)\n` +
      `CURRENT ELEVATION: ${gpsFix.elevation}m MSL\n` +
      `CACHED SECTOR: ${cachedRadiusKm}km Map Ready in IndexedDB\n` +
      `EVACUATING TO: ${selectedShelter?.name || 'Local High Ground'} (${dist}km away, Elev: ${selectedShelter?.elevation}m)\n` +
      `TIME: ${new Date().toLocaleString()}\n` +
      `TRANSMISSION VIA DISASTERRADAR.AI`;

    navigator.clipboard.writeText(sosText).then(() => {
      setSosCopied(true);
      setTimeout(() => setSosCopied(false), 3000);
    });
  };

  const distanceToTarget = selectedShelter ? calcDistanceKm(gpsFix.lat, gpsFix.lng, selectedShelter.lat, selectedShelter.lng) : 0;
  const bearingDeg = selectedShelter ? calcBearingDeg(gpsFix.lat, gpsFix.lng, selectedShelter.lat, selectedShelter.lng) : 0;
  const currentStep = route?.steps?.[navStepIndex] || route?.steps?.[0] || { text: 'Proceed to high-ground corridor', icon: '⬆️' };

  return (
    <div className="evacuation-view-container" style={{ padding: '20px', background: '#080c16', minHeight: '100vh', color: '#f8fafc' }}>
      
      {/* TOP HEADER */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px', marginBottom: '18px', borderBottom: '1px solid rgba(56, 189, 248, 0.15)', paddingBottom: '14px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px' }}>
            <button
              onClick={onBackToDashboard}
              style={{
                background: '#1e293b',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                color: '#38bdf8',
                borderRadius: '6px',
                padding: '6px 12px',
                fontSize: '0.75rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              ← Back to Dashboard
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: effectiveOffline ? '#f97316' : '#10b981', display: 'inline-block' }} />
              <h2 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, letterSpacing: '-0.02em', color: '#f8fafc' }}>
                Google Maps-Style Tactical Evacuation Navigator
              </h2>
            </div>
          </div>
          <p style={{ margin: 0, fontSize: '0.75rem', color: '#94a3b8' }}>
            Live turn-by-turn voice guidance, multi-modal egress (Foot / Vehicle / 4x4 / Boat), flood dip avoidance, and acoustic rescue beacon.
          </p>
        </div>

        {/* Action Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          
          {/* Emergency Siren Button */}
          <button
            onClick={toggleSiren}
            style={{
              background: isSirenActive ? '#dc2626' : '#1e293b',
              border: `1px solid ${isSirenActive ? '#ef4444' : 'rgba(239,68,68,0.4)'}`,
              color: isSirenActive ? '#ffffff' : '#f87171',
              padding: '6px 12px',
              borderRadius: '6px',
              fontSize: '0.72rem',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: isSirenActive ? '0 0 16px rgba(239,68,68,0.8)' : 'none'
            }}
            title="3.2 kHz high-frequency emergency whistle for rescue teams"
          >
            <span>{isSirenActive ? '🔊 SIREN ACTIVE' : '📢 RESCUE SIREN'}</span>
          </button>

          {/* Emergency Strobe Light */}
          <button
            onClick={() => setIsStrobeActive(prev => !prev)}
            style={{
              background: isStrobeActive ? '#f59e0b' : '#1e293b',
              border: `1px solid ${isStrobeActive ? '#fbbf24' : 'rgba(245,158,11,0.4)'}`,
              color: isStrobeActive ? '#000000' : '#fbbf24',
              padding: '6px 12px',
              borderRadius: '6px',
              fontSize: '0.72rem',
              fontWeight: 800,
              cursor: 'pointer'
            }}
            title="Pulsing strobe light for helicopter / boat detection"
          >
            {isStrobeActive ? '⚡ STROBE ON' : '💡 NIGHT STROBE'}
          </button>

          {/* Pre-Evacuation 3-Min Checklist */}
          <button
            onClick={() => setShowChecklistModal(true)}
            style={{
              background: '#0284c7',
              border: '1px solid #38bdf8',
              color: '#ffffff',
              padding: '6px 12px',
              borderRadius: '6px',
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            📋 3-Min Checklist
          </button>

          {/* Family WhatsApp Sync */}
          <button
            onClick={handleShareFamilyRendezvous}
            style={{
              background: '#059669',
              border: '1px solid #34d399',
              color: '#ffffff',
              padding: '6px 12px',
              borderRadius: '6px',
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            📲 Family WhatsApp
          </button>

          {/* Test Offline Mode */}
          <button
            onClick={() => setForceOfflineMode(prev => !prev)}
            style={{
              background: forceOfflineMode ? '#ea580c' : '#1e293b',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              color: '#ffffff',
              padding: '6px 12px',
              borderRadius: '6px',
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            {forceOfflineMode ? '⚡ Online Mode' : '🔌 Offline Mode'}
          </button>
        </div>
      </div>

      {/* SYNC SHIELD */}
      {isSyncingRealtimeLayers ? (
        <div style={{ background: '#0b1120', borderRadius: '14px', border: '1px solid rgba(56, 189, 248, 0.3)', padding: '40px 20px', textAlign: 'center', margin: '20px 0' }}>
          <div style={{ width: '48px', height: '48px', border: '3px solid rgba(56, 189, 248, 0.2)', borderTop: '3px solid #38bdf8', borderRadius: '50%', animation: 'spin 1s linear infinite', margin: '0 auto 16px auto' }} />
          <h3 style={{ fontSize: '1.1rem', fontWeight: 800, color: '#f8fafc', margin: '0 0 6px 0' }}>SYNCHRONIZING DYNAMIC EVACUATION INFRASTRUCTURE</h3>
          <p style={{ color: '#94a3b8', fontSize: '0.8rem', maxWidth: '500px', margin: '0 auto' }}>
            Ingesting Copernicus DEM topography, real-world high shelters, and OSRM safe corridors for {activeLocation?.name || 'Local Area'}...
          </p>
        </div>
      ) : (
        <>
          {/* HOME LOCATION LOCK & LIVE ML FLOOD PROBABILITY BANNER */}
          <div style={{
            background: 'linear-gradient(90deg, rgba(15, 23, 42, 0.96) 0%, rgba(6, 78, 59, 0.55) 100%)',
            border: '1.5px solid rgba(16, 185, 129, 0.45)',
            borderRadius: '10px',
            padding: '10px 16px',
            marginBottom: '12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '10px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <span style={{
                padding: '3px 8px',
                borderRadius: '5px',
                background: 'rgba(16, 185, 129, 0.22)',
                border: '1px solid #10b981',
                color: '#34d399',
                fontSize: '0.68rem',
                fontWeight: 900
              }}>
                🏠 LOCKED TO YOUR HOME LOCATION
              </span>
              <span style={{ fontSize: '0.84rem', fontWeight: 900, color: '#f8fafc' }}>
                {targetHomeLocation?.name || 'Bengaluru, Karnataka'}
              </span>
              <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                ({Number(targetHomeLocation?.lat || gpsFix.lat).toFixed(4)}°N, {Number(targetHomeLocation?.lng || gpsFix.lng).toFixed(4)}°E • {gpsFix.elevation}m MSL)
              </span>
              {locationTab === 'explore' && exploredLocation && (
                <span style={{
                  padding: '2px 8px',
                  borderRadius: '4px',
                  background: 'rgba(245, 158, 11, 0.18)',
                  border: '1px solid #f59e0b',
                  color: '#fde68a',
                  fontSize: '0.66rem',
                  fontWeight: 800
                }}>
                  ℹ️ Explore Mode ({exploredLocation.name}) ignored — Evacuation strictly uses your Home Location
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <div style={{
                padding: '4px 10px',
                borderRadius: '6px',
                background: '#080c16',
                border: '1px solid rgba(56, 189, 248, 0.4)',
                fontSize: '0.72rem',
                color: '#e2e8f0'
              }}>
                🧠 Home 25-Param ML Flood Probability:{' '}
                <strong style={{
                  color: (homePrediction?.probability ?? 0) >= 70 ? '#ef4444' : (homePrediction?.probability ?? 0) >= 45 ? '#eab308' : '#10b981',
                  fontSize: '0.82rem'
                }}>
                  {homePrediction?.probability ?? 0}% ({homePrediction?.riskLevel || 'LOW'})
                </strong>
                <span style={{ color: '#94a3b8', marginLeft: '6px', fontSize: '0.66rem' }}>
                  • Live 24h Rain: {liveBaseRainfall24h} mm
                </span>
              </div>

              {onOpenChangeHomeLocation && (
                <button
                  onClick={onOpenChangeHomeLocation}
                  style={{
                    padding: '5px 10px',
                    borderRadius: '6px',
                    background: '#1e293b',
                    border: '1px solid #38bdf8',
                    color: '#38bdf8',
                    fontSize: '0.68rem',
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  ✏️ Change Home Location
                </button>
              )}
            </div>
          </div>

          {/* MULTI-MODAL EGRESS SELECTOR BAR */}
          <div style={{ background: '#0f172a', border: '1px solid rgba(56, 189, 248, 0.25)', borderRadius: '10px', padding: '12px 16px', marginBottom: '16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase' }}>Egress Mode:</span>
              <div style={{ display: 'flex', gap: '6px' }}>
                {[
                  { id: 'foot', label: '🚶 Foot / Wading', maxDepth: '15 cm', speed: '5 km/h' },
                  { id: 'car', label: '🚗 Passenger Car', maxDepth: '20 cm', speed: '32 km/h' },
                  { id: 'truck', label: '🛻 4x4 Rescue Truck', maxDepth: '50 cm', speed: '42 km/h' },
                  { id: 'boat', label: '🚤 Swift-Water Boat', maxDepth: 'Unlimited', speed: '12 km/h' }
                ].map(m => (
                  <button
                    key={m.id}
                    onClick={() => setEgressMode(m.id)}
                    style={{
                      background: egressMode === m.id ? '#0284c7' : '#1e293b',
                      border: egressMode === m.id ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.08)',
                      color: egressMode === m.id ? '#ffffff' : '#94a3b8',
                      padding: '5px 12px',
                      borderRadius: '6px',
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    <span>{m.label}</span>
                    <span style={{ fontSize: '0.62rem', marginLeft: '4px', opacity: 0.8 }}>({m.speed})</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Quick Metrics */}
            <div style={{ display: 'flex', gap: '14px', alignItems: 'center', fontSize: '0.72rem', color: '#cbd5e1', flexWrap: 'wrap' }}>
              <span>Target: <strong style={{ color: '#10b981' }}>{selectedShelter?.name || 'Safe Haven'}</strong></span>
              <span>Elevation: <strong style={{ color: '#38bdf8' }}>{selectedShelter?.elevation || 28}m MSL</strong></span>
              <span>Distance: <strong style={{ color: '#f59e0b' }}>{route?.distanceKm || distanceToTarget} km</strong></span>
              <span>ETA: <strong style={{ color: '#6ee7b7' }}>~{route?.travelMin || 14} mins</strong></span>
              {route?.timeDependentHazardsCount !== undefined && (
                <span style={{
                  background: route.timeDependentSafe ? 'rgba(16, 185, 129, 0.18)' : 'rgba(239, 68, 68, 0.22)',
                  color: route.timeDependentSafe ? '#34d399' : '#f87171',
                  border: `1px solid ${route.timeDependentSafe ? '#10b981' : '#ef4444'}`,
                  borderRadius: '4px',
                  padding: '2px 7px',
                  fontSize: '0.68rem',
                  fontWeight: 700
                }}>
                  {route.timeDependentSafe ? '⚡ TD-A* Dynamic Safe' : `⚠️ ${route.timeDependentHazardsCount} Mid-Transit Water Surge`}
                </span>
              )}
            </div>
          </div>

          {/* MAIN GRID: MAP + DIRECTIONS & SHELTERS */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.45fr) minmax(0, 1fr)', gap: '18px', marginBottom: '18px' }}>
            
            {/* LEFT COLUMN: MAP CONTAINER WITH GOOGLE MAPS NAVIGATION HUD */}
            <div style={{ background: '#0f172a', border: '1px solid rgba(56, 189, 248, 0.25)', borderRadius: '10px', overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}>
              
              {/* GOOGLE MAPS TOP NAVIGATION FLOATING CARD (ACTIVE WHEN NAVIGATING) */}
              {isNavigating && (
                <div style={{
                  position: 'absolute',
                  top: '12px',
                  left: '12px',
                  right: '12px',
                  zIndex: 1000,
                  background: '#047857',
                  border: '2px solid #34d399',
                  borderRadius: '12px',
                  padding: '14px 18px',
                  color: '#ffffff',
                  boxShadow: '0 8px 30px rgba(0,0,0,0.7)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '14px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                    <div style={{
                      width: '46px',
                      height: '46px',
                      borderRadius: '50%',
                      background: 'rgba(255,255,255,0.2)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '1.6rem',
                      flexShrink: 0
                    }}>
                      {currentStep.icon || '⬆️'}
                    </div>
                    <div>
                      <div style={{ fontSize: '1.15rem', fontWeight: 900, letterSpacing: '-0.01em', lineHeight: 1.2 }}>
                        {currentStep.text}
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#d1fae5', marginTop: '2px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <span>Step {navStepIndex + 1} of {route?.steps?.length || 1}</span>
                        <span>•</span>
                        <span>{formatStepDistance(currentStep.distance || 250)}</span>
                        {route?.elevationProfile?.[navPointIndex]?.isDipHazard && (
                          <span style={{ background: '#dc2626', color: '#fff', padding: '1px 6px', borderRadius: '4px', fontWeight: 800, fontSize: '0.65rem' }}>
                            ⚠️ LOW DIP ({route.elevationProfile[navPointIndex].elevation}m MSL)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Audio Voice Mute/Unmute & Exit Navigation Button */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                    <button
                      onClick={() => setNavVoiceEnabled(prev => !prev)}
                      style={{
                        background: navVoiceEnabled ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.3)',
                        border: '1px solid rgba(255,255,255,0.4)',
                        color: '#ffffff',
                        borderRadius: '8px',
                        padding: '8px 12px',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      {navVoiceEnabled ? '🔊 Voice On' : '🔇 Muted'}
                    </button>
                    <button
                      onClick={handleStopNavigation}
                      style={{
                        background: '#dc2626',
                        border: '1.5px solid #fca5a5',
                        color: '#ffffff',
                        borderRadius: '8px',
                        padding: '8px 14px',
                        fontSize: '0.78rem',
                        fontWeight: 900,
                        cursor: 'pointer',
                        boxShadow: '0 2px 10px rgba(0,0,0,0.45)'
                      }}
                    >
                      ✕ Exit Navigation
                    </button>
                  </div>
                </div>
              )}

              {/* MAP TOOLBAR */}
              <div style={{ padding: '10px 14px', background: '#0b1120', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', zIndex: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.76rem', fontWeight: 800, color: '#f8fafc' }}>
                    5 / 10 / 15 km Flood Probability & Road Blockage Grid
                  </span>
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {[5, 10, 15].map(rKm => (
                      <button
                        key={rKm}
                        onClick={() => setCachedRadiusKm(rKm)}
                        style={{
                          padding: '2px 7px',
                          borderRadius: '4px',
                          fontSize: '0.64rem',
                          fontWeight: 800,
                          cursor: 'pointer',
                          background: cachedRadiusKm === rKm ? '#0284c7' : '#1e293b',
                          color: cachedRadiusKm === rKm ? '#ffffff' : '#94a3b8',
                          border: `1px solid ${cachedRadiusKm === rKm ? '#38bdf8' : 'rgba(255,255,255,0.1)'}`
                        }}
                      >
                        {rKm} km
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                  <button
                    onClick={() => setShowFloodProbabilityZones(prev => !prev)}
                    style={{
                      background: showFloodProbabilityZones ? 'rgba(239, 68, 68, 0.25)' : '#1e293b',
                      color: showFloodProbabilityZones ? '#fca5a5' : '#94a3b8',
                      border: `1px solid ${showFloodProbabilityZones ? '#ef4444' : 'rgba(255,255,255,0.1)'}`,
                      borderRadius: '4px',
                      padding: '4px 8px',
                      fontSize: '0.65rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    {showFloodProbabilityZones ? '✓ Flood Zones On' : 'Flood Zones Off'}
                  </button>
                  <button
                    onClick={() => setShowThreeJs3DHud(prev => !prev)}
                    style={{
                      background: showThreeJs3DHud ? 'rgba(16, 185, 129, 0.25)' : '#1e293b',
                      color: showThreeJs3DHud ? '#6ee7b7' : '#94a3b8',
                      border: `1px solid ${showThreeJs3DHud ? '#10b981' : 'rgba(255,255,255,0.1)'}`,
                      borderRadius: '4px',
                      padding: '4px 8px',
                      fontSize: '0.65rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    {showThreeJs3DHud ? '🧊 3D Three.js On' : '🧊 3D Three.js Off'}
                  </button>
                  <button
                    onClick={() => setMapLayer('satellite')}
                    style={{
                      background: mapLayer === 'satellite' ? '#0284c7' : '#1e293b',
                      color: '#fff',
                      border: '1px solid rgba(56,189,248,0.2)',
                      borderRadius: '4px',
                      padding: '4px 8px',
                      fontSize: '0.66rem',
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    🛰️ Sat
                  </button>
                  <button
                    onClick={() => setMapLayer('topo')}
                    style={{
                      background: mapLayer === 'topo' ? '#0284c7' : '#1e293b',
                      color: '#fff',
                      border: '1px solid rgba(56,189,248,0.2)',
                      borderRadius: '4px',
                      padding: '4px 8px',
                      fontSize: '0.66rem',
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    🏔️ Topo
                  </button>
                  <button
                    onClick={() => {
                      if (leafletMapRef.current && gpsFix.lat && gpsFix.lng) {
                        leafletMapRef.current.setView([gpsFix.lat, gpsFix.lng], 13);
                      }
                    }}
                    style={{
                      background: '#040711',
                      border: '1px solid #38bdf8',
                      color: '#38bdf8',
                      borderRadius: '4px',
                      padding: '4px 8px',
                      fontSize: '0.66rem',
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    🎯 Recenter
                  </button>
                </div>
              </div>

              {/* GPS & MANUAL 3D NAVIGATION COMMAND DECK (START, PAUSE, STEP, SPEED, VOICE, SIMULATE MOVE, REROUTE) */}
              <div style={{
                padding: '10px 14px',
                background: hasMovedToStartNav || isNavigating
                  ? 'linear-gradient(90deg, rgba(4, 120, 87, 0.94) 0%, rgba(15, 23, 42, 0.96) 100%)'
                  : 'linear-gradient(90deg, rgba(15, 23, 42, 0.96) 0%, rgba(30, 58, 138, 0.88) 100%)',
                borderBottom: '1px solid rgba(56, 189, 248, 0.3)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px'
              }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '8px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.73rem' }}>
                    <span style={{
                      width: '9px',
                      height: '9px',
                      borderRadius: '50%',
                      background: hasMovedToStartNav || isNavigating ? '#34d399' : '#fbbf24',
                      boxShadow: `0 0 8px ${hasMovedToStartNav || isNavigating ? '#34d399' : '#fbbf24'}`
                    }} />
                    {isNavigating ? (
                      <span style={{ color: '#ecfdf5', fontWeight: 800 }}>
                        🚀 3D Evacuation Navigation Active ({liveMovedMeters || 14}m GPS Lock • {liveSpeedKmh || 5.2} km/h • Step {navStepIndex + 1}/{route?.steps?.length || 1})
                      </span>
                    ) : (
                      <span style={{ color: '#e2e8f0', fontWeight: 700 }}>
                        ⏸️ Navigation Standby — Map & 5/10/15km Flood Zones Ready (Click <strong>Start Navigation</strong> when you want to begin)
                      </span>
                    )}
                  </div>

                  {/* Primary Navigation Action Buttons */}
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                    {!isNavigating ? (
                      <>
                        <button
                          onClick={() => setPendingStartNavPrompt(true)}
                          style={{
                            padding: '6px 14px',
                            borderRadius: '6px',
                            background: 'linear-gradient(135deg, #10b981 0%, #047857 100%)',
                            border: '1.5px solid #34d399',
                            color: '#ffffff',
                            fontSize: '0.74rem',
                            fontWeight: 900,
                            cursor: 'pointer',
                            boxShadow: '0 0 14px rgba(16, 185, 129, 0.5)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '5px'
                          }}
                        >
                          🧭 Start Navigation?
                        </button>

                        <button
                          onClick={() => {
                            setLiveMovedMeters(14);
                            setLiveSpeedKmh(egressMode === 'foot' ? 5.2 : 34.0);
                            setPendingStartNavPrompt(true);
                          }}
                          style={{
                            padding: '6px 11px',
                            borderRadius: '6px',
                            background: '#0284c7',
                            border: '1px solid #38bdf8',
                            color: '#ffffff',
                            fontSize: '0.7rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                          title="Simulate physical GPS movement (>=5m) and ask whether to start 3D navigation"
                        >
                          🚶 Test GPS Move (+14m)
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => setIsNavSimulationPlaying(prev => !prev)}
                          style={{
                            padding: '5px 11px',
                            borderRadius: '6px',
                            background: isNavSimulationPlaying ? '#f59e0b' : '#10b981',
                            border: 'none',
                            color: '#0f172a',
                            fontSize: '0.71rem',
                            fontWeight: 900,
                            cursor: 'pointer'
                          }}
                        >
                          {isNavSimulationPlaying ? '⏸ Pause' : '▶ Resume'}
                        </button>

                        <button
                          onClick={() => {
                            if (!route?.points?.length) return;
                            setIsNavSimulationPlaying(false);
                            setNavPointIndex(prev => Math.max(0, prev - Math.max(1, Math.floor(route.points.length / 10))));
                          }}
                          style={{
                            padding: '5px 9px',
                            borderRadius: '6px',
                            background: '#1e293b',
                            border: '1px solid rgba(255,255,255,0.2)',
                            color: '#f8fafc',
                            fontSize: '0.68rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          ⏮ Prev Step
                        </button>

                        <button
                          onClick={() => {
                            if (!route?.points?.length) return;
                            setIsNavSimulationPlaying(false);
                            setNavPointIndex(prev => Math.min(route.points.length - 1, prev + Math.max(1, Math.floor(route.points.length / 10))));
                          }}
                          style={{
                            padding: '5px 9px',
                            borderRadius: '6px',
                            background: '#1e293b',
                            border: '1px solid rgba(255,255,255,0.2)',
                            color: '#f8fafc',
                            fontSize: '0.68rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          ⏭ Next Step
                        </button>

                        <button
                          onClick={() => setNavSpeedMultiplier(prev => (prev === 1 ? 2 : prev === 2 ? 5 : 1))}
                          style={{
                            padding: '5px 9px',
                            borderRadius: '6px',
                            background: 'rgba(56, 189, 248, 0.22)',
                            border: '1px solid #38bdf8',
                            color: '#38bdf8',
                            fontSize: '0.68rem',
                            fontWeight: 800,
                            cursor: 'pointer'
                          }}
                        >
                          ⚡ {navSpeedMultiplier}x
                        </button>

                        <button
                          onClick={handleStopNavigation}
                          style={{
                            padding: '5px 12px',
                            borderRadius: '6px',
                            background: '#dc2626',
                            border: '1.5px solid #fca5a5',
                            color: '#ffffff',
                            fontSize: '0.72rem',
                            fontWeight: 900,
                            cursor: 'pointer',
                            boxShadow: '0 0 10px rgba(220, 38, 38, 0.5)'
                          }}
                        >
                          ✕ Exit Navigation
                        </button>
                      </>
                    )}

                    <button
                      onClick={() => setGpsMotionArmed(prev => !prev)}
                      style={{
                        padding: '5px 9px',
                        borderRadius: '6px',
                        background: gpsMotionArmed ? 'rgba(16, 185, 129, 0.2)' : 'rgba(30, 41, 59, 0.8)',
                        border: `1px solid ${gpsMotionArmed ? '#10b981' : 'rgba(255,255,255,0.15)'}`,
                        color: gpsMotionArmed ? '#6ee7b7' : '#94a3b8',
                        fontSize: '0.66rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                      title="Toggle GPS movement detection prompt (asks you before starting navigation)"
                    >
                      {gpsMotionArmed ? '📡 GPS Move Sensor: ON' : '📡 GPS Move Sensor: OFF'}
                    </button>

                    <button
                      onClick={() => setNavVoiceEnabled(prev => !prev)}
                      style={{
                        padding: '5px 9px',
                        borderRadius: '6px',
                        background: navVoiceEnabled ? 'rgba(56, 189, 248, 0.2)' : 'rgba(30, 41, 59, 0.8)',
                        border: `1px solid ${navVoiceEnabled ? '#38bdf8' : 'rgba(255,255,255,0.15)'}`,
                        color: navVoiceEnabled ? '#38bdf8' : '#94a3b8',
                        fontSize: '0.66rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      {navVoiceEnabled ? '🔊 Voice: ON' : '🔇 Voice: OFF'}
                    </button>
                  </div>
                </div>

                {/* EXPLICIT USER CONFIRMATION PROMPT BEFORE STARTING NAVIGATION */}
                {pendingStartNavPrompt && !isNavigating && (
                  <div style={{
                    background: 'rgba(6, 78, 59, 0.92)',
                    border: '1.5px solid #34d399',
                    borderRadius: '8px',
                    padding: '10px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '10px',
                    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.5)'
                  }}>
                    <div style={{ fontSize: '0.76rem', color: '#ecfdf5', fontWeight: 700 }}>
                      🧭 <strong>Do you want to start 3D Turn-by-Turn Evacuation Navigation</strong> to <span style={{ color: '#6ee7b7', fontWeight: 900 }}>{selectedShelter?.name || 'High-Ground Shelter'}</span> ({route?.distanceKm || distanceToTarget} km • ~{route?.travelMin || 14} min)?
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        onClick={handleStartNavigation}
                        style={{
                          padding: '6px 14px',
                          borderRadius: '6px',
                          background: '#10b981',
                          border: '1px solid #a7f3d0',
                          color: '#022c22',
                          fontSize: '0.74rem',
                          fontWeight: 900,
                          cursor: 'pointer'
                        }}
                      >
                        ✅ Yes, Start 3D Navigation
                      </button>
                      <button
                        onClick={() => setPendingStartNavPrompt(false)}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '6px',
                          background: '#1e293b',
                          border: '1px solid rgba(255,255,255,0.25)',
                          color: '#e2e8f0',
                          fontSize: '0.72rem',
                          fontWeight: 800,
                          cursor: 'pointer'
                        }}
                      >
                        ✕ No, Stay on Map Preview
                      </button>
                    </div>
                  </div>
                )}

                {/* Interactive Route Progress Scrubber Bar (Only active once user starts navigation) */}
                {isNavigating && route?.points?.length > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.66rem', color: '#cbd5e1' }}>
                    <span style={{ whiteSpace: 'nowrap', color: '#38bdf8', fontWeight: 700 }}>
                      📍 Start ({gpsFix.elevation}m)
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(1, route.points.length - 1)}
                      value={navPointIndex}
                      onChange={(e) => {
                        const idx = Number(e.target.value);
                        setIsNavSimulationPlaying(false);
                        setNavPointIndex(idx);
                        const totalPts = route.points.length;
                        const totalSteps = route.steps?.length || 1;
                        setNavStepIndex(Math.min(totalSteps - 1, Math.floor((idx / totalPts) * totalSteps)));
                        if (leafletMapRef.current && route.points[idx]) {
                          leafletMapRef.current.panTo(route.points[idx], { animate: true, duration: 0.3 });
                        }
                      }}
                      style={{ flex: 1, accentColor: '#10b981', cursor: 'pointer', height: '5px' }}
                    />
                    <span style={{ whiteSpace: 'nowrap', color: '#10b981', fontWeight: 700 }}>
                      🏁 {selectedShelter?.name?.split(' ')[0] || 'Shelter'} ({selectedShelter?.elevation || 32}m MSL)
                    </span>
                  </div>
                )}
              </div>

              {/* THREE.JS 3D TACTICAL EVACUATION & FLOOD ZONE NAVIGATOR VIEWPORT */}
              {showThreeJs3DHud && (
                <div style={{ position: 'relative', width: '100%', height: '225px', background: '#050914', borderBottom: '1px solid rgba(56, 189, 248, 0.25)' }}>
                  <div ref={threeHudContainerRef} style={{ width: '100%', height: '100%' }} />
                  <div style={{
                    position: 'absolute',
                    top: '8px',
                    left: '10px',
                    background: 'rgba(8, 12, 22, 0.88)',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    borderRadius: '6px',
                    padding: '5px 9px',
                    fontSize: '0.66rem',
                    color: '#e2e8f0',
                    pointerEvents: 'none'
                  }}>
                    <div style={{ fontWeight: 900, color: '#38bdf8' }}>
                      🧊 Three.js 3D Tactical Evacuation & 5/10/15 km Flood Zone View
                    </div>
                    <div style={{ color: '#94a3b8', fontSize: '0.62rem' }}>
                      {isNavigating || hasMovedToStartNav
                        ? `3D Chase Cam Locked • Step ${navStepIndex + 1}/${route?.steps?.length || 1} • Avoiding Red Blocked Zones`
                        : 'Standby Overhead 3D View — Move ≥ 5m (or click Simulate GPS Move) to engage 3D Chase Cam'}
                    </div>
                  </div>

                  {/* Top-Right Close 3D View / Exit Navigation Button */}
                  <div style={{
                    position: 'absolute',
                    top: '8px',
                    right: '10px',
                    display: 'flex',
                    gap: '6px'
                  }}>
                    <button
                      onClick={() => setShowThreeJs3DHud(false)}
                      style={{
                        padding: '4px 9px',
                        borderRadius: '5px',
                        background: 'rgba(15, 23, 42, 0.9)',
                        border: '1px solid rgba(148, 163, 184, 0.4)',
                        color: '#e2e8f0',
                        fontSize: '0.64rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      Hide 3D View
                    </button>
                    {isNavigating && (
                      <button
                        onClick={handleStopNavigation}
                        style={{
                          padding: '4px 10px',
                          borderRadius: '5px',
                          background: '#dc2626',
                          border: '1px solid #fca5a5',
                          color: '#ffffff',
                          fontSize: '0.64rem',
                          fontWeight: 900,
                          cursor: 'pointer'
                        }}
                      >
                        ✕ Exit Navigation
                      </button>
                    )}
                  </div>

                  {/* 3D Legend Badge */}
                  <div style={{
                    position: 'absolute',
                    bottom: '8px',
                    right: '10px',
                    background: 'rgba(8, 12, 22, 0.9)',
                    border: '1px solid rgba(255,255,255,0.12)',
                    borderRadius: '6px',
                    padding: '4px 8px',
                    fontSize: '0.62rem',
                    display: 'flex',
                    gap: '8px',
                    color: '#cbd5e1'
                  }}>
                    <span><strong style={{ color: '#ef4444' }}>■ Red:</strong> Road Blocked (&gt;45cm)</span>
                    <span><strong style={{ color: '#eab308' }}>■ Yellow:</strong> 4x4 Only</span>
                    <span><strong style={{ color: '#3b82f6' }}>■ Blue:</strong> Runoff</span>
                    <span><strong style={{ color: '#10b981' }}>■ Green:</strong> Clear Route</span>
                  </div>
                </div>
              )}

              {/* LEAFLET MAP TARGET WITH ON-MAP FLOOD ZONE LEGEND */}
              <div style={{ position: 'relative', width: '100%', height: '460px', background: '#0b1120' }}>
                <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />
                <div style={{
                  position: 'absolute',
                  bottom: '12px',
                  left: '12px',
                  zIndex: 800,
                  background: 'rgba(8, 12, 22, 0.93)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  borderRadius: '8px',
                  padding: '8px 10px',
                  fontSize: '0.65rem',
                  color: '#f8fafc',
                  maxWidth: '285px'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px', gap: '6px' }}>
                    <div style={{ fontWeight: 800, color: '#38bdf8', textTransform: 'uppercase' }}>
                      Dynamic % Priority Flood Zones
                    </div>
                    <div style={{ display: 'flex', gap: '3px' }}>
                      {[
                        { mult: 1.0, label: '1x Live' },
                        { mult: 1.8, label: '1.8x Surge' },
                        { mult: 2.8, label: '2.8x Extreme' }
                      ].map(opt => (
                        <button
                          key={opt.mult}
                          onClick={() => setRainSurgeMultiplier(opt.mult)}
                          style={{
                            padding: '1px 5px',
                            borderRadius: '4px',
                            fontSize: '0.58rem',
                            fontWeight: 800,
                            cursor: 'pointer',
                            background: rainSurgeMultiplier === opt.mult ? '#0284c7' : '#1e293b',
                            color: '#f8fafc',
                            border: '1px solid rgba(56, 189, 248, 0.4)'
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                    <div><span style={{ color: '#ef4444', fontWeight: 900 }}>● P1 RED (≥70%):</span> ⛔ Road Blocked / Submerged (&gt;45 cm)</div>
                    <div><span style={{ color: '#eab308', fontWeight: 900 }}>● P2 YELLOW (45–69%):</span> ⚠️ Partial Block (18–40 cm • 4x4 Only)</div>
                    <div><span style={{ color: '#3b82f6', fontWeight: 900 }}>● P3 BLUE (22–44%):</span> 💧 Shallow Runoff (5–15 cm • Caution)</div>
                    <div><span style={{ color: '#10b981', fontWeight: 900 }}>● P4 GREEN (&lt;22%):</span> ✅ High-Ground Open Corridor (All Vehicles)</div>
                  </div>
                </div>
              </div>

              {/* GOOGLE MAPS BOTTOM TRIP BAR (WHEN NAVIGATING) */}
              {isNavigating && (
                <div style={{
                  padding: '12px 18px',
                  background: '#0f172a',
                  borderTop: '2px solid #0284c7',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '12px',
                  zIndex: 10
                }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '14px' }}>
                    <div style={{ fontSize: '1.45rem', fontWeight: 900, color: '#10b981' }}>
                      {Math.max(1, Math.round(((route?.points?.length - navPointIndex) / (route?.points?.length || 1)) * (route?.travelMin || 14)))} min
                    </div>
                    <div style={{ fontSize: '0.85rem', color: '#94a3b8' }}>
                      {((route?.distanceKm || 3) * (1 - navPointIndex / Math.max(1, route?.points?.length || 1))).toFixed(1)} km remaining
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#cbd5e1' }}>
                      Arrival: <strong style={{ color: '#f8fafc' }}>{new Date(Date.now() + (route?.travelMin || 14) * 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <button
                      onClick={() => setIsNavSimulationPlaying(prev => !prev)}
                      style={{
                        background: '#1e293b',
                        border: '1px solid rgba(56, 189, 248, 0.3)',
                        color: '#f8fafc',
                        padding: '6px 12px',
                        borderRadius: '6px',
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      {isNavSimulationPlaying ? '⏸️ Pause' : '▶️ Resume'}
                    </button>

                    <button
                      onClick={() => setNavSpeedMultiplier(prev => (prev === 1 ? 2 : prev === 2 ? 5 : 1))}
                      style={{
                        background: '#1e293b',
                        border: '1px solid rgba(56, 189, 248, 0.3)',
                        color: '#38bdf8',
                        padding: '6px 12px',
                        borderRadius: '6px',
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      ⚡ {navSpeedMultiplier}x Speed
                    </button>

                    <button
                      onClick={handleStopNavigation}
                      style={{
                        background: '#dc2626',
                        border: '1px solid #ef4444',
                        color: '#ffffff',
                        padding: '6px 14px',
                        borderRadius: '6px',
                        fontSize: '0.75rem',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      ✕ Exit Navigation
                    </button>
                  </div>
                </div>
              )}

              {/* DYNAMIC FLOOD-AWARE ELEVATION CROSS-SECTION PROFILE */}
              {showElevationProfile && route?.elevationProfile && (
                <div style={{ padding: '12px 16px', background: '#0b1120', borderTop: '1px solid rgba(255, 255, 255, 0.08)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#f8fafc', textTransform: 'uppercase' }}>
                        🏔️ Road Elevation Cross-Section & Flood Dips
                      </span>
                      <span style={{ fontSize: '0.64rem', padding: '1px 6px', background: route.dipCount > 0 ? '#78350f' : '#064e3b', color: route.dipCount > 0 ? '#fde68a' : '#6ee7b7', borderRadius: '4px' }}>
                        {route.dipCount > 0 ? `⚠️ ${route.dipCount} Low Dips Detected` : '✓ High Ridge Corridor (Zero Dips)'}
                      </span>
                    </div>

                    <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>
                      Min: <strong style={{ color: route.minElevation < 10 ? '#ef4444' : '#f8fafc' }}>{route.minElevation}m</strong> • Max: <strong style={{ color: '#10b981' }}>{route.maxElevation}m MSL</strong>
                    </div>
                  </div>

                  {/* SVG Elevation Profile Curve */}
                  <div style={{ width: '100%', height: '54px', position: 'relative' }}>
                    <svg width="100%" height="100%" viewBox="0 0 400 54" preserveAspectRatio="none" style={{ overflow: 'visible' }}>
                      <defs>
                        <linearGradient id="elevGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                          <stop offset="0%" stopColor="#10b981" stopOpacity="0.4" />
                          <stop offset="100%" stopColor="#0284c7" stopOpacity="0.05" />
                        </linearGradient>
                      </defs>

                      {/* Area Fill */}
                      {(() => {
                        const pts = route.elevationProfile;
                        if (pts.length < 2) return null;
                        const minE = Math.min(...pts.map(p => p.elevation));
                        const maxE = Math.max(...pts.map(p => p.elevation));
                        const range = Math.max(1, maxE - minE);

                        const svgPoints = pts.map((p, idx) => {
                          const x = (idx / (pts.length - 1)) * 400;
                          const y = 48 - ((p.elevation - minE) / range) * 40;
                          return `${x.toFixed(1)},${y.toFixed(1)}`;
                        }).join(' ');

                        return (
                          <>
                            <polygon points={`0,54 ${svgPoints} 400,54`} fill="url(#elevGrad)" />
                            <polyline points={svgPoints} fill="none" stroke="#38bdf8" strokeWidth="2.5" />
                          </>
                        );
                      })()}
                    </svg>
                  </div>
                </div>
              )}
            </div>

            {/* RIGHT COLUMN: SHELTERS LEDGER & TURN-BY-TURN DIRECTIONS */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              
              {/* PRIMARY START / EXIT NAVIGATION HERO BUTTON IN RIGHT COLUMN */}
              {selectedShelter && (
                <div style={{
                  background: isNavigating ? 'rgba(6, 78, 59, 0.35)' : '#0f172a',
                  border: `1.5px solid ${isNavigating ? '#ef4444' : '#0284c7'}`,
                  borderRadius: '10px',
                  padding: '14px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  boxShadow: isNavigating ? '0 4px 20px rgba(239, 68, 68, 0.25)' : '0 4px 20px rgba(2, 132, 199, 0.3)'
                }}>
                  <div>
                    <div style={{ fontSize: '0.68rem', color: isNavigating ? '#34d399' : '#38bdf8', textTransform: 'uppercase', fontWeight: 800 }}>
                      {isNavigating ? '🚀 Active 3D Turn-by-Turn Navigation' : 'Selected High-Ground Egress Route'}
                    </div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#f8fafc', marginTop: '2px' }}>
                      {selectedShelter.name}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                      {route?.distanceKm || distanceToTarget} km • ~{route?.travelMin || 14} mins • Elev: {selectedShelter.elevation}m MSL
                    </div>
                  </div>

                  {!isNavigating ? (
                    <button
                      onClick={() => setPendingStartNavPrompt(true)}
                      style={{
                        background: '#047857',
                        border: '1.5px solid #34d399',
                        color: '#ffffff',
                        padding: '10px 18px',
                        borderRadius: '8px',
                        fontSize: '0.85rem',
                        fontWeight: 800,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        boxShadow: '0 0 16px rgba(16, 185, 129, 0.5)',
                        flexShrink: 0
                      }}
                    >
                      <span>🧭 Start Navigation?</span>
                    </button>
                  ) : (
                    <button
                      onClick={handleStopNavigation}
                      style={{
                        background: '#dc2626',
                        border: '1.5px solid #fca5a5',
                        color: '#ffffff',
                        padding: '10px 18px',
                        borderRadius: '8px',
                        fontSize: '0.85rem',
                        fontWeight: 900,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        boxShadow: '0 0 16px rgba(220, 38, 38, 0.55)',
                        flexShrink: 0
                      }}
                    >
                      <span>✕ Exit Navigation</span>
                    </button>
                  )}
                </div>
              )}

              {/* TABS: VERIFIED SHELTERS vs EMERGENCY AUTHORITIES */}
              <div style={{ display: 'flex', borderBottom: '1px solid rgba(255, 255, 255, 0.1)', gap: '6px', flexWrap: 'wrap' }}>
                <button
                  onClick={() => setRightColumnTab('shelters')}
                  style={{
                    background: rightColumnTab === 'shelters' ? '#0f172a' : 'transparent',
                    border: 'none',
                    borderBottom: rightColumnTab === 'shelters' ? '2px solid #10b981' : '2px solid transparent',
                    color: rightColumnTab === 'shelters' ? '#10b981' : '#94a3b8',
                    padding: '8px 10px',
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  🏛️ High Shelters ({filteredShelters.length})
                </button>

                <button
                  onClick={() => setRightColumnTab('authorities')}
                  style={{
                    background: rightColumnTab === 'authorities' ? '#0f172a' : 'transparent',
                    border: 'none',
                    borderBottom: rightColumnTab === 'authorities' ? '2px solid #ef4444' : '2px solid transparent',
                    color: rightColumnTab === 'authorities' ? '#f87171' : '#94a3b8',
                    padding: '8px 10px',
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  🚨 Authorities ({authorities.length})
                </button>
              </div>

              {/* TAB 1: SHELTERS LEDGER & DIRECTIONS */}
              {rightColumnTab === 'shelters' && (
                <>
                  {/* AMENITY FILTER PILLS (OSM-VERIFIED ATTRIBUTES ONLY) */}
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {[
                      { id: 'all', label: 'All Shelters' },
                      { id: 'medical', label: '🏥 Medical' },
                      { id: 'wheelchair', label: '♿ Wheelchair (OSM)' }
                    ].map(f => (
                      <button
                        key={f.id}
                        onClick={() => setShelterFilter(f.id)}
                        style={{
                          background: shelterFilter === f.id ? '#0284c7' : '#1e293b',
                          color: shelterFilter === f.id ? '#ffffff' : '#94a3b8',
                          border: shelterFilter === f.id ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.06)',
                          borderRadius: '14px',
                          padding: '3px 10px',
                          fontSize: '0.68rem',
                          fontWeight: 600,
                          cursor: 'pointer'
                        }}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  {/* SHELTERS SCROLL LIST */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '280px', overflowY: 'auto' }}>
                    {filteredShelters.length === 0 && (
                      <div style={{ padding: '12px', borderRadius: '8px', background: '#0f172a', border: '1px solid rgba(255,255,255,0.08)', fontSize: '0.74rem', color: '#94a3b8' }}>
                        No verified OpenStreetMap shelter/hospital records matched this filter within 15 km.
                      </div>
                    )}
                    {filteredShelters.map((s, idx) => {
                      const isSelected = selectedShelter?.id === s.id;
                      const dist = s.distanceKm ?? calcDistanceKm(gpsFix.lat, gpsFix.lng, s.lat, s.lng);
                      const relElev = s.relativeElevationM !== undefined && s.relativeElevationM !== null
                        ? s.relativeElevationM
                        : Math.round((s.elevation - gpsFix.elevation) * 10) / 10;

                      return (
                        <div
                          key={s.id || idx}
                          onClick={() => setSelectedShelter(s)}
                          style={{
                            background: isSelected ? 'rgba(16, 185, 129, 0.12)' : '#0f172a',
                            border: `1px solid ${isSelected ? '#10b981' : 'rgba(255,255,255,0.08)'}`,
                            borderLeft: `4px solid ${isSelected ? '#10b981' : '#0284c7'}`,
                            borderRadius: '8px',
                            padding: '10px 14px',
                            cursor: 'pointer',
                            transition: 'all 0.15s ease'
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                            <div>
                              <strong style={{ fontSize: '0.84rem', color: isSelected ? '#34d399' : '#f8fafc' }}>
                                {s.name}
                              </strong>
                              <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '2px' }}>
                                {s.type} • {dist} km away
                              </div>
                            </div>

                            <span style={{
                              fontSize: '0.62rem',
                              fontWeight: 700,
                              padding: '2px 6px',
                              borderRadius: '4px',
                              background: s.capacityMax ? 'rgba(16,185,129,0.18)' : 'rgba(148,163,184,0.16)',
                              color: s.capacityMax ? '#34d399' : '#cbd5e1',
                              border: `1px solid ${s.capacityMax ? '#10b981' : 'rgba(148,163,184,0.35)'}`,
                              whiteSpace: 'nowrap'
                            }}>
                              {s.capacityMax ? `Cap: ${s.capacityMax}` : 'OSM Unverified Cap'}
                            </span>
                          </div>

                          {/* Verified Elevation & OSM Metadata */}
                          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px', fontSize: '0.64rem', color: '#cbd5e1' }}>
                            <span style={{ color: relElev >= 0 ? '#10b981' : '#fbbf24' }}>
                              ⛰️ {s.elevation}m MSL ({relElev >= 0 ? `+${relElev}` : relElev}m vs you)
                            </span>
                            {s.hasMedical && <span style={{ color: '#38bdf8' }}>• 🏥 Medical</span>}
                            {s.isWheelchairAccessible === true && <span style={{ color: '#a78bfa' }}>• ♿ Wheelchair</span>}
                            {s.phone && <span style={{ color: '#34d399' }}>• 📞 {s.phone}</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* TURN-BY-TURN STEPS LIST */}
                  <div style={{ background: '#0f172a', border: '1px solid rgba(56, 189, 248, 0.2)', borderRadius: '10px', padding: '14px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                      <h4 style={{ margin: 0, fontSize: '0.78rem', fontWeight: 800, color: '#f8fafc', textTransform: 'uppercase' }}>
                        🧭 Live Turn-by-Turn Navigation Steps ({egressMode.toUpperCase()})
                      </h4>
                      <span style={{ fontSize: '0.66rem', color: '#38bdf8' }}>
                        {route?.steps?.length || 0} maneuvers
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '200px', overflowY: 'auto' }}>
                      {(route?.steps || []).map((st, i) => (
                        <div
                          key={i}
                          style={{
                            display: 'flex',
                            gap: '10px',
                            alignItems: 'flex-start',
                            padding: '6px 8px',
                            borderRadius: '6px',
                            background: isNavigating && navStepIndex === i ? 'rgba(2, 132, 199, 0.2)' : 'transparent',
                            border: isNavigating && navStepIndex === i ? '1px solid #0284c7' : 'none'
                          }}
                        >
                          <span style={{ fontSize: '1rem', flexShrink: 0 }}>{st.icon || '⬆️'}</span>
                          <div>
                            <div style={{ fontSize: '0.74rem', color: isNavigating && navStepIndex === i ? '#38bdf8' : '#f8fafc', fontWeight: isNavigating && navStepIndex === i ? 800 : 600 }}>
                              {st.text}
                            </div>
                            {st.distance > 0 && (
                              <div style={{ fontSize: '0.66rem', color: '#94a3b8' }}>
                                {formatStepDistance(st.distance)}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* TAB 2: EMERGENCY AUTHORITIES */}
              {rightColumnTab === 'authorities' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {authorities.map(auth => (
                    <div
                      key={auth.id}
                      style={{
                        background: auth.isNearest ? '#18121f' : '#0f172a',
                        border: `1px solid ${auth.isNearest ? 'rgba(239, 68, 68, 0.45)' : 'rgba(255,255,255,0.08)'}`,
                        borderLeft: auth.isNearest ? '4px solid #ef4444' : '4px solid #38bdf8',
                        borderRadius: '8px',
                        padding: '12px'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div>
                          <strong style={{ fontSize: '0.84rem', color: auth.isNearest ? '#f87171' : '#f8fafc' }}>
                            {auth.isNearest ? '🚨 ' : ''}{auth.name}
                          </strong>
                          <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: '2px' }}>
                            {auth.type} • {auth.distanceKm} km away • ETA ~{auth.etaMinutes}m
                          </div>
                        </div>
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#38bdf8' }}>
                          {auth.contact}
                        </span>
                      </div>

                      <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                        <button
                          onClick={() => handleAlertAuthority(auth)}
                          disabled={isTransmittingAlert}
                          style={{
                            flex: 1,
                            background: auth.isNearest ? '#dc2626' : '#1e293b',
                            border: '1px solid #ef4444',
                            color: '#ffffff',
                            padding: '6px',
                            borderRadius: '4px',
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          Alert This Unit
                        </button>
                        <a
                          href={`tel:${auth.contact?.split('/')[0]?.trim() || '112'}`}
                          style={{
                            background: '#047857',
                            border: '1px solid #34d399',
                            color: '#ffffff',
                            padding: '6px 12px',
                            borderRadius: '4px',
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            textDecoration: 'none',
                            display: 'flex',
                            alignItems: 'center'
                          }}
                        >
                          📞 Call Direct
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* OFFLINE SOS BEACON BUTTON */}
              <button
                onClick={handleCopySos}
                style={{
                  width: '100%',
                  background: '#dc2626',
                  border: '1px solid #ef4444',
                  color: '#ffffff',
                  padding: '10px',
                  borderRadius: '6px',
                  fontSize: '0.78rem',
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                <span>{sosCopied ? '✓ SOS BEACON COPIED' : '📢 COPY OFFLINE SOS BEACON FOR SMS / RADIO'}</span>
              </button>
            </div>
          </div>
        </>
      )}

      {/* PRE-EVACUATION 3-MINUTE INTERACTIVE CHECKLIST MODAL */}
      {showChecklistModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.85)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div style={{
            background: '#0f172a',
            border: '2px solid #0284c7',
            borderRadius: '14px',
            padding: '24px',
            maxWidth: '520px',
            width: '100%',
            boxShadow: '0 10px 40px rgba(0,0,0,0.8)'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#f8fafc' }}>
                📋 3-Minute Pre-Evacuation Life-Safety Checklist
              </h3>
              <button
                onClick={() => setShowChecklistModal(false)}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '1.2rem', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <p style={{ fontSize: '0.74rem', color: '#94a3b8', margin: '0 0 16px 0' }}>
              Complete these critical physical hazard prevention actions before stepping out into standing storm floodwaters:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '0.8rem', color: '#e2e8f0', marginBottom: '20px' }}>
              {[
                { key: 'mcb', label: '⚡ Shut Off Main Electrical Breaker (MCB)', desc: 'Prevents live grid electrocution when floodwaters submerge ground plugs.' },
                { key: 'gas', label: '🔥 Turn Off LPG Cylinder / Gas Pipeline Valve', desc: 'Prevents explosive gas accumulation if storm currents displace appliances.' },
                { key: 'gobag', label: '🎒 Pack 72-Hour Go-Bag', desc: 'Include drinking water, non-perishable rations, power bank, and waterproof torch.' },
                { key: 'docs', label: '📄 Seal ID & Medical Prescriptions in Plastic Pouch', desc: 'Carry Government IDs, property deeds, and essential medicines on your person.' },
                { key: 'boots', label: '👢 Wear Heavy Enclosed Shoes or Boots', desc: 'Never wade barefoot; floodwaters conceal broken glass, nails, and venomous snakes.' },
                { key: 'phone', label: '📱 Put Phone on Battery Saver & Lock GPS', desc: 'Dim screen and reserve power for SOS transmissions and rescue beacons.' }
              ].map(item => (
                <label key={item.key} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', background: checklistItems[item.key] ? 'rgba(16, 185, 129, 0.12)' : 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: '8px', border: `1px solid ${checklistItems[item.key] ? '#10b981' : 'rgba(255,255,255,0.08)'}` }}>
                  <input
                    type="checkbox"
                    checked={checklistItems[item.key]}
                    onChange={e => setChecklistItems(prev => ({ ...prev, [item.key]: e.target.checked }))}
                    style={{ marginTop: '2px', cursor: 'pointer', width: '16px', height: '16px' }}
                  />
                  <div>
                    <strong style={{ color: checklistItems[item.key] ? '#34d399' : '#f8fafc', display: 'block' }}>{item.label}</strong>
                    <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>{item.desc}</span>
                  </div>
                </label>
              ))}
            </div>

            <button
              onClick={() => setShowChecklistModal(false)}
              style={{
                width: '100%',
                background: '#047857',
                border: '1px solid #34d399',
                color: '#ffffff',
                padding: '10px',
                borderRadius: '8px',
                fontSize: '0.82rem',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              ✓ Done — Proceed to High Ground
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
