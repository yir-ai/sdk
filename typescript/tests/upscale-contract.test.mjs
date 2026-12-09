import assert from "node:assert/strict";
import test from "node:test";
import { validateGeneration } from "./catalog-fixture.mjs";
import { YirSDKValidationError } from "../dist/index.js";

const reference = (i) => ({ role: "reference_image", file_id: `file_${i}` });
const upscale = (references, extra = {}) => ({
  model: "google/nano-banana-3",
  input: { type: "upscale", references, ...extra },
  parameters: { resolution: "4K" },
});

// Upscale (Nano Banana 3): 1-14 reference images, one output per input, no prompt.
test("upscale takes 1-14 reference images and no prompt", () => {
  validateGeneration("generate_image", upscale([reference(1), reference(2)]));
  for (const [request, code] of [
    [upscale([reference(1)], { prompt: "sharper" }), "prompt_not_allowed"],
    [upscale([]), "invalid_reference_count"],
    [upscale(Array.from({ length: 15 }, (_, i) => reference(i))), "invalid_reference_count"],
    [upscale([{ role: "mask", file_id: "file_1" }]), "invalid_reference_count"],
  ]) {
    assert.throws(() => validateGeneration("generate_image", request), (error) => error instanceof YirSDKValidationError && error.code === code);
  }
});
