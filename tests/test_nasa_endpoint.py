import pytest
import sys
import os

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend")))

from main import get_nasa_telemetry_endpoint, get_nasa_gpm_precipitation_endpoint
from config import settings

def test_nasa_telemetry_endpoint():
    """Verify NASA telemetry endpoint returns valid NASA schema, coordinates, and provenance."""
    res = get_nasa_telemetry_endpoint(lat=12.9716, lng=77.5946)
    assert res["status"] == "SUCCESS"
    assert "coordinates" in res
    assert res["coordinates"]["latitude"] == 12.9716
    assert res["coordinates"]["longitude"] == 77.5946
    
    assert "summary" in res
    assert "latest_precipitation_24h_mm" in res["summary"]
    assert "antecedent_precipitation_72h_mm" in res["summary"]
    assert "root_zone_soil_saturation_pct" in res["summary"]
    
    assert "daily_observations" in res
    assert len(res["daily_observations"]) > 0
    
    assert "data_provenance" in res
    prov = res["data_provenance"]
    assert "api_endpoint" in prov
    assert "dataset_portal_url" in prov
    assert "mission" in prov

def test_nasa_gpm_precipitation_endpoint():
    """Verify direct GPM precipitation endpoint."""
    res = get_nasa_gpm_precipitation_endpoint(lat=19.2952, lng=72.8544)
    assert res["status"] == "SUCCESS"
    assert "precipitation_24h_mm" in res
    assert "precipitation_72h_mm" in res
    assert "root_zone_saturation_pct" in res
    assert res["dataset_portal_url"] == settings.NASA_GPM_DATASET_URL

def test_nasa_environment_variables_configured():
    """Verify that all environment variables requested by user are present and configured in settings."""
    assert hasattr(settings, "OPEN_METEO_FORECAST_URL")
    assert hasattr(settings, "OPEN_METEO_ARCHIVE_URL")
    assert hasattr(settings, "NASA_GPM_DATASET_URL")
    assert hasattr(settings, "GEE_DATASET_CATALOG_URL")
    assert hasattr(settings, "COPERNICUS_EMS_URL")
    assert hasattr(settings, "NASA_API_KEY")
    assert hasattr(settings, "NASA_POWER_BASE_URL")

