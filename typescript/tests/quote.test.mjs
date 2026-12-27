import assert from "node:assert/strict";
import test from "node:test";
import { createYirClient } from "../dist/index.js";
import { quoteFixture } from "./quote-fixture.mjs";
import { catalog } from "./catalog-fixture.mjs";

const request = { model: "openai/gpt-image-2", input: { type: "text", prompt: "test" }, parameters: {} };
const read = value => createYirClient(async () => value).quoteImage(request);

test("Quote ignores deprecated compatibility fields the Gateway still returns", async () => {
  const value = { ...quoteFixture(request), max: { kind: "fixed", amount: "0.02" },
    has_verifiable_upper_bound: false, single_attempt_upper_bound: null,
    supply: { available: true, requires_max_cost: false, issues: [] } };
  assert.deepEqual(await read(value), value);
  assert.deepEqual(await read(quoteFixture(request)), quoteFixture(request));
});

test("Official output estimate carries assumptions without authorizing a budget", async () => {
  const value = { ...quoteFixture(request),
    official: { kind: "estimate", amount: "0.042390", estimate: { scope: "output_only", output_tokens: 1413 } } };
  assert.deepEqual(await read(value), value);
  for (const estimate of [null, {}, { scope: "output_only", output_tokens: 0 }, { scope: "output_only", output_tokens: 1.5 },
    { scope: "output_only", output_tokens: 1, output_megapixels: 1 }]) {
    await assert.rejects(read({ ...value, official: { ...value.official, estimate } }), /quote_response_invalid/);
  }
  // Newer scopes and usage metrics are data, not a reason to drop the quote.
  const newer = { ...value, official: { ...value.official, estimate: { scope: "complete", output_seconds: 8 } } };
  assert.deepEqual(await read(newer), newer);
});

test("Quote accepts newer price kinds and supply issues while keeping amounts strict", async () => {
  const value = { ...quoteFixture(request), official: { kind: "tiered", amount: "0.030000", reason: "volume" } };
  assert.deepEqual(await read(value), value);
  await assert.rejects(read({ ...value, official: { kind: "tiered", amount: "1e-2" } }), /quote_response_invalid/);
  await assert.rejects(read({ ...value, official: { kind: "tiered", amount: 0.03 } }), /quote_response_invalid/);
  const omitted = { ...value, official: { kind: "tiered", reason: "volume" } };
  assert.deepEqual(await read(omitted), omitted);
  const unavailable = { ...quoteFixture(request),
    supply: { available: false, issues: ["region_restricted"] },
    primary: { kind: "unavailable", amount: null, reason: "region_restricted" } };
  assert.deepEqual(await read(unavailable), unavailable);
  await assert.rejects(read({ ...unavailable, primary: { kind: "fixed", amount: "0.05" } }), /quote_response_invalid/);
  await assert.rejects(read({ ...unavailable, supply: { ...unavailable.supply, issues: [] } }), /quote_response_invalid/);
});

test("Quote rejects malformed or mismatched responses without exposing response contents", async () => {
  for (const patch of [null, {}, { model: " " }, { operation: "generate_video" },
    { input_mode: "image" }, { parameters: null }, { expires_at: 0 },
    { primary: { kind: "fixed", amount: 0.02 } },
    { primary: { kind: "fixed", amount: "1e-2" } },
    { primary: { kind: "fixed", amount: "0.02", reason: "secret" } },
    { official: { kind: "unavailable", amount: "0", reason: "unknown" } },
    { official: { kind: "unavailable", amount: null, reason: " " } },
    { official: { kind: "estimate", amount: "0.05" } },
    { supply: { available: true } }]) {
    const value = patch === null ? null : Object.keys(patch).length ? { ...quoteFixture(request), ...patch } : {};
    await assert.rejects(read(value), { message: "quote_response_invalid" });
  }
});

test("Quote exposes the admission estimate as expected_amount and keeps it strict", async () => {
  const value = { ...quoteFixture(request), expected_amount: "0.022498" };
  assert.deepEqual(await read(value), value);
  for (const expected_amount of [0.02, "1e-2", "-0.01", ""]) {
    await assert.rejects(read({ ...value, expected_amount }), /quote_response_invalid/);
  }
  const unavailable = { ...value, supply: { available: false, issues: ["no_matching_supply"] },
    primary: { kind: "unavailable", amount: null, reason: "no_matching_supply" } };
  await assert.rejects(read(unavailable), /quote_response_invalid/);
});

test("Quote keeps amounts strict and does not cap official reference prices", async () => {
  const value = quoteFixture(request);
  value.primary.amount = "000.0200";
  value.official.amount = "0.010000000000000001";
  assert.deepEqual(await read(value), value);
  value.primary.amount = "0.02.0";
  await assert.rejects(read(value), /quote_response_invalid/);
});

// A quote in another currency fails closed with its own error so callers can
// tell it apart from a malformed response.
test("Quote reports an unsupported currency separately", async () => {
  await assert.rejects(read({ ...quoteFixture(request), currency: "EUR" }), { message: "quote_currency_unsupported" });
  for (const currency of ["", " ", undefined, 840]) {
    await assert.rejects(read({ ...quoteFixture(request), currency }), { message: "quote_response_invalid" });
  }
  const batch = createYirClient(async () => ({ object: "quote_batch", request_id: "test",
    data: [{ index: 0, quote: { ...quoteFixture(request), currency: "EUR" } }] }));
  await assert.rejects(batch.quoteBatch([{ operation: "generate_image", request }]), { message: "quote_currency_unsupported" });
});

test("Quote compares models through the catalog and accepts a canonical echo for an alias", async () => {
  const aliasRequest = { ...request, model: "gpt-image-2" };
  const echoed = { ...quoteFixture(aliasRequest), model: "openai/gpt-image-2" };
  assert.equal((await createYirClient(async () => echoed).quoteImage(aliasRequest)).model, "openai/gpt-image-2");
  assert.equal((await createYirClient(async () => echoed, catalog).quoteImage(aliasRequest)).model, "openai/gpt-image-2");
  const other = { ...quoteFixture(request), model: "openai/gpt-image-1" };
  await assert.rejects(createYirClient(async () => other, catalog).quoteImage(request), { message: "quote_response_invalid" });
  const mixedUp = { ...quoteFixture(aliasRequest), model: "nano banana" };
  await assert.rejects(createYirClient(async () => mixedUp).quoteImage(aliasRequest), { message: "quote_response_invalid" });
  const unknown = { ...quoteFixture(request), model: "future/model" };
  await assert.rejects(createYirClient(async () => unknown, catalog).quoteImage(request), { message: "quote_response_invalid" });
});

 test("Quote keeps adaptive duration when supply is available without an estimate", async () => {
 const video = {model:"bytedance/seedance-2.5",input:{type:"reference",prompt:"edit",references:[{role:"reference_video",file_id:"file_22222222-2222-4222-8222-222222222222"}]},parameters:{duration:"auto",resolution:"480p",generate_audio:false}};
 const value = {...quoteFixture(video), operation:"generate_video",input_mode:"reference",parameters:{resolution:"480p",aspect_ratio:"auto",n:1,duration:"auto"},primary:{kind:"unavailable",amount:null,reason:"complete_price_unavailable"},official:{kind:"unavailable",amount:null,reason:"official_price_unavailable"},supply:{available:true,issues:[]}};
 delete value.expected_amount;
 const result = await createYirClient(async () => value).quoteVideo(video);
 assert.equal(result.parameters.duration,"auto");
 assert.equal(result.primary.amount,null);
 assert.equal(result.expected_amount,undefined);
 });

test("quote previews the caller's cap and accepts future fallback reasons", async () => {
  const capped = { ...request, max_cost: "0.140" };
  for (const fallback of [
    { enabled: true, available: false, reason: "budget_insufficient", minimum_budget: "0.156" },
    { enabled: true, available: false, reason: "future_reason" },
    { enabled: false, available: false, reason: "fallback_disabled" },
    { enabled: true, available: true, minimum_budget: "0.14" },
  ]) {
    const quote = { ...quoteFixture(request), fallback };
    const client = createYirClient(async call => {
      if (call.path === "/v1/quotes") {
        assert.deepEqual(call.body.requests[0].request, capped);
        return { object: "quote_batch", request_id: "test", data: [{ index: 0, quote }] };
      }
      assert.deepEqual(call.body, capped);
      return quote;
    });
    assert.deepEqual((await client.quoteImage(capped)).fallback, fallback);
    assert.deepEqual((await client.quoteBatch([{ operation: "generate_image", request: capped }])).data[0].quote.fallback, fallback);
  }
  assert.equal((await read(quoteFixture(request))).fallback, undefined);
});

test("invalid fallback advice is rejected", async () => {
  for (const fallback of [
    null, {}, { enabled: true, available: "true" }, { enabled: false, available: true },
    { enabled: true, available: false }, { enabled: true, available: false, reason: " " },
    { enabled: true, available: true, reason: "unexpected" },
    ...[0.1, "-0.1", "1e2", ""].map(minimum_budget => ({ enabled: true, available: true, minimum_budget })),
  ]) {
    await assert.rejects(read({ ...quoteFixture(request), fallback }), /quote_response_invalid/);
  }
});

for (const model of ["meta/muse-video-2.0", "alibaba/wan-3.0", "alibaba/wan-3.0-prime", "alibaba/happywan", "alibaba/happywan-prime"]) {
  test(`${model} URL video quotes preserve input seconds separately from output duration`, async () => {
    const video = {
      model,
      input: { type: "reference", prompt: "A bird in flight", references: [
        { role: "reference_video", url: "https://fixture.invalid/clip.mp4", duration_seconds: 5.1 },
      ] },
      parameters: { duration: 10 },
    };
    const client = createYirClient(async ({ body }) => {
      assert.deepEqual(body.input.references, video.input.references);
      assert.equal(body.parameters.duration, 10);
      return { ...quoteFixture(video), operation: "generate_video", input_mode: "reference", input_duration_source: "declared" };
    });
    assert.equal((await client.quoteVideo(video)).input_duration_source, "declared");
  });
}
