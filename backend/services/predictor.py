"""
Native XGBoost Production Predictor
Loads models/flood_model.json (JSON format, strictly no pickle).
Ingests the 15 domain hydrological features aligned with live Open-Meteo & Copernicus pipelines.
"""

import os
import math
import pandas as pd
import xgboost as xgb
from models.schemas import PredictionInput, PredictionResponse
from datetime import datetime
from config import settings
from services.feature_engineering import (
    build_feature_row,
    classify_risk,
    compute_risk_factors,
    calculate_inundation_physics,
    detect_missing_measurements,
    compute_non_rainfall_25_vulnerability_boost,
    FEATURE_25_SCHEMA
)

_xgb_booster = None


class PredictionUnavailableError(RuntimeError):
    """Raised when a prediction cannot be backed by verified, fresh source data."""


def get_xgb_model():
    global _xgb_booster
    model_path = settings.XGB_MODEL_PATH
    if _xgb_booster is None and os.path.exists(model_path):
        try:
            model = xgb.XGBClassifier()
            model.load_model(model_path)
            _xgb_booster = model
            print(f"Loaded native XGBoost model from {model_path}")
        except Exception as e:
            print(f"Error loading native XGBoost model from {model_path}: {e}")
    return _xgb_booster

def predict_flood_risk(params: PredictionInput) -> PredictionResponse:
    model = get_xgb_model()
    if model is None:
        raise RuntimeError("XGBoost flood model is unavailable")

    try:
        from services.dataops_service import validate_and_sanitize_25_features
    except ModuleNotFoundError:
        from backend.services.dataops_service import validate_and_sanitize_25_features

    features, _ = validate_and_sanitize_25_features(
        params,
        strict_mode=True,
        persist_audit=False,
        stage="XGBOOST_INFERENCE",
    )
    model_features = model.get_booster().feature_names
    if model_features != FEATURE_25_SCHEMA:
        raise ValueError("XGBoost model feature names/order do not match FEATURE_25_SCHEMA")

    sample_df = pd.DataFrame([[features[name] for name in FEATURE_25_SCHEMA]], columns=FEATURE_25_SCHEMA)
    if sample_df.shape != (1, len(FEATURE_25_SCHEMA)):
        raise ValueError(f"Invalid XGBoost input shape: {sample_df.shape}")

    probabilities = model.predict_proba(sample_df)
    if probabilities.shape != (1, 2):
        raise ValueError(f"Invalid XGBoost probability output shape: {probabilities.shape}")
    prob_raw = float(probabilities[0, 1])
    if not math.isfinite(prob_raw) or not 0.0 <= prob_raw <= 1.0:
        raise ValueError(f"Invalid XGBoost probability: {prob_raw}")
    prob_percent = round(prob_raw * 100.0, 1)

    risk_level, risk_class, recommendation = classify_risk(prob_percent)
    risk_factors = compute_risk_factors(params)
    physics = calculate_inundation_physics(params, prob_percent)
    missing = detect_missing_measurements(params)

    features_25_out = {k: float(features[k]) for k in FEATURE_25_SCHEMA}

    return PredictionResponse(
        probability=prob_percent,
        riskLevel=risk_level,
        riskClass=risk_class,
        recommendation=recommendation,
        location=params.location or "Custom Coordinate",
        latitude=params.latitude,
        longitude=params.longitude,
        riskFactors=risk_factors,
        timestamp=datetime.now().isoformat(),
        status="LIVE",
        telemetrySource=getattr(params, "dataSource", None) or getattr(params, "data_source", None) or "Verified API telemetry",
        inundationDepthMeters=physics["depth_meters"],
        depthTier=physics["tier_label"],
        depthTierCode=physics["tier_code"],
        flowVelocity=physics["flow_velocity"],
        lifeSafetyDirective=physics["life_safety_directive"],
        missingMeasurements=missing,
        features25=features_25_out
    )
