import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildModels, type ModelRecord } from "./merge-models.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.join(here, "..", "data", "live-models-sample.json"), "utf8"));
const liveItems: unknown[] = fixture.data;
assert.ok(Array.isArray(liveItems) && liveItems.length > 0, "fixture has data array");

const base: ModelRecord[] = [
	{
		type: "chat",
		id: "deepseek-v4.1-flash",
		name: "DeepSeek V4.1 Flash 1017",
		api: "openai-completions",
		baseUrl: "https://opencode.ai/inference/go/openai/v1",
		reasoning: true,
		input: ["text"],
		contextWindow: 123,
		maxTokens: 456,
		cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
		compat: { thinkingFormat: "deepseek", supportsStore: false },
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" },
	},
	{
		type: "classifier",
		id: "jev-1.14",
		name: "Jev 1.14",
		api: "typesafe-system-one",
		baseUrl: "https://opencode.ai/inference/go/systemone/v1",
		contextWindow: 64000,
		cost: { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0 },
	},
	{
		type: "chat",
		id: "old-static-only",
		name: "Old Static Only",
		api: "openai-completions",
		baseUrl: "https://opencode.ai/inference/go/openai/v1",
		contextWindow: 128000,
		maxTokens: 16384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	},
];

const result = buildModels(liveItems, base);
const byId = new Map(result.models.map((m) => [m.id, m]));

// 1. Display name is refreshed from live data.
const deepseek = byId.get("deepseek-v4.1-flash");
assert.ok(deepseek, "deepseek model exists");
assert.equal(deepseek.name, "DeepSeek V4.1 Flash 1214");
assert.deepEqual(result.nameChanges, [
	{ id: "deepseek-v4.1-flash", from: "DeepSeek V4.1 Flash 1017", to: "DeepSeek V4.1 Flash 1214" },
]);

// 2. Existing static protocol/compat/thinking metadata survives; live capacity fields update.
assert.equal(deepseek.api, "openai-completions");
assert.equal(deepseek.baseUrl, "https://opencode.ai/inference/go/openai/v1");
assert.deepEqual(deepseek.compat, { thinkingFormat: "deepseek", supportsStore: false });
assert.deepEqual(deepseek.thinkingLevelMap, {
	off: null,
	minimal: null,
	low: "low",
	medium: null,
	high: "high",
	xhigh: null,
	max: "max",
});
assert.deepEqual(deepseek.cost, { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 });
assert.equal(deepseek.contextWindow, 1000000);
assert.equal(deepseek.maxTokens, 384000);
assert.equal(deepseek.reasoning, true);
assert.deepEqual(deepseek.input, ["text", "image"]);

// 3. Existing classifier keeps its static definition and updates name only when live differs.
const jev = byId.get("jev-1.14");
assert.ok(jev);
assert.equal(jev.type, "classifier");
assert.equal(jev.name, "Jev 1.14");
assert.equal(jev.contextWindow, 64000);
assert.deepEqual(jev.cost, { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0 });

// 4. Embeddings are ignored; static-only entries are retained.
assert.equal(result.ignoredEmbeddings, 3);
assert.ok(byId.has("old-static-only"));

// 5. New chat models get protocol-specific api/baseUrl and derived metadata.
const claude = byId.get("claude-haiku-5-5");
assert.ok(claude);
assert.equal(claude.api, "anthropic-messages");
assert.equal(claude.baseUrl, "https://opencode.ai/inference/go/anthropic");
assert.equal(claude.contextWindow, 1000000);
assert.equal(claude.maxTokens, 128000);
assert.equal(claude.reasoning, true);
assert.deepEqual(claude.input, ["text", "image"]);
assert.ok(result.added.includes("claude-haiku-5-5"));

const gemini = byId.get("gemini-4-argon");
assert.ok(gemini);
assert.equal(gemini.api, "google-generative-ai");
assert.equal(gemini.baseUrl, "https://opencode.ai/inference/go/google/v1beta");

const gpt = byId.get("gpt-6-luna");
assert.ok(gpt);
assert.equal(gpt.api, "openai-responses");
assert.equal(gpt.baseUrl, "https://opencode.ai/inference/go/openai/v1");
assert.ok(gpt.cost.input > 0 && gpt.cost.output > 0, "cost parsed from live cost.text");

// 6. New classifiers are mapped to the systemone classifier api.
const decision = byId.get("gemini-decision-1");
assert.ok(decision);
assert.equal(decision.type, "classifier");
assert.equal(decision.api, "typesafe-system-one");
assert.equal(decision.baseUrl, "https://opencode.ai/inference/go/systemone/v1");
assert.ok(Array.isArray(decision.input) && decision.input.includes("text"), "new classifier keeps required input field");

// 7. Counts: live chat(31) + live decision(3) + one static-only = 35.
assert.equal(result.chatCount, 32);
assert.equal(result.classifierCount, 3);
assert.equal(result.models.length, 35);
assert.equal(result.skipped.length, 0);

// 8. Duplicate live ids: first wins; unsupported entries are skipped with reason.
const extra = buildModels(
	[
		...liveItems,
		{ id: "new-mystery", type: "chat", name: "Mystery", recommended_api: "mystery-proto" },
		{ id: "deepseek-v4.1-flash", type: "chat", name: "SHOULD NOT WIN", recommended_api: "chat-completions" },
	],
	base,
);
const extraById = new Map(extra.models.map((m) => [m.id, m]));
assert.equal(extraById.get("deepseek-v4.1-flash")?.name, "DeepSeek V4.1 Flash 1214");
assert.ok(extra.skipped.some((entry) => entry.id === "new-mystery" && entry.reason.includes("mystery-proto")));

// 9. Empty base still derives the full live catalog.
const noBase = buildModels(liveItems, []);
assert.equal(noBase.models.length, 34);
assert.ok(noBase.added.includes("deepseek-v4.1-flash"));

// 10. Malformed input never throws and never empties existing models.
const malformed = buildModels([null, "x", { id: "" }, { id: "bad", type: "chat", recommended_api: "nope" }], base);
assert.equal(malformed.models.length, base.length);

console.log("selftest ok: 10 groups passed, fixture models =", result.models.length);
