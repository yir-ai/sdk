package yir

import (
	"errors"
	"fmt"
	"testing"
)

// Upscale (Nano Banana 3): 1-14 reference images, one output per input, no prompt.
func TestUpscaleProtocolValidation(t *testing.T) {
	refs := func(n int, role string) []Reference {
		out := make([]Reference, n)
		for i := range out {
			out[i] = Reference{Role: role, FileID: fmt.Sprintf("file_%d", i)}
		}
		return out
	}
	base := func() GenerationRequest {
		return GenerationRequest{Model: "google/nano-banana-3", Input: GenerationInput{Type: "upscale", References: refs(2, "reference_image")},
			Parameters: map[string]any{"resolution": "4K"}}
	}
	if err := ValidateGenerationProtocol("generate_image", base()); err != nil {
		t.Fatalf("valid upscale rejected: %v", err)
	}
	for _, tc := range []struct {
		name      string
		operation string
		change    func(*GenerationRequest)
		path      string
	}{
		{"prompt", "generate_image", func(r *GenerationRequest) { r.Input.Prompt = "sharper" }, "input.prompt"},
		{"no images", "generate_image", func(r *GenerationRequest) { r.Input.References = nil }, "input.references"},
		{"15 images", "generate_image", func(r *GenerationRequest) { r.Input.References = refs(15, "reference_image") }, "input.references"},
		{"mask", "generate_image", func(r *GenerationRequest) { r.Input.References = refs(1, "mask") }, "input.references"},
		{"video", "generate_video", func(r *GenerationRequest) {}, "input.type"},
	} {
		request := base()
		tc.change(&request)
		var parameterErr *ParameterError
		if err := ValidateGenerationProtocol(tc.operation, request); !errors.As(err, &parameterErr) || parameterErr.Path != tc.path {
			t.Fatalf("%s: got %v, want error at %s", tc.name, err, tc.path)
		}
	}
}
