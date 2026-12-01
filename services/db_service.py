import json
import os
import sqlite3
from datetime import datetime, timedelta

_db_dir = os.environ.get("DB_DIR", ".")
os.makedirs(_db_dir, exist_ok=True)
DB_PATH = os.path.join(_db_dir, "tutor.db")

def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    """Initialize the database tables."""
    with get_db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS chats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                mode TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS progress (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                topic TEXT,
                score REAL,
                metadata TEXT,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS flashcard_sm2 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                front TEXT NOT NULL,
                back TEXT NOT NULL,
                slide_ref TEXT,
                easiness REAL DEFAULT 2.5,
                interval INTEGER DEFAULT 1,
                repetitions INTEGER DEFAULT 0,
                next_review TEXT,
                last_review TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        """)
        conn.commit()

def add_message(session_id, mode, role, content):
    """Save a message to the database."""
    with get_db() as conn:
        conn.execute(
            "INSERT INTO chats (session_id, mode, role, content) VALUES (?, ?, ?, ?)",
            (session_id, mode, role, content)
        )
        conn.commit()

def get_history(session_id, mode, limit=50):
    """Retrieve chat history for a session and mode."""
    with get_db() as conn:
        cursor = conn.execute(
            "SELECT role, content FROM (SELECT id, role, content FROM chats WHERE session_id = ? AND mode = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC",
            (session_id, mode, limit)
        )
        rows = cursor.fetchall()
        return [{"role": row["role"], "content": row["content"]} for row in rows]

def clear_history(session_id, mode):
    """Clear history for a specific mode."""
    with get_db() as conn:
        conn.execute("DELETE FROM chats WHERE session_id = ? AND mode = ?", (session_id, mode))
        conn.commit()

# ── Progress Tracking ────────────────────────────────────────────────────────

def log_progress(session_id, event_type, topic=None, score=None, metadata=None):
    """Log a progress event."""
    with get_db() as conn:
        conn.execute(
            "INSERT INTO progress (session_id, event_type, topic, score, metadata) VALUES (?, ?, ?, ?, ?)",
            (session_id, event_type, topic, score, json.dumps(metadata) if metadata else None)
        )
        conn.commit()

def get_progress_summary(session_id):
    """Get aggregated progress summary."""
    with get_db() as conn:
        # Quiz accuracy
        cur = conn.execute(
            "SELECT AVG(score) as avg, COUNT(*) as cnt FROM progress WHERE session_id = ? AND event_type = 'quiz_attempt'",
            (session_id,)
        )
        quiz = cur.fetchone()
        quiz_accuracy = round((quiz["avg"] or 0) * 100, 1)
        quiz_count = quiz["cnt"]

        # Flashcard mastery
        cur = conn.execute(
            "SELECT AVG(score) as avg, COUNT(*) as cnt FROM progress WHERE session_id = ? AND event_type = 'flashcard_review'",
            (session_id,)
        )
        fc = cur.fetchone()
        flashcard_mastery = round((fc["avg"] or 0) * 100, 1)

        # Messages by mode
        cur = conn.execute(
            "SELECT metadata, COUNT(*) as cnt FROM progress WHERE session_id = ? AND event_type = 'chat_message' GROUP BY metadata",
            (session_id,)
        )
        messages_by_mode = {}
        for row in cur.fetchall():
            try:
                m = json.loads(row["metadata"]) if row["metadata"] else {}
                mode = m.get("mode", "?")
            except (json.JSONDecodeError, TypeError):
                mode = "?"
            messages_by_mode[mode] = row["cnt"]

        # Topics studied
        cur = conn.execute(
            "SELECT DISTINCT topic FROM progress WHERE session_id = ? AND topic IS NOT NULL",
            (session_id,)
        )
        topics_studied = [row["topic"] for row in cur.fetchall()]

        # Streak (consecutive days with activity)
        cur = conn.execute(
            "SELECT DISTINCT DATE(timestamp) as day FROM progress WHERE session_id = ? ORDER BY day DESC",
            (session_id,)
        )
        days = [row["day"] for row in cur.fetchall()]
        streak = 0
        today = datetime.now().strftime("%Y-%m-%d")
        for i, day in enumerate(days):
            expected = (datetime.now() - timedelta(days=i)).strftime("%Y-%m-%d")
            if day == expected:
                streak += 1
            else:
                break

        # Total events
        cur = conn.execute(
            "SELECT COUNT(*) as cnt FROM progress WHERE session_id = ?",
            (session_id,)
        )
        total_events = cur.fetchone()["cnt"]

        return {
            "quiz_accuracy": quiz_accuracy,
            "quiz_count": quiz_count,
            "flashcard_mastery": flashcard_mastery,
            "messages_by_mode": messages_by_mode,
            "topics_studied": topics_studied,
            "streak": streak,
            "total_events": total_events,
        }

def get_progress_timeline(session_id, days=30):
    """Get daily activity for the past N days."""
    since = (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")
    with get_db() as conn:
        cur = conn.execute(
            """SELECT DATE(timestamp) as day, event_type, COUNT(*) as cnt, AVG(score) as avg_score
               FROM progress WHERE session_id = ? AND DATE(timestamp) >= ?
               GROUP BY day, event_type ORDER BY day ASC""",
            (session_id, since)
        )
        rows = cur.fetchall()
        timeline = {}
        for row in rows:
            day = row["day"]
            if day not in timeline:
                timeline[day] = []
            timeline[day].append({
                "event_type": row["event_type"],
                "count": row["cnt"],
                "avg_score": round(row["avg_score"], 2) if row["avg_score"] is not None else None,
            })
        return timeline

def get_recent_quiz_accuracy(session_id, limit=10):
    """Get average score of last N quiz attempts."""
    with get_db() as conn:
        cur = conn.execute(
            "SELECT AVG(score) as avg FROM (SELECT score FROM progress WHERE session_id = ? AND event_type = 'quiz_attempt' ORDER BY id DESC LIMIT ?)",
            (session_id, limit)
        )
        row = cur.fetchone()
        return row["avg"] if row["avg"] is not None else None

def get_recent_events(session_id, limit=20):
    """Get the most recent progress events."""
    with get_db() as conn:
        cur = conn.execute(
            "SELECT event_type, topic, score, metadata, timestamp FROM progress WHERE session_id = ? ORDER BY id DESC LIMIT ?",
            (session_id, limit)
        )
        return [dict(row) for row in cur.fetchall()]

# ── SM-2 Flashcard Persistence ───────────────────────────────────────────────

def save_flashcard(session_id, front, back, slide_ref=None):
    """Save a new flashcard with SM-2 defaults."""
    next_review = datetime.now().strftime("%Y-%m-%d")
    with get_db() as conn:
        conn.execute(
            "INSERT INTO flashcard_sm2 (session_id, front, back, slide_ref, next_review) VALUES (?, ?, ?, ?, ?)",
            (session_id, front, back, slide_ref, next_review)
        )
        conn.commit()

def get_due_flashcards(session_id):
    """Get flashcards due for review (next_review <= today)."""
    today = datetime.now().strftime("%Y-%m-%d")
    with get_db() as conn:
        cur = conn.execute(
            "SELECT * FROM flashcard_sm2 WHERE session_id = ? AND (next_review IS NULL OR next_review <= ?) ORDER BY next_review ASC",
            (session_id, today)
        )
        return [dict(row) for row in cur.fetchall()]

def get_all_flashcards(session_id):
    """Get all flashcards for a session."""
    with get_db() as conn:
        cur = conn.execute(
            "SELECT * FROM flashcard_sm2 WHERE session_id = ? ORDER BY created_at DESC",
            (session_id,)
        )
        return [dict(row) for row in cur.fetchall()]

def update_flashcard_sm2(card_id, easiness, interval, repetitions, next_review, last_review):
    """Update SM-2 scheduling fields for a flashcard."""
    with get_db() as conn:
        conn.execute(
            """UPDATE flashcard_sm2
               SET easiness = ?, interval = ?, repetitions = ?, next_review = ?, last_review = ?
               WHERE id = ?""",
            (easiness, interval, repetitions, next_review, last_review, card_id)
        )
        conn.commit()

def count_due_flashcards(session_id):
    """Count how many flashcards are due today."""
    today = datetime.now().strftime("%Y-%m-%d")
    with get_db() as conn:
        cur = conn.execute(
            "SELECT COUNT(*) as cnt FROM flashcard_sm2 WHERE session_id = ? AND (next_review IS NULL OR next_review <= ?)",
            (session_id, today)
        )
        return cur.fetchone()["cnt"]
