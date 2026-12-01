from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any

class PredictionInput(BaseModel):
    rainfall24h: Optional[float] = Field(0.0, description="Rainfall in the last 24 hours in mm")
    rainfall72h: Optional[float] = Field(0.0, description="Cumulative rainfall in the last 72 hours in mm")
    temperature: Optional[float] = Field(25.0, description="Temperature in Celsius")
    humidity: Optional[float] = Field(60.0, description="Relative humidity in percentage")
    windSpeed: Optional[float] = Field(10.0, description="Wind speed in km/h")
    pressure: Optional[float] = Field(1013.0, description="Atmospheric pressure in hPa")
    elevation: Optional[float] = Field(15.0, description="Elevation above sea level in meters")
    latitude: Optional[float] = Field(12.97, description="Latitude coordinate")
    longitude: Optional[float] = Field(77.59, description="Longitude coordinate")
    location: Optional[str] = Field("Selected Location", description="Location name")
    slope: Optional[float] = Field(None, description="Terrain slope in degrees")
    twi: Optional[float] = Field(None, description="Topographic wetness index")
    ndwi: Optional[float] = Field(None, description="Normalized Difference Water Index")
    ndvi: Optional[float] = Field(None, description="Normalized Difference Vegetation Index")
    drainageCapacity: Optional[float] = Field(None, description="Drainage capacity score (1-10)")
    drainage_capacity: Optional[float] = Field(None, description="Drainage capacity score (1-10)")
    urbanizationIndex: Optional[float] = Field(None, description="Urbanization index score (1-10)")
    urbanization_index: Optional[float] = Field(None, description="Urbanization index score (1-10)")
    infrastructureDecay: Optional[float] = Field(None, description="Infrastructure decay score (1-10)")
    infrastructure_decay: Optional[float] = Field(None, description="Infrastructure decay score (1-10)")
    disasterUnpreparedness: Optional[float] = Field(None, description="Disaster unpreparedness score (1-10)")
    disaster_unpreparedness: Optional[float] = Field(None, description="Disaster unpreparedness score (1-10)")
    currentRainfall: Optional[float] = Field(None, description="Active instantaneous rainfall rate in mm/h")
    current_rainfall: Optional[float] = Field(None, description="Active instantaneous rainfall rate in mm/h")
    isRaining: Optional[bool] = Field(None, description="Active precipitation occurring at location")
    is_raining: Optional[bool] = Field(None, description="Active precipitation occurring at location")
    upstreamAreaKm2: Optional[float] = Field(None, description="Upstream catchment basin area in sq km")
    upstream_area_km2: Optional[float] = Field(None, description="Upstream catchment basin area in sq km")
    rainfall1h: Optional[float] = Field(None, description="1-hour flash rainfall burst in mm")
    rainfall_1h: Optional[float] = Field(None, description="1-hour flash rainfall burst in mm")
    rainfall3h: Optional[float] = Field(None, description="3-hour intensive rainfall in mm")
    rainfall_3h: Optional[float] = Field(None, description="3-hour intensive rainfall in mm")
    soilMoisture: Optional[float] = Field(None, description="Volumetric soil saturation [0.02-0.98] m3/m3")
    soil_moisture: Optional[float] = Field(None, description="Volumetric soil saturation [0.02-0.98] m3/m3")
    waterLevel: Optional[float] = Field(None, description="Surface water gauge stage in meters")
    water_level: Optional[float] = Field(None, description="Surface water gauge stage in meters")
    imperviousSurfaceRatio: Optional[float] = Field(None, description="Impervious surface fraction [0.01-0.99]")
    impervious_surface_ratio: Optional[float] = Field(None, description="Impervious surface fraction [0.01-0.99]")
    distanceToDrain: Optional[float] = Field(None, description="Overland distance to stormwater drain in meters")
    distance_to_drain: Optional[float] = Field(None, description="Overland distance to stormwater drain in meters")
    drainageDensity: Optional[float] = Field(None, description="Drainage network density in km/km2")
    drainage_density: Optional[float] = Field(None, description="Drainage network density in km/km2")
    landUseLandCover: Optional[float] = Field(None, description="LULC classification code [1-5]")
    land_use_land_cover: Optional[float] = Field(None, description="LULC classification code [1-5]")
    flowAccumulation: Optional[float] = Field(None, description="Upstream catchment flow accumulation in km2")
    flow_accumulation: Optional[float] = Field(None, description="Upstream catchment flow accumulation in km2")
    distanceToRiver: Optional[float] = Field(None, description="Distance to nearest river channel in meters")
    distance_to_river: Optional[float] = Field(None, description="Distance to nearest river channel in meters")
    drainageStress: Optional[float] = Field(None, description="Drainage stress overload ratio")
    drainage_stress: Optional[float] = Field(None, description="Drainage stress overload ratio")
    pondingHazard: Optional[float] = Field(None, description="Depression storage ponding hazard [0-100]")
    ponding_hazard: Optional[float] = Field(None, description="Depression storage ponding hazard [0-100]")
    precipRatio: Optional[float] = Field(None, description="Precipitation concentration ratio (24h/72h)")
    precip_ratio: Optional[float] = Field(None, description="Precipitation concentration ratio (24h/72h)")
    waterContrast: Optional[float] = Field(None, description="Sentinel-2 water spectral contrast (NDWI - NDVI)")
    water_contrast: Optional[float] = Field(None, description="Sentinel-2 water spectral contrast (NDWI - NDVI)")
    dataSource: Optional[str] = Field(None, description="Verified upstream telemetry provider")
    data_source: Optional[str] = Field(None, description="Verified upstream telemetry provider")
    retrievedAtUtc: Optional[str] = Field(None, description="Timestamp when upstream telemetry was retrieved")
    retrieved_at_utc: Optional[str] = Field(None, description="Timestamp when upstream telemetry was retrieved")
    observationTimestamp: Optional[str] = Field(None, description="Timestamp of the underlying observation")
    observation_timestamp: Optional[str] = Field(None, description="Timestamp of the underlying observation")
    dataQualityStatus: Optional[str] = Field(None, description="Validated | DELAYED | STALE | UNAVAILABLE")
    data_quality_status: Optional[str] = Field(None, description="Validated | DELAYED | STALE | UNAVAILABLE")
    featureLineage: Optional[Dict[str, str]] = Field(default_factory=dict, description="Observed or derived source lineage for model features")

class RiskFactor(BaseModel):
    name: str
    value: int
    color: str

class PredictionResponse(BaseModel):
    probability: float
    riskLevel: str
    riskClass: str
    recommendation: str
    location: str
    latitude: float
    longitude: float
    riskFactors: List[RiskFactor]
    timestamp: Optional[str] = Field(None, description="ISO timestamp of prediction generation")
    status: Optional[str] = Field("LIVE", description="Data status: LIVE | DELAYED | SIMULATED | UNAVAILABLE")
    telemetrySource: Optional[str] = Field("Open-Meteo Global NWP & Copernicus DEM", description="Telemetry data provider")
    inundationDepthMeters: Optional[float] = Field(0.0, description="Estimated physical water accumulation depth in meters")
    depthTier: Optional[str] = Field("Tier 0: Surface Runoff (< 5 cm)", description="Physical water depth classification")
    depthTierCode: Optional[str] = Field("TIER_0", description="Depth tier machine identifier: TIER_0 | TIER_1 | TIER_2 | TIER_3")
    flowVelocity: Optional[str] = Field("Stagnant Urban Ponding", description="Hydrological runoff velocity description")
    lifeSafetyDirective: Optional[str] = Field("SAFE: Conditions normal. Keep drains clear.", description="Physical depth-informed emergency action directive")
    missingMeasurements: Optional[List[str]] = Field(default_factory=list, description="List of unobserved/missing telemetry inputs")
    conformalInterval: Optional[Dict[str, Any]] = Field(None, description="Calibrated conformal prediction error bounds [lower, upper] at 95% confidence")
    counterfactualInterventions: Optional[List[Dict[str, Any]]] = Field(default_factory=list, description="Actionable minimal interventions to reduce flood risk to safe thresholds")
    features25: Optional[Dict[str, float]] = Field(None, description="Complete 25-parameter feature vector (FEATURE_25_SCHEMA) evaluated by the ML model")


class StationData(BaseModel):
    name: str
    lat: float
    lng: float
    risk: str
    level: str
    prob: float
    r24: float
    r72: float
    elev: float
    temp: float
    hum: float
    source: Optional[str] = Field("Open-Meteo Global NWP & Copernicus DEM", description="Origin of station telemetry")
    last_updated: Optional[str] = Field(None, description="Timestamp of telemetry acquisition")
    status: Optional[str] = Field("LIVE", description="Station operational status: LIVE | DELAYED | SIMULATED | UNAVAILABLE")
    missing_measurements: Optional[List[str]] = Field(default_factory=list, description="List of missing sensor parameters")
    inundationDepthMeters: Optional[float] = Field(0.0, description="Estimated surface water depth in meters")
    depthTier: Optional[str] = Field("Tier 0: Surface Runoff", description="Physical depth tier for this station")

class ConfusionMatrix(BaseModel):
    actualNoFlood_predictedNoFlood: int
    actualNoFlood_predictedFlood: int
    actualFlood_predictedNoFlood: int
    actualFlood_predictedFlood: int

class ModelMetrics(BaseModel):
    modelName: str
    accuracy: float
    precision: float
    recall: float
    f1Score: float
    rocAuc: float
    confusionMatrix: ConfusionMatrix

class RecentPrediction(BaseModel):
    time: str
    location: str
    probability: float
    riskLevel: str
    status: Optional[str] = Field("LIVE_AUDIT", description="LIVE_AUDIT or DEMO_AUDIT")
    depthTier: Optional[str] = Field(None, description="Physical depth tier")

class ModelPrediction(BaseModel):
    modelId: str
    modelName: str
    probability: float
    riskLevel: str
    riskClass: str
    recommendation: str

class PredictionCompareResponse(BaseModel):
    location: str
    latitude: float
    longitude: float
    predictions: List[ModelPrediction]
    agreement: str
    probabilityDelta: float

class ActiveAlertItem(BaseModel):
    id: str
    location: str
    latitude: float
    longitude: float
    probability: float
    riskLevel: str
    alertTier: str
    headline: str
    actionRequired: str
    rainfall24h: float
    rainfall72h: float
    waterDepthEstCm: float
    timestamp: str
    hazardType: str = Field("FLOOD", description="FLOOD, CYCLONE, or COMPOUND_CYCLONE_FLOOD")
    imdCategory: Optional[str] = None
    windSpeedKmh: Optional[float] = None
    centralPressureHpa: Optional[float] = None
    status: Optional[str] = "ACTIVE"
    deliveryStatus: Optional[str] = "DELIVERED"
    channels: Optional[List[str]] = Field(default_factory=lambda: ["SMS", "WhatsApp", "CAP"])
    citizenConfirms: Optional[int] = 0
    citizenAssistanceNeeded: Optional[int] = 0
    triggerFactors: Optional[List[dict]] = None

class CitizenAcknowledgeRequest(BaseModel):
    citizen_status: str = Field(..., description="SAFE | CONFIRMED_FLOOD_ON_GROUND | NEED_ASSISTANCE")
    comments: Optional[str] = None
    device_id: Optional[str] = None

class AlertsListResponse(BaseModel):
    totalActive: int
    threshold: float
    alerts: List[ActiveAlertItem]
    generatedAt: str

class CitizenReportCreate(BaseModel):
    location: str
    latitude: float
    longitude: float
    waterDepthCm: float = Field(..., ge=0, le=1000)
    severity: str = Field("MODERATE", description="LOW, MODERATE, HIGH, CRITICAL")
    description: str
    reporterName: Optional[str] = "Anonymous Citizen"
    photoUrl: Optional[str] = None

class CitizenReportResponse(BaseModel):
    id: int
    timestamp: str
    location: str
    latitude: float
    longitude: float
    waterDepthCm: float
    severity: str
    description: str
    reporterName: str
    photoUrl: Optional[str]
    status: str

class TelemetryIngestRequest(BaseModel):
    stationId: str
    stationName: str
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    rainfall24h: float
    rainfall72h: float
    elevation: Optional[float] = 15.0
    waterLevelMeters: float = 0.0
    temperature: Optional[float] = 26.0
    humidity: Optional[float] = 75.0
    status: Optional[str] = "ONLINE"

class TelemetryIngestResponse(BaseModel):
    status: str
    stationId: str
    recordedAt: str
    evaluatedRiskProbability: float
    evaluatedRiskLevel: str

class UserRegisterRequest(BaseModel):
    email: str
    password: str
    fullName: Optional[str] = "Citizen User"

class UserLoginRequest(BaseModel):
    email: str
    password: str

class UserResponse(BaseModel):
    id: int
    email: str
    fullName: str
    createdAt: str

class AuthTokenResponse(BaseModel):
    accessToken: str
    tokenType: str = "bearer"
    user: UserResponse

class AssistantChatRequest(BaseModel):
    prompt: str
    telemetry: Optional[dict] = None
    history: Optional[List[dict]] = None
    apiKey: Optional[str] = None

# ==============================================================================
# CYCLONE INTELLIGENCE & MULTI-HAZARD SCHEMAS (PHASE 1)
# ==============================================================================

class DataProvenance(BaseModel):
    sourceName: str = Field(..., description="Primary meteorological data source")
    bulletinAuthority: str = Field("IMD RSMC New Delhi / WMO / GDACS", description="Authoritative meteorological agency")
    fetchedAt: str = Field(..., description="ISO-8601 UTC timestamp when data was retrieved")
    sourceIssuedAt: str = Field(..., description="ISO-8601 UTC timestamp when upstream bulletin was issued")
    dataAgeMinutes: int = Field(0, description="Age of upstream data in minutes")
    freshnessStatus: str = Field("LIVE_CURRENT", description="LIVE_CURRENT, DELAYED_CACHED, or STALE_ARCHIVE")
    isOfficialForecast: bool = Field(True, description="True if track/intensity is from official meteorological agency")
    isSimulatedOrHistorical: bool = Field(False, description="True if replaying historical archive event")
    disclaimer: str = Field(
        "Official cyclone track and intensity parameters sourced from WMO/GDACS/IMD bulletins. "
        "Geospatial exposure and ML Rapid Intensification scores are decision-support estimates.",
        description="Mandatory transparency and safety disclaimer"
    )

class CycloneTrackPoint(BaseModel):
    pointType: str = Field(..., description="OBSERVED or OFFICIAL_FORECAST")
    forecastHour: int = Field(0, description="0 for observed points; +12, +24, +48, +72, etc. for forecast")
    timestampUtc: str
    latitude: float
    longitude: float
    windSpeedKmh: float
    windSpeedKt: float
    pressureHpa: Optional[float] = 1000.0
    imdCategory: str = Field(..., description="Official IMD classification code: LPA, D, DD, CS, SCS, VSCS, ESCS, SuCS")
    imdClassification: str = Field(..., description="Full official IMD classification label")
    uncertaintyRadiusKm: float = Field(0.0, description="Forecast cone radius in km (0 for observed)")

class CycloneIntensityTrend(BaseModel):
    windChange12hKt: float = 0.0
    windChange24hKt: float = 0.0
    pressureChange12hHpa: float = 0.0
    rapidIntensificationActive: bool = Field(False, description="True if 24h wind increase >= 30 knots (55 km/h)")
    riProbabilityPercent: float = Field(0.0, description="Experimental XGBoost-SHIPS Rapid Intensification probability (0-100%)")
    riRiskTier: str = Field("LOW", description="LOW, MODERATE, HIGH, EXTREME")
    topShapDrivers: List[dict] = Field(default_factory=list, description="SHAP feature attributions for intensity change")

class CycloneEventSummary(BaseModel):
    id: str
    stormName: str
    basin: str = Field("BOB", description="BOB (Bay of Bengal), ARB (Arabian Sea), or NIO")
    basinFullName: str = "Bay of Bengal"
    seasonYear: int
    status: str = Field(..., description="ACTIVE, DISSIPATED, or HISTORICAL_ARCHIVE")
    imdCategory: str
    imdClassification: str
    maxSustainedWindKmh: float
    maxSustainedWindKt: float
    minCentralPressureHpa: Optional[float] = 998.0
    movementSpeedKmh: Optional[float] = 12.0
    movementDirectionDeg: Optional[float] = 330.0
    movementDirectionCardinal: Optional[str] = "NNW"
    currentLatitude: float
    currentLongitude: float
    distanceToIndianCoastKm: float
    nearestCoastalReference: str
    landfallLocation: Optional[str] = None
    landfallTimeUtc: Optional[str] = None
    peakRainfall24hMm: Optional[float] = None
    peakRainfall72hMm: Optional[float] = None
    affectedStates: List[str] = Field(default_factory=list)
    impactSummary: Optional[str] = None
    sourceAuthority: str
    lastBulletinUtc: str

class CoastalStationWindTelemetry(BaseModel):
    stationName: str
    state: str
    basin: str
    latitude: float
    longitude: float
    windSpeedKmh: float
    windGustsKmh: float
    windDirectionDeg: float
    surfacePressureHpa: float
    rainfall24hMm: float
    imdWindStatus: str

class ActiveCyclonesResponse(BaseModel):
    basinStatus: str = Field(..., description="ACTIVE_CYCLONIC_DISTURBANCE or CALM_BASIN")
    basinHeadline: str
    activeCount: int
    activeCyclones: List[CycloneEventSummary]
    coastalStationsTelemetry: List[CoastalStationWindTelemetry]
    provenance: DataProvenance

class CycloneDetailResponse(BaseModel):
    event: CycloneEventSummary
    observedTrack: List[CycloneTrackPoint]
    currentPosition: CycloneTrackPoint
    forecastTrack: List[CycloneTrackPoint]
    uncertaintyConeGeoJSON: Optional[dict] = None
    intensityTrend: CycloneIntensityTrend
    provenance: DataProvenance

class CoastalDistrictExposure(BaseModel):
    districtId: str
    districtName: str
    state: str
    coastBasin: str
    latitude: float
    longitude: float
    elevationM: float
    populationLakhs: float
    minTrackDistanceKm: float
    closestApproachTimestampUtc: str
    estimatedPeakWindKmh: float
    estimatedRainfall24hMm: float
    estimatedRainfall72hMm: float
    surgeVulnerabilityIndex: float = Field(..., description="Relative coastal bathymetry/low-elevation surge exposure index (0-100)")
    exposureScore: float = Field(..., description="Composite geographical exposure score (0-100)")
    exposureTier: str = Field(..., description="EXPOSURE_CRITICAL, EXPOSURE_HIGH, EXPOSURE_MODERATE, EXPOSURE_LOW")
    recommendedAction: str
    isValidatedImpactPrediction: bool = Field(
        False,
        description="Explicit flag: False indicates geographical exposure estimate, not a hydrodynamic storm-surge simulation"
    )

class CoastalExposureResponse(BaseModel):
    cycloneId: str
    stormName: str
    imdCategory: str
    criticalDistrictsCount: int
    highExposureDistrictsCount: int
    totalExposedPopulationLakhs: float
    districts: List[CoastalDistrictExposure]
    methodologyDisclaimer: str
    provenance: DataProvenance

class CompoundFloodRiskRequest(BaseModel):
    cycloneId: str
    districtId: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    locationName: Optional[str] = None
    elevationM: Optional[float] = None
    overrideRainfall24hMm: Optional[float] = None
    overrideRainfall72hMm: Optional[float] = None

class CompoundFloodRiskResponse(BaseModel):
    cycloneId: str
    stormName: str
    imdCategory: str
    targetLocation: str
    state: str
    latitude: float
    longitude: float
    elevationM: float
    distanceToTrackKm: float
    cycloneWindExposureKmh: float
    cycloneInducedRainfall24hMm: float
    cycloneInducedRainfall72hMm: float
    floodModelProbability: float = Field(..., description="Probability (0-100%) from existing 15-feature XGBoost+RF Flood Ensemble")
    floodModelRiskLevel: str
    surgeExposureTier: str
    compoundRiskScore: float = Field(..., description="Combined Multi-Hazard Cyclone + Flood + Coastal Low-Elevation Risk (0-100%)")
    compoundRiskLevel: str = Field(..., description="CRITICAL_COMPOUND, HIGH_COMPOUND, MODERATE_COMPOUND, LOW_COMPOUND")
    floodRiskFactors: List[RiskFactor]
    compoundDrivers: List[dict]
    operationalRecommendation: str
    integrationArchitectureNote: str
    provenance: DataProvenance


# ==============================================================================
# PHASE 6: NLP SOS / DISTRESS INTELLIGENCE & NDMA/IMD SOP KNOWLEDGE RAG SCHEMAS
# ==============================================================================

class SosAnalyzeRequest(BaseModel):
    text: str = Field(..., description="Raw social media post, helpline transcript, or citizen SOS message")
    defaultLocation: Optional[str] = Field(None, description="Optional fallback location if none is mentioned in text")
    persistToQueue: bool = Field(True, description="Whether to add the analyzed SOS item to the live dispatch queue")


class SosNerEntities(BaseModel):
    extractedLocations: List[str]
    resolvedLatitude: float
    resolvedLongitude: float
    vulnerableGroups: List[str]
    strandedPeopleCount: int
    waterDepthMentions: List[str]
    estimatedWaterDepthCm: float
    hazardEntities: List[str]


class SosAnalysisResponse(BaseModel):
    id: Optional[str] = None
    rawText: str
    classification: str = Field(..., description="LIFE_THREATENING_SOS, URGENT_EVACUATION_REQUEST, INFRASTRUCTURE_HAZARD_REPORT, or INFORMATIONAL_STATUS_UPDATE")
    urgencyScore: float = Field(..., description="Automated urgency score (0-100)")
    triagePriority: str = Field(..., description="CRITICAL_P1, HIGH_P2, MODERATE_P3, or LOW_P4")
    dispatchSla: str
    recommendedRescueAsset: str
    nerEntities: SosNerEntities
    scoreBreakdown: List[dict]
    matchedOfficialSop: Optional[dict] = None
    analyzedAtUtc: str


class SopRagQueryRequest(BaseModel):
    query: str = Field(..., description="Natural language query or operational incident scenario")
    hazardFilter: Optional[str] = Field("ALL", description="ALL, FLOOD, CYCLONE, STORM_SURGE, ELECTRICAL_SAFETY")
    topK: int = Field(3, ge=1, le=8)
    telemetry: Optional[dict] = None


class SopDocumentChunk(BaseModel):
    docId: str
    manualTitle: str
    sectionRef: str
    authority: str
    hazardCategory: str
    similarityScore: float
    summary: str
    officialDirectives: List[str]


class SopRagQueryResponse(BaseModel):
    query: str
    retrievalEngine: str
    totalCorpusSize: int
    retrievedDocuments: List[SopDocumentChunk]
    synthesizedBriefing: str
    generatedAtUtc: str


# ==============================================================================
# PHASE 7: PRODUCTION MLOPS, DRIFT DETECTION & CONTINUOUS LEARNING SCHEMAS
# ==============================================================================

class DriftCheckRequest(BaseModel):
    simulateRegimeShift: bool = Field(
        False,
        description="If True, simulates an extreme cyclonic cloudburst distribution shift to test PSI/KS drift alerts"
    )


class RetrainTriggerRequest(BaseModel):
    triggerReason: Optional[str] = Field(
        "Operator-Initiated Continuous Learning & PSI Drift Calibration",
        description="Audit reason for triggering continuous retraining"
    )


class TimelineHorizonPoint(BaseModel):
    horizon_hours: int
    horizon_label: str
    forecast_timestamp: str
    probability: float
    risk_level: str
    inundation_depth_meters: float
    depth_tier: str
    flow_velocity: str
    life_safety_directive: str
    surge_inflow_active: bool
    simulated_rainfall_mm: float

class CatchmentHydrodynamics(BaseModel):
    upstream_area_km2: float
    catchment_length_km: float
    transit_time_hours: float
    peak_flow_m3s: float
    runoff_coefficient: float
    surge_tier: str
    surge_advisory: str

class TimelineForecastRequest(BaseModel):
    input_data: PredictionInput
    upstreamAreaKm2: Optional[float] = 15.0
    rainfallTrend: Optional[str] = "DECAYING"

class TimelineForecastResponse(BaseModel):
    location: str
    generated_at: str
    rainfall_trend: str
    peak_threat_horizon: str
    peak_probability: float
    peak_depth_meters: float
    catchment_hydrodynamics: CatchmentHydrodynamics
    forecast_timeline: List[TimelineHorizonPoint]


# ==============================================================================
# PHASE 8: GOOGLE EARTH ENGINE (GEE) & SATELLITE GEOSPATIAL SCHEMAS
# ==============================================================================

class GeospatialExtractRequest(BaseModel):
    latitude: float = Field(..., ge=-90.0, le=90.0, description="Latitude (-90 to 90)")
    longitude: float = Field(..., ge=-180.0, le=180.0, description="Longitude (-180 to 180)")
    radius: Optional[float] = Field(5000.0, ge=100.0, le=50000.0, description="AOI radius buffer in meters")
    start_date: Optional[str] = Field(None, description="Start date (YYYY-MM-DD)")
    end_date: Optional[str] = Field(None, description="End date (YYYY-MM-DD)")
    polygon: Optional[List[List[float]]] = Field(None, description="Optional custom GeoJSON polygon coordinates [[lon, lat], ...]")
    force_refresh: Optional[bool] = Field(False, description="Bypass cache and force fresh Earth Engine retrieval")


class GeospatialExtractResponse(BaseModel):
    status: str
    source: str
    is_gee_authenticated: bool
    latitude: float
    longitude: float
    radius_meters: float
    start_date: str
    end_date: str
    observation_dates: List[str]
    observation_count: int
    elevation: Dict[str, float]
    slope: Dict[str, float]
    spectral_indices: Dict[str, float]
    land_cover: Dict[str, float]
    hydrological_indices: Dict[str, float]
    extracted_at_utc: str
    cached: bool = False


class GeospatialMapLayersRequest(BaseModel):
    latitude: float = Field(..., ge=-90.0, le=90.0)
    longitude: float = Field(..., ge=-180.0, le=180.0)
    radius: Optional[float] = Field(5000.0, ge=100.0, le=50000.0)
    layer_type: Optional[str] = Field("ndwi", description="Layer type: ndwi, ndvi, elevation, slope, or true_color")


class GeospatialMapLayersResponse(BaseModel):
    status: str
    layer_type: str
    map_id: Optional[str] = None
    token: Optional[str] = None
    tile_url: str
    vis_params: Dict[str, Any]


class FloodForecastLocationRequest(BaseModel):
    latitude: float = Field(..., ge=-90.0, le=90.0)
    longitude: float = Field(..., ge=-180.0, le=180.0)
    location_name: Optional[str] = None
    radius: Optional[float] = 5000.0
    include_7day_forecast: Optional[bool] = True


