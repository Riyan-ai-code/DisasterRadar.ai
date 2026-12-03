"""
Phase 6: NLP SOS / Distress Intelligence & NDMA/IMD Disaster Knowledge RAG Engine
=================================================================================
Provides:
1. Social Media / Emergency SOS Distress Post Classification (`LIFE_THREATENING_SOS`,
   `URGENT_EVACUATION_REQUEST`, `INFRASTRUCTURE_HAZARD_REPORT`, `INFORMATIONAL_STATUS_UPDATE`).
2. Domain-Specific Named Entity Recognition (NER) for extracting:
   - Stranded victim locations (districts, wards, roads, landmarks, GPS coordinates)
     with automatic Indian Flood/Cyclone Gazetteer coordinate resolution.
   - Vulnerable populations (infants, pregnant women, elderly, medical/oxygen/dialysis).
   - Quantitative water depth estimates (`feet`, `meters`, `neck-deep`, `waist-deep` -> `cm`).
   - Critical hazard entities (live wires, rooftop trapping, storm surge, embankment breach).
3. Automated Multi-Factor Urgency Scoring (0-100) & NDRF Triage Priority (`CRITICAL_P1` to `LOW_P4`).
4. Hybrid TF-IDF Cosine + BM25 Vector Retrieval-Augmented Generation (RAG) over official
   NDMA, IMD RSMC New Delhi, INCOIS, and NDRF Standard Operating Procedures (SOPs).
"""

import json
import math
import os
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import importlib.util
import numpy as np

_FAISS_AVAILABLE = importlib.util.find_spec("faiss") is not None

try:
    from sklearn.feature_extraction.text import TfidfVectorizer
    _SKLEARN_AVAILABLE = True
except ImportError:
    TfidfVectorizer: Any = None
    _SKLEARN_AVAILABLE = False

_CHROMA_AVAILABLE = importlib.util.find_spec("chromadb") is not None

try:
    from qdrant_client import QdrantClient
    from qdrant_client.models import (
        Distance,
        FieldCondition,
        Filter,
        MatchAny,
        MatchValue,
        PayloadSchemaType,
        PointStruct,
        VectorParams,
    )
    _QDRANT_AVAILABLE = True
except ImportError:
    QdrantClient: Any = None
    Distance: Any = None
    FieldCondition: Any = None
    Filter: Any = None
    MatchAny: Any = None
    MatchValue: Any = None
    PayloadSchemaType: Any = None
    PointStruct: Any = None
    VectorParams: Any = None
    _QDRANT_AVAILABLE = False

SOP_CORPUS_PATH = (
    Path(__file__).resolve().parent.parent / "data" / "ndma_imd_sop_corpus.json"
)
VECTOR_STORE_DIR = (
    Path(__file__).resolve().parent.parent / "data" / "vector_store"
)

_FAISS_INDEX_CACHE: Dict[str, Any] = {}
_CHROMA_COLLECTION_CACHE: Any = None
_QDRANT_BUNDLE_CACHE: Any = None
_ST_MODEL_CACHE: Any = False  # False = uninitialized, None = unavailable, SentenceTransformer = loaded
_INDEX_GENERATION: int = 0  # Incremented on every ingestion/deletion so response caches auto-invalidate


def get_index_generation() -> int:
    """Monotonic counter of index mutations; used as part of RAG response-cache keys."""
    return _INDEX_GENERATION

# Gazetteer of Indian Flood & Cyclone Hotspots for NER Coordinate Resolution
INDIAN_DISASTER_GAZETTEER: Dict[str, Tuple[float, float, str]] = {
    "narsapur": (16.435, 81.696, "Narsapur, West Godavari, Andhra Pradesh"),
    "kakinada": (16.989, 82.247, "Kakinada, Andhra Pradesh"),
    "yanam": (16.733, 82.217, "Yanam, Puducherry (Godavari Delta)"),
    "machilipatnam": (16.187, 81.138, "Machilipatnam, Krishna, Andhra Pradesh"),
    "bapatla": (15.904, 80.467, "Bapatla Coast, Andhra Pradesh"),
    "visakhapatnam": (17.686, 83.218, "Visakhapatnam, Andhra Pradesh"),
    "konaseema": (16.580, 82.010, "Amalapuram / Konaseema Delta, Andhra Pradesh"),
    "chennai": (13.082, 80.270, "Chennai Metropolitan, Tamil Nadu"),
    "velachery": (12.975, 80.220, "Velachery, Chennai, Tamil Nadu"),
    "tambaram": (12.924, 80.100, "Tambaram, Chennai, Tamil Nadu"),
    "ennore": (13.216, 80.320, "Ennore Creek, Chennai, Tamil Nadu"),
    "cuddalore": (11.748, 79.771, "Cuddalore Coast, Tamil Nadu"),
    "nagapattinam": (10.767, 79.844, "Nagapattinam, Tamil Nadu"),
    "puri": (19.813, 85.831, "Puri Coast, Odisha"),
    "paradip": (20.264, 86.670, "Paradip Port, Jagatsinghpur, Odisha"),
    "balasore": (21.493, 86.933, "Balasore, Odisha"),
    "bhadrak": (21.057, 86.496, "Bhadrak / Dhamra, Odisha"),
    "ganjam": (19.387, 85.051, "Ganjam / Gopalpur, Odisha"),
    "sundarbans": (21.850, 88.420, "Sundarbans, South 24 Parganas, West Bengal"),
    "sagar island": (21.653, 88.075, "Sagar Island, West Bengal"),
    "digha": (21.622, 87.521, "Digha, Purba Medinipur, West Bengal"),
    "kolkata": (22.572, 88.363, "Kolkata Metropolitan, West Bengal"),
    "kharupetia": (26.518, 92.138, "Kharupetia, Darrang, Assam"),
    "guwahati": (26.144, 91.736, "Guwahati, Kamrup, Assam"),
    "silchar": (24.833, 92.778, "Silchar, Barak Valley, Assam"),
    "dibrugarh": (27.472, 94.912, "Dibrugarh, Brahmaputra Basin, Assam"),
    "mira bhayandar": (19.295, 72.854, "Mira Bhayandar (MBMC), Maharashtra"),
    "bhayandar": (19.301, 72.851, "Bhayandar West / Rai Creek, Maharashtra"),
    "mira road": (19.281, 72.873, "Mira Road / Shanti Nagar, Maharashtra"),
    "mumbai": (19.076, 72.877, "Mumbai Metropolitan, Maharashtra"),
    "kurla": (19.072, 72.879, "Kurla / Mithi River, Mumbai, Maharashtra"),
    "alibaug": (18.641, 72.872, "Alibaug, Raigad, Maharashtra"),
    "jakhau": (23.220, 68.720, "Jakhau Port, Kutch, Gujarat"),
    "kutch": (23.242, 69.666, "Kachchh, Gujarat"),
    "porbandar": (21.641, 69.629, "Porbandar Coast, Gujarat"),
    "bengaluru": (12.971, 77.594, "Bengaluru Urban, Karnataka"),
    "bellandur": (12.930, 77.678, "Bellandur / Outer Ring Road, Bengaluru"),
    "khammam": (17.247, 80.151, "Khammam, Telangana"),
    "aswaraopeta": (17.245, 81.135, "Aswaraopeta, Bhadradri Kothagudem, Telangana"),
    "hyderabad": (17.385, 78.486, "Hyderabad, Telangana"),
    "mangaluru": (12.914, 74.856, "Mangaluru Coast, Karnataka"),
    "kochi": (9.931, 76.267, "Kochi / Ernakulam, Kerala"),
}

# Pre-seeded realistic Indian SOS / Distress Queue
_LIVE_SOS_TRIAGE_QUEUE: List[Dict[str, Any]] = []


def invalidate_rag_indices() -> None:
    """Clears cached FAISS, ChromaDB, and Qdrant indices so mutations synchronize immediately."""
    global _CHROMA_COLLECTION_CACHE, _QDRANT_BUNDLE_CACHE, _INDEX_GENERATION
    _FAISS_INDEX_CACHE.clear()
    _CHROMA_COLLECTION_CACHE = None
    _QDRANT_BUNDLE_CACHE = None
    _INDEX_GENERATION += 1


try:
    from services.rag_ingestion import (
        load_ingested_chunks_as_corpus_docs,
        register_index_sync_callback,
    )
    register_index_sync_callback(invalidate_rag_indices)
except Exception:
    load_ingested_chunks_as_corpus_docs: Any = None


def load_sop_corpus() -> List[Dict[str, Any]]:
    """
    Loads real ingested PDF/document chunks from rag_registry.db when available;
    falls back to ndma_imd_sop_corpus.json only when the registry is empty.
    """
    if load_ingested_chunks_as_corpus_docs is not None:
        try:
            ingested_docs = load_ingested_chunks_as_corpus_docs()
            if ingested_docs:
                return ingested_docs
        except Exception:
            pass

    if SOP_CORPUS_PATH.exists():
        with open(SOP_CORPUS_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    return []


def _tokenize(text: str) -> List[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def extract_disaster_ner_entities(
    text: str,
    default_location: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Domain-specific Named Entity Recognition (NER) for disaster SOS messages.
    Extracts stranded locations, GPS coordinates, water depth in cm, people count,
    vulnerable groups, and specific physical hazard triggers.
    """
    t_lower = text.lower()

    # 1. Extract explicit GPS coordinates if present (e.g. "16.43, 81.69")
    coord_match = re.search(
        r"(\d{1,2}\.\d{2,6})\s*[°nNsS,\s]+\s*(\d{2,3}\.\d{2,6})", text
    )
    resolved_lat: Optional[float] = None
    resolved_lon: Optional[float] = None
    extracted_locations: List[str] = []

    if coord_match:
        try:
            resolved_lat = float(coord_match.group(1))
            resolved_lon = float(coord_match.group(2))
            extracted_locations.append(f"GPS ({resolved_lat:.3f}°N, {resolved_lon:.3f}°E)")
        except ValueError:
            pass

    # 2. Gazetteer place-name matching
    for key, (lat, lon, full_label) in INDIAN_DISASTER_GAZETTEER.items():
        if re.search(r"\b" + re.escape(key) + r"\b", t_lower):
            if full_label not in extracted_locations:
                extracted_locations.append(full_label)
            if resolved_lat is None:
                resolved_lat, resolved_lon = lat, lon

    # 3. Regex pattern extraction for street/ward/landmark phrases ("near X", "at Ward Y", "Sector Z")
    landmark_patterns = [
        r"\b(?:Ward|Sector|Block|Phase|NH|SH)\s*[-]?\s*\d+[A-Za-z]?\b",
        r"\b(?:near|at|in|behind|opposite)\s+([A-Z][A-Za-z0-9\s]{2,26}?)(?=[,.;!]|and\b|with\b|water\b|please\b|$)",
    ]
    for pat in landmark_patterns:
        for m in re.finditer(pat, text):
            cand = m.group(0).strip()
            if len(cand) >= 4 and cand not in extracted_locations:
                extracted_locations.append(cand)

    if not extracted_locations and default_location:
        extracted_locations.append(default_location)
        for key, (lat, lon, _) in INDIAN_DISASTER_GAZETTEER.items():
            if key in default_location.lower():
                resolved_lat, resolved_lon = lat, lon
                break

    if resolved_lat is None:
        resolved_lat, resolved_lon = 16.435, 81.696  # Default coastal crisis reference

    # 4. Extract Water Depth Mentions & convert to cm
    water_depth_cm = 0.0
    depth_mentions: List[str] = []

    ft_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:ft|feet|foot)\b", t_lower)
    m_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:m|meter|meters|metres)\b", t_lower)
    cm_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:cm|centimeters)\b", t_lower)

    if ft_match:
        val_ft = float(ft_match.group(1))
        water_depth_cm = max(water_depth_cm, round(val_ft * 30.48, 1))
        depth_mentions.append(f"{val_ft} ft (~{water_depth_cm:.0f} cm)")
    if m_match:
        val_m = float(m_match.group(1))
        if val_m <= 15.0:  # sanity bound for water depth vs distance
            water_depth_cm = max(water_depth_cm, round(val_m * 100.0, 1))
            depth_mentions.append(f"{val_m} m ({val_m * 100:.0f} cm)")
    if cm_match:
        val_cm = float(cm_match.group(1))
        water_depth_cm = max(water_depth_cm, round(val_cm, 1))
        depth_mentions.append(f"{val_cm:.0f} cm")

    qualitative_depths = [
        ("neck deep", 145.0, "Neck-deep water (~145 cm)"),
        ("neck-deep", 145.0, "Neck-deep water (~145 cm)"),
        ("chest deep", 120.0, "Chest-deep water (~120 cm)"),
        ("chest-deep", 120.0, "Chest-deep water (~120 cm)"),
        ("waist deep", 90.0, "Waist-deep water (~90 cm)"),
        ("waist-deep", 90.0, "Waist-deep water (~90 cm)"),
        ("knee deep", 50.0, "Knee-deep water (~50 cm)"),
        ("first floor", 280.0, "Reaching 1st Floor (~280 cm)"),
        ("rooftop", 250.0, "Submerging ground story / Rooftop refuge (~250 cm)"),
        ("ground floor submerged", 180.0, "Ground floor submerged (~180 cm)"),
        ("entering house", 45.0, "Entering ground floor (~45 cm)"),
    ]
    for phrase, cm_val, label in qualitative_depths:
        if phrase in t_lower:
            water_depth_cm = max(water_depth_cm, cm_val)
            depth_mentions.append(label)

    # 5. Extract Vulnerable Groups
    vulnerable_groups: List[str] = []
    vuln_rules = [
        (["baby", "infant", "newborn", "toddler", "children", "child", "kids"], "Infants / Children"),
        (["pregnant", "maternity", "labor", "expecting mother"], "Pregnant Woman"),
        (["elderly", "senior", "grandmother", "grandfather", "old age", "80 yr", "75 yr", "bedridden"], "Elderly / Bedridden"),
        (["dialysis", "oxygen", "ventilator", "insulin", "heart patient", "cardiac", "medical", "icu", "hospital"], "Critical Medical / Life-Support"),
        (["disabled", "wheelchair", "paralyzed", "handicapped"], "Person with Disability"),
        (["cattle", "cows", "buffalo", "livestock", "pets", "dogs"], "Stranded Livestock / Animals"),
    ]
    for kw_list, group_label in vuln_rules:
        if any(k in t_lower for k in kw_list):
            vulnerable_groups.append(group_label)

    # 6. Estimate number of stranded people
    people_count = 1
    ppl_match = re.search(
        r"(\d+)\s*(?:people|persons|family members|residents|villagers|adults|children|kids|stranded|trapped)",
        t_lower,
    )
    if ppl_match:
        people_count = max(1, min(500, int(ppl_match.group(1))))
    elif "family" in t_lower:
        people_count = 4

    # 7. Extract Hazard Entities
    hazard_entities: List[str] = []
    hazard_rules = [
        (["roof", "rooftop", "terrace", "attic"], "Rooftop / Vertical Trapping"),
        (["live wire", "electric", "transformer", "spark", "shock", "power line", "pole fallen"], "Electrocution / Downed Power Line"),
        (["cyclone", "arnab", "michaung", "remal", "gale", "storm surge", "tidal surge"], "Cyclone Gale & Storm Surge"),
        (["breach", "embankment", "bund", "dam release", "spillway"], "Embankment Breach / Flash Surge"),
        (["car", "vehicle", "bus", "underpass", "stalled", "submerged car"], "Submerged Vehicle / Underpass Trap"),
        (["no food", "no drinking water", "starving", "dehydration"], "Acute Water / Ration Depletion"),
    ]
    for kw_list, h_label in hazard_rules:
        if any(k in t_lower for k in kw_list):
            hazard_entities.append(h_label)

    return {
        "extractedLocations": extracted_locations or ["Unspecified Sector (Pending GPS Ping)"],
        "resolvedLatitude": round(resolved_lat, 4) if resolved_lat is not None else None,
        "resolvedLongitude": round(resolved_lon, 4) if resolved_lon is not None else None,
        "vulnerableGroups": vulnerable_groups,
        "strandedPeopleCount": people_count,
        "waterDepthMentions": depth_mentions or ["Not explicitly stated"],
        "estimatedWaterDepthCm": water_depth_cm,
        "hazardEntities": hazard_entities or ["Surface Flood / Heavy Rain"],
    }


def classify_sos_distress_post(
    text: str,
    default_location: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Classifies a citizen or social media post into an operational SOS category,
    extracts NER entities, computes a 0-100 automated urgency score, assigns an
    NDRF/SDRF triage priority tier, and links the matching NDMA/IMD SOP protocol.
    """
    t_lower = text.lower()
    ner = extract_disaster_ner_entities(text, default_location=default_location)

    # Score components
    base_life_safety = 15.0
    if any(k in t_lower for k in ["trapped", "stranded", "sos", "help", "save", "drowning", "rescue", "urgent", "emergency"]):
        base_life_safety += 32.0
    if any(k in t_lower for k in ["roof", "rooftop", "terrace", "attic", "neck deep", "chest deep", "submerged"]):
        base_life_safety += 22.0

    depth_cm = ner["estimatedWaterDepthCm"]
    depth_score = min(20.0, (depth_cm / 150.0) * 20.0)

    vuln_score = min(22.0, len(ner["vulnerableGroups"]) * 9.5)
    if "Critical Medical / Life-Support" in ner["vulnerableGroups"]:
        vuln_score = min(25.0, vuln_score + 10.0)

    hazard_score = min(18.0, len(ner["hazardEntities"]) * 7.0)
    if "Electrocution / Downed Power Line" in ner["hazardEntities"]:
        hazard_score = min(20.0, hazard_score + 8.0)

    raw_urgency = base_life_safety + depth_score + vuln_score + hazard_score

    # Determine Category & Clamp Urgency Score
    if (
        raw_urgency >= 72.0
        or "Critical Medical / Life-Support" in ner["vulnerableGroups"]
        or "Rooftop / Vertical Trapping" in ner["hazardEntities"]
        or depth_cm >= 110.0
    ):
        category = "LIFE_THREATENING_SOS"
        urgency_score = round(min(99.5, max(78.0, raw_urgency)), 1)
        priority_tier = "CRITICAL_P1"
        dispatch_sla = "Immediate Dispatch (< 30 mins)"
    elif (
        raw_urgency >= 48.0
        or any(k in t_lower for k in ["evacuate", "boat", "shelter", "entering house", "stranded", "waterlogging"])
        or depth_cm >= 40.0
    ):
        category = "URGENT_EVACUATION_REQUEST"
        urgency_score = round(min(77.5, max(52.0, raw_urgency)), 1)
        priority_tier = "HIGH_P2"
        dispatch_sla = "Urgent Dispatch (< 90 mins)"
    elif any(k in t_lower for k in ["pole", "wire", "transformer", "tree fallen", "road blocked", "bridge", "culvert"]):
        category = "INFRASTRUCTURE_HAZARD_REPORT"
        urgency_score = round(min(68.0, max(42.0, raw_urgency)), 1)
        priority_tier = "MODERATE_P3"
        dispatch_sla = "Engineering / DISCOM Crew (< 3 hours)"
    else:
        category = "INFORMATIONAL_STATUS_UPDATE"
        urgency_score = round(min(39.0, max(12.0, raw_urgency * 0.6)), 1)
        priority_tier = "LOW_P4"
        dispatch_sla = "Routine Monitoring Log"

    # Recommend specific rescue asset
    if "Electrocution / Downed Power Line" in ner["hazardEntities"]:
        rescue_asset = "DISCOM 11kV Feeder Isolation Crew + Insulated Rescue Boat"
    elif "Critical Medical / Life-Support" in ner["vulnerableGroups"]:
        rescue_asset = "NDRF Paramedic Inflatable Boat (IRB) + ALS Ambulance Staging"
    elif "Rooftop / Vertical Trapping" in ner["hazardEntities"] or depth_cm >= 120.0:
        rescue_asset = "NDRF Motorized Inflatable Boat (IRB) / Winch Helicopter Sortie"
    elif category == "URGENT_EVACUATION_REQUEST":
        rescue_asset = "SDRF High-Clearance Flood Rescue Truck / Shallow-Draft Boat"
    elif category == "INFRASTRUCTURE_HAZARD_REPORT":
        rescue_asset = "Municipal NDRF Tree/Culvert Clearance & Traffic Barricade Unit"
    else:
        rescue_asset = "DEOC Automated Weather & Telemetry Watch"

    # Retrieve top matching official SOP via RAG
    rag_res = retrieve_sop_knowledge_rag(query=text, top_k=1)
    matched_sop = rag_res["retrievedDocuments"][0] if rag_res["retrievedDocuments"] else None

    score_breakdown = [
        {"factor": "Life-Safety & Entrapment Signal", "points": round(base_life_safety, 1)},
        {"factor": f"Water Depth Severity ({depth_cm:.0f} cm)", "points": round(depth_score, 1)},
        {"factor": f"Vulnerable Groups ({len(ner['vulnerableGroups'])})", "points": round(vuln_score, 1)},
        {"factor": f"Compound Hazard Triggers ({len(ner['hazardEntities'])})", "points": round(hazard_score, 1)},
    ]

    return {
        "rawText": text,
        "classification": category,
        "urgencyScore": urgency_score,
        "triagePriority": priority_tier,
        "dispatchSla": dispatch_sla,
        "recommendedRescueAsset": rescue_asset,
        "nerEntities": ner,
        "scoreBreakdown": score_breakdown,
        "matchedOfficialSop": {
            "docId": matched_sop["docId"],
            "manualTitle": matched_sop["manualTitle"],
            "sectionRef": matched_sop["sectionRef"],
            "primaryDirective": matched_sop["officialDirectives"][0],
        }
        if matched_sop
        else None,
        "analyzedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def _build_doc_text(doc: Dict[str, Any]) -> str:
    return (
        f"{doc['manual_title']} {doc['section_ref']} {doc['hazard_category']} "
        f"{' '.join(doc.get('keywords', []))} {doc['summary']} "
        f"{' '.join(doc.get('official_directives', []))}"
    )


def _bm25_rank_corpus(
    query: str,
    corpus: List[Dict[str, Any]],
    k1: float = 1.5,
    b: float = 0.75,
) -> List[Tuple[str, float]]:
    """
    Okapi BM25 lexical ranker over the corpus.
    Captures exact disaster codes, section numbers, equipment names, and acronyms.
    """
    q_tokens = _tokenize(query)
    if not q_tokens or not corpus:
        return [(d["doc_id"], 0.0) for d in corpus]

    doc_tokens_list: List[List[str]] = []
    df_counter: Counter = Counter()
    total_len = 0
    for doc in corpus:
        tokens = _tokenize(_build_doc_text(doc))
        doc_tokens_list.append(tokens)
        total_len += len(tokens)
        for t in set(tokens):
            df_counter[t] += 1

    n_docs = len(corpus)
    avgdl = max(1.0, total_len / n_docs)
    scores: List[Tuple[str, float]] = []

    for doc, tokens in zip(corpus, doc_tokens_list):
        tf = Counter(tokens)
        dl = len(tokens)
        bm25_score = 0.0
        for term in q_tokens:
            df = df_counter.get(term, 0)
            if df == 0:
                continue
            idf = math.log((n_docs - df + 0.5) / (df + 0.5) + 1.0)
            freq = tf.get(term, 0)
            denom = freq + k1 * (1.0 - b + b * (dl / avgdl))
            if denom > 0:
                bm25_score += idf * ((freq * (k1 + 1.0)) / denom)
        scores.append((doc["doc_id"], bm25_score))

    scores.sort(key=lambda x: x[1], reverse=True)
    return scores


def _reciprocal_rank_fusion(
    semantic_ranked_ids: List[str],
    bm25_ranked_ids: List[str],
    k: int = 60,
) -> Dict[str, float]:
    """
    Reciprocal Rank Fusion (RRF): merges dense vector rankings with BM25 lexical rankings
    without requiring fragile score-scale calibration.
    """
    rrf_scores: Dict[str, float] = {}
    for rank, doc_id in enumerate(semantic_ranked_ids, start=1):
        rrf_scores[doc_id] = rrf_scores.get(doc_id, 0.0) + (1.0 / (k + rank))
    for rank, doc_id in enumerate(bm25_ranked_ids, start=1):
        rrf_scores[doc_id] = rrf_scores.get(doc_id, 0.0) + (1.0 / (k + rank))
    return rrf_scores


def _rerank_and_deduplicate(
    query: str,
    candidates: List[Tuple[Dict[str, Any], float, float]],
    top_k: int,
) -> List[Dict[str, Any]]:
    """
    Stage-2 Reranker + Near-Duplicate Suppression:
    Combines RRF fusion score, query-term coverage, bigram phrase match, and keyword boost,
    then suppresses near-identical overlapping chunks (Jaccard > 0.78).
    """
    q_tokens = _tokenize(query)
    q_set = set(q_tokens)
    q_bigrams = set(zip(q_tokens, q_tokens[1:])) if len(q_tokens) >= 2 else set()

    reranked: List[Tuple[Dict[str, Any], float, set]] = []
    for doc, rrf_score, vec_sim in candidates:
        doc_tokens = _tokenize(_build_doc_text(doc))
        doc_set = set(doc_tokens)
        doc_bigrams = set(zip(doc_tokens, doc_tokens[1:])) if len(doc_tokens) >= 2 else set()

        term_cov = (len(q_set & doc_set) / max(1, len(q_set))) if q_set else 0.0
        bigram_cov = (len(q_bigrams & doc_bigrams) / max(1, len(q_bigrams))) if q_bigrams else 0.0
        kw_matches = sum(1 for kw in doc.get("keywords", []) if kw.lower() in query.lower())
        kw_boost = min(0.25, kw_matches * 0.08)

        # Normalize RRF (max ~ 2/61 = 0.0328) into [0, 1] and blend with rerank signals
        rrf_norm = min(1.0, rrf_score * 30.5)
        combined = min(0.99, max(0.18, 0.42 * rrf_norm + 0.25 * max(0.0, vec_sim) + 0.20 * term_cov + 0.13 * bigram_cov + kw_boost))
        reranked.append((doc, round(combined, 3), doc_set))

    reranked.sort(key=lambda x: x[1], reverse=True)

    selected: List[Dict[str, Any]] = []
    selected_sets: List[set] = []
    for doc, final_score, doc_set in reranked:
        is_dup = False
        for prev_set in selected_sets:
            union_sz = len(doc_set | prev_set)
            if union_sz > 0 and (len(doc_set & prev_set) / union_sz) > 0.78:
                is_dup = True
                break
        if is_dup and len(reranked) > top_k:
            continue

        selected.append({
            "docId": doc["doc_id"],
            "manualTitle": doc["manual_title"],
            "sectionRef": doc["section_ref"],
            "authority": doc["authority"],
            "hazardCategory": doc["hazard_category"],
            "accessRole": doc.get("access_role", "PUBLIC"),
            "tenantId": doc.get("tenant_id", "default"),
            "similarityScore": final_score,
            "summary": doc["summary"],
            "officialDirectives": [doc["parent_text"]] if doc.get("parent_text") else doc["official_directives"],
            "parentExpanded": bool(doc.get("parent_text")),
        })
        selected_sets.append(doc_set)
        if len(selected) >= max(1, top_k):
            break

    return selected


def _get_neural_embedder():
    """
    Loads cached SentenceTransformer (all-MiniLM-L6-v2, 384-dim) when USE_NEURAL_EMBEDDINGS is enabled.
    Uses local_files_only=True so offline/sandboxed runs never hang; falls back to TF-IDF if uncached.
    """
    global _ST_MODEL_CACHE
    if os.environ.get("USE_NEURAL_EMBEDDINGS", "False").lower() not in ("1", "true", "yes"):
        return None
    if _ST_MODEL_CACHE is not False:
        return _ST_MODEL_CACHE
    try:
        from sentence_transformers import SentenceTransformer

        model_name = os.environ.get("EMBEDDING_MODEL", "all-MiniLM-L6-v2").strip()
        local_only = os.environ.get("APP_ENV", "development").lower() != "production"
        model = SentenceTransformer(model_name, local_files_only=local_only)
        _ST_MODEL_CACHE = model
        return model
    except Exception:
        _ST_MODEL_CACHE = None
        return None


def compress_context_to_token_budget(
    query: str,
    docs: List[Dict[str, Any]],
    max_tokens: int = 1200,
) -> Tuple[str, int]:
    """
    Extractive context compression & token-budget optimization:
    Ranks sentences from retrieved chunks by query-term overlap and packs them
    within max_tokens so downstream LLM prompts stay focused and cost-efficient.
    """
    q_set = set(_tokenize(query))
    parts: List[str] = []
    used_tokens = 0
    for d in docs:
        raw_text = " ".join(d.get("officialDirectives") or [d.get("summary", "")])
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", raw_text) if s.strip()]
        if not sentences:
            continue
        scored_sents = sorted(
            sentences,
            key=lambda s: len(q_set & set(_tokenize(s))),
            reverse=True,
        )
        kept = scored_sents[:3] if len(scored_sents) > 3 else scored_sents
        block = f"[{d['docId']}] " + " ".join(kept)
        block_tokens = max(1, len(block.split()))
        if used_tokens + block_tokens > max_tokens and parts:
            remaining = max(16, max_tokens - used_tokens)
            block = " ".join(block.split()[:remaining])
            parts.append(block)
            used_tokens += len(block.split())
            break
        parts.append(block)
        used_tokens += block_tokens
    return "\n\n".join(parts), used_tokens


def _vectorize_corpus(corpus: List[Dict[str, Any]]):
    """
    Computes L2-normalized 384-dim dense vectors for a corpus.
    Uses SentenceTransformer neural embeddings when cached; falls back to 384-dim TF-IDF.
    """
    texts = [_build_doc_text(d) for d in corpus]
    st_model = _get_neural_embedder()
    if st_model is not None:
        mat = st_model.encode(texts, normalize_embeddings=True, show_progress_bar=False)
        return st_model, np.asarray(mat, dtype="float32")

    vectorizer = TfidfVectorizer(lowercase=True, ngram_range=(1, 2), sublinear_tf=True, max_features=384)
    transformed: Any = vectorizer.fit_transform(texts)
    doc_matrix = transformed.toarray().astype("float32")
    norms = np.linalg.norm(doc_matrix, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return vectorizer, doc_matrix / norms


def _embed_query(encoder: Any, query: str) -> np.ndarray:
    """Encodes a single query into an L2-normalized float32 vector matching the corpus encoder."""
    if hasattr(encoder, "encode"):
        vec = encoder.encode([query], normalize_embeddings=True, show_progress_bar=False)
        return np.asarray(vec, dtype="float32")
    q_mat: Any = encoder.transform([query])
    q_vec = q_mat.toarray().astype("float32")
    q_norm = np.linalg.norm(q_vec, axis=1, keepdims=True)
    q_norm[q_norm == 0] = 1.0
    return np.ascontiguousarray(q_vec / q_norm, dtype="float32")


def _get_qdrant_bundle(corpus: List[Dict[str, Any]]):
    """
    Production / Deployment Qdrant Vector Database:
    Connects when QDRANT_URL or QDRANT_HOST is configured and qdrant-client is installed.
    Returns None when unconfigured (local dev uses ChromaDB / FAISS).
    """
    global _QDRANT_BUNDLE_CACHE
    if not (_QDRANT_AVAILABLE and _SKLEARN_AVAILABLE) or not corpus:
        return None
    if _QDRANT_BUNDLE_CACHE is not None:
        return _QDRANT_BUNDLE_CACHE

    qdrant_url = os.environ.get("QDRANT_URL", "").strip()
    qdrant_host = os.environ.get("QDRANT_HOST", "").strip()
    if not (qdrant_url or qdrant_host):
        return None

    try:
        api_key = os.environ.get("QDRANT_API_KEY", "").strip() or None
        collection_name = os.environ.get("QDRANT_COLLECTION", "ndma_imd_sop_corpus").strip()
        if qdrant_url == ":memory:":
            client = QdrantClient(":memory:")
        elif qdrant_url:
            client = QdrantClient(url=qdrant_url, api_key=api_key, timeout=5)
        else:
            qdrant_port = int(os.environ.get("QDRANT_PORT", "6333"))
            client = QdrantClient(host=qdrant_host, port=qdrant_port, api_key=api_key, timeout=5)

        vectorizer, doc_matrix = _vectorize_corpus(corpus)
        dim = int(doc_matrix.shape[1])

        needs_recreate = True
        if qdrant_url != ":memory:" and client.collection_exists(collection_name=collection_name):
            try:
                existing_count = client.count(collection_name=collection_name, exact=True).count
                if existing_count == len(corpus):
                    needs_recreate = False
            except Exception:
                needs_recreate = True

        if needs_recreate:
            if client.collection_exists(collection_name=collection_name):
                client.delete_collection(collection_name=collection_name)
            client.create_collection(
                collection_name=collection_name,
                vectors_config=VectorParams(size=dim, distance=Distance.COSINE),
            )
            for field_name in ("hazard_category", "authority", "access_role", "tenant_id"):
                try:
                    client.create_payload_index(
                        collection_name=collection_name,
                        field_name=field_name,
                        field_schema=PayloadSchemaType.KEYWORD,
                    )
                except Exception:
                    pass
            points = [
                PointStruct(
                    id=idx,
                    vector=doc_matrix[idx].tolist(),
                    payload={
                        "doc_id": doc["doc_id"],
                        "hazard_category": doc["hazard_category"],
                        "authority": doc["authority"],
                        "access_role": doc.get("access_role", "PUBLIC"),
                        "tenant_id": doc.get("tenant_id", "default"),
                    },
                )
                for idx, doc in enumerate(corpus)
            ]
            client.upsert(collection_name=collection_name, points=points)
        bundle = {"client": client, "collection": collection_name, "vectorizer": vectorizer, "corpus": corpus}
        _QDRANT_BUNDLE_CACHE = bundle
        return bundle
    except Exception:
        return None


def _get_chroma_collection(corpus: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """
    Local System / Persistent ChromaDB Vector Store:
    Uses PersistentClient locally by default when Qdrant is not configured (or HttpClient if CHROMA_HOST is set).
    Returns None if chromadb is not installed or unavailable.
    """
    global _CHROMA_COLLECTION_CACHE
    if not (_CHROMA_AVAILABLE and _SKLEARN_AVAILABLE) or not corpus:
        return None
    if _CHROMA_COLLECTION_CACHE is not None:
        return _CHROMA_COLLECTION_CACHE

    chroma_host = os.environ.get("CHROMA_HOST", "").strip()
    use_chroma_local = os.environ.get("USE_CHROMA_LOCAL", "False").lower() in ("1", "true", "yes")
    if not (chroma_host or use_chroma_local):
        return None
    try:
        os.environ.setdefault("RAYON_NUM_THREADS", "1")
        import chromadb

        if chroma_host:
            chroma_port = int(os.environ.get("CHROMA_PORT", "8000"))
            client = chromadb.HttpClient(host=chroma_host, port=chroma_port)
        elif use_chroma_local:
            VECTOR_STORE_DIR.mkdir(parents=True, exist_ok=True)
            client = chromadb.PersistentClient(path=str(VECTOR_STORE_DIR / "chroma"))
        else:
            return None

        vectorizer, doc_matrix = _vectorize_corpus(corpus)
        try:
            client.delete_collection(name="ndma_imd_sop_corpus")
        except Exception:
            pass

        collection = client.create_collection(
            name="ndma_imd_sop_corpus",
            metadata={"hnsw:space": "cosine", "hnsw:num_threads": 1},
            embedding_function=None,
        )
        collection.upsert(
            ids=[d["doc_id"] for d in corpus],
            embeddings=doc_matrix.tolist(),
            documents=[_build_doc_text(d) for d in corpus],
            metadatas=[{"hazard_category": d["hazard_category"], "authority": d["authority"]} for d in corpus],
        )
        bundle: Dict[str, Any] = {"collection": collection, "vectorizer": vectorizer}
        _CHROMA_COLLECTION_CACHE = bundle
        return bundle
    except Exception:
        return None


def _get_faiss_index_bundle(corpus: List[Dict[str, Any]], cache_key: str):
    """
    Local FAISS Vector Database (faiss.IndexFlatIP with L2-normalized TF-IDF dense vectors).
    Persists index binary to backend/data/vector_store/ for zero-network offline resilience.
    """
    global _FAISS_AVAILABLE
    if not (_FAISS_AVAILABLE and _SKLEARN_AVAILABLE) or not corpus:
        return None

    if cache_key in _FAISS_INDEX_CACHE:
        return _FAISS_INDEX_CACHE[cache_key]

    try:
        import faiss
    except Exception:
        _FAISS_AVAILABLE = False
        return None

    vectorizer, doc_matrix = _vectorize_corpus(corpus)
    doc_matrix = np.ascontiguousarray(doc_matrix, dtype="float32")

    dim = doc_matrix.shape[1]
    index = faiss.IndexFlatIP(dim)
    index.add(doc_matrix)

    if cache_key == "ALL":
        try:
            VECTOR_STORE_DIR.mkdir(parents=True, exist_ok=True)
            faiss.write_index(index, str(VECTOR_STORE_DIR / "ndma_imd_sop.faiss"))
        except Exception:
            pass

    bundle = {"index": index, "vectorizer": vectorizer, "corpus": corpus}
    _FAISS_INDEX_CACHE[cache_key] = bundle
    return bundle


def retrieve_sop_knowledge_rag(
    query: str,
    hazard_filter: Optional[str] = None,
    top_k: int = 3,
    telemetry: Optional[Dict[str, Any]] = None,
    access_roles: Optional[List[str]] = None,
    tenant_id: Optional[str] = None,
    max_context_tokens: int = 1200,
) -> Dict[str, Any]:
    """
    Hybrid Vector Database Retrieval-Augmented Generation (RAG):
    - Stage 1: Qdrant (with native payload filtering) / ChromaDB / FAISS + Okapi BM25
    - Fusion: Reciprocal Rank Fusion (RRF, k=60)
    - Stage 2: Cross-signal reranking, near-duplicate suppression, parent-child expansion, & context compression
    """
    full_corpus = load_sop_corpus()
    corpus = list(full_corpus)
    filter_key = "ALL"
    if hazard_filter and hazard_filter.upper() != "ALL":
        hf = hazard_filter.upper()
        filtered_corpus = [d for d in corpus if hf in d["hazard_category"].upper()]
        if filtered_corpus:
            corpus = filtered_corpus
            filter_key = hf

    if access_roles is not None:
        allowed = {r.upper().strip() for r in access_roles}
        corpus = [d for d in corpus if d.get("access_role", "PUBLIC").upper() in allowed]
        filter_key = f"{filter_key}:ACL"

    if tenant_id:
        corpus = [d for d in corpus if d.get("tenant_id", "default") == tenant_id]
        filter_key = f"{filter_key}:T_{tenant_id}"

    if not corpus:
        return {
            "query": query,
            "vectorBackend": "Filtered (0 Accessible Documents)",
            "retrievalEngine": "RBAC / Tenant Access Control Filter",
            "totalCorpusSize": 0,
            "retrievedDocuments": [],
            "compressedContext": "",
            "contextTokenCount": 0,
            "synthesizedBriefing": "No documents matched the requested hazard, role, or tenant access policy.",
            "generatedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }

    effective_query = (query or "").strip() or "flood cyclone evacuation"
    vector_backend = "Pure-Python Okapi BM25"
    vec_scores: Dict[str, float] = {}
    semantic_ranked_ids: List[str] = []

    # Stage 1A (Deployment): Qdrant Vector Database via Query API (client.query_points + native payload filter)
    qdrant_bundle = _get_qdrant_bundle(full_corpus)
    if qdrant_bundle is not None:
        try:
            q_vec = _embed_query(qdrant_bundle["vectorizer"], effective_query)[0].tolist()
            must_conds: List[Any] = []
            if access_roles is not None and Filter is not None:
                must_conds.append(FieldCondition(key="access_role", match=MatchAny(any=[r.upper().strip() for r in access_roles])))
            if tenant_id and Filter is not None:
                must_conds.append(FieldCondition(key="tenant_id", match=MatchValue(value=tenant_id)))
            q_filter = Filter(must=must_conds) if must_conds else None

            query_res = qdrant_bundle["client"].query_points(
                collection_name=qdrant_bundle["collection"],
                query=q_vec,
                query_filter=q_filter,
                with_payload=True,
                limit=len(full_corpus),
            )
            allowed_ids = {d["doc_id"] for d in corpus}
            for hit in query_res.points:
                doc_id = (hit.payload or {}).get("doc_id")
                if doc_id and doc_id in allowed_ids:
                    semantic_ranked_ids.append(doc_id)
                    vec_scores[doc_id] = max(0.0, float(hit.score))
            vector_backend = "Qdrant (Deployment Vector DB)"
        except Exception:
            semantic_ranked_ids = []
            vec_scores = {}

    # Stage 1B (Local System): ChromaDB Vector Store
    if not semantic_ranked_ids:
        chroma_bundle = _get_chroma_collection(corpus) if filter_key == "ALL" else None
        if chroma_bundle is not None:
            try:
                q_vec = _embed_query(chroma_bundle["vectorizer"], effective_query)[0].tolist()
                c_res = chroma_bundle["collection"].query(query_embeddings=[q_vec], n_results=len(corpus))
                for doc_id, dist in zip(c_res.get("ids", [[]])[0], c_res.get("distances", [[]])[0]):
                    semantic_ranked_ids.append(doc_id)
                    vec_scores[doc_id] = max(0.0, 1.0 - float(dist))
                vector_backend = "ChromaDB (Local Persistent Vector DB)"
            except Exception:
                semantic_ranked_ids = []
                vec_scores = {}

    # Stage 1C: Local Offline FAISS Vector Database (IndexFlatIP)
    if not semantic_ranked_ids:
        faiss_bundle = _get_faiss_index_bundle(corpus, filter_key)
        if faiss_bundle is not None:
            q_vec = _embed_query(faiss_bundle["vectorizer"], effective_query)
            scores_arr, indices_arr = faiss_bundle["index"].search(q_vec, len(corpus))
            for sim, idx in zip(scores_arr[0], indices_arr[0]):
                if 0 <= idx < len(corpus):
                    doc_id = corpus[idx]["doc_id"]
                    semantic_ranked_ids.append(doc_id)
                    vec_scores[doc_id] = max(0.0, float(sim))
            vector_backend = "FAISS (Local IndexFlatIP)"

    # Stage 1D: Okapi BM25 Lexical Search + Reciprocal Rank Fusion (RRF)
    bm25_ranked = _bm25_rank_corpus(effective_query, corpus)
    bm25_ranked_ids = [doc_id for doc_id, _ in bm25_ranked]
    if not semantic_ranked_ids:
        semantic_ranked_ids = list(bm25_ranked_ids)
        vec_scores = {doc_id: min(1.0, sc / 10.0) for doc_id, sc in bm25_ranked}

    rrf_map = _reciprocal_rank_fusion(semantic_ranked_ids, bm25_ranked_ids, k=60)
    doc_map = {d["doc_id"]: d for d in corpus}
    candidate_ids = sorted(rrf_map.keys(), key=lambda did: rrf_map[did], reverse=True)[: max(top_k * 4, 12)]
    candidates = [
        (doc_map[did], rrf_map[did], vec_scores.get(did, 0.0))
        for did in candidate_ids
        if did in doc_map
    ]

    # Stage 2: Cross-Signal Reranking & Near-Duplicate Suppression
    top_docs = _rerank_and_deduplicate(effective_query, candidates, top_k=top_k)
    compressed_ctx, ctx_tokens = compress_context_to_token_budget(
        effective_query, top_docs, max_tokens=max_context_tokens
    )
    retrieval_engine = f"Hybrid {vector_backend} + Okapi BM25 + RRF (k=60) + Reranker + Context Compression"

    # Synthesize grounded Incident Commander RAG Briefing
    t = telemetry or {}
    loc = t.get("location", "Monitored Indian Coastal / Riverine Basin")
    r24 = t.get("rainfall24h", 120.0)
    prob = t.get("probability", 68.5)
    risk = t.get("riskLevel", "HIGH")

    primary_doc = top_docs[0]
    citations_str = ", ".join(f"[{d['docId']}]" for d in top_docs)
    directives_md = "\n".join(
        f"- **[{d['docId']}] ({d['authority']}):** {d['officialDirectives'][0]} "
        f"*(Ref: {d['sectionRef']})*"
        for d in top_docs
    )

    synthesized_briefing = (
        f"### 📋 Grounded NDMA / IMD Operational Briefing ({citations_str})\n\n"
        f"**Active Telemetry Context:** `{loc}` | **24h Rainfall:** `{r24} mm` | "
        f"**ML Risk Assessment:** `{prob}% ({risk})`\n\n"
        f"**Primary Governing Protocol:** **{primary_doc['manualTitle']}** — *{primary_doc['sectionRef']}*\n\n"
        f"#### Verified Standard Operating Directives:\n"
        f"{directives_md}\n\n"
        f"**Immediate Command Action:** Execute `{primary_doc['docId']}` life-safety checklist; "
        f"coordinate with NDRF/SDRF Control (`112` / `1070`) and verify electrical MCB/feeder isolation before water ingress exceeds 15 cm."
    )

    return {
        "query": query,
        "vectorBackend": vector_backend,
        "retrievalEngine": retrieval_engine,
        "totalCorpusSize": len(corpus),
        "retrievedDocuments": top_docs,
        "compressedContext": compressed_ctx,
        "contextTokenCount": ctx_tokens,
        "synthesizedBriefing": synthesized_briefing,
        "generatedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def _ensure_seed_sos_queue() -> None:
    if _LIVE_SOS_TRIAGE_QUEUE:
        return
    seed_messages = [
        (
            "URGENT SOS! 6 family members including a 4-month infant and my grandmother on oxygen concentrator trapped on 1st floor roof near Narsapur Ferry Road, Kakinada. Cyclone Arnab storm surge water is 5 feet deep and live electric transformer pole sparked outside!",
            "Narsapur, Andhra Pradesh",
        ),
        (
            "Water entering ground floor apartments up to 3 feet in Velachery Ward 178, Chennai after 240mm rain. 12 senior citizens stranded, cars floating in parking lot, need SDRF inflatable boat evacuation immediately.",
            "Velachery, Chennai",
        ),
        (
            "Brahmaputra embankment seepage and 1.2m floodwater near Kharupetia Ward 4, Assam. 8 villagers and 15 cattle stranded near low-lying char land, requesting boat and fodder relief.",
            "Kharupetia, Assam",
        ),
        (
            "33kV electric pole and large banyan tree fallen across Golden Nest road in Mira Bhayandar during high tide backflow (45 cm waterlogging). Traffic blocked, need DISCOM line isolation crew.",
            "Mira Bhayandar, Maharashtra",
        ),
    ]
    for idx, (msg, loc) in enumerate(seed_messages, start=1):
        res = classify_sos_distress_post(msg, default_location=loc)
        res["id"] = f"sos-{idx:03d}"
        _LIVE_SOS_TRIAGE_QUEUE.append(res)
    _LIVE_SOS_TRIAGE_QUEUE.sort(key=lambda x: x["urgencyScore"], reverse=True)


def get_sos_triage_feed() -> List[Dict[str, Any]]:
    _ensure_seed_sos_queue()
    return list(_LIVE_SOS_TRIAGE_QUEUE)


def analyze_and_record_sos_post(
    text: str,
    default_location: Optional[str] = None,
    persist_to_queue: bool = True,
) -> Dict[str, Any]:
    _ensure_seed_sos_queue()
    result = classify_sos_distress_post(text, default_location=default_location)
    result["id"] = f"sos-{len(_LIVE_SOS_TRIAGE_QUEUE) + 1:03d}"
    if persist_to_queue:
        _LIVE_SOS_TRIAGE_QUEUE.insert(0, result)
        _LIVE_SOS_TRIAGE_QUEUE.sort(key=lambda x: x["urgencyScore"], reverse=True)
    return result
