package yir

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"
)

// ParameterError identifies a local contract violation without echoing input values.
type ParameterError struct {
	Path string
	Code string
}

func (e *ParameterError) Error() string { return fmt.Sprintf("%s: %s", e.Path, e.Code) }

func validateParameters(rules []ModelParameterContract, parameters map[string]any) error {
	known := make(map[string]bool, len(rules))
	var pixelRatio, pixelTier string
	for _, rule := range rules {
		known[rule.Name] = true
		if raw, ok := parameters["size"]; ok && rule.Name == "size" && rule.PixelSize != nil {
			// Compare the wire value even for a named string or a custom JSON marshaler.
			value, err := normalizeParameter(raw)
			size, ok := value.(string)
			if err != nil || !ok {
				return &ParameterError{"parameters.size", "invalid_type"}
			}
			pixelRatio, pixelTier = rule.PixelSize.resolve(size)
			if pixelRatio == "" {
				return &ParameterError{"parameters.size", "invalid_enum"}
			}
		}
	}
	keys := make([]string, 0, len(parameters))
	for key := range parameters {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		if !known[key] {
			return &ParameterError{"parameters." + key, "unknown_parameter"}
		}
	}
	for _, rule := range rules {
		// A parameter type newer than this SDK is evaluated by the Gateway, not guessed locally.
		if !rule.localTypeKnown() {
			continue
		}
		path := "parameters." + rule.Name
		value, exists := parameters[rule.Name]
		if !exists {
			if rule.Default != nil {
				value = rule.Default
			} else if rule.Required {
				return &ParameterError{path, "required_parameter"}
			} else {
				continue
			}
		}
		if pixelRatio != "" && rule.Name == "size" && rule.PixelSize != nil {
			// The normalized size was fully validated ahead of dependent fields.
			continue
		}
		normalized, err := normalizeParameter(value)
		if err != nil {
			return &ParameterError{path, "invalid_type"}
		}
		if pixelTier != "" && exists && rule.Name == "resolution" {
			if text, ok := normalized.(string); ok && !strings.EqualFold(text, pixelTier) {
				return &ParameterError{path, "invalid_enum"}
			}
		}
		if pixelRatio != "" && exists && rule.Name == "aspect_ratio" {
			if text, ok := normalized.(string); ok {
				if text != pixelRatio && !strings.EqualFold(text, "auto") {
					return &ParameterError{path, "invalid_enum"}
				}
				continue
			}
		}
		if text, ok := normalized.(string); ok && rule.Type != "string" && containsString(rule.StringValues, text) {
			continue
		}
		switch rule.Type {
		case "string":
			if _, ok := normalized.(string); !ok {
				return &ParameterError{path, "invalid_type"}
			}
		case "boolean":
			_, ok := normalized.(bool)
			if !ok {
				return &ParameterError{path, "invalid_type"}
			}
		case "integer", "number":
			number, ok := parameterNumber(normalized)
			if !ok || (rule.Type == "integer" && !number.IsInt()) {
				return &ParameterError{path, "invalid_type"}
			}
			for index, bound := range []*float64{rule.Minimum, rule.Maximum} {
				if bound == nil {
					continue
				}
				limit, valid := new(big.Rat).SetString(strconv.FormatFloat(*bound, 'g', -1, 64))
				if !valid {
					return &ParameterError{path, "unsupported_contract_range"}
				}
				if index == 0 && number.Cmp(limit) < 0 {
					return &ParameterError{path, "below_minimum"}
				}
				if index == 1 && number.Cmp(limit) > 0 {
					return &ParameterError{path, "above_maximum"}
				}
			}
		default:
			return &ParameterError{path, "unsupported_contract_type"}
		}
		if len(rule.Values) > 0 {
			matched := false
			for _, allowed := range rule.Values {
				candidate, err := normalizeParameter(allowed)
				if err != nil {
					continue
				}
				if rule.Type == "integer" || rule.Type == "number" {
					a, aOK := parameterNumber(normalized)
					b, bOK := parameterNumber(candidate)
					matched = aOK && bOK && a.Cmp(b) == 0
				} else if rule.Type == "string" && (rule.Name == "resolution" || rule.Name == "aspect_ratio") {
					// Match Gateway labels without changing the request or the stricter size syntax.
					text, ok := candidate.(string)
					matched = ok && strings.EqualFold(normalized.(string), text)
				} else {
					matched = normalized == candidate
				}
				if matched {
					break
				}
			}
			if !matched {
				return &ParameterError{path, "invalid_enum"}
			}
		}
	}
	return nil
}

func (r *PixelSizeRange) resolve(size string) (ratio, tier string) {
	if len(size) > 11 {
		return "", ""
	}
	x, y, ok := strings.Cut(size, "x")
	w, ew := strconv.Atoi(x)
	h, eh := strconv.Atoi(y)
	if !ok || ew != nil || eh != nil || w < r.MinSide || h < r.MinSide || w > r.MaxSide || h > r.MaxSide ||
		w <= 0 || h <= 0 || strconv.Itoa(w) != x || strconv.Itoa(h) != y {
		return "", ""
	}
	a, b := w, h
	for b != 0 {
		a, b = b, a%b
	}
	tier = "1K"
	if int64(w)*int64(h) > int64(r.Max1KPixels) {
		tier = "2K"
	}
	return strconv.Itoa(w/a) + ":" + strconv.Itoa(h/a), tier
}

func parameterNumber(value any) (*big.Rat, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return nil, false
	}
	return new(big.Rat).SetString(string(number))
}

func normalizeParameter(value any) (any, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var result any
	err = decoder.Decode(&result)
	return result, err
}

func parameterInteger(value any) (*big.Int, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return nil, false
	}
	rational, ok := new(big.Rat).SetString(string(number))
	if !ok || !rational.IsInt() {
		return nil, false
	}
	return rational.Num(), true
}
