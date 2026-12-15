# 模型目录同步 (pi-opencode-model-refresh)

pi 扩展：实时同步内置 `opencode-go` provider 的模型显示名与目录（如 DeepSeek V4.1 Flash 1017 → 1214），不替换内置认证/协议/元数据。
规范见 `PLAN.md`。

## 目录
```
PLAN.md / AGENTS.md / README.md / CHANGELOG.md / LICENSE / package.json
src/opencode-go-live.ts   # 扩展入口：注册 refreshModels 钩子 + 两个命令
src/merge-models.ts       # 纯合并/映射逻辑（无 pi/网络依赖）
src/selftest.ts           # 夹具自测（node src/selftest.ts）
data/live-models-sample.json  # 实时接口样例（脱敏）
```

## 工作流
- 自测：`node src/selftest.ts`
- 本地试用：`pi -e ./src/opencode-go-live.ts`（或临时软链到 `~/.pi/agent/extensions/`）
- 发布：GitHub 仓库 `JiangXingChi/pi-opencode-model-refresh`，npm 包 `pi-opencode-model-refresh`
- 用户要求：多轮审改 → 优化 → 测试 → 卸载本机本地安装 → 推送 GitHub 和 npm → 从 npm 重新安装验证

## 关键口径
- `registerProvider("opencode-go", { refreshModels })` 不要传 `models/baseUrl/api/name/apiKey`，否则会覆盖内置 provider。
- `refreshModels` 返回的数组整份替换 provider 模型列表：必须同时包含 chat 与 classifier（decision）；embedding 忽略。
- 离线阶段 `context.allowNetwork === false` 绝不联网：优先缓存，其次静态基底。
- 已有 id 只更新 name/limit/reasoning/input；`api/baseUrl/cost/compat/thinkingLevelMap/samplingParams` 一律保留静态值。
- 新模型按 `recommended_api` 映射 api/baseUrl；无法识别则跳过并记 warning，不臆造协议。
- API key 只在内存用，不落盘/不打印/不进报错；缓存只存模型元数据。
- 缓存路径遵循 `PI_CODING_AGENT_DIR`，默认 `~/.pi/agent/opencode-go-live-cache.json`；`OPENCODE_GO_MODELS_URL` 可覆盖接口（测试用）。
- 任何刷新结果 0 个模型或网络失败且无缓存时抛错，让 pi 保留旧目录，绝不清空。
- `/opencode-go-live-refresh` 不要直接依赖 `modelRegistry.refresh` 的网络阶段（pi 1.10 并发/偶发超时会导致失败）；改为命令内自行拉取+写缓存，再用 `allowNetwork:false` 刷新发布，已实测稳定。

## 测试要点
- `node src/selftest.ts` 通过（夹具断言 1017→1214、兼容字段保留、embedding 忽略、classifier 保留、新模型协议映射、重复/非法条目处理）。
- 联网刷新后 `~/.pi/agent/opencode-go-live-cache.json` 生成且不含 `oc_sk_`。
- 断网/不可达 url：不崩溃、保留模型。
- 本地卸载干净后从 npm 安装可用。
