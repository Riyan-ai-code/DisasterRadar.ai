"""
DisasterRadar.ai - Centralized Environment & API Token Configuration
Loads configuration from backend/.env or root .env
"""

import os
from pathlib import Path
from dotenv import load_dotenv

# Search for .env in current directory (backend/) or root directory
BASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = BASE_DIR.parent

env_paths = [
    BASE_DIR / ".env",
    ROOT_DIR / ".env"
]

for p in env_paths:
    if p.exists():
        load_dotenv(dotenv_path=p, override=False)

class Settings:
    # 1. Open-Meteo Weather API
    OPEN_METEO_API_KEY: str = os.getenv("OPEN_METEO_API_KEY", "")
    OPEN_METEO_BASE_URL: str = os.getenv("OPEN_METEO_BASE_URL", "")
    OPEN_METEO_FORECAST_URL: str = os.getenv("OPEN_METEO_FORECAST_URL", os.getenv("OPEN_METEO_BASE_URL", ""))
    OPEN_METEO_ARCHIVE_URL: str = os.getenv("OPEN_METEO_ARCHIVE_URL", "")

    # 2. Copernicus Sentinel Hub & DEM
    COPERNICUS_CLIENT_ID: str = os.getenv("COPERNICUS_CLIENT_ID", "")
    COPERNICUS_CLIENT_SECRET: str = os.getenv("COPERNICUS_CLIENT_SECRET", "")
    COPERNICUS_INSTANCE_ID: str = os.getenv("COPERNICUS_INSTANCE_ID", "")
    COPERNICUS_TOKEN_URL: str = os.getenv("COPERNICUS_TOKEN_URL", "")
    SENTINEL_HUB_PROCESS_URL: str = os.getenv("SENTINEL_HUB_PROCESS_URL", "")
    COPERNICUS_EMS_URL: str = os.getenv("COPERNICUS_EMS_URL", "")

    # 3. Google Earth Engine & Dynamic World
    GEE_PROJECT_ID: str = os.getenv("GEE_PROJECT_ID", os.getenv("GOOGLE_CLOUD_PROJECT", ""))
    GOOGLE_CLOUD_PROJECT: str = os.getenv("GOOGLE_CLOUD_PROJECT", os.getenv("GEE_PROJECT_ID", ""))
    GOOGLE_APPLICATION_CREDENTIALS: str = os.getenv("GOOGLE_APPLICATION_CREDENTIALS", os.getenv("GEE_PRIVATE_KEY_PATH", ""))
    GEE_SERVICE_ACCOUNT_EMAIL: str = os.getenv("GEE_SERVICE_ACCOUNT_EMAIL", "")
    GEE_PRIVATE_KEY_PATH: str = os.getenv("GEE_PRIVATE_KEY_PATH", os.getenv("GOOGLE_APPLICATION_CREDENTIALS", ""))
    GEE_SERVICE_ACCOUNT_JSON: str = os.getenv("GEE_SERVICE_ACCOUNT_JSON", "")
    GEE_DATASET_CATALOG_URL: str = os.getenv("GEE_DATASET_CATALOG_URL", "")

    # 4. OpenStreetMap / Overpass API
    OSM_OVERPASS_URL: str = os.getenv("OSM_OVERPASS_URL", "")
    OSM_USER_AGENT: str = os.getenv("OSM_USER_AGENT", "")

    # 5. Mapbox / GIS Tiles
    MAPBOX_ACCESS_TOKEN: str = os.getenv("MAPBOX_ACCESS_TOKEN", "")

    # 6. Google Gemini AI Copilot
    GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
    GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "")

    # 7. Tropical Cyclone & Doppler Radar APIs
    GDACS_TC_URL: str = os.getenv("GDACS_TC_URL", "")
    RAINVIEWER_RADAR_URL: str = os.getenv("RAINVIEWER_RADAR_URL", "")
    BIGDATACLOUD_REVERSE_GEOCODE_URL: str = os.getenv("BIGDATACLOUD_REVERSE_GEOCODE_URL", "")
    CYCLONE_CACHE_TTL_SECONDS: int = int(os.getenv("CYCLONE_CACHE_TTL_SECONDS", 300))

    # 8. Application Settings
    APP_ENV: str = os.getenv("APP_ENV", "development")
    APP_PORT: int = int(os.getenv("APP_PORT", 8000))
    APP_HOST: str = os.getenv("APP_HOST", "127.0.0.1")
    DEBUG: bool = os.getenv("DEBUG", "True").lower() in ("true", "1", "yes")
    CORS_ORIGINS: list = [
        origin.strip() 
        for origin in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
    ]

    # Database & ML Paths
    DATABASE_URL: str = os.getenv("DATABASE_URL", "sqlite:///./disaster_history.db")
    RAG_DATABASE_URL: str = os.getenv(
        "RAG_DATABASE_URL",
        os.getenv("DATABASE_URL", "") if os.getenv("DATABASE_URL", "").startswith("postgresql") else f"sqlite:///{(BASE_DIR / 'data' / 'rag_registry.db').as_posix()}"
    )
    CHROMA_HOST: str = os.getenv("CHROMA_HOST", "")
    CHROMA_PORT: int = int(os.getenv("CHROMA_PORT", 8000))
    USE_CHROMA_LOCAL: bool = os.getenv("USE_CHROMA_LOCAL", "False").lower() in ("true", "1", "yes")
    QDRANT_URL: str = os.getenv("QDRANT_URL", "")
    QDRANT_HOST: str = os.getenv("QDRANT_HOST", "")
    QDRANT_PORT: int = int(os.getenv("QDRANT_PORT", 6333))
    QDRANT_API_KEY: str = os.getenv("QDRANT_API_KEY", "")
    QDRANT_COLLECTION: str = os.getenv("QDRANT_COLLECTION", "ndma_imd_sop_corpus")
    EMBEDDING_MODEL: str = os.getenv("EMBEDDING_MODEL", "all-MiniLM-L6-v2")
    USE_NEURAL_EMBEDDINGS: bool = os.getenv("USE_NEURAL_EMBEDDINGS", "False").lower() in ("true", "1", "yes")
    XGB_MODEL_PATH: str = os.getenv("XGB_MODEL_PATH", str(ROOT_DIR / "models" / "flood_model.json"))
    RF_MODEL_PATH: str = os.getenv("RF_MODEL_PATH", str(ROOT_DIR / "models" / "random_forest_model.json"))
    METRICS_PATH: str = os.getenv("METRICS_PATH", str(ROOT_DIR / "models" / "metrics.json"))
    RF_METRICS_PATH: str = os.getenv("RF_METRICS_PATH", str(ROOT_DIR / "models" / "random_forest_metrics.json"))
    DECISION_THRESHOLD: float = float(os.getenv("DECISION_THRESHOLD", 0.55))

    # 9. NASA Earth Science & Satellite Telemetry (GPM IMERG & NASA POWER)
    NASA_API_KEY: str = os.getenv("NASA_API_KEY", "")
    NASA_POWER_BASE_URL: str = os.getenv("NASA_POWER_BASE_URL", "")
    NASA_EARTHDATA_TOKEN: str = os.getenv("NASA_EARTHDATA_TOKEN", "")
    NASA_GPM_DATASET_URL: str = os.getenv("NASA_GPM_DATASET_URL", "")
    NASA_GPM_IMERG_BASE_URL: str = os.getenv("NASA_GPM_IMERG_BASE_URL", "")

    def get_api_status(self) -> dict:
        """Returns connection readiness status for all external geospatial providers via APIKeyHandlers."""
        try:
            from services.api_key_handlers import key_handlers
            return key_handlers.get_all_handlers_status()
        except Exception as e:
            return {
                "gateway_status": "KEYLESS_FALLBACK_ACTIVE",
                "active_mode": "100% KEYLESS_FREE_ENGINE",
                "error": str(e)
            }

settings = Settings()

# Normalize relative model paths against the repository root. Environment files in
# backend/ historically used ../models while root .env used models/, which could
# cause a valid native model artifact to be resolved differently by cwd.
for _model_attr in ("XGB_MODEL_PATH", "RF_MODEL_PATH", "METRICS_PATH", "RF_METRICS_PATH"):
    _model_value = getattr(settings, _model_attr)
    _model_path = Path(_model_value)
    if not _model_path.is_absolute():
        _resolved = (BASE_DIR / _model_path).resolve()
        if not _resolved.exists():
            _resolved = (ROOT_DIR / _model_path).resolve()
        setattr(settings, _model_attr, str(_resolved))
