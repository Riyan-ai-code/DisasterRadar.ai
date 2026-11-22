"""
Production-Grade RAG Data Ingestion Pipeline
=============================================
Supports:
1. Multi-source connectors: PDF, DOCX, TXT/MD, CSV, JSON, Websites (HTML)
2. OCR fallback hook for scanned PDFs/images (PIL + pytesseract when available)
3. Text cleaning, Unicode NFKC normalization, and configurable recursive overlapping chunking
4. SHA-256 duplicate detection, incremental change detection, and automatic document versioning
5. Asynchronous / background ingestion with retry backoff and SQLite Dead-Letter Queue (DLQ)
6. Document deletion and automatic FAISS / ChromaDB vector index synchronization
"""

import asyncio
import csv
import hashlib
import io
import json
import os
import re
import time
import unicodedata
from abc import ABC, abstractmethod
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import requests
from sqlalchemy import (
    Column,
    ForeignKey,
    Integer,
    MetaData,
    String,
    Table,
    Text,
    create_engine,
    delete,
    insert,
    select,
    update,
)
from sqlalchemy.engine import Engine

try:
    from pypdf import PdfReader
    _PYPDF_AVAILABLE = True
except ImportError:
    PdfReader: Any = None
    _PYPDF_AVAILABLE = False

try:
    import docx
    _DOCX_AVAILABLE = True
except ImportError:
    docx: Any = None
    _DOCX_AVAILABLE = False

try:
    from bs4 import BeautifulSoup
    _BS4_AVAILABLE = True
except ImportError:
    BeautifulSoup: Any = None
    _BS4_AVAILABLE = False

try:
    from PIL import Image
    import pytesseract
    _OCR_AVAILABLE = True
except ImportError:
    Image: Any = None
    pytesseract: Any = None
    _OCR_AVAILABLE = False


RAG_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "rag_registry.db"
RAW_DOCS_DIR = Path(__file__).resolve().parent.parent / "data" / "raw_docs"
BACKUP_DIR = Path(__file__).resolve().parent.parent / "data" / "backups"
try:
    from config import settings
    _CONFIG_RAG_DB_URL = settings.RAG_DATABASE_URL
except Exception:
    _CONFIG_RAG_DB_URL = ""

RAG_DATABASE_URL = (
    os.getenv("RAG_DATABASE_URL")
    or _CONFIG_RAG_DB_URL
    or f"sqlite:///{RAG_DB_PATH.as_posix()}"
)

# Callback registered by nlp_rag_engine to invalidate/rebuild vector indices on mutation
_INDEX_SYNC_CALLBACK: Optional[Callable[[], None]] = None
_ENGINE: Optional[Engine] = None
_ACTIVE_SQL_BACKEND: str = "SQLite (Local)"

_METADATA = MetaData()

rag_documents_tbl = Table(
    "rag_documents",
    _METADATA,
    Column("doc_id", String(64), primary_key=True),
    Column("source_uri", Text, nullable=False),
    Column("source_type", String(32), nullable=False),
    Column("title", Text, nullable=False),
    Column("hazard_category", String(64), default="FLOOD"),
    Column("authority", Text, default="User / External Ingestion"),
    Column("version", Integer, nullable=False, default=1),
    Column("content_hash", String(128), nullable=False),
    Column("char_count", Integer, nullable=False, default=0),
    Column("chunk_count", Integer, nullable=False, default=0),
    Column("metadata_json", Text, default="{}"),
    Column("status", String(32), nullable=False, default="ACTIVE"),
    Column("created_at", String(64), nullable=False),
    Column("updated_at", String(64), nullable=False),
)

rag_chunks_tbl = Table(
    "rag_chunks",
    _METADATA,
    Column("chunk_id", String(128), primary_key=True),
    Column("doc_id", String(64), ForeignKey("rag_documents.doc_id", ondelete="CASCADE"), nullable=False),
    Column("version", Integer, nullable=False),
    Column("chunk_index", Integer, nullable=False),
    Column("content", Text, nullable=False),
    Column("token_estimate", Integer, nullable=False),
    Column("metadata_json", Text, default="{}"),
    Column("created_at", String(64), nullable=False),
)

rag_dlq_tbl = Table(
    "rag_dead_letter_queue",
    _METADATA,
    Column("job_id", String(64), primary_key=True),
    Column("source_uri", Text, nullable=False),
    Column("source_type", String(32), nullable=False),
    Column("error_message", Text, nullable=False),
    Column("retry_count", Integer, nullable=False, default=0),
    Column("payload_json", Text, default="{}"),
    Column("status", String(32), nullable=False, default="FAILED"),
    Column("created_at", String(64), nullable=False),
    Column("last_attempt_at", String(64), nullable=False),
)

rag_sessions_tbl = Table(
    "rag_chat_sessions",
    _METADATA,
    Column("session_id", String(64), primary_key=True),
    Column("turns_json", Text, nullable=False, default="[]"),
    Column("summary", Text, nullable=False, default=""),
    Column("updated_at", String(64), nullable=False),
)


def register_index_sync_callback(cb: Callable[[], None]) -> None:
    global _INDEX_SYNC_CALLBACK
    _INDEX_SYNC_CALLBACK = cb


def _notify_index_sync() -> None:
    if _INDEX_SYNC_CALLBACK is not None:
        try:
            _INDEX_SYNC_CALLBACK()
        except Exception:
            pass


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _get_engine() -> Engine:
    """
    Creates or returns the SQLAlchemy Engine:
    - Uses PostgreSQL (psycopg2) when RAG_DATABASE_URL starts with postgresql://
    - Automatically falls back to local SQLite if Postgres is unreachable or unconfigured
    """
    global _ENGINE, _ACTIVE_SQL_BACKEND
    if _ENGINE is not None:
        return _ENGINE

    db_url = RAG_DATABASE_URL
    if db_url.startswith("postgres://"):
        db_url = db_url.replace("postgres://", "postgresql://", 1)

    if db_url.startswith("postgresql"):
        try:
            eng = create_engine(db_url, pool_pre_ping=True, pool_size=5, max_overflow=10)
            with eng.connect() as conn:
                conn.exec_driver_sql("SELECT 1")
            _METADATA.create_all(eng)
            _ENGINE = eng
            _ACTIVE_SQL_BACKEND = "PostgreSQL (Connected)"
            return _ENGINE
        except Exception as pg_err:
            print(f"PostgreSQL connection notice ({pg_err}); falling back to local SQLite.")

    RAG_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    sqlite_url = f"sqlite:///{RAG_DB_PATH.as_posix()}"
    eng = create_engine(sqlite_url, connect_args={"check_same_thread": False})
    _METADATA.create_all(eng)
    _ENGINE = eng
    _ACTIVE_SQL_BACKEND = "SQLite (Local)"
    return _ENGINE


def init_rag_registry_db() -> None:
    _get_engine()


init_rag_registry_db()


# ==============================================================================
# 1. DATA CLEANING, NORMALIZATION & RECURSIVE CHUNKING
# ==============================================================================

def clean_and_normalize_text(raw_text: str) -> str:
    """Normalizes Unicode (NFKC), strips control characters, and collapses whitespace."""
    if not raw_text:
        return ""
    text = unicodedata.normalize("NFKC", raw_text)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", " ", text)
    text = re.sub(r"\r\n|\r", "\n", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def recursive_chunk_text(
    text: str,
    chunk_size: int = 1200,
    chunk_overlap: int = 180,
) -> List[str]:
    """
    Splits text cleanly along paragraph, sentence, and word boundaries
    with configurable overlap to preserve cross-boundary context.
    """
    cleaned = clean_and_normalize_text(text)
    if not cleaned:
        return []
    if len(cleaned) <= chunk_size:
        return [cleaned]

    separators = ["\n\n", "\n", ". ", " "]
    chunks: List[str] = []
    start = 0
    n = len(cleaned)

    while start < n:
        end = min(n, start + chunk_size)
        if end < n:
            split_pos = -1
            for sep in separators:
                pos = cleaned.rfind(sep, start + int(chunk_size * 0.45), end)
                if pos != -1:
                    split_pos = pos + len(sep)
                    break
            if split_pos != -1 and split_pos > start:
                end = split_pos

        piece = cleaned[start:end].strip()
        if piece:
            chunks.append(piece)

        if end >= n:
            break
        next_start = max(start + 1, end - chunk_overlap)
        start = next_start

    return chunks


def token_aware_chunk_text(
    text: str,
    max_tokens: int = 280,
    overlap_tokens: int = 45,
) -> List[str]:
    """
    Token-aware chunking: splits normalized text into fixed token windows
    with overlap so chunks fit predictable LLM/embedding context budgets.
    """
    cleaned = clean_and_normalize_text(text)
    if not cleaned:
        return []
    words = cleaned.split()
    if len(words) <= max_tokens:
        return [cleaned]

    chunks: List[str] = []
    step = max(1, max_tokens - overlap_tokens)
    for start in range(0, len(words), step):
        window = words[start : start + max_tokens]
        if window:
            chunks.append(" ".join(window))
        if start + max_tokens >= len(words):
            break
    return chunks


def parent_child_chunk_text(
    text: str,
    parent_size: int = 1800,
    child_size: int = 450,
    child_overlap: int = 75,
) -> List[Dict[str, Any]]:
    """
    Parent-child hierarchical chunking:
    Indexes small child chunks for high-precision retrieval while retaining
    the larger parent context window for grounded generation.
    """
    parents = recursive_chunk_text(text, chunk_size=parent_size, chunk_overlap=150)
    records: List[Dict[str, Any]] = []
    for p_idx, p_text in enumerate(parents):
        children = recursive_chunk_text(p_text, chunk_size=child_size, chunk_overlap=child_overlap)
        for c_idx, c_text in enumerate(children):
            records.append({
                "parent_index": p_idx,
                "child_index": c_idx,
                "parent_text": p_text,
                "child_text": c_text,
            })
    return records


def chunk_text_by_strategy(
    text: str,
    strategy: str = "recursive",
    chunk_size: int = 1200,
    chunk_overlap: int = 180,
) -> List[str]:
    """Dispatches chunking across recursive, token, fixed, or parent_child strategies."""
    mode = (strategy or "recursive").lower().strip()
    if mode == "token":
        return token_aware_chunk_text(text, max_tokens=max(64, chunk_size // 4), overlap_tokens=max(8, chunk_overlap // 4))
    if mode == "fixed":
        cleaned = clean_and_normalize_text(text)
        step = max(1, chunk_size - chunk_overlap)
        return [cleaned[i : i + chunk_size].strip() for i in range(0, len(cleaned), step) if cleaned[i : i + chunk_size].strip()]
    if mode == "parent_child":
        return [r["child_text"] for r in parent_child_chunk_text(text, parent_size=max(chunk_size, 1500), child_size=min(chunk_size, 450), child_overlap=min(chunk_overlap, 90))]
    return recursive_chunk_text(text, chunk_size=chunk_size, chunk_overlap=chunk_overlap)


# ==============================================================================
# 2. MULTI-SOURCE DOCUMENT CONNECTORS
# ==============================================================================

class BaseDocumentConnector(ABC):
    source_type: str = "generic"

    @abstractmethod
    def extract(self, source: Any, **kwargs) -> Tuple[str, Dict[str, Any]]:
        """Returns (extracted_text, extracted_metadata)."""
        pass


class TextConnector(BaseDocumentConnector):
    source_type = "txt"

    def extract(self, source: Any, **kwargs) -> Tuple[str, Dict[str, Any]]:
        if isinstance(source, bytes):
            text = source.decode("utf-8", errors="replace")
        elif isinstance(source, Path) or (isinstance(source, str) and Path(source).exists()):
            text = Path(source).read_text(encoding="utf-8", errors="replace")
        else:
            text = str(source)
        return clean_and_normalize_text(text), {"encoding": "utf-8"}


class PdfConnector(BaseDocumentConnector):
    source_type = "pdf"

    def extract(self, source: Any, **kwargs) -> Tuple[str, Dict[str, Any]]:
        if not _PYPDF_AVAILABLE:
            raise RuntimeError("pypdf is not installed for PDF ingestion")

        if isinstance(source, bytes):
            reader = PdfReader(io.BytesIO(source))
        else:
            reader = PdfReader(str(source))

        pages_text: List[str] = []
        ocr_pages = 0
        for idx, page in enumerate(reader.pages):
            txt = (page.extract_text() or "").strip()
            if not txt and _OCR_AVAILABLE:
                # OCR hook for scanned pages containing embedded images
                try:
                    for img_obj in getattr(page, "images", []):
                        pil_img = Image.open(io.BytesIO(img_obj.data))
                        ocr_txt = pytesseract.image_to_string(pil_img).strip()
                        if ocr_txt:
                            txt += ("\n" + ocr_txt)
                            ocr_pages += 1
                except Exception:
                    pass
            if txt:
                pages_text.append(f"[Page {idx + 1}]\n{txt}")

        full_text = clean_and_normalize_text("\n\n".join(pages_text))
        meta = {
            "page_count": len(reader.pages),
            "ocr_pages_processed": ocr_pages,
            "ocr_engine_available": _OCR_AVAILABLE,
        }
        return full_text, meta


class DocxConnector(BaseDocumentConnector):
    source_type = "docx"

    def extract(self, source: Any, **kwargs) -> Tuple[str, Dict[str, Any]]:
        if not _DOCX_AVAILABLE:
            raise RuntimeError("python-docx is not installed for DOCX ingestion")

        doc_obj = docx.Document(io.BytesIO(source)) if isinstance(source, bytes) else docx.Document(str(source))
        blocks: List[str] = [p.text.strip() for p in doc_obj.paragraphs if p.text and p.text.strip()]

        # Extract tables as structured pipe-separated rows
        table_count = 0
        for tbl in doc_obj.tables:
            table_count += 1
            for row in tbl.rows:
                cells = [c.text.strip().replace("\n", " ") for c in row.cells]
                if any(cells):
                    blocks.append(" | ".join(cells))

        return clean_and_normalize_text("\n".join(blocks)), {
            "paragraph_count": len(doc_obj.paragraphs),
            "table_count": table_count,
        }


class CsvConnector(BaseDocumentConnector):
    source_type = "csv"

    def extract(self, source: Any, **kwargs) -> Tuple[str, Dict[str, Any]]:
        if isinstance(source, bytes):
            raw = source.decode("utf-8", errors="replace")
        elif isinstance(source, Path) or (isinstance(source, str) and Path(source).exists()):
            raw = Path(source).read_text(encoding="utf-8", errors="replace")
        else:
            raw = str(source)

        reader = csv.DictReader(io.StringIO(raw))
        rows_text: List[str] = []
        for idx, row in enumerate(reader, start=1):
            kv = ", ".join(f"{k}: {v}" for k, v in row.items() if v is not None and str(v).strip())
            if kv:
                rows_text.append(f"Row {idx} — {kv}")

        return clean_and_normalize_text("\n".join(rows_text)), {"row_count": len(rows_text)}


class WebConnector(BaseDocumentConnector):
    source_type = "web"

    def extract(self, source: Any, **kwargs) -> Tuple[str, Dict[str, Any]]:
        url = str(source).strip()
        resp = requests.get(
            url,
            timeout=int(kwargs.get("timeout", 8)),
            headers={"User-Agent": "DisasterRadar-RAG-Ingestor/1.0"},
        )
        resp.raise_for_status()
        html = resp.text
        page_title = url
        if _BS4_AVAILABLE:
            soup = BeautifulSoup(html, "html.parser")
            if soup.title and soup.title.string:
                page_title = soup.title.string.strip()
            for tag in soup(["script", "style", "noscript", "nav", "footer"]):
                tag.decompose()
            text = soup.get_text(separator="\n")
        else:
            text = re.sub(r"<[^>]+>", " ", html)

        return clean_and_normalize_text(text), {"url": url, "page_title": page_title, "http_status": resp.status_code}


CONNECTOR_REGISTRY: Dict[str, BaseDocumentConnector] = {
    "txt": TextConnector(),
    "md": TextConnector(),
    "json": TextConnector(),
    "pdf": PdfConnector(),
    "docx": DocxConnector(),
    "csv": CsvConnector(),
    "web": WebConnector(),
    "url": WebConnector(),
}


# ==============================================================================
# 3. CORE INGESTION, VERSIONING, DEDUPLICATION & DLQ ENGINE
# ==============================================================================

def _compute_doc_id(source_uri: str) -> str:
    digest = hashlib.sha256(source_uri.encode("utf-8")).hexdigest()[:12].upper()
    return f"INGEST-{digest}"


def _compute_content_hash(cleaned_text: str) -> str:
    return hashlib.sha256(cleaned_text.encode("utf-8")).hexdigest()


def _record_dlq(
    source_uri: str,
    source_type: str,
    error_message: str,
    retry_count: int,
    payload: Dict[str, Any],
) -> str:
    job_id = f"DLQ-{hashlib.md5(f'{source_uri}:{_utc_now()}'.encode()).hexdigest()[:10].upper()}"
    now = _utc_now()
    engine = _get_engine()
    with engine.begin() as conn:
        conn.execute(delete(rag_dlq_tbl).where(rag_dlq_tbl.c.job_id == job_id))
        conn.execute(
            insert(rag_dlq_tbl).values(
                job_id=job_id,
                source_uri=source_uri,
                source_type=source_type,
                error_message=error_message[:500],
                retry_count=retry_count,
                payload_json=json.dumps(payload),
                status="FAILED",
                created_at=now,
                last_attempt_at=now,
            )
        )
    return job_id


def _save_raw_document_blob(doc_id: str, version: int, source_type: str, source: Any, fallback_text: str) -> str:
    """Persists original uploaded document bytes or text for audit & re-indexing."""
    try:
        RAW_DOCS_DIR.mkdir(parents=True, exist_ok=True)
        ext = (source_type or "txt").lower().strip().lstrip(".") or "txt"
        out_path = RAW_DOCS_DIR / f"{doc_id}_v{version}.{ext}"
        if isinstance(source, bytes):
            out_path.write_bytes(source)
        elif isinstance(source, Path) or (isinstance(source, str) and len(source) < 260 and Path(source).is_file()):
            out_path.write_bytes(Path(source).read_bytes())
        else:
            out_path.write_text(fallback_text, encoding="utf-8")
        return str(out_path)
    except Exception:
        return ""


def ingest_document(
    source: Any,
    source_uri: str,
    source_type: str = "txt",
    title: Optional[str] = None,
    hazard_category: str = "FLOOD",
    authority: str = "Ingested Knowledge Source",
    chunk_size: int = 1200,
    chunk_overlap: int = 180,
    max_retries: int = 2,
    extra_metadata: Optional[Dict[str, Any]] = None,
    chunk_strategy: str = "recursive",
    access_role: str = "PUBLIC",
    tenant_id: str = "default",
) -> Dict[str, Any]:
    """
    Executes end-to-end production ingestion with:
    - Retry with exponential backoff
    - Dead-letter queue capture on failure
    - SHA-256 duplicate & incremental change detection
    - Automatic document versioning (v1, v2, ...)
    - Recursive overlapping chunking & vector index synchronization
    """
    st = (source_type or "txt").lower().strip().lstrip(".")
    connector = CONNECTOR_REGISTRY.get(st)
    if connector is None:
        raise ValueError(f"Unsupported source_type '{source_type}'. Supported: {sorted(CONNECTOR_REGISTRY.keys())}")

    last_err: Optional[Exception] = None
    extracted_text = ""
    extracted_meta: Dict[str, Any] = {}

    for attempt in range(max_retries + 1):
        try:
            extracted_text, extracted_meta = connector.extract(source)
            last_err = None
            break
        except Exception as exc:
            last_err = exc
            if attempt < max_retries:
                time.sleep(0.25 * (2 ** attempt))

    if last_err is not None:
        dlq_id = _record_dlq(
            source_uri=source_uri,
            source_type=st,
            error_message=str(last_err),
            retry_count=max_retries + 1,
            payload={"title": title, "hazard_category": hazard_category, "authority": authority},
        )
        return {
            "status": "FAILED_TO_DLQ",
            "dlqJobId": dlq_id,
            "sourceUri": source_uri,
            "error": str(last_err),
        }

    if not extracted_text:
        return {
            "status": "EMPTY_CONTENT",
            "sourceUri": source_uri,
            "message": "No extractable text found after cleaning.",
        }

    content_hash = _compute_content_hash(extracted_text)
    doc_id = _compute_doc_id(source_uri)
    now = _utc_now()
    eff_title = title or extracted_meta.get("page_title") or Path(source_uri).name or source_uri

    merged_meta = dict(extracted_meta)
    merged_meta["access_role"] = (access_role or "PUBLIC").upper().strip()
    merged_meta["tenant_id"] = (tenant_id or "default").strip()
    merged_meta["chunk_strategy"] = (chunk_strategy or "recursive").lower().strip()
    if extra_metadata:
        merged_meta.update(extra_metadata)

    engine = _get_engine()
    with engine.begin() as conn:
        existing = conn.execute(
            select(
                rag_documents_tbl.c.doc_id,
                rag_documents_tbl.c.version,
                rag_documents_tbl.c.content_hash,
                rag_documents_tbl.c.chunk_count,
            ).where(
                rag_documents_tbl.c.doc_id == doc_id,
                rag_documents_tbl.c.status == "ACTIVE",
            )
        ).mappings().first()

        if existing and existing["content_hash"] == content_hash:
            return {
                "status": "SKIPPED_DUPLICATE",
                "docId": doc_id,
                "sourceUri": source_uri,
                "version": int(existing["version"]),
                "contentHash": content_hash,
                "chunkCount": int(existing["chunk_count"]),
                "message": "Exact content hash already indexed; incremental ingestion skipped.",
            }

        new_version = (int(existing["version"]) + 1) if existing else 1
        raw_blob_path = _save_raw_document_blob(doc_id, new_version, st, source, extracted_text)
        if raw_blob_path:
            merged_meta["raw_blob_path"] = raw_blob_path

        parent_records: Optional[List[Dict[str, Any]]] = None
        if merged_meta["chunk_strategy"] == "parent_child":
            parent_records = parent_child_chunk_text(
                extracted_text,
                parent_size=max(chunk_size, 1500),
                child_size=min(chunk_size, 450),
                child_overlap=min(chunk_overlap, 90),
            )
            chunks = [r["child_text"] for r in parent_records]
        else:
            chunks = chunk_text_by_strategy(
                extracted_text,
                strategy=merged_meta["chunk_strategy"],
                chunk_size=chunk_size,
                chunk_overlap=chunk_overlap,
            )

        if existing:
            conn.execute(delete(rag_chunks_tbl).where(rag_chunks_tbl.c.doc_id == doc_id))
            conn.execute(
                update(rag_documents_tbl)
                .where(rag_documents_tbl.c.doc_id == doc_id)
                .values(
                    source_type=st,
                    title=eff_title,
                    hazard_category=hazard_category.upper(),
                    authority=authority,
                    version=new_version,
                    content_hash=content_hash,
                    char_count=len(extracted_text),
                    chunk_count=len(chunks),
                    metadata_json=json.dumps(merged_meta),
                    updated_at=now,
                )
            )
        else:
            conn.execute(
                insert(rag_documents_tbl).values(
                    doc_id=doc_id,
                    source_uri=source_uri,
                    source_type=st,
                    title=eff_title,
                    hazard_category=hazard_category.upper(),
                    authority=authority,
                    version=new_version,
                    content_hash=content_hash,
                    char_count=len(extracted_text),
                    chunk_count=len(chunks),
                    metadata_json=json.dumps(merged_meta),
                    status="ACTIVE",
                    created_at=now,
                    updated_at=now,
                )
            )

        chunk_rows = []
        for idx, chunk_txt in enumerate(chunks):
            chunk_id = f"{doc_id}::v{new_version}::c{idx}"
            tok_est = max(1, len(chunk_txt) // 4)
            chunk_meta: Dict[str, Any] = {"chunk_index": idx, "version": new_version, "source_type": st, "title": eff_title}
            if parent_records and idx < len(parent_records):
                chunk_meta["parent_text"] = parent_records[idx]["parent_text"]
                chunk_meta["parent_index"] = parent_records[idx]["parent_index"]
            chunk_rows.append({
                "chunk_id": chunk_id,
                "doc_id": doc_id,
                "version": new_version,
                "chunk_index": idx,
                "content": chunk_txt,
                "token_estimate": tok_est,
                "metadata_json": json.dumps(chunk_meta),
                "created_at": now,
            })
        if chunk_rows:
            conn.execute(insert(rag_chunks_tbl), chunk_rows)

    _notify_index_sync()

    return {
        "status": "UPDATED_VERSION" if existing else "INGESTED_NEW",
        "docId": doc_id,
        "title": eff_title,
        "sourceUri": source_uri,
        "sourceType": st,
        "version": new_version,
        "contentHash": content_hash,
        "charCount": len(extracted_text),
        "chunkCount": len(chunks),
        "metadata": merged_meta,
        "indexedAtUtc": now,
    }


async def ingest_document_async(*args, **kwargs) -> Dict[str, Any]:
    """Async wrapper for non-blocking background ingestion."""
    return await asyncio.to_thread(ingest_document, *args, **kwargs)


def list_ingested_documents() -> List[Dict[str, Any]]:
    engine = _get_engine()
    with engine.connect() as conn:
        rows = conn.execute(
            select(rag_documents_tbl)
            .where(rag_documents_tbl.c.status == "ACTIVE")
            .order_by(rag_documents_tbl.c.updated_at.desc())
        ).mappings().all()
        return [
            {
                "docId": r["doc_id"],
                "sourceUri": r["source_uri"],
                "sourceType": r["source_type"],
                "title": r["title"],
                "hazardCategory": r["hazard_category"],
                "authority": r["authority"],
                "version": r["version"],
                "contentHash": r["content_hash"],
                "charCount": r["char_count"],
                "chunkCount": r["chunk_count"],
                "metadata": json.loads(r["metadata_json"] or "{}"),
                "createdAt": r["created_at"],
                "updatedAt": r["updated_at"],
            }
            for r in rows
        ]


def delete_ingested_document(doc_id: str) -> Dict[str, Any]:
    engine = _get_engine()
    with engine.begin() as conn:
        existing = conn.execute(
            select(rag_documents_tbl.c.doc_id, rag_documents_tbl.c.title).where(rag_documents_tbl.c.doc_id == doc_id)
        ).mappings().first()
        if not existing:
            return {"status": "NOT_FOUND", "docId": doc_id}
        conn.execute(delete(rag_chunks_tbl).where(rag_chunks_tbl.c.doc_id == doc_id))
        conn.execute(delete(rag_documents_tbl).where(rag_documents_tbl.c.doc_id == doc_id))

    _notify_index_sync()
    return {"status": "DELETED_AND_SYNCED", "docId": doc_id, "title": existing["title"]}


def get_dead_letter_queue() -> List[Dict[str, Any]]:
    engine = _get_engine()
    with engine.connect() as conn:
        rows = conn.execute(
            select(rag_dlq_tbl).order_by(rag_dlq_tbl.c.last_attempt_at.desc())
        ).mappings().all()
        return [dict(r) for r in rows]


def load_ingested_chunks_as_corpus_docs() -> List[Dict[str, Any]]:
    """
    Exposes all active ingested document chunks in the canonical SOP corpus schema
    so FAISS / ChromaDB / BM25 index both base NDMA SOPs and dynamically ingested files.
    """
    engine = _get_engine()
    with engine.connect() as conn:
        stmt = (
            select(
                rag_chunks_tbl.c.chunk_id,
                rag_chunks_tbl.c.doc_id,
                rag_chunks_tbl.c.version,
                rag_chunks_tbl.c.chunk_index,
                rag_chunks_tbl.c.content,
                rag_chunks_tbl.c.metadata_json.label("chunk_metadata_json"),
                rag_documents_tbl.c.title,
                rag_documents_tbl.c.hazard_category,
                rag_documents_tbl.c.authority,
                rag_documents_tbl.c.source_uri,
                rag_documents_tbl.c.metadata_json.label("doc_metadata_json"),
            )
            .select_from(
                rag_chunks_tbl.join(rag_documents_tbl, rag_chunks_tbl.c.doc_id == rag_documents_tbl.c.doc_id)
            )
            .where(rag_documents_tbl.c.status == "ACTIVE")
            .order_by(rag_documents_tbl.c.updated_at.desc(), rag_chunks_tbl.c.chunk_index.asc())
        )
        rows = conn.execute(stmt).mappings().all()

        docs: List[Dict[str, Any]] = []
        for r in rows:
            txt = r["content"]
            try:
                doc_meta = json.loads(r["doc_metadata_json"] or "{}")
            except Exception:
                doc_meta = {}
            try:
                chunk_meta = json.loads(r["chunk_metadata_json"] or "{}")
            except Exception:
                chunk_meta = {}
            docs.append({
                "doc_id": r["chunk_id"],
                "parent_doc_id": r["doc_id"],
                "manual_title": r["title"],
                "section_ref": f"Chunk #{r['chunk_index'] + 1} (v{r['version']})",
                "authority": r["authority"],
                "hazard_category": r["hazard_category"],
                "access_role": doc_meta.get("access_role", "PUBLIC"),
                "tenant_id": doc_meta.get("tenant_id", "default"),
                "parent_text": chunk_meta.get("parent_text"),
                "keywords": [w for w in re.findall(r"[a-zA-Z]{4,}", txt.lower())[:12]],
                "summary": txt[:260] + ("..." if len(txt) > 260 else ""),
                "official_directives": [txt],
                "source_uri": r["source_uri"],
            })
        return docs


def backup_rag_storage() -> Dict[str, Any]:
    """Exports a timestamped JSON snapshot of documents, chunks, and DLQ for disaster recovery."""
    engine = _get_engine()
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup_file = BACKUP_DIR / f"rag_backup_{ts}.json"
    with engine.connect() as conn:
        docs = [dict(r) for r in conn.execute(select(rag_documents_tbl)).mappings().all()]
        chunks = [dict(r) for r in conn.execute(select(rag_chunks_tbl)).mappings().all()]
        dlq = [dict(r) for r in conn.execute(select(rag_dlq_tbl)).mappings().all()]
    payload = {
        "backedUpAtUtc": _utc_now(),
        "sqlBackend": _ACTIVE_SQL_BACKEND,
        "documentCount": len(docs),
        "chunkCount": len(chunks),
        "dlqCount": len(dlq),
        "documents": docs,
        "chunks": chunks,
        "dlq": dlq,
    }
    backup_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return {
        "status": "BACKUP_CREATED",
        "backupPath": str(backup_file),
        "documentCount": len(docs),
        "chunkCount": len(chunks),
        "dlqCount": len(dlq),
        "backedUpAtUtc": payload["backedUpAtUtc"],
    }


def get_rag_storage_status() -> Dict[str, Any]:
    """Reports active SQL metadata backend (PostgreSQL vs SQLite) and Vector DBs (Qdrant deployment / ChromaDB local / FAISS fallback)."""
    _get_engine()
    chroma_host = os.getenv("CHROMA_HOST", "").strip()
    qdrant_url = os.getenv("QDRANT_URL", "").strip()
    qdrant_host = os.getenv("QDRANT_HOST", "").strip()
    use_chroma_local = os.getenv("USE_CHROMA_LOCAL", "False").lower() in ("1", "true", "yes")
    return {
        "sqlMetadataBackend": _ACTIVE_SQL_BACKEND,
        "postgresqlConfigured": RAG_DATABASE_URL.startswith(("postgresql", "postgres")),
        "qdrantConfigured": bool(qdrant_url or qdrant_host),
        "qdrantTarget": qdrant_url or (f"{qdrant_host}:{os.getenv('QDRANT_PORT', '6333')}" if qdrant_host else None),
        "chromaLocalEnabled": use_chroma_local,
        "chromaHostConfigured": bool(chroma_host),
        "chromaHost": chroma_host or None,
        "faissLocalFallback": True,
    }


# ==============================================================================
# MODULE #12: PERSISTENT CONVERSATION SESSION MANAGEMENT
# ==============================================================================

def get_conversation_session(session_id: str) -> Dict[str, Any]:
    """Loads persistent conversation turns and rolling summary from PostgreSQL / SQLite."""
    engine = _get_engine()
    _METADATA.create_all(engine)
    with engine.connect() as conn:
        row = conn.execute(
            select(rag_sessions_tbl).where(rag_sessions_tbl.c.session_id == session_id)
        ).mappings().first()
    if not row:
        return {"sessionId": session_id, "turns": [], "summary": "", "updatedAt": None}
    try:
        turns = json.loads(row["turns_json"] or "[]")
    except Exception:
        turns = []
    return {
        "sessionId": session_id,
        "turns": turns,
        "summary": row["summary"] or "",
        "updatedAt": row["updated_at"],
    }


def append_conversation_turn(
    session_id: str,
    user_query: str,
    assistant_answer: str,
    max_window_messages: int = 6,
) -> Dict[str, Any]:
    """
    Appends a (user, assistant) exchange to persistent storage and summarizes older turns
    when the sliding context window exceeds max_window_messages.
    """
    engine = _get_engine()
    _METADATA.create_all(engine)
    state = get_conversation_session(session_id)
    turns: List[Dict[str, str]] = list(state["turns"])
    summary: str = state["summary"]

    turns.append({"role": "user", "content": user_query})
    turns.append({"role": "assistant", "content": assistant_answer[:400]})

    if len(turns) > max_window_messages:
        overflow = turns[:-max_window_messages]
        turns = turns[-max_window_messages:]
        overflow_topics = [m["content"][:90] for m in overflow if m.get("role") == "user"]
        if overflow_topics:
            addition = "; ".join(overflow_topics)
            summary = f"{summary}; {addition}".strip("; ")[-500:]

    now = _utc_now()
    with engine.begin() as conn:
        existing = conn.execute(
            select(rag_sessions_tbl.c.session_id).where(rag_sessions_tbl.c.session_id == session_id)
        ).first()
        if existing:
            conn.execute(
                update(rag_sessions_tbl)
                .where(rag_sessions_tbl.c.session_id == session_id)
                .values(turns_json=json.dumps(turns), summary=summary, updated_at=now)
            )
        else:
            conn.execute(
                insert(rag_sessions_tbl).values(
                    session_id=session_id,
                    turns_json=json.dumps(turns),
                    summary=summary,
                    updated_at=now,
                )
            )
    return {"sessionId": session_id, "turns": turns, "summary": summary, "updatedAt": now}


def clear_conversation_session(session_id: str) -> Dict[str, Any]:
    """Deletes a conversation session from PostgreSQL / SQLite."""
    engine = _get_engine()
    _METADATA.create_all(engine)
    with engine.begin() as conn:
        conn.execute(delete(rag_sessions_tbl).where(rag_sessions_tbl.c.session_id == session_id))
    return {"status": "SESSION_CLEARED", "sessionId": session_id}
