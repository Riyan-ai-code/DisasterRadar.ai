import os
import sys
import pytest

backend_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "backend")
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

# pyrefly: ignore[missing-import]
from models.schemas import PredictionInput
# pyrefly: ignore[missing-import]
from services.timeseries_forecast import (
    get_2year_climatology_baseline,
    forecast_7day_inundation_trajectory,
    REGIONAL_CLIMATOLOGY_PROFILES
)
# pyrefly: ignore[missing-import]
from main import get_7day_climatology_forecast, get_7day_climatology_forecast_get

def test_2year_climatology_baseline_regional():
    """Verify 2-year climatology baseline computation for regional hubs."""
    # Test Mira-Bhayandar
    mb_baseline = get_2year_climatology_baseline(19.2952, 72.8544, "Mira-Bhayandar, Maharashtra")
    assert mb_baseline["sample_days"] == 730
    assert mb_baseline["annual_mean_rainfall_mm"] == 2450.0
    assert mb_baseline["p95_mm"] == 55.0
    assert mb_baseline["p99_mm"] == 135.0
    assert 6 in mb_baseline["monsoon_months"]

    # Test Bengaluru
    blr_baseline = get_2year_climatology_baseline(12.9716, 77.5946, "Bengaluru, Karnataka")
    assert blr_baseline["sample_days"] == 730
    assert blr_baseline["annual_mean_rainfall_mm"] == 980.0
    assert blr_baseline["p95_mm"] == 26.0

    # Test Generic location
    generic = get_2year_climatology_baseline(20.0, 80.0, "Central India Sector")
    assert generic["sample_days"] == 730
    assert generic["annual_mean_rainfall_mm"] > 0
    assert generic["daily_mean_mm"] > 0
    assert generic["p95_mm"] > generic["p75_mm"]

def test_7day_inundation_trajectory_contract():
    """Verify that 7-day trajectory delivers 7 complete forecasts with 4-zone mapping and conformal bounds."""
    params = PredictionInput(
        rainfall24h=75.0,
        rainfall72h=140.0,
        temperature=25.0,
        humidity=88.0,
        windSpeed=16.0,
        pressure=998.0,
        elevation=12.0,
        latitude=19.2952,
        longitude=72.8544,
        location="Mira-Bhayandar, Maharashtra",
        drainageCapacity=4.0
    )

    result = forecast_7day_inundation_trajectory(params)

    # 1. Root structure
    assert result["location"] == "Mira-Bhayandar, Maharashtra"
    assert result["climatology_baseline_2year"]["sample_days"] == 730
    assert "summary" in result
    assert "seven_day_forecast" in result
    assert "past_7days_observed" in result
    assert "today_observed" in result
    assert "combined_14day_timeline" in result

    forecast_days = result["seven_day_forecast"]
    assert len(forecast_days) == 7

    past_days = result["past_7days_observed"]
    assert len(past_days) == 7
    for i, pd in enumerate(past_days):
        assert pd["dayIndex"] == -7 + i
        assert pd["is_historical"] is True

    assert result["today_observed"]["dayIndex"] == 0
    assert len(result["combined_14day_timeline"]) == 15

    # 2. Check each day's schema, 4-zone tags, and conformal intervals
    valid_zones = {"Red Zone", "Yellow Zone", "Blue Zone", "Green Zone"}
    valid_badges = {"🔴 RED", "🟡 YELLOW", "🔵 BLUE", "🟢 GREEN"}
    valid_colors = {"#ef4444", "#eab308", "#0284c7", "#10b981"}

    for d in forecast_days:
        assert 1 <= d["dayIndex"] <= 7
        assert isinstance(d["dayName"], str) and len(d["dayName"]) > 0
        assert d["rainfall24hMm"] >= 0.0
        assert d["rainfall72hMm"] >= 0.0
        assert 0.0 <= d["floodProbability"] <= 100.0

        # 4-zone classification
        assert d["zoneName"] in valid_zones
        assert d["zoneBadge"] in valid_badges
        assert d["zoneColor"] in valid_colors

        # Conformal interval
        ci = d["conformalInterval"]
        if isinstance(ci, dict):
            assert ci["lower"] <= ci["upper"]
            assert 0.0 <= ci["lower"] <= 100.0
            assert 0.0 <= ci["upper"] <= 100.0
        elif isinstance(ci, (list, tuple)):
            assert len(ci) == 2
            assert ci[0] <= ci[1]
            assert 0.0 <= ci[0] <= 100.0
            assert 0.0 <= ci[1] <= 100.0

        # Physical inundation depth
        assert d["inundationDepthMeters"] >= 0.0
        assert "Tier" in d["depthTier"]

        # Anomaly ratio vs 2-year baseline
        assert d["historicalAnomalyRatio"] >= 0.0
        assert isinstance(d["historicalAnomalyLabel"], str)

    # 3. Summary validation
    summary = result["summary"]
    assert 1 <= summary["peak_day_index"] <= 7
    assert summary["peak_probability"] >= 0.0
    assert summary["total_7day_rainfall_mm"] >= 0.0
    assert summary["weekly_risk_status"] in ("CRITICAL", "ELEVATED", "STABLE")
    assert len(summary["weekly_narrative"]) > 20

def test_7day_monsoon_surge_scenario():
    """Verify that cloudburst/monsoon surge simulation triggers higher probabilities and red zone."""
    params = PredictionInput(
        rainfall24h=120.0,
        rainfall72h=220.0,
        temperature=23.0,
        humidity=95.0,
        elevation=8.0,
        latitude=19.2952,
        longitude=72.8544,
        location="Mira-Bhayandar, Maharashtra",
        drainageCapacity=3.0
    )

    surge_res = forecast_7day_inundation_trajectory(params, simulated_weather_scenario="monsoon_surge")
    summary = surge_res["summary"]

    assert summary["days_in_red_zone"] >= 1
    assert summary["weekly_risk_status"] in ("CRITICAL", "ELEVATED")
    assert any(d["zoneName"] == "Red Zone" for d in surge_res["seven_day_forecast"])

def test_fastapi_7day_climatology_routes():
    """Directly test FastAPI route handlers for GET and POST 7-day climatology."""
    # Test GET route
    get_res = get_7day_climatology_forecast_get(
        lat=26.5181,
        lng=92.1384,
        elevation=48.0,
        drainage_capacity=45.0,
        r24=22.0,
        r72=40.0,
        location="Kharupetia, Assam",
        scenario=None
    )
    assert get_res["location"] == "Kharupetia, Assam"
    assert len(get_res["seven_day_forecast"]) == 7
    assert get_res["climatology_baseline_2year"]["sample_days"] == 730

    # Test POST route
    payload = PredictionInput(
        location="Chennai Coastal Sector",
        latitude=13.0827,
        longitude=80.2707,
        elevation=6.0,
        drainageCapacity=4.5,
        rainfall24h=45.0,
        rainfall72h=90.0
    )
    post_res = get_7day_climatology_forecast(payload, scenario="monsoon_surge")
    assert post_res["location"] == "Chennai Coastal Sector"
    assert len(post_res["seven_day_forecast"]) == 7
