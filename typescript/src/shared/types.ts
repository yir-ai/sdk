import type { ParameterNotice } from "./parameter-rules.js";
import type { Standard3DQuoteRequest, StandardImageQuoteRequest, StandardMusicQuoteRequest, StandardVideoQuoteRequest } from "./standard.js";

/** Statuses newer than this SDK are in progress; only succeeded, failed and cancelled are terminal. */
export type JobStatus = "queued" | "running" | "delivering" | "succeeded" | "failed" | "cancelled" | (string & {});

export const YIR_ERROR_CODES = Object.freeze([
  "YIR_INVALID_REQUEST",
  "YIR_UNAUTHORIZED",
  "YIR_INVALID_ROUTING_OVERRIDE",
  "YIR_ROUTING_OVERRIDE_NOT_ALLOWED",
  "YIR_INSUFFICIENT_BALANCE",
  "YIR_BUDGET_EXCEEDED",
  "YIR_PREMIUM_EXCEEDED",
  "YIR_PRICE_UNKNOWN",
  "YIR_SPEND_LIMIT_EXCEEDED",
  "YIR_JOB_NOT_FOUND",
  "YIR_FILE_NOT_FOUND",
  "YIR_FILE_NOT_READY",
  "YIR_FILE_EXPIRED",
  "YIR_MODEL_NOT_FOUND",
  "YIR_IDEMPOTENCY_CONFLICT",
  "YIR_JOB_NOT_CANCELLABLE",
  "YIR_NO_EXECUTABLE_ROUTE",
  "YIR_RATE_LIMITED",
  "YIR_TEMPORARILY_UNAVAILABLE",
  "YIR_EXECUTION_FAILED",
  "YIR_INPUT_REJECTED",
  "YIR_CONTENT_REJECTED",
  "YIR_OUTCOME_TIMEOUT",
  "YIR_RESULT_DELIVERY_FAILED",
  "YIR_JOB_TIMEOUT",
  "YIR_FIDELITY_EXCLUDED",
  "YIR_ACCOUNT_RESTRICTED",
] as const);

/** Stable public error codes. `YirPublicError.code` stays `string` so newer server codes still parse. */
export type YirErrorCode = (typeof YIR_ERROR_CODES)[number];

/** Suggested next step. Actions newer than this SDK still parse; compare known values and keep a default branch. */
export type YirErrorAction = "fix_request" | "modify_input" | "add_funds" | "retry_later" | "contact_support" | (string & {});

/** One invalid request field. `reason` is a stable code; newer reasons may appear. */
export type YirErrorDetail = {
  readonly field: string;
  readonly reason: "invalid_body" | "unknown_field" | "wrong_type" | "required" | "unsupported" | "not_allowed" | "invalid" | "retired" | "unavailable" | (string & {});
  /** Contract values the field accepts; for a retired model, its replacement. */
  readonly allowed?: readonly string[];
  readonly expected?: string;
};

export type YirPublicError = {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly action?: YirErrorAction;
  /** Field-level causes of YIR_INVALID_REQUEST, for correcting the request without parsing `message`. */
  readonly details?: readonly YirErrorDetail[];
  /** On a failed Job: the upstream's own reason when the request or its inputs were rejected. Sanitized; wording is not stable. */
  readonly provider_error?: YirProviderError;
  /** A different ElevenLabs voice ID. Confirm before using it. */
  readonly suggested_voice?: string;
  /** With YIR_CONTENT_REJECTED: who rejected the content and what is known about why (category, stage and, for a provider rejection, the input it named). Older failed Jobs may omit it. */
  readonly content_rejection?: YirContentRejection;
  /** Link to the Yir docs that explain this error and how to fix it: the code's entry on the error codes page, or a more specific page such as the model's parameters. Absent from servers that predate it. */
  readonly doc_url?: string;
};

/**
 * Explanation of a YIR_CONTENT_REJECTED failure. `checked_by: "yir"` carries the most severe matched
 * category and whether the request inputs or the generated output were rejected. `checked_by: "provider"`
 * means the upstream rejected it; category, stage and subject then carry only what the provider stated,
 * so each may be absent, and all three are absent when the provider gave no detail. `subject` is the
 * input the provider named as the cause (only with stage `input`). When the provider named no input,
 * `likely` is Yir's own estimate of the cause (currently only the prompt); it is not the provider's
 * statement. On `sexual_minors`, block the end user.
 */
export type YirContentRejection = {
  readonly checked_by: "yir" | "provider" | (string & {});
  readonly category?: "sexual" | "sexual_minors" | "real_person" | "minors" | "violence" | "likeness" | "copyright" | (string & {});
  readonly stage?: "input" | "output" | (string & {});
  readonly subject?: "prompt" | "reference_image" | "reference_video" | "reference_audio" | (string & {});
  readonly likely?: {
    readonly subject: "prompt" | (string & {});
    readonly category: "sexual" | "violence" | (string & {});
  };
};

export type YirProviderError = {
  readonly provider: string;
  readonly message: string;
};

export type JobCancellation = {
  readonly status: "cancelled" | "stop_requested";
  readonly effect?: "stop_future_attempts";
  readonly requested_at: number;
};

export type JobStatusResponse = {
  readonly id: string;
  readonly status: JobStatus;
  readonly error: YirPublicError | null;
  readonly cancellation?: JobCancellation;
};

export type JobResultFile = {
  readonly url: string;
  readonly media_type: string;
  readonly width?: number;
  readonly height?: number;
  /** Measured playback duration of an audio result in milliseconds; absent when not measured. */
  readonly duration_ms?: number;
  /** Measured triangle count of a 3D (glb) result; absent when not measured. */
  readonly faces?: number;
  readonly expires_at: number;
  /** Video person swap only: per-position check of the delivered video; absent on other results. */
  readonly swap_checks?: JobResultFileSwapChecks;
  /** Composite layers in ascending z_index. Zero identifies the base image. */
  readonly layer?: {
    readonly z_index: number;
    readonly bounding_box?: {
      readonly absolute?: [number, number, number, number];
      readonly normalized?: [number, number, number, number];
    };
  };
  /** Where the file came from and whether its specification is genuine, judged at delivery from its C2PA content signature and Yir's channel audits; absent on historical results. */
  readonly fidelity?: JobResultFileFidelity;
};

/**
 * Video person swap check. `similarity_to_original` is the highest face similarity between the original person at
 * that position and any face in the output (null when no face was found there in the template); below `threshold`
 * counts as swapped. Best effort: the video is delivered even when some positions are not swapped.
 */
export type JobResultFileSwapChecks = {
  readonly threshold: number;
  readonly all_swapped: boolean;
  /** Repair passes run after the main generation. */
  readonly passes: number;
  readonly slots: { readonly id: string; readonly similarity_to_original: number | null; readonly swapped: boolean }[];
};

/**
 * `original`: untouched vendor API output. `app`: untouched output of the vendor's consumer app (such as ChatGPT),
 * whose size and quality the app decides. `equivalent`: no valid vendor signature, but native output with no post-processing.
 * `altered`: changed after generation, for example upscaled. `unverified`: no evidence either way.
 */
export type JobResultFileFidelity = {
  readonly grade: "original" | "app" | "equivalent" | "altered" | "unverified";
  readonly reason: string;
};

/** NSFW check outcome for a delivered result; absent on historical results. */
export type JobResultContentSafety =
  | { readonly status: "passed"; readonly checked_by: "provider" | "yir" }
  | { readonly status: "unchecked" };

export type ComputeCharge = {
  /** @deprecated Compatibility field; Yir Cloud always uses managed supply. */
  readonly supply_type: "managed";
  /** @deprecated Compatibility field; charges always use the Yir wallet. */
  readonly billed_by: "yir";
  readonly amount: string;
  /** Legacy name for actual upstream cost with the applicable channel factor and user discount. */
  readonly amount_basis: "yir_price_rule";
  readonly status: "settled" | "waived";
  readonly usage?: readonly {
    readonly metric: string;
    readonly quantity: string;
    readonly unit: string;
  }[];
};

export type Job = {
  readonly parameter_notices?: readonly ParameterNotice[];
  readonly final_provider?: string;
  readonly id: string;
  readonly object: "job";
  readonly status: JobStatus;
  readonly model: string;
  /** The `end_user` sent when the Job was created; absent when none was sent. */
  readonly end_user?: string;
  /** The normalized parameters the Job executes with, in the quote echo shape; absent only when the input summary is gone. */
  readonly parameters?: QuoteParameters;
  readonly urls?: { readonly get: string; readonly cancel: string };
  readonly usage?: { readonly outputs: number };
  readonly cancellation?: JobCancellation;
  readonly result?:
    | { readonly availability: "available"; readonly files: readonly JobResultFile[]; readonly warnings?: readonly "additional_results_unavailable"[]; readonly content_safety?: JobResultContentSafety }
    | { readonly availability: "expired"; readonly warnings?: readonly "additional_results_unavailable"[]; readonly content_safety?: JobResultContentSafety };
  readonly billing?: {
    readonly official_comparison?: { readonly baseline_amount: string; readonly savings_amount: string; readonly source_url?: string };
    readonly currency: "USD";
    readonly total_charged_by_yir: string;
    /** Result completion does not imply billing completion. */
    readonly status?: "pending" | "settled" | (string & {});
    /** @deprecated Legacy consent echo. New requests use actual settlement without selecting a mode. */
	readonly billing_mode?: "actual";
    /** The submitted total Job cap, if any. A tight cap can prevent a more expensive fallback. */
    readonly max_cost?: string;
    readonly compute_charges: readonly ComputeCharge[];
    /** @deprecated Compatibility field; currently zero and waived. Read total_charged_by_yir. */
    readonly gateway_fee: { readonly amount: string; readonly status: "settled" | "waived" };
  };
  readonly error: YirPublicError | null;
  readonly created_at: number;
  readonly completed_at?: number;
};

export type QuotePrice =
  | { readonly kind: "fixed"; readonly amount: string }
  | { readonly kind: "estimate"; readonly amount: string; readonly estimate: { readonly scope: "output_only" | (string & {}); readonly quality?: string; readonly aspect_ratio?: string } & ({ readonly output_tokens: number; readonly output_megapixels?: never } | { readonly output_megapixels: number; readonly output_tokens?: never }) }
  | { readonly kind: "unavailable"; readonly amount: null; readonly reason: string }
  /** A price kind newer than this SDK; the amount is still a validated decimal or null. */
  | { readonly kind: string & {}; readonly amount: string | null; readonly reason?: string };

/**
 * The normalized parameters a request resolves to: every parameter the model
 * contract declares for the operation, at its contract spelling, with omitted
 * parameters at their published default. Parameters the model does not declare
 * are absent: an image echo has no duration, a silent video model has no
 * generate_audio, a music echo has instrumental and lyrics_optimizer (plus duration
 * for length-priced models) but no resolution or aspect_ratio, a sound-effect
 * echo has n and duration, a text-to-speech echo has n and voice, and a 3D echo has n plus the model's
 * texture, pbr, face_limit and topology. Image and video echoes always include resolution
 * and aspect_ratio. Model-specific parameters are echoed under their contract names.
 */
export type QuoteParameters = {
  readonly fps?: number;
  /** Exact output pixels, only present when explicitly requested. */
  readonly size?: string;
  /** Always present on image and video echoes; absent on audio and 3D echoes. */
  readonly resolution?: string;
  /** Present on ordinary image and video echoes. */
  readonly aspect_ratio?: string;
  readonly n?: number;
  /** Layer decomposition only: maximum files, including the base image. */
  readonly max_images?: number;
  /** Preserves auto intent; internal measured seconds are not substituted. */
  readonly duration?: number | "auto";
  readonly generate_audio?: boolean;
  readonly dynamic_range?: "hdr";
  readonly quality?: string;
  readonly return_last_frame?: boolean;
  readonly web_search?: boolean;
  readonly image_search?: boolean;
  /** Image models that declare background: auto, opaque or transparent. */
  readonly background?: "auto" | "opaque" | "transparent";
  /** Image models that declare thinking_level: minimal, medium or high (the default depends on the operation). */
  readonly thinking_level?: "minimal" | "medium" | "high";
  /** Music only: no vocals. */
  readonly instrumental?: boolean;
  /** Music only: lyrics written from the prompt. */
  readonly lyrics_optimizer?: boolean;
  readonly style_weight?: number;
  readonly audio_weight?: number;
  /** Suno title for custom lyrics or covers, 1–80 characters. */
  readonly title?: string;
  /** Sound effects only. Request a seamless loop. */
  readonly loop?: boolean;
  /** Sound effects only. Prompt adherence from 0 to 1. */
  readonly prompt_influence?: number;
  /** Text-to-speech only: the resolved preset voice ID. */
  readonly voice?: string;
  /** 3D only: texture tier (none, standard or hd). */
  readonly texture?: string;
  /** 3D only: PBR maps in addition to base color. */
  readonly pbr?: boolean;
  /** 3D only: target face count. */
  readonly face_limit?: number;
  /** 3D only: mesh face type (triangle or quad). */
  readonly topology?: string;
  readonly [name: string]: unknown;
};

/** Preview after an unbilled first failure. Submit and every switch recheck prices and funds. */
export type QuoteFallback = {
  readonly enabled: boolean;
  readonly available: boolean;
  readonly reason?: "fallback_disabled" | "routing_restricted" | "no_matching_alternative"
    | "temporarily_unavailable" | "budget_insufficient" | "premium_exceeded" | "balance_insufficient"
    | "estimate_unavailable" | (string & {});
  /** Estimated USD cap for a switch, assuming no prior charges. */
  readonly minimum_budget?: string;
};

export type Quote = {
  /** Absent means the Gateway did not provide a preview. */
  readonly fallback?: QuoteFallback;
  /** @deprecated Compatibility echo for legacy requests only. */
	readonly billing_mode?: "actual";
  readonly parameter_notices?: readonly ParameterNotice[];
  readonly parameter_handling_may_vary?: boolean;
  readonly supply: { readonly available: boolean; readonly issues: readonly string[] };
  readonly primary: QuotePrice;
  /** Admission estimate for the first channel, compared with balance, Key limit and max_cost. Unlike an output-only `estimate` price it includes known input charges. Optional. */
  readonly expected_amount?: string;
  /** `declared` when `primary` and `expected_amount` price url reference media from your `duration_seconds`; the Job is charged by the measured duration. */
  readonly input_duration_source?: "declared" | (string & {});
  readonly official: QuotePrice;
  readonly price_difference_percent?: {
    readonly min: number;
    readonly max: number;
    readonly reference_amount_micros?: number;
  };
  readonly object: "quote";
  readonly model: string;
  readonly operation: "generate_image" | "generate_video" | "generate_music" | "generate_sound_effect" | "generate_speech" | "generate_3d";
  readonly input_mode: "text" | "image" | "reference" | "multiview";
  readonly parameters: QuoteParameters;
  readonly currency: "USD";
  readonly expires_at: number;
};

export type QuoteBatchRequestItem =
  | { readonly operation: "generate_image"; readonly request: StandardImageQuoteRequest }
  | { readonly operation: "generate_video"; readonly request: StandardVideoQuoteRequest }
  | { readonly operation: "generate_music"; readonly request: StandardMusicQuoteRequest }
  | { readonly operation: "generate_sound_effect"; readonly request: StandardMusicQuoteRequest }
  | { readonly operation: "generate_speech"; readonly request: StandardMusicQuoteRequest }
  | { readonly operation: "generate_3d"; readonly request: Standard3DQuoteRequest };

export type QuoteBatchItem =
  | { readonly index: number; readonly quote: Quote; readonly error?: never }
  | { readonly index: number; readonly error: YirPublicError; readonly quote?: never };

export type QuoteBatch = {
  readonly object: "quote_batch";
  readonly data: readonly QuoteBatchItem[];
  readonly request_id: string;
};
