"""Unit tests for services/rag_service.py — RAG vector search and PDF processing."""

import json
import os
from unittest.mock import patch, MagicMock

import numpy as np
import pytest


# ---------------------------------------------------------------------------
# chunk_text()
# ---------------------------------------------------------------------------

class TestChunkText:
    """Test text chunking with sliding window."""

    def test_short_text_single_chunk(self):
        from services.rag_service import chunk_text
        result = chunk_text("Hello world", chunk_size=100, overlap=10)
        assert result == ["Hello world"]

    def test_exact_chunk_size(self):
        from services.rag_service import chunk_text
        text = "a" * 100
        result = chunk_text(text, chunk_size=100, overlap=10)
        # Sliding window: first chunk [0:100], then start=90 < 100 so second chunk [90:190]="a"*10
        assert len(result) == 2
        assert result[0] == text
        assert result[1] == "a" * 10

    def test_overlap_produces_correct_chunks(self):
        from services.rag_service import chunk_text
        text = "0123456789" * 3  # 30 chars
        result = chunk_text(text, chunk_size=10, overlap=3)
        assert len(result) >= 3
        # First chunk: 0..9, second starts at 7 (10-3)
        assert result[0] == "0123456789"
        assert result[1] == "7890123456"

    def test_empty_text(self):
        from services.rag_service import chunk_text
        result = chunk_text("", chunk_size=100, overlap=10)
        # Empty string: while 0 < 0 is False, so loop doesn't execute
        assert result == []

    def test_overlap_zero(self):
        from services.rag_service import chunk_text
        text = "abcdefghij"  # 10 chars
        result = chunk_text(text, chunk_size=5, overlap=0)
        assert result == ["abcde", "fghij"]

    def test_default_params(self):
        from services.rag_service import chunk_text
        text = "x" * 2000
        result = chunk_text(text)
        # Default chunk_size=1000, overlap=100 → step=900
        assert len(result) >= 2


# ---------------------------------------------------------------------------
# _cosine_sim()
# ---------------------------------------------------------------------------

class TestCosineSim:
    """Test cosine similarity computation."""

    def test_identical_vectors(self):
        from services.rag_service import _cosine_sim
        vec = [1.0, 0.0, 0.0]
        assert _cosine_sim(vec, vec) == pytest.approx(1.0)

    def test_orthogonal_vectors(self):
        from services.rag_service import _cosine_sim
        a = [1.0, 0.0, 0.0]
        b = [0.0, 1.0, 0.0]
        assert _cosine_sim(a, b) == pytest.approx(0.0)

    def test_opposite_vectors(self):
        from services.rag_service import _cosine_sim
        a = [1.0, 0.0]
        b = [-1.0, 0.0]
        assert _cosine_sim(a, b) == pytest.approx(-1.0)

    def test_similar_vectors(self):
        from services.rag_service import _cosine_sim
        import math
        # Normalized vectors for proper cosine similarity
        a = [1.0 / math.sqrt(2), 1.0 / math.sqrt(2), 0.0]
        b = [1.0, 0.0, 0.0]
        sim = _cosine_sim(a, b)
        assert 0 < sim < 1  # ~0.707


# ---------------------------------------------------------------------------
# search()
# ---------------------------------------------------------------------------

class TestSearch:
    """Test semantic search functionality."""

    def test_empty_index_returns_empty(self, rag_reset):
        result = rag_reset.search("test query")
        assert result == {"documents": [[]], "metadatas": [[]]}

    def test_returns_top_n_results(self, rag_reset, sample_documents):
        rag_reset._documents = [
            sample_documents("AI is artificial intelligence", "lec1.pdf", 1, 0),
            sample_documents("Machine learning is a subset of AI", "lec2.pdf", 2, 0),
            sample_documents("Deep learning uses neural networks", "lec3.pdf", 3, 0),
            sample_documents("Cooking recipes for pasta", "food.pdf", 1, 0),
        ]

        # Mock embedding for the query
        with patch.object(rag_reset, "_get_embedding", return_value=[0.1] * 384):
            result = rag_reset.search("What is AI?", n_results=2)

        assert len(result["documents"][0]) == 2
        assert len(result["metadatas"][0]) == 2

    def test_search_returns_metadata(self, rag_reset, sample_documents):
        rag_reset._documents = [
            sample_documents("Test content", "slides.pdf", 5, 2),
        ]

        with patch.object(rag_reset, "_get_embedding", return_value=[0.1] * 384):
            result = rag_reset.search("test", n_results=1)

        meta = result["metadatas"][0][0]
        assert meta["filename"] == "slides.pdf"
        assert meta["page"] == 5
        assert meta["chunk_index"] == 2

    def test_documents_without_embeddings_skipped(self, rag_reset):
        rag_reset._documents = [
            {"text": "No embedding", "metadata": {"filename": "bad.pdf"}},
        ]
        with patch.object(rag_reset, "_get_embedding", return_value=[0.1] * 384):
            result = rag_reset.search("test")
        assert result["documents"][0] == []


# ---------------------------------------------------------------------------
# get_random_chunk() / get_random_quiz_chunk()
# ---------------------------------------------------------------------------

class TestRandomChunks:
    """Test random chunk retrieval."""

    def test_random_chunk_empty(self, rag_reset):
        text, meta = rag_reset.get_random_chunk()
        assert text is None
        assert meta is None

    def test_random_chunk_returns_valid(self, rag_reset, sample_documents):
        rag_reset._documents = [sample_documents("Content A"), sample_documents("Content B")]
        text, meta = rag_reset.get_random_chunk()
        assert text in ("Content A", "Content B")
        assert meta is not None

    def test_random_quiz_chunk_prefers_quiz(self, rag_reset, sample_documents):
        rag_reset._documents = [
            sample_documents("Regular content"),
            sample_documents("Quiz question", doc_type="quiz"),
        ]
        # Over many calls, should sometimes return quiz chunk
        found_quiz = False
        for _ in range(50):
            text, meta = rag_reset.get_random_quiz_chunk()
            if meta.get("type") == "quiz":
                found_quiz = True
                break
        assert found_quiz

    def test_random_quiz_falls_back_to_any(self, rag_reset, sample_documents):
        rag_reset._documents = [sample_documents("Only regular content")]
        text, meta = rag_reset.get_random_quiz_chunk()
        assert text == "Only regular content"


# ---------------------------------------------------------------------------
# get_document_count() / list_uploaded_files()
# ---------------------------------------------------------------------------

class TestDocumentManagement:
    """Test document counting and file listing."""

    def test_document_count_empty(self, rag_reset):
        assert rag_reset.get_document_count() == 0

    def test_document_count(self, rag_reset, sample_documents):
        rag_reset._documents = [sample_documents(f"Doc {i}") for i in range(5)]
        assert rag_reset.get_document_count() == 5

    def test_list_uploaded_files(self, tmp_path):
        from services.rag_service import list_uploaded_files
        # Create fake PDFs
        (tmp_path / "lecture1.pdf").write_bytes(b"%PDF")
        (tmp_path / "lecture2.pdf").write_bytes(b"%PDF")
        (tmp_path / "notes.txt").write_bytes(b"text")

        with patch("services.rag_service.UPLOAD_DIR", str(tmp_path)):
            files = list_uploaded_files()

        assert sorted(files) == ["lecture1.pdf", "lecture2.pdf"]

    def test_list_uploaded_files_missing_dir(self):
        from services.rag_service import list_uploaded_files
        with patch("services.rag_service.UPLOAD_DIR", "/nonexistent/path"):
            assert list_uploaded_files() == []


# ---------------------------------------------------------------------------
# extract_text_from_pdf()
# ---------------------------------------------------------------------------

class TestExtractTextFromPdf:
    """Test PDF text extraction."""

    def test_extracts_pages(self):
        from services.rag_service import extract_text_from_pdf

        mock_page = MagicMock()
        mock_page.extract_text.return_value = "Page 1 content about AI."
        mock_reader = MagicMock()
        mock_reader.pages = [mock_page]

        with patch("services.rag_service.PdfReader", return_value=mock_reader):
            pages = extract_text_from_pdf("fake.pdf")

        assert len(pages) == 1
        assert pages[0]["text"] == "Page 1 content about AI."
        assert pages[0]["page"] == 1

    def test_skips_empty_pages(self):
        from services.rag_service import extract_text_from_pdf

        page1 = MagicMock()
        page1.extract_text.return_value = "Content"
        page2 = MagicMock()
        page2.extract_text.return_value = ""
        page3 = MagicMock()
        page3.extract_text.return_value = "   "
        mock_reader = MagicMock()
        mock_reader.pages = [page1, page2, page3]

        with patch("services.rag_service.PdfReader", return_value=mock_reader):
            pages = extract_text_from_pdf("fake.pdf")

        assert len(pages) == 1  # Only page1 has non-empty text

    def test_multiple_pages(self):
        from services.rag_service import extract_text_from_pdf

        pages_data = []
        for i in range(3):
            p = MagicMock()
            p.extract_text.return_value = f"Page {i+1} text"
            pages_data.append(p)

        mock_reader = MagicMock()
        mock_reader.pages = pages_data

        with patch("services.rag_service.PdfReader", return_value=mock_reader):
            pages = extract_text_from_pdf("multi.pdf")

        assert len(pages) == 3
        assert pages[2]["page"] == 3


# ---------------------------------------------------------------------------
# add_document()
# ---------------------------------------------------------------------------

class TestAddDocument:
    """Test document ingestion pipeline."""

    def test_add_document_creates_entries(self, rag_reset):
        mock_page = MagicMock()
        mock_page.extract_text.return_value = "Short content about AI"
        mock_reader = MagicMock()
        mock_reader.pages = [mock_page]

        with patch("services.rag_service.PdfReader", return_value=mock_reader), \
             patch("services.rag_service._save"):
            rag_reset.add_document("test.pdf", "test.pdf")

        assert len(rag_reset._documents) >= 1
        assert rag_reset._documents[0]["text"] == "Short content about AI"
        assert rag_reset._documents[0]["metadata"]["filename"] == "test.pdf"

    def test_add_document_saves_to_disk(self, rag_reset):
        mock_page = MagicMock()
        mock_page.extract_text.return_value = "Content"
        mock_reader = MagicMock()
        mock_reader.pages = [mock_page]

        with patch("services.rag_service.PdfReader", return_value=mock_reader), \
             patch("services.rag_service._save") as mock_save:
            rag_reset.add_document("test.pdf", "test.pdf")

        mock_save.assert_called_once()

    def test_add_document_skips_empty_chunks(self, rag_reset):
        mock_page = MagicMock()
        mock_page.extract_text.return_value = "   "
        mock_reader = MagicMock()
        mock_reader.pages = [mock_page]

        with patch("services.rag_service.PdfReader", return_value=mock_reader), \
             patch("services.rag_service._save"):
            rag_reset.add_document("empty.pdf", "empty.pdf")

        assert len(rag_reset._documents) == 0
