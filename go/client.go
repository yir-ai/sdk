package yir

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const DefaultBaseURL = "https://gateway.yir.ai"

type ClientOptions struct {
	BaseURL        string
	HTTPClient     *http.Client
	ModelContracts *ModelContractCatalog
	// ReferralCode is sent as Yir-Referral.
	//
	// Deprecated: Yir accepts and ignores the header. Jobs no longer count toward a
	// referral rebate through it; share your referral link instead.
	ReferralCode string
	// Demo turns on demo mode (see DemoOptions); nil leaves it off. An API Key
	// is still required because demo submits are quoted by the Gateway.
	Demo *DemoOptions
}

type Client struct {
	baseURL        string
	apiKey         string
	referralCode   string
	httpClient     *http.Client
	modelContracts *ModelContractCatalog
	demo           *DemoOptions
}

// NewClient performs no network requests. A custom BaseURL supports private gateways.
func NewClient(apiKey string, options ClientOptions) (*Client, error) {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" || strings.ContainsAny(apiKey, "\r\n") {
		return nil, errors.New("api_key_invalid")
	}
	referralCode := strings.TrimSpace(options.ReferralCode)
	if strings.ContainsAny(referralCode, "\r\n") {
		return nil, errors.New("referral_code_invalid")
	}
	var demo *DemoOptions
	if options.Demo != nil {
		if !validDemoScenario(options.Demo.Scenario) {
			return nil, errors.New("demo_scenario_invalid")
		}
		copy := *options.Demo
		demo = &copy
	}
	baseURL := options.BaseURL
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	u, err := url.Parse(baseURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("base_url_invalid")
	}
	httpClient := http.Client{Timeout: 30 * time.Second}
	if options.HTTPClient != nil {
		httpClient = *options.HTTPClient
	}
	// Redirects are not part of the Gateway API contract. Never forward credentials.
	httpClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	var catalog *ModelContractCatalog
	if options.ModelContracts != nil {
		if !validRemoteModelContracts(*options.ModelContracts) {
			return nil, errors.New("model_contract_invalid")
		}
		copy := *options.ModelContracts
		copy.Models = cloneStaticModelContracts(copy.Models)
		catalog = &copy
	}
	return &Client{baseURL: strings.TrimRight(baseURL, "/"), apiKey: apiKey, referralCode: referralCode, httpClient: &httpClient, modelContracts: catalog, demo: demo}, nil
}

type SubmitRequest struct {
	GenerationRequest
	// MaxCost is kept for compatibility. If set together with GenerationRequest.MaxCost,
	// both must match. A more expensive fallback can exceed
	// the remaining budget and fail the Job with YIR_BUDGET_EXCEEDED. Omit for
	// delivery continuity without a per-Job cap, or allow room for fallback and prior charges.
	MaxCost    *string `json:"max_cost,omitempty"`
	WebhookURL string  `json:"webhook_url,omitempty"`
	// EndUser optionally identifies your own end user, such as a SHA-256 hex of
	// your user ID (never an email). Printable ASCII, 1-128 characters. Yir stores
	// and echoes it; it never affects routing or billing.
	EndUser string `json:"end_user,omitempty"`
}

// UnmarshalJSON restores the Submit fields; the promoted GenerationRequest method would drop them.
func (r *SubmitRequest) UnmarshalJSON(data []byte) error {
	var fields struct {
		WebhookURL string `json:"webhook_url,omitempty"`
		EndUser    string `json:"end_user,omitempty"`
	}
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	if err := r.GenerationRequest.UnmarshalJSON(data); err != nil {
		return err
	}
	r.MaxCost, r.GenerationRequest.MaxCost = r.GenerationRequest.MaxCost, nil
	r.WebhookURL, r.EndUser = fields.WebhookURL, fields.EndUser
	return nil
}

// Preserve the original SubmitRequest.MaxCost without silently overriding a budget.
func (r *SubmitRequest) mergeMaxCost() error {
	if r.MaxCost == nil {
		return nil
	}
	if r.GenerationRequest.MaxCost != nil && *r.GenerationRequest.MaxCost != *r.MaxCost {
		return &ParameterError{"max_cost", "conflicting_values"}
	}
	r.GenerationRequest.MaxCost = r.MaxCost
	return nil
}

// MarshalJSON keeps the Submit fields; the promoted GenerationRequest method would drop them.
func (r SubmitRequest) MarshalJSON() ([]byte, error) {
	if err := r.mergeMaxCost(); err != nil {
		return nil, err
	}
	type plain GenerationRequest
	return marshalWithExtra(struct {
		plain
		WebhookURL string `json:"webhook_url,omitempty"`
		EndUser    string `json:"end_user,omitempty"`
	}{plain(r.GenerationRequest), r.WebhookURL, r.EndUser}, r.Extra)
}

// Version is the SDK release reported in the User-Agent header. Bump it with each Go tag.
const Version = "0.17.0"

// Stable public error codes carried in APIError.Code. The server may add codes,
// so compare against these constants instead of switching exhaustively.
const (
	ErrCodeInvalidRequest            = "YIR_INVALID_REQUEST"
	ErrCodeUnauthorized              = "YIR_UNAUTHORIZED"
	ErrCodeInvalidRoutingOverride    = "YIR_INVALID_ROUTING_OVERRIDE"
	ErrCodeRoutingOverrideNotAllowed = "YIR_ROUTING_OVERRIDE_NOT_ALLOWED"
	ErrCodeInsufficientBalance       = "YIR_INSUFFICIENT_BALANCE"
	ErrCodeBudgetExceeded            = "YIR_BUDGET_EXCEEDED"
	ErrCodePremiumExceeded           = "YIR_PREMIUM_EXCEEDED"
	ErrCodePriceUnknown              = "YIR_PRICE_UNKNOWN"
	ErrCodeSpendLimitExceeded        = "YIR_SPEND_LIMIT_EXCEEDED"
	ErrCodeJobNotFound               = "YIR_JOB_NOT_FOUND"
	ErrCodeFileNotFound              = "YIR_FILE_NOT_FOUND"
	ErrCodeFileNotReady              = "YIR_FILE_NOT_READY"
	ErrCodeFileExpired               = "YIR_FILE_EXPIRED"
	ErrCodeModelNotFound             = "YIR_MODEL_NOT_FOUND"
	ErrCodeIdempotencyConflict       = "YIR_IDEMPOTENCY_CONFLICT"
	ErrCodeJobNotCancellable         = "YIR_JOB_NOT_CANCELLABLE"
	ErrCodeNoExecutableRoute         = "YIR_NO_EXECUTABLE_ROUTE"
	ErrCodeRateLimited               = "YIR_RATE_LIMITED"
	ErrCodeTemporarilyUnavailable    = "YIR_TEMPORARILY_UNAVAILABLE"
	ErrCodeExecutionFailed           = "YIR_EXECUTION_FAILED"
	ErrCodeInputRejected             = "YIR_INPUT_REJECTED"
	ErrCodeContentRejected           = "YIR_CONTENT_REJECTED"
	ErrCodeOutcomeTimeout            = "YIR_OUTCOME_TIMEOUT"
	ErrCodeResultDeliveryFailed      = "YIR_RESULT_DELIVERY_FAILED"
	ErrCodeJobTimeout                = "YIR_JOB_TIMEOUT"
	ErrCodeFidelityExcluded          = "YIR_FIDELITY_EXCLUDED"
	// ErrCodeAccountRestricted is reserved and not currently returned (403, not retryable).
	// Content safety rejections fail only the rejected Job and never pause a key or account.
	ErrCodeAccountRestricted = "YIR_ACCOUNT_RESTRICTED"
)

type APIError struct {
	Status    int    `json:"-"`
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
	Action    string `json:"action,omitempty"`
	// Details locate invalid request fields for YIR_INVALID_REQUEST so callers
	// can correct the request without parsing Message.
	Details []ErrorDetail `json:"details,omitempty"`
	// ProviderError is the upstream's own reason on a failed Job whose request
	// or inputs were rejected. Sanitized diagnostic text; wording is not stable.
	ProviderError *ProviderError `json:"provider_error,omitempty"`
	// SuggestedVoice is a different ElevenLabs voice ID. Confirm before using it.
	SuggestedVoice string `json:"suggested_voice,omitempty"`
	// ContentRejection explains a YIR_CONTENT_REJECTED Job failure: who rejected
	// the content and what is known about why (category, stage and, for a
	// provider rejection, the input it named). Older failed Jobs may omit it.
	ContentRejection *ContentRejection `json:"content_rejection,omitempty"`
	// DocURL links to the Yir docs that explain this error and how to fix it:
	// the code's entry on the error codes page, or a more specific page such as
	// the model's parameters. Empty from servers that predate it.
	DocURL string `json:"doc_url,omitempty"`
	// RequestID identifies a failed HTTP request for Yir support. It comes from
	// the error response envelope and is empty for Job and quote batch item errors.
	RequestID string `json:"-"`
	// RetryAfter is the Retry-After delay of a 429 YIR_RATE_LIMITED response or of a
	// retryable 422 YIR_NO_EXECUTABLE_ROUTE response while every channel that
	// supports the request is down (time to wait before submitting again),
	// or zero when the response carried none.
	RetryAfter time.Duration `json:"-"`
}

// ContentRejection: CheckedBy is "yir" or "provider". For "yir", Category is
// sexual, sexual_minors or real_person (most severe match) and Stage is input
// or output. For "provider", Category (sexual, minors, violence, likeness or
// copyright), Stage and Subject carry only what the provider stated: each may
// be empty, and all three are empty when the provider gave no detail. Subject
// is the input the provider named as the cause (prompt, reference_image,
// reference_video or reference_audio), only with Stage input. On
// sexual_minors, block the end user instead of only asking for a rephrase.
// Likely is Yir's own estimate when the provider named no input; it is not
// the provider's statement. New values may appear.
type ContentRejection struct {
	Category  string                  `json:"category,omitempty"`
	Stage     string                  `json:"stage,omitempty"`
	Subject   string                  `json:"subject,omitempty"`
	CheckedBy string                  `json:"checked_by"`
	Likely    *ContentRejectionLikely `json:"likely,omitempty"`
}

// ContentRejectionLikely is the input Yir's own check points to as the likely
// cause of a provider rejection (Subject, currently only prompt) and what it
// found there (Category: sexual or violence).
type ContentRejectionLikely struct {
	Subject  string `json:"subject"`
	Category string `json:"category"`
}

// ErrorDetail names one invalid request field. Reason is a stable code such as
// unsupported, required or wrong_type; Allowed lists the contract values the
// field accepts. Unknown reasons may appear and should be handled generically.
type ProviderError struct {
	Provider string `json:"provider"`
	Message  string `json:"message"`
}

type ErrorDetail struct {
	Field    string   `json:"field"`
	Reason   string   `json:"reason"`
	Allowed  []string `json:"allowed,omitempty"`
	Expected string   `json:"expected,omitempty"`
}

func (e *APIError) Error() string {
	text := "yir: " + e.Code
	if e.Status != 0 {
		text = fmt.Sprintf("yir HTTP %d: %s", e.Status, e.Code)
	}
	if e.DocURL != "" {
		text += " (see " + e.DocURL + ")"
	}
	return text
}

// SubmissionError preserves the key of a possibly accepted submit. Retry the
// original request with this key. Unwrap retains errors.Is/errors.As behavior.
type SubmissionError struct {
	IdempotencyKey string `json:"-"`
	Err            error  `json:"-"`
}

func (e *SubmissionError) Error() string { return e.Err.Error() }
func (e *SubmissionError) Unwrap() error { return e.Err }

// SubmissionUncertainError means a generation submit failed after at least one
// attempt whose outcome is unknown: a network error, a response cut off while
// reading it, or HTTP 502/503/504. That attempt may have created a Job that runs
// and is billed, even though Err (the last attempt's error, such as a 429 or 402
// *APIError rejecting the automatic retry) reads like a rejection. Do not treat
// it as not accepted: resubmit the exact request with IdempotencyKey, and Yir
// replays the original Job if one was created. Submit returns it inside a
// *SubmissionError; find it with errors.As. It deliberately does not unwrap:
// errors.As(err, &apiErr) does not match the last rejection, so code that maps
// a 429/402/422/400 *APIError to "not accepted" cannot misread this case. Read
// Err directly to inspect the last attempt's error.
type SubmissionUncertainError struct {
	IdempotencyKey string `json:"-"`
	Err            error  `json:"-"`
}

func (e *SubmissionUncertainError) Error() string {
	return "yir: submission outcome uncertain: " + e.Err.Error()
}

// SubmissionNotAccepted reports whether a Submit error proves that this call
// created no Job and left the idempotency key unused, so the caller can release
// its own reservation (refund, slot) without reading the Job. It is true for a
// request the SDK refused before sending (*ParameterError) and for a 4xx
// rejection the Gateway answered with a Yir error code. It is false for
// everything else: *SubmissionUncertainError, network errors, 5xx, 408 and an
// unreadable response (a Job may exist; resubmit with the same key), 409
// YIR_IDEMPOTENCY_CONFLICT (the key already belongs to another request's Job),
// YIR_JOB_NOT_FOUND (the Job was created but could not be read back) and
// responses that carry no Yir error code.
//
// It describes this call only. If an earlier call with the same key ended with
// an unknown outcome, that call may have created a Job even though this one was
// rejected before admission (for example by a rate limit).
func SubmissionNotAccepted(err error) bool {
	var uncertain *SubmissionUncertainError
	if err == nil || errors.As(err, &uncertain) {
		return false
	}
	var parameterErr *ParameterError
	if errors.As(err, &parameterErr) {
		return true
	}
	var apiErr *APIError
	if !errors.As(err, &apiErr) || !strings.HasPrefix(apiErr.Code, "YIR_") {
		return false
	}
	// 408 may have reached admission; a Job-not-found answer can only follow a created Job.
	return apiErr.Status >= 400 && apiErr.Status < 500 && apiErr.Status != http.StatusRequestTimeout &&
		apiErr.Code != ErrCodeIdempotencyConflict && apiErr.Code != ErrCodeJobNotFound
}

func (c *Client) QuoteImage(ctx context.Context, request GenerationRequest) (Quote, error) {
	return c.quote(ctx, "images", "generate_image", request)
}

func (c *Client) QuoteVideo(ctx context.Context, request GenerationRequest) (Quote, error) {
	return c.quote(ctx, "videos", "generate_video", request)
}

// QuoteAudio quotes a music, sound-effect or text-to-speech request. Parameters
// are optional; the echo carries the parameters the model declares (n, and
// instrumental, lyrics_optimizer, duration or voice as applicable) but no
// resolution or aspect_ratio. A sound-effect model's quote reports operation
// generate_sound_effect; a text-to-speech model's quote reports generate_speech
// and is priced per character of Input.Prompt.
func (c *Client) QuoteAudio(ctx context.Context, request GenerationRequest) (Quote, error) {
	return c.quote(ctx, "audio", "generate_music", request)
}

// QuoteMusic is the original name of QuoteAudio. It calls the permanent legacy
// path /v1/music/quotes and behaves identically.
func (c *Client) QuoteMusic(ctx context.Context, request GenerationRequest) (Quote, error) {
	return c.quote(ctx, "music", "generate_music", request)
}

// Quote3D quotes a 3D request. Parameters are optional; the echo carries n and
// the texture, pbr, face_limit and topology the model declares, but no
// resolution or aspect_ratio.
func (c *Client) Quote3D(ctx context.Context, request GenerationRequest) (Quote, error) {
	return c.quote(ctx, "3d", "generate_3d", request)
}

// QuoteBatch quotes explicit image, video, music, sound-effect, text-to-speech and 3D requests together. Invalid items
// are returned in their own positions so one model does not hide other quotes.
func (c *Client) QuoteBatch(ctx context.Context, requests []QuoteBatchRequestItem) (QuoteBatch, error) {
	var batch QuoteBatch
	if len(requests) == 0 || len(requests) > 20 {
		return batch, errors.New("quote_batch_request_invalid")
	}
	prepared := make([]QuoteBatchRequestItem, len(requests))
	copy(prepared, requests)
	for i := range prepared {
		if prepared[i].Request.Parameters == nil {
			prepared[i].Request.Parameters = map[string]any{}
		}
	}
	if err := c.do(ctx, http.MethodPost, "/v1/quotes", "", struct {
		Requests []QuoteBatchRequestItem `json:"requests"`
	}{Requests: prepared}, &batch); err != nil {
		return batch, err
	}
	if batch.Object != "quote_batch" || strings.TrimSpace(batch.RequestID) == "" || len(batch.Data) != len(requests) {
		return QuoteBatch{}, errors.New("quote_batch_response_invalid")
	}
	for index, item := range batch.Data {
		if item.Index != index || (item.Quote == nil) == (item.Error == nil) {
			return QuoteBatch{}, errors.New("quote_batch_response_invalid")
		}
		if item.Error != nil {
			// Per-item error codes are server facts; newer codes still parse.
			if strings.TrimSpace(item.Error.Code) == "" || strings.TrimSpace(item.Error.Message) == "" {
				return QuoteBatch{}, errors.New("quote_batch_response_invalid")
			}
			continue
		}
		request := requests[index]
		if err := item.Quote.Validate(); errors.Is(err, ErrQuoteCurrencyUnsupported) {
			return QuoteBatch{}, err
		} else if err != nil || !c.quoteMatchesRequest(*item.Quote, request.Request, request.Operation) {
			return QuoteBatch{}, errors.New("quote_batch_response_invalid")
		}
	}
	return batch, nil
}

// Submission checks the stable protocol only. Call ValidateGenerationWithCatalog
// explicitly for form/development checks; a snapshot cannot veto newer parameters.
func (c *Client) validateGeneration(operation string, request GenerationRequest) error {
	return ValidateGenerationProtocol(operation, request)
}

func catalogCovers(catalog ModelContractCatalog, model, operation, inputMode string) bool {
	contract, found := findContractInCatalog(catalog, model)
	if !found {
		return false
	}
	for _, candidate := range contract.Operations {
		if candidate.Operation == operation && containsString(candidate.InputModes, inputMode) {
			return true
		}
	}
	return false
}

func (c *Client) quote(ctx context.Context, resource, operation string, request GenerationRequest) (Quote, error) {
	var quote Quote
	if request.Parameters == nil {
		request.Parameters = map[string]any{}
	}
	if err := c.validateGeneration(operation, request); err != nil {
		return quote, err
	}
	err := c.do(ctx, http.MethodPost, "/v1/"+resource+"/quotes", "", request, &quote)
	if err == nil {
		err = quote.Validate()
	}
	if err == nil && !c.quoteMatchesRequest(quote, request, operation) {
		err = errors.New("quote_response_invalid")
	}
	return quote, err
}

// quoteMatchesRequest compares models through the catalog when it knows the
// requested model. Otherwise an alias may be echoed as its canonical
// creator/model ID, so a different echo must at least have that form.
func (c *Client) quoteMatchesRequest(quote Quote, request GenerationRequest, operation string) bool {
	modelMatches := quote.Model == strings.TrimSpace(request.Model) || canonicalModelIDPattern.MatchString(quote.Model)
	if c != nil && c.modelContracts != nil {
		if requested, found := findContractInCatalog(*c.modelContracts, request.Model); found {
			returned, returnedFound := findContractInCatalog(*c.modelContracts, quote.Model)
			modelMatches = returnedFound && requested.ID == returned.ID
		}
	}
	// The music endpoints also serve sound-effect and text-to-speech models.
	operationMatches := quote.Operation == operation ||
		operation == "generate_music" && (quote.Operation == "generate_sound_effect" || quote.Operation == "generate_speech")
	return modelMatches && operationMatches && quote.InputMode == request.Input.Type
}

func (c *Client) SubmitImage(ctx context.Context, request SubmitRequest, idempotencyKey ...string) (Job, error) {
	return c.submit(ctx, "images", "generate_image", request, idempotencyKey...)
}

func (c *Client) SubmitVideo(ctx context.Context, request SubmitRequest, idempotencyKey ...string) (Job, error) {
	return c.submit(ctx, "videos", "generate_video", request, idempotencyKey...)
}

// SubmitAudio submits a music, sound-effect or text-to-speech Job. The result holds the audio
// files the model makes per request (one for most models, two for Suno), each
// with its measured length in ResultFile.DurationMS.
func (c *Client) SubmitAudio(ctx context.Context, request SubmitRequest, idempotencyKey ...string) (Job, error) {
	return c.submit(ctx, "audio", "generate_music", request, idempotencyKey...)
}

// SubmitMusic is the original name of SubmitAudio. It calls the permanent legacy
// path /v1/music/generations and behaves identically.
func (c *Client) SubmitMusic(ctx context.Context, request SubmitRequest, idempotencyKey ...string) (Job, error) {
	return c.submit(ctx, "music", "generate_music", request, idempotencyKey...)
}

// Submit3D submits a 3D Job. The result is one glb file (media type
// model/gltf-binary) with its measured triangle count in ResultFile.Faces.
// Demo mode has no 3D sample and returns ErrDemoOperationUnsupported without sending.
func (c *Client) Submit3D(ctx context.Context, request SubmitRequest, idempotencyKey ...string) (Job, error) {
	return c.submit(ctx, "3d", "generate_3d", request, idempotencyKey...)
}

var decimalCostPattern = regexp.MustCompile(`^[0-9]{1,13}(\.[0-9]{1,6})?$`)

var canonicalModelIDPattern = regexp.MustCompile(`^[a-z0-9._-]+/[a-z0-9._-]+$`)

// validJobID accepts any opaque ID that is safe as one path segment; the
// Gateway owns the ID format.
func validJobID(id string) bool {
	return id != "" && id != "." && id != ".." && (len(id) <= 64 || IsDemoJobID(id)) && strings.TrimSpace(id) == id && !strings.ContainsAny(id, "/?#%\\") &&
		strings.IndexFunc(id, func(r rune) bool { return r < 0x21 || r == 0x7f }) < 0
}

func (c *Client) submit(ctx context.Context, resource, operation string, request SubmitRequest, keys ...string) (Job, error) {
	var job Job
	if request.Parameters == nil {
		request.Parameters = map[string]any{}
	}
	if len(keys) > 1 {
		return job, errors.New("idempotency_key_invalid")
	}
	key := ""
	if len(keys) == 1 {
		key = strings.TrimSpace(keys[0])
	} else {
		key = rand.Text()
	}
	if len(keys) == 1 && (key == "" || strings.ContainsAny(keys[0], "\r\n")) {
		return job, errors.New("idempotency_key_invalid")
	}
	if err := request.mergeMaxCost(); err != nil {
		return job, err
	}
	if err := c.validateGeneration(operation, request.GenerationRequest); err != nil {
		return job, err
	}
	if request.WebhookURL != "" {
		u, err := url.Parse(request.WebhookURL)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
			return job, &ParameterError{"webhook_url", "invalid_url"}
		}
	}
	if c.demo != nil && operation == "generate_3d" {
		// Demo mode never sends a submit and has no 3D sample to return.
		return job, ErrDemoOperationUnsupported
	}
	if c.demo != nil {
		// Demo submits stop after the quote and never reach the generations path.
		job, err := c.demoSubmit(ctx, resource, operation, request)
		if err != nil {
			return job, &SubmissionError{IdempotencyKey: key, Err: err}
		}
		return job, nil
	}
	// Transport retries reuse this exact key and encoded body.
	err := c.do(ctx, http.MethodPost, "/v1/"+resource+"/generations", key, request, &job)
	if err == nil && (!validJobID(job.ID) || !validJobStatus(job.Status)) {
		err = errors.New("response_invalid")
	}
	if err != nil {
		return job, &SubmissionError{IdempotencyKey: key, Err: err}
	}
	return job, err
}

func (c *Client) GetJob(ctx context.Context, id string) (Job, error) {
	var job Job
	if !validJobID(id) {
		return job, errors.New("job_id_invalid")
	}
	if IsDemoJobID(id) {
		return withDemoRaw(demoJob(decodeDemoID(id), demoNow())), nil
	}
	err := c.do(ctx, http.MethodGet, "/v1/jobs/"+id, "", nil, &job)
	if err == nil && (job.ID != id || !validJobStatus(job.Status)) {
		err = errors.New("response_invalid")
	}
	return job, err
}

func (c *Client) GetJobStatus(ctx context.Context, id string) (JobStatusResponse, error) {
	return c.GetJobStatusWithWait(ctx, id, 0)
}

// GetJobStatusWithWait long-polls: the Gateway holds the query for up to wait
// (whole seconds, capped at 30s) until the status changes, and answers a
// terminal Job at once. Keep the HTTP client timeout longer than wait.
func (c *Client) GetJobStatusWithWait(ctx context.Context, id string, wait time.Duration) (JobStatusResponse, error) {
	var status JobStatusResponse
	if !validJobID(id) {
		return status, errors.New("job_id_invalid")
	}
	if wait < 0 {
		return status, errors.New("wait_invalid")
	}
	if IsDemoJobID(id) {
		return demoJobStatusWithWait(ctx, id, min(wait, 30*time.Second))
	}
	path := "/v1/jobs/" + id + "/status"
	if seconds := int(wait / time.Second); seconds > 0 {
		path += "?wait=" + strconv.Itoa(seconds)
	}
	err := c.do(ctx, http.MethodGet, path, "", nil, &status)
	if err == nil && (status.ID != id || !validJobStatus(status.Status)) {
		err = errors.New("response_invalid")
	}
	return status, err
}

// CancelJob requests cancellation and returns the Job's latest state. A Job
// that already succeeded or failed cannot be cancelled: the Gateway answers 409
// YIR_JOB_NOT_CANCELLABLE and CancelJob returns that finished Job instead of
// the error. A nil error therefore does not mean the Job was cancelled; read
// Status and Cancellation, and settle a succeeded or failed Job as usual.
// Active demo Jobs return ErrDemoCancelUnsupported; use DemoScenarioCancel.
func (c *Client) CancelJob(ctx context.Context, id string) (Job, error) {
	var job Job
	if !validJobID(id) {
		return job, errors.New("job_id_invalid")
	}
	var err error
	if IsDemoJobID(id) {
		job, err = cancelDemoJob(id)
	} else {
		err = c.do(ctx, http.MethodPost, "/v1/jobs/"+id+"/cancel", "", nil, &job)
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) && apiErr.Status == http.StatusConflict && apiErr.Code == ErrCodeJobNotCancellable {
		return c.GetJob(ctx, id)
	}
	if err == nil && (job.ID != id || !validJobStatus(job.Status)) {
		err = errors.New("response_invalid")
	}
	return job, err
}

func (c *Client) do(ctx context.Context, method, path, key string, body, response any) error {
	result, raw, uncertain, err := c.send(ctx, method, path, key, body)
	if err == nil && (result.StatusCode < 200 || result.StatusCode >= 300) {
		err = responseAPIError(result.StatusCode, raw)
		var apiErr *APIError
		if errors.As(err, &apiErr) {
			if seconds, parseErr := strconv.Atoi(strings.TrimSpace(result.Header.Get("Retry-After"))); parseErr == nil && seconds > 0 {
				apiErr.RetryAfter = time.Duration(seconds) * time.Second
			} else if date, parseErr := http.ParseTime(result.Header.Get("Retry-After")); parseErr == nil {
				apiErr.RetryAfter = max(0, time.Until(date))
			}
		}
	}
	if err != nil && uncertain {
		return &SubmissionUncertainError{IdempotencyKey: key, Err: err}
	}
	if err != nil {
		return err
	}
	if json.Unmarshal(raw, response) != nil {
		return errors.New("response_invalid")
	}
	return nil
}

// send retries reads and keyed generation requests without changing their identity.
// Redirects are returned, never followed. uncertain reports a generation submit
// with an attempt whose outcome is unknown (transport error or 502/503/504).
func (c *Client) send(ctx context.Context, method, path, key string, body any) (*http.Response, []byte, bool, error) {
	if c == nil || c.httpClient == nil {
		return nil, nil, false, errors.New("client_uninitialized")
	}
	var data []byte
	var err error
	if body != nil {
		data, err = json.Marshal(body)
		if err != nil {
			return nil, nil, false, errors.New("request_encoding_failed")
		}
	}
	if c.httpClient.Timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, c.httpClient.Timeout)
		defer cancel()
	}
	canRetry := method == http.MethodGet || (method == http.MethodPost && key != "" &&
		(path == "/v1/images/generations" || path == "/v1/videos/generations" || path == "/v1/audio/generations" || path == "/v1/music/generations" || path == "/v1/3d/generations"))
	uncertain := false
	for attempt := 0; ; attempt++ {
		result, raw, err := c.sendOnce(ctx, method, path, key, data, body != nil)
		var networkError net.Error
		transient := errors.As(err, &networkError) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF)
		gatewayFailure := err == nil && (result.StatusCode == 502 || result.StatusCode == 503 || result.StatusCode == 504)
		// Once a keyed submit leaves the client, any failure to read a complete
		// answer (cancellation, HTTP/2 stream reset, cut-off body) leaves its
		// outcome unknown, even when the error is not one we retry.
		sent := err == nil || !errors.Is(err, errRequestNotSent)
		uncertain = uncertain || (canRetry && method == http.MethodPost && ((err != nil && sent) || gatewayFailure))
		if !canRetry || attempt >= 3 || ctx.Err() != nil || (err != nil && !transient) || (err == nil && !gatewayFailure) {
			return result, raw, uncertain, err
		}
		delay := 500 * time.Millisecond * time.Duration(1<<attempt)
		if result != nil {
			hint := result.Header.Get("Retry-After")
			if seconds, parseErr := strconv.Atoi(hint); parseErr == nil && seconds > 0 {
				if seconds > 60 {
					return result, raw, uncertain, err
				}
				delay = max(delay, time.Duration(seconds)*time.Second)
			} else if date, parseErr := http.ParseTime(hint); parseErr == nil {
				if time.Until(date) > time.Minute {
					return result, raw, uncertain, err
				}
				delay = max(delay, time.Until(date))
			}
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, nil, uncertain, ctx.Err()
		case <-timer.C:
		}
	}
}

// errRequestNotSent marks a failure before the request reached the network.
var errRequestNotSent = errors.New("request_creation_failed")

func (c *Client) sendOnce(ctx context.Context, method, path, key string, data []byte, hasBody bool) (*http.Response, []byte, error) {
	request, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return nil, nil, errRequestNotSent
	}
	request.Header.Set("Authorization", "Bearer "+c.apiKey)
	request.Header.Set("User-Agent", "yir-go/"+Version)
	request.Header.Set("Accept", "application/json")
	// net/http may otherwise replay a request carrying Idempotency-Key after a
	// connection failure. Only our bounded loop may replay the frozen request.
	request.GetBody = nil
	if hasBody {
		request.Header.Set("Content-Type", "application/json")
	}
	if key != "" {
		request.Header.Set("Idempotency-Key", key)
	}
	if c.referralCode != "" {
		request.Header.Set("Yir-Referral", c.referralCode)
	}
	result, err := c.httpClient.Do(request)
	if err != nil {
		return nil, nil, err
	}
	defer result.Body.Close()
	const maximumResponseBytes = 2 << 20
	raw, err := io.ReadAll(io.LimitReader(result.Body, maximumResponseBytes+1))
	if err != nil {
		return nil, nil, err
	}
	if len(raw) > maximumResponseBytes {
		return nil, nil, errors.New("response_too_large")
	}
	return result, raw, nil
}

func responseAPIError(status int, raw []byte) error {
	var envelope struct {
		Error     *APIError `json:"error"`
		RequestID string    `json:"request_id"`
	}
	if json.Unmarshal(raw, &envelope) != nil || envelope.Error == nil || envelope.Error.Code == "" {
		return &APIError{Status: status, Code: "http_error", RequestID: envelope.RequestID}
	}
	envelope.Error.Status = status
	envelope.Error.RequestID = envelope.RequestID
	return envelope.Error
}
