"""Shared fixtures for all test modules."""

import io
import json
import os
import sqlite3
import sys
import tempfile
from unittest.mock import MagicMock, patch

import pytest

# Ensure project root is on sys.path
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)


# ---------------------------------------------------------------------------
# Mock heavy imports BEFORE any project code is imported.
# sentence-transformers loads an 80 MB model at import time — skip it in tests.
# ---------------------------------------------------------------------------

import numpy as _np

_mock_st_model = MagicMock()


def _fake_encode(text_or_texts, **kwargs):
    """Mimic SentenceTransformer.encode — 1D for single text, 2D for list."""
    if isinstance(text_or_texts, str):
        return _np.array([0.1] * 384)
    return _np.array([[0.1] * 384 for _ in text_or_texts])


_mock_st_model.encode.side_effect = _fake_encode


def _fake_sentence_transformer(name, **kwargs):
    return _mock_st_model


# Patch at the module level so `from sentence_transformers import ...` works
_st_patcher = patch.dict(
    "sys.modules",
    {
        "sentence_transformers": MagicMock(SentenceTransformer=_fake_sentence_transformer),
    },
)
_st_patcher.start()


# ---------------------------------------------------------------------------
# Flask app fixture (import app AFTER mocking heavy deps)
# ---------------------------------------------------------------------------

@pytest.fixture()
def app():
    """Create and configure a test Flask application."""
    # Patch Ollama calls and DB/RAG startup side-effects
    with patch("services.llm_service.requests") as mock_requests, \
         patch("services.rag_service._model", _mock_st_model), \
         patch("services.db_service.DB_PATH", ":memory:"):

        # Mock Ollama /api/tags for _check_model_exists at import
        mock_resp = MagicMock()
        mock_resp.ok = True
        mock_resp.json.return_value = {
            "models": [{"name": "comp4431-tutor:latest"}, {"name": "llama3:latest"}]
        }
        mock_requests.get.return_value = mock_resp

        import app as app_module

        app_module.app.config["TESTING"] = True
        app_module.app.config["RATELIMIT_ENABLED"] = False

        yield app_module.app


@pytest.fixture()
def client(app):
    """Flask test client."""
    return app.test_client()


# ---------------------------------------------------------------------------
# Temporary database
# ---------------------------------------------------------------------------

@pytest.fixture()
def temp_db(tmp_path):
    """Provide a temporary SQLite database for db_service tests."""
    db_path = str(tmp_path / "test_tutor.db")
    with patch("services.db_service.DB_PATH", db_path):
        from services.db_service import init_db
        init_db()
        yield db_path


# ---------------------------------------------------------------------------
# RAG service fixtures
# ---------------------------------------------------------------------------

@pytest.fixture()
def rag_reset():
    """Reset RAG service global state between tests."""
    import services.rag_service as rag

    original_docs = rag._documents
    original_loaded = rag._loaded
    original_auto = rag._auto_ingested

    rag._documents = []
    rag._loaded = True  # Prevent lazy-load from disk
    rag._auto_ingested = False

    yield rag

    rag._documents = original_docs
    rag._loaded = original_loaded
    rag._auto_ingested = original_auto


@pytest.fixture()
def sample_documents():
    """Provide sample document entries for RAG testing."""
    import numpy as np

    def _make_doc(text, filename="test.pdf", page=1, chunk_index=0, doc_type=None):
        # Create a deterministic fake embedding from the text hash
        rng = np.random.RandomState(hash(text) % (2**31))
        vec = rng.randn(384).astype(float)
        vec = vec / np.linalg.norm(vec)
        meta = {"filename": filename, "page": page, "chunk_index": chunk_index}
        if doc_type:
            meta["type"] = doc_type
        return {"text": text, "metadata": meta, "embedding": vec.tolist()}

    return _make_doc


# ---------------------------------------------------------------------------
# PDF fixtures
# ---------------------------------------------------------------------------

@pytest.fixture()
def fake_pdf_bytes():
    """Minimal valid PDF file content (just the header)."""
    return b"%PDF-1.4 fake pdf content for testing"


@pytest.fixture()
def fake_pdf_file(tmp_path, fake_pdf_bytes):
    """Write a minimal PDF file to disk and return its path."""
    pdf_path = tmp_path / "test_lecture.pdf"
    pdf_path.write_bytes(fake_pdf_bytes)
    return str(pdf_path)


@pytest.fixture()
def fake_pdf_stream(fake_pdf_bytes):
    """Return a BytesIO stream that looks like a PDF (for upload testing)."""
    return io.BytesIO(fake_pdf_bytes)


# ---------------------------------------------------------------------------
# Ollama API mock responses
# ---------------------------------------------------------------------------

@pytest.fixture()
def mock_ollama_chat_response():
    """Standard Ollama /api/chat response (non-streaming)."""
    def _make(content="This is a test response."):
        resp = MagicMock()
        resp.ok = True
        resp.status_code = 200
        resp.json.return_value = {"message": {"content": content}}
        resp.raise_for_status.return_value = None
        return resp
    return _make


@pytest.fixture()
def mock_ollama_stream_response():
    """Ollama streaming response (iter_lines yields JSON lines)."""
    def _make(tokens=None):
        if tokens is None:
            tokens = ["Hello", " ", "world", "!"]
        lines = []
        for tok in tokens:
            lines.append(json.dumps({"message": {"content": tok}, "done": False}).encode())
        lines.append(json.dumps({"message": {"content": ""}, "done": True}).encode())

        resp = MagicMock()
        resp.ok = True
        resp.status_code = 200
        resp.raise_for_status.return_value = None
        resp.iter_lines.return_value = iter(lines)
        return resp
    return _make


@pytest.fixture()
def mock_ollama_tags():
    """Ollama /api/tags response listing available models."""
    resp = MagicMock()
    resp.ok = True
    resp.json.return_value = {
        "models": [
            {"name": "comp4431-tutor:latest"},
            {"name": "llama3:latest"},
            {"name": "qwen3:latest"},
            {"name": "llava:latest"},
        ]
    }
    return resp
