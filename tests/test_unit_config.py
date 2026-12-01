"""Unit tests for config.py — environment loading and Modelfile parsing."""

import os
import re
from unittest.mock import patch, mock_open

import pytest


# ---------------------------------------------------------------------------
# _load_modelfile_knowledge()
# ---------------------------------------------------------------------------

class TestLoadModelfileKnowledge:
    """Test Modelfile SYSTEM block extraction."""

    def test_extracts_system_block(self, tmp_path):
        """Should extract text between triple-quoted SYSTEM block."""
        modelfile = tmp_path / "Modelfile"
        modelfile.write_text(
            'FROM llama3\n'
            'SYSTEM """\n'
            'You are an expert AI tutor for COMP4431.\n'
            'Week 1: Introduction to AI.\n'
            '"""\n'
        )
        with patch("config.os.path.dirname", return_value=str(tmp_path)):
            # Re-import to trigger the function
            from config import _load_modelfile_knowledge
            # Call directly with patched path
            with patch("config.os.path.join", return_value=str(modelfile)):
                result = _load_modelfile_knowledge()
        assert "COMP4431" in result
        assert "Week 1" in result

    def test_returns_empty_when_no_modelfile(self, tmp_path):
        """Should return empty string if Modelfile doesn't exist."""
        fake_path = str(tmp_path / "nonexistent_Modelfile")
        with patch("config.os.path.join", return_value=fake_path):
            from config import _load_modelfile_knowledge
            result = _load_modelfile_knowledge()
        assert result == ""

    def test_returns_empty_when_no_system_block(self, tmp_path):
        """Should return empty string if Modelfile has no SYSTEM block."""
        modelfile = tmp_path / "Modelfile"
        modelfile.write_text("FROM llama3\nPARAMETER temperature 0.7\n")
        with patch("config.os.path.join", return_value=str(modelfile)):
            from config import _load_modelfile_knowledge
            result = _load_modelfile_knowledge()
        assert result == ""


# ---------------------------------------------------------------------------
# Config constants
# ---------------------------------------------------------------------------

class TestConfigDefaults:
    """Test that config provides sensible defaults."""

    def test_default_ollama_url(self):
        with patch.dict(os.environ, {}, clear=True):
            # Force reload
            import importlib
            import config
            # Check the default is set
            assert "localhost" in config.OLLAMA_BASE_URL or "127.0.0.1" in config.OLLAMA_BASE_URL

    def test_default_model(self):
        from config import LLM_MODEL
        assert LLM_MODEL  # Should not be empty

    def test_chunk_config(self):
        from config import MAX_CHUNK_SIZE, CHUNK_OVERLAP
        assert MAX_CHUNK_SIZE > 0
        assert CHUNK_OVERLAP > 0
        assert CHUNK_OVERLAP < MAX_CHUNK_SIZE
