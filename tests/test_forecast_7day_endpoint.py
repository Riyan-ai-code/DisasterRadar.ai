import pytest
import sys
import os

# Add backend directory to path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend")))

from main import post_seven_day_forecast, Forecast7DayRequest
from services.database import get_forecast_history_records

def test_post_forecast_7day_endpoint_schema():
    """Verifies POST /api/forecast/7-day handler satisfies Section 7 specification schema."""
    req = Forecast7DayRequest(
        location_id="LOC_001",
        latitude=12.9716,
        longitude=77.5946,
        forecast_days=7
    )
    
    data = post_seven_day_forecast(req)
    assert "location_id" in data
    assert "forecast_generated_at" in data
    assert data.get("forecast_horizon") == 7
    assert "daily_forecasts" in data
    assert len(data["daily_forecasts"]) == 7
    
    # Check Day 1 schema
    day1 = data["daily_forecasts"][0]
    assert day1["forecast_day"] == 1
    assert "forecast_date" in day1
    assert "flood_probability" in day1
    assert 0.0 <= day1["flood_probability"] <= 1.0
    assert "risk_level" in day1
    assert "severity" in day1
    assert "predicted_rainfall" in day1
    assert "model_version" in day1
    
    # Check 25 parameters decomposition
    assert "twenty_five_parameters" in day1
    params25 = day1["twenty_five_parameters"]
    assert "static_parameters" in params25
    assert len(params25["static_parameters"]) == 12
    assert "dynamic_forecasted_parameters" in params25
    assert len(params25["dynamic_forecasted_parameters"]) == 10
    assert "historical_dynamic_parameters" in params25
    assert len(params25["historical_dynamic_parameters"]) == 3

def test_database_persistence_and_ledger():
    """Verifies database audit persistence for forecast history."""
    req = Forecast7DayRequest(
        location_id="LOC_TEST_AUDIT",
        latitude=12.9716,
        longitude=77.5946,
        forecast_days=7
    )
    
    data = post_seven_day_forecast(req)
    assert data["forecast_horizon"] == 7
    
    records = get_forecast_history_records(limit=10)
    assert isinstance(records, list)
    assert len(records) > 0

