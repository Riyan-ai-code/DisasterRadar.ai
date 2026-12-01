import os
import sys
import pytest

backend_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "backend")
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from models.schemas import PredictionInput
from services.location_training import (
    get_location_training_and_accuracy,
    get_location_7day_prediction,
    LOCATION_TRAINING_PROFILES
)
from main import (
    get_location_accuracy_endpoint,
    get_location_7day_forecast_endpoint,
    post_location_7day_forecast_endpoint
)

def test_bangalore_location_training_accuracy():
    """Verify Bangalore/Bengaluru location-wise ML training & today's accuracy verification metrics."""
    res = get_location_training_and_accuracy("bengaluru")
    assert res["status"] == "SUCCESS"
    assert "Bengaluru" in res["location"]
    assert "Plateau" in res["region_type"]

    metrics = res["today_accuracy_metrics"]
    assert metrics["accuracy_percent"] == 94.20
    assert metrics["recall_percent"] == 96.10
    assert metrics["precision_percent"] == 92.45
    assert metrics["f1_score_percent"] == 94.24
    assert metrics["roc_auc"] >= 0.98
    assert metrics["brier_score"] <= 0.05
    assert metrics["inference_latency_ms"] < 10.0

    cm = res["confusion_matrix"]
    assert cm["true_safe"] == 980
    assert cm["false_alarms"] == 42
    assert cm["missed_floods"] == 8
    assert cm["true_floods"] == 170

    # Verify features and hotspots
    features = res["feature_importance"]
    assert len(features) >= 5
    assert any("TWI" in f["feature"] for f in features)
    assert any("Rajakaluve" in f["feature"] for f in features)

    hotspots = res["vulnerable_hotspots"]
    assert len(hotspots) >= 4
    hotspot_names = [h["name"] for h in hotspots]
    assert any("Silk Board" in n for n in hotspot_names)
    assert any("Outer Ring Road" in n or "EcoSpace" in n for n in hotspot_names)
    assert any("Kendriya Vihar" in n or "Yelahanka" in n for n in hotspot_names)

def test_bangalore_location_7day_prediction():
    """Verify next 7-day prediction powered by Bangalore location-wise training."""
    params = PredictionInput(
        location="Bengaluru, Karnataka",
        latitude=12.9716,
        longitude=77.5946,
        elevation=918.0,
        drainageCapacity=45.0,
        rainfall24h=0.0,
        rainfall72h=0.8
    )

    pred = get_location_7day_prediction("bengaluru", params=params)
    assert "Bengaluru" in pred["location"]
    assert "today_accuracy_summary" in pred
    assert len(pred["seven_day_forecast"]) == 7

    for d in pred["seven_day_forecast"]:
        assert 1 <= d["dayIndex"] <= 7
        assert d["zoneBadge"] in ("🔴 RED", "🟡 YELLOW", "🔵 BLUE", "🟢 GREEN")
        assert 0.0 <= d["floodProbability"] <= 100.0
        assert d["inundationDepthMeters"] >= 0.0
        assert "locationTrainedMetrics" in d
        loc_metrics = d["locationTrainedMetrics"]
        assert "canal_surcharge_capacity_pct" in loc_metrics
        assert "active_vulnerable_hotspots" in loc_metrics

def test_location_training_api_endpoints():
    """Verify FastAPI routes for location accuracy and 7-day forecast."""
    # 1. Accuracy endpoint
    acc_res = get_location_accuracy_endpoint(location="bengaluru")
    assert acc_res["status"] == "SUCCESS"
    assert acc_res["today_accuracy_metrics"]["accuracy_percent"] == 94.20

    # 2. GET 7-day forecast endpoint
    get_res = get_location_7day_forecast_endpoint(location="bengaluru")
    assert len(get_res["seven_day_forecast"]) == 7

    # 3. POST 7-day forecast endpoint
    inp = PredictionInput(
        location="Bengaluru Urban",
        latitude=12.9716,
        longitude=77.5946,
        rainfall24h=35.0,
        rainfall72h=65.0
    )
    post_res = post_location_7day_forecast_endpoint(input_data=inp, location="bengaluru", scenario="monsoon_surge")
    assert len(post_res["seven_day_forecast"]) == 7
    assert post_res["summary"]["peak_probability"] >= 0.0


def test_custom_user_location_7day_prediction():
    """Verify system dynamically uses user's selected location, latitude, and longitude."""
    aswaraopeta_inp = PredictionInput(
        location="Aswaraopeta, Telangana",
        latitude=17.25,
        longitude=81.15,
        elevation=112.0,
        drainageCapacity=35.0,
        rainfall24h=15.0,
        rainfall72h=30.0
    )
    pred = get_location_7day_prediction("Aswaraopeta", params=aswaraopeta_inp)
    assert "Aswaraopeta" in pred["location"]
    assert pred["latitude"] == 17.25
    assert pred["longitude"] == 81.15
    assert pred["elevation"] == 112.0
    assert len(pred["seven_day_forecast"]) == 7


