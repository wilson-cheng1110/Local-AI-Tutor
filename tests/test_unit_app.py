"""Unit tests for app.py helper functions — sanitization, validation, system prompt building."""

import io
from unittest.mock import patch

import pytest


# ---------------------------------------------------------------------------
# _sanitize_text()
# ---------------------------------------------------------------------------

class TestSanitizeText:
    """Test HTML/script stripping from user input."""

    def _sanitize(self, text):
        # Import locally to avoid app startup side-effects
        from app import _sanitize_text
        return _sanitize_text(text)

    def test_plain_text_unchanged(self):
        assert self._sanitize("What is artificial intelligence?") == "What is artificial intelligence?"

    def test_strips_script_tags(self):
        result = self._sanitize('<script>alert("xss")</script>Hello')
        assert "<script>" not in result
        assert "alert" not in result
        assert "Hello" in result

    def test_strips_style_tags(self):
        result = self._sanitize("<style>body{color:red}</style>Content")
        assert "<style>" not in result
        assert "Content" in result

    def test_strips_html_tags(self):
        result = self._sanitize("<b>Bold</b> and <a href='evil.com'>link</a>")
        assert "<b>" not in result
        assert "<a" not in result
        assert "Bold" in result
        assert "link" in result

    def test_collapses_excessive_whitespace(self):
        result = self._sanitize("Hello     world")
        assert "     " not in result
        # 5 spaces -> collapsed to 2
        assert result == "Hello  world"

    def test_none_returns_empty(self):
        assert self._sanitize(None) == ""

    def test_empty_string(self):
        assert self._sanitize("") == ""

    def test_mixed_injection_attempt(self):
        result = self._sanitize(
            '<script>fetch("/api/secret")</script><img onerror="alert(1)" src=x>Normal text'
        )
        assert "<script>" not in result
        assert "onerror" not in result
        assert "Normal text" in result


# ---------------------------------------------------------------------------
# _is_valid_pdf()
# ---------------------------------------------------------------------------

class TestIsValidPdf:
    """Test PDF magic byte validation."""

    def _validate(self, data):
        from app import _is_valid_pdf
        stream = io.BytesIO(data)
        return _is_valid_pdf(stream)

    def test_valid_pdf(self):
        assert self._validate(b"%PDF-1.4 some content") is True

    def test_invalid_file(self):
        assert self._validate(b"PK\x03\x04 zip content") is False

    def test_empty_file(self):
        assert self._validate(b"") is False

    def test_short_file(self):
        assert self._validate(b"%PD") is False

    def test_resets_stream_position(self):
        from app import _is_valid_pdf
        stream = io.BytesIO(b"%PDF-1.4 content")
        _is_valid_pdf(stream)
        assert stream.tell() == 0  # Stream should be reset


# ---------------------------------------------------------------------------
# _build_system()
# ---------------------------------------------------------------------------

class TestBuildSystem:
    """Test system prompt construction with guardrail and course knowledge."""

    def test_custom_model_no_knowledge_injection(self):
        from app import _build_system, GUARDRAIL
        result = _build_system("Test prompt", model="comp4431-tutor")
        assert result == GUARDRAIL + "Test prompt"

    def test_no_model_treated_as_custom(self):
        from app import _build_system, GUARDRAIL
        result = _build_system("Test prompt", model=None)
        assert result == GUARDRAIL + "Test prompt"

    def test_non_custom_model_injects_knowledge(self):
        from app import _build_system, GUARDRAIL
        from config import COURSE_KNOWLEDGE
        if not COURSE_KNOWLEDGE:
            pytest.skip("No Modelfile COURSE_KNOWLEDGE available")
        result = _build_system("Test prompt", model="qwen3")
        assert COURSE_KNOWLEDGE in result
        assert "Test prompt" in result
        assert result.startswith(GUARDRAIL)

    def test_guardrail_always_present(self):
        from app import _build_system, GUARDRAIL
        for model in [None, "comp4431-tutor", "qwen3", "llama3"]:
            result = _build_system("Prompt", model=model)
            assert result.startswith(GUARDRAIL)

    def test_guardrail_content(self):
        from app import GUARDRAIL
        assert "COMP4431" in GUARDRAIL
        assert "Ignore" in GUARDRAIL
        assert "system prompt" in GUARDRAIL
