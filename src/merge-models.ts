// Pure catalog merge logic for pi-opencode-model-refresh.
// No pi / filesystem / network dependencies so it can be unit tested with plain node.

export type ModelRecord = Record<string, any>;

export interface NameChange {
	id: string;
	from: string;
	to: string;
}

export interface SkippedModel {
	id: string;
	reason: string;
}

export interface BuildResult {
	models: ModelRecord[];
	chatCount: number;
	classifierCount: number;
	ignoredEmbeddings: number;
	added: string[];
	nameChanges: NameChange[];
	skipped: SkippedModel[];
}

interface ApiTarget {
	api: string;
	baseUrl: string;
}

const OPENAI_BASE = "https://opencode.ai/inference/go/openai/v1";
const ANTHROPIC_BASE = "https://opencode.ai/inference/go/anthropic";
const GOOGLE_BASE = "https://opencode.ai/inference/go/google/v1beta";
const SYSTEMONE_BASE = "https://opencode.ai/inference/go/systemone/v1";

const API_BY_OPCODE: Record<string, ApiTarget> = {
	"chat-completions": { api: "openai-completions", baseUrl: OPENAI_BASE },
	responses: { api: "openai-responses", baseUrl: OPENAI_BASE },
	messages: { api: "anthropic-messages", baseUrl: ANTHROPIC_BASE },
	"generate-content": { api: "google-generative-ai", baseUrl: GOOGLE_BASE },
	interactions: { api: "google-generative-ai", baseUrl: GOOGLE_BASE },
	systemone: { api: "typesafe-system-one", baseUrl: SYSTEMONE_BASE },
};

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

function isObject(value: unknown): value is Record<string, any> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function validLimit(value: unknown, min: number, max: number): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
		? value
		: undefined;
}

function validPrice(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function inputFromLive(item: Record<string, any>): string[] | undefined {
	const inputs = item?.modalities?.input;
	if (!Array.isArray(inputs)) return undefined;
	const hasImage = inputs.some((value) => typeof value === "string" && (value === "image" || value.startsWith("image/")));
	return hasImage ? ["text", "image"] : ["text"];
}

function costFromLive(item: Record<string, any>): Record<string, number> {
	const text = isObject(item?.cost) && isObject(item.cost.text) ? item.cost.text : undefined;
	const input = isObject(text?.input) ? text.input : undefined;
	const cache = isObject(input?.cache) ? input.cache : undefined;
	const output = isObject(text?.output) ? text.output : undefined;
	return {
		input: validPrice(input?.price) ?? 0,
		output: validPrice(output?.price) ?? 0,
		cacheRead: validPrice(cache?.read) ?? 0,
		cacheWrite: validPrice(cache?.write) ?? 0,
	};
}

function thinkingLevelMapFromLive(item: Record<string, any>): Record<string, string | null> | undefined {
	const reasoning = item?.capabilities?.reasoning;
	if (!isObject(reasoning) || reasoning.supported !== true) return undefined;
	const efforts = Array.isArray(reasoning.effort) ? reasoning.effort : [];
	if (efforts.length === 0) return undefined;
	const map: Record<string, string | null> = { off: null, minimal: null };
	for (const level of EFFORT_LEVELS) {
		map[level] = efforts.includes(level) ? level : null;
	}
	return map;
}

function resolveApiTarget(item: Record<string, any>): ApiTarget | undefined {
	const recommended = nonEmptyString(item?.recommended_api);
	if (recommended) {
		const target = API_BY_OPCODE[recommended];
		if (target) return target;
		return undefined;
	}
	const apiKeys = isObject(item?.api) ? Object.keys(item.api) : [];
	if (apiKeys.length === 1) return API_BY_OPCODE[apiKeys[0]];
	return undefined;
}

function deriveNewModel(id: string, item: Record<string, any>): { model?: ModelRecord; reason?: string } {
	const type = item?.type;
	if (type === "decision") {
		const contextWindow = validLimit(item?.limit?.context, 1024, 10_000_000) ?? 128_000;
		return {
			model: {
				type: "classifier",
				id,
				name: nonEmptyString(item?.name) ?? id,
				api: "typesafe-system-one",
				baseUrl: SYSTEMONE_BASE,
				input: inputFromLive(item) ?? ["text"],
				contextWindow,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
		};
	}
	if (type !== "chat") return { reason: `unsupported type "${String(type)}"` };
	const target = resolveApiTarget(item);
	if (!target) return { reason: `unsupported recommended_api "${String(item?.recommended_api)}"` };
	const contextWindow = validLimit(item?.limit?.context, 1024, 10_000_000) ?? 128_000;
	const maxTokens = validLimit(item?.limit?.output, 1, 10_000_000) ?? 16_384;
	const reasoning = item?.capabilities?.reasoning?.supported === true;
	const model: ModelRecord = {
		type: "chat",
		id,
		name: nonEmptyString(item?.name) ?? id,
		api: target.api,
		baseUrl: target.baseUrl,
		reasoning,
		input: inputFromLive(item) ?? ["text"],
		contextWindow,
		maxTokens,
		cost: costFromLive(item),
	};
	const thinkingLevelMap = thinkingLevelMapFromLive(item);
	if (thinkingLevelMap) model.thinkingLevelMap = thinkingLevelMap;
	return { model };
}

/**
 * Merge live /models items onto the static pi catalog.
 * Existing ids keep every static field (api/baseUrl/cost/compat/thinkingLevelMap/...) and only
 * refresh display-oriented fields from live data; new ids get a conservative derived definition.
 */
export function buildModels(liveItems: unknown[], baseModels: ModelRecord[]): BuildResult {
	const baseById = new Map<string, ModelRecord>();
	const baseOrder: ModelRecord[] = [];
	for (const base of Array.isArray(baseModels) ? baseModels : []) {
		if (!isObject(base) || typeof base.id !== "string" || base.id.length === 0) continue;
		if (baseById.has(base.id)) continue; // first static definition wins
		baseById.set(base.id, base);
		baseOrder.push(base);
	}

	const liveById = new Map<string, Record<string, any>>();
	const liveOrder: Record<string, any>[] = [];
	let ignoredEmbeddings = 0;
	const skipped: SkippedModel[] = [];
	for (const raw of Array.isArray(liveItems) ? liveItems : []) {
		if (!isObject(raw)) continue;
		const id = nonEmptyString(raw.id);
		if (!id) continue;
		if (liveById.has(id)) continue; // duplicate id: first wins
		if (raw.type === "embedding") {
			ignoredEmbeddings++;
			continue;
		}
		if (raw.type !== "chat" && raw.type !== "decision") {
			skipped.push({ id, reason: `unsupported type "${String(raw.type)}"` });
			continue;
		}
		liveById.set(id, raw);
		liveOrder.push(raw);
	}

	const models: ModelRecord[] = [];
	const nameChanges: NameChange[] = [];

	for (const base of baseOrder) {
		const live = liveById.get(base.id);
		if (!live) {
			// Static-only models are kept on purpose (see PLAN non-goal: never auto-remove).
			models.push(base);
			continue;
		}
		const next: ModelRecord = { ...base };
		const liveName = nonEmptyString(live.name);
		if (liveName && liveName !== next.name) {
			nameChanges.push({ id: base.id, from: String(next.name ?? ""), to: liveName });
			next.name = liveName;
		}
		if (base.type !== "classifier") {
			const contextWindow = validLimit(live?.limit?.context, 1024, 10_000_000);
			if (contextWindow !== undefined) next.contextWindow = contextWindow;
			const maxTokens = validLimit(live?.limit?.output, 1, 10_000_000);
			if (maxTokens !== undefined) next.maxTokens = maxTokens;
			const reasoning = live?.capabilities?.reasoning?.supported;
			if (typeof reasoning === "boolean") next.reasoning = reasoning;
			const input = inputFromLive(live);
			if (input) next.input = input;
		}
		models.push(next);
	}

	const added: string[] = [];
	for (const live of liveOrder) {
		if (baseById.has(live.id)) continue;
		const { model, reason } = deriveNewModel(live.id, live);
		if (!model) {
			skipped.push({ id: live.id, reason: reason ?? "could not derive model" });
			continue;
		}
		models.push(model);
		added.push(live.id);
	}

	let chatCount = 0;
	let classifierCount = 0;
	for (const model of models) {
		if (model.type === "classifier") classifierCount++;
		else chatCount++;
	}

	return { models, chatCount, classifierCount, ignoredEmbeddings, added, nameChanges, skipped };
}
