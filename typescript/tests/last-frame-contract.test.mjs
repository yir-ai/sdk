import { createYirClient, validateModelParameters } from "./catalog-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { getModelOperationContract, listModelContracts } from "./catalog-fixture.mjs";
import { quoteFixture } from "./quote-fixture.mjs";

test("Seedance 2 last-frame intent survives quote and submit for every input mode", async () => {
  const model = "bytedance/seedance-2.0";
  const contract = getModelOperationContract(model, "generate_video", "text");
  const rule = contract.parameters.find(p => p.name === "return_last_frame");
  const ratio = contract.parameters.find(p => p.name === "aspect_ratio");
  assert.equal(ratio.default, "16:9");
  assert.deepEqual(ratio.values, ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"]);
  assert.equal(rule.type, "boolean");
  assert.equal(rule.required, false);
  assert.equal(rule.default, false);
  for (const mode of contract.input_modes) {
    const input = { type: mode, prompt: "fixture", ...(mode === "text" ? {} : { references: [{ role: mode === "image" ? "first_frame" : "reference_image", file_id: "file_11111111-1111-4111-8111-111111111111" }] }) };
    for (const parameters of [{}, { return_last_frame: false }, { return_last_frame: true }, ...ratio.values.map(aspect_ratio => ({ aspect_ratio, return_last_frame: true }))]) {
      const request = { model, input, parameters };
      const before = structuredClone(request);
      const calls = [];
      const client = createYirClient(async call => {
        calls.push(structuredClone(call));
        return call.path.endsWith("/quotes") ? {
          ...quoteFixture(call.body, "generate_video"),
          primary: { kind: "unavailable", amount: null, reason: "no_matching_supply" },
          supply: { available: false, issues: ["no_matching_supply"] },
        } : { object: "job", id: "1", status: "queued" };
      });
      const quote = await client.quoteVideo(request);
      assert.equal(quote.primary.kind, "unavailable");
      assert.equal(quote.primary.amount, null);
      // Independently test serialization; this unavailable quote is not authorization.
      await client.submitVideo(request, "tail-key");
      assert.deepEqual(calls.map(c => c.body.parameters), [parameters, parameters]);
      assert.deepEqual(quote.parameters, parameters);
      assert.equal(calls[1].headers["Idempotency-Key"], "tail-key");
      assert.deepEqual(request, before);
    }
    for (const value of ["true", 1, null]) {
      assert.throws(() => validateModelParameters(model, "generate_video", mode, { return_last_frame: value }), { code: "parameter_type" });
    }
  }
});

test("Only Seedance 2.0, 2.5 Flash, 2.6 and 2.6 Flash accept return_last_frame", () => {
  const supported = new Set(["bytedance/seedance-2.0", "bytedance/seedance-2.5-flash", "bytedance/seedance-2.6", "bytedance/seedance-2.6-flash"]);
  for (const model of listModelContracts()) {
    if (supported.has(model.id)) {
      for (const op of model.operations) for (const mode of op.input_modes) {
        assert.doesNotThrow(() => validateModelParameters(model.id, op.operation, mode, { return_last_frame: true }));
        assert.throws(() => validateModelParameters(model.id, op.operation, mode, { return_last_frame: "true" }), { code: "parameter_type" });
      }
      continue;
    }
    for (const op of model.operations) for (const mode of op.input_modes) for (const value of [false, true]) {
      assert.throws(() => validateModelParameters(model.id, op.operation, mode, { return_last_frame: value }), { code: "parameter_unknown" });
    }
  }
});
