"""Unit tests for services/db_service.py — SQLite chat history."""

import sqlite3
from unittest.mock import patch

import pytest


class TestInitDb:
    """Test database initialization."""

    def test_creates_chats_table(self, temp_db):
        """init_db() should create the chats table."""
        conn = sqlite3.connect(temp_db)
        cursor = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='chats'"
        )
        assert cursor.fetchone() is not None
        conn.close()

    def test_idempotent(self, temp_db):
        """Calling init_db() twice should not raise."""
        from services.db_service import init_db
        with patch("services.db_service.DB_PATH", temp_db):
            init_db()  # second call
            init_db()  # third call — still fine

    def test_table_schema(self, temp_db):
        """Table should have expected columns."""
        conn = sqlite3.connect(temp_db)
        cursor = conn.execute("PRAGMA table_info(chats)")
        columns = {row[1] for row in cursor.fetchall()}
        conn.close()
        assert columns == {"id", "session_id", "mode", "role", "content", "timestamp"}


class TestAddMessage:
    """Test saving messages to the database."""

    def test_inserts_message(self, temp_db):
        """add_message() should insert a row."""
        from services.db_service import add_message
        with patch("services.db_service.DB_PATH", temp_db):
            add_message("session1", "A", "user", "Hello AI")

        conn = sqlite3.connect(temp_db)
        cursor = conn.execute("SELECT * FROM chats")
        rows = cursor.fetchall()
        conn.close()
        assert len(rows) == 1

    def test_stores_correct_fields(self, temp_db):
        """Stored row should have correct session_id, mode, role, content."""
        from services.db_service import add_message
        with patch("services.db_service.DB_PATH", temp_db):
            add_message("sess-42", "B", "model", "Here is a quiz question.")

        conn = sqlite3.connect(temp_db)
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM chats").fetchone()
        conn.close()
        assert row["session_id"] == "sess-42"
        assert row["mode"] == "B"
        assert row["role"] == "model"
        assert row["content"] == "Here is a quiz question."

    def test_auto_timestamp(self, temp_db):
        """Row should have a non-null timestamp."""
        from services.db_service import add_message
        with patch("services.db_service.DB_PATH", temp_db):
            add_message("s1", "A", "user", "test")

        conn = sqlite3.connect(temp_db)
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT timestamp FROM chats").fetchone()
        conn.close()
        assert row["timestamp"] is not None


class TestGetHistory:
    """Test retrieving chat history."""

    def test_returns_messages_in_order(self, temp_db):
        """History should be returned in chronological (ASC) order."""
        from services.db_service import add_message, get_history
        with patch("services.db_service.DB_PATH", temp_db):
            add_message("s1", "A", "user", "First")
            add_message("s1", "A", "model", "Second")
            add_message("s1", "A", "user", "Third")

            history = get_history("s1", "A")

        assert len(history) == 3
        assert history[0]["content"] == "First"
        assert history[1]["content"] == "Second"
        assert history[2]["content"] == "Third"

    def test_filters_by_session_and_mode(self, temp_db):
        """History should only return matching session + mode."""
        from services.db_service import add_message, get_history
        with patch("services.db_service.DB_PATH", temp_db):
            add_message("s1", "A", "user", "Mode A msg")
            add_message("s1", "B", "user", "Mode B msg")
            add_message("s2", "A", "user", "Other session")

            history_a = get_history("s1", "A")
            history_b = get_history("s1", "B")
            history_s2 = get_history("s2", "A")

        assert len(history_a) == 1
        assert history_a[0]["content"] == "Mode A msg"
        assert len(history_b) == 1
        assert len(history_s2) == 1

    def test_respects_limit(self, temp_db):
        """Should return at most `limit` messages."""
        from services.db_service import add_message, get_history
        with patch("services.db_service.DB_PATH", temp_db):
            for i in range(20):
                add_message("s1", "A", "user", f"Message {i}")

            history = get_history("s1", "A", limit=5)

        assert len(history) == 5

    def test_empty_history(self, temp_db):
        """Should return empty list for non-existent session."""
        from services.db_service import get_history
        with patch("services.db_service.DB_PATH", temp_db):
            history = get_history("nonexistent", "A")
        assert history == []

    def test_returns_role_and_content(self, temp_db):
        """Each entry should have 'role' and 'content' keys."""
        from services.db_service import add_message, get_history
        with patch("services.db_service.DB_PATH", temp_db):
            add_message("s1", "C", "user", "My answer")
            history = get_history("s1", "C")

        entry = history[0]
        assert "role" in entry
        assert "content" in entry
        assert entry["role"] == "user"


class TestClearHistory:
    """Test clearing chat history."""

    def test_clears_specific_mode(self, temp_db):
        """clear_history() should only remove the specified session+mode."""
        from services.db_service import add_message, get_history, clear_history
        with patch("services.db_service.DB_PATH", temp_db):
            add_message("s1", "A", "user", "Mode A")
            add_message("s1", "B", "user", "Mode B")

            clear_history("s1", "A")

            assert get_history("s1", "A") == []
            assert len(get_history("s1", "B")) == 1

    def test_clear_nonexistent_is_safe(self, temp_db):
        """Clearing history for non-existent session should not raise."""
        from services.db_service import clear_history
        with patch("services.db_service.DB_PATH", temp_db):
            clear_history("ghost", "Z")  # Should not raise
