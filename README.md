# pi-opencode-model-refresh

pi extension that keeps the built-in `opencode-go` provider catalog in sync with OpenCode's live `GET /inference/go/v1/models`.

Fixes stale display names between pi releases (for example **DeepSeek V4.1 Flash 1017 → DeepSeek V4.1 Flash 1214**) without replacing pi's built-in provider.

## Install

```bash
pi install npm:pi-opencode-model-refresh
```

Restart pi or run `/reload`. On start pi restores the cached/static catalog without touching the network; the live catalog is refreshed when you open `/model`, or force it with `/opencode-go-live-refresh`.

## What it does

- Registers **only** `refreshModels` on the built-in `opencode-go` provider id — authentication, base URLs and API implementations stay pi's.
- Fetches the live `/models` catalog and syncs:
  - `name` (e.g. 1017 → 1214)
  - `contextWindow` / `maxTokens` from `limit.context` / `limit.output`
  - `reasoning` from `capabilities.reasoning.supported`
  - `input` from `modalities.input` (`text` / `image`)
- Preserves existing per-model `api`, `baseUrl`, `compat`, `thinkingLevelMap`, `cost`, `inputLimits`, `samplingParams` from pi's built-in catalog.
- Keeps classifier (`decision`) models and ignores `embedding` models (pi has no embedding model type).
- Newly added chat models are derived from the live entry (`recommended_api` → pi api/baseUrl, limits, reasoning, input, base cost, thinking level map).
- Caches the last successful raw catalog at `~/.pi/agent/opencode-go-live-cache.json` (model metadata only, never the API key) and falls back to it on network failures.

## Commands

| Command | Description |
|---|---|
| `/opencode-go-live` | Show last refresh source (live / cache / static), time, model counts, name changes and cache path |
| `/opencode-go-live-refresh` | Force an immediate refresh of the `opencode-go` catalog |

## Configuration

No config file required. Optional environment variables:

| Variable | Description |
|---|---|
| `OPENCODE_GO_MODELS_URL` | Override the `/models` endpoint (useful for tests/mirrors) |
| `OPENCODE_API_KEY` | Fallback API key if pi has no stored `opencode-go` credential |
| `PI_CODING_AGENT_DIR` | Alternate pi agent directory (affects cache path, default `~/.pi/agent`) |

Key resolution: pi's resolved credential (`context.credential.key`) → `OPENCODE_API_KEY` → literal key in `~/.pi/agent/auth.json` under `opencode-go`. Keys are never logged, cached or echoed in errors.

## Known limitations

- New models get conservative metadata; provider-specific `compat` hints (e.g. `thinkingFormat: "deepseek"`) cannot be inferred from the live endpoint. Use pi updates or `modelOverrides` if a new model needs one.
- `cost` multipliers/tiers and `compat`/`thinkingLevelMap` changes on existing models are not synced (static values are kept).
- Static-only models are kept if upstream removes them from `/models`.
- Extra custom models declared under `opencode-go` in `models.json` are not merged; pi `modelOverrides` still apply on top of the refreshed list.
- Targets pi's legacy `refreshModels` contract (~1.10.x).

## Development

```bash
node src/selftest.ts
```

No runtime dependencies. Requires a recent pi (host-provided `@earendil-works/pi-ai`).

## License

MIT + No Capture License (MITNC-1.1) — see [LICENSE](LICENSE).
