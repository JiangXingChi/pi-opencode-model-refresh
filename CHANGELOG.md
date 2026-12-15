## [0.1.0] - 2026-12-15

- Initial release.
- Registers a `refreshModels` hook on pi's built-in `opencode-go` provider.
- Refreshes model display names (e.g. DeepSeek V4.1 Flash 1017 -> 1214), context/output limits, reasoning flags and input modalities from `GET https://opencode.ai/inference/go/v1/models`.
- Keeps per-model `api`, `baseUrl`, `compat`, `thinkingLevelMap`, `cost` and classifier models from pi's built-in catalog; skips embeddings; caches the last successful catalog for offline/failed refreshes.
- Adds `/opencode-go-live` status command and `/opencode-go-live-refresh` force-refresh command.
