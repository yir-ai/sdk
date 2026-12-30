# Yir SDK

> Beta (0.x). Incompatible changes ship only in minor releases, with migration notes in each SDK's README and changelog.

English | [简体中文](spec/docs/zh-CN/README.md)

Official Go and TypeScript SDKs for generating images, video, audio and 3D models with Yir. Public source: [yir-ai/sdk](https://github.com/yir-ai/sdk). Licensed under [MIT](LICENSE).

| Package | Start here | Scope |
| --- | --- | --- |
| Go | [Go guide](go/README.md) | Server client, quotes, jobs, files and Webhooks |
| TypeScript | [TypeScript guide](typescript/README.md) | One `@yir-ai/sdk` package with server, browser and shared entry points; Vercel AI SDK adapter |
| Specification | [Public contracts](spec/README.md) | OpenAPI, model contracts, fixtures and generation tools |

`parameters.n` is the output count for **one API request (one Job)**. Its allowed values describe that request, not your application’s batch size. For example, a model that only accepts `n=1` can still generate four images through four separate Jobs. Keep application batch controls separate from the model’s `n` parameter; each Job has its own quote, idempotency key, status, and billing.

## Install

Go 1.25 or later, from your application's module:

```sh
go get github.com/yir-ai/sdk/go@latest
```

Install TypeScript with `pnpm add @yir-ai/sdk`. See the [TypeScript guide](typescript/README.md#install) for entry points and local archive installation.

## Compatibility

Neither SDK bundles a model catalog. Use `GET /v1/models?include=parameters` for model IDs, parameters, allowed values and defaults. Refresh the catalog at runtime or regenerate `models.ts` at build time.

- New models that use existing request shapes usually need only a catalog refresh. New input modes, typed fields or validation rules may require an SDK update. For example, image `upscale` and typed `end_user` require 0.16.0 or later. In Go, move `Extra["end_user"]` to `SubmitRequest.EndUser` when upgrading.
- Individual quotes and submissions check request structure and leave model rules to the Gateway. Batch quotes let the Gateway validate each item. Inspect the quote or error for every item. If you explicitly validate against a stale catalog, the validator can reject a new model or option.
- Treat IDs as opaque strings and allow for new fields and enum values in responses. Prices and supply can change. Get a fresh quote before you submit.

## Safe generation lifecycle

The API requires a key on every generation request. If you omit it, the SDK generates a new key for each call. The built-in transport can retry up to three times after a network failure or HTTP 502, 503 or 504, using the same key and request body. A second call without a key can create another billable Job.

1. Get a quote and check `supply.available`. Use `expected_amount` to estimate the cost when present. A `null` value for `primary.amount` means the primary estimate is unavailable. Never treat it as zero. A missing `fallback` preview leaves fallback availability unknown.
2. Have your application approve the spend. If you need a per-Job cap, quote and submit with the same `max_cost`. Save the exact submit request and a stable idempotency key before submitting.
3. Save the returned Job ID and resume polling by ID. If you receive `SubmissionUncertainError` (Go) or `YirSubmissionUncertainError` (TypeScript), recover with the original request and key. `SubmissionNotAccepted` and `isSubmissionNotAccepted` describe only the current call. If an earlier call had an unknown outcome, a later rejection cannot rule out an existing Job.
4. Copy available files before their URLs expire. Billing can settle later. Reconcile each Job once by ID when `billing.status` is `settled`, including failed and cancelled Jobs.

A quote or static price table does not authorize a purchase or guarantee current supply or final billing. Customer pricing, account authorization, balances and persistence belong to your application. Keep Yir API keys on the server; the browser entry exposes only pure helpers and types.

**Warning: a tight `max_cost` can interrupt delivery during failover.** Even after a Job is accepted, a failed channel may need to be replaced by a more expensive one. If its estimate exceeds the remaining budget after earlier billed attempts, Yir skips it; if no eligible fallback fits, the Job fails with `YIR_BUDGET_EXCEEDED` and may deliver no result. When delivery continuity is more important than a per-Job spending cap, omit this optional field; otherwise leave room for more expensive fallback channels and earlier attempts' charges. Omitting it removes the per-Job cap, so actual charges can exceed the quote; account balance and other limits still apply.

Yir applies your account discount to the channel's published rate for actual usage on each billed attempt. This includes failed attempts and attempts before a fallback. Unbilled attempts cost nothing. Yir covers its own delivery failures and outcome timeouts. `max_cost` caps the Job's total charge. Prices can change after you quote: a cheaper channel can go offline or cool down, a routing default can change which channels are eligible, or a catalog price can change. Use `max_cost` as a guard against runaway charges with headroom over the quote, not as a price lock; a cap set to the quote can start failing with `YIR_BUDGET_EXCEEDED` (422 at submit, naming the lowest current estimate, or on the Job). On that error, quote again and let your application decide whether to raise the cap on a new request; do not raise it automatically.

New requests use actual channel bills by default; no billing mode selection is needed. A channel without a reliable estimate may still be available, but cannot accept `max_cost`; choose a channel with an estimate when you need a cap. An unknown price never means free.

`routing.preference` orders the eligible channels: `cost` (default) by ascending price, `speed` by ascending observed upstream latency, with channels that have too few samples following in price order. The SDKs pass the value through and leave validation to the Gateway.

See the [TypeScript examples](typescript/examples/README.md) and [Go example guide](go/examples/README.md) for the full workflow.

## Development

Run Node commands only inside `typescript/`:

```sh
cd typescript
pnpm install --frozen-lockfile
pnpm check
```

From `go/`, run `go test -p 2 ./...` with `GOWORK=off` and `GOMAXPROCS=2` when testing this module in isolation. Go includes its required test fixtures and does not need Node or the root `spec/` directory. External price-fixture tests may skip when their optional input is absent.

Keep the root limited to `go/`, `typescript/`, `spec/`, this README, LICENSE and necessary Git files. Node dependencies, configuration, locks and build artifacts belong under `typescript/`. See [contract maintenance](spec/README.md) for snapshot generation. Go releases use `go/vX.Y.Z` tags; TypeScript versions are managed in its own `package.json`. Publication and release tags are separate operations.

## Account API

Gateway Keys (`yir_sk_`) call the Gateway API. Account Keys (`yir_ak_`) read your account data and optionally change settings; they never authorize the internal Admin API. Create an Account Key in Console → API Keys. Read-only is the default. Key management, spending limits, payment and identity changes remain Console sign-in operations.

TypeScript: `createAccountClient({ apiKey: process.env.YIR_ACCOUNT_API_KEY })` from `@yir-ai/sdk/server`; call `account.analytics.get({ group_by: 'model' })`, `account.logs.list()` or `account.routingProfiles.update(id, { default_preference: 'speed' })`.

Go: `NewAccountClient(accountKey, ClientOptions{})`, then `Analytics(ctx, query)`, `ListLogs(ctx, query)` or `UpdateRoutingProfile(ctx, id, patch)`. Both clients default to `https://api.yir.ai/account/v1`, unwrap the Account API envelope, reject Gateway Keys and do not retry settings writes. Full schemas: [Account API contract](spec/account-openapi.json). Regenerate language types with `node spec/scripts/generate-account-types.mjs`, then `gofmt -w go/account_types.go`.
