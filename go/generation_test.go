package yir

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestRoutingMaxPremium(t *testing.T) {
	for _, tier := range []string{"", "0", "20", "30", "50", "100", "unlimited"} {
		data, err := json.Marshal(Routing{MaxPremium: tier})
		if err != nil {
			t.Fatal(err)
		}
		want := `{"max_premium":"` + tier + `"}`
		if tier == "" {
			want = "{}"
		}
		if string(data) != want {
			t.Errorf("got %s, want %s", data, want)
		}
	}
}

func TestGenerationValidation(t *testing.T) {
	base := GenerationRequest{Model: "openai/gpt-image-2", Input: GenerationInput{Type: "text", Prompt: "observatory"}}
	for _, tc := range []struct {
		name   string
		change func(*GenerationRequest)
		path   string
	}{
		{"valid defaults", func(r *GenerationRequest) {}, ""},
		{"unknown model", func(r *GenerationRequest) { r.Model = "future/model" }, "model"},
		{"unknown mode", func(r *GenerationRequest) { r.Input.Type = "reference" }, "input.type"},
		{"missing prompt", func(r *GenerationRequest) { r.Input.Prompt = " " }, "input.prompt"},
		{"text rejects refs", func(r *GenerationRequest) {
			r.Input.References = []Reference{{Role: "reference_image", FileID: "file_1"}}
		}, "input.references"},
		{"image needs ref", func(r *GenerationRequest) { r.Input.Type = "image" }, "input.references"},
		{"wrong role", func(r *GenerationRequest) {
			r.Input.Type = "image"
			r.Input.References = []Reference{{Role: "last_frame", FileID: "file_1"}}
		}, "input.references[0].role"},
		{"empty role", func(r *GenerationRequest) {
			r.Input.Type = "image"
			r.Input.References = []Reference{{FileID: "file_1"}}
		}, "input.references[0].role"},
		// Source formats and routing codes are Gateway facts.
		{"gateway-owned source format", func(r *GenerationRequest) {
			r.Input.Type = "image"
			r.Input.References = []Reference{{Role: "reference_image", URL: "https://example.com/a"}}
		}, ""},
		{"dynamic unknown parameter", func(r *GenerationRequest) { r.Parameters = map[string]any{"provider_key": "secret"} }, "parameters.provider_key"},
		{"gateway-owned routing values", func(r *GenerationRequest) {
			r.Routing = &Routing{Only: []string{"Future"}, Variants: map[string]string{"b": "standard"}, Preference: RoutingPreferenceSpeed}
		}, ""},
		{"duplicate provider", func(r *GenerationRequest) { r.Routing = &Routing{Only: []string{"a", "a"}} }, "routing.only"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := base
			tc.change(&r)
			err := ValidateGeneration("generate_image", r)
			if tc.path == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			var field *ParameterError
			if !errors.As(err, &field) || field.Path != tc.path {
				t.Fatalf("got %v, want path %s", err, tc.path)
			}
		})
	}
}

func TestGenerationRequestPromptJSON(t *testing.T) {
	for _, tc := range []struct {
		name    string
		request GenerationRequest
	}{
		{"3D image", image3DRequest("tripo-p2")},
		{"3D multiview", multiview3DRequest("hi3d-v3.0", "front_view", "back_view")},
		{"upscale", GenerationRequest{Model: "google/nano-banana-3", Input: GenerationInput{Type: "upscale", References: views3D("reference_image")}}},
		{"layers", GenerationRequest{Model: "bytedance/seedream-5.5", Input: GenerationInput{Type: "layer_decomposition", References: views3D("reference_image")}}},
		{"optional video prompt", GenerationRequest{Model: "google/veo-3.1-generate-001", Input: GenerationInput{Type: "image", References: views3D("first_frame")}}},
		{"text", text3DRequest()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, request := range []any{tc.request, SubmitRequest{GenerationRequest: tc.request}} {
				data, err := json.Marshal(request)
				if err != nil {
					t.Fatal(err)
				}
				var body struct {
					Input map[string]any `json:"input"`
				}
				if err := json.Unmarshal(data, &body); err != nil || body.Input == nil {
					t.Fatalf("%T: missing input or invalid JSON: %v", request, err)
				}
				got, present := body.Input["prompt"]
				if want := tc.request.Input.Prompt; want == "" {
					if present {
						t.Errorf("%T: empty prompt must be omitted, got %q", request, got)
					}
				} else if got != want {
					t.Errorf("%T: got prompt %q, want %q", request, got, want)
				}
			}
		})
	}
}

func TestGenerationValidationPreservesReferencesAndDefaults(t *testing.T) {
	r := GenerationRequest{Model: "openai/gpt-image-2", Input: GenerationInput{Type: "image", Prompt: "merge", References: []Reference{{Role: "reference_image", FileID: "file_22222222-2222-4222-8222-222222222222"}, {Role: "reference_image", FileID: "file_11111111-1111-4111-8111-111111111111"}}}}
	before, _ := json.Marshal(r)
	if err := ValidateGeneration("generate_image", r); err != nil {
		t.Fatal(err)
	}
	after, _ := json.Marshal(r)
	if string(before) != string(after) {
		t.Fatal("validation mutated request identity")
	}
}

func TestExactSizeValidationPreservesPixelsWithoutTierDefaults(t *testing.T) {
	r := GenerationRequest{Model: "bytedance/seedream-5.0-pro", Input: GenerationInput{Type: "text", Prompt: "scene"}, Parameters: map[string]any{"size": "3136x1344"}}
	before, _ := json.Marshal(r)
	if err := ValidateGeneration("generate_image", r); err != nil {
		t.Fatal(err)
	}
	after, _ := json.Marshal(r)
	if string(before) != string(after) {
		t.Fatal("size validation changed the request")
	}
	r.Parameters["size"] = "3137x1344"
	if err := ValidateGeneration("generate_image", r); err == nil {
		t.Fatal("unknown size accepted by catalog validation")
	}
}
