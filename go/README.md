# Yir Go SDK

> Beta (0.x). Incompatible changes ship only in minor releases, with migration notes in the [changelog](https://github.com/yir-ai/sdk/blob/main/go/CHANGELOG.md). A catalog refresh usually covers new models that use existing request shapes. New input modes, fields or local validation rules may require a newer SDK.

English | [简体中文](docs/zh-CN/README.md) · [Repository](https://github.com/yir-ai/sdk) · [Examples](examples/README.md)

Server-side client for image, video, audio and 3D generation. Requires Go 1.25+. Module: `github.com/yir-ai/sdk/go`. [MIT](LICENSE).

`parameters.n` is the output count for **one API request (one Job)**. Its allowed values describe that request, not your application’s batch size. For example, a model that only accepts `n=1` can still generate four images through four separate Jobs. Keep application batch controls separate from the model’s `n` parameter; each Job has its own quote, idempotency key, status, and billing.

## Install

Run in your application's Go module:

```sh
go get github.com/yir-ai/sdk/go@latest
```

Module tags use `go/vX.Y.Z`, for example `go/v0.17.0` for 0.17.0. The module includes its test vectors and works without Node or the repository’s `spec/` directory.

Keep the key on your server. The default base URL is `https://gateway.yir.ai`; configure `ClientOptions.BaseURL` and `ClientOptions.HTTPClient` if needed. The default HTTP timeout is 30 seconds, and redirects are rejected. `ClientOptions.ReferralCode` is deprecated: Yir ignores the `Yir-Referral` header.

## Quick start

Set `YIR_API_KEY` on the server. Save the following code as a Go file. Call `Generate` with a context deadline and a unique, persisted key for each application task. The example spends from your balance. For a free integration check, use [Demo mode](#demo-mode).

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

In production, save the request and key before submitting, then store the Job ID immediately. After a local timeout, resume by ID. Retry the original request with its saved key if acceptance is uncertain and you have no ID. To estimate cost first, call `QuoteImage` and read `ExpectedAmount` when present.

Copy available files from `final.Result.Files` to your own storage promptly. Keep signed links out of logs. Billing can settle later, including on failed or cancelled Jobs. Check `Billing.Status` with `GetJob` and record the charge once per Job ID after settlement.

## Upgrading

**Upgrading from 0.16.0 to 0.17.0.** Use named fields such as `ReferenceCountRange{Minimum: 1, Maximum: 3}`. Some catalog, error and account types gained fields, so positional struct literals may fail to compile. Quotes and submissions omit `Input.Prompt` when it is the empty string. If cache keys or signatures depend on request bytes, compute them from the JSON you send.

**Reference video.** Leave `Input.Prompt` empty only when the model declares `input_constraints.reference.prompt_optional` and the selected channel supports it. Individual quotes and submissions check request structure. The Gateway validates batch items separately. Use `ValidateGenerationWithCatalog` to check the model locally. Text-only video still requires a prompt. The methods for individual quotes and submissions in 0.16.0 require text for `reference` input, as do validators generated from the old OpenAPI schema. Keep a short instruction until you have updated both.

Release notes and migration steps for every version are in the [changelog](CHANGELOG.md).

When upgrading to 0.16.0, check `AccountStandardV1Result.Availability` for nil and compare its dereferenced value with `"available"` or `"expired"`. Move `Extra["end_user"]` to `SubmitRequest.EndUser` and omit it from quotes.

## Quote and submit

`SubmitImage(ctx, request)` and `SubmitVideo(ctx, request)` generate a random idempotency key per call. You may pass one explicit, non-empty key with no CR/LF as the final argument. The built-in transport retries network failures and HTTP 502/503/504 up to three times (0.5s, 1s, 2s backoff), preserving the exact encoded body and idempotency key. Reads use the same policy. Retries share the request timeout and respect cancellation; Retry-After up to 60s is honored, and longer values are returned without retry. Other writes and terminal failed Jobs are never automatically resubmitted. If a submit still fails after an attempt with an unknown outcome (network error, cut-off response or 502/503/504), the error contains `*SubmissionUncertainError` (find it with `errors.As`) even when the last attempt was a 429, 402 or other rejection; it deliberately does not unwrap, so `errors.As(err, &apiErr)` does not match that rejection (read `Err` to inspect it). Check for it before mapping an `*APIError` to "not accepted": the earlier attempt may have created a billed Job, so resubmit the exact request with its `IdempotencyKey` instead of treating it as not accepted. Recovery across calls or process restarts requires a saved key and exact request. Server fallback within an accepted Job is independent of the client key.

Build a `GenerationRequest` with `Model`, `Input` and explicit `Parameters`; use `QuoteImage` or `QuoteVideo`. Require `Supply.Available`. `ExpectedAmount` is the number to show and budget with: what the Job will probably cost on the current first channel, including known input charges. It is absent when there is no reliable estimate; `Primary` (a catalog reference price or an output-only estimate), `Official` and `PriceDifferencePercent` are for price display and comparison. No quote amount is a ceiling. Check expiry before approving new work.

When you have an approved cap, set `GenerationRequest.MaxCost` before quoting and reuse the same request on submit. `Quote.Fallback` previews whether a second channel could take over after an unbilled failure. Check `Enabled`, `Available`, `Reason` and the optional `MinimumBudget` in USD. A missing preview means unknown. This check reserves no funds and does not raise your cap. The existing `SubmitRequest.MaxCost` still works. If you set both fields, use the same string.

Check `ParameterNotices` for each batch item. The Gateway ignores an invalid `max_cost` or one paired with legacy `billing_mode: "actual"` when quoting. Correct the request before relying on the fallback estimate.

After your application approves the spend, persist the exact `SubmitRequest` and a stable idempotency key. Include routing, references and any `WebhookURL`. `MaxCost` is optional and best left out by default: it guards against runaway charges and is not a price lock (see the warning below). Only then call `SubmitImage(ctx, savedRequest, savedKey)` or `SubmitVideo`. A quote does not authorize or trigger generation. Do not generate a new key on retry; an unknown transport outcome must recover with the original request and key. Never silently replace that request with a new quote or budget.

When a submit fails, `SubmissionNotAccepted(err)` reports whether the error proves that no Job was created and the key is still unused: a request the SDK refused before sending, or a 4xx rejection carrying a Yir error code other than `YIR_IDEMPOTENCY_CONFLICT` and `YIR_JOB_NOT_FOUND` (408 excluded). Only then is it safe to release your own reservation or refund your user. For every other error (`*SubmissionUncertainError`, network errors, 5xx) a Job may exist: resubmit the same request with the same key. The answer covers that call only: if an earlier call with the same key ended with an unknown outcome, that call may have created a Job, and a later rejection does not rule it out.

**Music, sound effects and speech.** Use `QuoteAudio` and `SubmitAudio` (`/v1/audio`) or specify the operation in `QuoteBatch`. The legacy `QuoteMusic` / `SubmitMusic` methods still use `/v1/music`. Use `ValidateGenerationWithCatalog` with a catalog to check model limits. Read each file's `ResultFile.MediaType` for its format and `ResultFile.DurationMS` for its measured length. Audio quotes omit `resolution` and `aspect_ratio`.

- **Music** (`generate_music`). Describe the style in `Input.Prompt`. Choose one option the model supports. Send your own `Input.Lyrics`, set `lyrics_optimizer: true` for generated lyrics or set `instrumental: true` for an instrumental track. Check the quote for any extra cost for generated lyrics. ElevenLabs Music v2 and v2.5 support only the last two options. Their `duration` can be 30, 60, 120, 180, 240 or 300 seconds and defaults to 60.
- **Suno v6 and v6.1 covers.** Set `Input.Type` to `reference`, supply one `reference_audio` (HTTPS URL or file ID, up to 8 minutes) and describe the new style in the prompt. The same lyrics rules apply. Set `title` (1–80 characters) only with custom lyrics or a cover source. On supported channels, set `style_weight` and `audio_weight` from 0 to 1 with up to two decimal places. Both modes return two tracks (`n` is 2) at the same price. Yir accesses Suno unofficially through third-party channels.
- **Sound effects** (`generate_sound_effect`). Describe the sound in the prompt and omit lyrics. ElevenLabs Sound Effects accepts a `duration` of 0.5–22 seconds for v2 or 0.5–30 for v3, with up to three decimal places. The default is 5 seconds. Use `loop` for seamless looping and `prompt_influence` (0–1) to control adherence.
- **Speech** (`generate_speech`). Put the exact text in `Input.Prompt`. MiniMax Speech 2.8 HD accepts up to 10,000 characters. ElevenLabs v3, v4 and v4 Turbo and HeyGen Voice 1 and Voice 1 Turbo accept up to 5,000. Billing counts spaces, punctuation and audio tags. The only parameters are `n` (1) and an optional `voice` ID. Omit it for the model default. Voice selection does not affect the price.
- **HeyGen speech from a recording.** Set `Input.Type` to `reference`. Send one `reference_audio` recording of a single speaker you have permission to use with every request. Omit `voice`. The output is WAV. Version 0.17.0 supports explicit validation. In 0.16.0, call `QuoteAudio` / `SubmitAudio` directly, even on a client with a catalog. Explicit `generate_speech` validation in that version rejects the recording.

The next two examples use an approved USD cap (`approvedCap`) and a separate `savedKey` for each Job. If the primary estimate is unavailable, stop and select a channel that can quote a price. Save the request and key before submitting. If acceptance is uncertain, recover with that exact request and key without quoting again.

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

For 3D, use `Quote3D` and `Submit3D` (the `/v1/3d` endpoints) with the same lifecycle, or a `generate_3d` item in `QuoteBatch`. `Input.Type` is `text` (with `Prompt`), `image` (exactly one `reference_image`, empty `Prompt`) or `multiview` (one `front_view` plus at least one of `left_view`, `back_view` and `right_view`, each at most once, empty `Prompt`; only models whose contract lists the multiview input mode). `Parameters` are optional: `texture` (`none`, `standard`, `hd`), `pbr` (needs a texture; `texture: "none"` with `pbr: true` is rejected), `face_limit`, `topology` (`triangle`, `quad`) and `n` (always 1); each model accepts only the values its contract declares, and omitted ones take the model default. `ValidateGenerationWithCatalog("generate_3d", request, catalog)` checks the input mode, references and values against the model contract. The Job delivers one glb file (`model/gltf-binary`) with its measured triangle count in `ResultFile.Faces`; an over-delivered result (textures or PBR maps you did not ask for) is still delivered with a parameter notice. Demo mode has no 3D sample: `Submit3D` returns `ErrDemoOperationUnsupported` without sending.

**Strict OpenAPI validation.** Leave `Input.Prompt` empty for single-image 3D, multiview 3D and image `upscale` requests. Version 0.17.0 omits the field. Version 0.16.0 sends `"prompt": ""`, which the Gateway accepts. If you still use 0.16.0, remove the empty `prompt` before strict middleware validates these three inputs.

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

See [the compile-checked example](client_example_test.go) and its [integration guide](examples/README.md). The example leaves customer authorization and durable storage to the application.

**Warning: a tight `MaxCost` can interrupt delivery during failover.** Even after a Job is accepted, a failed channel may need to be replaced by a more expensive one. If its estimate exceeds the remaining budget after earlier billed attempts, Yir skips it; if no eligible fallback fits, the Job fails with `YIR_BUDGET_EXCEEDED` and may deliver no result. When delivery continuity is more important than a per-Job spending cap, omit this optional field; otherwise leave room for more expensive fallback channels and earlier attempts' charges. Omitting it removes the per-Job cap, so actual charges can exceed the quote; account balance and other limits still apply.

Billing: the balance is not frozen. Yir applies your account discount to the channel's published rate for actual usage on each billed attempt. This includes failed attempts and attempts before a fallback. Unbilled attempts cost nothing. Yir covers its own delivery failures and outcome timeouts. `MaxCost` caps the Job's total charge and skips routes whose estimate exceeds it. The quote's primary price is an estimate, not a ceiling. Prices can change after you quote: a cheaper channel can go offline or cool down, a routing default can change which channels are eligible, or a catalog price can change. Use `MaxCost` as a guard against runaway charges with headroom over the quote, not as a price lock; a cap set to the quote can start failing with `YIR_BUDGET_EXCEEDED` (422 at submit, naming the lowest current estimate, or on the Job). On that error, quote again and let your application decide whether to raise the cap on a new request; do not raise it automatically.

New requests use actual channel bills by default; no billing mode selection is needed. A channel without a reliable estimate may still be available, but cannot accept `max_cost`; choose a channel with an estimate when you need a cap. An unknown price never means free.

For exact image dimensions, check the current model's `size` parameter. Use one of its `Values` or a width and height within `PixelSize.MinSide` and `PixelSize.MaxSide`. For Qwen Image 3.0 Pro, set `request.Parameters = map[string]any{"size": "900x1000"}`. For a single uploaded `reference_image` with a ready `file_id`, use `map[string]any{"aspect_ratio": "auto"}` instead to fit the input to the selected tier (default 1K). Check `quote.Parameters["size"]` before submitting the same request.

In native requests, pass a tier in `resolution` and a ratio in `aspect_ratio`. Strict catalog validation matches these labels case-insensitively. For the Qwen example above, `"resolution": "1k"` or `"aspect_ratio": "auto"` agrees with `900x1000`, but `"resolution": "2K"` or `"aspect_ratio": "1:1"` conflicts with it.

## Jobs, files and Webhooks

Save the Job ID. `GetJobStatus` reads a lightweight summary and `GetJob` reads the full Job. `WaitJob` fetches the full Job at a terminal state. If the summary and detail disagree on the terminal state, it returns `ErrJobStateInconsistent`.

- `WaitOptions.StatusWait` defaults to 20 seconds. A negative value disables long polling. `GetJobStatusWithWait` can hold a status query for up to 30 seconds, subject to the HTTP client timeout and context deadline. If the Gateway answers immediately, `PollDelay` backs off from 5 seconds for the first 30 seconds to 10 seconds, then 20 seconds after about 90 seconds. Use `WaitOptions.PollInterval` for a fixed interval.
- On `429 YIR_RATE_LIMITED` from a status query, the SDK waits per `APIError.RetryAfter` (default 1 second, capped at 1 minute) up to five consecutive times. Temporary network failures and HTTP 502, 503 or 504 can trigger retries of status and detail reads until the context ends. Set a context deadline.
- A local timeout or abort returns a zero-value `Job{}`. It neither cancels the remote Job nor implies a refund. Resume by ID. For a failed or cancelled Job, `WaitJob` returns both the full Job and a `*JobError`. Use stable codes when handling `*APIError`.

`PollJob(ctx, id, wait)` is the single step for applications that schedule their own polling (a durable workflow or job runner): one status query and, once it is terminal, the full `Job` with the same consistency check. It adds no polling loop, backoff schedule or rate-limit wait of its own (the transport's bounded retry of network failures and 502/503/504 still applies), and returns a failed or cancelled Job without an error; a Job still in progress carries only `ID`, `Status`, `Error` and `Cancellation`.

`CancelJob` explicitly requests cancellation and returns the Job's latest state; for a Job that already succeeded or failed it returns that finished Job instead of the Gateway's 409 `YIR_JOB_NOT_CANCELLABLE`. Inspect cancellation status and terminal billing instead of assuming immediate success or zero charge. `Billing.TotalChargedMicros()` returns the total as integer millionths of a dollar. Apply `Billing.TotalChargedByYir` once per job after `Billing.Status` becomes `settled`, including error paths. A terminal result can still have `pending` billing; poll `GetJob` or process the independent `job.billing_settled` webhook. Deduplicate fulfillment and billing settlement separately by Job ID; `ComputeCharges`, `GatewayFee` and `OfficialComparison` explain that total. Compare `APIError.Code` with the `ErrCode*` constants rather than string literals. `APIError.RequestID` carries the `request_id` of a failed HTTP request; include it when contacting Yir support.

`Job`, `JobStatusResponse`, `Quote`, `File` and `ModelDetail` keep the exact JSON they were decoded from: `RawJSON()` returns it, so fields newer than the SDK (including nested ones such as new billing details) can be read with `json.Unmarshal` before a release models them. Values built in code, and values passed through `json.Marshal`, return `nil` or the re-encoded form.

A media reference sets exactly one of `FileID` (a ready File) or `URL` (a public HTTPS URL that Yir imports at submission, up to 100 MiB; data URLs are refused). Use Files for larger media or media that is not publicly reachable. `CompleteFile` may return `processing`; `UploadFile` waits for `ready` with a five-minute default timeout. Resume waiting with `WaitForFileReady` and the saved file ID; a local timeout does not cancel server analysis.

`CreateFiles(ctx, request, key)` creates upload plans. `UploadFile(ctx, plan, source)` uploads from an `io.ReaderAt` and completes the file; `CreateAndUploadFile(ctx, metadata, source, key)` combines the steps. Keep a stable upload key and file IDs. `GetFile` checks state; `CompleteFile` completes a manually uploaded file. Use ready files as generation references with `FileID` and the appropriate role. Single and multipart upload plans are supported. A ready video or audio file reports `DurationSeconds`, its measured length rounded up to the millisecond. Quotes for `FileID` references price input media such as reference video from that measurement; a URL reference has no measured length at quote time, so its quote has no complete price. To quote a URL reference_video or reference_audio without uploading it (Seedance 2.0, 2.0 Fast, 2.0 Mini, 2.5, MiniMax H3 and H3 Max), set `Reference.DurationSeconds` to its length; the quote then prices input media from that value and reports `Quote.InputDurationSource` `"declared"`. Submission ignores the value: the Job is admitted and charged by the duration measured after import, so a longer file costs more than the quote.

`GetFileContentURL(ctx, id)` returns the short-lived signed URL of a ready file. The SDK reads it from the 307 `Location` header and never follows the redirect, so the API key is never sent to storage. Fetch the URL without Gateway credentials and ask again once it expires. Only an absolute `https` URL is accepted. Anything else fails with `file_content_response_invalid`, and errors never include the URL. Missing files return `*APIError` 404 `YIR_FILE_NOT_FOUND`. Files not yet ready return 409 `YIR_FILE_NOT_READY` (wait with `WaitForFileReady`, then retry). Expired files return 410 `YIR_FILE_EXPIRED` (upload them again).

For `POST /v1/files`, a failed upload replay returns non-retryable `400 YIR_INVALID_REQUEST`; create a new upload with a new idempotency key. An expired file returns `410 YIR_FILE_EXPIRED` and also requires a new upload/key. Keep the original key for transient errors (`retryable: true`); do not replace it while planning is in progress.

Set `SubmitRequest.WebhookURL` for callbacks. `VerifyWebhookSignature` takes `Secret`, `ID`, `Timestamp`, `Signature` and `RawBody`. Use the account Webhook secret, not the API key, and exact bytes captured before JSON parsing. Map the delivery's signature metadata into those fields. Default clock tolerance is 300 seconds. Check both the returned error and `Valid`; durably deduplicate by Webhook ID and settle once even when polling also observes the terminal job. `ConstructWebhookEvent` verifies the same fields and returns the Webhook ID and terminal `Job`, or a `*WebhookVerificationError` with a stable `Reason`. Reason `unsupported_event` means the signature is valid but the body is not a terminal Job this SDK understands, such as an event type newer than the SDK; acknowledge it with a 2xx response, log it and deduplicate by its `ID`. Answer other reasons with a 4xx response. Durable workflows that cannot block in `WaitJob` can treat a webhook as a wake-up signal, read the job with `GetJob`, and keep `PollDelay` polling as a fallback.

## Demo mode

Demo mode supports free integration testing of parameter validation, polling and result handling (an API Key and network are still required): set `ClientOptions.Demo` to `&yir.DemoOptions{}` (the Go SDK reads no environment variables; map your own flag to it). Submits run the usual local checks and then the matching quote (free), so the Gateway still validates the parameters, but the request is never submitted. The submit returns a demo Job whose ID starts with `demo_` and carries the quote's model and echoed parameters. Quotes, files, balance and model calls use the Gateway as usual, so an API Key is still required.

A demo Job keeps no state: its ID encodes the creation time, type, aspect ratio, `n`, duration, resolution and scenario, so `GetJob`, `GetJobStatusWithWait` (holding until the next change) and `WaitJob` give the same answer in any process, without a network call, and match the TypeScript SDK. Every `Client` answers `demo_` IDs locally, also with demo mode off; `IsDemoJobID(id)` tells them apart. An image is queued for 2 seconds and succeeds after 8, a video after 25 seconds, audio after 12. The result points at fixed files under `DemoAssetBaseURL` (`https://public.yir.ai/demo/v1/`) with a DEMO badge, picked by type and the nearest aspect ratio (and 5 or 10 second video length); `Width`, `Height` and `DurationMS` describe the actual file, and the requested values stay in `Parameters`. Billing is always `"0"`.

`DemoOptions.Scenario` or a `[demo:<scenario>]` marker in the prompt (which wins) picks the outcome: `DemoScenarioOK` (default); `DemoScenarioSlow`, queued for 6 minutes and succeeded after 8; `DemoScenarioFail`, failed with `YIR_EXECUTION_FAILED` and nothing charged; `DemoScenarioReject`, the submit returns `*APIError` 422 `YIR_INPUT_REJECTED` (inside a `*SubmissionError`) after the quote; `DemoScenarioCancel`, ends `cancelled`. `CancelJob` rejects an unfinished demo Job with `ErrDemoCancelUnsupported` (`demo_cancel_unsupported`) and leaves its timeline unchanged. Use the `cancel` scenario to test a cancelled terminal Job. Ended Jobs are returned unchanged.

The submit returns the quote's full `Parameters` echo; later reads of a demo Job keep only `n`, `aspect_ratio`, `resolution` and `duration`, which the lightweight ID format encodes. Demo mode does not cover active cancellation, idempotent replay of a submit, balance, spend-limit or `MaxCost` admission errors, Webhook delivery, partial or expired results, or fallback billing.

Demo validates parameters, not real execution eligibility: even when the quote has `supply.available: false`, it simulates the selected scenario. It is neither an offline mock nor a real generation sandbox. Reusing an idempotency key creates a different demo Job. Demo IDs include the model name and can exceed the real Job ID limit of 64 characters; store them as opaque strings without truncation.

## Pricing and contracts

`GetModel(ctx, "creator/model")` reads the Market `ModelDetail`: `Specifications` with per-channel `Channels` display prices (`AmountMicros` is `nil` when no price is published) and optional `ChannelParameters`. Pass the canonical ID; aliases are not resource paths, and an invalid ID fails locally with `model_request_invalid`. The SDK ignores unknown fields and accepts operations, input modes, currencies, availability values and rule behaviors newer than the SDK, but rejects a mismatched ID or missing/empty required values with `model_response_invalid`. A missing model returns `*APIError` 404 `YIR_MODEL_NOT_FOUND`. Market prices are for display only; use a quote before submitting. `GetModelContract` remains the versioned parameter contract (`view=contract`).

Submission and quote clients perform protocol checks and let the Gateway validate model parameters, even with `ClientOptions.ModelContracts`. A stale catalog must not reject newly supported parameter values. `ValidateGenerationWithCatalog` remains explicitly strict; use it when you deliberately want to restrict requests to a catalog snapshot.

Failed submit calls return `*SubmissionError` with `IdempotencyKey`; use `errors.As` to retrieve it and recover with the exact original request. `Unwrap` preserves the transport/API error. Persist a caller-generated key before submission for crash recovery. `client.GetBalance(ctx)` reads a wallet snapshot in USD decimal strings; available and total amounts can be negative after settlement. Reading balance is optional and does not authorize or gate submission.

## Verify

From this directory, run `go test -p 2 ./...` with `GOWORK=off` and `GOMAXPROCS=2` for isolated module verification. Examples without an `Output` directive are compiled but not executed. Optional external price-fixture tests skip when their input is absent. No Node installation is needed.

New requests should omit `billing_mode`. Retrying a persisted request must keep the original body and idempotency key, including legacy `billing_mode`. Treat absent or unknown billing status as unconfirmed; do not infer settlement from a zero charge.
