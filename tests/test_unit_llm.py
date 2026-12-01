"""Unit tests for services/llm_service.py — Ollama API client."""

import json
from unittest.mock import patch, MagicMock

import pytest


# ---------------------------------------------------------------------------
# list_models()
# ---------------------------------------------------------------------------

class TestListModels:
    """Test Ollama model listing."""

    def test_returns_model_names(self, mock_ollama_tags):
        from services.llm_service import list_models
        with patch("services.llm_service.requests.get", return_value=mock_ollama_tags):
            models = list_models()
        assert "comp4431-tutor:latest" in models
        assert "llama3:latest" in models
        assert "qwen3:latest" in models

    def test_returns_empty_on_connection_error(self):
        from services.llm_service import list_models
        with patch("services.llm_service.requests.get", side_effect=ConnectionError("refused")):
            models = list_models()
        assert models == []

    def test_returns_empty_on_bad_response(self):
        from services.llm_service import list_models
        bad_resp = MagicMock()
        bad_resp.ok = False
        with patch("services.llm_service.requests.get", return_value=bad_resp):
            models = list_models()
        assert models == []


# ---------------------------------------------------------------------------
# _check_model_exists()
# ---------------------------------------------------------------------------

class TestCheckModelExists:
    """Test model existence checking with fallback."""

    def test_model_found(self, mock_ollama_tags):
        from services.llm_service import _check_model_exists
        with patch("services.llm_service.requests.get", return_value=mock_ollama_tags):
            result = _check_model_exists("llama3")
        assert result == "llama3"

    def test_model_not_found_falls_back(self, mock_ollama_tags):
        from services.llm_service import _check_model_exists
        with patch("services.llm_service.requests.get", return_value=mock_ollama_tags):
            result = _check_model_exists("nonexistent-model")
        from config import LLM_MODEL_BASE
        assert result == LLM_MODEL_BASE

    def test_neither_model_uses_first_available(self):
        from services.llm_service import _check_model_exists
        resp = MagicMock()
        resp.ok = True
        resp.json.return_value = {
            "models": [{"name": "qwen3.5:2b"}]
        }
        with patch("services.llm_service.requests.get", return_value=resp):
            result = _check_model_exists("nonexistent-model")
        assert result == "qwen3.5:2b"

    def test_no_models_installed_falls_back(self):
        from services.llm_service import _check_model_exists
        resp = MagicMock()
        resp.ok = True
        resp.json.return_value = {"models": []}
        with patch("services.llm_service.requests.get", return_value=resp):
            result = _check_model_exists("nonexistent-model")
        from config import LLM_MODEL_BASE
        assert result == LLM_MODEL_BASE

    def test_connection_error_falls_back(self):
        from services.llm_service import _check_model_exists
        with patch("services.llm_service.requests.get", side_effect=ConnectionError):
            result = _check_model_exists("any-model")
        from config import LLM_MODEL_BASE
        assert result == LLM_MODEL_BASE


# ---------------------------------------------------------------------------
# _resolve_model()
# ---------------------------------------------------------------------------

class TestResolveModel:
    """Test model resolution logic."""

    def test_explicit_model_returned(self):
        from services.llm_service import _resolve_model
        assert _resolve_model("qwen3") == "qwen3"

    def test_none_returns_active_default(self):
        from services.llm_service import _resolve_model, _active_model
        result = _resolve_model(None)
        assert result == _active_model

    def test_empty_string_returns_active_default(self):
        from services.llm_service import _resolve_model, _active_model
        result = _resolve_model("")
        assert result == _active_model


# ---------------------------------------------------------------------------
# chat()
# ---------------------------------------------------------------------------

class TestChat:
    """Test blocking chat completion."""

    def test_successful_chat(self, mock_ollama_chat_response):
        from services.llm_service import chat
        mock_resp = mock_ollama_chat_response("AI stands for Artificial Intelligence.")

        with patch("services.llm_service.requests.post", return_value=mock_resp):
            result = chat("You are a tutor.", "What is AI?")

        assert result == "AI stands for Artificial Intelligence."

    def test_chat_with_history(self, mock_ollama_chat_response):
        from services.llm_service import chat
        mock_resp = mock_ollama_chat_response("Follow-up answer.")

        history = [
            {"role": "user", "content": "What is AI?"},
            {"role": "model", "content": "AI is..."},
        ]

        with patch("services.llm_service.requests.post", return_value=mock_resp) as mock_post:
            result = chat("System", "Tell me more", history=history)

        # Verify history was included in messages
        call_args = mock_post.call_args
        messages = call_args[1]["json"]["messages"]
        # system + 2 history + 1 user = 4
        assert len(messages) == 4
        # "model" role should be converted to "assistant"
        assert messages[2]["role"] == "assistant"

    def test_chat_with_model_override(self, mock_ollama_chat_response):
        from services.llm_service import chat
        mock_resp = mock_ollama_chat_response("Response from qwen3")

        with patch("services.llm_service.requests.post", return_value=mock_resp) as mock_post:
            chat("System", "Hello", model="qwen3")

        call_args = mock_post.call_args
        assert call_args[1]["json"]["model"] == "qwen3"

    def test_chat_sends_correct_options(self, mock_ollama_chat_response):
        from services.llm_service import chat
        mock_resp = mock_ollama_chat_response("Response")

        with patch("services.llm_service.requests.post", return_value=mock_resp) as mock_post:
            chat("System", "Hello")

        call_args = mock_post.call_args
        options = call_args[1]["json"]["options"]
        assert options["temperature"] == 0.7
        assert options["num_predict"] == 2048
        assert call_args[1]["json"]["stream"] is False


# ---------------------------------------------------------------------------
# chat_stream()
# ---------------------------------------------------------------------------

class TestChatStream:
    """Test streaming chat completion."""

    def test_yields_tokens(self, mock_ollama_stream_response):
        from services.llm_service import chat_stream
        mock_resp = mock_ollama_stream_response(["Hello", " ", "world"])

        with patch("services.llm_service._connect_stream", return_value=mock_resp):
            tokens = list(chat_stream("System", "Greet me"))

        assert tokens == ["Hello", " ", "world"]

    def test_stream_retries_on_failure(self, mock_ollama_stream_response):
        from services.llm_service import chat_stream
        import requests as req

        mock_resp = mock_ollama_stream_response(["OK"])
        call_count = 0

        def flaky_connect(messages, model=None):
            nonlocal call_count
            call_count += 1
            if call_count < 3:
                raise req.ConnectionError("Connection refused")
            return mock_resp

        with patch("services.llm_service._connect_stream", side_effect=flaky_connect):
            tokens = list(chat_stream("System", "Hello"))

        assert tokens == ["OK"]
        assert call_count == 3  # 2 failures + 1 success

    def test_stream_raises_after_max_retries(self):
        from services.llm_service import chat_stream
        import requests as req

        with patch("services.llm_service._connect_stream",
                   side_effect=req.ConnectionError("refused")):
            with pytest.raises(req.ConnectionError):
                list(chat_stream("System", "Hello"))


# ---------------------------------------------------------------------------
# chat_parallel()
# ---------------------------------------------------------------------------

class TestChatParallel:
    """Test parallel chat calls (Mode D)."""

    def test_returns_three_results(self, mock_ollama_chat_response):
        from services.llm_service import chat_parallel

        responses = ["Theorist view", "Engineer view", "Simplifier view"]

        def mock_chat(sys_prompt, msg, model=None):
            idx = ["theorist" in sys_prompt.lower(),
                   "engineer" in sys_prompt.lower(),
                   "simplifier" in sys_prompt.lower()]
            for i, match in enumerate(idx):
                if match:
                    return responses[i]
            return "fallback"

        prompt_pairs = [
            ("You are the theorist.", "What is AI?"),
            ("You are the engineer.", "What is AI?"),
            ("You are the simplifier.", "What is AI?"),
        ]

        with patch("services.llm_service.chat", side_effect=mock_chat):
            results = chat_parallel(prompt_pairs)

        assert len(results) == 3
        assert results[0] == "Theorist view"
        assert results[1] == "Engineer view"
        assert results[2] == "Simplifier view"

    def test_parallel_passes_model(self, mock_ollama_chat_response):
        from services.llm_service import chat_parallel

        captured_models = []

        def mock_chat(sys, msg, model=None):
            captured_models.append(model)
            return "response"

        pairs = [("sys1", "msg1"), ("sys2", "msg2")]
        with patch("services.llm_service.chat", side_effect=mock_chat):
            chat_parallel(pairs, model="qwen3")

        assert all(m == "qwen3" for m in captured_models)


# ---------------------------------------------------------------------------
# vision_ocr()
# ---------------------------------------------------------------------------

class TestVisionOcr:
    """Test vision OCR (Mode E)."""

    def test_returns_transcription(self, mock_ollama_chat_response):
        from services.llm_service import vision_ocr
        mock_resp = mock_ollama_chat_response("1. What is AI?\n2. Define ML.")

        with patch("services.llm_service.requests.post", return_value=mock_resp) as mock_post:
            result = vision_ocr("base64imagedata", "image/png")

        assert "What is AI?" in result
        # Verify correct model used
        call_args = mock_post.call_args
        from config import VISION_MODEL
        assert call_args[1]["json"]["model"] == VISION_MODEL

    def test_sends_image_data(self, mock_ollama_chat_response):
        from services.llm_service import vision_ocr
        mock_resp = mock_ollama_chat_response("Transcribed text")

        with patch("services.llm_service.requests.post", return_value=mock_resp) as mock_post:
            vision_ocr("dGVzdGltYWdl", "image/jpeg")

        messages = mock_post.call_args[1]["json"]["messages"]
        assert messages[0]["images"] == ["dGVzdGltYWdl"]
