"""Extract Q&A pairs from COMP4431 quiz PDFs and format as training data.

Outputs:
  - training_data/comp4431_qa.jsonl  (instruction-tuning format)
  - training_data/qa_pairs.json      (human-readable Q&A pairs)

Usage:
  python scripts/prepare_training_data.py
"""

import json
import os
import re
import sys

# Add parent directory to path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pypdf import PdfReader

QUIZ_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "comp4431 data", "comp4431", "new quiz",
)
OUTPUT_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "training_data",
)


def extract_pdf_text(filepath):
    """Extract all text from a PDF."""
    reader = PdfReader(filepath)
    text = ""
    for page in reader.pages:
        text += (page.extract_text() or "") + "\n"
    return text


def _extract_answer(block):
    """Try to extract the correct answer letter from a quiz block.

    Looks for patterns like:
      Answer: B, Correct: C, Ans: A, (Answer: D), **B**, etc.
    """
    patterns = [
        r"(?:Answer|Ans|Correct(?:\s+answer)?)\s*[:=]\s*([A-Da-d])",
        r"(?:answer|correct option)\s+is\s+([A-Da-d])",
        r"\*\*([A-Da-d])\*\*",
        r"\(([A-Da-d])\)\s*$",
    ]
    for pat in patterns:
        m = re.search(pat, block, re.IGNORECASE)
        if m:
            return m.group(1).upper()
    return ""


def parse_mcq_questions(text, source_file):
    """Attempt to parse MCQ questions from quiz text."""
    pairs = []

    # Pattern: Question number followed by content until next question
    question_pattern = re.compile(
        r"(\d+[\.\)]\s*.+?)(?=\d+[\.\)]\s|$)",
        re.DOTALL,
    )

    for match in question_pattern.finditer(text):
        block = match.group(1).strip()
        if len(block) < 20:
            continue

        pairs.append({
            "source": source_file,
            "text": block,
            "type": "quiz_block",
            "answer": _extract_answer(block),
        })

    return pairs


def format_as_instruction_jsonl(pairs):
    """Format extracted pairs as instruction-tuning JSONL."""
    entries = []
    for pair in pairs:
        entry = {
            "instruction": "You are an AI tutor for COMP4431. Answer the following question based on course material.",
            "input": pair["text"],
            "output": pair.get("answer", ""),
            "source": pair["source"],
        }
        entries.append(entry)
    return entries


def main():
    os.makedirs(OUTPUT_DIR, exist_ok=True)

    all_pairs = []

    if not os.path.exists(QUIZ_DIR):
        print(f"Quiz directory not found: {QUIZ_DIR}")
        return

    for fname in sorted(os.listdir(QUIZ_DIR)):
        if not fname.lower().endswith(".pdf"):
            continue

        filepath = os.path.join(QUIZ_DIR, fname)
        print(f"Processing: {fname}")

        text = extract_pdf_text(filepath)
        pairs = parse_mcq_questions(text, fname)
        all_pairs.extend(pairs)
        print(f"  Extracted {len(pairs)} blocks")

    # Save human-readable JSON
    json_path = os.path.join(OUTPUT_DIR, "qa_pairs.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(all_pairs, f, indent=2, ensure_ascii=False)
    print(f"\nSaved {len(all_pairs)} Q&A blocks to {json_path}")

    # Save as instruction-tuning JSONL
    jsonl_path = os.path.join(OUTPUT_DIR, "comp4431_qa.jsonl")
    entries = format_as_instruction_jsonl(all_pairs)
    with open(jsonl_path, "w", encoding="utf-8") as f:
        for entry in entries:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    print(f"Saved {len(entries)} training entries to {jsonl_path}")


if __name__ == "__main__":
    main()
