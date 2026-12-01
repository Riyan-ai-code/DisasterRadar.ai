# DisasterRadar.ai — Complete Codebase Architecture & Knowledge Graph

This document serves as the comprehensive architectural blueprint, component graph, and system walkthrough for **DisasterRadar.ai**. It maps every subsystem, data pipeline, machine learning model, and frontend view to help engineers, contributors, and evaluators deeply understand the codebase.

---

## 1. Executive Summary & Core Mission

**DisasterRadar.ai** is an end-to-end, multi-hazard disaster intelligence and tactical evacuation platform designed to solve four critical emergency management problems:

1. **Hydrological Flood Prediction & Inundation Physics**: Ingests real-time weather and digital elevation models, calculating flood probability and physical standing water depth tiers ($0\text{–}3.5\text{ m}$) across 25 environmental parameters.
2. **Compound Multi-Hazard Modeling**: Bridges tropical cyclone storm tracks (wind, eye coordinates, central pressure) with coastal elevation to predict compounded surge and rainband inundation.
3. **Tactical Evacuation Navigation**: Provides Google Maps-style turn-by-turn voice navigation (Web Speech API) to certified high-ground shelters with road elevation profiles and offline IndexedDB persistence.
4. **Domain-Grounded Disaster Copilot**: Deploys an emergency AI assistant (Google Gemini) backed by a zero-dependency BM25/TF-IDF RAG engine over official NDMA/IMD Standard Operating Procedures (SOPs).

---

## 2. High-Level System Architecture Diagram

```mermaid
graph TD
    subgraph "External Telemetry Sources"
        OM["Open-Meteo Global NWP & Archive<br/>(Rainfall, Temp, Wind, Humidity)"]
        DEM["Copernicus DEM (30m)<br/>(Digital Elevation Data)"]
        GDACS["GDACS API<br/>(Global Tropical Cyclone Events)"]
        RV["RainViewer API<br/>(Live Doppler Radar Tiles)"]
        OSM["OpenStreetMap / OSRM<br/>(Road Graph & High Shelters)"]
    end

    subgraph "Backend Services (FastAPI on Port 8000)"
        CB["Circuit Breakers & Ingestion<br/>(circuit_breaker.py, geospatial_api.py)"]
        CYC["Cyclone Intelligence Engine<br/>(cyclone_ingestion.py, cyclone_intelligence.py)"]
        FE["25-Parameter Hydrological Feature Engine<br/>(feature_engineering.py)"]
        
        subgraph "ML Inference Tier"
            XGB["Native XGBoost Classifier<br/>(models/flood_model.json - 40% Weight)"]
            RF["Native Random Forest Classifier<br/>(models/random_forest_model.json - 60% Weight)"]
            ENS["Super-Stack Meta-Ensemble<br/>(ensemble_predictor.py - 92.5% Acc)"]
        end

        subgraph "GenAI & RAG Tier"
            RAG["Hybrid BM25 + TF-IDF RAG Engine<br/>(nlp_rag_engine.py + data/ndma_imd_sop_corpus.json)"]
            GEM["FloodGuard Copilot<br/>(gemini_assistant.py + Gemini API)"]
        end

        MLOPS["MLOps & Drift Monitor<br/>(mlops_engine.py - PSI & KS Tests)"]
        DB[("SQLite Database<br/>disaster_history.db")]
    end

    subgraph "Frontend Client (React 18 + Vite on Port 5173)"
        DASH["Main Dashboard & Sidebar<br/>(App.jsx, Sidebar.jsx)"]
        PRED["Predict Risk Studio<br/>(PredictRiskView.jsx)"]
        PERF["ML Model Performance Studio<br/>(ModelPerformanceView.jsx)"]
        CYC_VIEW["Tropical Cyclone Monitor<br/>(CycloneMonitorView.jsx)"]
        EVAC["Tactical Evacuation Navigator<br/>(EvacuationRouteView.jsx)"]
        AUDIO["Acoustic Siren & Voice Audio<br/>(evacuationAudio.js)"]
        IDB[("IndexedDB Local Cache<br/>evacuationIndexedDB.js")]
        CHAT["FloodGuard Copilot Chat<br/>(FloodPreventionChatbotView.jsx)"]
    end

    OM --> CB
    DEM --> CB
    GDACS --> CYC
    RV --> DASH
    OSM --> EVAC

    CB --> FE
    FE --> XGB
    FE --> RF
    XGB --> ENS
    RF --> ENS
    CYC --> ENS

    ENS --> DB
    ENS --> PRED
    ENS --> PERF
    CYC --> CYC_VIEW

    RAG --> GEM
    GEM --> CHAT

    ENS --> MLOPS
    EVAC --> AUDIO
    EVAC --> IDB
```

---

## 3. Subsystem Breakdown & Code Mapping

### Subsystem A: The 25-Parameter Hydrological Feature Pipeline
* **Primary Code**: `backend/services/feature_engineering.py`
* **How It Works**:
  1. Accepts user coordinates or manual telemetry (`latitude`, `longitude`, `rainfall24h`, `rainfall72h`, `elevation`, `humidity`, `pressure`).
  2. Runs **physical transfer functions** if secondary parameters are unmeasured. For example:
     * **Topographic Wetness Index (TWI)**: Calculated as $\ln(a / \tan\beta)$, modeling how gravity drains water into local hollows.
     * **Drainage Stress**: Ratio of runoff demand against municipal canal throughput.
     * **Ponding Hazard**: Compound metric factoring depression slope, flow accumulation, and distance to storm drains.
  3. Outputs the canonical 25-feature vector structured across four thematic pillars:
     * **Hydrology & Storm (55%)**: `rainfall_72h`, `drainage_stress`, `precip_ratio`, `rainfall_24h`, `ponding_hazard`, `rainfall_1h`, `rainfall_3h`, `soil_moisture`, `water_level`.
     * **Urban Infrastructure (20%)**: `drainage_capacity`, `urbanization_index`, `infrastructure_decay`, `disaster_unpreparedness`, `impervious_surface_ratio`, `distance_to_drain`, `drainage_density`, `land_use_land_cover`.
     * **Topography & Terrain (15%)**: `slope`, `elevation`, `twi`, `flow_accumulation`, `distance_to_river`.
     * **Spectral & Canopy (10%)**: `ndwi`, `water_contrast`, `ndvi`.

### Subsystem B: Super-Stack ML Ensemble & Physics Inundation
* **Primary Code**:
  * `backend/services/predictor.py` (XGBoost Engine)
  * `backend/services/rf_predictor.py` (Random Forest Native Traverser)
  * `backend/services/ensemble_predictor.py` (Soft-Voting Meta-Ensemble)
* **Model Serialization**:
  * `models/flood_model.json` (XGBoost, 140 trees, native JSON).
  * `models/random_forest_model.json` (Random Forest, 80 trees, native JSON).
  * Zero pickle dependencies to avoid arbitrary code execution vulnerabilities.
* **Why 60% RF + 40% XGBoost**:
  * Random Forest (Bagging) reduces variance and provides high recall on unseen terrain without overreacting to noisy rain gauge spikes.
  * XGBoost (Boosting) provides sharp gradient separation on borderline cloudburst events.
  * Physical Relief Bound: If 24h rain is 0mm and 72h rain $\le 2$mm, operational probability is hard-capped to prevent spontaneous false alarms.
* **Inundation Depth Physics (`calculate_inundation_physics`)**:
  * **Tier 0 (Surface Runoff)**: $< 5\text{ cm}$. Safe transit.
  * **Tier 1 (Ankle Depth)**: $5\text{–}15\text{ cm}$. Road shoulders pool; driving vigilance required.
  * **Tier 2 (Knee Depth)**: $15\text{–}60\text{ cm}$. Passenger vehicles float/stall; swift street currents.
  * **Tier 3 (Waist / Structural Submergence)**: $> 60\text{ cm}$ up to $3.5\text{ m}$. Mandatory vertical evacuation to concrete roofs.

### Subsystem C: Tropical Cyclone & Compound Coastal Multi-Hazard
* **Primary Code**: `backend/services/cyclone_ingestion.py`, `backend/services/cyclone_intelligence.py`
* **How It Works**:
  1. Polling GDACS TC feed every 300 seconds for active storms globally.
  2. Parses cyclone coordinates, central pressure ($hPa$), maximum sustained winds ($km/h$), and Saffir-Simpson category (Cat 1–5).
  3. Projects radial wind buffer rings ($R_{64kt}, R_{50kt}, R_{34kt}$) and calculates distance to monitored coastal population centers.
  4. Bridges cyclonic rainbands into the flood model and calculates compound outfall backwater (when storm surge prevents river outflow into the sea).

### Subsystem D: Tactical Evacuation Navigator & Survival Audio
* **Primary Code**:
  * `frontend/src/components/EvacuationRouteView.jsx`
  * `frontend/src/services/evacuationAudio.js`
  * `frontend/src/services/evacuationIndexedDB.js`
* **How It Works**:
  1. **Google Maps-Style Navigation HUD**:
     * Floating maneuver card displaying next turn icon, street name, and countdown distance (`In 180 m`).
     * Real-time road elevation cross-section graph highlighting low flood dips ($< 10\text{ m}$ MSL).
     * Animated directional arrow puck advancing along route waypoints with automatic map panning.
  2. **Multi-Modal Egress Modes**:
     * 🚶 Foot / Wading ($5\text{ km/h}$, max flood clearance $15\text{ cm}$).
     * 🚗 Passenger Car ($32\text{ km/h}$, max flood clearance $20\text{ cm}$).
     * 🛻 4x4 Rescue Truck ($42\text{ km/h}$, clearance up to $50\text{ cm}$).
     * 🚤 Swift-Water Boat ($12\text{ km/h}$, water corridors).
  3. **Voice Guidance & Survival Beacon**:
     * `window.speechSynthesis` speaks turn instructions aloud.
     * Web Audio API generates a dual-frequency $3.2\text{ kHz} / 1.8\text{ kHz}$ acoustic siren to signal rescue boats through torrential rain.
  4. **Offline IndexedDB Persistence**:
     * Automatically writes shelters and route waypoints into local browser `IndexedDB`. If the user loses cell connectivity during a storm, the app continues full turn-by-turn guidance.

### Subsystem E: Domain-Grounded Copilot & SOP RAG
* **Primary Code**:
  * `backend/services/gemini_assistant.py`
  * `backend/services/nlp_rag_engine.py`
  * `data/ndma_imd_sop_corpus.json`
* **How It Works**:
  1. Zero-dependency hybrid **BM25 + TF-IDF cosine similarity** searches official NDMA/IMD emergency standard operating procedures.
  2. Injects relevant SOP sections into Google Gemini's prompt context along with real-time location telemetry.
  3. Domain boundary rules prevent the AI from generating software code or off-topic conversational drift, ensuring strict adherence to civil defense directives.
  4. Regex and gazetteer NER automatically parses stranded victim counts, medical vulnerabilities, and quantitative water depths from raw social media distress posts.

---

## 4. Frontend View to Backend API Mapping

| Frontend View Component | UI Purpose | Backend API Endpoint | Backend Service File |
| :--- | :--- | :--- | :--- |
| `PredictRiskView.jsx` | Telemetry input form, live GPS lookup, stress-test simulation | `POST /api/predict`<br/>`POST /api/predict/compare`<br/>`POST /api/predict/stress` | `predictor.py`<br/>`ensemble_predictor.py` |
| `ModelPerformanceView.jsx` | Confusion matrix, ROC/PR curves, 25-feature SHAP bars | `GET /api/model/detailed-analytics` | `main.py` (reads `metrics.json`, `shap_importance_report.json`) |
| `CycloneMonitorView.jsx` | Global tropical storm tracks, radial buffers, coastal bridge | `GET /api/cyclone/active-events`<br/>`GET /api/cyclone/compound-risk` | `cyclone_ingestion.py`<br/>`cyclone_intelligence.py` |
| `EvacuationRouteView.jsx` | Google Maps navigation, high-ground shelters, distress beacon | `GET /api/geospatial/shelters`<br/>`POST /api/alerts/authority/transmit` | `geospatial_api.py`<br/>`alerts_service.py` |
| `FloodPreventionChatbotView.jsx` | Grounded AI copilot chat interface | `POST /api/chat/assistant`<br/>`GET /api/rag/briefing` | `gemini_assistant.py`<br/>`nlp_rag_engine.py` |
| `AlertsReportsView.jsx` | Multi-hazard alert feed, CAP 1.2 generation, PDF reports | `GET /api/alerts`<br/>`GET /api/reports/disaster-briefing` | `alerts_service.py`<br/>`database.py` |
| `HistoricalDataView.jsx` | Audit logs of prior inferences and ground-truth validation | `GET /api/predictions/recent` | `database.py` (SQLite `disaster_history.db`) |

---

## 5. Quick Verification & Execution Guide

### Starting the Backend:
```powershell
cd backend
python main.py
# Runs FastAPI on http://localhost:8000
# Interactive Swagger Documentation: http://localhost:8000/docs
```

### Starting the Frontend:
```powershell
cd frontend
npm run dev
# Runs Vite dev server on http://localhost:5173
```

### Running Model Retraining & SHAP Attribution:
```powershell
python src/models/train_25_features_shap.py
# Generates flood_model.json, random_forest_model.json, metrics.json, and shap_importance_report.json
```

