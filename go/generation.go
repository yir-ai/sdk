package yir

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/big"
	"regexp"
	"strings"
	"unicode/utf8"
)

// GenerationRequest is the common demand used for Quote and Submit.
// The endpoint selects image, video, audio or 3D generation; provider fields are not accepted.
// Music, sound-effect and text-to-speech parameters (n, duration, instrumental,
// lyrics_optimizer, style_weight, audio_weight, title, loop, prompt_influence, voice, as the model contract declares) are optional; nil
// Parameters are sent as an empty object. Length-priced models take
// parameters["duration"] in seconds; text-to-speech models take
// parameters["voice"], a preset voice ID of the model. 3D parameters (texture,
// pbr, face_limit, topology, n) are optional too; 3D image and multiview inputs
// leave Input.Prompt empty.
type GenerationRequest struct {
	// Deprecated: Omit for new requests; actual-cost settlement is the default.
	// Retained for legacy callers with the existing validation rules.
	BillingMode string `json:"billing_mode,omitempty"`
	// MaxCost is an optional decimal USD cap. Quotes use it for the fallback
	// preview. Reusing this request in SubmitRequest also applies the cap.
	MaxCost    *string         `json:"max_cost,omitempty"`
	Model      string          `json:"model"`
	Input      GenerationInput `json:"input"`
	Parameters map[string]any  `json:"parameters"`
	Routing    *Routing        `json:"routing,omitempty"`
	// Extra carries top-level request fields newer than this SDK; the Gateway
	// validates them. Fields this SDK models (see reservedRequestFields) are
	// rejected by validation and never sent from Extra. Unmarshal restores it.
	Extra map[string]any `json:"-"`
}

// reservedRequestFields are the top-level fields GenerationRequest and SubmitRequest model.
var reservedRequestFields = map[string]bool{"billing_mode": true, "model": true, "input": true, "parameters": true,
	"routing": true, "max_cost": true, "webhook_url": true, "end_user": true}

func (r GenerationRequest) MarshalJSON() ([]byte, error) {
	type plain GenerationRequest
	return marshalWithExtra(plain(r), r.Extra)
}

func (r *GenerationRequest) UnmarshalJSON(data []byte) error {
	type plain GenerationRequest
	var value plain
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	extra, err := unmarshalExtra(data)
	*r = GenerationRequest(value)
	r.Extra = extra
	return err
}

func marshalWithExtra(value any, extra map[string]any) ([]byte, error) {
	data, err := json.Marshal(value)
	if err != nil || len(extra) == 0 {
		return data, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	for key, item := range extra {
		if reservedRequestFields[key] {
			continue
		}
		if fields[key], err = json.Marshal(item); err != nil {
			return nil, err
		}
	}
	return json.Marshal(fields)
}

// unmarshalExtra keeps unmodeled top-level fields so a persisted request round-trips.
func unmarshalExtra(data []byte) (map[string]any, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	var extra map[string]any
	for key, raw := range fields {
		if reservedRequestFields[key] {
			continue
		}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		var value any
		if err := decoder.Decode(&value); err != nil {
			return nil, err
		}
		if extra == nil {
			extra = make(map[string]any)
		}
		extra[key] = value
	}
	return extra, nil
}

type GenerationInput struct {
	Type       string      `json:"type"`
	Prompt     string      `json:"prompt,omitempty"`
	References []Reference `json:"references,omitempty"`
	// Lyrics is music only: song lyrics, lines separated by \n, with optional
	// structure tags such as [Verse]. Only models that accept custom lyrics take
	// it; vocal music needs lyrics, lyrics_optimizer or instrumental as the
	// model supports. Omit it when instrumental or lyrics_optimizer is true,
	// and for sound effects.
	Lyrics string `json:"lyrics,omitempty"`
}

// Reference preserves its position and explicit media role. Role names are
// model contract data; the Gateway decides which roles and sources it accepts.
type Reference struct {
	Role string `json:"role"`
	// URL is a public HTTPS URL that Yir imports at submission (up to 100 MiB);
	// use FileID for larger media. Set exactly one of URL or FileID.
	URL    string `json:"url,omitempty"`
	FileID string `json:"file_id,omitempty"`
	// Subject groups reference_image photos into one named character on models
	// whose input constraint declares SubjectReferences; write @Subject in the
	// prompt. When any reference has a subject, all must be subject photos
	// unless the constraint's subject_references is mixed; there a
	// reference_audio with a subject is that subject's voice (or a standalone
	// voice when the subject has no photos), and where max_videos_per_subject
	// is declared a reference_video with a subject is a video character.
	Subject string `json:"subject,omitempty"`
	// Point is for video person swap (yir/video-person-swap) only: where the
	// person this photo replaces appears in the reference_video template, as
	// fractions of the frame (X, Y) at second T. Requires a reference_image
	// with a Subject (the position name).
	Point *ReferencePoint `json:"point,omitempty"`
	// DurationSeconds declares the length of a URL reference_video or
	// reference_audio (seconds, up to 3 decimals) so a quote can price input
	// media without Yir downloading the URL. Supported on Wan 3.0 and HappyWan
	// (including Prime), Seedance 2.0 (including Fast and Mini), 2.5 and 2.6
	// (including Flash), Muse Video 2.0 and MiniMax H3 variants. Quotes using
	// these lengths report Quote.InputDurationSource "declared". Omit for FileID.
	// Gemini Omni 1.2 Flash validates a 3-second clip limit without
	// using declared lengths in the estimate.
	// Submitted Jobs use measured durations after import.
	DurationSeconds *float64 `json:"duration_seconds,omitempty"`
}

// ReferencePoint is a face center in the template: X and Y are fractions of
// the frame width and height (0-1), T is the second of the template.
type ReferencePoint struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	T float64 `json:"t"`
}

// Routing preferences known to this SDK release. Routing.Preference is a
// plain string and the Gateway validates it, so newer values need no release.
const (
	// RoutingPreferenceCost orders channels by ascending price. It is the
	// Gateway default when Preference is empty.
	RoutingPreferenceCost = "cost"
	// RoutingPreferenceSpeed orders channels by ascending observed upstream
	// latency; channels with too few samples follow in price order.
	RoutingPreferenceSpeed = "speed"
)

// Routing fidelity floors known to this SDK release. Routing.Fidelity is a
// plain string and the Gateway validates it.
const (
	// RoutingFidelityOriginal uses only routes verified as untouched vendor API
	// output, plus the model's official channel.
	RoutingFidelityOriginal = "original"
	// RoutingFidelityGenuine excludes routes known to upscale or otherwise alter
	// the output. It is the Gateway default when Fidelity and the routing
	// profile leave it unset.
	RoutingFidelityGenuine = "genuine"
	// RoutingFidelityAny does not restrict routes; cheapest.
	RoutingFidelityAny = "any"
)

type Routing struct {
	Only     []string          `json:"only,omitempty"`
	Variants map[string]string `json:"variants,omitempty"`
	// Preference is one of the RoutingPreference constants; empty uses the
	// Gateway default (cost).
	Preference string `json:"preference,omitempty"`
	Fallback   *bool  `json:"fallback,omitempty"`
	// Fidelity is one of the RoutingFidelity constants; empty uses the routing
	// profile default (genuine). When every route is excluded the request fails
	// with ErrCodeFidelityExcluded.
	Fidelity string `json:"fidelity,omitempty"`
	// Accelerate controls route acceleration; nil uses the routing profile
	// default (on). When an image attempt stays unresolved upstream well past
	// the channel's usual completion time and another eligible route remains,
	// the Gateway cuts it off and retries on the next route. Requires fallback.
	// Set false to always wait for the first channel.
	Accelerate *bool `json:"accelerate,omitempty"`
	// MaxPremium caps the estimated increase over the first attempt.
	// Use "0", "20", "30", "50", "100", or "unlimited". Empty inherits the routing profile.
	MaxPremium string `json:"max_premium,omitempty"`
}

// ValidateGenerationWithCatalog checks current caller-supplied model rules and
// rejects models, operations and input modes the catalog does not describe.
// Clients configured with ModelContracts instead leave those to the Gateway.
// It does not determine current price, supply, media usage or authorization.
func ValidateGenerationWithCatalog(operation string, request GenerationRequest, catalog ModelContractCatalog) error {
	model, ok := findContractInCatalog(catalog, request.Model)
	if !ok {
		return &ParameterError{"model", "model_contract_unavailable"}
	}
	var contract *ModelOperationContract
	for _, wanted := range catalogOperations(operation) {
		for i := range model.Operations {
			candidate := &model.Operations[i]
			if contract == nil && candidate.Operation == wanted && containsString(candidate.InputModes, request.Input.Type) {
				contract = candidate
			}
		}
	}
	if contract == nil {
		return &ParameterError{"input.type", "operation_contract_unavailable"}
	}
	return validateGenerationWithContract(contract.Operation, request, contract)
}

// catalogOperations lists the contract operations a request operation may
// resolve to: the music methods also serve sound-effect and text-to-speech models.
func catalogOperations(operation string) []string {
	if operation == "generate_music" {
		return []string{"generate_music", "generate_sound_effect", "generate_speech"}
	}
	return []string{operation}
}

func isAudioOperation(operation string) bool {
	return operation == "generate_music" || operation == "generate_sound_effect" || operation == "generate_speech"
}

// speechVoicePattern is the shape of a preset voice ID; whether the voice
// exists is decided by the Gateway and the provider.
var speechVoicePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 _().\-]{0,127}$`)

// ValidateGenerationProtocol checks only stable request structure. New models
// are left for the Gateway unless the caller provides a current catalog.
func ValidateGenerationProtocol(operation string, request GenerationRequest) error {
	return validateGenerationWithContract(operation, request, nil)
}

func validateGenerationWithContract(operation string, request GenerationRequest, contract *ModelOperationContract) error {
	if request.BillingMode != "" && request.BillingMode != "actual" {
		return &ParameterError{"billing_mode", "invalid_value"}
	}
	if request.BillingMode == "actual" && request.MaxCost != nil {
		return &ParameterError{"max_cost", "billing_mode_conflict"}
	}
	if request.MaxCost != nil {
		if !decimalCostPattern.MatchString(*request.MaxCost) {
			return &ParameterError{"max_cost", "invalid_amount"}
		}
		amount, ok := new(big.Rat).SetString(*request.MaxCost)
		maximum, _ := new(big.Rat).SetString("9223372036854.775807")
		if !ok || amount.Cmp(maximum) > 0 {
			return &ParameterError{"max_cost", "invalid_amount"}
		}
	}
	if strings.TrimSpace(request.Model) == "" {
		return &ParameterError{"model", "model_required"}
	}
	if operation != "generate_image" && operation != "generate_video" && operation != "generate_3d" && !isAudioOperation(operation) {
		return &ParameterError{"operation", "invalid_operation"}
	}
	if request.Input.Type == "" {
		return &ParameterError{"input.type", "input_mode_invalid"}
	}
	layers := request.Input.Type == "layer_decomposition"
	videoWithMedia := operation == "generate_video" && (request.Input.Type == "image" || request.Input.Type == "reference")
	// Upscale enlarges 1-14 images, one output per input, and takes no prompt.
	upscale := request.Input.Type == "upscale"
	if (layers || upscale) && operation != "generate_image" {
		return &ParameterError{"input.type", "input_mode_invalid"}
	}
	if upscale && request.Input.Prompt != "" {
		return &ParameterError{"input.prompt", "not_allowed"}
	}
	if operation == "generate_3d" && request.Input.Type != "text" {
		// 3D takes text, one image or several views; image and multiview inputs take no prompt.
		if request.Input.Type != "image" && request.Input.Type != "multiview" {
			return &ParameterError{"input.type", "input_mode_invalid"}
		}
		if request.Input.Prompt != "" {
			return &ParameterError{"input.prompt", "not_allowed"}
		}
	} else if strings.TrimSpace(request.Input.Prompt) == "" && !layers && !upscale && !videoWithMedia {
		return &ParameterError{"input.prompt", "required_parameter"}
	}
	for key := range request.Extra {
		if reservedRequestFields[key] {
			return &ParameterError{"extra." + key, "reserved_field"}
		}
	}
	if isAudioOperation(operation) {
		if err := validateMusicInput(operation, request, contract != nil); err != nil {
			return err
		}
	} else if request.Input.Lyrics != "" {
		return &ParameterError{"input.lyrics", "not_allowed"}
	}
	if operation == "generate_3d" {
		if err := validate3DInput(request, contract); err != nil {
			return err
		}
	}
	var constraint *ModelInputConstraint
	if contract != nil {
		declared, ok := contract.InputConstraints[request.Input.Type]
		if !ok {
			return &ParameterError{"input.type", "input_contract_unavailable"}
		}
		constraint = &declared
	}
	constraint, contract, subjectErr := validateSubjectReferences(request, constraint, contract)
	if subjectErr != nil {
		return subjectErr
	}
	if constraint != nil && strings.TrimSpace(request.Input.Prompt) == "" && !constraint.PromptOptional {
		return &ParameterError{"input.prompt", "required_parameter"}
	}
	if constraint != nil {
		promptLength := utf8.RuneCountInString(strings.TrimSpace(request.Input.Prompt))
		if promptLength < constraint.MinPromptCharacters {
			return &ParameterError{"input.prompt", "prompt_too_short"}
		}
		if constraint.MaxPromptCharacters > 0 && promptLength > constraint.MaxPromptCharacters {
			return &ParameterError{"input.prompt", "prompt_too_long"}
		}
	}
	count := len(request.Input.References)
	if layers && (count != 1 || request.Input.References[0].Role != "reference_image") {
		return &ParameterError{"input.references", "invalid_reference_count"}
	}
	if upscale {
		if count < 1 || count > 14 {
			return &ParameterError{"input.references", "invalid_reference_count"}
		}
		for _, reference := range request.Input.References {
			if reference.Role != "reference_image" {
				return &ParameterError{"input.references", "invalid_reference_count"}
			}
		}
	}
	// Mixed subject mode counts ungrouped references plus subjects; role counts use ungrouped references only.
	mixed := constraint != nil && constraint.SubjectReferences != nil && constraint.SubjectReferences.Mixed
	items := count
	if mixed {
		subjects := make(map[string]bool)
		items = 0
		for _, reference := range request.Input.References {
			if reference.Subject == "" {
				items++
			} else if !subjects[reference.Subject] {
				subjects[reference.Subject] = true
				items++
			}
		}
	}
	if request.Input.Type == "text" && count != 0 || (request.Input.Type == "image" || request.Input.Type == "reference" || request.Input.Type == "multiview") && count == 0 ||
		constraint != nil && (items < constraint.MinReferences || items > constraint.MaxReferences) {
		return &ParameterError{"input.references", "invalid_reference_count"}
	}
	roles := make(map[string]int)
	seenReferences := make(map[Reference]bool)
	for i, reference := range request.Input.References {
		path := fmt.Sprintf("input.references[%d]", i)
		// Keyframes form an ordered sequence; repeating one (returning to the same shot) is intentional.
		if reference.Role != "keyframe" && seenReferences[reference] {
			return &ParameterError{"input.references", "duplicate_reference"}
		}
		seenReferences[reference] = true
		if reference.Role == "" || constraint != nil && !containsString(constraint.AllowedReferenceRoles, reference.Role) {
			return &ParameterError{path + ".role", "invalid_reference_role"}
		}
		if constraint != nil && reference.DurationSeconds != nil {
			limit := constraint.ReferenceCountsByRole[reference.Role].MaxInputSeconds
			if limit > 0 && !(*reference.DurationSeconds > 0 && *reference.DurationSeconds <= float64(limit)) {
				return &ParameterError{path + ".duration_seconds", "reference_duration_limit"}
			}
		}
		if !mixed || reference.Subject == "" {
			roles[reference.Role]++
		}
	}
	if contract != nil {
		if err := validateParameters(contract.Parameters, request.Parameters); err != nil {
			return err
		}
	}
	if constraint != nil {
		for _, required := range constraint.RequiredReferenceRoles {
			if roles[required] == 0 {
				return &ParameterError{"input.references", "required_reference_role"}
			}
		}
		for role, limit := range constraint.ReferenceCountsByRole {
			if roles[role] < limit.Minimum || roles[role] > limit.Maximum {
				return &ParameterError{"input.references", "invalid_reference_role_count"}
			}
		}
		if len(constraint.RequiredAnyReferenceRoles) > 0 {
			found := false
			for _, role := range constraint.RequiredAnyReferenceRoles {
				found = found || roles[role] > 0
			}
			if !found {
				return &ParameterError{"input.references", "required_reference_role"}
			}
		}
		if roles["first_frame"] > 0 && roles["last_frame"] > 0 {
			if raw, set := request.Parameters["resolution"]; set && constraint.FirstLastFrameResolution != "" {
				value, _ := normalizeParameter(raw)
				if text, ok := value.(string); !ok || !strings.EqualFold(text, constraint.FirstLastFrameResolution) {
					return &ParameterError{"parameters.resolution", "invalid_enum"}
				}
			}
			if raw, set := request.Parameters["generate_audio"]; set && constraint.FirstLastFrameSilentOnly {
				if value, _ := normalizeParameter(raw); value != false {
					return &ParameterError{"parameters.generate_audio", "invalid_enum"}
				}
			}
		}
		var duration any = request.Parameters["duration"]
		if duration == nil {
			for _, parameter := range contract.Parameters {
				if parameter.Name == "duration" {
					duration = parameter.Default
				}
			}
		}
		normalizedDuration, _ := normalizeParameter(duration)
		seconds, hasDuration := parameterInteger(normalizedDuration)
		for role, limit := range constraint.ReferenceCountsByRole {
			if maximum := limit.MaxDurationWithMultiple; maximum > 0 && roles[role] > 1 && hasDuration && seconds.Cmp(big.NewInt(int64(maximum))) > 0 {
				return &ParameterError{"parameters.duration", "reference_duration_limit"}
			}
		}
		for role, maximum := range constraint.MaxDurationByReferenceRole {
			if roles[role] > 0 && hasDuration && seconds.Cmp(big.NewInt(int64(maximum))) > 0 {
				return &ParameterError{"parameters.duration", "reference_duration_limit"}
			}
		}
	}
	return validateRouting(request.Routing)
}

// validateMusicInput applies the protocol rules shared by every music model:
// lyrics, instrumental and the lyrics optimizer exclude each other, and sound
// effects take no lyrics. Music (a cover of one source song) and
// text-to-speech (the voice of one recording) take a reference input.
// Text-to-speech reads input.prompt aloud and takes only n and voice. n, duration and the accepted switches come from the model
// contract. Without a contract generate_music may name a sound-effect or
// text-to-speech model, so a missing lyrics source and a voice on a music
// model are left to the Gateway.
func validateMusicInput(operation string, request GenerationRequest, contractKnown bool) error {
	if v, ok := request.Parameters["duration"]; ok && operation == "generate_sound_effect" {
		normalized, err := normalizeParameter(v)
		n, valid := parameterNumber(normalized)
		if err != nil || !valid || n.Cmp(big.NewRat(1, 2)) < 0 || n.Cmp(big.NewRat(30, 1)) > 0 || !new(big.Rat).Mul(n, big.NewRat(1000, 1)).IsInt() {
			return &ParameterError{"parameters.duration", "invalid_value"}
		}
	}
	if v, ok := request.Parameters["loop"]; ok {
		if _, valid := v.(bool); !valid {
			return &ParameterError{"parameters.loop", "invalid_type"}
		}
	}
	for _, name := range []string{"style_weight", "audio_weight", "prompt_influence"} {
		if v, ok := request.Parameters[name]; ok {
			normalized, err := normalizeParameter(v)
			n, valid := parameterNumber(normalized)
			if err != nil || !valid {
				return &ParameterError{"parameters." + name, "invalid_type"}
			}
			if n.Sign() < 0 || n.Cmp(big.NewRat(1, 1)) > 0 || name != "prompt_influence" && !new(big.Rat).Mul(n, big.NewRat(100, 1)).IsInt() {
				return &ParameterError{"parameters." + name, "invalid_value"}
			}
		}
	}
	if request.Input.Type != "text" && (request.Input.Type != "reference" || operation == "generate_sound_effect") {
		return &ParameterError{"input.type", "input_mode_invalid"}
	}
	flags := make(map[string]bool, 2)
	for _, name := range []string{"instrumental", "lyrics_optimizer"} {
		value, present := request.Parameters[name]
		if !present || value == nil {
			continue
		}
		flag, ok := value.(bool)
		if !ok {
			return &ParameterError{"parameters." + name, "invalid_type"}
		}
		flags[name] = flag
	}
	if value, present := request.Parameters["voice"]; present && value != nil {
		voice, ok := value.(string)
		if !ok {
			return &ParameterError{"parameters.voice", "invalid_type"}
		}
		if !speechVoicePattern.MatchString(voice) {
			return &ParameterError{"parameters.voice", "invalid_value"}
		}
	}
	hasLyrics := request.Input.Lyrics != ""
	if value, ok := request.Parameters["title"]; ok {
		title, isString := value.(string)
		if !isString || strings.IndexByte(title, 0) >= 0 || strings.TrimSpace(title) == "" || len([]rune(title)) > 80 || operation != "generate_music" || (!hasLyrics && request.Input.Type != "reference") {
			return &ParameterError{"parameters.title", "invalid_value"}
		}
	}
	if operation == "generate_speech" {
		if hasLyrics {
			return &ParameterError{"input.lyrics", "not_allowed"}
		}
		for _, name := range []string{"duration", "instrumental", "lyrics_optimizer"} {
			if _, present := request.Parameters[name]; present {
				return &ParameterError{"parameters." + name, "unknown_parameter"}
			}
		}
		return nil
	}
	switch {
	case hasLyrics && strings.TrimSpace(request.Input.Lyrics) == "":
		return &ParameterError{"input.lyrics", "invalid_value"}
	case hasLyrics && operation == "generate_sound_effect":
		return &ParameterError{"input.lyrics", "not_allowed"}
	case flags["instrumental"] && flags["lyrics_optimizer"]:
		return &ParameterError{"parameters.lyrics_optimizer", "parameter_conflict"}
	case hasLyrics && (flags["instrumental"] || flags["lyrics_optimizer"]):
		return &ParameterError{"input.lyrics", "not_allowed"}
	case contractKnown && operation == "generate_music" && !hasLyrics && !flags["instrumental"] && !flags["lyrics_optimizer"]:
		return &ParameterError{"input.lyrics", "required_parameter"}
	}
	return nil
}

// validate3DInput applies the protocol rules shared by every 3D model
// (Input.Type is already text, image or multiview): one image or several views
// of one object, and pbr needs a texture. Allowed values, defaults and
// face_limit ranges come from the model contract.
func validate3DInput(request GenerationRequest, contract *ModelOperationContract) error {
	for _, name := range []string{"texture", "topology"} {
		if value, present := request.Parameters[name]; present && value != nil {
			if _, ok := value.(string); !ok {
				return &ParameterError{"parameters." + name, "invalid_type"}
			}
		}
	}
	pbr, present := request.Parameters["pbr"]
	if present && pbr != nil {
		if _, ok := pbr.(bool); !ok {
			return &ParameterError{"parameters.pbr", "invalid_type"}
		}
	}
	for _, name := range []string{"face_limit", "n"} {
		value, present := request.Parameters[name]
		if !present || value == nil {
			continue
		}
		normalized, err := normalizeParameter(value)
		if err != nil {
			return &ParameterError{"parameters." + name, "invalid_type"}
		}
		if number, ok := parameterInteger(normalized); !ok || number.Sign() <= 0 {
			return &ParameterError{"parameters." + name, "invalid_type"}
		}
	}
	texture, hasTexture := request.Parameters["texture"]
	if (!hasTexture || texture == nil) && contract != nil {
		for _, parameter := range contract.Parameters {
			if parameter.Name == "texture" {
				texture = parameter.Default
			}
		}
	}
	if texture == "none" && pbr == true {
		return &ParameterError{"parameters.pbr", "parameter_conflict"}
	}
	count := len(request.Input.References)
	if request.Input.Type == "image" && count != 1 || request.Input.Type == "multiview" && (count < 2 || count > 4) {
		return &ParameterError{"input.references", "invalid_reference_count"}
	}
	if request.Input.Type == "multiview" {
		roles := make(map[string]bool, count)
		for _, reference := range request.Input.References {
			if roles[reference.Role] {
				return &ParameterError{"input.references", "invalid_reference_role_count"}
			}
			roles[reference.Role] = true
		}
		if !roles["front_view"] {
			return &ParameterError{"input.references", "required_reference_role"}
		}
	}
	return nil
}

func findContractInCatalog(catalog ModelContractCatalog, model string) (StaticModelContract, bool) {
	for _, contract := range catalog.Models {
		if contract.ID == model || containsString(contract.Aliases, model) {
			return contract, true
		}
	}
	return StaticModelContract{}, false
}

// validateRouting checks value shapes only; provider codes, preferences and
// limits are Gateway facts so newer values do not need an SDK release.
func validateRouting(routing *Routing) error {
	if routing == nil {
		return nil
	}
	seen := make(map[string]bool)
	for _, provider := range routing.Only {
		if provider == "" || seen[provider] {
			return &ParameterError{"routing.only", "invalid_provider"}
		}
		seen[provider] = true
	}
	for provider, variant := range routing.Variants {
		if provider == "" || variant == "" {
			return &ParameterError{"routing.variants", "invalid_variant"}
		}
	}
	return nil
}
