import assert from "node:assert/strict";
import test from "node:test";
import {
  createNodeHttpTransport,
  createNodeYirClient,
  createYirClient,
  DEFAULT_GATEWAY_BASE_URL,
  DEFAULT_USER_AGENT,
  isTerminalJobStatus,
  pollDelayMs,
  TERMINAL_JOB_STATUSES,
  waitForJob,
  YirAPIError,
  YirJobError,
  YirTimeoutError,
} from "../dist/index.js";

test("status helpers correctly classify terminal vs non-terminal job statuses", () => {
  assert.deepEqual([...TERMINAL_JOB_STATUSES], ["succeeded", "failed", "cancelled"]);
  assert.equal(isTerminalJobStatus("queued"), false);
  assert.equal(isTerminalJobStatus("running"), false);
  assert.equal(isTerminalJobStatus("delivering"), false);
  assert.equal(isTerminalJobStatus("succeeded"), true);
  assert.equal(isTerminalJobStatus("failed"), true);
  assert.equal(isTerminalJobStatus("cancelled"), true);
});

test("createNodeHttpTransport requires an API key", () => {
  const originalEnv = process.env.YIR_API_KEY;
  delete process.env.YIR_API_KEY;
  try {
    assert.throws(
      () => createNodeHttpTransport(),
      /api_key_required/,
    );
    assert.throws(
      () => createNodeHttpTransport({ apiKey: "   " }),
      /api_key_required/,
    );
  } finally {
    if (originalEnv !== undefined) {
      process.env.YIR_API_KEY = originalEnv;
    }
  }
});

test("createNodeHttpTransport injects Authorization, User-Agent, and standard headers", async () => {
  const recorded = [];
  const mockFetch = async (url, init) => {
    recorded.push({ url, init });
    return new Response(JSON.stringify({ id: "1001", object: "job", status: "queued" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const transport = createNodeHttpTransport({
    apiKey: "yir_test_secret_key",
    fetch: mockFetch,
    headers: { "X-Custom-Global": "hello" },
  });

  const response = await transport({
    method: "POST",
    path: "/v1/images/generations",
    headers: { "Idempotency-Key": "idemp_1001" },
    body: { prompt: "test prompt" },
  });

  assert.deepEqual(response, { id: "1001", object: "job", status: "queued" });
  assert.equal(recorded.length, 1);
  const req = recorded[0];
  assert.equal(req.url, `${DEFAULT_GATEWAY_BASE_URL}/v1/images/generations`);
  assert.equal(req.init.method, "POST");
  assert.equal(req.init.redirect, "manual");
  assert.equal(req.init.headers["Authorization"], "Bearer yir_test_secret_key");
  assert.equal(req.init.headers["User-Agent"], DEFAULT_USER_AGENT);
  assert.equal(req.init.headers["Content-Type"], "application/json");
  assert.equal(req.init.headers["Idempotency-Key"], "idemp_1001");
  assert.equal(req.init.headers["X-Custom-Global"], "hello");
  assert.equal(req.init.body, JSON.stringify({ prompt: "test prompt" }));
});

test("createNodeHttpTransport sends a configured referral code as Yir-Referral", async () => {
  const recorded = [];
  const mockFetch = async (url, init) => {
    recorded.push(init.headers);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  await createNodeHttpTransport({ apiKey: "k", fetch: mockFetch, referralCode: " studio1 " })({ method: "GET", path: "/v1/jobs/1" });
  await createNodeHttpTransport({ apiKey: "k", fetch: mockFetch, referralCode: "  " })({ method: "GET", path: "/v1/jobs/1" });
  assert.equal(recorded[0]["Yir-Referral"], "studio1");
  assert.equal("Yir-Referral" in recorded[1], false);
  assert.throws(() => createNodeHttpTransport({ apiKey: "k", fetch: mockFetch, referralCode: "a\r\nb" }), /referral_code_invalid/);
});

test("createNodeHttpTransport supports custom baseURL and custom userAgent", async () => {
  const recorded = [];
  const mockFetch = async (url, init) => {
    recorded.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const transport = createNodeHttpTransport({
    apiKey: "yir_test_secret_key",
    baseURL: "https://custom.gateway.internal///",
    userAgent: "custom-agent/2.0",
    fetch: mockFetch,
  });

  await transport({
    method: "GET",
    path: "/v1/jobs/1001",
  });

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].url, "https://custom.gateway.internal/v1/jobs/1001");
  assert.equal(recorded[0].init.headers["User-Agent"], "custom-agent/2.0");
  assert.equal("Content-Type" in recorded[0].init.headers, false);
});

test("createNodeHttpTransport maps Standard API error responses to YirAPIError", async () => {
  const mockFetch = async () => {
    return new Response(
      JSON.stringify({
        error: {
          code: "YIR_INSUFFICIENT_BALANCE",
          message: "Account balance is insufficient.",
          retryable: false,
          action: "add_funds",
        },
        request_id: "req_balance_999",
      }),
      {
        status: 402,
        headers: { "Content-Type": "application/json" },
      },
    );
  };

  const transport = createNodeHttpTransport({
    apiKey: "yir_test_key",
    fetch: mockFetch,
  });

  await assert.rejects(
    async () => {
      await transport({ method: "POST", path: "/v1/images/generations", body: {} });
    },
    (error) => {
      assert.ok(error instanceof YirAPIError);
      assert.equal(error.status, 402);
      assert.equal(error.code, "YIR_INSUFFICIENT_BALANCE");
      assert.equal(error.message, "Account balance is insufficient.");
      assert.equal(error.retryable, false);
      assert.equal(error.action, "add_funds");
      assert.equal(error.requestId, "req_balance_999");
      return true;
    },
  );
});

test("createNodeHttpTransport handles plain text error responses as YirAPIError", async () => {
  const mockFetch = async () => {
    return new Response("Bad Gateway upstream unreachable", {
      status: 502,
      headers: { "Content-Type": "text/plain" },
    });
  };

  const transport = createNodeHttpTransport({
    apiKey: "yir_test_key",
    fetch: mockFetch,
  });

  await assert.rejects(
    async () => {
      await transport({ method: "GET", path: "/v1/jobs/1001" });
    },
    (error) => {
      assert.ok(error instanceof YirAPIError);
      assert.equal(error.status, 502);
      assert.equal(error.code, "http_error");
      assert.equal(error.message, "Bad Gateway upstream unreachable");
      return true;
    },
  );
});

test("waitForJob validates inputs", async () => {
  const dummyClient = { getJob: async () => ({}), getJobStatus: async () => ({}) };

  await assert.rejects(
    () => waitForJob(dummyClient, "invalid/job-id"),
    /job_id_invalid/,
  );
  for (const dotSegment of [".", ".."]) {
    await assert.rejects(() => waitForJob(dummyClient, dotSegment), /job_id_invalid/);
  }
  await assert.rejects(
    () => waitForJob(dummyClient, "1001", { pollIntervalMs: 0 }),
    /poll_interval_invalid/,
  );
  await assert.rejects(
    () => waitForJob(dummyClient, "1001", { pollIntervalMs: -50 }),
    /poll_interval_invalid/,
  );
});

test("waitForJob returns immediately if job is already succeeded", async () => {
  const polled = [];
  const succeededJob = {
    id: "2001",
    object: "job",
    status: "succeeded",
    model: "openai/gpt-image-2",
    result: {
      availability: "available",
      files: [{ url: "https://r2.yir.ai/img.png", media_type: "image/png", expires_at: 1786000000 }],
    },
    error: null,
    created_at: 1785974400,
    completed_at: 1785974410,
  };

  const client = {
    getJobStatus: async (id) => {
      polled.push(id);
      return { id, status: "succeeded", error: null };
    },
    getJob: async (id) => {
      return succeededJob;
    },
  };

  const result = await waitForJob(client, "2001", {
    onPoll: (status) => {
      assert.equal(status.id, "2001");
      assert.equal(status.status, "succeeded");
    },
  });

  assert.equal(polled.length, 1);
  assert.deepEqual(result, succeededJob);
});

test("waitForJob polls sequentially until succeeded", async () => {
  const states = ["queued", "running", "delivering", "succeeded"];
  const onPollHistory = [];
  let statusCallCount = 0;
  let detailCallCount = 0;

  const client = {
    getJobStatus: async (id) => {
      const status = states[Math.min(statusCallCount, states.length - 1)];
      statusCallCount += 1;
      return { id, status, error: null };
    },
    getJob: async (id) => {
      detailCallCount += 1;
      return {
        id,
        object: "job",
        status: "succeeded",
        model: "openai/gpt-image-2",
        error: null,
        created_at: 1785974400,
        completed_at: 1785974415,
      };
    },
  };

  const result = await waitForJob(client, "3001", {
    pollIntervalMs: 10,
    onPoll: (status) => {
      onPollHistory.push(status.status);
    },
  });

  assert.equal(result.status, "succeeded");
  assert.deepEqual(onPollHistory, ["queued", "running", "delivering", "succeeded"]);
  assert.equal(statusCallCount, 4);
  assert.equal(detailCallCount, 1);
});

test("waitForJob throws YirJobError on failure by default", async () => {
  const failedJob = {
    id: "4001",
    object: "job",
    status: "failed",
    model: "openai/gpt-image-2",
    error: {
      code: "YIR_EXECUTION_FAILED",
      message: "Rendering node timed out.",
      retryable: true,
      action: "retry_later",
    },
    created_at: 1785974400,
    completed_at: 1785974420,
  };

  const client = {
    getJobStatus: async (id) => ({ id, status: "failed", error: failedJob.error }),
    getJob: async () => failedJob,
  };

  await assert.rejects(
    () => waitForJob(client, "4001", { pollIntervalMs: 10 }),
    (error) => {
      assert.ok(error instanceof YirJobError);
      assert.equal(error.code, "YIR_EXECUTION_FAILED");
      assert.equal(error.retryable, true);
      assert.equal(error.action, "retry_later");
      assert.deepEqual(error.job, failedJob);
      assert.match(error.message, /Rendering node timed out/);
      return true;
    },
  );
});

test("waitForJob returns terminal job on failure when throwOnFailure is false", async () => {
  const failedJob = {
    id: "4002",
    object: "job",
    status: "failed",
    model: "openai/gpt-image-2",
    error: {
      code: "YIR_EXECUTION_FAILED",
      message: "Unrecoverable hardware error.",
      retryable: false,
    },
    created_at: 1785974400,
    completed_at: 1785974420,
  };

  const client = {
    getJobStatus: async (id) => ({ id, status: "failed", error: failedJob.error }),
    getJob: async () => failedJob,
  };

  const result = await waitForJob(client, "4002", {
    pollIntervalMs: 10,
    throwOnFailure: false,
  });

  assert.deepEqual(result, failedJob);
});

test("waitForJob handles cancelled jobs properly", async () => {
  const cancelledJob = {
    id: "4003",
    object: "job",
    status: "cancelled",
    model: "openai/gpt-image-2",
    error: null,
    created_at: 1785974400,
    completed_at: 1785974405,
  };

  const client = {
    getJobStatus: async (id) => ({ id, status: "cancelled", error: null }),
    getJob: async () => cancelledJob,
  };

  await assert.rejects(
    () => waitForJob(client, "4003", { pollIntervalMs: 10 }),
    (error) => {
      assert.ok(error instanceof YirJobError);
      assert.equal(error.code, "YIR_JOB_CANCELLED");
      assert.deepEqual(error.job, cancelledJob);
      return true;
    },
  );

  const directResult = await waitForJob(client, "4003", {
    pollIntervalMs: 10,
    throwOnFailure: false,
  });
  assert.equal(directResult.status, "cancelled");
});

test("waitForJob throws YirTimeoutError when timeout expires", async () => {
  const client = {
    getJobStatus: async (id) => ({ id, status: "running", error: null }),
    getJob: async (id) => ({ id, object: "job", status: "running", error: null, created_at: 1 }),
  };

  await assert.rejects(
    () => waitForJob(client, "5001", { pollIntervalMs: 30, timeoutMs: 50 }),
    (error) => {
      assert.ok(error instanceof YirTimeoutError);
      assert.equal(error.jobId, "5001");
      assert.equal(error.timeoutMs, 50);
      assert.equal(error.lastStatus?.status, "running");
      return true;
    },
  );
});

test("waitForJob aborts an in-flight getJobStatus request when timeout expires", async () => {
  let requestSignal;
  const client = {
    getJobStatus: async (_id, options) => {
      requestSignal = options.signal;
      return new Promise(() => {});
    },
    getJob: async () => ({}),
  };

  await assert.rejects(
    () => waitForJob(client, "5002", { timeoutMs: 20 }),
    (error) => error instanceof YirTimeoutError && error.jobId === "5002",
  );
  assert.equal(requestSignal.aborted, true);
});

test("waitForJob respects AbortSignal", async () => {
  const client = {
    getJobStatus: async (id) => ({
      id,
      status: "running",
      error: null,
    }),
    getJob: async () => ({}),
  };

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);

  await assert.rejects(
    () => waitForJob(client, "6001", { pollIntervalMs: 50, signal: controller.signal }),
    /aborted|AbortError/,
  );
});

test("createNodeYirClient provides client.waitForJob convenience method", async () => {
  const mockFetch = async () => {
    return new Response(
      JSON.stringify({
        id: "7001",
        object: "job",
        status: "succeeded",
        model: "openai/gpt-image-2",
        error: null,
        created_at: 1785974400,
        completed_at: 1785974405,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const client = createNodeYirClient({
    apiKey: "yir_mock_key",
    fetch: mockFetch,
  });

  const job = await client.waitForJob("7001", { pollIntervalMs: 10 });
  assert.equal(job.id, "7001");
  assert.equal(job.status, "succeeded");
});

test("getJobStatus validates returned id and accepts newer statuses over HTTP transport", async () => {
  for (const invalidBody of [
    { id: "wrong_id", status: "running", error: null },
    { id: "8001", status: "", error: null },
    { id: "8001", status: 7, error: null },
    null,
    "not_an_object",
  ]) {
    const client = createNodeYirClient({
      apiKey: "test_key",
      baseURL: "https://example.com",
      fetch: async () => new Response(JSON.stringify(invalidBody), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    });
    await assert.rejects(
      () => client.getJobStatus("8001"),
      /response_invalid/,
    );
  }

  for (const validStatus of ["queued", "running", "delivering", "succeeded", "failed", "cancelled", "pending_review"]) {
    const client = createNodeYirClient({
      apiKey: "test_key",
      baseURL: "https://example.com",
      fetch: async () => new Response(JSON.stringify({ id: "8001", status: validStatus, error: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    });
    const result = await client.getJobStatus("8001");
    assert.equal(result.id, "8001");
    assert.equal(result.status, validStatus);
  }
});

test("pollDelayMs backs off from 5s to 10s to 20s", () => {
  const cases = [[0, 5000], [5, 5000], [6, 10000], [11, 10000], [12, 20000], [500, 20000]];
  for (const [poll, expected] of cases) assert.equal(pollDelayMs(poll), expected, `poll ${poll}`);
});

test("waitForJob waits with the default backoff when no interval is set", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let polls = 0;
  const client = {
    getJobStatus: async () => ({ id: "8001", status: ++polls < 3 ? "running" : "succeeded" }),
    getJob: async () => ({ id: "8001", object: "job", model: "m", status: "succeeded" }),
  };
  const pending = waitForJob(client, "8001", { timeoutMs: 0 });
  for (let tick = 0; tick < 2; tick += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(4999);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(polls, tick + 1, "must not poll before 5s");
    t.mock.timers.tick(1);
  }
  assert.equal((await pending).status, "succeeded");
  assert.equal(polls, 3);
});

test("waitForJob keeps polling through a status newer than this SDK", async () => {
  let polls = 0;
  const seen = [];
  const client = {
    getJobStatus: async (id) => ({ id, status: ++polls < 3 ? "pending_review" : "succeeded", error: null }),
    getJob: async (id) => ({ id, object: "job", status: "succeeded", error: null, created_at: 1 }),
  };
  assert.equal(isTerminalJobStatus("pending_review"), false);
  const job = await waitForJob(client, "9001", { pollIntervalMs: 1, onPoll: status => seen.push(status.status) });
  assert.equal(job.status, "succeeded");
  assert.deepEqual(seen, ["pending_review", "pending_review", "succeeded"]);
});

test("waitForJob waits out 429 responses per Retry-After, then gives up", async () => {
  const limitedError = () => new YirAPIError({ message: "slow down", status: 429, code: "YIR_RATE_LIMITED", retryable: true, retryAfterMs: 1 });
  let limited = 2;
  let calls = 0;
  const client = {
    getJobStatus: async () => {
      calls += 1;
      if (calls <= limited) throw limitedError();
      return { id: "1001", status: "succeeded", error: null };
    },
    getJob: async () => ({ id: "1001", status: "succeeded" }),
  };
  const job = await waitForJob(client, "1001", { pollIntervalMs: 1, statusWaitSeconds: 0 });
  assert.equal(job.status, "succeeded");
  assert.equal(calls, 3);

  calls = 0;
  limited = 100;
  await assert.rejects(() => waitForJob(client, "1001", { pollIntervalMs: 1, statusWaitSeconds: 0 }), (error) => error instanceof YirAPIError && error.status === 429);
  assert.equal(calls, 6);
});

test("node transport exposes Retry-After on 429 errors", async () => {
  const transport = createNodeHttpTransport({
    apiKey: "test-key",
    fetch: async () => new Response(JSON.stringify({ error: { code: "YIR_RATE_LIMITED", message: "slow down", retryable: true } }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "3" },
    }),
  });
  await assert.rejects(() => transport({ method: "GET", path: "/v1/jobs/1001/status" }), (error) => error instanceof YirAPIError && error.code === "YIR_RATE_LIMITED" && error.retryAfterMs === 3000);
});

test("API and Job errors carry doc_url and put it in the message", async () => {
  const docUrl = "https://yir.ai/docs/models/klingai/kling-2-6#parameters";
  const transport = createNodeHttpTransport({
    apiKey: "yir_test_key",
    fetch: async () => new Response(JSON.stringify({
      error: { code: "YIR_INVALID_REQUEST", message: "parameters.resolution is not supported.", retryable: false, action: "fix_request", doc_url: docUrl },
      request_id: "req_doc",
    }), { status: 400, headers: { "Content-Type": "application/json" } }),
  });
  await assert.rejects(
    () => transport({ method: "POST", path: "/v1/videos/quotes", body: {} }),
    (error) => {
      assert.ok(error instanceof YirAPIError);
      assert.equal(error.docUrl, docUrl);
      assert.equal(error.message, `parameters.resolution is not supported. (see ${docUrl})`);
      return true;
    },
  );

  const jobDocUrl = "https://yir.ai/docs/production/error-codes#yir_content_rejected";
  const failedJob = {
    id: "4002", object: "job", status: "failed", model: "bytedance/seedance-2.0-mini",
    error: { code: "YIR_CONTENT_REJECTED", message: "Content safety checks rejected the input or generated output.", retryable: false, action: "modify_input", doc_url: jobDocUrl },
    created_at: 1785974400, completed_at: 1785974420,
  };
  const client = { getJobStatus: async (id) => ({ id, status: "failed", error: failedJob.error }), getJob: async () => failedJob };
  await assert.rejects(
    () => waitForJob(client, "4002", { pollIntervalMs: 10 }),
    (error) => {
      assert.ok(error instanceof YirJobError);
      assert.equal(error.docUrl, jobDocUrl);
      assert.ok(error.message.endsWith(`(see ${jobDocUrl})`));
      return true;
    },
  );
});
