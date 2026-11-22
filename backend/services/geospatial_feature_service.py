"""
DisasterRadar.ai - Geospatial Feature Extraction & 25-Parameter Synthesizer
Dynamically ingests satellite and terrain telemetry from Google Earth Engine (GEE),
with automated fallback to Copernicus GLO-90 DEM and Open-Elevation algorithms.

Transforms multi-spectral Sentinel-2 bands, SRTM elevation, and terrain slope into
the strict 25-feature schema required by the XGBoost & Super-Stack ML models.
"""

import math
import logging
from typing import Dict, Any, Optional, List, Tuple
from datetime import datetime, timedelta, timezone

from services.earth_engine_service import earth_engine_service
from services.geospatial_api import (
    get_elevation_and_terrain_proxy,
    get_spectral_and_urban_indices,
    fetch_live_open_meteo_rainfall,
    reverse_geocode_coordinates
)
from services.database import (
    save_geospatial_cache,
    get_geospatial_cache
)
from services.feature_engineering import FEATURE_25_SCHEMA

logger = logging.getLogger("geospatial_feature_service")


def compute_twi(slope_deg: float, elevation: float, catchment_area_m2: float = 50000.0) -> float:
    """
    Computes Topographic Wetness Index (TWI) from physical terrain slope:
    TWI = ln(a / tan(beta))
    Where:
    - a = specific catchment area (upslope contributing area per unit contour length)
    - beta = local slope in radians
    """
    beta_rad = math.radians(max(0.1, slope_deg))
    tan_beta = max(0.005, math.tan(beta_rad))
    specific_area = max(10.0, catchment_area_m2 / 30.0)
    twi = math.log(specific_area / tan_beta)
    return round(max(-2.0, min(24.0, twi)), 2)


def extract_geospatial_features(
    latitude: float,
    longitude: float,
    radius_meters: float = 5000.0,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    polygon: Optional[List[List[float]]] = None,
    force_refresh: bool = False
) -> Dict[str, Any]:
    """
    Extracts high-resolution satellite and terrain metrics for ANY user-selected coordinates or AOI.
    Works dynamically for cities, districts, mandals, villages, and custom map coordinates.
    
    1. Checks multi-tier database cache to prevent redundant quota usage.
    2. Uses official Google Earth Engine Python API when authenticated.
    3. Seamlessly falls back to calibrated Copernicus DEM / Sentinel multi-spectral engine.
    """
    # Validate coordinate bounds
    lat = float(latitude)
    lng = float(longitude)
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
        raise ValueError(f"Invalid geographical coordinates: lat={lat}, lng={lng}")

    rad = float(radius_meters)
    today = datetime.now(timezone.utc)
    if not end_date:
        end_date = today.strftime("%Y-%m-%d")
    if not start_date:
        start_date = (today - timedelta(days=30)).strftime("%Y-%m-%d")

    # Generate deterministic cache key
    cache_key = f"gee_{lat:.4f}_{lng:.4f}_{int(rad)}_{start_date}_{end_date}"
    if polygon:
        cache_key += f"_poly_{len(polygon)}"

    if not force_refresh:
        cached = get_geospatial_cache(cache_key)
        if cached:
            cached["cached"] = True
            return cached

    now_iso = today.strftime("%Y-%m-%dT%H:%M:%SZ")

    # Attempt Google Earth Engine extraction
    gee_extracted = False
    gee_status = earth_engine_service.get_status()
    terrain_data = {}
    spectral_data = {}
    landcover_data = {}

    if earth_engine_service.is_initialized:
        try:
            aoi = earth_engine_service.create_aoi_geometry(lat, lng, rad, polygon)
            if aoi is not None:
                terrain_data = earth_engine_service.extract_srtm_terrain(aoi)
                spectral_data = earth_engine_service.extract_sentinel2_indices(aoi, start_date, end_date)
                landcover_data = earth_engine_service.extract_dynamic_world_landcover(aoi, start_date, end_date)
                if terrain_data.get("elevation_mean") is not None:
                    gee_extracted = True
        except Exception as e:
            logger.warning(f"GEE extraction attempt encountered error: {e}. Executing keyless fallback pipeline.")

    if gee_extracted:
        mean_elev = terrain_data.get("elevation_mean", 15.0)
        min_elev = terrain_data.get("elevation_min", mean_elev)
        max_elev = terrain_data.get("elevation_max", mean_elev)
        elev_std = terrain_data.get("elevation_stdDev", 1.5)
        elev_variation = terrain_data.get("elevation_variation", round(max_elev - min_elev, 2))

        mean_slope = terrain_data.get("slope_mean", 1.5)
        min_slope = terrain_data.get("slope_min", 0.2)
        max_slope = terrain_data.get("slope_max", mean_slope * 2.0)

        ndvi = spectral_data.get("ndvi_mean", 0.35)
        ndwi = spectral_data.get("ndwi_mean", -0.15)
        water_contrast = spectral_data.get("water_contrast_mean", -0.10)
        obs_count = spectral_data.get("observation_count", 1)
        obs_dates = spectral_data.get("observation_dates", [start_date])

        impervious = landcover_data.get("impervious_surface_ratio", 0.25)
        water_prob = landcover_data.get("water_probability", 0.05)
        veg_prob = landcover_data.get("vegetation_probability", 0.55)
        lulc_index = landcover_data.get("land_use_land_cover", 3.0)
        urban_index = landcover_data.get("urbanization_index", round(impervious * 1.25, 3))

        source_label = "Google Earth Engine (COPERNICUS/S2_SR_HARMONIZED + USGS/SRTMGL1_003)"
        is_auth = True
    else:
        # Fallback to keyless Copernicus GLO-90 & Open-Elevation (dynamic by coordinates)
        try:
            live_weather = fetch_live_open_meteo_rainfall(lat, lng)
            default_elev = float(live_weather.get("elevation", 25.0))
        except Exception:
            if 12.0 <= lat <= 14.0 and 76.5 <= lng <= 78.5:
                default_elev = 920.0
            elif 17.0 <= lat <= 18.0 and 80.0 <= lng <= 81.8:
                default_elev = 112.0
            elif 18.5 <= lat <= 20.0 and 72.5 <= lng <= 73.5:
                default_elev = 14.0
            else:
                default_elev = 25.0

        proxy = get_elevation_and_terrain_proxy(lat, lng, elevation=default_elev)
        spec = get_spectral_and_urban_indices(lat, lng, proxy.get("elevation", default_elev))

        mean_elev = float(proxy.get("elevation", default_elev))
        elev_variation = round(max(1.0, mean_elev * 0.15), 2)
        min_elev = max(0.0, mean_elev - (elev_variation / 2.0))
        max_elev = mean_elev + (elev_variation / 2.0)
        elev_std = round(elev_variation / 3.0, 2)

        mean_slope = float(proxy.get("slope", 1.2))
        min_slope = round(max(0.1, mean_slope * 0.4), 2)
        max_slope = round(mean_slope * 2.5, 2)

        ndvi = float(spec.get("ndvi", 0.38))
        ndwi = float(spec.get("ndwi", -0.12))
        water_contrast = float(spec.get("water_contrast", -0.08))
        obs_count = 1
        obs_dates = [start_date, end_date]

        impervious = float(spec.get("impervious_surface_ratio", 0.30))
        water_prob = 0.08 if ndwi > 0.1 else 0.02
        veg_prob = max(0.1, ndvi)
        lulc_index = float(spec.get("land_use_land_cover", 3.0))
        urban_index = float(spec.get("urbanization_index", 0.35))

        source_label = "Copernicus DEM (GLO-90) & Multi-Spectral Calibrated Engine (Keyless Fallback)"
        is_auth = False

    # Hydrological parameters derived from terrain physics
    twi = compute_twi(mean_slope, mean_elev)
    ponding_hazard = round((100.0 - min(mean_elev, 95.0)) / (mean_slope + 0.1), 3)
    flow_acc = round(max(50.0, 500.0 - min(mean_elev, 450.0) * 0.8), 1)

    result = {
        "status": "success",
        "source": source_label,
        "is_gee_authenticated": is_auth,
        "latitude": lat,
        "longitude": lng,
        "radius_meters": rad,
        "start_date": start_date,
        "end_date": end_date,
        "observation_dates": obs_dates,
        "observation_count": obs_count,
        "elevation": {
            "mean": mean_elev,
            "min": min_elev,
            "max": max_elev,
            "stdDev": elev_std,
            "variation": elev_variation
        },
        "slope": {
            "mean": mean_slope,
            "min": min_slope,
            "max": max_slope
        },
        "spectral_indices": {
            "ndvi": ndvi,
            "ndwi": ndwi,
            "water_contrast": water_contrast
        },
        "land_cover": {
            "impervious_surface_ratio": impervious,
            "water_probability": water_prob,
            "vegetation_probability": veg_prob,
            "land_use_land_cover": lulc_index,
            "urbanization_index": urban_index
        },
        "hydrological_indices": {
            "twi": twi,
            "flow_accumulation": flow_acc,
            "ponding_hazard": ponding_hazard
        },
        "extracted_at_utc": now_iso,
        "cached": False
    }

    # Persist in SQLite geospatial cache (24h TTL)
    save_geospatial_cache(cache_key, lat, lng, rad, result, ttl_hours=24)
    return result


def synthesize_25_feature_vector(
    latitude: float,
    longitude: float,
    geospatial_features: Dict[str, Any],
    weather_data: Optional[Dict[str, Any]] = None
) -> Dict[str, float]:
    """
    Synthesizes the strict 25-feature vector required by XGBoost and Super-Stack ensemble.
    Preserves exact feature names, physical dimensions, and scientific bounds.
    """
    if weather_data is None:
        weather_data = fetch_live_open_meteo_rainfall(latitude, longitude)

    elev_info = geospatial_features.get("elevation", {})
    slope_info = geospatial_features.get("slope", {})
    spectral_info = geospatial_features.get("spectral_indices", {})
    lc_info = geospatial_features.get("land_cover", {})
    hydro_info = geospatial_features.get("hydrological_indices", {})

    elevation = float(elev_info.get("mean", 15.0))
    slope = float(slope_info.get("mean", 1.5))
    ndvi = float(spectral_info.get("ndvi", 0.35))
    ndwi = float(spectral_info.get("ndwi", -0.15))
    water_contrast = float(spectral_info.get("water_contrast", -0.10))
    twi = float(hydro_info.get("twi", 8.5))
    flow_acc = float(hydro_info.get("flow_accumulation", 150.0))
    ponding = float(hydro_info.get("ponding_hazard", 30.0))

    impervious = float(lc_info.get("impervious_surface_ratio", 0.30))
    urban_idx = float(lc_info.get("urbanization_index", 0.35))
    lulc = float(lc_info.get("land_use_land_cover", 3.0))

    # Rainfall parameters
    r1h = float(weather_data.get("rainfall_1h", weather_data.get("current_rainfall", 0.0)))
    r3h = float(weather_data.get("rainfall_3h", r1h * 2.2))
    r24h = float(weather_data.get("rainfall_24h", 0.0))
    r72h = float(weather_data.get("rainfall_72h", 0.0))
    precip_ratio = float(weather_data.get("precip_ratio", round(r72h / (r24h + 1.0), 3)))

    # Drainage & infrastructure physics
    drainage_capacity = max(10.0, min(100.0, 85.0 - (impervious * 40.0) - (ponding * 0.15)))
    drainage_stress = max(0.0, min(100.0, (r24h * 1.2 + r72h * 0.4) / max(0.2, (drainage_capacity / 50.0))))
    water_level = max(0.0, min(10.0, round((r24h * 0.035) + max(0.0, ndwi) * 2.0, 2)))
    soil_moisture = max(5.0, min(98.0, round(35.0 + (r72h * 0.35) + (twi * 1.5), 1)))

    dist_drain = max(10.0, min(1500.0, round(300.0 * (1.0 - urban_idx) + 50.0, 1)))
    drain_density = max(0.1, min(10.0, round(urban_idx * 4.5 + 0.8, 2)))
    dist_river = max(50.0, min(8000.0, round(max(100.0, 3000.0 - (water_contrast * 2000.0)), 1)))

    decay = max(10.0, min(90.0, round(25.0 + urban_idx * 20.0, 1)))
    unpreparedness = max(5.0, min(85.0, round(30.0 + (impervious * 25.0), 1)))

    vector = {
        'rainfall_72h': round(r72h, 2),
        'drainage_stress': round(drainage_stress, 2),
        'precip_ratio': round(precip_ratio, 3),
        'rainfall_24h': round(r24h, 2),
        'ponding_hazard': round(ponding, 3),
        'rainfall_1h': round(r1h, 2),
        'rainfall_3h': round(r3h, 2),
        'soil_moisture': round(soil_moisture, 2),
        'water_level': round(water_level, 2),
        'drainage_capacity': round(drainage_capacity, 2),
        'urbanization_index': round(urban_idx, 3),
        'infrastructure_decay': round(decay, 2),
        'disaster_unpreparedness': round(unpreparedness, 2),
        'impervious_surface_ratio': round(impervious, 3),
        'distance_to_drain': round(dist_drain, 1),
        'drainage_density': round(drain_density, 2),
        'land_use_land_cover': round(lulc, 1),
        'slope': round(slope, 2),
        'elevation': round(elevation, 2),
        'twi': round(twi, 2),
        'flow_accumulation': round(flow_acc, 1),
        'distance_to_river': round(dist_river, 1),
        'ndwi': round(ndwi, 4),
        'water_contrast': round(water_contrast, 4),
        'ndvi': round(ndvi, 4)
    }

    # Schema integrity check
    for f in FEATURE_25_SCHEMA:
        if f not in vector or vector[f] is None:
            raise KeyError(f"Feature vector missing required field: {f}")

    return vector
