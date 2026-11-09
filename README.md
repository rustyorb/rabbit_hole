# RABBIT//HOLE

Local Foundation workbench: append-only evidence ledger, rule-based epistemic labels, and an **agent workforce** (Burrow / Tribunal / Frontier revisit) that must use tools and leaves a durable trace.

The [Windows investigation workbench](windows-workbench/README.md) is a self-contained desktop edition with the updated rabbit//hole interface, model picker, and optional LAN access. See its README for Windows setup and installer build instructions.

## Run

```bash
pnpm install
pnpm dev
```

- Ledger API: http://127.0.0.1:8787  
- Workbench: http://127.0.0.1:5173  

Data lives under `data/` (SQLite ledger + content-addressed blobs).

## Agents need a model

Set one of:

- **OpenRouter** — `OPENROUTER_API_KEY` (+ `OPENROUTER_MODEL`, optional `OPENROUTER_BASE_URL`, `OPENROUTER_HTTP_REFERER`, `OPENROUTER_APP_TITLE`)
- **Venice AI** — `VENICE_API_KEY` (+ `VENICE_MODEL`, optional `VENICE_BASE_URL`)
- **LM Studio** — local OpenAI-compatible server: `LMSTUDIO_BASE_URL` (default `http://127.0.0.1:1234/v1`), optional `LMSTUDIO_MODEL` / `LMSTUDIO_API_KEY` (auto-detects loaded model on startup if unset)
- `ANTHROPIC_API_KEY` (+ optional `ANTHROPIC_MODEL`)
- `OPENAI_API_KEY` (+ optional `OPENAI_BASE_URL`, `OPENAI_MODEL`)
- Local **Ollama** at `http://127.0.0.1:11434` (auto-detected if LM Studio and explicit keys are absent)
- `RABBIT_MODEL=openrouter|venice|lmstudio|ollama` to force a provider; `RABBIT_MODEL_ID` overrides the model id where supported

Without a model, ingest/graph/dossier still work; **Investigate**, **Tribunal**, and **Frontier** return `model_unavailable`.

## Test

```bash
pnpm test
```

## What is not here yet

Web source discovery, OCR, maps/timelines, persistent scheduled monitoring, and full Expansion-stage multi-agent campaigns. The overview in `rabbithole_project_overview.md` is the north star; this repo is the Foundation slice still growing toward it.
