# Local AI Tutor

A local-first learning application combining a Flask web interface, Ollama language models and retrieval-augmented generation (RAG). Built by Cheng Wui Sum (Wilson Cheng) as a university group project.

## Engineering and AI

- Flask application with separate database, language-model and document-retrieval services.
- Browser interface for conversations, algorithm visualisation and spaced repetition.
- Local model integration, document chunking and semantic retrieval.
- Docker configuration and a pytest suite covering application and service behaviour.

## Public source edition

This repository contains application source and tests. Course slides, exam papers, student documents, training checkpoints, local databases and agent settings are excluded. The original project history is retained privately. The bundled model prompt is a generic tutoring prompt.

Use only documents you own or have permission to process. Set `COURSE_DATA_DIR` to your own document directory; the default is `course_data/`.

## Local setup

Install Python and Ollama, then:

```bash
python -m venv .venv
# Activate the environment for your shell.
pip install -r requirements.txt
cp .env.example .env
ollama pull llama3
ollama create comp4431-tutor -f Modelfile
python app.py
```

On Windows, copy `.env.example` to `.env` using File Explorer or PowerShell. Additional models and document ingestion require local configuration. Docker configuration is also included.

## Validation

Python source passed syntax parsing when this public edition was prepared. The included tests and model-backed workflows have not been run against this edition; use `pytest` to validate your environment. This is a project portfolio, with no claim of production readiness.

## Author

[Cheng Wui Sum (Wilson Cheng)](https://github.com/wilson-cheng1110) · [LinkedIn](https://www.linkedin.com/in/wui-sum-cheng/)
