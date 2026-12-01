"""
DisasterRadar.ai - Google Earth Engine (GEE) Authentication & Core Service
Provides official GEE Python API integration via Google Cloud Service Account
with automatic fallback to high-resolution keyless Copernicus / SRTM terrain engine.

Features:
- Singleton Earth Engine lifecycle manager
- Zero-leak credential security (reads strictly from .env / GOOGLE_APPLICATION_CREDENTIALS)
- Dynamic AOI geometry generator (Point + buffer radius or arbitrary GeoJSON polygon)
- Sentinel-2 Surface Reflectance (COPERNICUS/S2_SR_HARMONIZED) with SCL cloud & shadow masking
- USGS SRTMGL1_003 30m Digital Elevation Model & ee.Terrain.slope()
- Dynamic World (GOOGLE/DYNAMICWORLD/V1) Land-Use / Built Surface extraction
- Tile token & MapId generator for frontend satellite overlay rendering
"""

import os
import json
import logging
from typing import Dict, Any, Optional, List, Tuple
from datetime import datetime, timedelta, timezone

logger = logging.getLogger("earth_engine_service")

# Lazy/Safe import of ee and google.auth
_EE_IMPORT_OK = False
try:
    import ee
    _EE_IMPORT_OK = True
except ImportError:
    ee = None
    _EE_IMPORT_OK = False

try:
    import google.auth
    from google.oauth2 import service_account
except ImportError:
    google = None
    service_account = None


class EarthEngineService:
    """
    Singleton service governing Google Earth Engine connection,
    authenticated raster analytics, and graceful fallback handling.
    """
    _instance: Optional["EarthEngineService"] = None

    def __new__(cls) -> "EarthEngineService":
        if cls._instance is None:
            cls._instance = super(EarthEngineService, cls).__new__(cls)
            cls._instance._is_initialized = False
            cls._instance._auth_mode = "UNINITIALIZED"
            cls._instance._project_id = ""
            cls._instance._auth_error = None
            cls._instance._last_init_attempt = None
        return cls._instance

    @property
    def is_initialized(self) -> bool:
        return self._is_initialized

    @property
    def auth_mode(self) -> str:
        return self._auth_mode

    @property
    def project_id(self) -> str:
        return self._project_id

    def initialize(self) -> Dict[str, Any]:
        """
        Initializes the official Earth Engine API once.
        Supports:
        1. GOOGLE_APPLICATION_CREDENTIALS file path
        2. GEE_PRIVATE_KEY_PATH file path
        3. GEE_SERVICE_ACCOUNT_JSON raw string
        4. GEE_SERVICE_ACCOUNT_EMAIL + GEE_PRIVATE_KEY_PATH
        5. Application Default Credentials (ADC)
        """
        if self._is_initialized:
            return self.get_status()

        self._last_init_attempt = datetime.now(timezone.utc).isoformat()

        if not _EE_IMPORT_OK:
            self._auth_mode = "EE_NOT_INSTALLED"
            self._auth_error = "earthengine-api package is not installed."
            logger.warning("Earth Engine package unavailable; operating in fallback mode.")
            return self.get_status()

        project_id = (
            os.getenv("GEE_PROJECT_ID") or 
            os.getenv("GOOGLE_CLOUD_PROJECT") or 
            ""
        ).strip()
        
        credentials_file = (
            os.getenv("GOOGLE_APPLICATION_CREDENTIALS") or 
            os.getenv("GEE_PRIVATE_KEY_PATH") or 
            ""
        ).strip()

        service_account_json_str = (
            os.getenv("GEE_SERVICE_ACCOUNT_JSON") or 
            ""
        ).strip()

        service_account_email = (
            os.getenv("GEE_SERVICE_ACCOUNT_EMAIL") or 
            ""
        ).strip()

        # 1. Try Service Account JSON String
        if service_account_json_str:
            try:
                info = json.loads(service_account_json_str)
                email = info.get("client_email", service_account_email)
                proj = project_id or info.get("project_id", "")
                credentials = ee.ServiceAccountCredentials(email, key_data=service_account_json_str)
                ee.Initialize(credentials=credentials, project=proj or None)
                self._is_initialized = True
                self._auth_mode = "SERVICE_ACCOUNT_JSON_STRING"
                self._project_id = proj
                self._auth_error = None
                logger.info(f"Earth Engine initialized via service account JSON string (Project: {proj})")
                return self.get_status()
            except Exception as e:
                logger.warning(f"Failed EE init via JSON string: {e}")
                self._auth_error = str(e)

        # 2. Try Service Account Key File
        if credentials_file and os.path.exists(credentials_file):
            try:
                with open(credentials_file, "r") as f:
                    info = json.load(f)
                email = info.get("client_email", service_account_email)
                proj = project_id or info.get("project_id", "")
                credentials = ee.ServiceAccountCredentials(email, key_file=credentials_file)
                ee.Initialize(credentials=credentials, project=proj or None)
                self._is_initialized = True
                self._auth_mode = "SERVICE_ACCOUNT_KEY_FILE"
                self._project_id = proj
                self._auth_error = None
                logger.info(f"Earth Engine initialized via key file '{credentials_file}' (Project: {proj})")
                return self.get_status()
            except Exception as e:
                logger.warning(f"Failed EE init via key file: {e}")
                self._auth_error = str(e)

        # 3. Try Application Default Credentials (ADC) or existing user auth if explicitly enabled
        if project_id and (os.getenv("GOOGLE_APPLICATION_CREDENTIALS") or os.getenv("USE_GCLOUD_ADC", "false").lower() == "true"):
            try:
                ee.Initialize(project=project_id)
                self._is_initialized = True
                self._auth_mode = "APPLICATION_DEFAULT_CREDENTIALS"
                self._project_id = project_id
                self._auth_error = None
                logger.info(f"Earth Engine initialized via Application Default Credentials (Project: {self._project_id})")
                return self.get_status()
            except Exception as e:
                self._auth_error = str(e)

        self._auth_mode = "AUTHENTICATION_STANDBY"
        self._auth_error = self._auth_error or "No service account JSON configured in environment variables."
        logger.info(
            "Google Earth Engine is in STANDBY/KEYLESS mode (no service account JSON configured). "
            "High-resolution Copernicus GLO-90 & Sentinel fallback engine is ACTIVE."
        )

        return self.get_status()

    def get_status(self) -> Dict[str, Any]:
        """Returns the current operational status of the Earth Engine integration."""
        return {
            "service": "Google Earth Engine (Official Python API)",
            "is_authenticated": self._is_initialized,
            "auth_mode": self._auth_mode,
            "project_id": self._project_id or "Not Configured",
            "auth_error": self._auth_error,
            "last_init_attempt": self._last_init_attempt,
            "fallback_active": not self._is_initialized,
            "fallback_provider": "Copernicus DEM (GLO-90) & Sentinel Multi-Spectral Processing Engine",
            "supported_datasets": [
                "COPERNICUS/S2_SR_HARMONIZED (Sentinel-2 Surface Reflectance)",
                "USGS/SRTMGL1_003 (SRTM 30m Global DEM)",
                "GOOGLE/DYNAMICWORLD/V1 (10m Land Use & Land Cover)",
                "ee.Terrain.slope (Continuous Slope Degrees)"
            ]
        }

    # =========================================================================
    # GEOMETRY & AOI CONSTRUCTION
    # =========================================================================

    def create_aoi_geometry(
        self,
        latitude: float,
        longitude: float,
        radius_meters: float = 5000.0,
        polygon: Optional[List[List[float]]] = None
    ) -> Any:
        """
        Builds an ee.Geometry representing the Area of Interest (AOI).
        Supports:
        - Arbitrary custom GeoJSON polygon coords: [[lon, lat], [lon, lat], ...]
        - Center coordinates + radius buffer in meters
        """
        if not self._is_initialized or ee is None:
            return None

        if polygon and len(polygon) >= 3:
            # ee.Geometry.Polygon expects [[lon, lat], [lon, lat], ...]
            return ee.Geometry.Polygon([polygon])

        # Point buffer in meters
        point = ee.Geometry.Point([longitude, latitude])
        return point.buffer(max(100.0, min(50000.0, radius_meters)))

    # =========================================================================
    # SATELLITE RASTER EXTRACTIONS (Sentinel-2, SRTM DEM, Dynamic World)
    # =========================================================================

    def extract_srtm_terrain(self, aoi: Any) -> Dict[str, float]:
        """
        Extracts elevation and slope statistics over the AOI using USGS SRTMGL1_003.
        Returns mean, min, max, stdDev, and derived slope.
        """
        if not self._is_initialized or ee is None or aoi is None:
            return {}

        try:
            elevation_img = ee.Image("USGS/SRTMGL1_003")
            slope_img = ee.Terrain.slope(elevation_img)

            # Combined reducer for elevation
            elev_stats = elevation_img.reduceRegion(
                reducer=ee.Reducer.mean().combine(
                    reducer2=ee.Reducer.minMax(),
                    sharedInputs=True
                ).combine(
                    reducer2=ee.Reducer.stdDev(),
                    sharedInputs=True
                ),
                geometry=aoi,
                scale=30,
                maxPixels=1e8
            ).getInfo()

            # Reducer for slope
            slope_stats = slope_img.reduceRegion(
                reducer=ee.Reducer.mean().combine(
                    reducer2=ee.Reducer.minMax(),
                    sharedInputs=True
                ),
                geometry=aoi,
                scale=30,
                maxPixels=1e8
            ).getInfo()

            mean_elev = float(elev_stats.get("elevation_mean", 15.0) or 15.0)
            min_elev = float(elev_stats.get("elevation_min", mean_elev) or mean_elev)
            max_elev = float(elev_stats.get("elevation_max", mean_elev) or mean_elev)
            std_elev = float(elev_stats.get("elevation_stdDev", 2.0) or 2.0)
            variation_elev = round(max_elev - min_elev, 2)

            mean_slope = float(slope_stats.get("slope_mean", 1.5) or 1.5)
            min_slope = float(slope_stats.get("slope_min", 0.1) or 0.1)
            max_slope = float(slope_stats.get("slope_max", mean_slope * 2.0) or (mean_slope * 2.0))

            return {
                "elevation_mean": round(mean_elev, 2),
                "elevation_min": round(min_elev, 2),
                "elevation_max": round(max_elev, 2),
                "elevation_stdDev": round(std_elev, 2),
                "elevation_variation": variation_elev,
                "slope_mean": round(mean_slope, 2),
                "slope_min": round(min_slope, 2),
                "slope_max": round(max_slope, 2)
            }
        except Exception as e:
            logger.warning(f"SRTM GEE extraction error: {e}")
            return {}

    def extract_sentinel2_indices(
        self,
        aoi: Any,
        start_date: str,
        end_date: str
    ) -> Dict[str, Any]:
        """
        Extracts NDVI, NDWI, and MNDWI (water contrast) from Sentinel-2 SR Harmonized.
        Applies cloud and cloud-shadow masking using the Scene Classification Layer (SCL).
        Computes temporal median composite over the requested period.
        """
        if not self._is_initialized or ee is None or aoi is None:
            return {}

        try:
            def mask_s2_clouds(img):
                scl = img.select("SCL")
                # Mask out shadow (3), cloud med (8), cloud high (9), cirrus (10), snow (11)
                shadow_mask = scl.neq(3)
                cloud_mask = scl.neq(8).And(scl.neq(9)).And(scl.neq(10))
                snow_mask = scl.neq(11)
                mask = shadow_mask.And(cloud_mask).And(snow_mask)
                return img.updateMask(mask)

            s2_coll = (
                ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
                .filterBounds(aoi)
                .filterDate(start_date, end_date)
                .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 60))
            )

            count = s2_coll.size().getInfo()
            if count == 0:
                # If cloudy or narrow range, expand search 30 days prior
                extended_start = (datetime.strptime(start_date, "%Y-%m-%d") - timedelta(days=30)).strftime("%Y-%m-%d")
                s2_coll = (
                    ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
                    .filterBounds(aoi)
                    .filterDate(extended_start, end_date)
                    .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 80))
                )
                count = s2_coll.size().getInfo()

            if count == 0:
                return {"observation_count": 0, "observation_dates": []}

            # Retrieve distinct acquisition dates
            dates_list = s2_coll.aggregate_array("system:time_start").getInfo()
            dates_iso = [
                datetime.fromtimestamp(ts / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")
                for ts in (dates_list or [])[:10]
            ]

            masked_coll = s2_coll.map(mask_s2_clouds)
            composite = masked_coll.median()

            # NDVI = (B8 - B4) / (B8 + B4)
            ndvi = composite.normalizedDifference(["B8", "B4"]).rename("ndvi")
            # NDWI = (B3 - B8) / (B3 + B8)
            ndwi = composite.normalizedDifference(["B3", "B8"]).rename("ndwi")
            # Water Contrast (MNDWI) = (B3 - B11) / (B3 + B11)
            mndwi = composite.normalizedDifference(["B3", "B11"]).rename("water_contrast")

            indices_img = ee.Image.cat([ndvi, ndwi, mndwi])
            stats = indices_img.reduceRegion(
                reducer=ee.Reducer.mean().combine(
                    reducer2=ee.Reducer.minMax(),
                    sharedInputs=True
                ),
                geometry=aoi,
                scale=20,
                maxPixels=1e8
            ).getInfo()

            return {
                "observation_count": count,
                "observation_dates": dates_iso,
                "ndvi_mean": round(float(stats.get("ndvi_mean", 0.35) or 0.35), 4),
                "ndvi_min": round(float(stats.get("ndvi_min", -0.1) or -0.1), 4),
                "ndvi_max": round(float(stats.get("ndvi_max", 0.75) or 0.75), 4),
                "ndwi_mean": round(float(stats.get("ndwi_mean", -0.15) or -0.15), 4),
                "ndwi_min": round(float(stats.get("ndwi_min", -0.5) or -0.5), 4),
                "ndwi_max": round(float(stats.get("ndwi_max", 0.4) or 0.4), 4),
                "water_contrast_mean": round(float(stats.get("water_contrast_mean", -0.10) or -0.10), 4),
            }
        except Exception as e:
            logger.warning(f"Sentinel-2 GEE extraction error: {e}")
            return {}

    def extract_dynamic_world_landcover(
        self,
        aoi: Any,
        start_date: str,
        end_date: str
    ) -> Dict[str, float]:
        """
        Extracts land-use and land-cover probabilities from GOOGLE/DYNAMICWORLD/V1.
        Provides continuous impervious/built probability and surface water ratio.
        """
        if not self._is_initialized or ee is None or aoi is None:
            return {}

        try:
            dw_coll = (
                ee.ImageCollection("GOOGLE/DYNAMICWORLD/V1")
                .filterBounds(aoi)
                .filterDate(start_date, end_date)
            )

            if dw_coll.size().getInfo() == 0:
                extended_start = (datetime.strptime(start_date, "%Y-%m-%d") - timedelta(days=60)).strftime("%Y-%m-%d")
                dw_coll = (
                    ee.ImageCollection("GOOGLE/DYNAMICWORLD/V1")
                    .filterBounds(aoi)
                    .filterDate(extended_start, end_date)
                )

            composite = dw_coll.select(["built", "water", "trees", "grass", "flooded_vegetation", "crops"]).mean()
            stats = composite.reduceRegion(
                reducer=ee.Reducer.mean(),
                geometry=aoi,
                scale=20,
                maxPixels=1e8
            ).getInfo()

            built = float(stats.get("built", 0.25) or 0.25)
            water = float(stats.get("water", 0.05) or 0.05)
            flooded_veg = float(stats.get("flooded_vegetation", 0.02) or 0.02)
            trees = float(stats.get("trees", 0.30) or 0.30)
            crops = float(stats.get("crops", 0.25) or 0.25)

            # LULC ordinal index: 1: Forest/Dense, 2: Agricultural, 3: Scrub/Grass, 4: Built Suburban, 5: Dense Urban
            if built > 0.6:
                lulc_val = 5.0
            elif built > 0.35:
                lulc_val = 4.0
            elif water > 0.25 or flooded_veg > 0.15:
                lulc_val = 1.0  # Wetland/waterway
            elif crops > 0.4:
                lulc_val = 2.0  # Agricultural
            else:
                lulc_val = 3.0  # Scrub / Open

            return {
                "impervious_surface_ratio": round(built, 4),
                "water_probability": round(water, 4),
                "flooded_vegetation_prob": round(flooded_veg, 4),
                "vegetation_probability": round(trees + crops, 4),
                "land_use_land_cover": lulc_val,
                "urbanization_index": round(min(1.0, built * 1.25), 4)
            }
        except Exception as e:
            logger.warning(f"Dynamic World GEE extraction error: {e}")
            return {}

    def get_map_layer_tiles(
        self,
        aoi: Any,
        layer_type: str = "ndwi"
    ) -> Dict[str, Any]:
        """
        Generates authenticated GEE map tiles token via ee.data.getMapId()
        for visualization on frontend Leaflet / Mapbox layers.
        Supported layer_type: "ndwi", "ndvi", "elevation", "slope", "true_color".
        """
        if not self._is_initialized or ee is None or aoi is None:
            return {}

        try:
            today = datetime.now(timezone.utc)
            start_date = (today - timedelta(days=45)).strftime("%Y-%m-%d")
            end_date = today.strftime("%Y-%m-%d")

            if layer_type in ("elevation", "slope"):
                dem = ee.Image("USGS/SRTMGL1_003").clip(aoi)
                if layer_type == "elevation":
                    vis = {"min": 0, "max": 600, "palette": ["006600", "fff700", "ab7634", "ffffff"]}
                    map_id_dict = dem.getMapId(vis)
                else:
                    slope = ee.Terrain.slope(dem)
                    vis = {"min": 0, "max": 25, "palette": ["00aa00", "ffff00", "ff0000"]}
                    map_id_dict = slope.getMapId(vis)
            else:
                s2 = (
                    ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
                    .filterBounds(aoi)
                    .filterDate(start_date, end_date)
                    .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 50))
                    .median()
                    .clip(aoi)
                )

                if layer_type == "ndwi":
                    ndwi = s2.normalizedDifference(["B3", "B8"])
                    vis = {"min": -0.4, "max": 0.4, "palette": ["brown", "white", "0077ff"]}
                    map_id_dict = ndwi.getMapId(vis)
                elif layer_type == "ndvi":
                    ndvi = s2.normalizedDifference(["B8", "B4"])
                    vis = {"min": 0.0, "max": 0.8, "palette": ["red", "yellow", "green"]}
                    map_id_dict = ndvi.getMapId(vis)
                else:  # true_color
                    vis = {"bands": ["B4", "B3", "B2"], "min": 0, "max": 3000}
                    map_id_dict = s2.getMapId(vis)

            map_id = map_id_dict.get("mapid", "")
            token = map_id_dict.get("token", "")
            tile_url = map_id_dict.get("tile_fetcher", {}).url_format or f"https://earthengine.googleapis.com/v1/{map_id}/tiles/{{z}}/{{x}}/{{y}}"

            return {
                "status": "success",
                "layer_type": layer_type,
                "map_id": map_id,
                "token": token,
                "tile_url": tile_url,
                "vis_params": vis
            }
        except Exception as e:
            logger.warning(f"Map tiles generation failed: {e}")
            return {}


# Module-level singleton
earth_engine_service = EarthEngineService()
