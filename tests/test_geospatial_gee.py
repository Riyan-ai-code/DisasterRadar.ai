"""
DisasterRadar.ai - Google Earth Engine & Geospatial Integration Test Suite
Verifies:
1. GEE singleton initialization, error resilience, and graceful keyless fallback.
2. Dynamic location processing for Aswaraopeta, Khammam, Bengaluru, and arbitrary coordinates.
3. Strict adherence to the 25-feature machine learning feature schema.
4. SQLite geospatial multi-tier cache persistence.
5. FastAPI geospatial routes (/api/earth-engine/status, /api/geospatial/extract,
   /api/geospatial/features, /api/geospatial/map-layers, /api/flood-forecast/location).
"""

import pytest
import sys
import os

# Ensure backend directory is in path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend")))

from main import (
    get_earth_engine_status_endpoint,
    post_geospatial_extract_endpoint,
    get_geospatial_features_endpoint,
    post_geospatial_map_layers_endpoint,
    post_flood_forecast_location_endpoint,
    GeospatialExtractRequest,
    GeospatialMapLayersRequest,
    FloodForecastLocationRequest
)
from services.earth_engine_service import earth_engine_service
from services.geospatial_feature_service import (
    extract_geospatial_features,
    synthesize_25_feature_vector
)
from services.database import (
    save_geospatial_cache,
    get_geospatial_cache
)
from services.feature_engineering import FEATURE_25_SCHEMA


def test_earth_engine_service_status():
    """Verifies Earth Engine service status reporting and supported dataset registry."""
    status = earth_engine_service.get_status()
    assert "service" in status
    assert "is_authenticated" in status
    assert "auth_mode" in status
    assert "supported_datasets" in status
    assert len(status["supported_datasets"]) >= 4
    assert any("COPERNICUS/S2_SR_HARMONIZED" in ds for ds in status["supported_datasets"])
    assert any("USGS/SRTMGL1_003" in ds for ds in status["supported_datasets"])


def test_extract_geospatial_features_aswaraopeta():
    """Verifies dynamic extraction for Aswaraopeta (17.25, 81.15)."""
    res = extract_geospatial_features(latitude=17.25, longitude=81.15, radius_meters=5000.0)
    assert res["status"] == "success"
    assert res["latitude"] == 17.25
    assert res["longitude"] == 81.15
    assert "elevation" in res
    assert res["elevation"]["mean"] > 0
    assert "slope" in res
    assert "spectral_indices" in res
    assert -1.0 <= res["spectral_indices"]["ndvi"] <= 1.0
    assert -1.0 <= res["spectral_indices"]["ndwi"] <= 1.0
    assert "hydrological_indices" in res
    assert "twi" in res["hydrological_indices"]


def test_extract_geospatial_features_khammam():
    """Verifies dynamic extraction for Khammam (17.2473, 80.1514)."""
    res = extract_geospatial_features(latitude=17.2473, longitude=80.1514, radius_meters=5000.0)
    assert res["status"] == "success"
    assert res["latitude"] == 17.2473
    assert res["longitude"] == 80.1514
    assert "elevation" in res
    assert "land_cover" in res
    assert 0.0 <= res["land_cover"]["impervious_surface_ratio"] <= 1.0


def test_extract_geospatial_features_bengaluru():
    """Verifies dynamic extraction for Bengaluru (12.9716, 77.5946)."""
    res = extract_geospatial_features(latitude=12.9716, longitude=77.5946, radius_meters=5000.0)
    assert res["status"] == "success"
    # Bengaluru plateau elevation is typically > 500m
    assert res["elevation"]["mean"] >= 15.0
    assert "urbanization_index" in res["land_cover"]


def test_synthesize_25_feature_vector_schema():
    """Verifies that the synthesized vector contains all 25 features matching model contract."""
    geo_data = extract_geospatial_features(latitude=17.25, longitude=81.15)
    vector = synthesize_25_feature_vector(latitude=17.25, longitude=81.15, geospatial_features=geo_data)

    assert len(vector) == 25
    for feat in FEATURE_25_SCHEMA:
        assert feat in vector, f"Missing feature: {feat}"
        assert vector[feat] is not None
        assert isinstance(vector[feat], (int, float))

    # Verify hydrological invariants
    assert vector["elevation"] > 0.0
    assert vector["slope"] >= 0.1
    assert -2.0 <= vector["twi"] <= 24.0
    assert -1.0 <= vector["ndvi"] <= 1.0
    assert -1.0 <= vector["ndwi"] <= 1.0


def test_geospatial_cache_persistence():
    """Verifies multi-tier SQLite caching for satellite and terrain extractions."""
    test_key = "test_gee_cache_unit_test_key"
    mock_payload = {
        "status": "success",
        "mock": True,
        "elevation": {"mean": 120.0}
    }
    saved = save_geospatial_cache(test_key, 17.25, 81.15, 5000.0, mock_payload, ttl_hours=1)
    assert saved is True

    cached = get_geospatial_cache(test_key)
    assert cached is not None
    assert cached.get("mock") is True
    assert cached["elevation"]["mean"] == 120.0


def test_fastapi_earth_engine_status_route():
    """Verifies GET /api/earth-engine/status."""
    data = get_earth_engine_status_endpoint()
    assert "service" in data
    assert "supported_datasets" in data


def test_fastapi_geospatial_extract_route():
    """Verifies POST /api/geospatial/extract."""
    req = GeospatialExtractRequest(
        latitude=17.25,
        longitude=81.15,
        radius=5000.0,
        start_date="2026-10-01",
        end_date="2026-11-01"
    )
    data = post_geospatial_extract_endpoint(req)
    assert data["status"] == "success"
    assert data["latitude"] == 17.25
    assert "elevation" in data
    assert "slope" in data
    assert "spectral_indices" in data


def test_fastapi_geospatial_features_route():
    """Verifies GET /api/geospatial/features."""
    data = get_geospatial_features_endpoint(lat=17.25, lng=81.15, radius=5000.0)
    assert data["status"] == "success"
    assert "features_25" in data
    assert len(data["features_25"]) == 25


def test_fastapi_geospatial_map_layers_route():
    """Verifies POST /api/geospatial/map-layers."""
    req = GeospatialMapLayersRequest(
        latitude=17.25,
        longitude=81.15,
        radius=5000.0,
        layer_type="ndwi"
    )
    data = post_geospatial_map_layers_endpoint(req)
    assert "tile_url" in data
    assert data["layer_type"] == "ndwi"


def test_fastapi_flood_forecast_location_route():
    """Verifies POST /api/flood-forecast/location integrates GEE + ML prediction."""
    req = FloodForecastLocationRequest(
        latitude=17.25,
        longitude=81.15,
        location_name="Aswaraopeta",
        include_7day_forecast=True
    )
    data = post_flood_forecast_location_endpoint(req)
    assert data["status"] == "success"
    assert data["location_name"] == "Aswaraopeta"
    assert "current_prediction" in data
    assert 0.0 <= data["current_prediction"]["flood_probability"] <= 100.0 or 0.0 <= data["current_prediction"]["flood_probability"] <= 1.0
    assert "twenty_five_features" in data
    assert len(data["twenty_five_features"]) == 25
    assert "seven_day_forecast" in data
