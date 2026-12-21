# Yir SDK

> Beta (0.x). Incompatible changes ship only in minor releases, with migration notes in each SDK's README and changelog.

English | [简体中文](spec/docs/zh-CN/README.md)

Official Go and TypeScript SDKs for the Yir image and video API. Public source: [yir-ai/sdk](https://github.com/yir-ai/sdk). Licensed under [MIT](LICENSE).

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

The SDKs fix the protocol; the API supplies the models. Models, their parameters, allowed values and defaults come from `GET /v1/models?include=parameters`, so a new model, a new option or a corrected limit never needs an SDK release. Fetch the catalog at runtime or generate `models.ts` from it at build time; neither SDK bundles one.

- The API only grows: new fields are optional, enums may gain values, and the SDKs read unknown fields and values as data.
- A published model keeps its defaults, value meanings and billing semantics. A change to any of them ships as a new model ID, so a request that omits a parameter keeps its meaning and price.
- IDs are opaque strings. Do not parse them.
- An SDK release is needed only for a new operation or request shape. Incompatible SDK changes ship in minor `0.x` releases with migration notes.

## Safe generation lifecycle

The generation idempotency key is optional: the SDKs create a new random key per call when it is omitted. The built-in transport may retry a keyed submission up to three times after a network failure or HTTP 502/503/504, always preserving its key and encoded body. If such a submission still fails after an attempt with an unknown outcome, the SDKs return `SubmissionUncertainError` (Go) or `YirSubmissionUncertainError` (TypeScript) instead of the last rejection: resubmit with the same key rather than treating it as not accepted. Recovery across calls/processes requires the same caller-persisted key and exact request. Server fallback within an accepted Job is independent of this header.

1. Build an explicit request and obtain a quote. Check supply and read `expected_amount`: what the Job will probably cost. No quote amount is a ceiling. If you have a per-Job cap, quote and submit with the same `max_cost`. The optional `fallback` preview indicates whether a second channel could take over after an unbilled failure. A missing preview means unknown.
2. Have your application approve the spend. Persist the exact submit request and a stable idempotency key before submitting. `max_cost` is optional and best left out by default (see the warning below).
3. Submit the saved request. If the outcome is unknown, recover with the same request and key. Once known, persist the job ID and resume polling by that ID. A 4xx rejection with a Yir error code other than `YIR_IDEMPOTENCY_CONFLICT` and `YIR_JOB_NOT_FOUND` (408 excluded) created no Job and left the key unused; `SubmissionNotAccepted` (Go) and `isSubmissionNotAccepted` (TypeScript) test for it before you release a reservation or refund your user.
4. Reconcile billing once `billing.status` is `settled` and copy available result files before their URLs expire.

A quote or static price table does not authorize a purchase or guarantee current supply or final billing. Customer pricing, account authorization, balances and persistence belong to your application. Keep Yir API keys on the server; the browser entry exposes only pure helpers and types.

**Warning: a tight `max_cost` can interrupt delivery during failover.** Even after a Job is accepted, a failed channel may need to be replaced by a more expensive one. If its estimate exceeds the remaining budget after earlier billed attempts, Yir skips it; if no eligible fallback fits, the Job fails with `YIR_BUDGET_EXCEEDED` and may deliver no result. When delivery continuity is more important than a per-Job spending cap, omit this optional field; otherwise leave room for more expensive fallback channels and earlier attempts' charges. Omitting it removes the per-Job cap, so actual charges can exceed the quote; account balance and other limits still apply.

Every attempt the upstream actually bills is charged at its authoritative upstream amount after the managed discount, including failed attempts and attempts followed by a fallback; attempts the upstream never billed, and Yir's own delivery failures and outcome timeouts, cost nothing. `max_cost` caps the Job's total charge. Prices can change after you quote: a cheaper channel can go offline or cool down, a routing default can change which channels are eligible, or a catalog price can change. Use `max_cost` as a guard against runaway charges with headroom over the quote, not as a price lock; a cap set to the quote can start failing with `YIR_BUDGET_EXCEEDED` (422 at submit, naming the lowest current estimate, or on the Job). On that error, quote again and let your application decide whether to raise the cap on a new request; do not raise it automatically.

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
