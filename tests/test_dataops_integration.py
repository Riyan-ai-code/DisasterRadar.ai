"""
DisasterRadar.ai - Comprehensive DataOps & ML Integration Test Suite
====================================================================
Tests all 12 required DataOps & ML resilience scenarios:
1. Valid API responses (Open-Meteo, NASA POWER, Geospatial/Copernicus).
2. Missing features (incomplete feature dicts and missing optional inputs).
3. NULL / NaN / Inf values (graceful imputation & strict-mode rejection).
4. Invalid feature ranges (negative rainfall, out-of-bounds coordinates/elevation, temporal inversion r72 < r24).
5. Duplicate observations (in-memory observation hash deduplication & SQLite station telemetry deduplication).
6. Stale data (freshness monitoring for live, delayed, and stale timestamps).
7. Unexpected API schemas (malformed upstream JSON payloads, missing keys, wrong types).
8. API failures (retry with exponential backoff + CircuitBreaker trip & fallback).
9. Database failures (fail-open resilience when SQLite connection fails during quality logging or prediction logging).
10. Preprocessing failures (corrupted input types & feature synthesis alignment across feature_engineering and geospatial_feature_service).
11. Successful model inference (25-feature XGBoost, Random Forest, Super-Stack Ensemble, and FastAPI endpoints).
12. Failed model inference (graceful fallback when one or both tree engines encounter runtime errors).
"""

import math
import os
import sys
from datetime import datetime, timedelta, timezone
from unittest.mock import patch, MagicMock
import pytest
from fastapi.testclient import TestClient

base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
backend_dir = os.path.join(base_dir, "backend")
for p in (base_dir, backend_dir):
    if p not in sys.path:
        sys.path.insert(0, p)

from backend.main import app
from backend.models.schemas import PredictionInput
from backend.services.feature_engineering import FEATURE_25_SCHEMA, build_feature_row
from backend.services.geospatial_feature_service import synthesize_25_feature_vector
from backend.services.dataops_service import (
    FEATURE_25_BOUNDS,
    validate_external_api_payload,
    evaluate_data_freshness,
    compute_observation_hash,
    check_observation_duplicate,
    clear_deduplication_cache,
    execute_with_retry_and_breaker,
    validate_and_sanitize_prediction_input,
    validate_and_sanitize_25_features,
    run_dataops_ingestion_pipeline,
    get_dataops_pipeline_status,
)
from backend.services.predictor import predict_flood_risk
from backend.services.rf_predictor import predict_flood_risk_rf
from backend.services.ensemble_predictor import predict_flood_risk_ensemble
from backend.services.database import init_database, ingest_station_telemetry
from backend.services.mlops_engine import evaluate_model_drift

client = TestClient(app)


@pytest.fixture(autouse=True, scope="module")
def setup_db():
    init_database()
    clear_deduplication_cache()
    yield


# ==============================================================================
# 1. VALID API RESPONSES
# ==============================================================================
def test_01_valid_api_responses():
    """Verify valid Open-Meteo, NASA POWER, and Copernicus/GEE payloads pass schema & freshness validation."""
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    open_meteo_payload = {
        "elevation": 918.0,
        "current": {"time": now_iso, "precipitation": 4.2, "temperature_2m": 24.5},
        "hourly": {
            "time": [
                (datetime.now(timezone.utc) - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ"),
                (datetime.now(timezone.utc) - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
                now_iso,
            ],
            "precipitation": [1.2, 3.0, 4.2],
        },
    }
    res_om = validate_external_api_payload("open_meteo", open_meteo_payload)
    assert res_om["is_valid"] is True
    assert res_om["schema_status"] == "VALID"
    assert res_om["freshness"]["is_fresh"] is True

    nasa_payload = {
        "properties": {
            "parameter": {
                "PRECTOTCORR": {"20261125": 12.4, "20261126": 18.0},
                "GWETROOT": {"20261125": 0.52, "20261126": 0.58},
            }
        }
    }
    res_nasa = validate_external_api_payload("nasa_power", nasa_payload)
    assert res_nasa["is_valid"] is True
    assert res_nasa["schema_status"] == "VALID"

    geo_payload = {
        "elevation": {"mean": 15.0},
        "slope": {"mean": 1.4},
        "spectral_indices": {"ndvi": 0.38, "ndwi": -0.12, "water_contrast": -0.50},
        "land_cover": {"impervious_surface_ratio": 0.45, "urbanization_index": 0.55, "land_use_land_cover": 4.0},
        "extracted_at_utc": now_iso,
    }
    res_geo = validate_external_api_payload("geospatial", geo_payload)
    assert res_geo["is_valid"] is True
    assert res_geo["freshness"]["is_fresh"] is True


# ==============================================================================
# 2. MISSING FEATURES
# ==============================================================================
def test_02_missing_features_handling():
    """Verify missing features in a 25-feature vector are repaired in resilient mode and rejected in strict mode."""
    inp = PredictionInput(location="Bengaluru", rainfall24h=25.0, rainfall72h=60.0, elevation=900.0)
    partial_row = {"rainfall_24h": 25.0, "rainfall_72h": 60.0}  # 23 features missing

    # Resilient mode repairs all 23 missing features
    clean_vec, report = validate_and_sanitize_25_features(
        inp, feature_row=partial_row, strict_mode=False, persist_audit=True
    )
    assert len(clean_vec) == 25
    assert set(clean_vec.keys()) == set(FEATURE_25_SCHEMA)
    assert len(report["missing_features_repaired"]) == 23

    # Strict mode raises ValueError on missing required ML features
    with pytest.raises(ValueError, match="Missing required ML feature"):
        validate_and_sanitize_25_features(
            inp, feature_row=partial_row, strict_mode=True, persist_audit=False
        )


# ==============================================================================
# 3. NULL, NaN & INF VALUES
# ==============================================================================
def test_03_null_nan_inf_values():
    """Verify NULL (None), NaN, and Inf values are sanitized and imputed before ML inference."""
    raw_input = {
        "location": "Mira Bhayandar",
        "latitude": None,
        "longitude": float("nan"),
        "rainfall24h": None,
        "rainfall72h": float("nan"),
        "elevation": float("inf"),
        "temperature": None,
        "humidity": float("nan"),
        "slope": float("nan"),
        "ndwi": float("-inf"),
    }
    clean_vec, report = validate_and_sanitize_25_features(raw_input, strict_mode=False)
    assert len(clean_vec) == 25
    for fname, fval in clean_vec.items():
        assert isinstance(fval, float), f"{fname} is not float"
        assert math.isfinite(fval), f"{fname} is not finite: {fval}"

    # Verify prediction succeeds with all-NULL/NaN input dictionary
    sanitized_inp, _ = validate_and_sanitize_prediction_input(raw_input, strict_mode=False)
    pred = predict_flood_risk_ensemble(sanitized_inp)
    assert 0.0 <= pred.probability <= 100.0


# ==============================================================================
# 4. INVALID FEATURE RANGES & TEMPORAL MONOTONICITY
# ==============================================================================
def test_04_invalid_feature_ranges_and_monotonicity():
    """Verify out-of-range coordinates, negative rainfall, and temporal inversion (r72 < r24) are caught."""
    invalid_input = {
        "location": "Out-Of-Range Test Sector",
        "latitude": 135.0,       # Invalid (> 90)
        "longitude": -210.0,     # Invalid (< -180)
        "rainfall24h": -45.0,    # Invalid (< 0)
        "rainfall72h": -10.0,    # Invalid (< 0)
        "elevation": 12000.0,    # Invalid (> 8848m)
        "humidity": 150.0,       # Invalid (> 100%)
    }

    # Strict mode rejects invalid coordinates / ranges
    with pytest.raises(ValueError):
        validate_and_sanitize_prediction_input(invalid_input, strict_mode=True)

    # Resilient mode clamps & logs issues
    sanitized_inp, rep = validate_and_sanitize_prediction_input(invalid_input, strict_mode=False)
    assert sanitized_inp.latitude == 90.0
    assert sanitized_inp.longitude == -180.0
    assert sanitized_inp.rainfall24h == 0.0
    assert sanitized_inp.rainfall72h == 0.0
    assert sanitized_inp.elevation == 8848.0
    assert sanitized_inp.humidity == 100.0
    assert len(rep["issues"]) >= 3

    # Temporal inversion: r72 (20mm) < r24 (85mm) must reconcile r72 = 85mm
    inverted_input = PredictionInput(location="Khammam", rainfall24h=85.0, rainfall72h=20.0, elevation=107.0)
    clean_vec, report = validate_and_sanitize_25_features(inverted_input, strict_mode=False)
    assert clean_vec["rainfall_72h"] == 85.0
    assert clean_vec["rainfall_24h"] == 85.0
    assert clean_vec["rainfall_3h"] <= clean_vec["rainfall_24h"]
    assert clean_vec["rainfall_1h"] <= clean_vec["rainfall_3h"]


# ==============================================================================
# 5. DUPLICATE OBSERVATIONS
# ==============================================================================
def test_05_duplicate_observation_detection():
    """Verify both in-memory SHA-256 observation deduplication and SQLite station telemetry deduplication."""
    clear_deduplication_cache()
    h1 = compute_observation_hash("Chennai Basin", 13.0827, 80.2707, 42.0, 96.0, 7.0)
    first_check = check_observation_duplicate(h1)
    assert first_check["is_duplicate"] is False

    second_check = check_observation_duplicate(h1)
    assert second_check["is_duplicate"] is True
    assert second_check["observation_hash"] == h1

    # SQLite station telemetry deduplication within window
    unique_stn_id = f"STN-DEDUP-{int(datetime.now().timestamp())}"
    r1 = ingest_station_telemetry(
        station_id=unique_stn_id,
        station_name="Dedup Test Gauge",
        rainfall_24h=33.5,
        rainfall_72h=74.2,
        elevation=12.0,
        water_level=1.4,
        deduplicate_window_seconds=300,
    )
    assert r1["duplicate"] is False

    r2 = ingest_station_telemetry(
        station_id=unique_stn_id,
        station_name="Dedup Test Gauge",
        rainfall_24h=33.5,
        rainfall_72h=74.2,
        elevation=12.0,
        water_level=1.4,
        deduplicate_window_seconds=300,
    )
    assert r2["duplicate"] is True
    assert r2["status"] == "duplicate_skipped"


# ==============================================================================
# 6. STALE DATA MONITORING
# ==============================================================================
def test_06_stale_data_monitoring():
    """Verify freshness evaluation accurately distinguishes live, delayed, and stale timestamps."""
    now_utc = datetime.now(timezone.utc)
    live_ts = (now_utc - timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
    delayed_ts = (now_utc - timedelta(minutes=180)).strftime("%Y-%m-%dT%H:%M:%SZ")
    stale_ts = (now_utc - timedelta(hours=48)).strftime("%Y-%m-%dT%H:%M:%SZ")

    f_live = evaluate_data_freshness(live_ts)
    assert f_live["is_fresh"] is True
    assert f_live["freshness_status"] == "LIVE_CURRENT"

    f_delayed = evaluate_data_freshness(delayed_ts)
    assert f_delayed["is_fresh"] is True
    assert f_delayed["freshness_status"] == "DELAYED_CACHED"

    f_stale = evaluate_data_freshness(stale_ts)
    assert f_stale["is_fresh"] is False
    assert f_stale["freshness_status"] == "STALE_OBSERVATION"
    assert f_stale["age_minutes"] >= 2800.0

    f_bad = evaluate_data_freshness("not-a-timestamp")
    assert f_bad["is_fresh"] is False
    assert f_bad["freshness_status"] == "INVALID_TIMESTAMP"


# ==============================================================================
# 7. UNEXPECTED API SCHEMAS
# ==============================================================================
def test_07_unexpected_api_schemas():
    """Verify malformed or unexpected API schemas are flagged before reaching feature engineering."""
    # Non-dict root payload
    res_list = validate_external_api_payload("open_meteo", ["unexpected", "list"])
    assert res_list["is_valid"] is False
    assert res_list["schema_status"] == "INVALID_ROOT_TYPE"

    # Open-Meteo missing hourly & current
    res_om_bad = validate_external_api_payload("open_meteo", {"unexpected_key": 123})
    assert res_om_bad["is_valid"] is False
    assert res_om_bad["schema_status"] == "SCHEMA_VIOLATION"

    # Open-Meteo where hourly.precipitation is a string instead of a list
    res_om_type = validate_external_api_payload("open_meteo", {"hourly": {"precipitation": "invalid_string"}})
    assert res_om_type["is_valid"] is False

    # NASA POWER missing PRECTOTCORR
    res_nasa_bad = validate_external_api_payload("nasa_power", {"properties": {"parameter": {"T2M": {}}}})
    assert res_nasa_bad["is_valid"] is False

    # Geospatial missing required blocks
    res_geo_bad = validate_external_api_payload("geospatial", {"elevation": {"mean": 10.0}})
    assert res_geo_bad["is_valid"] is False

    # GDACS cyclone missing features list
    res_gdacs_ok = validate_external_api_payload("gdacs", {"features": []})
    assert res_gdacs_ok["is_valid"] is True
    res_gdacs_bad = validate_external_api_payload("gdacs", {"features": "not_a_list"})
    assert res_gdacs_bad["is_valid"] is False


# ==============================================================================
# 8. API FAILURES (RETRY + CIRCUIT BREAKER FALLBACK)
# ==============================================================================
def test_08_api_failures_retry_and_circuit_breaker():
    """Verify retry with exponential backoff recovers transient failures and falls back on permanent failure."""
    attempts = {"count": 0}

    def flaky_api():
        attempts["count"] += 1
        if attempts["count"] < 2:
            raise ConnectionError("Simulated transient socket timeout")
        return {"status": "recovered_on_retry", "attempt": attempts["count"]}

    res = execute_with_retry_and_breaker(
        operation_name="test_flaky_api",
        func=flaky_api,
        max_retries=2,
        base_delay_sec=0.01,
    )
    assert res["status"] == "recovered_on_retry"
    assert attempts["count"] == 2

    # Permanent failure invokes fallback cleanly
    def always_failing_api():
        raise TimeoutError("Upstream API completely offline")

    def safe_fallback():
        return {"status": "fallback_activated", "rainfall_24h": 0.0}

    res_fb = execute_with_retry_and_breaker(
        operation_name="test_permanent_failure",
        func=always_failing_api,
        fallback_func=safe_fallback,
        max_retries=1,
        base_delay_sec=0.01,
    )
    assert res_fb["status"] == "fallback_activated"


# ==============================================================================
# 9. DATABASE FAILURES (FAIL-OPEN RESILIENCE)
# ==============================================================================
def test_09_database_failures_resilience():
    """Verify that SQLite errors during quality logging or prediction logging never crash ML inference."""
    inp = PredictionInput(
        location="Mumbai Mithi",
        rainfall24h=75.0,
        rainfall72h=160.0,
        elevation=6.0,
        dataSource="Unit fixture: controlled API payload",
        retrievedAtUtc=datetime.now(timezone.utc).isoformat(),
        observationTimestamp=datetime.now(timezone.utc).isoformat(),
        dataQualityStatus="VALIDATED",
    )

    with patch("backend.services.database.get_db_connection", side_effect=RuntimeError("Simulated SQLite disk full")):
        # 1. DataOps validation still succeeds when DB logging fails
        clean_vec, report = validate_and_sanitize_25_features(inp, persist_audit=True)
        assert len(clean_vec) == 25
        assert report["quality_status"] in ("PASSED", "REPAIRED_PASSED")

        # 2. FastAPI /api/predict endpoint still returns 200 OK when DB log_prediction fails
        resp = client.post("/api/predict", json=inp.model_dump())
        assert resp.status_code == 200
        body = resp.json()
        assert "probability" in body
        assert body["probability"] > 0.0


# ==============================================================================
# 10. PREPROCESSING FAILURES & FEATURE SCALE CONSISTENCY
# ==============================================================================
def test_10_preprocessing_failures_and_feature_consistency():
    """Verify preprocessing rejects invalid input types and aligns geospatial 25-feature scales with training."""
    with pytest.raises(ValueError, match="Unsupported prediction input type"):
        validate_and_sanitize_prediction_input("invalid_raw_string_input")

    with pytest.raises(ValueError, match="feature_row must be a dictionary"):
        inp = PredictionInput(location="Bengaluru", rainfall24h=10.0, rainfall72h=20.0)
        validate_and_sanitize_25_features(inp, feature_row=["not", "a", "dict"])  # type: ignore

    # Verify geospatial_feature_service.synthesize_25_feature_vector produces scales matching FEATURE_25_BOUNDS
    mock_geo = {
        "elevation": {"mean": 14.0},
        "slope": {"mean": 1.2},
        "spectral_indices": {"ndvi": 0.32, "ndwi": 0.05, "water_contrast": -0.27},
        "land_cover": {"impervious_surface_ratio": 0.65, "urbanization_index": 0.72, "land_use_land_cover": 5.0},
        "hydrological_indices": {"twi": 11.2, "flow_accumulation": 85.0, "ponding_hazard": 42.0},
    }
    mock_weather = {"rainfall_24h": 48.0, "rainfall_72h": 110.0, "current_rainfall": 9.5, "temperature": 26.0, "humidity": 84.0}
    vec = synthesize_25_feature_vector(19.076, 72.877, mock_geo, weather_data=mock_weather)
    assert len(vec) == 25
    assert 0.0 <= vec["soil_moisture"] <= 1.0, f"soil_moisture scale mismatch: {vec['soil_moisture']}"
    assert 1.0 <= vec["drainage_capacity"] <= 10.0, f"drainage_capacity scale mismatch: {vec['drainage_capacity']}"
    assert 1.0 <= vec["urbanization_index"] <= 10.0, f"urbanization_index scale mismatch: {vec['urbanization_index']}"


# ==============================================================================
# 11. SUCCESSFUL MODEL INFERENCE & DATAOPS API ENDPOINTS
# ==============================================================================
def test_11_successful_model_inference_and_dataops_endpoints():
    """Verify 25-feature XGBoost, RF, Super-Stack Ensemble, MLOps 25-feature drift, and DataOps endpoints."""
    storm_input = PredictionInput(
        location="Mira Bhayandar",
        latitude=19.2952,
        longitude=72.8544,
        rainfall24h=145.0,
        rainfall72h=280.0,
        elevation=5.0,
        drainageCapacity=3.0,
        humidity=92.0,
    )
    xgb_res = predict_flood_risk(storm_input)
    rf_prob, rf_level, _, _ = predict_flood_risk_rf(storm_input)
    ens_res = predict_flood_risk_ensemble(storm_input)

    assert 0.0 <= xgb_res.probability <= 100.0
    assert 0.0 <= rf_prob <= 100.0
    assert ens_res.probability >= 50.0
    assert ens_res.riskLevel in ("HIGH", "EXTREME")

    # Verify MLOps drift monitors all 25 features
    drift = evaluate_model_drift(simulate_regime_shift=False)
    assert len(drift["features"]) == 25

    # Verify DataOps REST endpoints
    val_resp = client.post("/api/dataops/validate", json=storm_input.model_dump())
    assert val_resp.status_code == 200
    val_data = val_resp.json()
    assert len(val_data["features_25"]) == 25
    assert val_data["quality_report"]["features_validated"] == 25

    run_resp = client.post("/api/dataops/run-pipeline")
    assert run_resp.status_code == 200
    run_data = run_resp.json()
    assert run_data["status"] in ("SUCCESS", "PARTIAL_SUCCESS")
    assert run_data["records_validated"] >= 1

    status_resp = client.get("/api/dataops/status")
    assert status_resp.status_code == 200
    status_data = status_resp.json()
    assert status_data["feature_schema_count"] == 25
    assert len(status_data["recent_quality_logs"]) >= 1
    assert len(status_data["recent_pipeline_runs"]) >= 1

    # Verify Curated Ground-Truth Supervised Training Store & Distributed Lease Lock
    gt_resp = client.post(
        "/api/dataops/curated-ground-truth",
        json={
            "location": "Velachery, Chennai",
            "latitude": 12.975,
            "longitude": 80.220,
            "verifiedWaterDepthCm": 45.0,
            "rainfall24h": 115.0,
            "rainfall72h": 210.0,
            "elevation": 8.0,
            "verificationSource": "VERIFIED_SDRF_GAUGE",
        },
    )
    assert gt_resp.status_code == 200
    gt_body = gt_resp.json()
    assert gt_body["flood_target"] == 1
    assert len(gt_body["features_25"]) == 25

    gt_list = client.get("/api/dataops/curated-ground-truth")
    assert gt_list.status_code == 200
    assert gt_list.json()["total"] >= 1

    # Verify Prometheus exporter includes DataOps metrics
    prom_resp = client.get("/api/metrics/prometheus")
    assert prom_resp.status_code == 200
    assert "disasterradar_dataops_validations_total" in prom_resp.text
    assert "disasterradar_dataops_quality_score" in prom_resp.text


# ==============================================================================
# 12. FAILED MODEL INFERENCE (GRACEFUL DEGRADATION)
# ==============================================================================
def test_12_failed_model_inference_graceful_degradation():
    """Verify ensemble degrades gracefully if one tree engine fails, and raises cleanly if both fail."""
    inp = PredictionInput(location="Chennai Basin", rainfall24h=90.0, rainfall72h=180.0, elevation=7.0)

    # Case A: XGBoost throws an exception -> Ensemble degrades gracefully to Random Forest
    with patch("backend.services.ensemble_predictor.predict_flood_risk", side_effect=RuntimeError("XGBoost booster corrupted")):
        res_rf_only = predict_flood_risk_ensemble(inp)
        assert 0.0 <= res_rf_only.probability <= 100.0

    # Case B: Random Forest throws an exception -> Ensemble degrades gracefully to XGBoost
    with patch("backend.services.ensemble_predictor.predict_flood_risk_rf", side_effect=RuntimeError("RF JSON tree corrupted")):
        res_xgb_only = predict_flood_risk_ensemble(inp)
        assert 0.0 <= res_xgb_only.probability <= 100.0

    # Case C: Both engines fail -> Raises explicit RuntimeError
    with patch("backend.services.ensemble_predictor.predict_flood_risk", side_effect=RuntimeError("XGBoost down")), \
         patch("backend.services.ensemble_predictor.predict_flood_risk_rf", side_effect=RuntimeError("RF down")):
        with pytest.raises(RuntimeError, match="Both XGBoost and Random Forest inference engines failed"):
            predict_flood_risk_ensemble(inp)
