import time
from datetime import datetime, timezone
import requests
from typing import List, Dict, Any
from models.schemas import StationData

# Regional & National Flood Monitoring Stations
STATION_METADATA = [
    {"name": "Mira Bhayandar", "lat": 19.2952, "lng": 72.8544, "base_elev": 5.0},
    {"name": "Mumbai Mithi", "lat": 19.0760, "lng": 72.8777, "base_elev": 6.0},
    {"name": "Thane Creek", "lat": 19.2183, "lng": 72.9781, "base_elev": 12.0},
    {"name": "Bengaluru Central", "lat": 12.9716, "lng": 77.5946, "base_elev": 900.0},
    {"name": "Yelahanka", "lat": 13.1007, "lng": 77.5963, "base_elev": 915.0},
    {"name": "Khammam Central", "lat": 17.2472, "lng": 80.1514, "base_elev": 107.0},
    {"name": "Aswaraopeta Basin", "lat": 17.2450, "lng": 81.1350, "base_elev": 112.0},
    {"name": "Hyderabad Musi", "lat": 17.3850, "lng": 78.4867, "base_elev": 505.0},
    {"name": "Nelamangala", "lat": 13.0970, "lng": 77.3912, "base_elev": 882.0},
    {"name": "Hoskote", "lat": 13.0700, "lng": 77.7981, "base_elev": 875.0},
    {"name": "Hosur", "lat": 12.7409, "lng": 77.8253, "base_elev": 879.0},
    {"name": "Chennai Basin", "lat": 13.0827, "lng": 80.2707, "base_elev": 7.0},
    {"name": "Kolkata Hooghly", "lat": 22.5726, "lng": 88.3639, "base_elev": 9.0},
]

# Cache state: refresh every 5 minutes (300 seconds)
_CACHED_STATIONS: List[StationData] = []
_LAST_FETCH_TIME: float = 0.0
CACHE_TTL_SECONDS: float = 300.0

def _compute_risk_level(prob: float) -> tuple[str, str]:
    if prob >= 70.0:
        return "severe", "Severe Risk"
    elif prob >= 50.0:
        return "high", "High Risk"
    elif prob >= 30.0:
        return "moderate", "Moderate"
    return "low", "Low Risk"

def fetch_live_stations_from_open_meteo() -> List[StationData]:
    """
    Batches all stations into a single Open-Meteo multi-location request.
    Fetches real live rainfall (24h/72h), temperature, humidity, and elevation.
    Computes flood probability dynamically.
    """
    lats = ",".join([str(s["lat"]) for s in STATION_METADATA])
    lngs = ",".join([str(s["lng"]) for s in STATION_METADATA])
    
    url = (
        f"https://api.open-meteo.com/v1/forecast?"
        f"latitude={lats}&longitude={lngs}&"
        f"current=precipitation,temperature_2m,relative_humidity_2m&"
        f"hourly=precipitation,rain,temperature_2m,relative_humidity_2m,soil_moisture_0_to_1cm&"
        f"past_days=3&forecast_days=1&timezone=auto"
    )
    flood_url = (
        f"https://flood-api.open-meteo.com/v1/flood?"
        f"latitude={lats}&longitude={lngs}&"
        f"daily=river_discharge&forecast_days=1"
    )

    results: List[StationData] = []

    try:
        try:
            from services.dataops_service import (
                execute_with_retry_and_breaker,
                validate_external_api_payload,
            )
        except ModuleNotFoundError:
            from backend.services.dataops_service import (
                execute_with_retry_and_breaker,
                validate_external_api_payload,
            )

        def _query_batch_stations():
            r = requests.get(url, timeout=5)
            if r.status_code != 200:
                raise RuntimeError(f"Open-Meteo stations batch HTTP {r.status_code}")
            return r.json()

        data = execute_with_retry_and_breaker(
            operation_name="open_meteo_batch_stations",
            func=_query_batch_stations,
            fallback_func=None,
            breaker_name="open_meteo_weather",
            max_retries=2,
            base_delay_sec=0.1,
        )
        if isinstance(data, dict):
            data = [data]  # single location edge case

        if isinstance(data, list) and len(data) > 0:
            first_check = validate_external_api_payload("open_meteo", data[0])
            if not first_check["is_valid"]:
                raise ValueError(f"Open-Meteo batch station schema violation: {first_check['issues']}")

            # Batch-fetch live GloFAS river discharge (m3/s) for all stations
            flood_discharges = []
            try:
                f_resp = requests.get(flood_url, timeout=3.5)
                if f_resp.status_code == 200:
                    f_json = f_resp.json()
                    f_list = [f_json] if isinstance(f_json, dict) else (f_json if isinstance(f_json, list) else [])
                    for f_item in f_list:
                        q_vals = (f_item.get("daily") or {}).get("river_discharge", [])
                        flood_discharges.append(float(q_vals[0]) if q_vals and q_vals[0] is not None else None)
            except Exception:
                flood_discharges = []

            for idx, loc_data in enumerate(data):
                meta = STATION_METADATA[idx] if idx < len(STATION_METADATA) else {"name": f"Station {idx}", "lat": 0, "lng": 0, "base_elev": 15.0}
                hourly = loc_data.get("hourly", {}) if isinstance(loc_data, dict) else {}
                precip_raw = hourly.get("precipitation", []) or hourly.get("rain", [])
                precip = [float(x or 0.0) for x in (precip_raw if isinstance(precip_raw, list) else [])]

                # Compute 24h and 72h actual rainfall with temporal monotonicity
                if len(precip) >= 72:
                    r72 = sum(precip[-72:])
                    r24 = sum(precip[-24:])
                elif len(precip) > 0:
                    r72 = sum(precip)
                    r24 = sum(precip[-min(24, len(precip)):])
                else:
                    r24, r72 = 0.0, 0.0

                r24 = round(max(0.0, float(r24)), 1)
                r72 = round(max(r24, float(r72)), 1)

                temps = hourly.get("temperature_2m", [26.0])
                hums = hourly.get("relative_humidity_2m", [75.0])
                sm_raw = hourly.get("soil_moisture_0_to_1cm", [])
                live_sm = float(sm_raw[-1]) if sm_raw and sm_raw[-1] is not None else None
                live_q = flood_discharges[idx] if idx < len(flood_discharges) else None
                cur_temp = round(float(temps[-1]), 1) if temps else 26.0
                cur_hum = round(float(hums[-1]), 1) if hums else 75.0
                elev = float(loc_data.get("elevation", meta.get("base_elev", 15.0)))
                hourly_times = hourly.get("time", [])
                observation_at = str(hourly_times[-1]) if hourly_times else datetime.now(timezone.utc).isoformat()

                # 100% Dynamic Machine Learning flood probability inference from live telemetry
                stn_depth = 0.0
                stn_tier = "Tier 0: Surface Runoff"
                stn_status = "LIVE"
                try:
                    from services.ensemble_predictor import predict_flood_risk_ensemble
                    from services.feature_engineering import derive_location_hydrological_profile
                    from models.schemas import PredictionInput

                    loc_prof = derive_location_hydrological_profile(
                        latitude=meta["lat"],
                        longitude=meta["lng"],
                        elevation=elev,
                        humidity=cur_hum,
                        rainfall_24h=r24,
                        rainfall_72h=r72,
                        location_name=meta["name"],
                        live_soil_moisture=live_sm,
                        live_river_discharge_m3s=live_q
                    )
                    
                    stn_pred = predict_flood_risk_ensemble(PredictionInput(
                        rainfall24h=r24,
                        rainfall72h=r72,
                        temperature=cur_temp,
                        humidity=cur_hum,
                        windSpeed=15.0,
                        pressure=1008.0,
                        elevation=elev,
                        latitude=meta["lat"],
                        longitude=meta["lng"],
                        location=meta["name"],
                        slope=loc_prof["slope"],
                        twi=loc_prof["twi"],
                        ndwi=loc_prof["ndwi"],
                        ndvi=loc_prof["ndvi"],
                        drainageCapacity=loc_prof["drainage_capacity"],
                        urbanizationIndex=loc_prof["urbanization_index"],
                        infrastructureDecay=loc_prof["infrastructure_decay"],
                        disasterUnpreparedness=loc_prof["disaster_unpreparedness"],
                        upstreamAreaKm2=loc_prof["upstream_area_km2"],
                        soilMoisture=loc_prof["soil_moisture"],
                        waterLevel=loc_prof["water_level"],
                        dataSource="Open-Meteo batch stations",
                        retrievedAtUtc=datetime.now(timezone.utc).isoformat(),
                        observationTimestamp=observation_at,
                        dataQualityStatus="VALIDATED",
                        featureLineage={
                            "rainfall_24h": "Open-Meteo hourly.precipitation",
                            "rainfall_72h": "Open-Meteo hourly.precipitation",
                            "elevation": "Open-Meteo elevation",
                            "soil_moisture": "Open-Meteo soil_moisture_0_to_1cm",
                        },
                    ))
                    prob = float(stn_pred.probability)
                    risk_key = stn_pred.riskClass.lower()
                    risk_label = stn_pred.riskLevel
                    stn_depth = float(stn_pred.inundationDepthMeters or 0.0)
                    stn_tier = str(stn_pred.depthTier or "Tier 0: Surface Runoff")
                except Exception as ml_err:
                    prob = 0.0
                    risk_key = "unavailable"
                    risk_label = "Data/Model Unavailable"
                    stn_depth = 0.0
                    stn_tier = "Unavailable"
                    stn_status = "UNAVAILABLE"

                results.append(StationData(
                    name=meta["name"],
                    lat=meta["lat"],
                    lng=meta["lng"],
                    risk=risk_key,
                    level=risk_label,
                    prob=prob,
                    r24=r24,
                    r72=r72,
                    elev=elev,
                    temp=cur_temp,
                    hum=cur_hum,
                    source="Open-Meteo Global NWP & Copernicus DEM",
                    last_updated=datetime.now().isoformat(),
                    status=stn_status,
                    missing_measurements=[] if stn_status == "LIVE" else ["model_inference"],
                    inundationDepthMeters=stn_depth,
                    depthTier=stn_tier
                ))

            if results:
                return results
    except Exception as e:
        print(f"Failed to fetch live stations from Open-Meteo: {e}")

    # Do not fabricate station predictions. Represent unavailable observations explicitly.
    fallback_list = []
    now_iso = datetime.now().isoformat()
    for s in STATION_METADATA:
        fallback_list.append(StationData(
            name=s["name"],
            lat=s["lat"],
            lng=s["lng"],
            risk="unavailable",
            level="Data Unavailable",
            prob=0.0,
            r24=0.0,
            r72=0.0,
            elev=s["base_elev"],
            temp=0.0,
            hum=0.0,
            source="Open-Meteo unavailable",
            last_updated=now_iso,
            status="UNAVAILABLE",
            missing_measurements=["precipitation", "rain", "temperature_2m", "relative_humidity_2m"],
            inundationDepthMeters=0.0,
            depthTier="Unavailable"
        ))
    return fallback_list

def get_all_stations() -> List[StationData]:
    """
    Returns station list with in-memory caching to avoid slamming Open-Meteo.
    Refreshes automatically every 5 minutes.
    """
    global _CACHED_STATIONS, _LAST_FETCH_TIME
    now = time.time()
    
    if not _CACHED_STATIONS or (now - _LAST_FETCH_TIME) > CACHE_TTL_SECONDS:
        _CACHED_STATIONS = fetch_live_stations_from_open_meteo()
        _LAST_FETCH_TIME = now

    return _CACHED_STATIONS
