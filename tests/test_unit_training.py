"""Unit tests for scripts/prepare_training_data.py — Q&A extraction."""

import os
import sys

import pytest

# Ensure scripts/ is importable
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PROJECT_ROOT)

from scripts.prepare_training_data import (
    _extract_answer,
    parse_mcq_questions,
    format_as_instruction_jsonl,
)


# ---------------------------------------------------------------------------
# _extract_answer()
# ---------------------------------------------------------------------------

class TestExtractAnswer:
    """Test answer extraction from quiz text blocks."""

    def test_answer_colon_pattern(self):
        assert _extract_answer("Some question\nAnswer: B") == "B"

    def test_ans_colon_pattern(self):
        assert _extract_answer("Options A B C D\nAns: C") == "C"

    def test_correct_answer_pattern(self):
        assert _extract_answer("Correct answer: D") == "D"

    def test_correct_colon_pattern(self):
        assert _extract_answer("Correct: A") == "A"

    def test_answer_is_pattern(self):
        assert _extract_answer("The answer is B") == "B"

    def test_correct_option_is_pattern(self):
        assert _extract_answer("The correct option is C") == "C"

    def test_bold_pattern(self):
        assert _extract_answer("**A**") == "A"

    def test_parenthesized_at_end(self):
        assert _extract_answer("Some text (D)") == "D"

    def test_lowercase_normalized(self):
        assert _extract_answer("Answer: b") == "B"

    def test_no_answer_found(self):
        assert _extract_answer("No answer info here") == ""

    def test_empty_string(self):
        assert _extract_answer("") == ""


# ---------------------------------------------------------------------------
# parse_mcq_questions()
# ---------------------------------------------------------------------------

class TestParseMcqQuestions:
    """Test MCQ question parsing from PDF text."""

    def test_parses_numbered_questions(self):
        text = (
            "1. What is AI?\n"
            "A) Artificial Intelligence\n"
            "B) Automated Input\n"
            "Answer: A\n"
            "2. What is ML?\n"
            "A) Machine Learning\n"
            "B) Manual Labor\n"
            "Answer: A\n"
        )
        result = parse_mcq_questions(text, "quiz1.pdf")
        assert len(result) >= 1
        assert result[0]["source"] == "quiz1.pdf"
        assert result[0]["type"] == "quiz_block"

    def test_extracts_answer_from_block(self):
        text = (
            "1. What is the Turing Test?\n"
            "A) A hardware benchmark\n"
            "B) A test for machine intelligence\n"
            "C) A programming language\n"
            "D) A sorting algorithm\n"
            "Answer: B\n"
            "2. Next question here that is long enough to pass the 20 char filter.\n"
        )
        result = parse_mcq_questions(text, "quiz.pdf")
        assert len(result) >= 1
        assert result[0]["answer"] == "B"

    def test_skips_short_blocks(self):
        text = "1. Hi\n2. Also very long question block that should be captured by the parser."
        result = parse_mcq_questions(text, "quiz.pdf")
        # First block "Hi" is < 20 chars, should be skipped
        for pair in result:
            assert len(pair["text"]) >= 20

    def test_empty_text(self):
        result = parse_mcq_questions("", "empty.pdf")
        assert result == []


# ---------------------------------------------------------------------------
# format_as_instruction_jsonl()
# ---------------------------------------------------------------------------

class TestFormatAsInstructionJsonl:
    """Test instruction-tuning JSONL formatting."""

    def test_format_structure(self):
        pairs = [
            {"source": "quiz.pdf", "text": "What is AI?", "type": "quiz_block", "answer": "A"},
        ]
        entries = format_as_instruction_jsonl(pairs)
        assert len(entries) == 1
        entry = entries[0]
        assert "instruction" in entry
        assert "input" in entry
        assert "output" in entry
        assert "source" in entry
        assert entry["input"] == "What is AI?"
        assert entry["output"] == "A"
        assert entry["source"] == "quiz.pdf"

    def test_empty_pairs(self):
        assert format_as_instruction_jsonl([]) == []

    def test_missing_answer(self):
        pairs = [{"source": "q.pdf", "text": "Question?", "type": "quiz_block"}]
        entries = format_as_instruction_jsonl(pairs)
        assert entries[0]["output"] == ""
