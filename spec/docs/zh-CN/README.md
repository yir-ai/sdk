# Yir SDK

[English](../../../README.md) | 简体中文

> 内测阶段（0.x）。不兼容变更只随 minor 版本发布，迁移说明写在各 SDK 的 README 与变更记录中。

Yir 图片、视频、音频和 3D 生成 API 的官方 Go 和 TypeScript SDK。公开源码：[yir-ai/sdk](https://github.com/yir-ai/sdk)，采用 [MIT](../../../LICENSE) 许可证。

| 包 | 使用指南 | 范围 |
| --- | --- | --- |
| Go | [Go 指南](../../../go/docs/zh-CN/README.md) | 服务端客户端、报价、任务、文件和 Webhook |
| TypeScript | [TypeScript 指南](../../../typescript/docs/zh-CN/README.md) | 单个 `@yir-ai/sdk` 包，提供 server、browser、shared 入口和 Vercel AI SDK 适配 |
| 规范 | [公开合同](spec.md) | OpenAPI、模型合同、夹具与生成工具 |

`parameters.n` 表示**单次 API 请求（一个 Job）的输出数量**，允许值不代表应用的批量张数。例如，模型只接受 `n=1` 时，应用仍可提交四个独立 Job 生成四张图片。批量数量控件应与模型的 `n` 参数分开维护；每个 Job 分别报价，并拥有独立的幂等键、状态和账单。

## 安装

Go 1.25 及以上，在应用的模块目录执行：

```sh
go get github.com/yir-ai/sdk/go@latest
```

TypeScript 使用 `pnpm add @yir-ai/sdk` 安装。入口和本地归档安装方式见 [TypeScript 指南](../../../typescript/docs/zh-CN/README.md#安装)。

## 兼容性

两个 SDK 都不内置模型目录。通过 `GET /v1/models?include=parameters` 获取模型、参数、选项和默认值。应用可以在运行时刷新目录，也可以在构建时重新生成 `models.ts`。

- 新模型沿用现有请求结构时，通常只需刷新目录。新增输入方式、字段或本地校验规则可能需要升级 SDK。例如，图片 `upscale` 和类型化的 `end_user` 需要 0.16.0 或更高版本。升级 Go SDK 时，把 `Extra["end_user"]` 移到 `SubmitRequest.EndUser`。
- 单条报价和提交方法检查请求结构，具体模型规则由 Gateway 校验。批量报价将每项请求交给 Gateway 校验，请逐项检查返回的报价或错误。显式调用目录校验函数时，过期快照可能拒绝新模型或新选项。
- 将 ID 当作不透明字符串保存。处理响应时为新字段和枚举值留出余地。价格和供给会变化，提交前请重新报价。

## 安全的生成流程

API 要求每个生成请求都带幂等键。省略参数时，SDK 为每次调用生成一个新键。遇到网络故障或 HTTP 502、503、504，内置传输最多重试三次，每次使用相同的键和请求体。再次无键调用可能创建另一笔收费任务。

1. 获取报价，检查 `supply.available`。若有 `expected_amount`，可用它估算费用。`primary.amount` 为 `null` 时没有主渠道估价，不能按零元处理。缺少 `fallback` 时，能否切换渠道仍未知。
2. 由应用审批支出。若需要限制总费用，用相同的 `max_cost` 报价和提交。提交前保存完整请求和稳定的幂等键。
3. 提交后保存 Job ID，按该 ID 恢复轮询。若收到 Go 的 `SubmissionUncertainError` 或 TypeScript 的 `YirSubmissionUncertainError`，用原请求和原键恢复。`SubmissionNotAccepted` 和 `isSubmissionNotAccepted` 只能判断本次调用。若之前有调用结果未知，后一次拒绝无法排除前一次已建单。
4. 结果可用后及时复制文件。账单可能稍后结算，等 `billing.status` 为 `settled` 再按 Job ID 对账一次，失败或取消的 Job 也要对账。

报价和静态价格表不会授权购买，也不保证实时供给或最终计费。客户零售价、账户授权、余额和持久化由应用负责。Yir Key 只保留在服务端；浏览器入口仅提供纯逻辑与类型。

渠道计费的尝试按实际用量对应的渠道公开价应用账户折扣后结算，包括失败的尝试和切换渠道前的尝试。渠道未计费的尝试不收费，Yir 承担自身的交付失败和结果超时费用。`max_cost` 封顶整个 Job 的总费用。报价后价格可能变化：较便宜的渠道可能下线或冷却，路由默认值可能改变可用渠道，目录价格也可能调整。把 `max_cost` 当作在报价之上留有余量的失控兜底，而不是锁价；上限设得等于报价时，可能开始以 `YIR_BUDGET_EXCEEDED` 失败（提交时返回 422 并给出当前最低估价，或出现在 Job 上）。收到该错误时先重新报价，由应用决定是否在新请求中调高上限，不要自动调高。

新请求默认按渠道实际账单结算，无需选择计费模式。缺少可靠估价的渠道仍可能可用，但不能接受 `max_cost`；需要上限时请选择能够估价的渠道。未知价格不等于免费。

`routing.preference` 决定候选渠道顺序：`cost`（默认）按价格升序；`speed` 按观测到的上游耗时升序，样本不足的渠道排在其后并按价格排序。SDK 原样透传该值，由 Gateway 校验。

完整流程见 [TypeScript 示例](../../../typescript/docs/zh-CN/examples.md) 和 [Go 示例指南](../../../go/docs/zh-CN/examples.md)。

## 开发

Node 命令只在 `typescript/` 中运行：

```sh
cd typescript
pnpm install --frozen-lockfile
pnpm check
```

在 `go/` 运行 `go test -p 2 ./...`；隔离验证时设置 `GOWORK=off` 和 `GOMAXPROCS=2`。Go 随模块包含必要测试夹具，不需要 Node 或根级 `spec/`。外部价格夹具缺失时，相关可选测试可能跳过。

根目录仅保留 `go/`、`typescript/`、`spec/`、README、LICENSE 和必要 Git 文件。Node 依赖、配置、锁文件和构建产物放在 `typescript/`。快照生成见[合同维护](spec.md)。Go 版本标签使用 `go/vX.Y.Z`，TypeScript 版本由其 `package.json` 管理；发布和打标签分别执行。
