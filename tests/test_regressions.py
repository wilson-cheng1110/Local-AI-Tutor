"""Regressions for document privacy, bounded uploads, and recent context."""
import io
import zipfile
from unittest.mock import patch

import pytest


def test_delete_removes_real_filename_metadata(rag_reset, tmp_path):
    rag_reset._documents = [
        {"text": "private note", "metadata": {"filename": "notes.pdf"}},
        {"text": "keep", "metadata": {"filename": "other.pdf"}},
    ]
    (tmp_path / "notes.pdf").write_bytes(b"synthetic")
    with patch.object(rag_reset, "UPLOAD_DIR", str(tmp_path)), patch.object(rag_reset, "DATA_FILE", str(tmp_path / "index.json")):
        assert rag_reset.remove_document("notes.pdf") == 1
        assert not (tmp_path / "notes.pdf").exists()
        assert "private note" not in (tmp_path / "index.json").read_text()


@pytest.mark.parametrize("size,overlap", [(0, 0), (10, 10), (10, -1), (10, 11)])
def test_chunk_settings_cannot_loop_forever(size, overlap):
    from services.rag_service import chunk_text
    with pytest.raises(ValueError):
        chunk_text("synthetic text", size, overlap)


def test_history_uses_recent_messages(temp_db):
    from services.db_service import add_message, get_history
    for number in range(15):
        add_message("synthetic", "A", "user", str(number))
    assert [row["content"] for row in get_history("synthetic", "A", limit=3)] == ["12", "13", "14"]


def test_single_line_modelfile_prompt_loaded():
    from config import COURSE_KNOWLEDGE
    assert "helpful tutor" in COURSE_KNOWLEDGE


def test_invalid_zip_returns_actionable_error(client):
    response = client.post("/api/upload", data={"file": (io.BytesIO(b"broken"), "sample.zip")})
    assert response.status_code == 400
    assert response.is_json


def test_expanded_zip_size_is_bounded(client):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("sample.pdf", b"%PDF" + b"x" * (11 * 1024 * 1024))
    data.seek(0)
    response = client.post("/api/upload", data={"file": (data, "sample.zip")})
    assert response.status_code == 413


def test_corrupt_pdf_is_not_retained(client, tmp_path):
    with patch("app.UPLOAD_DIR", str(tmp_path)):
        response = client.post("/api/upload", data={"file": (io.BytesIO(b"%PDF-1.4 broken"), "sample.pdf")})
    assert response.status_code == 400
    assert not (tmp_path / "sample.pdf").exists()


def test_tagged_model_is_not_silently_replaced():
    from services.llm_service import _check_model_exists
    with patch("services.llm_service.requests.get") as get:
        get.return_value.ok = True
        get.return_value.json.return_value = {"models": [{"name": "gemma2:2b"}]}
        assert _check_model_exists("gemma2:2b") == "gemma2:2b"


def test_cross_origin_upload_is_blocked(client):
    response = client.post("/api/upload", headers={"Origin": "https://unrelated.example"})
    assert response.status_code == 403


def test_non_object_json_returns_validation_error(client):
    assert client.post("/api/chat", json=["invalid"]).status_code == 400


def test_browsers_do_not_share_chat_history(client, temp_db):
    with patch("app.chat", return_value="Synthetic response"):
        assert client.post("/api/chat", json={"message": "Synthetic question", "mode": "A"}).status_code == 200
    assert len(client.get("/api/history").get_json()["history"]) == 2
    with client.application.test_client() as other_browser:
        assert other_browser.get("/api/history").get_json()["history"] == []


@pytest.mark.parametrize("archive", [False, True])
@pytest.mark.parametrize("failure", [ValueError("invalid PDF"), RuntimeError("embedding unavailable")])
def test_failed_replacement_preserves_existing_file(client, tmp_path, archive, failure):
    original = tmp_path / "sample.pdf"
    original.write_bytes(b"previous valid original document")
    content = io.BytesIO(b"%PDF-1.4 broken replacement")
    filename = "sample.pdf"
    if archive:
        zipped = io.BytesIO()
        with zipfile.ZipFile(zipped, "w") as output:
            output.writestr(filename, content.getvalue())
        zipped.seek(0)
        content, filename = zipped, "replacement.zip"
    with patch("app.UPLOAD_DIR", str(tmp_path)), patch("app.add_document", side_effect=failure):
        response = client.post("/api/upload", data={"file": (content, filename)})
    assert response.status_code in (400, 503)
    assert original.read_bytes() == b"previous valid original document"
    assert list(tmp_path.iterdir()) == [original]


def test_failed_index_save_restores_previous_chunks(rag_reset):
    original = {"text": "original notes", "metadata": {"filename": "sample.pdf"}, "embedding": [1.0]}
    rag_reset._documents = [original]
    with patch.object(rag_reset, "extract_text_from_pdf", return_value=[{"text": "new text", "page": 1}]), patch.object(rag_reset, "_get_embeddings_batch", return_value=[[1.0]]), patch.object(rag_reset, "_save", side_effect=OSError("storage unavailable")):
        with pytest.raises(OSError):
            rag_reset.add_document("staged.pdf", "sample.pdf")
    assert rag_reset._documents == [original]


@pytest.mark.parametrize("filename", ["../outside.pdf", "..\\outside.pdf", "C:\\outside.pdf"])
def test_document_delete_rejects_paths(rag_reset, tmp_path, filename):
    with patch.object(rag_reset, "UPLOAD_DIR", str(tmp_path)):
        with pytest.raises(ValueError):
            rag_reset.remove_document(filename)


def test_locked_pdf_publish_restores_index_and_original(client, rag_reset, tmp_path):
    import os
    original = {"text": "original notes", "metadata": {"filename": "sample.pdf"}, "embedding": [1.0]}
    rag_reset._documents = [original]
    original_file = tmp_path / "sample.pdf"
    original_file.write_bytes(b"original document")
    index = tmp_path / "index.json"
    replace = os.replace
    def locked_target(source, destination):
        if os.path.normcase(str(destination)) == os.path.normcase(str(original_file)):
            raise PermissionError("PDF locked by another application")
        return replace(source, destination)
    with patch("app.UPLOAD_DIR", str(tmp_path)), patch.object(rag_reset, "DATA_FILE", str(index)), patch.object(rag_reset, "extract_text_from_pdf", return_value=[{"text": "replacement notes", "page": 1}]), patch.object(rag_reset, "_get_embeddings_batch", return_value=[[1.0]]), patch("app.os.replace", side_effect=locked_target):
        response = client.post("/api/upload", data={"file": (io.BytesIO(b"%PDF-1.4 replacement"), "sample.pdf")})
    assert response.status_code == 503
    assert original_file.read_bytes() == b"original document"
    assert rag_reset._documents == [original]
    assert "replacement notes" not in index.read_text()
    assert "original notes" in index.read_text()
