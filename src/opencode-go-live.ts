/**
 * pi-opencode-model-refresh
 *
 * Keeps the built-in `opencode-go` provider catalog in sync with OpenCode's live
 * `GET /inference/go/v1/models`: display names (e.g. DeepSeek V4.1 Flash 1017 ->
 * 1214), context/output limits, reasoning flags and input modalities are refreshed,
 * while per-model api/baseUrl/compat/thinkingLevelMap metadata from pi stays intact.
 *
 * Registers ONLY a `refreshModels` hook on the same provider id, so pi's built-in
 * authentication and protocol implementations keep working.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAllBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { buildModels, type BuildResult, type ModelRecord } from "./merge-models.ts";

const PROVIDER_ID = "opencode-go";
const DEFAULT_MODELS_URL = "https://opencode.ai/inference/go/v1/models";
const AUTH_FILE_KEY = "opencode-go";
const CACHE_FILE = "opencode-go-live-cache.json";
const CACHE_VERSION = 1;
const FETCH_TIMEOUT_MS = 10_000;
const LOG = "[opencode-go-live]";

type Source = "network" | "cache" | "static" | "none";

interface CacheFile {
	version: number;
	fetchedAt?: string;
	url?: string;
	raw?: unknown[];
}

interface RuntimeState {
	lastSource: Source;
	lastAt: string | null;
	lastError: string | null;
	lastResult: BuildResult | null;
	lastNote: string | null;
	lastUrl: string | null;
	baseWarningShown: boolean;
}

const state: RuntimeState = {
	lastSource: "none",
	lastAt: null,
	lastError: null,
	lastResult: null,
	lastNote: null,
	lastUrl: null,
	baseWarningShown: false,
};

function agentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
}

function cachePath(): string {
	return path.join(agentDir(), CACHE_FILE);
}

function modelsUrl(): string {
	return process.env.OPENCODE_GO_MODELS_URL?.trim() || DEFAULT_MODELS_URL;
}

function redactUrl(raw: string): string {
	try {
		const url = new URL(raw);
		if (url.username || url.password) {
			url.username = "...";
			url.password = "";
		}
		for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, "...");
		if (url.hash) url.hash = "#...";
		return url.toString();
	} catch {
		return raw;
	}
}

function readCache(): CacheFile | null {
	try {
		const raw: unknown = JSON.parse(fs.readFileSync(cachePath(), "utf8"));
		if (raw && typeof raw === "object" && (raw as CacheFile).version === CACHE_VERSION) {
			const cache = raw as CacheFile;
			if (Array.isArray(cache.raw) && cache.raw.length > 0) return cache;
		}
	} catch {
		// missing or malformed cache — treat as absent
	}
	return null;
}

function writeCache(url: string, raw: unknown[]): void {
	try {
		fs.mkdirSync(agentDir(), { recursive: true });
		const payload: CacheFile = {
			version: CACHE_VERSION,
			fetchedAt: new Date().toISOString(),
			url: redactUrl(url),
			raw,
		};
		fs.writeFileSync(cachePath(), JSON.stringify(payload), "utf8");
	} catch (err) {
		console.warn(`${LOG} cache write failed: ${err instanceof Error ? err.message : String(err)}`);
	}
}

/** Static per-id metadata: pi's bundled catalog first, persisted store as fallback. */
function loadBaseModels(context: any): ModelRecord[] {
	const byId = new Map<string, ModelRecord>();
	try {
		const builtin: any[] = typeof getAllBuiltinModels === "function" ? getAllBuiltinModels(PROVIDER_ID) : [];
		for (const model of Array.isArray(builtin) ? builtin : []) {
			if (model && typeof model.id === "string" && !byId.has(model.id)) byId.set(model.id, model);
		}
	} catch (err) {
		if (!state.baseWarningShown) {
			state.baseWarningShown = true;
			console.warn(`${LOG} built-in catalog unavailable: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	const stored = context?.stored?.models;
	for (const model of Array.isArray(stored) ? stored : []) {
		if (model && typeof model.id === "string" && !byId.has(model.id)) byId.set(model.id, model);
	}
	return [...byId.values()];
}

function resolveApiKey(context: any): string | undefined {
	const credential = context?.credential;
	if (credential && typeof credential === "object") {
		const key = (credential as any).key;
		if (typeof key === "string" && key.length > 0) return key;
	}
	const envKey = process.env.OPENCODE_API_KEY?.trim();
	if (envKey) return envKey;
	try {
		const auth = JSON.parse(fs.readFileSync(path.join(agentDir(), "auth.json"), "utf8"));
		const entry = auth?.[AUTH_FILE_KEY];
		const key = entry?.key;
		if (typeof key === "string" && key.length > 0 && !key.startsWith("$") && !key.startsWith("!")) return key;
	} catch {
		// no auth file / unreadable — caller reports a clear error
	}
	return undefined;
}

async function fetchLiveModels(context: any): Promise<{ items: unknown[]; url: string }> {
	const url = modelsUrl();
	const key = resolveApiKey(context);
	if (!key) {
		throw new Error("OpenCode Go API key not configured (set OPENCODE_API_KEY or login opencode-go)");
	}
	const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	const signal = context?.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
	let response: Response;
	try {
		response = await fetch(url, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${key}`,
				Accept: "application/json",
				"User-Agent": "pi-opencode-model-refresh",
			},
			signal,
		});
	} catch (err) {
		throw new Error(`GET ${redactUrl(url)} failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (!response.ok) {
		const hint = response.status === 401 || response.status === 403 ? " (check OpenCode Go API key)" : "";
		throw new Error(`GET ${redactUrl(url)} -> HTTP ${response.status}${hint}`);
	}
	let payload: any;
	try {
		payload = await response.json();
	} catch {
		throw new Error(`GET ${redactUrl(url)} -> response body is not valid JSON`);
	}
	const items: unknown[] = Array.isArray(payload?.data)
		? payload.data
		: Array.isArray(payload?.models)
			? payload.models
			: Array.isArray(payload)
				? payload
				: [];
	if (items.length === 0) {
		throw new Error(`GET ${redactUrl(url)} -> no models returned`);
	}
	return { items, url };
}

function recordResult(
	source: Source,
	result: BuildResult,
	note: string | null,
	at: string | null,
	url: string | null,
	error: string | null = null,
): void {
	state.lastSource = source;
	state.lastResult = result;
	state.lastNote = note;
	state.lastAt = at;
	state.lastUrl = url;
	state.lastError = error;
}

async function refreshModels(context: any): Promise<ModelRecord[]> {
	const allowNetwork = context?.allowNetwork !== false;

	// Offline / cache-only phase: never touch the network.
	if (!allowNetwork) {
		const cached = readCache();
		const base = loadBaseModels(context);
		if (cached?.raw?.length) {
			const result = buildModels(cached.raw, base);
			if (result.models.length > 0) {
				recordResult("cache", result, null, cached.fetchedAt ?? null, cached.url ?? null);
				return result.models;
			}
		}
		if (base.length > 0) {
			const result = buildModels([], base);
			recordResult("static", result, null, null, null);
			return result.models;
		}
		throw new Error("no cached or static models available offline");
	}

	try {
		const { items, url } = await fetchLiveModels(context);
		const base = loadBaseModels(context);
		const result = buildModels(items, base);
		if (result.models.length === 0) {
			throw new Error("live catalog contained no usable chat/classifier models");
		}
		writeCache(url, items);
		const fetchedAt = new Date().toISOString();
		recordResult("network", result, null, fetchedAt, redactUrl(url));
		return result.models;
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (context?.signal?.aborted) {
			state.lastError = message;
			throw err;
		}
		const cached = readCache();
		if (cached?.raw?.length) {
			const base = loadBaseModels(context);
			const result = buildModels(cached.raw, base);
			if (result.models.length > 0) {
				recordResult("cache", result, "served last-good cache", cached.fetchedAt ?? null, cached.url ?? null, message);
				console.warn(`${LOG} live refresh failed, served cache: ${message}`);
				return result.models;
			}
		}
		throw err instanceof Error ? err : new Error(message);
	}
}

function statusLines(): string[] {
	const lines: string[] = ["opencode-go 模型同步"];
	if (state.lastSource === "none") {
		lines.push("状态: 尚未刷新（打开 /model 或运行 /opencode-go-live-refresh）");
		lines.push(`缓存: ${cachePath()}`);
		return lines;
	}
	const sourceLabel =
		state.lastSource === "network" ? "实时接口" : state.lastSource === "cache" ? "本地缓存" : "内置静态清单";
	lines.push(`来源: ${sourceLabel}${state.lastUrl ? ` (${state.lastUrl})` : ""}`);
	if (state.lastAt) lines.push(`时间: ${state.lastAt}`);
	if (state.lastNote) lines.push(`备注: ${state.lastNote}`);
	if (state.lastError) lines.push(`上次错误: ${state.lastError}`);
	const result = state.lastResult;
	if (result) {
		lines.push(
			`模型: ${result.models.length}（chat ${result.chatCount}，classifier ${result.classifierCount}，忽略 embedding ${result.ignoredEmbeddings}）`,
		);
		if (result.added.length > 0) lines.push(`新增: ${result.added.join(", ")}`);
		if (result.nameChanges.length > 0) {
			lines.push("改名:");
			for (const change of result.nameChanges) lines.push(`  ${change.id}: ${change.from} -> ${change.to}`);
		}
		if (result.skipped.length > 0) {
			lines.push("跳过:");
			for (const skipped of result.skipped) lines.push(`  ${skipped.id}: ${skipped.reason}`);
		}
	}
	lines.push(`缓存: ${cachePath()}`);
	return lines;
}

export default function (pi: ExtensionAPI) {
	pi.registerProvider(PROVIDER_ID, { refreshModels } as any);

	pi.registerCommand("opencode-go-live", {
		description: "Show OpenCode Go live model refresh status",
		handler: async (_args, ctx) => {
			ctx.ui.notify(statusLines().join("\n"), "info");
		},
	});

	pi.registerCommand("opencode-go-live-refresh", {
		description: "Force refresh opencode-go models from the live endpoint",
		handler: async (_args, ctx: any) => {
			try {
				let credential: any;
				try {
					const key = await ctx.modelRegistry.getApiKeyForProvider(PROVIDER_ID);
					if (key) credential = { type: "api_key", key };
				} catch {
					// fall through to fetchLiveModels' own key resolution
				}
				const { items, url } = await fetchLiveModels({ credential, signal: ctx.signal });
				const provider = ctx.modelRegistry.getProvider?.(PROVIDER_ID);
				const existing = provider?.getAllModels?.() ?? provider?.getModels?.() ?? [];
				const base = loadBaseModels({ stored: { models: existing } });
				const result = buildModels(items, base);
				if (result.models.length === 0) {
					throw new Error("live catalog contained no usable chat/classifier models");
				}
				writeCache(url, items);
				const fetchedAt = new Date().toISOString();
				// Publish the freshly cached catalog through pi without a second network round-trip.
				const published: any = await ctx.modelRegistry.refresh({
					providers: [PROVIDER_ID],
					allowNetwork: false,
					force: true,
				});
				const error = published?.errors?.get?.(PROVIDER_ID);
				if (error) throw error;
				recordResult("network", result, null, fetchedAt, redactUrl(url));
				ctx.ui.notify(statusLines().join("\n"), "info");
			} catch (err) {
				ctx.ui.notify(`opencode-go 刷新失败: ${err instanceof Error ? err.message : String(err)}`, "error");
			}
		},
	});
}
