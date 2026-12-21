# TypeScript examples

English | [简体中文](../docs/zh-CN/examples.md) · [TypeScript guide](../README.md)

Build first with `pnpm build` from `typescript/`. These ESM files export helpers and do not automatically call generation APIs when loaded. Import them into your server or test harness; there is no database or checkout service bundled here.

| File | Purpose |
| --- | --- |
| [quickstart.mjs](quickstart.mjs) | Quote an image, then submit/recover an application-owned saved request |

## Integrate quickstart

1. Create a server client as shown in the [guide](../README.md).
2. Call `prepareImage(client, { model, prompt, parameters })`. It quotes and returns `{ estimate, fallback, request }`. To apply an approved per-Job cap to both the quote and submission, pass it as the third argument.
3. Show the estimate and any fallback limitation. The optional `fallback.minimum_budget` assumes the first attempt failed without a charge. Never raise the cap automatically. Save `{ request, idempotencyKey }` under your task or order ID before submitting. Stop if approval or persistence fails.
4. Read that record and call `submitSavedImage(client, saved)`. Persist the returned job ID before waiting.
5. After a timeout with no job ID, repeat step 4 with exactly the saved request and key. With a known ID, resume polling instead. Reconcile billing once and copy available files.

Persistence and approval in step 3 are required integration work, not functions supplied by this example. Recovery must not re-quote or create a new identity. Obtain prices through the API and keep customer retail decisions on your own backend.

After building, focused offline verification from `typescript/`:

```sh
node --test --test-concurrency=2 tests/quickstart.test.mjs
```

Vercel integration and its limits are covered in the [guide](../README.md#vercel-ai-sdk) and [mock-backed tests](https://github.com/yir-ai/sdk/blob/main/typescript/tests/vercel.test.mjs).
