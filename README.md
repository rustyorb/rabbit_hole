# RABBIT//HOLE

Local Foundation workbench: append-only evidence ledger, rule-based epistemic labels, and an **agent workforce** (Burrow / Tribunal / Frontier revisit) that must use tools and leaves a durable trace.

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

- `ANTHROPIC_API_KEY` (+ optional `ANTHROPIC_MODEL`)
- `OPENAI_API_KEY` (+ optional `OPENAI_BASE_URL`, `OPENAI_MODEL`)
- Local **Ollama** at `http://127.0.0.1:11434` (auto-detected on server start if no other key is set)
- Or `OLLAMA_HOST` / `RABBIT_MODEL=ollama`

Without a model, ingest/graph/dossier still work; **Investigate**, **Tribunal**, and **Frontier** return `model_unavailable`.

## Test

```bash
pnpm test
```

## What is not here yet

Web source discovery, OCR, maps/timelines, persistent scheduled monitoring, and full Expansion-stage multi-agent campaigns. The overview in `rabbithole_project_overview.md` is the north star; this repo is the Foundation slice still growing toward it.
