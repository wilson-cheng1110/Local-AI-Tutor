"""System tests — full end-to-end API endpoint tests using Flask test client.

These test the complete request/response cycle through all API endpoints
with mocked external services (Ollama API).
"""

import io
import json
import os
from unittest.mock import patch, MagicMock

import pytest


# ---------------------------------------------------------------------------
# Helper to create a test app with all mocks
# ---------------------------------------------------------------------------

@pytest.fixture()
def test_app(tmp_path):
    """Create a fully mocked test application."""
    # Mock sentence-transformers (already done in conftest)
    db_path = str(tmp_path / "test.db")
    upload_dir = str(tmp_path / "uploads")
    os.makedirs(upload_dir, exist_ok=True)

    with patch("services.db_service.DB_PATH", db_path), \
         patch("config.UPLOAD_DIR", upload_dir), \
         patch("services.rag_service.UPLOAD_DIR", upload_dir), \
         patch("services.rag_service.DATA_FILE", str(tmp_path / "_index.json")):

        from services.db_service import init_db
        init_db()

        import app as app_module
        app_module.app.config["TESTING"] = True
        app_module.app.config["RATELIMIT_ENABLED"] = False

        # Disable rate limiter for tests
        try:
            app_module.limiter.enabled = False
        except Exception:
            pass

        yield app_module.app


@pytest.fixture()
def tc(test_app):
    """Test client shorthand."""
    return test_app.test_client()


# ---------------------------------------------------------------------------
# GET / — Homepage
# ---------------------------------------------------------------------------

class TestHomepage:
    """Test the main page serves correctly."""

    def test_index_returns_200(self, tc):
        resp = tc.get("/")
        assert resp.status_code == 200

    def test_index_returns_html(self, tc):
        resp = tc.get("/")
        assert b"html" in resp.data.lower() or resp.content_type.startswith("text/html")


# ---------------------------------------------------------------------------
# GET /api/slides
# ---------------------------------------------------------------------------

class TestSlidesEndpoint:
    """Test slide listing endpoint."""

    def test_returns_json(self, tc):
        resp = tc.get("/api/slides")
        assert resp.status_code == 200
        data = resp.get_json()
        assert "slides" in data
        assert "chunks" in data
        assert isinstance(data["slides"], list)
        assert isinstance(data["chunks"], int)


# ---------------------------------------------------------------------------
# GET /api/models
# ---------------------------------------------------------------------------

class TestModelsEndpoint:
    """Test model listing endpoint."""

    def test_returns_model_list(self, tc):
        mock_resp = MagicMock()
        mock_resp.ok = True
        mock_resp.json.return_value = {
            "models": [{"name": "llama3:latest"}, {"name": "qwen3:latest"}]
        }
        with patch("services.llm_service.requests.get", return_value=mock_resp):
            resp = tc.get("/api/models")

        assert resp.status_code == 200
        data = resp.get_json()
        assert "models" in data
        assert "llama3:latest" in data["models"]

    def test_returns_empty_when_ollama_down(self, tc):
        with patch("services.llm_service.requests.get", side_effect=ConnectionError):
            resp = tc.get("/api/models")

        assert resp.status_code == 200
        assert resp.get_json()["models"] == []


# ---------------------------------------------------------------------------
# GET /api/history
# ---------------------------------------------------------------------------

class TestHistoryEndpoint:
    """Test chat history retrieval endpoint."""

    def test_returns_empty_history(self, tc):
        resp = tc.get("/api/history?mode=A")
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["history"] == []

    def test_defaults_to_mode_a(self, tc):
        resp = tc.get("/api/history")
        assert resp.status_code == 200


# ---------------------------------------------------------------------------
# POST /api/history/clear
# ---------------------------------------------------------------------------

class TestClearHistoryEndpoint:
    """Test history clearing endpoint."""

    def test_clears_successfully(self, tc):
        resp = tc.post(
            "/api/history/clear",
            json={"mode": "A"},
            content_type="application/json",
        )
        assert resp.status_code == 200
        assert resp.get_json()["success"] is True

    def test_defaults_to_mode_a(self, tc):
        resp = tc.post(
            "/api/history/clear",
            json={},
            content_type="application/json",
        )
        assert resp.status_code == 200


# ---------------------------------------------------------------------------
# POST /api/chat — Mode A (Socratic Guide)
# ---------------------------------------------------------------------------

class TestChatModeA:
    """Test Mode A: Socratic Guide endpoint."""

    def test_socratic_response(self, tc):
        with patch("app.chat", return_value="What do you think AI means?"):
            resp = tc.post(
                "/api/chat",
                json={"mode": "A", "message": "What is AI?"},
                content_type="application/json",
            )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "reply" in data
        assert "What do you think" in data["reply"]

    def test_socratic_with_model_override(self, tc):
        with patch("app.chat", return_value="Response") as mock_chat:
            tc.post(
                "/api/chat",
                json={"mode": "A", "message": "Hello", "model": "qwen3"},
                content_type="application/json",
            )
        # Verify model was passed through
        _, kwargs = mock_chat.call_args
        assert kwargs.get("model") == "qwen3"


# ---------------------------------------------------------------------------
# POST /api/chat — Mode B (Exam Simulator)
# ---------------------------------------------------------------------------

class TestChatModeB:
    """Test Mode B: Exam Simulator endpoint."""

    def test_generate_quiz(self, tc):
        quiz_json = json.dumps({
            "question": "What is a rational agent?",
            "options": {"A": "A robot", "B": "An agent that maximizes utility", "C": "A human", "D": "A sensor"},
            "answer": "B",
            "explanation": "A rational agent maximizes expected utility.",
            "slide_ref": "Slide 3 of lecture1.pdf",
        })
        with patch("app.get_random_quiz_chunk", return_value=("chunk text", {"page": 3, "filename": "lecture1.pdf"})), \
             patch("app.chat", return_value=quiz_json):
            resp = tc.post(
                "/api/chat",
                json={"mode": "B", "action": "generate"},
                content_type="application/json",
            )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "quiz" in data
        assert data["quiz"]["answer"] == "B"

    def test_answer_quiz_correct(self, tc):
        resp = tc.post(
            "/api/chat",
            json={
                "mode": "B",
                "action": "answer",
                "user_answer": "B",
                "correct_answer": "B",
                "explanation": "Because utility.",
                "slide_ref": "Slide 1",
            },
            content_type="application/json",
        )
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["correct"] is True
        assert "Correct!" in data["reply"]

    def test_answer_quiz_incorrect(self, tc):
        resp = tc.post(
            "/api/chat",
            json={
                "mode": "B",
                "action": "answer",
                "user_answer": "A",
                "correct_answer": "C",
                "explanation": "C is correct.",
                "slide_ref": "Slide 2",
            },
            content_type="application/json",
        )
        data = resp.get_json()
        assert data["correct"] is False
        assert "Incorrect" in data["reply"]

    def test_generate_no_slides(self, tc):
        with patch("app.get_random_quiz_chunk", return_value=(None, None)):
            resp = tc.post(
                "/api/chat",
                json={"mode": "B", "action": "generate"},
                content_type="application/json",
            )
        data = resp.get_json()
        assert "error" in data

    def test_invalid_action(self, tc):
        resp = tc.post(
            "/api/chat",
            json={"mode": "B", "action": "invalid"},
            content_type="application/json",
        )
        assert resp.status_code == 400


# ---------------------------------------------------------------------------
# POST /api/chat — Mode C (Roast My Answer)
# ---------------------------------------------------------------------------

class TestChatModeC:
    """Test Mode C: Roast My Answer endpoint."""

    def test_roast_response(self, tc):
        with patch("app.chat", return_value="You said: 'AI is magic'. INCORRECT. The slide states: 'AI is...'"):
            resp = tc.post(
                "/api/chat",
                json={"mode": "C", "message": "AI is magic"},
                content_type="application/json",
            )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "INCORRECT" in data["reply"]


# ---------------------------------------------------------------------------
# POST /api/chat — Mode D (The Council)
# ---------------------------------------------------------------------------

class TestChatModeD:
    """Test Mode D: The Council (3 parallel perspectives)."""

    def test_council_returns_three_perspectives(self, tc):
        with patch("app.chat_parallel", return_value=[
            "Theorist: AI formal definition...",
            "Engineer: Here's Python code...",
            "Simplifier: Think of AI as a smart waiter...",
        ]):
            resp = tc.post(
                "/api/chat",
                json={"mode": "D", "message": "What is AI?"},
                content_type="application/json",
            )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "council" in data
        assert "theorist" in data["council"]
        assert "engineer" in data["council"]
        assert "simplifier" in data["council"]


# ---------------------------------------------------------------------------
# POST /api/chat — Mode E (Visual Solver)
# ---------------------------------------------------------------------------

class TestChatModeE:
    """Test Mode E: Visual Solver endpoint."""

    def test_visual_solver_full_flow(self, tc):
        with patch("app.vision_ocr", return_value="1. What is the PEAS framework?"), \
             patch("app.chat", return_value="Step 1: PEAS stands for..."), \
             patch("app.get_document_count", return_value=0):
            resp = tc.post(
                "/api/chat",
                json={
                    "mode": "E",
                    "image": "base64encodeddata",
                    "mime_type": "image/png",
                },
                content_type="application/json",
            )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "transcription" in data
        assert "solution" in data
        assert data["transcription"] == "1. What is the PEAS framework?"

    def test_visual_no_image(self, tc):
        resp = tc.post(
            "/api/chat",
            json={"mode": "E"},
            content_type="application/json",
        )
        assert resp.status_code == 400
        assert "error" in resp.get_json()


# ---------------------------------------------------------------------------
# POST /api/chat — Invalid Mode
# ---------------------------------------------------------------------------

class TestChatInvalidMode:
    """Test error handling for invalid modes."""

    def test_invalid_mode_returns_400(self, tc):
        resp = tc.post(
            "/api/chat",
            json={"mode": "Z", "message": "Hello"},
            content_type="application/json",
        )
        assert resp.status_code == 400
        assert "error" in resp.get_json()


# ---------------------------------------------------------------------------
# POST /api/chat — Error Handling
# ---------------------------------------------------------------------------

class TestChatErrorHandling:
    """Test error handling in chat endpoints."""

    def test_llm_error_returns_500(self, tc):
        with patch("app.chat", side_effect=RuntimeError("Ollama is down")):
            resp = tc.post(
                "/api/chat",
                json={"mode": "A", "message": "Hello"},
                content_type="application/json",
            )
        assert resp.status_code == 500
        assert "error" in resp.get_json()

    def test_generic_error_returns_500(self, tc):
        with patch("app.chat", side_effect=Exception("Unexpected")):
            resp = tc.post(
                "/api/chat",
                json={"mode": "A", "message": "Hello"},
                content_type="application/json",
            )
        assert resp.status_code == 500


# ---------------------------------------------------------------------------
# POST /api/chat/stream — Streaming Endpoint
# ---------------------------------------------------------------------------

class TestStreamingEndpoint:
    """Test SSE streaming chat endpoint."""

    def test_stream_returns_sse(self, tc):
        def fake_stream(system, message, history=None, model=None):
            yield "Hello"
            yield " "
            yield "world"

        with patch("app.chat_stream", side_effect=fake_stream):
            resp = tc.post(
                "/api/chat/stream",
                json={"mode": "A", "message": "Greet me"},
                content_type="application/json",
            )

        assert resp.status_code == 200
        assert resp.content_type.startswith("text/event-stream")

        # Parse SSE events
        data_lines = [
            line for line in resp.data.decode().split("\n")
            if line.startswith("data: ")
        ]
        assert len(data_lines) >= 3  # tokens + done

        # Check token events
        first_event = json.loads(data_lines[0].replace("data: ", ""))
        assert "token" in first_event

        # Check done event
        last_event = json.loads(data_lines[-1].replace("data: ", ""))
        assert last_event.get("done") is True

    def test_stream_error_handling(self, tc):
        def failing_stream(system, message, history=None, model=None):
            raise ConnectionError("Ollama offline")

        with patch("app.chat_stream", side_effect=failing_stream):
            resp = tc.post(
                "/api/chat/stream",
                json={"mode": "A", "message": "Hello"},
                content_type="application/json",
            )

        assert resp.status_code == 200  # SSE always returns 200
        data_lines = [
            line for line in resp.data.decode().split("\n")
            if line.startswith("data: ")
        ]
        # Should contain an error event
        has_error = any("error" in line for line in data_lines)
        assert has_error


# ---------------------------------------------------------------------------
# POST /api/upload
# ---------------------------------------------------------------------------

class TestUploadEndpoint:
    """Test file upload endpoint."""

    def test_upload_no_file(self, tc):
        resp = tc.post("/api/upload")
        assert resp.status_code == 400
        assert "error" in resp.get_json()

    def test_upload_invalid_extension(self, tc):
        data = {"file": (io.BytesIO(b"not a pdf"), "notes.txt")}
        resp = tc.post("/api/upload", data=data, content_type="multipart/form-data")
        assert resp.status_code == 400

    def test_upload_invalid_pdf_magic(self, tc):
        data = {"file": (io.BytesIO(b"PK\x03\x04 not a pdf"), "fake.pdf")}
        resp = tc.post("/api/upload", data=data, content_type="multipart/form-data")
        assert resp.status_code == 400
        assert "Invalid file" in resp.get_json()["error"]

    def test_upload_valid_pdf(self, tc):
        pdf_content = b"%PDF-1.4 test content"

        mock_page = MagicMock()
        mock_page.extract_text.return_value = "Test content from PDF"
        mock_reader = MagicMock()
        mock_reader.pages = [mock_page]

        with patch("services.rag_service.PdfReader", return_value=mock_reader), \
             patch("services.rag_service._get_embeddings_batch", return_value=[[0.1] * 384]), \
             patch("services.rag_service._save"):
            data = {"file": (io.BytesIO(pdf_content), "lecture.pdf")}
            resp = tc.post("/api/upload", data=data, content_type="multipart/form-data")

        assert resp.status_code == 200
        result = resp.get_json()
        assert result["success"] is True
        assert result["filename"] == "lecture.pdf"

    def test_upload_unsupported_format(self, tc):
        data = {"file": (io.BytesIO(b"image data"), "photo.jpg")}
        resp = tc.post("/api/upload", data=data, content_type="multipart/form-data")
        assert resp.status_code == 400
        assert "Only PDF and ZIP" in resp.get_json()["error"]


# ---------------------------------------------------------------------------
# POST /api/flashcards
# ---------------------------------------------------------------------------

class TestFlashcardsEndpoint:
    """Test flashcard generation endpoint."""

    def test_generate_flashcards(self, tc):
        card_json = json.dumps({
            "front": "What is a rational agent?",
            "back": "An agent that maximizes expected utility.",
            "slide_ref": "Slide 1 of lecture.pdf",
        })

        with patch("app.get_document_count", return_value=10), \
             patch("app.get_random_chunk", return_value=("chunk text", {"page": 1, "filename": "lecture.pdf"})), \
             patch("app.chat", return_value=card_json):
            resp = tc.post(
                "/api/flashcards",
                json={},
                content_type="application/json",
            )

        assert resp.status_code == 200
        data = resp.get_json()
        assert "cards" in data
        assert len(data["cards"]) >= 1
        assert "front" in data["cards"][0]
        assert "back" in data["cards"][0]

    def test_flashcards_no_slides(self, tc):
        with patch("app.get_document_count", return_value=0):
            resp = tc.post(
                "/api/flashcards",
                json={},
                content_type="application/json",
            )
        assert resp.status_code == 400
        assert "error" in resp.get_json()

    def test_flashcards_with_model_override(self, tc):
        card_json = json.dumps({
            "front": "Q", "back": "A", "slide_ref": "Slide 1"
        })
        with patch("app.get_document_count", return_value=10), \
             patch("app.get_random_chunk", return_value=("chunk", {"page": 1, "filename": "f.pdf"})), \
             patch("app.chat", return_value=card_json) as mock_chat:
            tc.post(
                "/api/flashcards",
                json={"model": "qwen3"},
                content_type="application/json",
            )
        # Verify model was passed
        _, kwargs = mock_chat.call_args
        assert kwargs.get("model") == "qwen3"


# ---------------------------------------------------------------------------
# Input Sanitization in Endpoints
# ---------------------------------------------------------------------------

class TestEndpointSanitization:
    """Test that user input is sanitized at the API level."""

    def test_chat_sanitizes_xss(self, tc):
        with patch("app.chat", return_value="Response") as mock_chat, \
             patch("app.get_document_count", return_value=0):
            tc.post(
                "/api/chat",
                json={"mode": "A", "message": '<script>alert("xss")</script>Hello'},
                content_type="application/json",
            )
        # The message passed to chat should be sanitized
        call_args = mock_chat.call_args
        # user_message is the second positional arg
        user_msg = call_args[0][1] if call_args[0] else ""
        assert "<script>" not in user_msg

    def test_stream_sanitizes_input(self, tc):
        def capture_stream(system, message, history=None, model=None):
            assert "<script>" not in message
            yield "OK"

        with patch("app.chat_stream", side_effect=capture_stream), \
             patch("app.get_document_count", return_value=0):
            tc.post(
                "/api/chat/stream",
                json={"mode": "A", "message": "<script>evil</script>Normal"},
                content_type="application/json",
            )
