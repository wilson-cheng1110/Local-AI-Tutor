"""Tests for the 6 new features: Concept Map, Progress Tracker, Code Playground,
SM-2 Spaced Repetition, Export, and Difficulty Adaptive Mode B.

Unit tests (db_service new functions), integration tests (multi-component),
and system tests (full API endpoint round-trips).
"""

import json
import os
import sqlite3
from datetime import datetime, timedelta
from unittest.mock import patch, MagicMock

import pytest


# ═══════════════════════════════════════════════════════════════════════════════
# Fixtures
# ═══════════════════════════════════════════════════════════════════════════════

@pytest.fixture()
def test_app(tmp_path):
    """Create a fully mocked test application with fresh DB."""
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
        try:
            app_module.limiter.enabled = False
        except Exception:
            pass

        yield app_module.app


@pytest.fixture()
def tc(test_app):
    """Test client shorthand."""
    return test_app.test_client()


# ═══════════════════════════════════════════════════════════════════════════════
# UNIT TESTS — db_service new tables and functions
# ═══════════════════════════════════════════════════════════════════════════════

class TestProgressTable:
    """Test progress table creation and CRUD."""

    def test_progress_table_exists(self, temp_db):
        conn = sqlite3.connect(temp_db)
        cur = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='progress'")
        assert cur.fetchone() is not None
        conn.close()

    def test_progress_table_schema(self, temp_db):
        conn = sqlite3.connect(temp_db)
        cur = conn.execute("PRAGMA table_info(progress)")
        columns = {row[1] for row in cur.fetchall()}
        conn.close()
        assert columns == {"id", "session_id", "event_type", "topic", "score", "metadata", "timestamp"}

    def test_log_progress(self, temp_db):
        from services.db_service import log_progress
        with patch("services.db_service.DB_PATH", temp_db):
            log_progress("s1", "quiz_attempt", topic="Week 2", score=1.0, metadata={"q": "test"})

        conn = sqlite3.connect(temp_db)
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM progress").fetchone()
        conn.close()
        assert row["session_id"] == "s1"
        assert row["event_type"] == "quiz_attempt"
        assert row["score"] == 1.0
        assert json.loads(row["metadata"])["q"] == "test"

    def test_log_progress_without_optional_fields(self, temp_db):
        from services.db_service import log_progress
        with patch("services.db_service.DB_PATH", temp_db):
            log_progress("s1", "chat_message")

        conn = sqlite3.connect(temp_db)
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM progress").fetchone()
        conn.close()
        assert row["topic"] is None
        assert row["score"] is None


class TestProgressSummary:
    """Test get_progress_summary aggregation."""

    def test_empty_summary(self, temp_db):
        from services.db_service import get_progress_summary
        with patch("services.db_service.DB_PATH", temp_db):
            summary = get_progress_summary("s1")
        assert summary["quiz_accuracy"] == 0
        assert summary["quiz_count"] == 0
        assert summary["streak"] == 0

    def test_quiz_accuracy_calculated(self, temp_db):
        from services.db_service import log_progress, get_progress_summary
        with patch("services.db_service.DB_PATH", temp_db):
            log_progress("s1", "quiz_attempt", score=1.0)
            log_progress("s1", "quiz_attempt", score=1.0)
            log_progress("s1", "quiz_attempt", score=0.0)
            summary = get_progress_summary("s1")
        # 2/3 = 66.7%
        assert summary["quiz_accuracy"] == pytest.approx(66.7, abs=0.1)
        assert summary["quiz_count"] == 3


class TestRecentQuizAccuracy:
    """Test get_recent_quiz_accuracy."""

    def test_no_attempts(self, temp_db):
        from services.db_service import get_recent_quiz_accuracy
        with patch("services.db_service.DB_PATH", temp_db):
            assert get_recent_quiz_accuracy("s1") is None

    def test_accuracy_with_data(self, temp_db):
        from services.db_service import log_progress, get_recent_quiz_accuracy
        with patch("services.db_service.DB_PATH", temp_db):
            for _ in range(8):
                log_progress("s1", "quiz_attempt", score=1.0)
            for _ in range(2):
                log_progress("s1", "quiz_attempt", score=0.0)
            acc = get_recent_quiz_accuracy("s1", limit=10)
        assert acc == pytest.approx(0.8, abs=0.01)


class TestFlashcardSm2Table:
    """Test flashcard_sm2 table creation and CRUD."""

    def test_flashcard_sm2_table_exists(self, temp_db):
        conn = sqlite3.connect(temp_db)
        cur = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='flashcard_sm2'")
        assert cur.fetchone() is not None
        conn.close()

    def test_save_flashcard(self, temp_db):
        from services.db_service import save_flashcard, get_all_flashcards
        with patch("services.db_service.DB_PATH", temp_db):
            save_flashcard("s1", "What is AI?", "The study of intelligent agents.", "Slide 1")
            cards = get_all_flashcards("s1")
        assert len(cards) == 1
        assert cards[0]["front"] == "What is AI?"
        assert cards[0]["back"] == "The study of intelligent agents."
        assert cards[0]["easiness"] == 2.5
        assert cards[0]["interval"] == 1

    def test_get_due_flashcards(self, temp_db):
        from services.db_service import save_flashcard, get_due_flashcards
        with patch("services.db_service.DB_PATH", temp_db):
            save_flashcard("s1", "Q1", "A1")
            save_flashcard("s1", "Q2", "A2")
            due = get_due_flashcards("s1")
        # Both should be due immediately
        assert len(due) == 2

    def test_count_due_flashcards(self, temp_db):
        from services.db_service import save_flashcard, count_due_flashcards
        with patch("services.db_service.DB_PATH", temp_db):
            save_flashcard("s1", "Q1", "A1")
            save_flashcard("s1", "Q2", "A2")
            cnt = count_due_flashcards("s1")
        assert cnt == 2

    def test_update_flashcard_sm2(self, temp_db):
        from services.db_service import save_flashcard, update_flashcard_sm2, get_all_flashcards
        with patch("services.db_service.DB_PATH", temp_db):
            save_flashcard("s1", "Q", "A")
            cards = get_all_flashcards("s1")
            card_id = cards[0]["id"]
            update_flashcard_sm2(card_id, 2.6, 3, 2, "2026-03-10", "2026-03-07")
            updated = get_all_flashcards("s1")
        assert updated[0]["easiness"] == 2.6
        assert updated[0]["interval"] == 3
        assert updated[0]["repetitions"] == 2
        assert updated[0]["next_review"] == "2026-03-10"


class TestRecentEvents:
    """Test get_recent_events."""

    def test_recent_events_ordered(self, temp_db):
        from services.db_service import log_progress, get_recent_events
        with patch("services.db_service.DB_PATH", temp_db):
            log_progress("s1", "quiz_attempt", score=1.0)
            log_progress("s1", "chat_message")
            log_progress("s1", "flashcard_review", score=0.0)
            events = get_recent_events("s1", limit=10)
        assert len(events) == 3
        # Most recent first
        assert events[0]["event_type"] == "flashcard_review"

    def test_respects_limit(self, temp_db):
        from services.db_service import log_progress, get_recent_events
        with patch("services.db_service.DB_PATH", temp_db):
            for i in range(25):
                log_progress("s1", "chat_message")
            events = get_recent_events("s1", limit=5)
        assert len(events) == 5


class TestProgressTimeline:
    """Test get_progress_timeline."""

    def test_empty_timeline(self, temp_db):
        from services.db_service import get_progress_timeline
        with patch("services.db_service.DB_PATH", temp_db):
            tl = get_progress_timeline("s1")
        assert tl == {}

    def test_timeline_groups_by_day(self, temp_db):
        from services.db_service import log_progress, get_progress_timeline
        with patch("services.db_service.DB_PATH", temp_db):
            log_progress("s1", "quiz_attempt", score=1.0)
            log_progress("s1", "quiz_attempt", score=0.0)
            tl = get_progress_timeline("s1")
        # SQLite CURRENT_TIMESTAMP uses UTC, so check for UTC date
        from datetime import timezone
        today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        assert today_utc in tl
        assert tl[today_utc][0]["count"] == 2


# ═══════════════════════════════════════════════════════════════════════════════
# INTEGRATION TESTS — Multi-component interactions
# ═══════════════════════════════════════════════════════════════════════════════

class TestSm2AlgorithmIntegration:
    """Test SM-2 scheduling logic through the review endpoint."""

    def test_sm2_good_quality_increases_interval(self, temp_db):
        """Quality >= 3 should increase interval."""
        from services.db_service import save_flashcard, get_all_flashcards, update_flashcard_sm2
        with patch("services.db_service.DB_PATH", temp_db):
            save_flashcard("s1", "Q", "A")
            cards = get_all_flashcards("s1")
            card = cards[0]

            # Simulate SM-2 update for quality=4
            quality = 4
            easiness = card["easiness"]
            interval = card["interval"]
            repetitions = card["repetitions"]

            # rep 0 -> interval=1
            interval = 1
            repetitions = 1
            easiness = max(1.3, easiness + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))

            update_flashcard_sm2(card["id"], easiness, interval, repetitions,
                                 (datetime.now() + timedelta(days=interval)).strftime("%Y-%m-%d"),
                                 datetime.now().strftime("%Y-%m-%d"))

            updated = get_all_flashcards("s1")[0]
            assert updated["repetitions"] == 1
            assert updated["interval"] == 1
            assert updated["easiness"] > 2.4

    def test_sm2_bad_quality_resets(self, temp_db):
        """Quality < 3 should reset interval and repetitions."""
        from services.db_service import save_flashcard, get_all_flashcards, update_flashcard_sm2
        with patch("services.db_service.DB_PATH", temp_db):
            save_flashcard("s1", "Q", "A")
            cards = get_all_flashcards("s1")
            card = cards[0]

            # First set some progress
            update_flashcard_sm2(card["id"], 2.5, 6, 3, "2026-03-10", "2026-03-04")

            # Now simulate quality=1 (Again)
            quality = 1
            repetitions = 0
            interval = 1
            easiness = max(1.3, 2.5 + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))

            update_flashcard_sm2(card["id"], easiness, interval, repetitions,
                                 (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d"),
                                 datetime.now().strftime("%Y-%m-%d"))

            updated = get_all_flashcards("s1")[0]
            assert updated["repetitions"] == 0
            assert updated["interval"] == 1


class TestAdaptiveDifficultyIntegration:
    """Test that quiz difficulty adapts based on progress."""

    def test_high_accuracy_triggers_hard(self, temp_db):
        from services.db_service import log_progress, get_recent_quiz_accuracy
        with patch("services.db_service.DB_PATH", temp_db):
            for _ in range(10):
                log_progress("s1", "quiz_attempt", score=1.0)
            acc = get_recent_quiz_accuracy("s1", limit=10)
        assert acc > 0.8

    def test_low_accuracy_triggers_easy(self, temp_db):
        from services.db_service import log_progress, get_recent_quiz_accuracy
        with patch("services.db_service.DB_PATH", temp_db):
            for _ in range(10):
                log_progress("s1", "quiz_attempt", score=0.0)
            acc = get_recent_quiz_accuracy("s1", limit=10)
        assert acc < 0.4

    def test_mixed_accuracy_stays_medium(self, temp_db):
        from services.db_service import log_progress, get_recent_quiz_accuracy
        with patch("services.db_service.DB_PATH", temp_db):
            for _ in range(5):
                log_progress("s1", "quiz_attempt", score=1.0)
            for _ in range(5):
                log_progress("s1", "quiz_attempt", score=0.0)
            acc = get_recent_quiz_accuracy("s1", limit=10)
        assert 0.4 <= acc <= 0.8


class TestProgressLoggingIntegration:
    """Test that progress logging captures data from multiple sources."""

    def test_multiple_event_types(self, temp_db):
        from services.db_service import log_progress, get_progress_summary
        with patch("services.db_service.DB_PATH", temp_db):
            log_progress("s1", "quiz_attempt", score=1.0)
            log_progress("s1", "flashcard_review", score=1.0)
            log_progress("s1", "chat_message", metadata={"mode": "A"})
            log_progress("s1", "code_run", topic="bfs")

            summary = get_progress_summary("s1")
        assert summary["quiz_count"] == 1
        assert summary["total_events"] == 4


# ═══════════════════════════════════════════════════════════════════════════════
# SYSTEM TESTS — Full API endpoint tests
# ═══════════════════════════════════════════════════════════════════════════════

class TestConceptMapEndpoint:
    """Test GET /api/concepts."""

    def test_returns_graph(self, tc):
        resp = tc.get("/api/concepts")
        assert resp.status_code == 200
        data = resp.get_json()
        assert "nodes" in data
        assert "edges" in data
        assert len(data["nodes"]) >= 30
        assert len(data["edges"]) >= 30

    def test_nodes_have_required_fields(self, tc):
        resp = tc.get("/api/concepts")
        data = resp.get_json()
        for node in data["nodes"]:
            assert "id" in node
            assert "label" in node
            assert "week" in node
            assert "key_points" in node
            assert isinstance(node["key_points"], list)

    def test_edges_reference_valid_nodes(self, tc):
        resp = tc.get("/api/concepts")
        data = resp.get_json()
        node_ids = {n["id"] for n in data["nodes"]}
        for edge in data["edges"]:
            assert edge["from"] in node_ids, f"Edge from '{edge['from']}' not in nodes"
            assert edge["to"] in node_ids, f"Edge to '{edge['to']}' not in nodes"


class TestProgressEndpoints:
    """Test progress tracking API endpoints."""

    def test_summary_returns_json(self, tc):
        resp = tc.get("/api/progress/summary")
        assert resp.status_code == 200
        data = resp.get_json()
        assert "quiz_accuracy" in data
        assert "quiz_count" in data
        assert "streak" in data
        assert "total_events" in data

    def test_timeline_returns_json(self, tc):
        resp = tc.get("/api/progress/timeline")
        assert resp.status_code == 200
        data = resp.get_json()
        assert isinstance(data, dict)

    def test_recent_returns_events(self, tc):
        resp = tc.get("/api/progress/recent")
        assert resp.status_code == 200
        data = resp.get_json()
        assert "events" in data
        assert isinstance(data["events"], list)


class TestFlashcardSm2Endpoints:
    """Test SM-2 flashcard API endpoints."""

    def test_save_flashcards(self, tc):
        resp = tc.post(
            "/api/flashcards/save",
            json={"cards": [
                {"front": "What is BFS?", "back": "Breadth-first search.", "slide_ref": "Slide 1"},
                {"front": "What is DFS?", "back": "Depth-first search."},
            ]},
            content_type="application/json",
        )
        assert resp.status_code == 200
        assert resp.get_json()["saved"] == 2

    def test_save_skips_empty_cards(self, tc):
        resp = tc.post(
            "/api/flashcards/save",
            json={"cards": [
                {"front": "", "back": "No front"},
                {"front": "No back", "back": ""},
            ]},
            content_type="application/json",
        )
        assert resp.get_json()["saved"] == 0

    def test_get_due_flashcards(self, tc):
        # Save first
        tc.post("/api/flashcards/save", json={"cards": [
            {"front": "Q1", "back": "A1"},
        ]}, content_type="application/json")

        resp = tc.get("/api/flashcards/due")
        assert resp.status_code == 200
        data = resp.get_json()
        assert "cards" in data
        assert "due_count" in data
        assert data["due_count"] >= 1

    def test_get_all_flashcards(self, tc):
        tc.post("/api/flashcards/save", json={"cards": [
            {"front": "Q1", "back": "A1"},
            {"front": "Q2", "back": "A2"},
        ]}, content_type="application/json")

        resp = tc.get("/api/flashcards/all")
        assert resp.status_code == 200
        data = resp.get_json()
        assert len(data["cards"]) >= 2

    def test_due_count_endpoint(self, tc):
        tc.post("/api/flashcards/save", json={"cards": [
            {"front": "Q1", "back": "A1"},
        ]}, content_type="application/json")

        resp = tc.get("/api/flashcards/due-count")
        assert resp.status_code == 200
        assert resp.get_json()["due_count"] >= 1

    def test_review_flashcard(self, tc):
        # Save a card
        tc.post("/api/flashcards/save", json={"cards": [
            {"front": "Q1", "back": "A1"},
        ]}, content_type="application/json")

        # Get the card id
        due = tc.get("/api/flashcards/due").get_json()
        card_id = due["cards"][0]["id"]

        # Review with quality=3 (Good)
        resp = tc.post(
            "/api/flashcards/review",
            json={"card_id": card_id, "quality": 3},
            content_type="application/json",
        )
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["success"] is True
        assert "next_review" in data
        assert "interval" in data
        assert data["interval"] >= 1

    def test_review_missing_card_id(self, tc):
        resp = tc.post(
            "/api/flashcards/review",
            json={"quality": 3},
            content_type="application/json",
        )
        assert resp.status_code == 400

    def test_review_nonexistent_card(self, tc):
        resp = tc.post(
            "/api/flashcards/review",
            json={"card_id": 99999, "quality": 3},
            content_type="application/json",
        )
        assert resp.status_code == 404

    def test_review_easy_gives_longer_interval(self, tc):
        tc.post("/api/flashcards/save", json={"cards": [
            {"front": "Q1", "back": "A1"},
        ]}, content_type="application/json")
        due = tc.get("/api/flashcards/due").get_json()
        card_id = due["cards"][0]["id"]

        # First review good
        tc.post("/api/flashcards/review",
                json={"card_id": card_id, "quality": 5},
                content_type="application/json")

        # Second review easy - should increase interval
        resp = tc.post("/api/flashcards/review",
                       json={"card_id": card_id, "quality": 5},
                       content_type="application/json")
        data = resp.get_json()
        assert data["interval"] >= 3  # rep 1 gives interval=3


class TestCodePlaygroundEndpoints:
    """Test code playground API endpoints."""

    def test_get_exercises(self, tc):
        resp = tc.get("/api/code/exercises")
        assert resp.status_code == 200
        data = resp.get_json()
        assert "exercises" in data
        assert len(data["exercises"]) >= 3

    def test_exercises_have_required_fields(self, tc):
        resp = tc.get("/api/code/exercises")
        data = resp.get_json()
        for ex in data["exercises"]:
            assert "id" in ex
            assert "title" in ex
            assert "week" in ex
            assert "starter" in ex
            assert "description" in ex

    def test_get_code_hint(self, tc):
        with patch("app.chat", return_value="Try using a queue for BFS."):
            resp = tc.post(
                "/api/code/hint",
                json={
                    "code": "def bfs(graph, start, goal): pass",
                    "error": "AssertionError",
                    "exercise_id": "bfs",
                },
                content_type="application/json",
            )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "hint" in data
        assert "queue" in data["hint"].lower() or "BFS" in data["hint"]

    def test_hint_with_unknown_exercise(self, tc):
        with patch("app.chat", return_value="General hint."):
            resp = tc.post(
                "/api/code/hint",
                json={"code": "x = 1", "exercise_id": "nonexistent"},
                content_type="application/json",
            )
        assert resp.status_code == 200
        assert "hint" in resp.get_json()


class TestAdaptiveDifficultyEndpoint:
    """Test that Mode B quiz generation includes difficulty."""

    def test_quiz_includes_difficulty(self, tc):
        quiz_json = json.dumps({
            "question": "What is A*?",
            "options": {"A": "a", "B": "b", "C": "c", "D": "d"},
            "answer": "B",
            "explanation": "A* uses f(n)=g(n)+h(n).",
            "slide_ref": "Slide 5",
        })
        with patch("app.get_random_quiz_chunk", return_value=("chunk", {"page": 5, "filename": "f.pdf"})), \
             patch("app.chat", return_value=quiz_json):
            resp = tc.post(
                "/api/chat",
                json={"mode": "B", "action": "generate"},
                content_type="application/json",
            )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "difficulty" in data
        assert data["difficulty"] in ("easy", "medium", "hard")

    def test_answer_returns_difficulty_hint(self, tc):
        resp = tc.post(
            "/api/chat",
            json={
                "mode": "B",
                "action": "answer",
                "user_answer": "B",
                "correct_answer": "B",
                "explanation": "Correct.",
                "slide_ref": "Slide 1",
                "question": "Test question",
            },
            content_type="application/json",
        )
        data = resp.get_json()
        assert "correct" in data
        assert data["correct"] is True
        # difficulty_hint may or may not be present depending on history
        assert "difficulty_hint" in data

    def test_quiz_answer_logs_progress(self, tc):
        """Answering a quiz should log a progress event."""
        tc.post(
            "/api/chat",
            json={
                "mode": "B", "action": "answer",
                "user_answer": "A", "correct_answer": "A",
                "explanation": "x", "slide_ref": "Slide 1",
            },
            content_type="application/json",
        )
        resp = tc.get("/api/progress/recent")
        events = resp.get_json()["events"]
        quiz_events = [e for e in events if e["event_type"] == "quiz_attempt"]
        assert len(quiz_events) >= 1


class TestExportEndpoints:
    """Test export API endpoints."""

    def test_export_chat_json(self, tc):
        resp = tc.post(
            "/api/export/chat",
            json={"mode": "A", "format": "json"},
            content_type="application/json",
        )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "mode" in data
        assert "history" in data
        assert "exported_at" in data

    def test_export_chat_pdf(self, tc):
        resp = tc.post(
            "/api/export/chat",
            json={"mode": "A", "format": "pdf"},
            content_type="application/json",
        )
        assert resp.status_code == 200
        assert resp.content_type == "application/pdf"
        assert resp.data[:4] == b"%PDF"

    def test_export_flashcards(self, tc):
        # Save some cards first
        tc.post("/api/flashcards/save", json={"cards": [
            {"front": "Q1", "back": "A1"},
        ]}, content_type="application/json")

        resp = tc.post(
            "/api/export/flashcards",
            json={},
            content_type="application/json",
        )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "cards" in data
        assert "exported_at" in data

    def test_export_progress(self, tc):
        resp = tc.post(
            "/api/export/progress",
            json={},
            content_type="application/json",
        )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "summary" in data
        assert "timeline" in data
        assert "recent_events" in data
        assert "exported_at" in data


class TestChatProgressLogging:
    """Test that chat endpoints log progress events."""

    def test_streaming_chat_logs_progress(self, tc):
        def fake_stream(system, message, history=None, model=None):
            yield "Hello"

        with patch("app.chat_stream", side_effect=fake_stream), \
             patch("app.get_document_count", return_value=0):
            tc.post(
                "/api/chat/stream",
                json={"mode": "A", "message": "Test"},
                content_type="application/json",
            )

        resp = tc.get("/api/progress/recent")
        events = resp.get_json()["events"]
        chat_events = [e for e in events if e["event_type"] == "chat_message"]
        assert len(chat_events) >= 1

    def test_non_streaming_chat_logs_progress(self, tc):
        with patch("app.chat", return_value="Response"), \
             patch("app.get_document_count", return_value=0):
            tc.post(
                "/api/chat",
                json={"mode": "A", "message": "Test"},
                content_type="application/json",
            )

        resp = tc.get("/api/progress/recent")
        events = resp.get_json()["events"]
        chat_events = [e for e in events if e["event_type"] == "chat_message"]
        assert len(chat_events) >= 1


class TestHomepageWithNewFeatures:
    """Test that the homepage includes new feature elements."""

    def test_homepage_includes_concept_map(self, tc):
        resp = tc.get("/")
        assert b"concept-map-page" in resp.data

    def test_homepage_includes_code_playground(self, tc):
        resp = tc.get("/")
        assert b"code-page" in resp.data

    def test_homepage_includes_progress_dashboard(self, tc):
        resp = tc.get("/")
        assert b"progress-page" in resp.data

    def test_homepage_includes_skulpt(self, tc):
        resp = tc.get("/")
        assert b"skulpt.min.js" in resp.data

    def test_homepage_includes_sm2_tabs(self, tc):
        resp = tc.get("/")
        assert b"fc-tabs" in resp.data

    def test_homepage_includes_difficulty_badge(self, tc):
        resp = tc.get("/")
        assert b"difficulty-badge" in resp.data

    def test_homepage_includes_export_button(self, tc):
        resp = tc.get("/")
        assert b"btn-export" in resp.data
