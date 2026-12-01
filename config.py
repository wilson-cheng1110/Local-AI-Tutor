import os
import re as _re
from dotenv import load_dotenv

load_dotenv()

# Ollama Config
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
LLM_MODEL = os.getenv("LLM_MODEL", "llama3")
LLM_MODEL_BASE = os.getenv("LLM_MODEL_BASE", "llama3")
VISION_MODEL = os.getenv("VISION_MODEL", "llava")

# App Config
UPLOAD_DIR = os.path.join(os.path.dirname(__file__), "uploads")
COURSE_DATA_DIR = os.getenv("COURSE_DATA_DIR", os.path.join(os.path.dirname(__file__), "course_data"))
MAX_CHUNK_SIZE = 1000
CHUNK_OVERLAP = 100


# ── Course Knowledge (extracted from Modelfile at startup) ───────────────────
# The custom comp4431-tutor model has this baked in via its SYSTEM prompt.
# For non-custom models (qwen3, llama3, etc.) we inject it at request time
# so the hybrid approach works regardless of which model is selected.
def _load_modelfile_knowledge():
    """Parse the Modelfile SYSTEM block and return it as a string."""
    modelfile = os.path.join(os.path.dirname(__file__), "Modelfile")
    if not os.path.exists(modelfile):
        return ""
    with open(modelfile, "r", encoding="utf-8") as f:
        text = f.read()
    match = _re.search(r'SYSTEM\s+"""(.*?)"""', text, _re.DOTALL)
    if match:
        return match.group(1).strip()
    match = _re.search(r'^SYSTEM\s+"([^"\n]*)"\s*$', text, _re.MULTILINE)
    if match:
        return match.group(1).strip()
    return ""


COURSE_KNOWLEDGE = _load_modelfile_knowledge()
