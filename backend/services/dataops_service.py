"""
DisasterRadar.ai - Unified Production DataOps Service
=====================================================
Integrates end-to-end DataOps controls into the existing FastAPI + XGBoost/RF Super-Stack platform
without duplicating existing modules or introducing heavyweight external orchestrators:

1. Upstream API Response Schema & Freshness Validation (`validate_external_api_payload`)
   - Validates Open-Meteo, NASA POWER, and Copernicus/GEE response structures, types, and timestamps.
   - Detects unexpected/corrupted schemas, NaN/Inf/NULL values, and stale observations.
2. Retry & Failure Recovery with Circuit Breaker Integration (`execute_with_retry_and_breaker`)
   - Exponential backoff with jitter wrapped around existing `CIRCUIT_BREAKERS` (`services/circuit_breaker.py`).
3. Canonical 25-Feature Completeness, Type, Range & Monotonicity Gate (`validate_and_sanitize_25_features`)
   - Enforces physical bounds on all 25 ML features in `FEATURE_25_SCHEMA`.
   - Reconciles temporal monotonicity (`rainfall_72h >= rainfall_24h >= rainfall_3h >= rainfall_1h`).
   - Replaces `NaN` / `Inf` / `None` with domain-calibrated physical transfer values and logs every imputation.
4. Observation Deduplication & Freshness Guard (`check_observation_duplicate`, `evaluate_data_freshness`)
   - Deterministic SHA-256 fingerprinting of `(location, lat, lng, r24, r72, elev, timestamp_bucket)`.
5. Persistent Data Quality & Pipeline Execution Logging (`record_data_quality_log`, `record_pipeline_execution_log`)
   - Writes structured quality and lineage records to SQLite (`data_quality_log`, `pipeline_execution_log`)
     with fail-open resilience if the database is locked or unavailable.
6. Automated Background Ingestion & Quality Scheduler (`DataOpsBackgroundScheduler`)
   - Lightweight asyncio background loop inside FastAPI lifespan that periodically refreshes station telemetry,
     validates feature quality, and records pipeline execution telemetry.
"""

import asyncio
import hashlib
import json
import logging
import math
import os
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple, TypeGuard, Union

try:
    from models.schemas import PredictionInput
    from services.feature_engineering import (
        FEATURE_25_SCHEMA,
        build_feature_row,
        validate_feature_pipeline,
    )
    from services.circuit_breaker import CIRCUIT_BREAKERS, CircuitBreaker
    from services.database import (
        record_data_quality_log,
        get_data_quality_logs,
        record_pipeline_execution_log,
        get_pipeline_execution_logs,
    )
except ModuleNotFoundError:
    from backend.models.schemas import PredictionInput
    from backend.services.feature_engineering import (
        FEATURE_25_SCHEMA,
        build_feature_row,
        validate_feature_pipeline,
    )
    from backend.services.circuit_breaker import CIRCUIT_BREAKERS, CircuitBreaker
    from backend.services.database import (
        record_data_quality_log,
        get_data_quality_logs,
        record_pipeline_execution_log,
        get_pipeline_execution_logs,
    )

logger = logging.getLogger("dataops_service")

# ==============================================================================
# 1. CANONICAL 25-FEATURE PHYSICAL BOUNDS & DEFAULT SPECIFICATIONS
# ==============================================================================
# Format: feature_name -> (min_bound, max_bound, safe_default, unit)
FEATURE_25_BOUNDS: Dict[str, Tuple[float, float, float, str]] = {
    "rainfall_72h": (0.0, 2000.0, 0.0, "mm"),
    "drainage_stress": (0.0, 100.0, 0.0, "ratio"),
    "precip_ratio": (0.0, 1.0, 0.0, "ratio"),
    "rainfall_24h": (0.0, 1200.0, 0.0, "mm"),
    "ponding_hazard": (0.0, 250.0, 0.0, "score"),
    "rainfall_1h": (0.0, 400.0, 0.0, "mm"),
    "rainfall_3h": (0.0, 600.0, 0.0, "mm"),
    "soil_moisture": (0.0, 1.0, 0.25, "m3/m3"),
    "water_level": (0.0, 25.0, 0.8, "m"),
    "drainage_capacity": (0.1, 100.0, 4.5, "m3/s"),
    "urbanization_index": (0.0, 10.0, 7.0, "score"),
    "infrastructure_decay": (0.0, 100.0, 5.5, "score"),
    "disaster_unpreparedness": (0.0, 100.0, 5.5, "score"),
    "impervious_surface_ratio": (0.0, 1.0, 0.65, "ratio"),
    "distance_to_drain": (1.0, 10000.0, 150.0, "m"),
    "drainage_density": (0.05, 25.0, 2.5, "km/km2"),
    "land_use_land_cover": (1.0, 5.0, 4.0, "class"),
    "slope": (0.01, 89.0, 1.5, "deg"),
    "elevation": (-450.0, 8848.0, 15.0, "m"),
    "twi": (-5.0, 30.0, 8.5, "index"),
    "flow_accumulation": (0.1, 50000.0, 15.0, "km2"),
    "distance_to_river": (1.0, 50000.0, 600.0, "m"),
    "ndwi": (-1.0, 1.0, -0.15, "index"),
    "water_contrast": (-2.0, 2.0, -0.10, "index"),
    "ndvi": (-1.0, 1.0, 0.35, "index"),
}

# In-memory deduplication & DataOps metrics registry
_RECENT_OBSERVATION_HASHES: Dict[str, float] = {}
_DEDUP_TTL_SECONDS: float = 300.0

_DATAOPS_RUNTIME_METRICS: Dict[str, Any] = {
    "total_validations": 0,
    "passed_validations": 0,
    "repaired_validations": 0,
    "rejected_validations": 0,
    "api_schema_validations": 0,
    "api_schema_failures": 0,
    "duplicates_detected": 0,
    "stale_observations_detected": 0,
    "pipeline_runs_total": 0,
    "pipeline_runs_failed": 0,
    "last_pipeline_run_utc": None,
    "last_pipeline_status": "IDLE",
    "scheduler_active": False,
    "scheduler_interval_sec": 300,
}


def require_verified_api_provenance(params: Any) -> None:
    """Reject prediction requests that are not backed by verified, fresh API provenance."""
    if isinstance(params, dict):
        raw = dict(params)
    elif isinstance(params, PredictionInput):
        raw = params.model_dump()
    else:
        raw = dict(vars(params)) if hasattr(params, "__dict__") else {}

    source = raw.get("dataSource") or raw.get("data_source")
    retrieved_at = raw.get("retrievedAtUtc") or raw.get("retrieved_at_utc")
    observation_at = raw.get("observationTimestamp") or raw.get("observation_timestamp")
    quality = raw.get("dataQualityStatus") or raw.get("data_quality_status")

    if not source:
        raise ValueError("Prediction rejected: verified upstream data source metadata is missing")
    if not retrieved_at:
        raise ValueError("Prediction rejected: upstream retrieval timestamp is missing")
    if not observation_at:
        raise ValueError("Prediction rejected: observation timestamp is missing")
    if str(quality).upper() not in {"VALIDATED", "LIVE", "LIVE_CURRENT", "DELAYED"}:
        raise ValueError(f"Prediction rejected: invalid or unavailable data quality status '{quality}'")

    try:
        retrieved_dt = datetime.fromisoformat(str(retrieved_at).replace("Z", "+00:00"))
        observation_dt = datetime.fromisoformat(str(observation_at).replace("Z", "+00:00"))
    except (TypeError, ValueError) as exc:
        raise ValueError("Prediction rejected: invalid API retrieval or observation timestamp") from exc

    now = datetime.now(timezone.utc)
    if retrieved_dt.tzinfo is None:
        retrieved_dt = retrieved_dt.replace(tzinfo=timezone.utc)
    if observation_dt.tzinfo is None:
        observation_dt = observation_dt.replace(tzinfo=timezone.utc)
    if (now - retrieved_dt).total_seconds() > 3600:
        raise ValueError("Prediction rejected: upstream retrieval data is stale")
    if (now - observation_dt).total_seconds() > 21600:
        raise ValueError("Prediction rejected: observation timestamp is stale")
    if observation_dt > now + timedelta(seconds=300):
        raise ValueError("Prediction rejected: observation timestamp is in the future")


# ==============================================================================
# 2. NUMERIC & INPUT SANITIZATION UTILITIES
# ==============================================================================

def _is_valid_finite_number(val: Any) -> TypeGuard[Union[int, float, str]]:
    """Returns True if val can be losslessly parsed as a finite float (not None, NaN, Inf, or bool)."""
    if val is None or isinstance(val, bool):
        return False
    try:
        f = float(val)
        return math.isfinite(f)
    except (ValueError, TypeError):
        return False


def compute_observation_hash(
    location: str,
    latitude: Optional[float],
    longitude: Optional[float],
    rainfall_24h: Optional[float],
    rainfall_72h: Optional[float],
    elevation: Optional[float],
    time_bucket_seconds: int = 300,
) -> str:
    """Computes a deterministic SHA-256 fingerprint for an environmental observation within a time window."""
    bucket = int(time.time() // max(1, time_bucket_seconds)) if time_bucket_seconds > 0 else 0
    payload = {
        "loc": (location or "unknown").strip().lower(),
        "lat": round(float(latitude), 4) if _is_valid_finite_number(latitude) else 0.0,
        "lng": round(float(longitude), 4) if _is_valid_finite_number(longitude) else 0.0,
        "r24": round(float(rainfall_24h), 2) if _is_valid_finite_number(rainfall_24h) else 0.0,
        "r72": round(float(rainfall_72h), 2) if _is_valid_finite_number(rainfall_72h) else 0.0,
        "elev": round(float(elevation), 1) if _is_valid_finite_number(elevation) else 15.0,
        "bucket": bucket,
    }
    raw = json.dumps(payload, sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:24]


def check_observation_duplicate(
    obs_hash: str,
    ttl_seconds: float = _DEDUP_TTL_SECONDS,
    record_if_new: bool = True,
) -> Dict[str, Any]:
    """
    Detects whether an identical observation hash was already processed within `ttl_seconds`.
    Automatically prunes expired hashes to prevent unbounded memory growth.
    """
    now = time.time()
    expired = [k for k, ts in _RECENT_OBSERVATION_HASHES.items() if now - ts > ttl_seconds]
    for k in expired:
        _RECENT_OBSERVATION_HASHES.pop(k, None)

    if obs_hash in _RECENT_OBSERVATION_HASHES:
        age_sec = round(now - _RECENT_OBSERVATION_HASHES[obs_hash], 2)
        _DATAOPS_RUNTIME_METRICS["duplicates_detected"] += 1
        return {
            "is_duplicate": True,
            "observation_hash": obs_hash,
            "age_seconds": age_sec,
            "ttl_seconds": ttl_seconds,
        }

    if record_if_new:
        _RECENT_OBSERVATION_HASHES[obs_hash] = now

    return {
        "is_duplicate": False,
        "observation_hash": obs_hash,
        "age_seconds": 0.0,
        "ttl_seconds": ttl_seconds,
    }


def clear_deduplication_cache() -> int:
    """Clears in-memory observation hashes (useful for deterministic test suites)."""
    count = len(_RECENT_OBSERVATION_HASHES)
    _RECENT_OBSERVATION_HASHES.clear()
    return count


# ==============================================================================
# 3. DATA FRESHNESS MONITORING
# ==============================================================================

def evaluate_data_freshness(
    observation_timestamp: Optional[str],
    max_fresh_minutes: int = 60,
    max_delayed_minutes: int = 360,
) -> Dict[str, Any]:
    """
    Evaluates the age and freshness tier of an external API or sensor timestamp.
    Classifies as:
    - LIVE_CURRENT (<= max_fresh_minutes)
    - DELAYED_CACHED (<= max_delayed_minutes)
    - STALE_OBSERVATION (> max_delayed_minutes or unparseable)
    """
    now_utc = datetime.now(timezone.utc)
    if not observation_timestamp or not isinstance(observation_timestamp, str):
        return {
            "is_fresh": False,
            "freshness_status": "MISSING_TIMESTAMP",
            "age_minutes": -1.0,
            "evaluated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        }

    ts_clean = observation_timestamp.strip()
    parsed_dt: Optional[datetime] = None

    try:
        parsed_dt = datetime.fromisoformat(ts_clean.replace("Z", "+00:00"))
        if parsed_dt.tzinfo is None:
            parsed_dt = parsed_dt.replace(tzinfo=timezone.utc)
        parsed_dt = parsed_dt.astimezone(timezone.utc)
    except ValueError:
        try:
            parsed_dt = datetime.strptime(ts_clean, "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except ValueError:
            _DATAOPS_RUNTIME_METRICS["stale_observations_detected"] += 1
            return {
                "is_fresh": False,
                "freshness_status": "INVALID_TIMESTAMP",
                "age_minutes": -1.0,
                "evaluated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            }

    age_seconds = (now_utc - parsed_dt).total_seconds()
    if age_seconds < -300.0:
        _DATAOPS_RUNTIME_METRICS["stale_observations_detected"] += 1
        return {
            "is_fresh": False,
            "freshness_status": "FUTURE_TIMESTAMP",
            "age_minutes": round(age_seconds / 60.0, 2),
            "evaluated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        }

    age_minutes = round(max(0.0, age_seconds / 60.0), 2)
    if age_minutes <= max_fresh_minutes:
        status = "LIVE_CURRENT"
        is_fresh = True
    elif age_minutes <= max_delayed_minutes:
        status = "DELAYED_CACHED"
        is_fresh = True
    else:
        status = "STALE_OBSERVATION"
        is_fresh = False
        _DATAOPS_RUNTIME_METRICS["stale_observations_detected"] += 1

    return {
        "is_fresh": is_fresh,
        "freshness_status": status,
        "age_minutes": age_minutes,
        "evaluated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


# ==============================================================================
# 4. EXTERNAL API RESPONSE SCHEMA VALIDATION
# ==============================================================================

def validate_external_api_payload(
    provider: str,
    payload: Any,
    max_age_minutes: int = 360,
) -> Dict[str, Any]:
    """
    Validates raw upstream API payloads (Open-Meteo, NASA POWER, Copernicus/GEE)
    before feature extraction. Catches unexpected schemas, missing required keys,
    non-numeric arrays, and stale timestamps.
    """
    _DATAOPS_RUNTIME_METRICS["api_schema_validations"] += 1
    issues: List[str] = []
    warnings: List[str] = []
    freshness = {"is_fresh": True, "freshness_status": "LIVE_CURRENT", "age_minutes": 0.0}

    if not isinstance(payload, dict):
        _DATAOPS_RUNTIME_METRICS["api_schema_failures"] += 1
        return {
            "is_valid": False,
            "provider": provider,
            "schema_status": "INVALID_ROOT_TYPE",
            "issues": [f"Expected JSON object (dict) from {provider}, got {type(payload).__name__}"],
            "warnings": [],
            "freshness": freshness,
        }

    p_lower = (provider or "").lower()

    if "open_meteo" in p_lower or "open-meteo" in p_lower:
        if "hourly" not in payload or "current" not in payload:
            issues.append("Open-Meteo payload must include both 'hourly' and 'current' blocks")
        if "hourly" in payload:
            hourly = payload.get("hourly")
            if not isinstance(hourly, dict):
                issues.append("Open-Meteo 'hourly' field is not a dictionary")
            else:
                precip = hourly.get("precipitation") if "precipitation" in hourly else hourly.get("rain")
                if precip is not None and not isinstance(precip, list):
                    issues.append("Open-Meteo 'hourly.precipitation' must be a list")
                elif isinstance(precip, list) and len(precip) == 0:
                    warnings.append("Open-Meteo 'hourly.precipitation' array is empty")
                elif isinstance(precip, list):
                    if any(not _is_valid_finite_number(value) or float(value) < 0.0 for value in precip):
                        issues.append("Open-Meteo hourly precipitation contains null, non-numeric, non-finite, or negative values")
                    times = hourly.get("time")
                    if not isinstance(times, list) or len(times) != len(precip):
                        issues.append("Open-Meteo hourly time and precipitation arrays must be present and have equal lengths")
        if "current" in payload and isinstance(payload["current"], dict):
            curr_time = payload["current"].get("time")
            if not curr_time:
                issues.append("Open-Meteo current block is missing observation time")
            else:
                freshness = evaluate_data_freshness(str(curr_time), max_delayed_minutes=max_age_minutes)
                if not freshness["is_fresh"]:
                    issues.append(f"Open-Meteo observation is not fresh ({freshness['freshness_status']}, {freshness['age_minutes']} mins)")
        elif "current" in payload:
            issues.append("Open-Meteo 'current' field is not a dictionary")

    elif "nasa" in p_lower:
        if "properties" in payload:
            props = payload.get("properties")
            if not isinstance(props, dict) or "parameter" not in props or not isinstance(props.get("parameter"), dict):
                issues.append("NASA POWER payload missing 'properties.parameter' dictionary")
            else:
                param_block = props["parameter"]
                if "PRECTOTCORR" not in param_block:
                    issues.append("NASA POWER payload missing 'PRECTOTCORR' precipitation series")
        elif "summary" in payload and "daily_observations" in payload:
            if not isinstance(payload.get("summary"), dict):
                issues.append("Normalized NASA payload 'summary' is not a dict")
        else:
            issues.append("NASA payload missing required 'properties.parameter' or normalized 'summary' structure")

    elif "geospatial" in p_lower or "gee" in p_lower or "copernicus" in p_lower:
        required_blocks = ("elevation", "slope", "spectral_indices", "land_cover")
        missing_blocks = [b for b in required_blocks if b not in payload]
        if missing_blocks:
            issues.append(f"Geospatial payload missing required blocks: {missing_blocks}")
        extracted_at = payload.get("extracted_at_utc")
        if not extracted_at:
            issues.append("Geospatial payload is missing 'extracted_at_utc'")
        else:
            freshness = evaluate_data_freshness(str(extracted_at), max_delayed_minutes=max_age_minutes)
            if not freshness["is_fresh"]:
                issues.append(f"Geospatial observation is not fresh ({freshness['freshness_status']}, {freshness['age_minutes']} mins)")

    elif "gdacs" in p_lower or "cyclone" in p_lower:
        if "features" not in payload or not isinstance(payload.get("features"), list):
            issues.append("GDACS cyclone payload missing 'features' GeoJSON array")

    is_valid = len(issues) == 0
    if not is_valid:
        _DATAOPS_RUNTIME_METRICS["api_schema_failures"] += 1

    return {
        "is_valid": is_valid,
        "provider": provider,
        "schema_status": "VALID" if is_valid else "SCHEMA_VIOLATION",
        "issues": issues,
        "warnings": warnings,
        "freshness": freshness,
    }


# ==============================================================================
# 5. RETRY WITH EXPONENTIAL BACKOFF + CIRCUIT BREAKER GATEWAY
# ==============================================================================

def execute_with_retry_and_breaker(
    operation_name: str,
    func: Callable[..., Any],
    fallback_func: Optional[Callable[..., Any]] = None,
    breaker_name: Optional[str] = None,
    max_retries: int = 2,
    base_delay_sec: float = 0.15,
    *args: Any,
    **kwargs: Any,
) -> Any:
    """
    Executes an external API / IO callable with bounded exponential backoff retries
    and integrates directly with the existing `CIRCUIT_BREAKERS` registry.
    """
    breaker: Optional[CircuitBreaker] = CIRCUIT_BREAKERS.get(breaker_name) if breaker_name else None

    def _attempt_with_retries(*a: Any, **kw: Any) -> Any:
        last_exc: Optional[Exception] = None
        for attempt in range(max_retries + 1):
            try:
                return func(*a, **kw)
            except Exception as exc:
                last_exc = exc
                if attempt < max_retries:
                    time.sleep(base_delay_sec * (2 ** attempt))
        if last_exc is not None:
            raise last_exc
        raise RuntimeError(f"Operation '{operation_name}' failed after {max_retries + 1} attempts")

    if breaker is not None:
        return breaker.call(_attempt_with_retries, fallback_func, *args, **kwargs)

    try:
        return _attempt_with_retries(*args, **kwargs)
    except Exception as exc:
        if fallback_func is not None:
            return fallback_func(*args, **kwargs)
        raise exc


# ==============================================================================
# 6. PRE-INFERENCE INPUT & 25-FEATURE VALIDATION, CLEANING & SANITIZATION GATE
# ==============================================================================

def validate_and_sanitize_prediction_input(
    params: Any,
    strict_mode: bool = False,
) -> Tuple[PredictionInput, Dict[str, Any]]:
    """
    Validates, cleans, and normalizes a `PredictionInput` (or raw dict) BEFORE feature engineering.
    - Detects NULL / NaN / Inf values, out-of-range coordinates, negative rainfall, and temporal inversion (`r72 < r24`).
    - When `strict_mode=True`, raises `ValueError` on hard domain violations (e.g., invalid lat/lng or negative rainfall).
    - When `strict_mode=False` (production resilient mode), repairs out-of-range values to safe physical bounds
      while recording every issue, warning, and imputation in the quality report.
    """
    issues: List[str] = []
    warnings: List[str] = []
    imputations: List[Dict[str, str]] = []

    if isinstance(params, dict):
        raw_dict = dict(params)
    elif isinstance(params, PredictionInput):
        raw_dict = params.model_dump()
    elif hasattr(params, "__dict__"):
        raw_dict = dict(vars(params))
    else:
        raise ValueError(f"Unsupported prediction input type: {type(params).__name__}")

    # 1. Coordinates validation (-90..90, -180..180)
    lat = raw_dict.get("latitude")
    lng = raw_dict.get("longitude")

    if not _is_valid_finite_number(lat):
        imputations.append({"feature": "latitude", "strategy": "Defaulted missing/NaN latitude to 12.9716"})
        lat_clean = 12.9716
    else:
        lat_clean = float(lat)
        if not (-90.0 <= lat_clean <= 90.0):
            issues.append(f"Latitude out of bounds: {lat_clean} (valid range: -90 to 90)")
            if strict_mode:
                raise ValueError(f"Latitude out of bounds: {lat_clean}")
            lat_clean = max(-90.0, min(90.0, lat_clean))

    if not _is_valid_finite_number(lng):
        imputations.append({"feature": "longitude", "strategy": "Defaulted missing/NaN longitude to 77.5946"})
        lng_clean = 77.5946
    else:
        lng_clean = float(lng)
        if not (-180.0 <= lng_clean <= 180.0):
            issues.append(f"Longitude out of bounds: {lng_clean} (valid range: -180 to 180)")
            if strict_mode:
                raise ValueError(f"Longitude out of bounds: {lng_clean}")
            lng_clean = max(-180.0, min(180.0, lng_clean))

    raw_dict["latitude"] = lat_clean
    raw_dict["longitude"] = lng_clean

    # 2. Rainfall 24h & 72h validation
    r24_raw = raw_dict.get("rainfall24h")
    r72_raw = raw_dict.get("rainfall72h")

    if not _is_valid_finite_number(r24_raw):
        imputations.append({"feature": "rainfall_24h", "strategy": "Imputed NULL/NaN rainfall24h to 0.0 mm"})
        r24_clean = 0.0
    else:
        r24_clean = float(r24_raw)
        if r24_clean < 0.0:
            issues.append(f"Negative rainfall24h detected: {r24_clean} mm")
            if strict_mode:
                raise ValueError(f"Negative rainfall24h: {r24_clean}")
            r24_clean = 0.0
        elif r24_clean > 1200.0:
            warnings.append(f"Extreme rainfall24h ({r24_clean} mm) clamped to 1200.0 mm physical ceiling")
            if strict_mode:
                raise ValueError(f"rainfall24h exceeds physical limit: {r24_clean}")
            r24_clean = 1200.0

    if not _is_valid_finite_number(r72_raw):
        imputations.append({"feature": "rainfall_72h", "strategy": f"Imputed NULL/NaN rainfall72h from rainfall24h ({r24_clean} mm)"})
        r72_clean = r24_clean
    else:
        r72_clean = float(r72_raw)
        if r72_clean < 0.0:
            issues.append(f"Negative rainfall72h detected: {r72_clean} mm")
            if strict_mode:
                raise ValueError(f"Negative rainfall72h: {r72_clean}")
            r72_clean = max(0.0, r24_clean)
        elif r72_clean > 2000.0:
            warnings.append(f"Extreme rainfall72h ({r72_clean} mm) clamped to 2000.0 mm physical ceiling")
            if strict_mode:
                raise ValueError(f"rainfall72h exceeds physical limit: {r72_clean}")
            r72_clean = 2000.0

    # Temporal monotonicity reconciliation: 72h cumulative rainfall cannot be less than 24h cumulative rainfall
    if r72_clean < r24_clean:
        warnings.append(
            f"Temporal monotonicity violation: rainfall72h ({r72_clean} mm) < rainfall24h ({r24_clean} mm). Reconciled rainfall72h = {r24_clean} mm."
        )
        r72_clean = r24_clean

    raw_dict["rainfall24h"] = round(r24_clean, 2)
    raw_dict["rainfall72h"] = round(r72_clean, 2)

    # 3. Elevation validation (-450m Dead Sea to 8848m Everest)
    elev_raw = raw_dict.get("elevation")
    if not _is_valid_finite_number(elev_raw):
        imputations.append({"feature": "elevation", "strategy": "Imputed NULL/NaN elevation to 15.0 m baseline"})
        elev_clean = 15.0
    else:
        elev_clean = float(elev_raw)
        if elev_clean < -450.0 or elev_clean > 8848.0:
            issues.append(f"Elevation out of terrestrial bounds: {elev_clean} m")
            if strict_mode:
                raise ValueError(f"Elevation out of terrestrial bounds: {elev_clean}")
            elev_clean = max(-450.0, min(8848.0, elev_clean))
    raw_dict["elevation"] = round(elev_clean, 2)

    # 4. Meteorological scalar bounds (temperature, humidity, windSpeed, pressure)
    scalar_specs = {
        "temperature": (-60.0, 60.0, 25.0),
        "humidity": (0.0, 100.0, 60.0),
        "windSpeed": (0.0, 400.0, 10.0),
        "pressure": (850.0, 1085.0, 1013.0),
    }
    for field_name, (lo, hi, default_val) in scalar_specs.items():
        v = raw_dict.get(field_name)
        if not _is_valid_finite_number(v):
            raw_dict[field_name] = default_val
        else:
            vf = float(v)
            if vf < lo or vf > hi:
                warnings.append(f"{field_name} ({vf}) outside [{lo}, {hi}]; clamped.")
                if strict_mode:
                    raise ValueError(f"{field_name} out of range: {vf}")
                vf = max(lo, min(hi, vf))
            raw_dict[field_name] = round(vf, 2)

    # 5. Optional terrain/spectral/urban overrides sanitization (strip NaN/Inf so build_feature_row computes clean physics)
    optional_numeric_fields = [
        "slope", "twi", "ndwi", "ndvi",
        "drainageCapacity", "drainage_capacity",
        "urbanizationIndex", "urbanization_index",
        "infrastructureDecay", "infrastructure_decay",
        "disasterUnpreparedness", "disaster_unpreparedness",
        "currentRainfall", "current_rainfall",
        "upstreamAreaKm2", "upstream_area_km2",
    ]
    for opt_field in optional_numeric_fields:
        if opt_field in raw_dict and raw_dict[opt_field] is not None:
            if not _is_valid_finite_number(raw_dict[opt_field]):
                warnings.append(f"Sanitized non-finite optional field '{opt_field}' to None for physical derivation")
                raw_dict[opt_field] = None

    sanitized_input = PredictionInput(**raw_dict)
    base_audit = validate_feature_pipeline(sanitized_input)

    all_issues = list(dict.fromkeys(issues + base_audit.get("issues", [])))
    all_warnings = list(dict.fromkeys(warnings + base_audit.get("warnings", [])))
    all_imputations = imputations + [
        imp for imp in base_audit.get("imputations_applied", [])
        if imp.get("feature") not in {i.get("feature") for i in imputations}
    ]

    return sanitized_input, {
        "issues": all_issues,
        "warnings": all_warnings,
        "imputations": all_imputations,
    }


def validate_and_sanitize_25_features(
    params: Any,
    feature_row: Optional[Dict[str, Any]] = None,
    strict_mode: bool = False,
    persist_audit: bool = True,
    stage: str = "ML_PRE_INFERENCE",
) -> Tuple[Dict[str, float], Dict[str, Any]]:
    """
    Canonical DataOps 25-Feature Gate executed immediately before XGBoost / Random Forest inference.
    Guarantees:
    1. All 25 features in `FEATURE_25_SCHEMA` are present (100% schema completeness).
    2. Every feature is a finite `float` (zero `None`, `NaN`, `Inf`, or string types).
    3. Every feature lies within its physical domain bounds (`FEATURE_25_BOUNDS`).
    4. Temporal precipitation hierarchy (`rainfall_72h >= rainfall_24h >= rainfall_3h >= rainfall_1h`) holds.
    5. Logs quality score, completeness ratio, and imputation lineage to `data_quality_log`.
    """
    _DATAOPS_RUNTIME_METRICS["total_validations"] += 1

    sanitized_input, input_report = validate_and_sanitize_prediction_input(
        params, strict_mode=strict_mode
    )

    issues: List[str] = list(input_report["issues"])
    warnings: List[str] = list(input_report["warnings"])
    imputations: List[Dict[str, str]] = list(input_report["imputations"])

    # Build or inspect feature dictionary
    if feature_row is None:
        try:
            raw_features = build_feature_row(sanitized_input)
        except Exception as exc:
            _DATAOPS_RUNTIME_METRICS["rejected_validations"] += 1
            raise ValueError(f"Feature engineering preprocessing failure: {exc}") from exc
    else:
        if not isinstance(feature_row, dict):
            _DATAOPS_RUNTIME_METRICS["rejected_validations"] += 1
            raise ValueError("feature_row must be a dictionary of feature names to numeric values")
        raw_features = dict(feature_row)

    clean_features: Dict[str, float] = {}
    missing_in_vector: List[str] = []
    repaired_features: List[str] = []

    for feat_name in FEATURE_25_SCHEMA:
        lo, hi, default_val, unit = FEATURE_25_BOUNDS[feat_name]
        if feat_name not in raw_features or raw_features[feat_name] is None:
            missing_in_vector.append(feat_name)
            if strict_mode:
                _DATAOPS_RUNTIME_METRICS["rejected_validations"] += 1
                raise ValueError(f"Missing required ML feature: '{feat_name}'")
            clean_features[feat_name] = float(default_val)
            imputations.append({
                "feature": feat_name,
                "strategy": f"Missing feature imputed to domain baseline ({default_val} {unit})",
            })
            continue

        val = raw_features[feat_name]
        if not _is_valid_finite_number(val):
            missing_in_vector.append(feat_name)
            if strict_mode:
                _DATAOPS_RUNTIME_METRICS["rejected_validations"] += 1
                raise ValueError(f"Non-numeric or NaN/Inf value for ML feature '{feat_name}': {val!r}")
            clean_features[feat_name] = float(default_val)
            repaired_features.append(feat_name)
            imputations.append({
                "feature": feat_name,
                "strategy": f"Replaced NaN/Inf value with domain baseline ({default_val} {unit})",
            })
            continue

        fval = float(val)
        if fval < lo or fval > hi:
            msg = f"Feature '{feat_name}'={fval} outside physical bounds [{lo}, {hi}] {unit}"
            if strict_mode:
                _DATAOPS_RUNTIME_METRICS["rejected_validations"] += 1
                raise ValueError(msg)
            warnings.append(f"{msg}; clamped.")
            repaired_features.append(feat_name)
            fval = max(lo, min(hi, fval))

        clean_features[feat_name] = round(fval, 4)

    # Enforce monotonic rainfall hierarchy inside the 25-feature vector
    if clean_features["rainfall_72h"] < clean_features["rainfall_24h"]:
        clean_features["rainfall_72h"] = clean_features["rainfall_24h"]
    if clean_features["rainfall_3h"] > clean_features["rainfall_24h"]:
        clean_features["rainfall_3h"] = clean_features["rainfall_24h"]
    if clean_features["rainfall_1h"] > clean_features["rainfall_3h"]:
        clean_features["rainfall_1h"] = clean_features["rainfall_3h"]

    # Compute observation fingerprint & deduplication status
    obs_hash = compute_observation_hash(
        location=sanitized_input.location or "Unknown",
        latitude=sanitized_input.latitude,
        longitude=sanitized_input.longitude,
        rainfall_24h=clean_features["rainfall_24h"],
        rainfall_72h=clean_features["rainfall_72h"],
        elevation=clean_features["elevation"],
    )
    dedup_info = check_observation_duplicate(obs_hash, record_if_new=True)

    # Calculate Data Quality Score (0-100) and Completeness Ratio (0.0-1.0)
    total_expected = len(FEATURE_25_SCHEMA)
    observed_count = max(0, total_expected - len(imputations))
    completeness_ratio = round(observed_count / float(total_expected), 3)
    penalty = (len(issues) * 15.0) + (len(repaired_features) * 5.0) + (len(warnings) * 2.0)
    quality_score = round(max(0.0, min(100.0, 100.0 - penalty)), 1)

    if issues or repaired_features:
        quality_status = "REPAIRED_PASSED"
        _DATAOPS_RUNTIME_METRICS["repaired_validations"] += 1
    else:
        quality_status = "PASSED"
        _DATAOPS_RUNTIME_METRICS["passed_validations"] += 1

    if persist_audit:
        record_data_quality_log(
            stage=stage,
            location=sanitized_input.location or "Custom Coordinate",
            quality_status=quality_status,
            quality_score=quality_score,
            completeness_ratio=completeness_ratio,
            features_checked=total_expected,
            missing_count=len(missing_in_vector),
            imputed_count=len(imputations),
            issues=issues,
            warnings=warnings,
            imputations=imputations,
            observation_hash=obs_hash,
        )

    report = {
        "quality_status": quality_status,
        "quality_score": quality_score,
        "completeness_ratio": completeness_ratio,
        "features_validated": total_expected,
        "missing_features_repaired": missing_in_vector,
        "out_of_range_repaired": repaired_features,
        "issues": issues,
        "warnings": warnings,
        "imputations": imputations,
        "deduplication": dedup_info,
        "validated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    return clean_features, report


# ==============================================================================
# 7. AUTOMATED DATAOPS PIPELINE EXECUTION & BACKGROUND SCHEDULER
# ==============================================================================

def run_dataops_ingestion_pipeline(trigger_source: str = "MANUAL_OR_SCHEDULED") -> Dict[str, Any]:
    """
    Executes a complete DataOps ingestion, validation, deduplication, and quality audit cycle:
    1. Polls live monitored stations (`get_all_stations()`).
    2. Validates each station's telemetry against the 25-feature DataOps gate.
    3. Deduplicates and persists new station observations into `historical_telemetry`.
    4. Records the pipeline run summary in `pipeline_execution_log`.
    """
    run_id = f"dataops-run-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}"
    started_dt = datetime.now(timezone.utc)
    started_iso = started_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    t0 = time.perf_counter()

    records_ingested = 0
    records_validated = 0
    duplicates_skipped = 0
    quality_failures = 0
    error_message: Optional[str] = None
    status = "SUCCESS"

    try:
        try:
            from services.stations import get_all_stations
            from services.database import ingest_station_telemetry
        except ModuleNotFoundError:
            from backend.services.stations import get_all_stations
            from backend.services.database import ingest_station_telemetry

        stations = get_all_stations()
        for stn in stations:
            try:
                inp = PredictionInput(
                    location=stn.name,
                    latitude=stn.lat,
                    longitude=stn.lng,
                    rainfall24h=stn.r24,
                    rainfall72h=stn.r72,
                    elevation=stn.elev,
                    temperature=stn.temp,
                    humidity=stn.hum,
                )
                clean_vec, q_report = validate_and_sanitize_25_features(
                    inp,
                    strict_mode=False,
                    persist_audit=True,
                    stage="SCHEDULED_STATION_INGESTION",
                )
                records_validated += 1

                ingest_res = ingest_station_telemetry(
                    station_id=f"STN-{stn.name.upper().replace(' ', '_')}",
                    station_name=stn.name,
                    rainfall_24h=clean_vec["rainfall_24h"],
                    rainfall_72h=clean_vec["rainfall_72h"],
                    elevation=clean_vec["elevation"],
                    water_level=clean_vec["water_level"],
                    status=stn.status or "ONLINE",
                    deduplicate_window_seconds=300,
                )
                if ingest_res.get("duplicate"):
                    duplicates_skipped += 1
                else:
                    records_ingested += 1
            except Exception as stn_err:
                quality_failures += 1
                logger.warning(f"DataOps station validation error for {getattr(stn, 'name', 'unknown')}: {stn_err}")

        if quality_failures > 0 and records_validated == 0:
            status = "FAILED"
        elif quality_failures > 0:
            status = "PARTIAL_SUCCESS"

    except Exception as exc:
        status = "FAILED"
        error_message = str(exc)
        _DATAOPS_RUNTIME_METRICS["pipeline_runs_failed"] += 1

    duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    completed_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    _DATAOPS_RUNTIME_METRICS["pipeline_runs_total"] += 1
    _DATAOPS_RUNTIME_METRICS["last_pipeline_run_utc"] = completed_iso
    _DATAOPS_RUNTIME_METRICS["last_pipeline_status"] = status

    metadata = {
        "feature_schema_size": len(FEATURE_25_SCHEMA),
        "circuit_breakers": {k: cb.state for k, cb in CIRCUIT_BREAKERS.items()},
    }

    record_pipeline_execution_log(
        run_id=run_id,
        pipeline_name="environmental_telemetry_25feature_pipeline",
        trigger_source=trigger_source,
        started_at_utc=started_iso,
        completed_at_utc=completed_iso,
        duration_ms=duration_ms,
        status=status,
        records_ingested=records_ingested,
        records_validated=records_validated,
        duplicates_skipped=duplicates_skipped,
        quality_failures=quality_failures,
        error_message=error_message,
        metadata=metadata,
    )

    return {
        "run_id": run_id,
        "pipeline_name": "environmental_telemetry_25feature_pipeline",
        "trigger_source": trigger_source,
        "started_at_utc": started_iso,
        "completed_at_utc": completed_iso,
        "duration_ms": duration_ms,
        "status": status,
        "records_ingested": records_ingested,
        "records_validated": records_validated,
        "duplicates_skipped": duplicates_skipped,
        "quality_failures": quality_failures,
        "error_message": error_message,
        "metadata": metadata,
    }


def assimilate_verified_ground_truth_for_training(
    location: str,
    latitude: float,
    longitude: float,
    verified_water_depth_cm: float,
    rainfall_24h: float,
    rainfall_72h: float,
    elevation: float = 15.0,
    verification_source: str = "VERIFIED_CITIZEN_OR_SENSOR_REPORT",
) -> Dict[str, Any]:
    """
    Strictly separates unlabelled live NWP API observations from verified ground-truth training data:
    - Converts a verified ground flood report (`verified_water_depth_cm`) into a binary supervised label:
      `flood_target = 1` if `verified_water_depth_cm >= 15.0` (ankle/knee inundation threshold), else `0`.
    - Synthesizes and validates all 25 canonical features through `validate_and_sanitize_25_features()`.
    - Persists the curated, labelled 25-feature sample into `curated_ground_truth_training` for continuous learning.
    """
    try:
        from services.database import record_curated_ground_truth_sample
    except ModuleNotFoundError:
        from backend.services.database import record_curated_ground_truth_sample

    inp = PredictionInput(
        location=location,
        latitude=latitude,
        longitude=longitude,
        rainfall24h=rainfall_24h,
        rainfall72h=max(rainfall_24h, rainfall_72h),
        elevation=elevation,
    )
    clean_vec, q_report = validate_and_sanitize_25_features(
        inp,
        strict_mode=False,
        persist_audit=True,
        stage="GROUND_TRUTH_TRAINING_CURATION",
    )
    flood_target = 1 if float(verified_water_depth_cm) >= 15.0 else 0
    sample_id = f"gt-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}-{uuid.uuid4().hex[:6]}"

    record_curated_ground_truth_sample(
        sample_id=sample_id,
        location=location,
        latitude=float(latitude),
        longitude=float(longitude),
        flood_target=flood_target,
        verified_water_depth_cm=float(verified_water_depth_cm),
        verification_source=verification_source,
        features_25=clean_vec,
        quality_score=q_report["quality_score"],
    )

    return {
        "sample_id": sample_id,
        "location": location,
        "latitude": float(latitude),
        "longitude": float(longitude),
        "flood_target": flood_target,
        "verified_water_depth_cm": float(verified_water_depth_cm),
        "verification_source": verification_source,
        "quality_score": q_report["quality_score"],
        "features_25": clean_vec,
    }


class DataOpsBackgroundScheduler:
    """
    Lightweight native asyncio scheduler integrated into FastAPI's lifespan.
    Uses atomic DB lease locking (`acquire_dataops_scheduler_lock`) so that in multi-worker
    Gunicorn/Uvicorn deployments, only one worker runs each scheduled cycle.
    """

    def __init__(self, interval_seconds: int = 300):
        self.interval_seconds = max(30, interval_seconds)
        self.worker_id = f"worker-{os.getpid()}-{uuid.uuid4().hex[:6]}" if "os" in globals() else f"worker-{uuid.uuid4().hex[:8]}"
        self._task: Optional[asyncio.Task] = None
        self._running = False

    async def _loop(self) -> None:
        _DATAOPS_RUNTIME_METRICS["scheduler_active"] = True
        _DATAOPS_RUNTIME_METRICS["scheduler_interval_sec"] = self.interval_seconds
        while self._running:
            try:
                await asyncio.sleep(self.interval_seconds)
                if not self._running:
                    break
                try:
                    from services.database import acquire_dataops_scheduler_lock
                except ModuleNotFoundError:
                    from backend.services.database import acquire_dataops_scheduler_lock

                has_lease = acquire_dataops_scheduler_lock(
                    lock_name="dataops_station_ingestion_lease",
                    owner_id=self.worker_id,
                    lease_seconds=max(30.0, self.interval_seconds * 0.85),
                )
                if has_lease:
                    await asyncio.to_thread(
                        run_dataops_ingestion_pipeline,
                        "AUTOMATED_BACKGROUND_SCHEDULER",
                    )
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning(f"DataOps background scheduler cycle notice: {exc}")
        _DATAOPS_RUNTIME_METRICS["scheduler_active"] = False

    def start(self) -> None:
        if not self._running:
            self._running = True
            try:
                loop = asyncio.get_running_loop()
                self._task = loop.create_task(self._loop())
            except RuntimeError:
                self._running = False

    async def stop(self) -> None:
        self._running = False
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
        _DATAOPS_RUNTIME_METRICS["scheduler_active"] = False


dataops_scheduler = DataOpsBackgroundScheduler(interval_seconds=300)


def get_dataops_pipeline_status(limit: int = 20) -> Dict[str, Any]:
    """
    Returns unified DataOps observability status:
    - Runtime validation, deduplication, and freshness counters
    - Circuit breaker states
    - Recent `data_quality_log` entries
    - Recent `pipeline_execution_log` runs
    """
    quality_logs = get_data_quality_logs(limit=limit)
    pipeline_logs = get_pipeline_execution_logs(limit=limit)
    avg_quality = (
        round(sum(float(q["quality_score"]) for q in quality_logs) / len(quality_logs), 2)
        if quality_logs
        else 100.0
    )

    return {
        "status": "OPERATIONAL",
        "feature_schema_count": len(FEATURE_25_SCHEMA),
        "feature_names": list(FEATURE_25_SCHEMA),
        "runtime_metrics": dict(_DATAOPS_RUNTIME_METRICS),
        "average_recent_quality_score": avg_quality,
        "active_dedup_cache_size": len(_RECENT_OBSERVATION_HASHES),
        "circuit_breakers": {k: cb.get_status() for k, cb in CIRCUIT_BREAKERS.items()},
        "recent_quality_logs": quality_logs,
        "recent_pipeline_runs": pipeline_logs,
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
