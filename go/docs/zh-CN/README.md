# Yir Go SDK

> 内测阶段（0.x）。不兼容变更只随 minor 版本发布，迁移说明写在[变更记录](CHANGELOG.md)中。新模型沿用现有请求结构时，通常只需刷新目录。新增输入方式、字段或本地校验规则可能需要升级 SDK。

[English](../../README.md) | 简体中文 · [仓库总览](https://github.com/yir-ai/sdk/blob/main/spec/docs/zh-CN/README.md) · [示例](examples.md)

图像、视频、音频与 3D 生成的服务端客户端。要求 Go 1.25+，模块为 `github.com/yir-ai/sdk/go`，采用 [MIT](../../LICENSE) 许可证。

`parameters.n` 表示**单次 API 请求（一个 Job）的输出数量**，允许值不代表应用的批量张数。例如，模型只接受 `n=1` 时，应用仍可提交四个独立 Job 生成四张图片。批量数量控件应与模型的 `n` 参数分开维护；每个 Job 分别报价，并拥有独立的幂等键、状态和账单。

## 安装

在应用的 Go 模块中执行：

```sh
go get github.com/yir-ai/sdk/go@latest
```

模块标签格式为 `go/vX.Y.Z`，例如 0.17.0 对应 `go/v0.17.0`。模块包含必要测试向量，不需要 Node 或仓库的 `spec/`。

密钥保留在服务端。默认地址是 `https://gateway.yir.ai`，按需配置 `ClientOptions.BaseURL` 和 `ClientOptions.HTTPClient`。默认 HTTP 超时为 30 秒，拒绝重定向。`ClientOptions.ReferralCode` 已弃用：Yir 会忽略 `Yir-Referral` 请求头。

## 快速开始

服务端设置 `YIR_API_KEY`。把下列代码放在一个 Go 文件中。调用 `Generate` 时，为每个业务任务传入已保存的唯一幂等键，并给 `ctx` 设置合适的截止时间。这个示例会产生真实费用。免费联调可用 [Demo 模式](#demo-模式)。

```go
package example

import (
	"context"
	"errors"
	"fmt"
	"os"

	yir "github.com/yir-ai/sdk/go"
)

func Generate(ctx context.Context, savedKey string) error {
	client, err := yir.NewClient(os.Getenv("YIR_API_KEY"), yir.ClientOptions{})
	if err != nil {
		return err
	}
	request := yir.GenerationRequest{
		Model:      "openai/gpt-image-2",
		Input:      yir.GenerationInput{Type: "text", Prompt: "A quiet observatory"},
		Parameters: map[string]any{"resolution": "1K", "aspect_ratio": "1:1", "n": 1},
	}
	job, err := client.SubmitImage(ctx, yir.SubmitRequest{GenerationRequest: request}, savedKey)
	if err != nil {
		return err
	}
	fmt.Println(job.ID)
	final, err := client.WaitJob(ctx, job.ID, yir.WaitOptions{})
	var failed *yir.JobError
	if err != nil && !errors.As(err, &failed) {
		return err
	}
	fmt.Println(final.Status)
	if final.Billing != nil && final.Billing.Status == "settled" {
		fmt.Println(final.Billing.TotalChargedByYir)
	}
	if final.Status == "succeeded" && final.Result != nil && final.Result.Availability == "available" {
		fmt.Println(len(final.Result.Files))
	}
	return err
}
```

在生产环境中，提交前保存请求与幂等键，收到 Job ID 后立即保存。等待超时后用原 ID 恢复查询。若提交结果未知且没有 ID，才用原请求和原键重试。提交前可调用 `QuoteImage` 查看 `ExpectedAmount`（如有）。

结果可用时及时将 `final.Result.Files` 中的文件存到自己的存储，不要记录签名链接。账单可能稍后才结清，包括失败或取消的 Job。用 `GetJob` 检查 `Billing.Status`，仅在 `settled` 后按 Job ID 入账一次。

## 升级

**从 0.16.0 升级到 0.17.0。** 用字段名初始化公开结构体，例如 `ReferenceCountRange{Minimum: 1, Maximum: 3}`。部分目录、错误和账户类型新增了字段，按位置初始化可能无法编译。空字符串 `Input.Prompt` 在报价和提交时会自动省略。若缓存键或签名依赖请求字节，请按实际发送的 JSON 计算。

**参考视频。** 仅在模型的 `input_constraints.reference.prompt_optional` 为 `true` 且所选渠道支持时，才将 `Input.Prompt` 留空。单条报价与提交检查请求结构，批量报价由网关逐项校验。显式调用 `ValidateGenerationWithCatalog` 才会按目录检查。文本视频仍需提示词。0.16.0 的单条报价、提交方法和旧 OpenAPI 校验器仍要求 `reference` 请求提供文字，升级前请保留简短操作说明。

各版本的发布说明与迁移步骤见[变更记录](CHANGELOG.md)。

升级到 0.16.0 时，先判断 `AccountStandardV1Result.Availability` 是否为 `nil`，再解引用并与 `"available"` 或 `"expired"` 比较。将 `Extra["end_user"]` 移到 `SubmitRequest.EndUser`，报价时移除这个扩展字段。

## 报价与提交

可直接调用 `SubmitImage(ctx, request)` 或 `SubmitVideo(ctx, request)`，SDK 每次调用生成随机幂等键。最后一个参数可传入一个非空且不含换行的显式键。内置传输对网络故障与 HTTP 502/503/504 最多重试 3 次，复用同一幂等键与请求体。若提交在某次结果不明的尝试（网络错误、响应中途断开或 502/503/504）之后仍失败，返回的错误含 `*SubmissionUncertainError`（用 `errors.As` 取得），即使最后一次是 429、402 等拒绝；它有意不向下 Unwrap，`errors.As(err, &apiErr)` 匹配不到那次拒绝（需要时读 `Err` 字段）。把 `*APIError` 判为“未受理”之前先检查它：先前的尝试可能已创建并计费 Job，应以其 `IdempotencyKey` 重新提交完整原请求，不能当作未受理。再次调用或跨进程恢复须复用已保存的键和完整请求。服务端同一 Job 内的故障转移不依赖客户端传键。

构造含 `Model`、`Input` 和明确 `Parameters` 的 `GenerationRequest`，使用 `QuoteImage` 或 `QuoteVideo`。要求 `Supply.Available`。展示和做预算时看 `ExpectedAmount`：按当前首选渠道估算的这个 Job 大概要花多少，已含已知的输入费用。没有可靠估价时它不存在；`Primary`（目录参考价或只含输出的估价）、`Official` 和 `PriceDifferencePercent` 用于价格展示与对比。报价里的任何金额都不是上限。审批新工作前检查过期时间。

已有批准的上限时，在报价前设置 `GenerationRequest.MaxCost`，提交时沿用同一份请求。`Quote.Fallback` 预估首次尝试失败且未扣费时能否切换渠道。可查看 `Enabled`、`Available`、`Reason` 和可选的美元金额 `MinimumBudget`。字段缺失表示未知。报价不冻结余额，也不会提高预算。原有的 `SubmitRequest.MaxCost` 仍可用，两处都填时字符串须一致。

批量报价时，请检查每一项的 `ParameterNotices`。如果 `max_cost` 格式有误，或与旧版 `billing_mode: "actual"` 同时传入，网关会在报价时忽略上限。请先修正请求，再按预算判断备用渠道是否可用。

应用审批花费后，持久化完整的 `SubmitRequest` 和稳定幂等键；同时保存路由、引用和 `WebhookURL`。`MaxCost` 可选，默认建议不传：它用来防止费用失控，不是锁价（见下方警告）。之后才调用 `SubmitImage(ctx, savedRequest, savedKey)` 或 `SubmitVideo`。报价不授权或触发生成。重试不得生成新键；传输结果未知时使用原请求与键恢复，不得悄悄用新报价或预算替换请求。

提交失败时，`SubmissionNotAccepted(err)` 判断这个错误是否足以证明没有创建 Job、幂等键也没有被占用：SDK 在发送前拒绝的请求，或带 Yir 错误码的 4xx 拒绝（408、`YIR_IDEMPOTENCY_CONFLICT` 与 `YIR_JOB_NOT_FOUND` 除外）。只有这时才能放心释放自己的预留或给用户退款。其余错误（`*SubmissionUncertainError`、网络错误、5xx）都可能已经创建了 Job：用同一请求和同一个键重新提交。这个判断只针对当次调用：如果同一个键此前有过结果不明的调用，那次调用可能已经创建了 Job，之后的拒绝不能排除这一点。

**音乐、音效和语音。** 使用 `QuoteAudio` 和 `SubmitAudio`（`/v1/audio`），或在 `QuoteBatch` 里指定对应操作。旧方法 `QuoteMusic` / `SubmitMusic` 仍走 `/v1/music`。`ValidateGenerationWithCatalog` 可按目录检查模型限制。请按每个结果文件的 `ResultFile.MediaType` 判断格式，实测时长见 `ResultFile.DurationMS`。音频报价不会返回 `resolution` 和 `aspect_ratio`。

- **音乐**（`generate_music`）。用 `Input.Prompt` 描述风格。按模型支持的选项，提交自己的 `Input.Lyrics`、设置 `lyrics_optimizer: true` 自动写词，或设置 `instrumental: true` 生成纯音乐。三选一。部分渠道会为自动写词收费，请查看报价。ElevenLabs Music v2 / v2.5 只支持后两种，`duration` 可选 30、60、120、180、240 或 300 秒，默认 60 秒。
- **Suno v6 / v6.1 翻唱**。将 `Input.Type` 设为 `reference`，提供一段最长 8 分钟的 `reference_audio`（HTTPS URL 或文件 ID），用提示词描述新风格，沿用上面的歌词规则。提供自写歌词或翻唱源时可设 `title`（1 至 80 个字符）。在支持的渠道上，可用 `style_weight` 和 `audio_weight` 调整风格和音频特征的影响，取值为 0–1，最多两位小数。两种模式均返回两首歌（`n` 为 2），翻唱与基础生成同价。Yir 通过第三方渠道非官方接入 Suno。
- **音效**（`generate_sound_effect`）。用提示词描述声音，省略歌词。ElevenLabs Sound Effects v2 的 `duration` 为 0.5 至 22 秒，v3 为 0.5 至 30 秒，默认 5 秒，最多三位小数。用 `loop` 控制循环，用 `prompt_influence`（0 至 1）控制描述的影响程度。
- **文字转语音**（`generate_speech`）。`Input.Prompt` 是朗读原文。MiniMax Speech 2.8 HD 最多 10,000 个字符，ElevenLabs v3 / v4 / v4 Turbo 和 HeyGen Voice 1 / Voice 1 Turbo 最多 5,000 个字符。按字符计费，包含空格、标点和音频标签。只接受 `n`（1）和可选的 `voice`，省略音色 ID 时使用模型默认音色。音色不影响价格。
- **HeyGen 录音朗读**。将 `Input.Type` 设为 `reference`，每次附一段有权使用的单人录音 `reference_audio`，省略 `voice`。返回 WAV。0.17.0 已支持显式校验。0.16.0 可直接调用 `QuoteAudio` / `SubmitAudio`，即使客户端加载了目录也可以。该版本显式校验 `generate_speech` 会拒绝录音输入。

下面两个示例使用已批准的美元上限 `approvedCap`。若主渠道没有估价，示例会停止提交，请先选择有估价的渠道。每个任务使用独立的 `savedKey`。提交前请保存请求和键，提交结果未知时用原请求和原键恢复，无需重新报价。

```go
func SubmitMusicExample(ctx context.Context, client *yir.Client, savedKey, approvedCap string) (yir.Job, error) {
	request := yir.GenerationRequest{
		Model: "minimax/music-2.6",
		Input: yir.GenerationInput{Type: "text", Prompt: "A warm acoustic folk ballad",
			Lyrics: "[Verse]\nWalking down a dusty road"},
		MaxCost: &approvedCap,
	}
	quote, err := client.QuoteAudio(ctx, request)
	if err != nil {
		return yir.Job{}, err
	}
	if !quote.Supply.Available {
		return yir.Job{}, errors.New("no supply for this request")
	}
	if quote.Primary.Amount == nil {
		return yir.Job{}, errors.New("no estimate for the approved cap")
	}
	return client.SubmitAudio(ctx, yir.SubmitRequest{GenerationRequest: request}, savedKey)
}
```

3D 使用 `Quote3D` 和 `Submit3D`（`/v1/3d` 端点），流程相同；也可在 `QuoteBatch` 中传 `generate_3d` 项。`Input.Type` 为 `text`（填 `Prompt`）、`image`（恰好一张 `reference_image`，`Prompt` 留空）或 `multiview`（一张 `front_view` 加至少一张 `left_view`、`back_view` 或 `right_view`，每个角色至多一张，`Prompt` 留空；只限合同列出 multiview 输入方式的模型）。`Parameters` 可省略：`texture`（`none`、`standard`、`hd`）、`pbr`（需要带贴图，`texture: "none"` 同时 `pbr: true` 会被拒绝）、`face_limit`、`topology`（`triangle`、`quad`）与 `n`（固定为 1）；每个模型只接受其合同声明的取值，省略即模型默认。`ValidateGenerationWithCatalog("generate_3d", request, catalog)` 按模型合同检查输入方式、参考图与取值。Job 交付一个 glb 文件（`model/gltf-binary`），实测三角面数见 `ResultFile.Faces`；超规格结果（未要求的贴图或 PBR）照常交付，并给出参数通知。Demo 模式没有 3D 样例：`Submit3D` 不发送请求，直接返回 `ErrDemoOperationUnsupported`。

**严格的 OpenAPI 校验。** 3D 单图、多视角和图片 `upscale` 的 `Input.Prompt` 应留空。0.17.0 会省略该字段。0.16.0 会发送 `"prompt": ""`，Gateway 可以接收。仍使用 0.16.0 时，在严格的中间件校验前移除这三类输入的空 `prompt`。

```go
func Submit3DExample(ctx context.Context, client *yir.Client, savedKey, approvedCap, sourceURL string) (yir.Job, error) {
	request := yir.GenerationRequest{
		Model: "tripo/tripo-p2",
		Input: yir.GenerationInput{Type: "image", References: []yir.Reference{
			{Role: "reference_image", URL: sourceURL},
		}},
		Parameters: map[string]any{"texture": "standard", "pbr": false},
		MaxCost:    &approvedCap,
	}
	quote, err := client.Quote3D(ctx, request)
	if err != nil {
		return yir.Job{}, err
	}
	if !quote.Supply.Available {
		return yir.Job{}, errors.New("no supply for this request")
	}
	if quote.Primary.Amount == nil {
		return yir.Job{}, errors.New("no estimate for the approved cap")
	}
	return client.Submit3D(ctx, yir.SubmitRequest{GenerationRequest: request}, savedKey)
}
```

见[编译检查示例](../../client_example_test.go)和[集成指南](examples.md)。示例将客户授权及持久化留给应用实现。

计费：不冻结余额。渠道计费的尝试按实际用量对应的渠道公开价应用账户折扣后结算，包括失败的尝试和切换渠道前的尝试。渠道未计费的尝试不收费，Yir 承担自身的交付失败和结果超时费用。`MaxCost` 封顶整个 Job 的总费用，并跳过估价超过它的路线。报价的主价格是估价，不是上限。报价后价格可能变化：较便宜的渠道可能下线或冷却，路由默认值可能改变可用渠道，目录价格也可能调整。把 `MaxCost` 当作在报价之上留有余量的失控兜底，而不是锁价；上限设得等于报价时，可能开始以 `YIR_BUDGET_EXCEEDED` 失败（提交时返回 422 并给出当前最低估价，或出现在 Job 上）。收到该错误时先重新报价，由应用决定是否在新请求中调高上限，不要自动调高。

新请求默认按渠道实际账单结算，无需选择计费模式。缺少可靠估价的渠道仍可能可用，但不能接受 `max_cost`；需要上限时请选择能够估价的渠道。未知价格不等于免费。

原生接口请用 `resolution` 传档位，用 `aspect_ratio` 传画幅。严格校验这两个标签时忽略大小写。例如 Qwen 的 `size=699x725` 可搭配 `resolution=1k` 和 `aspect_ratio=auto`，但与 `resolution=2K` 或 `aspect_ratio=1:1` 冲突。

需要精确像素时，先查看实时模型目录的 `size` 参数。选择 `Values` 中的尺寸，或让宽高落在 `PixelSize.MinSide` 和 `PixelSize.MaxSide` 之间。Qwen Image 3.0 Pro 可用 `request.Parameters = map[string]any{"size": "900x1000"}`。单张已上传且就绪的 `reference_image` 可用 `file_id` 引用，并传 `map[string]any{"aspect_ratio": "auto"}` 在所选档位（默认 1K）内适配原图。先检查报价的 `quote.Parameters["size"]`，再提交相同请求。

## 任务、文件与 Webhook

保存 Job ID。`GetJobStatus` 查询轻量摘要，`GetJob` 查询完整 Job。`WaitJob` 在终态时读取完整 Job。若摘要和详情的终态不一致，返回 `ErrJobStateInconsistent`。

- `WaitOptions.StatusWait` 默认 20 秒，负值关闭长轮询。`GetJobStatusWithWait` 每次最多等待 30 秒，等待时间还受 HTTP 客户端和 context 的截止时间限制。若 Gateway 立即返回，`PollDelay` 在前 30 秒间隔 5 秒，之后为 10 秒，约 90 秒后为 20 秒。用 `WaitOptions.PollInterval` 设置固定间隔。
- 状态查询遇到 `429 YIR_RATE_LIMITED` 时，按 `APIError.RetryAfter` 等待，默认 1 秒，上限 1 分钟，连续最多 5 次。临时网络故障和 HTTP 502、503、504 可触发状态或详情重读，直到 context 结束。请给 context 设置截止时间。
- 本地超时或中止会返回零值 `Job{}`。它不会取消远端任务，也不代表退款。用原 ID 恢复查询。Job 失败或取消时，`WaitJob` 同时返回完整 Job 和 `*JobError`。请按稳定错误码处理 `*APIError`。

`PollJob(ctx, id, wait)` 是给自行调度轮询的应用（持久化工作流或任务执行器）用的单步查询：查一次状态，终态时再读完整 `Job`，一致性检查相同。它自身不循环、不退避、不等限流（传输层对网络故障与 502/503/504 的有限重试仍然生效），失败或已取消的 Job 也不作为错误返回；仍在进行的 Job 只带 `ID`、`Status`、`Error` 和 `Cancellation`。

`CancelJob` 显式申请取消并返回 Job 的最新状态；对已经成功或失败的 Job，它返回这个已结束的 Job，而不是 Gateway 的 409 `YIR_JOB_NOT_CANCELLABLE`。应检查取消状态和终态账单，不假定立即成功或零费用。`Billing.TotalChargedMicros()` 以整数（百万分之一美元）返回总额。每个任务的 `Billing.TotalChargedByYir` 只结算一次，包括错误路径；`ComputeCharges`、`GatewayFee` 和 `OfficialComparison` 说明该总额的构成。`APIError.Code` 应与 `ErrCode*` 常量比较，而非字符串字面量。`APIError.RequestID` 是失败 HTTP 请求的 `request_id`，联系 Yir 支持时请一并提供。

`Job`、`JobStatusResponse`、`Quote`、`File` 和 `ModelDetail` 保留解码时的原始 JSON：`RawJSON()` 返回它，因此比 SDK 更新的字段（包括新的账单明细等嵌套字段）可以在 SDK 发版前用 `json.Unmarshal` 读取。代码中直接构造的值返回 `nil`；经过 `json.Marshal` 再解码的值返回重新编码后的内容。

媒体引用二选一：`FileID`（ready 的文件）或 `URL`（公开 HTTPS 地址，Yir 在提交时导入，最大 100 MiB，拒绝 data URL）。更大或不可公开访问的媒体使用文件上传。`CompleteFile` 可能返回 `processing`，`UploadFile` 默认最多等待五分钟到 `ready`。可用 `WaitForFileReady` 继续等待已保存的文件 ID；本地等待超时不会取消服务端分析。

`CreateFiles(ctx, request, key)` 创建上传计划；`UploadFile(ctx, plan, source)` 从 `io.ReaderAt` 上传并完成文件；`CreateAndUploadFile(ctx, metadata, source, key)` 合并步骤。保留稳定上传键及文件 ID。`GetFile` 查询状态，`CompleteFile` 完成手动上传。生成引用使用 ready 文件的 `FileID` 和适当角色，支持单段与分段上传计划。ready 的视频与音频文件带 `DurationSeconds`，即实测时长（向上取整到毫秒）。以 `FileID` 引用时，报价按该实测值计算参考视频等输入媒体费用；URL 引用在报价时没有实测时长，报价不给完整价格。若不想先上传、又要为 URL 参考视频或音频报价（Seedance 2.0、2.0 Fast、2.0 Mini、2.5，MiniMax H3、H3 Max），给 `Reference.DurationSeconds` 填上时长：报价按该值计算输入媒体费用，并返回 `Quote.InputDurationSource` 为 `"declared"`。提交时忽略该值，Job 按导入后的实测时长准入和扣费，文件实际更长时费用会高于报价。

`GetFileContentURL(ctx, id)` 返回 ready 文件的短时签名 URL。SDK 从 307 响应的 `Location` 头读取该 URL，从不跟随跳转，因此 API Key 不会发给存储端。请求该 URL 时不要带 Gateway 凭据；过期后重新获取。只接受绝对 `https` URL，其余情况返回 `file_content_response_invalid`，错误中不含该 URL。文件不存在返回 `*APIError` 404 `YIR_FILE_NOT_FOUND`；尚未 ready 返回 409 `YIR_FILE_NOT_READY`（用 `WaitForFileReady` 等待后重试）；已过期返回 410 `YIR_FILE_EXPIRED`（需重新上传）。

`POST /v1/files` 重放已失败的上传时返回不可重试的 `400 YIR_INVALID_REQUEST`，需使用新的幂等键创建上传；已过期文件返回 `410 YIR_FILE_EXPIRED`，同样需新建上传及幂等键。瞬时错误（`retryable: true`）继续沿用原键，不要在规划进行中换键。

使用 `SubmitRequest.WebhookURL` 设置回调。`VerifyWebhookSignature` 接受 `Secret`、`ID`、`Timestamp`、`Signature` 和 `RawBody`。使用账户 Webhook secret，不是 API Key；传入 JSON 解析前的原始字节，并将回调签名元数据映射到这些字段。默认时钟容差为 300 秒。检查返回 error 和 `Valid`；按 Webhook ID 持久化去重，即使轮询同时观察到终态仍只结算一次。`ConstructWebhookEvent` 校验同样的字段，返回 Webhook ID 与终态 `Job`，失败时返回带稳定 `Reason` 的 `*WebhookVerificationError`。`Reason` 为 `unsupported_event` 表示签名有效，但请求体不是本 SDK 能识别的终态 Job（例如比 SDK 更新的事件类型）：返回 2xx 确认收到，记录日志，并按其 `ID` 去重。其他原因返回 4xx。无法在 `WaitJob` 中阻塞的持久化工作流可把 Webhook 当作唤醒信号，再用 `GetJob` 回读，并保留 `PollDelay` 轮询兜底。

## Demo 模式

Demo 模式用于免费联调参数校验、轮询和结果处理（仍需 API Key 和网络）：把 `ClientOptions.Demo` 设为 `&yir.DemoOptions{}`（Go SDK 不读环境变量，请自行映射开关）。提交照常做本地校验，再调用对应的报价接口（不扣费），参数仍由网关校验，但请求不会真正提交。提交返回一个 ID 以 `demo_` 开头的 demo Job，带报价返回的模型和参数回显。报价、文件、余额和模型接口照常访问网关，因此仍需要 API Key。

Demo Job 不保存状态：ID 里编码了创建时间、类型、画幅、`n`、时长、分辨率和场景，所以 `GetJob`、`GetJobStatusWithWait`（挂起到下一次状态变化）和 `WaitJob` 在任何进程里得到同样结果，不发网络请求，并与 TypeScript SDK 一致。所有 `Client` 都在本地解答 `demo_` ID，关闭 demo 模式后也一样；用 `IsDemoJobID(id)` 区分。图片排队 2 秒、8 秒后成功，视频 25 秒，音频 12 秒。结果指向 `DemoAssetBaseURL`（`https://public.yir.ai/demo/v1/`）下带 DEMO 徽标的固定文件，按类型和最接近的画幅（视频再按 5 或 10 秒）选取；`Width`、`Height`、`DurationMS` 是实际文件的值，请求的值保留在 `Parameters` 中。扣费恒为 `"0"`。

`DemoOptions.Scenario` 或提示词中的 `[demo:<scenario>]` 标记（标记优先）决定结果：`DemoScenarioOK`（默认）；`DemoScenarioSlow`，排队 6 分钟、8 分钟后成功；`DemoScenarioFail`，以 `YIR_EXECUTION_FAILED` 失败且不扣费；`DemoScenarioReject`，报价后提交返回 `*APIError` 422 `YIR_INPUT_REJECTED`（包在 `*SubmissionError` 里）；`DemoScenarioCancel`，以 `cancelled` 结束。对未结束的 demo Job 调用 `CancelJob` 会返回 `ErrDemoCancelUnsupported`（`demo_cancel_unsupported`），不改变任务状态；用 `cancel` 场景联调取消终态。对已结束的任务仍返回原终态。

提交返回报价的完整 `Parameters` 回显；之后按 ID 读取 demo Job 只保留 `n`、`aspect_ratio`、`resolution`、`duration` 四项（轻量 ID 格式仅编码这四项）。Demo 模式不覆盖：主动取消、提交的幂等重放、余额/消费上限/`MaxCost` 准入错误、Webhook 投递、部分或过期结果、fallback 计费。

Demo 仅校验参数，不验证真实执行资格：即使 Quote 的 `supply.available` 为 `false`，仍可按所选场景模拟任务。它不是离线 mock 或真实生成沙箱。相同幂等键重复提交会产生不同 demo Job。Demo ID 包含模型名，可能超过真实 Job ID 的 64 字符限制；存储时请按不透明字符串处理，不截断。

## 价格与合同

`GetModel(ctx, "creator/model")` 读取 Market `ModelDetail`：`Specifications` 及各渠道展示价格 `Channels`（未公布价格时 `AmountMicros` 为 `nil`），以及可选的 `ChannelParameters`。须传规范 ID，别名不能作为资源路径；非法 ID 在本地返回 `model_request_invalid`。SDK 忽略未知字段，并接受比 SDK 更新的操作、输入方式、币种、可用性取值和规则行为；但 ID 不一致或必填值缺失、为空时返回 `model_response_invalid`。模型不存在返回 `*APIError` 404 `YIR_MODEL_NOT_FOUND`。Market 价格仅供展示，提交前仍需报价。`GetModelContract` 仍用于读取带版本的参数合同（`view=contract`）。

即使设置了 `ClientOptions.ModelContracts`，提交和报价客户端也只检查请求的基本结构，具体模型参数由 Gateway 校验。需要按目录严格检查表单时，先用 `GetModelContracts` 更新目录，再显式调用 `ValidateGenerationWithCatalog`。

## 验证

在 `go/` 运行 `go test -p 2 ./...`，隔离验证时设置 `GOWORK=off` 和 `GOMAXPROCS=2`。无 `Output` 指令的示例仅编译、不执行。可选外部价格夹具缺失时跳过相关测试，不需要安装 Node。

结果完成与费用结清独立：`billing.status` 为 `pending` 时，当前金额仍可增加；为 `settled` 后才按 Job ID 完成一次费用对账。结果立即通知，延迟账单结清后另发 `job.billing_settled`；事件按事件 ID 去重，结果履约与费用入账分别按 Job ID 去重。也可继续查询 Job。旧服务缺少状态或未知状态时，不应依据 0 元推断结清。新请求省略 `billing_mode`；历史请求重试保留原始请求体与幂等键，包括原有字段。
