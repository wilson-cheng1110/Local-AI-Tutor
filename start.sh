#!/usr/bin/env bash
set -e

BLUE='\033[1;34m'
GREEN='\033[1;32m'
YELLOW='\033[1;33m'
RED='\033[1;31m'
NC='\033[0m'

echo ""
echo -e "${BLUE}============================================${NC}"
echo -e "${BLUE} AI Tutor - COMP4431 Automated Setup${NC}"
echo -e "${BLUE}============================================${NC}"
echo ""

# ── Step 1: Check Python ─────────────────────────────────────────────────
echo -e "${YELLOW}[1/5]${NC} Checking Python..."
if ! command -v python3 &>/dev/null && ! command -v python &>/dev/null; then
    echo -e "${RED}  ERROR: Python not found. Install Python 3.10+${NC}"
    exit 1
fi
PY=$(command -v python3 || command -v python)
echo -e "${GREEN}  Found $($PY --version)${NC}"
echo ""

# ── Step 2: Setup virtual environment ────────────────────────────────────
echo -e "${YELLOW}[2/5]${NC} Setting up virtual environment..."
if [ ! -d ".venv" ]; then
    echo "  Creating .venv..."
    $PY -m venv .venv
fi

# Activate (cross-platform)
if [ -f ".venv/bin/activate" ]; then
    source .venv/bin/activate
elif [ -f ".venv/Scripts/activate" ]; then
    source .venv/Scripts/activate
fi
echo -e "${GREEN}  Activated .venv${NC}"
echo ""

# ── Step 3: Install dependencies ─────────────────────────────────────────
echo -e "${YELLOW}[3/5]${NC} Installing dependencies..."
pip install -r requirements.txt -q 2>/dev/null || pip install -r requirements.txt
echo -e "${GREEN}  Dependencies ready.${NC}"
echo ""

# ── Step 4: Check Ollama ─────────────────────────────────────────────────
echo -e "${YELLOW}[4/5]${NC} Checking Ollama..."
if ! curl -s http://localhost:11434/api/tags > /dev/null 2>&1; then
    echo -e "${RED}  ERROR: Ollama is not running. Please start Ollama first.${NC}"
    echo "  Download from: https://ollama.com/download"
    echo "  Then run: ollama serve"
    exit 1
fi
echo -e "${GREEN}  Ollama is running.${NC}"

# Check for custom model
echo "  Checking for comp4431-tutor model..."
if ! ollama list 2>/dev/null | grep -qi "comp4431-tutor"; then
    echo "  Building custom model from Modelfile..."
    ollama create comp4431-tutor -f Modelfile || {
        echo -e "${YELLOW}  WARNING: Failed to build custom model. Using base llama3.${NC}"
        ollama pull llama3
    }
else
    echo -e "${GREEN}  comp4431-tutor model found.${NC}"
fi

# Ensure vision model exists
if ! ollama list 2>/dev/null | grep -qi "llava"; then
    echo "  Pulling llava vision model..."
    ollama pull llava
fi

# Ensure Qwen3 model exists (alternative free model)
if ! ollama list 2>/dev/null | grep -qi "qwen3"; then
    echo "  Pulling qwen3 model (free alternative)..."
    ollama pull qwen3
fi
echo ""

# ── Step 5: Launch ───────────────────────────────────────────────────────
echo -e "${YELLOW}[5/5]${NC} Launching AI Tutor (Ollama Local LLM)..."
echo ""

if [ "$1" = "--public" ] || [ "$1" = "public" ]; then
    if ! command -v cloudflared &>/dev/null; then
        echo -e "${RED}  ERROR: cloudflared not found. Install from:${NC}"
        echo "  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
        exit 1
    fi
    echo -e "${BLUE}============================================${NC}"
    echo -e "${BLUE} LAUNCHING IN PUBLIC MODE (Cloudflare Tunnel)${NC}"
    echo -e "${BLUE} A public URL will be displayed below.${NC}"
    echo -e "${BLUE}============================================${NC}"
    echo ""
    python app.py --public
else
    echo -e "${BLUE}============================================${NC}"
    echo -e "${BLUE} LAUNCHING IN LOCAL MODE${NC}"
    echo -e "${BLUE} Open: http://127.0.0.1:5000${NC}"
    echo -e "${BLUE} For public URL: ./start.sh --public${NC}"
    echo -e "${BLUE}============================================${NC}"
    echo ""
    python app.py
fi
