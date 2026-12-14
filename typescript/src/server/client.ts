import { PACKAGE_VERSION } from "./package-version.js";
import { validateGeneration, YirSDKValidationError } from "../shared/standard.js";
import { modelContractPath, modelDetailPath, parseModelContractCatalog, parseModelContractDetail, parseModelDetail, type ModelContractCatalog, type ModelContractDetail, type ModelDetail } from "../shared/catalog.js";
import { validateQuoteBatchResponse, validateQuoteResponse } from "../shared/quote.js";
import { cancelDemoJob, createDemoJob, demoJobNextChangeMs, demoScenario, getDemoJob, getDemoJobStatus, isDemoJobID, validateDemoOptions, type YirDemoOptions } from "../shared/demo.js";
import { createFileClient } from "./files.js";
import type { YirFileClient } from "./files.js";
import type {
  GenerationOperation,
  Standard3DGenerationRequest,
  Standard3DQuoteRequest,
  StandardImageGenerationRequest,
  StandardImageQuoteRequest,
  StandardMusicGenerationRequest,
  StandardMusicQuoteRequest,
  StandardVideoGenerationRequest,
  StandardVideoQuoteRequest,
} from "../shared/standard.js";

export type { JobStatus, JobCancellation, JobStatusResponse, YirErrorCode, YirErrorAction, YirPublicError, YirProviderError, JobResultFile, JobResultFileFidelity, JobResultContentSafety, ComputeCharge, Job, QuotePrice, Quote, QuoteBatchRequestItem, QuoteBatchItem, QuoteBatch } from "../shared/types.js";
import type { JobStatus, JobStatusResponse, Job, Quote, YirErrorAction, YirPublicError, QuoteBatchRequestItem, QuoteBatch } from "../shared/types.js";

export type YirTransportRequest = {
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  /**
   * "manual" asks the transport to return a 3xx as `{ status, location }`
   * without following it or sending credentials to the target. Transports that
   * ignore it make redirect-only calls fail closed.
   */
  readonly redirect?: "manual";
  /**
   * Milliseconds the Gateway may deliberately hold this request (status long
   * polling). Transports with a per-request limit extend it by this amount.
   */
  readonly holdMs?: number;
};

/** Result of a `redirect: "manual"` request that received a 3xx response. */
export type YirTransportRedirect = { readonly status: number; readonly location: string | null };

export type YirTransport = <Response>(request: YirTransportRequest) => Promise<Response>;

export type YirRequestOptions = {
  readonly signal?: AbortSignal;
};

/** Wallet snapshot; available/total can be negative after actual-cost settlement. */
export type Balance = {
  readonly object: "balance";
  readonly currency: "USD";
  readonly available_amount: string;
  readonly held_amount: string;
  readonly total_amount: string;
};

function parseBalance(value: unknown): Balance {
  const balance = value as Balance | null;
  const amount = (value: unknown, signed: boolean) => typeof value === "string" &&
    (signed ? /^-?[0-9]+(?:\.[0-9]+)?$/ : /^[0-9]+(?:\.[0-9]+)?$/).test(value);
  if (!balance || balance.object !== "balance" || balance.currency !== "USD" ||
    !amount(balance.available_amount, true) || !amount(balance.held_amount, false) || !amount(balance.total_amount, true)) {
    throw new Error("balance_response_invalid");
  }
  return balance;
}

/** A failed submit can already have been accepted. Retry the original body with this key. */
export type YirSubmissionError = Error & { readonly idempotencyKey: string };

function submissionError(cause: unknown, key: string, signal?: AbortSignal): YirSubmissionError {
  // Preserve APIError/AbortError identity for existing callers. A frozen custom
  // transport error remains accessible through cause instead of losing the key.
  // Reused errors (for example an abort reason) must not overwrite an earlier key.
  // Another submit's uncertain error (for example used as this call's abort reason)
  // must not hand back its key: recovering with it would replay that other request.
  if (cause instanceof YirSubmissionUncertainError) {
    return cause.idempotencyKey === key ? cause : new YirSubmissionUncertainError(key, cause);
  }
  // An abort reason says nothing about the Gateway's answer: the submit may already
  // have been sent. Only the platform's own abort and timeout keep their identity.
  if (signal?.aborted && cause === signal.reason && !isPlatformAbort(cause)) {
    return new YirSubmissionUncertainError(key, cause);
  }
  const error = cause instanceof Error && Object.isExtensible(cause) && !("idempotencyKey" in cause)
    ? cause : new Error("job_submit_failed", { cause });
  Object.defineProperty(error, "idempotencyKey", { value: key, configurable: true });
  return error as YirSubmissionError;
}

// The default reason of AbortController.abort() and AbortSignal.timeout().
function isPlatformAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

export type YirJobStatusOptions = YirRequestOptions & {
  /**
   * Long polling: whole seconds (0-30) the Gateway may hold the query until the
   * status changes. A terminal Job answers at once. Defaults to 0.
   */
  readonly waitSeconds?: number;
};

export type YirClient = YirFileClient & {
  getBalance(options?: YirRequestOptions): Promise<Balance>;
  readonly modelContracts?: ModelContractCatalog;
  getModelContracts(options?: YirRequestOptions): Promise<ModelContractCatalog>;
  getModelContract(model: string, options?: YirRequestOptions): Promise<ModelContractDetail>;
  getModel(model: string, options?: YirRequestOptions): Promise<ModelDetail>;
  quoteImage(request: StandardImageQuoteRequest, options?: YirRequestOptions): Promise<Quote>;
  quoteBatch(requests: readonly QuoteBatchRequestItem[], options?: YirRequestOptions): Promise<QuoteBatch>;
  submitImage(request: StandardImageGenerationRequest, idempotencyKey?: string, options?: YirRequestOptions): Promise<Job>;
  quoteVideo(request: StandardVideoQuoteRequest, options?: YirRequestOptions): Promise<Quote>;
  submitVideo(request: StandardVideoGenerationRequest, idempotencyKey?: string, options?: YirRequestOptions): Promise<Job>;
  /** Quotes a music, sound-effect or text-to-speech request (POST /v1/audio/quotes). */
  quoteAudio(request: StandardMusicQuoteRequest, options?: YirRequestOptions): Promise<Quote>;
  /** Submits a music, sound-effect or text-to-speech Job (POST /v1/audio/generations). */
  submitAudio(request: StandardMusicGenerationRequest, idempotencyKey?: string, options?: YirRequestOptions): Promise<Job>;
  /** Original name of quoteAudio; calls the permanent legacy path /v1/music/quotes with identical behavior. */
  quoteMusic(request: StandardMusicQuoteRequest, options?: YirRequestOptions): Promise<Quote>;
  /** Original name of submitAudio; calls the permanent legacy path /v1/music/generations with identical behavior. */
  submitMusic(request: StandardMusicGenerationRequest, idempotencyKey?: string, options?: YirRequestOptions): Promise<Job>;
  /** Quotes a 3D request (POST /v1/3d/quotes). */
  quote3D(request: Standard3DQuoteRequest, options?: YirRequestOptions): Promise<Quote>;
  /** Submits a 3D Job (POST /v1/3d/generations); the result is one glb file whose measured triangle count is `faces`. Demo mode has no 3D sample and throws `demo_operation_unsupported`. */
  submit3D(request: Standard3DGenerationRequest, idempotencyKey?: string, options?: YirRequestOptions): Promise<Job>;
  getJob(id: string, options?: YirRequestOptions): Promise<Job>;
  getJobStatus(id: string, options?: YirJobStatusOptions): Promise<JobStatusResponse>;
  /**
   * Requests cancellation and resolves with the Job's latest state. A Job that
   * already succeeded or failed cannot be cancelled (409 `YIR_JOB_NOT_CANCELLABLE`);
   * it is returned as it ended instead of rejecting. Resolving therefore does not
   * mean the Job was cancelled: read `status` and `cancellation`.
   * Active demo Jobs reject with `demo_cancel_unsupported`; use the cancel scenario.
   */
  cancelJob(id: string, options?: YirRequestOptions): Promise<Job>;
};

export type YirClientOptions = {
  /**
   * Demo mode: submits are quoted by the Gateway (free, with the same parameter
   * checks as a submit) but never sent, and return a demo Job that goes from
   * queued to a DEMO-badged sample result without charge. Quotes, files and
   * account calls still use the Gateway. The submit returns the quote's full
   * parameter echo; later reads keep only n, aspect_ratio, resolution and
   * duration, which the lightweight ID format encodes. Demo Job IDs start with `demo_` and are
   * answered locally by every client, demo mode or not. When omitted,
   * `YIR_DEMO=1` or `YIR_DEMO=true` turns it on where a process environment exists.
   */
  readonly demo?: boolean | YirDemoOptions;
};

/**
 * Transport-neutral Standard API client. Authentication stays in the injected
 * transport, so browser UI code never needs to receive an API Key secret.
 */
// Servers often build a client per request; one demo notice per process is enough.
let demoNoticeShown = false;

export function createYirClient(transport: YirTransport, catalog?: ModelContractCatalog, clientOptions: YirClientOptions = {}): YirClient {
  const localCatalog = catalog === undefined ? undefined : parseModelContractCatalog(catalog);
  const envDemo = getEnv("YIR_DEMO")?.trim().toLowerCase();
  const demoOption = clientOptions.demo ?? (envDemo === "1" || envDemo === "true");
  const demo = demoOption === true ? {} : demoOption || undefined;
  if (demo) {
    validateDemoOptions(demo);
    if (!demoNoticeShown) {
      demoNoticeShown = true;
      console.warn("[yir] demo mode: submits return DEMO Jobs and are not sent to the Gateway; nothing is charged.");
    }
  }
  // Demo submits stop after the quote and never reach the generations path.
  const demoSubmit = (quotePath: string, operation: GenerationOperation, request: { readonly input: { readonly prompt?: string }; readonly webhook_url?: string; readonly max_cost?: string }, key: string, options?: YirRequestOptions) =>
    Promise.resolve().then(async () => {
      const { webhook_url: _webhook, max_cost: _cost, ...quoteRequest } = request;
      const quote = await transport<Quote>({
        method: "POST",
        path: quotePath,
        body: quoteRequest,
        ...(options?.signal ? { signal: options.signal } : {}),
      }).then(value => validateQuoteResponse(value, quoteRequest as StandardImageQuoteRequest, operation, localCatalog));
      const scenario = demoScenario(request, demo!);
      if (scenario === "reject") {
        throw new YirAPIError({ message: "Demo submit rejected by the reject scenario.", status: 422, code: "YIR_INPUT_REJECTED", retryable: false });
      }
      return createDemoJob(quote, scenario);
    }).catch(error => { throw submissionError(error, key, options?.signal); });
  // Audio requests (music, sound effects, speech) share one contract; path picks /v1/audio or the legacy /v1/music.
  const quoteAudioAt = (path: string, request: StandardMusicQuoteRequest, options?: YirRequestOptions) => {
    options?.signal?.throwIfAborted();
    validateGeneration("generate_music", request);
    return transport<Quote>({
      method: "POST",
      path,
      body: request,
      ...(options?.signal ? { signal: options.signal } : {}),
    }).then(value => validateQuoteResponse(value, request, "generate_music", localCatalog));
  };
  const submitAudioAt = (path: string, request: StandardMusicGenerationRequest, idempotencyKey?: string, options?: YirRequestOptions) => {
    options?.signal?.throwIfAborted();
    const key = idempotencyKey === undefined ? crypto.randomUUID() : idempotencyKey.trim();
    if (!key || (idempotencyKey !== undefined && /[\r\n]/.test(idempotencyKey))) throw new Error("idempotency_key_invalid");
    validateGeneration("generate_music", request);
    if (demo) return demoSubmit(path.replace(/generations$/, "quotes"), "generate_music", request, key, options);
    return Promise.resolve().then(() => transport<Job>({
      method: "POST",
      path,
      ...(options?.signal ? { signal: options.signal } : {}),
      headers: { "Idempotency-Key": key },
      body: request,
    })).then(validateSubmittedJob).catch(error => { throw submissionError(error, key, options?.signal); });
  };
  return {
    ...createFileClient(transport),
    modelContracts: localCatalog,
    getBalance(options) {
      options?.signal?.throwIfAborted();
      return transport<unknown>({ method: "GET", path: "/v1/balance",
        ...(options?.signal ? { signal: options.signal } : {}),
      }).then(parseBalance);
    },
    getModelContracts(options) {
      options?.signal?.throwIfAborted();
      return transport<unknown>({
        method: "GET", path: "/v1/models?include=parameters",
        ...(options?.signal ? { signal: options.signal } : {}),
      }).then(parseModelContractCatalog);
    },
    async getModelContract(model, options) {
      options?.signal?.throwIfAborted();
      const value = await transport<unknown>({
        method: "GET", path: modelContractPath(model),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      return parseModelContractDetail(value, model);
    },
    async getModel(model, options) {
      options?.signal?.throwIfAborted();
      const value = await transport<unknown>({
        method: "GET", path: modelDetailPath(model),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      return parseModelDetail(value, model);
    },
    quoteImage(request, options) {
      options?.signal?.throwIfAborted();
      validateGeneration("generate_image", request);
      return transport<Quote>({
        method: "POST",
        path: "/v1/images/quotes",
        body: request,
        ...(options?.signal ? { signal: options.signal } : {}),
      }).then(value => validateQuoteResponse(value, request, "generate_image", localCatalog));
    },
    quoteBatch(requests, options) {
      options?.signal?.throwIfAborted();
      if (requests.length < 1 || requests.length > 20) throw new Error("quote_batch_request_invalid");
      return transport<unknown>({
        method: "POST",
        path: "/v1/quotes",
        body: { requests },
        ...(options?.signal ? { signal: options.signal } : {}),
      }).then(value => validateQuoteBatchResponse(value, requests, localCatalog));
    },
    submitImage(request, idempotencyKey, options) {
      options?.signal?.throwIfAborted();
      const key = idempotencyKey === undefined ? crypto.randomUUID() : idempotencyKey.trim();
      if (!key || (idempotencyKey !== undefined && /[\r\n]/.test(idempotencyKey))) throw new Error("idempotency_key_invalid");
      validateGeneration("generate_image", request);
      if (demo) return demoSubmit("/v1/images/quotes", "generate_image", request, key, options);
      return Promise.resolve().then(() => transport<Job>({
        method: "POST",
        path: "/v1/images/generations",
        ...(options?.signal ? { signal: options.signal } : {}),
        headers: { "Idempotency-Key": key },
        body: request,
      })).then(validateSubmittedJob).catch(error => { throw submissionError(error, key, options?.signal); });
    },
    quoteVideo(request, options) {
      options?.signal?.throwIfAborted();
      validateGeneration("generate_video", request);
      return transport<Quote>({
        method: "POST",
        path: "/v1/videos/quotes",
        body: request,
        ...(options?.signal ? { signal: options.signal } : {}),
      }).then(value => validateQuoteResponse(value, request, "generate_video", localCatalog));
    },
    submitVideo(request, idempotencyKey, options) {
      options?.signal?.throwIfAborted();
      const key = idempotencyKey === undefined ? crypto.randomUUID() : idempotencyKey.trim();
      if (!key || (idempotencyKey !== undefined && /[\r\n]/.test(idempotencyKey))) throw new Error("idempotency_key_invalid");
      validateGeneration("generate_video", request);
      if (demo) return demoSubmit("/v1/videos/quotes", "generate_video", request, key, options);
      return Promise.resolve().then(() => transport<Job>({
        method: "POST",
        path: "/v1/videos/generations",
        ...(options?.signal ? { signal: options.signal } : {}),
        headers: { "Idempotency-Key": key },
        body: request,
      })).then(validateSubmittedJob).catch(error => { throw submissionError(error, key, options?.signal); });
    },
    quoteAudio(request, options) {
      return quoteAudioAt("/v1/audio/quotes", request, options);
    },
    submitAudio(request, idempotencyKey, options) {
      return submitAudioAt("/v1/audio/generations", request, idempotencyKey, options);
    },
    quoteMusic(request, options) {
      return quoteAudioAt("/v1/music/quotes", request, options);
    },
    submitMusic(request, idempotencyKey, options) {
      return submitAudioAt("/v1/music/generations", request, idempotencyKey, options);
    },
    quote3D(request, options) {
      options?.signal?.throwIfAborted();
      validateGeneration("generate_3d", request);
      return transport<Quote>({
        method: "POST",
        path: "/v1/3d/quotes",
        body: request,
        ...(options?.signal ? { signal: options.signal } : {}),
      }).then(value => validateQuoteResponse(value, request, "generate_3d", localCatalog));
    },
    submit3D(request, idempotencyKey, options) {
      options?.signal?.throwIfAborted();
      const key = idempotencyKey === undefined ? crypto.randomUUID() : idempotencyKey.trim();
      if (!key || (idempotencyKey !== undefined && /[\r\n]/.test(idempotencyKey))) throw new Error("idempotency_key_invalid");
      validateGeneration("generate_3d", request);
      // Demo mode never sends a submit and has no 3D sample to return.
      if (demo) throw new Error("demo_operation_unsupported");
      return Promise.resolve().then(() => transport<Job>({
        method: "POST",
        path: "/v1/3d/generations",
        ...(options?.signal ? { signal: options.signal } : {}),
        headers: { "Idempotency-Key": key },
        body: request,
      })).then(validateSubmittedJob).catch(error => { throw submissionError(error, key, options?.signal); });
    },
    getJob(id, options) {
      options?.signal?.throwIfAborted();
      const normalizedID = id.trim();
      if (!isValidJobID(normalizedID)) throw new Error("job_id_invalid");
      if (isDemoJobID(normalizedID)) return Promise.resolve(getDemoJob(normalizedID));
      const request: { method: "GET"; path: string; signal?: AbortSignal } = {
        method: "GET",
        path: `/v1/jobs/${normalizedID}`,
      };
      if (options?.signal !== undefined) {
        request.signal = options.signal;
      }
      return transport<Job>(request).then(job => {
        if (typeof job !== "object" || job === null || job.id !== normalizedID || !validJobStatus(job.status)) {
          throw new Error("response_invalid");
        }
        return job;
      });
    },
    getJobStatus(id, options) {
      options?.signal?.throwIfAborted();
      const normalizedID = id.trim();
      if (!isValidJobID(normalizedID)) throw new Error("job_id_invalid");
      const waitSeconds = options?.waitSeconds ?? 0;
      if (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > MAX_STATUS_WAIT_SECONDS) {
        throw new Error("wait_invalid");
      }
      if (isDemoJobID(normalizedID)) {
        // Hold like the Gateway: until the next status change or the wait ends.
        const hold = Math.min(waitSeconds * 1000, demoJobNextChangeMs(normalizedID) ?? 0);
        return (hold > 0 ? sleep(hold, options?.signal) : Promise.resolve()).then(() => getDemoJobStatus(normalizedID));
      }
      const request: { method: "GET"; path: string; signal?: AbortSignal; holdMs?: number } = {
        method: "GET",
        path: `/v1/jobs/${normalizedID}/status${waitSeconds > 0 ? `?wait=${waitSeconds}` : ""}`,
      };
      if (waitSeconds > 0) {
        request.holdMs = waitSeconds * 1000;
      }
      if (options?.signal !== undefined) {
        request.signal = options.signal;
      }
      return transport<JobStatusResponse>(request).then(status => {
        if (typeof status !== "object" || status === null || status.id !== normalizedID || !validJobStatus(status.status)) {
          throw new Error("response_invalid");
        }
        return status;
      });
    },
    cancelJob(id, options) {
      options?.signal?.throwIfAborted();
      const normalizedID = id.trim();
      if (!isValidJobID(normalizedID)) throw new Error("job_id_invalid");
      if (isDemoJobID(normalizedID)) {
        return Promise.resolve().then(() => cancelDemoJob(normalizedID) ?? getDemoJob(normalizedID));
      }
      const signal = options?.signal ? { signal: options.signal } : {};
      return transport<Job>({ method: "POST", path: `/v1/jobs/${normalizedID}/cancel`, ...signal }).catch(error => {
        // A Job that already succeeded or failed cannot be cancelled; return it as it ended.
        if (error instanceof YirAPIError && error.status === 409 && error.code === "YIR_JOB_NOT_CANCELLABLE") {
          return transport<Job>({ method: "GET", path: `/v1/jobs/${normalizedID}`, ...signal });
        }
        throw error;
      }).then(job => {
        if (typeof job !== "object" || job === null || job.id !== normalizedID || !validJobStatus(job.status)) {
          throw new Error("response_invalid");
        }
        return job;
      });
    },
  };
}

export const DEFAULT_GATEWAY_BASE_URL = "https://gateway.yir.ai";

// The build derives PACKAGE_VERSION from package.json; tests enforce parity.
export const DEFAULT_USER_AGENT = `@yir-ai/sdk/${PACKAGE_VERSION}`;
export const DEFAULT_POLL_TIMEOUT_MS = 300000;
/** Consecutive 429 responses `waitForJob` waits out before throwing. */
const MAX_RATE_LIMIT_RETRIES = 5;
/** Default long-poll hold of `waitForJob` status queries. */
export const DEFAULT_STATUS_WAIT_SECONDS = 20;
/** The Gateway's cap for the status `wait` query parameter. */
export const MAX_STATUS_WAIT_SECONDS = 30;
/** Default per-request limit of the Node transport, matching the Go SDK's HTTP client. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30000;

// The timeout also covers reading the response body, which shares this signal.
function requestSignal(signal: AbortSignal | undefined, timeoutMs: number, holdMs = 0): AbortSignal | undefined {
  if (timeoutMs === 0 || timeoutMs === Infinity) return signal;
  const timeout = AbortSignal.timeout(timeoutMs + holdMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// Same check as the Go SDK. An invalid body after a submit is an unknown
// outcome: recover with the same request and idempotency key.
function validateSubmittedJob(job: Job): Job {
  if (typeof job !== "object" || job === null || !isValidJobID(job.id) || !validJobStatus(job.status)) {
    throw new Error("response_invalid");
  }
  return job;
}

/**
 * Job IDs are opaque; any non-empty ID that is safe as one URL path segment is
 * accepted, so a new server ID format needs no SDK release.
 */
export function isValidJobID(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id !== "." && id !== ".." && (id.length <= 64 || isDemoJobID(id)) && !/[\s/?#%\\\u0000-\u001f\u007f]/.test(id);
}

export const TERMINAL_JOB_STATUSES = Object.freeze(["succeeded", "failed", "cancelled"] as const);

// Statuses newer than this SDK are accepted as in progress, so waitForJob keeps
// polling and a newer status never hides an accepted Job ID.
function validJobStatus(status: unknown): status is JobStatus {
  return typeof status === "string" && status.trim() !== "";
}

/**
 * Recommended delay after a status query for one Job. `poll` is the zero-based index
 * of the query that just completed (0 after the first):
 * 5s for the first 30 seconds, 10s until about 90 seconds, then 20s.
 * Durable workflows can reuse it with their own timers.
 */
export function pollDelayMs(poll: number): number {
  if (poll < 6) return 5000;
  if (poll < 12) return 10000;
  return 20000;
}

export function isTerminalJobStatus(status: JobStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}

export class YirAPIError extends Error {
  /** Present when this error came from a submit. Not included in log/JSON serialization. */
  declare readonly idempotencyKey?: string;
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly action?: YirErrorAction;
  readonly requestId?: string;
  readonly details?: unknown;
  /** Link to the Yir docs that explain this error and how to fix it. Also appended to `message`. */
  readonly docUrl?: string;
  /** Retry-After delay of a 429 `YIR_RATE_LIMITED` response, the time until a 403 `YIR_ACCOUNT_RESTRICTED` account may submit again, or the time to wait after a retryable 422 `YIR_NO_EXECUTABLE_ROUTE` while every channel that supports the request is down, when present. */
  readonly retryAfterMs?: number;

  constructor(params: {
    message: string;
    status: number;
    code?: string;
    retryable?: boolean;
    action?: YirErrorAction;
    requestId?: string;
    details?: unknown;
    docUrl?: string;
    retryAfterMs?: number;
  }) {
    super(params.docUrl ? `${params.message} (see ${params.docUrl})` : params.message);
    this.name = "YirAPIError";
    this.status = params.status;
    // Same fallback as the Go SDK; the HTTP status stays in `status`.
    this.code = params.code || "http_error";
    this.retryable = params.retryable ?? false;
    this.action = params.action;
    this.requestId = params.requestId;
    this.details = params.details;
    this.docUrl = params.docUrl;
    this.retryAfterMs = params.retryAfterMs;
  }
}

/**
 * A generation submit failed after at least one attempt whose outcome is unknown:
 * a network error, a response cut off while reading it, or HTTP 502/503/504.
 * That attempt may have created a Job that runs and is billed, even though
 * `cause` (the last attempt's error, such as a 429 or 402 `YirAPIError` rejecting
 * the automatic retry) reads like a rejection. Do not treat it as not accepted:
 * resubmit the exact request with `idempotencyKey`, and Yir replays the original
 * Job if one was created.
 */
export class YirSubmissionUncertainError extends Error {
  /** Not included in log/JSON serialization. */
  declare readonly idempotencyKey: string;

  constructor(idempotencyKey: string, cause: unknown) {
    super("submission_outcome_uncertain", { cause });
    this.name = "YirSubmissionUncertainError";
    Object.defineProperty(this, "idempotencyKey", { value: idempotencyKey, configurable: true });
  }
}

/**
 * Whether a submit error proves that this call created no Job and left the
 * idempotency key unused, so you can release your own reservation (refund, slot)
 * without reading the Job. True for a request the SDK refused before sending
 * (`YirSDKValidationError`) and for a 4xx rejection the Gateway answered with a
 * Yir error code. False for everything else: `YirSubmissionUncertainError`,
 * network errors, 5xx, 408 and an unreadable response (a Job may exist; resubmit
 * with the same key), 409 `YIR_IDEMPOTENCY_CONFLICT` (the key already belongs to
 * another request's Job), `YIR_JOB_NOT_FOUND` (the Job was created but could not
 * be read back) and responses that carry no Yir error code.
 *
 * It describes this call only. If an earlier call with the same key ended with
 * an unknown outcome, that call may have created a Job even though this one was
 * rejected before admission (for example by a rate limit).
 *
 * A custom transport passed to `createYirClient` must throw `YirAPIError` only for
 * a response the Gateway returned; this check trusts it.
 */
export function isSubmissionNotAccepted(error: unknown): boolean {
  // Submit wraps a frozen or reused error object; the rejection is then its cause.
  if (error instanceof Error && error.message === "job_submit_failed" && "idempotencyKey" in error) {
    const key = (error as YirSubmissionError).idempotencyKey;
    error = error.cause;
    // A cause keyed to another submit (another call's error reused as this call's
    // abort reason or thrown by an adapter) is not this call's answer.
    if (error instanceof Error && "idempotencyKey" in error && (error as YirSubmissionError).idempotencyKey !== key) return false;
  }
  if (error instanceof YirSDKValidationError) return true;
  // 408 may have reached admission; a Job-not-found answer can only follow a created Job.
  return error instanceof YirAPIError && error.code.startsWith("YIR_") &&
    error.status >= 400 && error.status < 500 && error.status !== 408 &&
    error.code !== "YIR_IDEMPOTENCY_CONFLICT" && error.code !== "YIR_JOB_NOT_FOUND";
}

/**
 * Converts a decimal USD amount from the API, such as `total_charged_by_yir`
 * "0.0325", to millionths of a dollar for ledgers that store integers. Throws
 * `amount_invalid` for anything but a plain decimal with at most six fraction
 * digits, rather than rounding.
 */
export function usdMicros(amount: string): bigint {
  if (typeof amount !== "string" || !/^[0-9]{1,13}(\.[0-9]{1,6})?$/.test(amount)) throw new Error("amount_invalid");
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole + fraction.padEnd(6, "0"));
}

export class YirJobError extends Error {
  readonly job: Job;
  readonly code: string;
  /** Link to the Yir docs that explain the Job's error and how to fix it. Also appended to `message`. */
  readonly docUrl?: string;
  readonly action?: YirErrorAction;
  readonly retryable: boolean;

  constructor(job: Job) {
    const providerError = job.error?.provider_error;
    const detail = (job.error?.message ?? (job.status === "cancelled" ? "Job was cancelled" : "Job execution failed"))
      + (providerError ? ` (${providerError.provider}: ${providerError.message})` : "");
    const docUrl = job.error?.doc_url || undefined;
    super(`Job ${job.id} ended with status '${job.status}': ${detail}` + (docUrl ? ` (see ${docUrl})` : ""));
    this.name = "YirJobError";
    this.docUrl = docUrl;
    this.job = job;
    this.code = job.error?.code ?? (job.status === "cancelled" ? "YIR_JOB_CANCELLED" : "YIR_EXECUTION_FAILED");
    this.action = job.error?.action;
    this.retryable = job.error?.retryable ?? false;
  }
}

export class YirTimeoutError extends Error {
  readonly jobId: string;
  readonly timeoutMs: number;
  readonly lastStatus?: JobStatusResponse;

  constructor(jobId: string, timeoutMs: number, lastStatus?: JobStatusResponse) {
    super(`Timed out after ${timeoutMs}ms waiting for job ${jobId}`);
    this.name = "YirTimeoutError";
    this.jobId = jobId;
    this.timeoutMs = timeoutMs;
    this.lastStatus = lastStatus;
  }
}

export type WaitForJobOptions = {
  /**
   * Fixed interval in milliseconds between polling attempts.
   * Defaults to the `pollDelayMs` backoff (5s, then 10s, then 20s).
   */
  readonly pollIntervalMs?: number;
  /**
   * Seconds the Gateway may hold each status query until the status changes.
   * Defaults to 20; 0 disables long polling and uses only `pollIntervalMs`/backoff.
   */
  readonly statusWaitSeconds?: number;
  /**
   * Maximum wait time in milliseconds before timing out.
   * Defaults to 300000 (5 minutes). Set to 0 or Infinity to disable timeout.
   */
  readonly timeoutMs?: number;
  /**
   * Callback invoked immediately after each poll response is received.
   */
  readonly onPoll?: (status: JobStatusResponse) => void | Promise<void>;
  /**
   * Whether to throw a YirJobError if the job completes with 'failed' or 'cancelled' status.
   * Defaults to true. If set to false, returns the terminal Job object instead of throwing.
   */
  readonly throwOnFailure?: boolean;
  /**
   * Optional AbortSignal to cancel polling.
   */
  readonly signal?: AbortSignal;
};

/** One `pollJob` result: the light status while the Job runs, the full Job once it ended. */
export type PolledJob =
  | { readonly done: false; readonly status: JobStatusResponse }
  | { readonly done: true; readonly job: Job };

/**
 * Checks a Job once, for callers that schedule their own polling (a durable
 * workflow or job runner) instead of awaiting `waitForJob`. Reads the light
 * status and, only when that is terminal, the full Job. `waitSeconds` long-polls
 * like `getJobStatus`. Adds no polling loop or backoff of its own (the transport's bounded retry of network failures and 502/503/504 still applies) and never throws for a failed or cancelled Job.
 */
export async function pollJob(
  client: Pick<YirClient, "getJob" | "getJobStatus">,
  jobId: string,
  options: YirJobStatusOptions = {},
): Promise<PolledJob> {
  const status = await client.getJobStatus(jobId, options);
  if (!isTerminalJobStatus(status.status)) return { done: false, status };
  const job = await client.getJob(jobId, options.signal ? { signal: options.signal } : {});
  if (job.status !== status.status || !isTerminalJobStatus(job.status)) {
    throw new Error(
      `job_state_inconsistent: status summary reported '${status.status}' but job detail returned '${job.status}'`,
    );
  }
  return { done: true, job };
}

export async function waitForJob(
  client: Pick<YirClient, "getJob" | "getJobStatus">,
  jobId: string,
  options: WaitForJobOptions = {},
): Promise<Job> {
  const normalizedID = jobId.trim();
  if (!isValidJobID(normalizedID)) throw new Error("job_id_invalid");

  const fixedInterval = options.pollIntervalMs;
  if (fixedInterval !== undefined && !(fixedInterval > 0)) throw new Error("poll_interval_invalid");
  const statusWaitSeconds = options.statusWaitSeconds ?? DEFAULT_STATUS_WAIT_SECONDS;
  if (!Number.isInteger(statusWaitSeconds) || statusWaitSeconds < 0) throw new Error("wait_invalid");

  const timeout = options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  const hasTimeout = typeof timeout === "number" && timeout > 0 && Number.isFinite(timeout);
  const throwOnFailure = options.throwOnFailure ?? true;
  const startTime = Date.now();

  let lastStatus: JobStatusResponse | undefined;
  let limited = 0;

  for (let poll = 0; ; poll += 1) {
    const interval = fixedInterval ?? pollDelayMs(poll);
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error("aborted");
    }

    if (hasTimeout && Date.now() - startTime >= timeout) {
      throw new YirTimeoutError(normalizedID, timeout, lastStatus);
    }

    const remaining = hasTimeout ? timeout - (Date.now() - startTime) : undefined;
    // Keep the hold inside the caller's timeout so it never ends mid-request.
    const waitSeconds = Math.max(0, Math.min(
      statusWaitSeconds, MAX_STATUS_WAIT_SECONDS,
      remaining === undefined ? MAX_STATUS_WAIT_SECONDS : Math.floor(remaining / 1000) - 1,
    ));
    const previous = lastStatus;
    const requestedAt = Date.now();
    let status: JobStatusResponse;
    try {
      status = await getJobStatusWithDeadline(client, normalizedID, options.signal, remaining, timeout, lastStatus, waitSeconds);
    } catch (error) {
      // Wait out a 429 per Retry-After (default 1s, capped at 60s), at most
      // MAX_RATE_LIMIT_RETRIES times in a row; the timeout check above still applies.
      if (!(error instanceof YirAPIError) || error.status !== 429 || limited >= MAX_RATE_LIMIT_RETRIES) throw error;
      limited += 1;
      poll -= 1;
      const pause = Math.min(error.retryAfterMs ?? 1000, 60000);
      await sleep(remaining === undefined ? pause : Math.max(0, Math.min(pause, remaining)), options.signal);
      continue;
    }
    limited = 0;
    lastStatus = status;

    if (options.onPoll) {
      await options.onPoll(status);
    }

    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error("aborted");
    }

    if (hasTimeout && Date.now() - startTime >= timeout) {
      throw new YirTimeoutError(normalizedID, timeout, lastStatus);
    }

    if (isTerminalJobStatus(status.status)) {
      const remainingForDetail = hasTimeout ? timeout - (Date.now() - startTime) : undefined;
      if (hasTimeout && (remainingForDetail === undefined || remainingForDetail <= 0)) {
        throw new YirTimeoutError(normalizedID, timeout, lastStatus);
      }
      const job = await getJobWithDeadline(client, normalizedID, options.signal, remainingForDetail, timeout, lastStatus);
      if (hasTimeout && Date.now() - startTime >= timeout) {
        throw new YirTimeoutError(normalizedID, timeout, lastStatus);
      }
      if (job.status !== status.status || !isTerminalJobStatus(job.status)) {
        throw new Error(
          `job_state_inconsistent: status summary reported '${status.status}' but job detail returned '${job.status}'`,
        );
      }
      if (job.status === "succeeded") {
        return job;
      }
      if (throwOnFailure) {
        throw new YirJobError(job);
      }
      return job;
    }

    // A held query that returned on a change or after holding needs no extra
    // delay. A quick unchanged answer means the Gateway did not hold it.
    const changed = previous !== undefined && previous.status !== status.status;
    if (waitSeconds > 0 && (changed || Date.now() - requestedAt >= (waitSeconds * 1000) / 2)) {
      continue;
    }

    if (hasTimeout) {
      const elapsed = Date.now() - startTime;
      const remaining = timeout - elapsed;
      if (remaining <= 0) {
        throw new YirTimeoutError(normalizedID, timeout, lastStatus);
      }
      const sleepMs = Math.min(interval, remaining);
      await sleep(sleepMs, options.signal);
    } else {
      await sleep(interval, options.signal);
    }
  }
}

async function getJobStatusWithDeadline(
  client: Pick<YirClient, "getJobStatus">,
  jobId: string,
  signal: AbortSignal | undefined,
  remainingMs: number | undefined,
  timeoutMs: number,
  lastStatus: JobStatusResponse | undefined,
  waitSeconds: number,
): Promise<JobStatusResponse> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abortFromCaller = () => controller.abort(signal?.reason ?? new Error("aborted"));
  signal?.addEventListener("abort", abortFromCaller, { once: true });
  if (remainingMs !== undefined) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new YirTimeoutError(jobId, timeoutMs, lastStatus));
    }, Math.max(0, remainingMs));
  }
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(controller.signal.reason ?? new Error("aborted")),
      { once: true },
    );
  });
  try {
    const statusOptions = waitSeconds > 0 ? { signal: controller.signal, waitSeconds } : { signal: controller.signal };
    return await Promise.race([retryJobRead(() => client.getJobStatus(jobId, statusOptions), controller.signal), aborted]);
  } catch (error) {
    if (timedOut) throw new YirTimeoutError(jobId, timeoutMs, lastStatus);
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

async function getJobWithDeadline(
  client: Pick<YirClient, "getJob">,
  jobId: string,
  signal: AbortSignal | undefined,
  remainingMs: number | undefined,
  timeoutMs: number,
  lastStatus: JobStatusResponse | undefined,
): Promise<Job> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abortFromCaller = () => controller.abort(signal?.reason ?? new Error("aborted"));
  signal?.addEventListener("abort", abortFromCaller, { once: true });
  if (remainingMs !== undefined) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new YirTimeoutError(jobId, timeoutMs, lastStatus));
    }, Math.max(0, remainingMs));
  }
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(controller.signal.reason ?? new Error("aborted")),
      { once: true },
    );
  });
  try {
    return await Promise.race([retryJobRead(() => client.getJob(jobId, { signal: controller.signal }), controller.signal), aborted]);
  } catch (error) {
    if (timedOut) throw new YirTimeoutError(jobId, timeoutMs, lastStatus);
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

// A transport retry budget is per request; waiting for an accepted Job has its
// own deadline. Recover reads only, including the final detail read.
async function retryJobRead<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      signal.throwIfAborted();
      const transient = error instanceof YirAPIError
        ? [502, 503, 504].includes(error.status)
        : error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");
      if (!transient) throw error;
      const hint = error instanceof YirAPIError ? error.retryAfterMs ?? 0 : 0;
      await sleep(Math.max(Math.min(1000 * 2 ** Math.min(attempt, 3), 5000), hint), signal);
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(signal.reason ?? new Error("aborted"));
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type CreateNodeYirClientOptions = {
  /** Optional current API snapshot for additional local parameter validation. */
  readonly modelContracts?: ModelContractCatalog;
  readonly apiKey?: string;
  readonly baseURL?: string;
  readonly userAgent?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Referral code of the partner who deployed this app, sent as `Yir-Referral`.
   * Jobs count toward that partner's referral rebate only when Yir has enabled
   * the code for partner attribution; otherwise it is ignored and never fails a request.
   */
  readonly referralCode?: string;
  /**
   * Per-request limit in milliseconds for Gateway calls, matching the Go SDK's
   * 30-second default. 0 or Infinity disables it. A timed-out submit has an
   * unknown outcome: recover with the same request and idempotency key.
   */
  readonly timeoutMs?: number;
  /**
   * Demo mode (see `YirClientOptions.demo`). When omitted, `YIR_DEMO=1` or
   * `YIR_DEMO=true` turns it on. An API Key is still required for the quotes.
   */
  readonly demo?: boolean | YirDemoOptions;
};

export type NodeYirClient = YirClient & {
  waitForJob(jobId: string, options?: WaitForJobOptions): Promise<Job>;
};

function getEnv(key: string): string | undefined {
  try {
    const globalObj = globalThis as unknown as { process?: { env?: Record<string, string | undefined> } };
    return globalObj.process?.env?.[key];
  } catch {
    return undefined;
  }
}

export function createNodeHttpTransport(options: CreateNodeYirClientOptions = {}): YirTransport {
  // API Key 只能保存在服务端；纯共享能力不经过此入口。
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    throw new Error("server_client_not_allowed_in_browser");
  }
  const envApiKey = getEnv("YIR_API_KEY");
  const apiKey = (options.apiKey ?? envApiKey)?.trim();
  if (!apiKey) {
    throw new Error("api_key_required");
  }

  const envBaseURL = getEnv("YIR_BASE_URL");
  const rawBaseURL = options.baseURL ?? envBaseURL ?? DEFAULT_GATEWAY_BASE_URL;
  const baseURL = rawBaseURL.trim().replace(/\/+$/, "");

  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const fetchFn = options.fetch ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new Error("fetch_unavailable");
  }
  const referralCode = options.referralCode?.trim();
  if (referralCode && /[\r\n]/.test(referralCode)) {
    throw new Error("referral_code_invalid");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  if (timeoutMs !== Infinity && !(Number.isInteger(timeoutMs) && timeoutMs >= 0 && timeoutMs <= 2147483647)) {
    throw new Error("timeout_invalid");
  }

  // state.uncertain marks a generation submit with an attempt whose outcome is unknown.
  const send = async <Response>(request: YirTransportRequest, state: { key: string; uncertain: boolean; ok: boolean }): Promise<Response> => {
    const path = request.path.startsWith("/") ? request.path : `/${request.path}`;
    const url = `${baseURL}${path}`;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      "User-Agent": userAgent,
      ...(request.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(referralCode ? { "Yir-Referral": referralCode } : {}),
      ...options.headers,
      ...request.headers,
    };

    const body = request.body !== undefined ? JSON.stringify(request.body) : undefined;
    const signal = requestSignal(request.signal, timeoutMs, request.holdMs);
    state.key = new Headers(headers).get("Idempotency-Key")?.trim() ?? "";
    const canRetry = request.method === "GET" || (request.method === "POST" &&
      /^\/v1\/(images|videos|audio|music|3d)\/generations$/.test(path) && Boolean(state.key));
    const submit = canRetry && request.method === "POST";
    let response: globalThis.Response;
    let text = "";
    for (let attempt = 0; ; attempt++) {
      try {
        response = await fetchFn(url, {
          method: request.method,
          headers,
          body,
          signal,
          // workerd supports manual/follow; never forward credentials to redirects.
          redirect: "manual",
        });
        if (response.status < 300 || response.status >= 400) text = await response.text();
      } catch (error) {
        // fetch was called, so the submit may have been sent: any failure from here on
        // (network, cut-off body, an abort reason or adapter error of any class) leaves
        // the outcome unknown. Only a platform abort or timeout keeps its own identity.
        // Retry eligibility stays limited to TypeError below.
        if (submit && !isPlatformAbort(error)) state.uncertain = true;
        if (!canRetry || attempt >= 3 || signal?.aborted || !(error instanceof TypeError)) throw error;
        await sleep(500 * 2 ** attempt, signal);
        continue;
      }
      if (submit && [502, 503, 504].includes(response.status)) state.uncertain = true;
      if (!canRetry || attempt >= 3 || ![502, 503, 504].includes(response.status)) break;
      const hint = response.headers.get("retry-after");
      const seconds = hint === null ? NaN : Number(hint);
      const retryAfter = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(hint ?? "") - Date.now();
      // Do not retry earlier than a server's long Retry-After instruction.
      if (retryAfter > 60000) break;
      await sleep(Math.max(500 * 2 ** attempt, retryAfter || 0), signal);
    }
    state.ok = response.ok;
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      if (request.redirect === "manual") {
        return { status: response.status, location: response.headers.get("location") } as Response;
      }
      // Redirect bodies and Location may contain signed URLs; do not expose them in errors.
      throw new Error("unexpected_redirect");
    }

    const contentType = response.headers.get("content-type") ?? "";
    let data: unknown = text;
    if (contentType.includes("application/json")) {
      try {
        data = JSON.parse(text);
      } catch {
        if (response.ok) throw new Error("response_invalid");
      }
    } else if (response.ok) {
      throw new Error("response_invalid");
    }

    if (!response.ok) {
      const retryAfterHeader = response.headers.get("retry-after");
      const retryAfterSeconds = Number(retryAfterHeader);
      const parsedRetryAfter = Number.isFinite(retryAfterSeconds)
        ? retryAfterSeconds * 1000 : Date.parse(retryAfterHeader ?? "") - Date.now();
      const retryAfterMs = parsedRetryAfter > 0 ? parsedRetryAfter : undefined;
      if (typeof data === "object" && data !== null && "error" in data) {
        const errorContainer = data as { error?: YirPublicError; request_id?: string };
        const errObj = errorContainer.error;
        if (errObj && typeof errObj === "object") {
          throw new YirAPIError({
            message: errObj.message || `API request failed with status ${response.status}`,
            status: response.status,
            code: errObj.code,
            retryable: errObj.retryable,
            action: errObj.action,
            requestId: errorContainer.request_id,
            details: data,
            docUrl: typeof errObj.doc_url === "string" && errObj.doc_url ? errObj.doc_url : undefined,
            retryAfterMs,
          });
        }
      }
      const message = typeof data === "string" && data.length > 0
        ? data
        : `API request failed with status ${response.status}`;
      throw new YirAPIError({
        message,
        status: response.status,
        requestId: typeof data === "object" && data !== null && typeof (data as { request_id?: unknown }).request_id === "string"
          ? (data as { request_id: string }).request_id : undefined,
        details: data,
        retryAfterMs,
      });
    }

    return data as Response;
  };

  return async <Response>(request: YirTransportRequest): Promise<Response> => {
    const state = { key: "", uncertain: false, ok: false };
    try {
      return await send<Response>(request, state);
    } catch (error) {
      if (state.uncertain && !state.ok) throw new YirSubmissionUncertainError(state.key, error);
      throw error;
    }
  };
}

export function createNodeYirClient(options: CreateNodeYirClientOptions = {}): NodeYirClient {
  const transport = createNodeHttpTransport(options);
  const baseClient = createYirClient(transport, options.modelContracts, { demo: options.demo });

  return {
    ...baseClient,
    waitForJob(jobId: string, waitOptions?: WaitForJobOptions) {
      return waitForJob(baseClient, jobId, waitOptions);
    },
  };
}
