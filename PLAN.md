# 模型目录同步 —— OpenCode Go 模型显示名/目录实时同步插件 计划 v1

## 保密红线
API key（`oc_sk_...`）只在内存中用于请求头，不落盘、不进日志、不进报错；任何输出、缓存、命令回显都不得出现 key 的完整值。

## 事实基础（2026-12-15 实测）
- OpenCode Go 实时目录：`GET https://opencode.ai/inference/go/v1/models`，鉴权 `Authorization: Bearer <oc_sk_ key>`；返回 37 条，字段含 `id / name / type / recommended_api / limit{context,output} / capabilities.reasoning{supported,effort} / modalities.input / cost.text` 等。
- 当前 `deepseek-v4.1-flash` 的实时 `name` = **DeepSeek V4.1 Flash 1214**（canonical_id `deepseek/deepseek-v4.1-flash-1214`，2026-12-14）；本机 pi 1.10.0 内置目录与 `~/.pi/agent/models-store.json` 仍是 **1017**。
- 实时 `type`：`chat`（31）、`decision`（3，对应 pi 的 classifier）、`embedding`（3，pi 无对应模型类型，忽略）。
- 每条实时模型自带单模型协议：`recommended_api` ∈ `chat-completions / responses / messages / generate-content / interactions / systemone / embeddings`，对应 pi 的 api / baseUrl 不同（例如 claude 走 anthropic-messages，gemini 走 google-generative-ai）。
- pi 扩展机制（1.10.0）：`pi.registerProvider("opencode-go", { refreshModels })` 只声明钩子、不带 `models/baseUrl/api/name` 时保留内置 provider 的认证与 API 实现；pi 在打开 `/model`、扩展主动 `modelRegistry.refresh()` 时调用 `refreshModels(context)`，其返回的模型数组**整份替换**该 provider 的模型列表（chat + classifier 都要返回，否则会被清掉）。注：`pi update --models` 创建的 ModelRuntime 不加载扩展，所以不会触发本插件；扩展内提供 `/opencode-go-live-refresh` 强制刷新。
- `context` 提供：`credential`（有效凭据）、`stored`（models-store 快照）、`allowNetwork`、`signal`、`baseUrl`。
- 参照项目 `wait4xx/pi-live-models` 证明同 id `registerProvider` + `refreshModels` 可覆盖内置目录；但它的 `name` 优先级是 `overrides > 静态 > 实时`，旧名会压住新名，所以不能直接解决本问题。

## 目标
装一个 pi 扩展后，`opencode-go` 的模型显示名与目录跟随实时 `/models` 更新（1017 → 1214 自动生效），且不破坏现有模型的协议、baseUrl、compat、thinkingLevelMap 和分类模型。

## 非目标（防跑偏）
- 不写通用多 provider 同步框架，只做 `opencode-go`。
- 不改 `~/.pi/agent/models-store.json`，不手改 pi 安装包。
- 不做定时轮询/守护进程；刷新时机完全交给 pi 自身（打开 `/model`、`pi update --models`、启动）。
- 不解析 cost 的时段倍率/阶梯覆盖（`multipliers`、`overrides`、`tiers`），新模型只取基础单价，已有模型保留静态定价。
- 不探测 thinking effort 的实际语义（不做差分请求）。

## 方案
### 命名、仓库与发布
- 项目目录：`/home/teacat/Agent/Temp/模型目录同步/`（Temp 下，不放 Core）
- npm 包名：`pi-opencode-model-refresh`（已核实 npm 404 空闲、GitHub 同名仓库不存在）
- GitHub 仓库：`JiangXingChi/pi-opencode-model-refresh`
- package.json 声明 `pi.extensions: ["./src/opencode-go-live.ts"]`、`keywords: ["pi-package", ...]`、peerDependency `@earendil-works/pi-ai: "*"`（宿主提供，不带 runtime 依赖）
- 发布流程（用户指定顺序）：实现 → 多轮审改 → 优化 → 测试 → 卸载本机本地安装 → 推送 GitHub 和 npm → 从 npm 重新安装验证

### 文件与部署
- 项目：`/home/teacat/Agent/Temp/模型目录同步/`
  - `src/opencode-go-live.ts`：扩展入口（注册 refreshModels 钩子 + 两个命令）
  - `src/merge-models.ts`：纯合并/映射逻辑，供入口与自测共用（零第三方依赖，纯 TS）
  - `src/selftest.ts`：纯函数自测 + 用样例夹具验证合并/新模型映射
  - `data/live-models-sample.json`：实时接口样例（脱敏，不含 key）
  - `README.md / CHANGELOG.md / LICENSE / package.json / AGENTS.md`
- 开发期本地试用：`pi -e ./src/opencode-go-live.ts` 或临时软链 `~/.pi/agent/extensions/opencode-go-live.ts`；正式安装 `pi install npm:pi-opencode-model-refresh`。

### 注册
`pi.registerProvider("opencode-go", { refreshModels })`，不传 `models/baseUrl/api/name/apiKey`，保留内置认证与各协议实现。

### refreshModels 流程
1. 静态基底（按 id 索引，全类型）：优先动态 import `@earendil-works/pi-ai/providers/all` 的 `getAllBuiltinModels("opencode-go")`；缺失 id 用 `context.stored.models` 兜底；import 失败且无 stored 时抛错（pi 保留旧目录）。
2. 离线阶段 `context.allowNetwork === false`：读缓存 `~/.pi/agent/opencode-go-live-cache.json` 的 raw items 走同一合并函数；无缓存则原样返回静态基底列表，绝不发网络请求。
3. 联网阶段：
   - URL：`process.env.OPENCODE_GO_MODELS_URL` ?? `https://opencode.ai/inference/go/v1/models`（测试/应急可覆盖）。
   - key：`context.credential?.key` → 环境变量 `OPENCODE_API_KEY` → `~/.pi/agent/auth.json` 的 `opencode-go.key`；都没有则报错且不打印 key。
   - `fetch` 带 `Authorization: Bearer <key>`、`Accept: application/json`；信号合并 `context.signal` 与 10s 超时；带 `context.signal`。
   - HTTP 非 2xx / JSON 解析失败 / 无模型 → 抛错；若有缓存则回退缓存重建并返回，否则抛错让 pi 保留旧列表。
   - 成功：更新内存状态（最近结果、变更清单），写缓存 `{version:1, fetchedAt, url, raw}`（写失败只 warn，不影响返回）。
4. 返回完整模型数组（chat + classifier），替换 provider 模型列表。

### 合并规则（纯函数 `buildModels(liveItems, baseModels)`）
- 实时条目分类：`type === "chat"` → chat；`type === "decision"` → classifier；`type === "embedding"` 及其他 → 忽略（并计入跳过数）。
- 已有 id（base 中存在）：克隆 base，完整保留 `api / baseUrl / cost / compat / thinkingLevelMap / samplingParams / inputLimits` 等；更新：
  - `name` ← 实时 `name`（非空字符串才覆盖；标题就是修复点）
  - 仅 chat：`contextWindow` ← `limit.context`（合理正整数才覆盖）、`maxTokens` ← `limit.output`（合理正整数才覆盖）、`reasoning` ← `capabilities.reasoning.supported`（布尔才覆盖）、`input` ← 实时 `modalities.input` 含 `image/*` 则为 `["text","image"]` 否则保持/`["text"]`
- 新增 id（实时有、base 无）：
  - chat：`api/baseUrl` 由 `recommended_api` 映射：
    - `chat-completions` → `openai-completions` + `https://opencode.ai/inference/go/openai/v1`
    - `responses` → `openai-responses` + `https://opencode.ai/inference/go/openai/v1`
    - `messages` → `anthropic-messages` + `https://opencode.ai/inference/go/anthropic`
    - `generate-content` / `interactions` → `google-generative-ai` + `https://opencode.ai/inference/go/google/v1beta`
    - 其他/缺失：若 `api` 只有一个协议键则按该键映射，否则跳过该模型并记 warning
  - `contextWindow` 取 `limit.context`，缺省 128000；`maxTokens` 取 `limit.output`，缺省 16384；`reasoning` 取 `capabilities.reasoning.supported === true`；`input` 同上；`cost` 取 `cost.text` 的 input/output/cache.read/cache.write，缺省 0；`thinkingLevelMap` 由 `capabilities.reasoning.effort` 生成：`off/minimal` 置 null，`low/medium/high/xhigh/max` 仅在 effort 列表中出现时映射为同名字符串、否则 null；无 reasoning 时不给该字段。
  - classifier（`decision`）：已有 id 沿用 base；新增则 `{type:"classifier", api:"typesafe-system-one", baseUrl:"https://opencode.ai/inference/go/systemone/v1", contextWindow: limit.context ?? 128000, cost 0}`。
- 输出顺序：先按 base 原顺序输出存活/更新的模型，再把新模型按实时顺序追加。

### 命令
| 命令 | 行为 |
|---|---|
| `/opencode-go-live` | 显示上次刷新来源（实时/缓存/静态）、时间、模型数、被忽略的 embedding 数、名称变更清单（如 `deepseek-v4.1-flash: DeepSeek V4.1 Flash 1017 -> DeepSeek V4.1 Flash 1214`） |
| `/opencode-go-live-refresh` | 命令内直接拉取实时目录并写缓存，再调用 `ctx.modelRegistry.refresh({ providers:["opencode-go"], allowNetwork:false, force:true })` 从缓存发布，避免 pi 内部网络刷新偶发超时/并发取消；完成后提示状态 |

### 状态与缓存
- 仅进程内状态（最近刷新结果/变更），不跨会话持久化除缓存外的内容。
- 缓存路径遵循 `PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`）；只存接口 raw 模型元数据，不含 key。
- warning/错误信息不包含 key、Authorization 头或完整响应体。

## 验收标准
1. `node src/selftest.ts` 全部通过：用 `data/live-models-sample.json` 断言 `deepseek-v4.1-flash` 名称变为 `DeepSeek V4.1 Flash 1214`、旧模型数量不变、3 个 embedding 被忽略、classifier 保留、各模型 `api/baseUrl/compat/thinkingLevelMap` 不被覆盖、新增 chat 模型按映射补全。
2. 本地加载扩展（`pi -e ./src/opencode-go-live.ts` 或软链）后触发刷新（打开 `/model` 或 `/opencode-go-live-refresh`），插件状态显示 `deepseek-v4.1-flash` 已改名为 1214，模型数为 chat 31 + classifier 3，且加载无报错。
3. `OPENCODE_GO_MODELS_URL` 指向不可达地址加载扩展：不崩溃、provider 仍有模型（静态基底或缓存），无任何 key 泄露。
4. 联网成功后再离线启动：离线阶段不发请求且直接用缓存返回 1214。
5. `/opencode-go-live` 输出包含名称变更行与来源；`/opencode-go-live-refresh` 能立即刷新且命令回显无 key。
6. 检查 `~/.pi/agent/opencode-go-live-cache.json` 无 `oc_sk_` 字样。
7. 完成多轮审改（收敛为连续一轮 0 findings）与优化后：卸载本机本地加载/安装，推送 GitHub `JiangXingChi/pi-opencode-model-refresh` 与 npm `pi-opencode-model-refresh`，再执行 `pi install npm:pi-opencode-model-refresh` 并从 npm 包验证可用。

## 已知限制
- 新增模型的 `compat`（如 `thinkingFormat: "deepseek"`）无法从接口推断，保守不给；需要时由 pi 更新或 `models.json` 的 `modelOverrides` 补。
- 已有模型的 `thinkingLevelMap / cost / compat` 始终沿用静态基底，接口变动这些字段不会同步。
- 若上游把某模型从接口移除，但静态基底仍有：本插件按静态基底保留（不主动下架，避免误删）。
- 依赖 pi 1.10.0 的 legacy `refreshModels` 约定与 `@earendil-works/pi-ai/providers/all` 导出；pi 大版本升级后需回归测试。

## 多轮审改
实现完成后按 AGENTS.md 的多轮审改流程执行：每轮全量读代码、记录 findings、集中修复，直到连续一轮无发现才交付。
