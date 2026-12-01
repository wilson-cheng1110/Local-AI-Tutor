"""Semantic RAG service using sentence-transformers + cosine similarity.

Uses all-MiniLM-L6-v2 for fast local embeddings (no Ollama dependency).
Documents are persisted as JSON with their embedding vectors.
"""

import json
import os
import random
import requests
import threading
from contextlib import contextmanager

import numpy as np
from pypdf import PdfReader

from config import UPLOAD_DIR, COURSE_DATA_DIR, MAX_CHUNK_SIZE, CHUNK_OVERLAP, OLLAMA_BASE_URL

os.makedirs(UPLOAD_DIR, exist_ok=True)

DATA_FILE = os.path.join(UPLOAD_DIR, "_index.json")

# Load embedding model once at startup (~80MB, very fast inference)
_model = None


def _embedding_model():
    """Load embeddings only when documents actually need semantic processing."""
    global _model
    if _model is None:
        from sentence_transformers import SentenceTransformer
        _model = SentenceTransformer("all-MiniLM-L6-v2")
    return _model

# In-memory document store: list of {text, metadata, embedding}
_documents: list[dict] = []
_loaded = False
_auto_ingested = False
_write_lock = threading.RLock()


@contextmanager
def document_transaction():
    """Roll back indexed notes if publishing the staged PDF fails."""
    with _write_lock:
        _load()
        original = list(_documents)
        try:
            yield
        except Exception:
            _documents[:] = original
            _save()
            raise


def _load():
    global _documents, _loaded
    if _loaded:
        return
    if os.path.exists(DATA_FILE):
        with open(DATA_FILE, "r", encoding="utf-8") as f:
            _documents = json.load(f)
    _loaded = True


def _save():
    temporary = DATA_FILE + ".tmp"
    with open(temporary, "w", encoding="utf-8") as f:
        json.dump(_documents, f, ensure_ascii=False)
    os.replace(temporary, DATA_FILE)


def _get_embedding(text):
    """Get embedding vector using sentence-transformers (local, fast)."""
    if os.getenv("EMBEDDING_BACKEND", "sentence-transformers") == "ollama":
        return _get_embeddings_batch([text])[0]
    return _embedding_model().encode(text[:2000], normalize_embeddings=True).tolist()


def _get_embeddings_batch(texts):
    """Batch encode multiple texts at once (much faster than one-by-one)."""
    truncated = [t[:2000] for t in texts]
    if os.getenv("EMBEDDING_BACKEND", "sentence-transformers") == "ollama":
        response = requests.post(
            f"{OLLAMA_BASE_URL}/api/embed",
            json={"model": os.getenv("EMBEDDING_MODEL", "nomic-embed-text"), "input": truncated},
            timeout=120,
        )
        response.raise_for_status()
        embeddings = response.json()["embeddings"]
        if len(embeddings) != len(truncated) or any(not vector for vector in embeddings):
            raise ValueError("Embedding model returned incomplete vectors")
        return embeddings
    return _embedding_model().encode(truncated, normalize_embeddings=True, show_progress_bar=False).tolist()


def _cosine_sim(vec_a, vec_b):
    """Compute cosine similarity between two normalized vectors."""
    # With normalized vectors, cosine similarity = dot product
    return float(np.dot(vec_a, vec_b))


# ── PDF Processing ────────────────────────────────────────────────────────────

def extract_text_from_pdf(filepath):
    reader = PdfReader(filepath)
    pages = []
    for i, page in enumerate(reader.pages):
        text = page.extract_text() or ""
        if text.strip():
            pages.append({"text": text, "page": i + 1})
    return pages


def chunk_text(text, chunk_size=MAX_CHUNK_SIZE, overlap=CHUNK_OVERLAP):
    if chunk_size <= 0 or overlap < 0 or overlap >= chunk_size:
        raise ValueError("Require chunk_size > overlap >= 0")
    chunks = []
    start = 0
    while start < len(text):
        end = start + chunk_size
        chunks.append(text[start:end])
        start = end - overlap
    return chunks


# ── Document Management ───────────────────────────────────────────────────────

def add_document(filepath, filename):
    """Process a PDF and add its chunks with embeddings to the index."""
    _load()
    pages = extract_text_from_pdf(filepath)

    # Collect all chunks first for batch embedding
    all_chunks = []
    all_meta = []
    for page_data in pages:
        chunks = chunk_text(page_data["text"])
        for i, chunk in enumerate(chunks):
            if not chunk.strip():
                continue
            all_chunks.append(chunk)
            all_meta.append({
                "filename": filename,
                "page": page_data["page"],
                "chunk_index": i,
            })

    if not all_chunks:
        return 0

    # Batch encode all chunks at once (much faster)
    embeddings = _get_embeddings_batch(all_chunks)

    # Re-uploading a filename replaces its old text instead of retaining stale notes.
    original_documents = list(_documents)
    _documents[:] = [d for d in _documents if d.get("metadata", {}).get("filename") != filename]
    for chunk, meta, emb in zip(all_chunks, all_meta, embeddings):
        _documents.append({
            "text": chunk,
            "metadata": meta,
            "embedding": emb,
        })

    try:
        _save()
    except Exception:
        _documents[:] = original_documents
        raise


def _ingest_quiz_pdf(filepath, filename):
    """Ingest a quiz PDF with special metadata tagging for exam mode."""
    pages = extract_text_from_pdf(filepath)

    all_chunks = []
    all_meta = []
    for page_data in pages:
        chunks = chunk_text(page_data["text"])
        for i, chunk in enumerate(chunks):
            if not chunk.strip():
                continue
            all_chunks.append(chunk)
            all_meta.append({
                "filename": filename,
                "page": page_data["page"],
                "chunk_index": i,
                "type": "quiz",
            })

    if not all_chunks:
        return

    embeddings = _get_embeddings_batch(all_chunks)

    for chunk, meta, emb in zip(all_chunks, all_meta, embeddings):
        _documents.append({
            "text": chunk,
            "metadata": meta,
            "embedding": emb,
        })


def auto_ingest_course_data():
    """Auto-ingest all PDFs from the course data directory on startup."""
    global _auto_ingested
    if _auto_ingested:
        return
    _load()

    if not os.path.exists(COURSE_DATA_DIR):
        print(f"[RAG] Course data directory not found: {COURSE_DATA_DIR}")
        _auto_ingested = True
        return

    # Collect existing filenames to avoid re-indexing
    existing_files = {d["metadata"]["filename"] for d in _documents if "metadata" in d}

    ingested_count = 0
    for root, dirs, files in os.walk(COURSE_DATA_DIR):
        for fname in sorted(files):
            if not fname.lower().endswith(".pdf"):
                continue
            if fname in existing_files:
                continue

            filepath = os.path.join(root, fname)
            try:
                is_quiz = "quiz" in root.lower() or "quiz" in fname.lower()

                if is_quiz:
                    _ingest_quiz_pdf(filepath, fname)
                else:
                    # Inline ingestion (no _save per file — batch save at end)
                    pages = extract_text_from_pdf(filepath)
                    all_chunks = []
                    all_meta = []
                    for page_data in pages:
                        chunks = chunk_text(page_data["text"])
                        for i, chunk in enumerate(chunks):
                            if not chunk.strip():
                                continue
                            all_chunks.append(chunk)
                            all_meta.append({
                                "filename": fname,
                                "page": page_data["page"],
                                "chunk_index": i,
                            })
                    if all_chunks:
                        embeddings = _get_embeddings_batch(all_chunks)
                        for chunk, meta, emb in zip(all_chunks, all_meta, embeddings):
                            _documents.append({
                                "text": chunk,
                                "metadata": meta,
                                "embedding": emb,
                            })

                ingested_count += 1
                print(f"[RAG] Ingested: {fname}")
            except Exception as e:
                print(f"[RAG] Failed to ingest {fname}: {e}")

    if ingested_count > 0:
        _save()
        print(f"[RAG] Auto-ingest complete: {ingested_count} new documents. Total chunks: {len(_documents)}")
    else:
        print(f"[RAG] All {len(existing_files)} documents already indexed. Total chunks: {len(_documents)}")

    _auto_ingested = True


def search(query, n_results=3):
    """Semantic search using cosine similarity on sentence-transformer embeddings."""
    _load()
    if not _documents:
        return {"documents": [[]], "metadatas": [[]]}

    query_embedding = _get_embedding(query)

    scored = []
    for doc in _documents:
        emb = doc.get("embedding")
        if not emb:
            continue
        if len(query_embedding) != len(emb):
            raise RuntimeError("Embedding model changed. Delete and re-upload documents to rebuild the index.")
        score = _cosine_sim(query_embedding, emb)
        scored.append((score, doc))

    scored.sort(key=lambda x: x[0], reverse=True)
    top = scored[:n_results]

    return {
        "documents": [[d["text"] for _, d in top]],
        "metadatas": [[d["metadata"] for _, d in top]],
    }


def get_random_chunk():
    _load()
    if not _documents:
        return None, None
    doc = random.choice(_documents)
    return doc["text"], doc["metadata"]


def get_random_quiz_chunk():
    """Get a random chunk specifically from quiz-tagged documents."""
    _load()
    quiz_docs = [d for d in _documents if d.get("metadata", {}).get("type") == "quiz"]
    if not quiz_docs:
        return get_random_chunk()
    doc = random.choice(quiz_docs)
    return doc["text"], doc["metadata"]


def get_document_count():
    _load()
    return len(_documents)


def list_uploaded_files():
    if not os.path.exists(UPLOAD_DIR):
        return []
    return [f for f in os.listdir(UPLOAD_DIR) if f.lower().endswith(".pdf")]


def remove_document(filename):
    """Remove a document's file and all its chunks from the index."""
    root = os.path.realpath(UPLOAD_DIR)
    filepath = os.path.realpath(os.path.join(root, filename))
    if not filename or filename != os.path.basename(filename) or os.path.commonpath([root, filepath]) != root:
        raise ValueError("Invalid document filename")
    _load()
    global _documents
    # Remove chunks matching this filename
    before = len(_documents)
    _documents = [d for d in _documents if d.get("metadata", {}).get("filename", d.get("metadata", {}).get("source")) != filename]
    removed = before - len(_documents)
    if removed > 0:
        _save()
    # Delete the file from disk
    filepath = os.path.join(UPLOAD_DIR, filename)
    if os.path.exists(filepath):
        os.remove(filepath)
    return removed
