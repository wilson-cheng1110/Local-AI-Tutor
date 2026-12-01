@echo off
setlocal enabledelayedexpansion
title AI Tutor - COMP4431 Startup
color 0B

echo.
echo  ============================================
echo   AI Tutor - COMP4431 Automated Setup
echo  ============================================
echo.

:: ── Step 1: Check Python ─────────────────────────────────────────────────
echo [1/5] Checking Python...
python --version >nul 2>&1
if errorlevel 1 (
    echo   ERROR: Python not found. Install Python 3.10+ and add to PATH.
    pause
    exit /b 1
)
for /f "tokens=2 delims= " %%v in ('python --version 2^>^&1') do echo   Found Python %%v
echo.

:: ── Step 2: Setup virtual environment ────────────────────────────────────
echo [2/5] Setting up virtual environment...
if not exist ".venv\Scripts\activate.bat" (
    echo   Creating .venv...
    python -m venv .venv
)
call .venv\Scripts\activate.bat
echo   Activated .venv
echo.

:: ── Step 3: Install dependencies ─────────────────────────────────────────
echo [3/5] Installing dependencies...
pip install -r requirements.txt -q 2>nul
if errorlevel 1 (
    echo   WARNING: Some packages failed to install. Retrying verbose...
    pip install -r requirements.txt
)
echo   Dependencies ready.
echo.

:: ── Step 4: Check Ollama ─────────────────────────────────────────────────
echo [4/5] Checking Ollama...
curl -s http://localhost:11434/api/tags >nul 2>&1
if errorlevel 1 (
    echo   WARNING: Ollama is not running. Please start Ollama first.
    echo   Download from: https://ollama.com/download
    echo   Then run: ollama serve
    pause
    exit /b 1
)
echo   Ollama is running.

:: Check for custom model
echo   Checking for comp4431-tutor model...
ollama list 2>nul | findstr /i "comp4431-tutor" >nul 2>&1
if errorlevel 1 (
    echo   Building custom model from Modelfile...
    ollama create comp4431-tutor -f Modelfile
    if errorlevel 1 (
        echo   WARNING: Failed to build custom model. Will use base llama3.
        ollama pull llama3
    )
) else (
    echo   comp4431-tutor model found.
)

:: Ensure vision model exists
ollama list 2>nul | findstr /i "llava" >nul 2>&1
if errorlevel 1 (
    echo   Pulling llava vision model...
    ollama pull llava
)

:: Ensure Qwen3 model exists (alternative free model)
ollama list 2>nul | findstr /i "qwen3" >nul 2>&1
if errorlevel 1 (
    echo   Pulling qwen3 model (free alternative)...
    ollama pull qwen3
)
echo.

:: ── Step 5: Launch ───────────────────────────────────────────────────────
echo [5/5] Launching AI Tutor (Ollama Local LLM)...
echo.

:: Check for --public flag
set "LAUNCH_MODE=local"
if "%1"=="--public" set "LAUNCH_MODE=public"
if "%1"=="public" set "LAUNCH_MODE=public"

if "%LAUNCH_MODE%"=="public" (
    echo  ============================================
    echo   LAUNCHING IN PUBLIC MODE (Cloudflare Tunnel)
    echo   A public URL will be displayed below.
    echo   Share it with anyone to access the tutor!
    echo  ============================================
    echo.
    :: Check cloudflared is installed
    cloudflared --version >nul 2>&1
    if errorlevel 1 (
        echo   ERROR: cloudflared not found. Install from:
        echo   https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
        pause
        exit /b 1
    )
    python app.py --public
) else (
    echo  ============================================
    echo   LAUNCHING IN LOCAL MODE
    echo   Open: http://127.0.0.1:5000
    echo   For public URL: start.bat --public
    echo  ============================================
    echo.
    python app.py
)

pause
