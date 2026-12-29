import assert from "node:assert/strict";
import test from "node:test";
import { describeModelParameters, parseModelContractCatalog } from "../dist/shared/catalog.js";

import {
  getModelContract,
  getModelOperationContract,
  listModelContracts,
  validateModelParameters,
  catalog,
} from "./catalog-fixture.mjs";

test("FLUX.2 Flex allows automatic framing only for 1MP edits", () => {
  const model = "bfl/flux-2-flex";
  for (const mode of ["text", "image"]) {
    const op = getModelOperationContract(model, "generate_image", mode);
    assert.equal(describeModelParameters(op, mode).find(p => p.name === "aspect_ratio").value, "1:1");
    for (const aspect_ratio of ["1:1", "4:3", "3:4", "16:9", "9:16"]) {
      validateModelParameters(model, "generate_image", mode, { aspect_ratio });
    }
  }
  validateModelParameters(model, "generate_image", "image", { resolution: "1MP", aspect_ratio: "auto" });
  assert.throws(() => validateModelParameters(model, "generate_image", "text", { aspect_ratio: "auto" }));
  assert.throws(() => validateModelParameters(model, "generate_image", "image", { resolution: "2MP", aspect_ratio: "auto" }));
  assert.throws(() => validateModelParameters("bfl/flux-2-max", "generate_image", "image", { aspect_ratio: "auto" }));
});

test("Seedance 2.0 Fast and Mini allow auto without changing their default", () => {
  for (const model of ["bytedance/seedance-2.0-fast", "bytedance/seedance-2.0-mini"]) {
    for (const mode of ["text", "image", "reference"]) {
      const op = getModelOperationContract(model, "generate_video", mode);
      assert.equal(describeModelParameters(op, mode).find(p => p.name === "aspect_ratio").value, "16:9");
      validateModelParameters(model, "generate_video", mode, { aspect_ratio: "auto" });
      assert.throws(() => validateModelParameters(model, "generate_video", mode, { aspect_ratio: "adaptive" }));
    }
  }
});

test("GPT Image 2.5 Flare lists four extra 1K ratios for generation and edits", () => {
  for (const mode of ["text", "image"]) {
    for (const aspect_ratio of ["27:16", "16:27", "9:8", "8:9"]) {
      const params = { resolution: "1K", aspect_ratio, quality: "medium" };
      validateModelParameters("openai/gpt-image-2.5-flare", "generate_image", mode, params);
      assert.throws(() => validateModelParameters("openai/gpt-image-2.5-sunburst", "generate_image", mode, params));
    }
  }
});

test("video seeds keep zero and enforce model limits", () => {
  for (const model of ["alibaba/wan-3.0", "bytedance/seedance-2.5-flash", "bytedance/seedance-2.6"]) {
    for (const mode of ["text", "image", "reference"]) {
      const check = seed => validateModelParameters(model, "generate_video", mode, { seed });
      for (const seed of [0, 2147483647]) check(seed);
      for (const seed of [-1, 2147483648, 1.5]) assert.throws(() => check(seed));
      if (model === "alibaba/wan-3.0") validateModelParameters(model, "generate_video", mode, { aspect_ratio: "21:9", seed: 0 });
    }
  }
  assert.throws(() => validateModelParameters("alibaba/wan-3.0-prime", "generate_video", "text", { seed: 0 }));
});

test("FLUX.2 Pro auto needs image input and other image presets validate", () => {
  for (const mode of ["text", "image"]) {
    for (const aspect_ratio of ["3:2", "2:3", "21:9"]) {
      validateModelParameters("bfl/flux-2-pro", "generate_image", mode, { aspect_ratio });
    }
    validateModelParameters("bytedance/seedream-5.0-flash", "generate_image", mode, { resolution: "1.5K" });
  }
  validateModelParameters("bfl/flux-2-pro", "generate_image", "image", { aspect_ratio: "auto" });
  assert.throws(() => validateModelParameters("bfl/flux-2-pro", "generate_image", "text", { aspect_ratio: "auto" }));
  for (const aspect_ratio of ["3:4", "4:3", "9:16", "16:9"]) {
    validateModelParameters("prodia/flux-fast-schnell", "generate_image", "text", { aspect_ratio });
  }
});

test("exact dimensions survive strict validation and override implicit form defaults", () => {
  const model = "alibaba/qwen-image-3.0-pro";
  const parsed = parseModelContractCatalog(catalog);
  const rule = parsed.models.find(m => m.id === model).operations[0].parameters.find(p => p.name === "size");
  assert.deepEqual(rule.pixel_size, { min_side: 512, max_side: 2048, max_1k_pixels: 2250000 });
  rule.pixel_size.max_side = 0;
  assert.throws(() => parseModelContractCatalog(parsed), /model_contract_invalid/);
  for (const mode of ["text", "image"]) {
    const op = getModelOperationContract(model, "generate_image", mode);
    const fields = describeModelParameters(op, mode, { size: "631x732" });
    assert.equal(fields.find(p => p.name === "size").pixel_size.max_side, 2048);
    for (const name of ["resolution", "aspect_ratio"]) {
      assert.equal(fields.find(p => p.name === name).value, undefined);
    }
    assert.equal(describeModelParameters(op, mode).find(p => p.name === "aspect_ratio").value, "1:1");
    const check = params => validateModelParameters(model, "generate_image", mode, params);
    for (const params of [{}, { aspect_ratio: "auto" }, { size: "699x725", aspect_ratio: "699:725" },
      { resolution: "1k", aspect_ratio: "AUTO" }, { size: "699x725", resolution: "1k", aspect_ratio: "AUTO" },
      { size: "631x732" }, { size: "1500x1500", resolution: "1K" }, { size: "1501x1500", resolution: "2K" }]) {
      check(params);
    }
    for (const params of [{ size: "0512x512" }, { size: "2049x725" }, { size: "512x511" }, { size: "631X732" },
      { size: "699x725", resolution: "2K" }, { size: "699x725", resolution: "2k" },
      { size: "699x725", aspect_ratio: "1:1" }, { aspect_ratio: "699:725" }, { size: "2K" }, { size: "3:4" }]) {
      assert.throws(() => check(params), /parameter_value/);
    }
  }
});

test("the reviewed catalog snapshot carries multilingual contracts for image and video models", () => {
	const contracts = listModelContracts();
	const ids = contracts.map(({ id }) => id);
	assert.ok(contracts.length > 0);
	assert.equal(new Set(ids).size, ids.length);

  const image = getModelOperationContract("gpt-image-2", "generate_image", "text");
  assert.ok(image);
  const quality = image.parameters.find(({ name }) => name === "quality");
  assert.deepEqual(quality?.values, ["low", "medium", "high"]);
  assert.equal(quality.required, false);
  assert.equal(quality.default, undefined);
	assert.deepEqual(
		image.parameters.find(({ name }) => name === "resolution")?.values,
		["1K", "2K", "4K"],
	);
	assert.deepEqual(
		image.parameters.find(({ name }) => name === "n")?.values,
		[1],
	);
  assert.equal(
    image.parameters.find(({ name }) => name === "aspect_ratio")?.locales["zh-CN"].label,
    "画幅",
  );

  const wanImagePro = getModelOperationContract(
    "wan2.7-image-pro",
    "generate_image",
    "text",
  );
  assert.ok(wanImagePro);
  assert.deepEqual(
    wanImagePro.parameters.find(({ name }) => name === "resolution")?.values,
    ["1K", "2K", "4K"],
  );
  assert.equal(
    wanImagePro.parameters.find(({ name }) => name === "resolution")?.default,
    "2K",
  );

  const zImageTurbo = getModelOperationContract(
    "z-image-turbo",
    "generate_image",
    "text",
  );
  assert.ok(zImageTurbo);
  assert.deepEqual(
    zImageTurbo.parameters.find(({ name }) => name === "resolution")?.values,
    ["1K", "2K"],
  );
  assert.deepEqual(
    zImageTurbo.parameters.find(({ name }) => name === "aspect_ratio")?.values,
    ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
  );
  assert.deepEqual(
    zImageTurbo.parameters.find(({ name }) => name === "n")?.values,
    [1],
  );

  const fluxKontextEdit = getModelOperationContract(
    "flux-kontext-pro",
    "generate_image",
    "image",
  );
  assert.ok(fluxKontextEdit);
  assert.equal(fluxKontextEdit.input_constraints.image.max_references, 4);
  assert.deepEqual(
    fluxKontextEdit.parameters.find(({ name }) => name === "aspect_ratio")?.values,
    ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21"],
  );

  const video = getModelOperationContract("bytedance/seedance-2.0", "generate_video", "image");
  assert.ok(video);
  const duration = video.parameters.find(({ name }) => name === "duration");
  assert.equal(duration?.default, 4);
  assert.equal(duration?.minimum, 4);
  assert.equal(duration?.maximum, 15);
  assert.deepEqual(
    video.parameters.find(({ name }) => name === "resolution")?.values,
    ["480p", "720p", "1080p", "4K"],
  );
  assert.deepEqual(
    video.parameters.find(({ name }) => name === "generate_audio")?.values,
    [false, true],
  );
  assert.equal(video.input_constraints.image.min_references, 1);
  assert.deepEqual(video.input_constraints.image.allowed_reference_roles, [
    "first_frame",
    "last_frame",
  ]);

  const kling = getModelOperationContract("kling-v2-6", "generate_video", "text");
  assert.deepEqual(
    kling?.parameters.find(({ name }) => name === "duration")?.values,
    [5, 10],
  );

  const hailuo = getModelOperationContract(
    "minimax-hailuo-2.3",
    "generate_video",
    "text",
  );
  assert.deepEqual(
    hailuo?.parameters.find(({ name }) => name === "duration")?.values,
    [6, 10],
  );
  assert.deepEqual(
    hailuo?.parameters.find(({ name }) => name === "resolution")?.values,
    ["768P", "1080p"],
  );
  assert.equal(
    getModelOperationContract(
      "minimax-hailuo-2.3-fast",
      "generate_video",
      "text",
    ),
    undefined,
  );
  assert.ok(
    getModelOperationContract(
      "minimax-hailuo-2.3-fast",
      "generate_video",
      "image",
    ),
  );

  const wan = getModelOperationContract("wan-2.7", "generate_video", "reference");
  assert.equal(
    wan?.input_constraints.reference.max_duration_by_reference_role?.reference_video,
    10,
  );
});

test("unknown models remain available to the generic request surface without a false contract", () => {
  assert.equal(getModelContract("future/model"), undefined);
  assert.equal(getModelOperationContract("future/model", "generate_image", "text"), undefined);
});

test("edit-only automatic ratios and explicit image backgrounds", () => {
  for (const model of ["google/gemini-2.5-flash-image", "google/gemini-3.1-flash-lite-image", "alibaba/qwen-image-2.1", "bytedance/seedream-5.5"]) {
    const params = { aspect_ratio: "auto" };
    validateModelParameters(model, "generate_image", "image", params);
    assert.throws(() => validateModelParameters(model, "generate_image", "text", params));
  }
  for (const model of ["openai/gpt-image-2.6-flare", "openai/gpt-image-2.6-sunburst", "bytedance/seedream-5.5"]) {
    for (const mode of ["text", "image"]) {
      for (const background of ["auto", "opaque", "transparent"]) validateModelParameters(model, "generate_image", mode, { background });
      assert.throws(() => validateModelParameters(model, "generate_image", mode, { background: "green" }));
    }
  }
});

test("Grok video resolution and short references, Seedance 2.5 seed bounds", () => {
  const grok = "spacexai/grok-imagine-video";
  const validate = (model, mode, params) => validateModelParameters(model, "generate_video", mode, params);
  validate(grok, "text", { resolution: "1080p", duration: 6 });
  validate(grok, "reference", { duration: 1 });
  assert.throws(() => validate(grok, "image", { resolution: "1080p" }));
  for (const mode of ["text", "image"]) validate(grok + "-1.5-lite", mode, { resolution: "1080p" });
  for (const mode of ["text", "image", "reference"]) {
    for (const seed of [0, 2147483647]) validate("bytedance/seedance-2.5", mode, { seed });
    for (const seed of [-1, 2147483648, 0.5]) assert.throws(() => validate("bytedance/seedance-2.5", mode, { seed }));
  }
});

test("Nano Banana 3 exposes explicit raster formats for generation and edits", () => {
  for (const mode of ["text", "image"]) {
    const check = output_format => validateModelParameters("google/nano-banana-3", "generate_image", mode, { output_format });
    for (const value of ["png", "jpeg", "webp", "svg"]) check(value);
    assert.throws(() => check("bmp"));
  }
});

test("Grok Image and Seedream 4.5 allow auto only for editing", () => {
  for (const model of ["spacexai/grok-imagine-image", "bytedance/seedream-4.5"]) {
    const check = (mode, aspect_ratio) => validateModelParameters(model, "generate_image", mode, { aspect_ratio });
    for (const mode of ["text", "image"]) {
      for (const ratio of model.startsWith("spacexai/") ? ["3:4", "4:3"] : ["9:21"]) check(mode, ratio);
    }
    check("image", "auto");
    assert.throws(() => check("text", "auto"));
  }
});

test("Nano Banana Pro accepts wide and tall ratios for generation and editing", () => {
  const model = "google/nano-banana-pro";
  for (const mode of ["text", "image"]) {
    for (const aspect_ratio of ["1:1", "4:1", "1:4", "8:1", "1:8"]) {
      validateModelParameters(model, "generate_image", mode, { aspect_ratio });
    }
    assert.throws(() => validateModelParameters(model, "generate_image", mode, { aspect_ratio: "17:1" }));
  }
});
