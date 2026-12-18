package yir

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestQwenExactPixelParameters(t *testing.T) {
	const model = "alibaba/qwen-image-3.0-pro"
	type dimension string
	for _, mode := range []string{"text", "image"} {
		op, ok := GetModelOperationContract(model, "generate_image", mode)
		if !ok {
			t.Fatal("missing operation")
		}
		copy := cloneModelOperationContract(op)
		found := false
		for i, rule := range op.Parameters {
			if rule.Name != "size" {
				continue
			}
			found = true
			if rule.PixelSize == nil || *rule.PixelSize != (PixelSizeRange{MinSide: 512, MaxSide: 2048, Max1KPixels: 2250000}) {
				t.Fatal("wrong range")
			}
			copy.Parameters[i].PixelSize.MaxSide = 0
			if rule.PixelSize.MaxSide != 2048 {
				t.Fatal("shared mutable range")
			}
		}
		if !found {
			t.Fatal("missing size")
		}
		for _, p := range []map[string]any{
			{}, {"size": dimension("699x725"), "aspect_ratio": dimension("699:725")}, {"aspect_ratio": "auto"},
			{"resolution": "1k", "aspect_ratio": "AUTO"}, {"size": "699x725", "resolution": "1k", "aspect_ratio": "AUTO"},
			{"size": "699x725", "aspect_ratio": "699:725"}, {"size": "631x732"},
			{"size": "1500x1500", "resolution": "1K"}, {"size": "1501x1500", "resolution": "2K"},
		} {
			if err := validateParameters(op.Parameters, p); err != nil {
				t.Fatal(err)
			}
		}
		for _, p := range []map[string]any{
			{"size": dimension("511x725")}, {"size": dimension("699x725"), "resolution": dimension("2K")},
			{"size": "0512x512"}, {"size": "2049x725"}, {"size": "512x511"}, {"size": "631X732"},
			{"size": "699x725", "resolution": "2K"}, {"size": "699x725", "resolution": "2k"},
			{"size": "699x725", "aspect_ratio": "1:1"}, {"aspect_ratio": "699:725"}, {"size": "2K"}, {"size": "3:4"},
		} {
			if err := validateParameters(op.Parameters, p); err == nil {
				t.Fatalf("invalid parameters accepted %v", p)
			}
		}
	}
}

func TestValidateDynamicParameters(t *testing.T) {
	min, max := 1.0, 4.0
	rules := []ModelParameterContract{
		{Name: "n", Type: "integer", Required: true, Minimum: &min, Maximum: &max},
		{Name: "quality", Type: "string", Default: "high", Values: []any{"high", "low"}},
	}
	for _, tc := range []struct {
		name   string
		params map[string]any
		code   string
	}{
		{"json integer", map[string]any{"n": json.Number("2.0")}, ""},
		{"Go integer", map[string]any{"n": 2}, ""},
		{"missing", nil, "required_parameter"},
		{"fraction", map[string]any{"n": 1.5}, "invalid_type"},
		{"numeric string", map[string]any{"n": "2"}, "invalid_type"},
		{"null", map[string]any{"n": nil}, "invalid_type"},
		{"range", map[string]any{"n": 5}, "above_maximum"},
		{"large exact number", map[string]any{"n": json.Number("9007199254740993")}, "above_maximum"},
		{"enum", map[string]any{"n": 1, "quality": "secret-value"}, "invalid_enum"},
		{"unknown", map[string]any{"n": 1, "provider_key": "secret-value"}, "unknown_parameter"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := validateParameters(rules, tc.params)
			if tc.code == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			var field *ParameterError
			if !errors.As(err, &field) || field.Code != tc.code {
				t.Fatalf("got %v, want %s", err, tc.code)
			}
		})
	}
}

func TestValidateUnknownModelLocally(t *testing.T) {
	err := ValidateModelParameters("unknown/model", "generate_image", "text", nil)
	var field *ParameterError
	if !errors.As(err, &field) || field.Code != "model_contract_unavailable" {
		t.Fatalf("got %v", err)
	}
}

func TestValidateParameterStringValues(t *testing.T) {
	min, max := 4.0, 30.0
	rules := []ModelParameterContract{{Name: "duration", Type: "integer", Default: 4, Minimum: &min, Maximum: &max, StringValues: []string{"auto"}}}
	if err := validateParameters(rules, map[string]any{"duration": "auto"}); err != nil {
		t.Fatal(err)
	}
	var field *ParameterError
	if err := validateParameters(rules, map[string]any{"duration": "adaptive"}); !errors.As(err, &field) || field.Code != "invalid_type" {
		t.Fatalf("got %v, want invalid_type", err)
	}
	// The published Seedance 2.5 reference contract accepts "auto"; its text contract does not.
	if err := ValidateModelParameters("bytedance/seedance-2.5", "generate_video", "reference", map[string]any{"duration": "auto", "aspect_ratio": "auto"}); err != nil {
		t.Fatal(err)
	}
	if err := ValidateModelParameters("bytedance/seedance-2.5", "generate_video", "text", map[string]any{"duration": "auto"}); !errors.As(err, &field) || field.Code != "invalid_type" {
		t.Fatalf("got %v, want invalid_type", err)
	}
}
