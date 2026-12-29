package yir

import (
	"maps"
)

type ModelContractLocale struct {
	Label       string `json:"label"`
	Description string `json:"description"`
}

// PixelSizeRange specifies the inclusive bounds for a WIDTHxHEIGHT size.
// Areas above Max1KPixels use the 2K tier.
type PixelSizeRange struct {
	MinSide     int `json:"min_side"`
	MaxSide     int `json:"max_side"`
	Max1KPixels int `json:"max_1k_pixels"`
}

type ModelParameterContract struct {
	Name      string          `json:"name"`
	Type      string          `json:"type"`
	Required  bool            `json:"required"`
	Values    []any           `json:"values,omitempty"`
	PixelSize *PixelSizeRange `json:"pixel_size,omitempty"`
	// StringValues lists extra string values a numeric parameter accepts, such as duration "auto";
	// the Gateway enforces their conditions.
	StringValues []string `json:"string_values,omitempty"`
	// Ignored is true when the Gateway still accepts and validates the parameter for older
	// requests but it has no effect, because the output follows the input media.
	Ignored bool                           `json:"ignored,omitempty"`
	Default any                            `json:"default,omitempty"`
	Minimum *float64                       `json:"minimum,omitempty"`
	Maximum *float64                       `json:"maximum,omitempty"`
	Control string                         `json:"control"`
	Locales map[string]ModelContractLocale `json:"locales"`
}

type ModelInputConstraint struct {
	PromptOptional      bool `json:"prompt_optional,omitempty"`
	MinPromptCharacters int  `json:"min_prompt_characters,omitempty"`
	// MaxPromptCharacters is the prompt limit in Unicode characters; 0 means none is declared.
	MaxPromptCharacters        int                            `json:"max_prompt_characters,omitempty"`
	MinReferences              int                            `json:"min_references"`
	MaxReferences              int                            `json:"max_references"`
	AllowedReferenceRoles      []string                       `json:"allowed_reference_roles"`
	RequiredReferenceRoles     []string                       `json:"required_reference_roles,omitempty"`
	MaxDurationByReferenceRole map[string]int                 `json:"max_duration_by_reference_role,omitempty"`
	FirstLastFrameResolution   string                         `json:"first_last_frame_resolution,omitempty"`
	FirstLastFrameSilentOnly   bool                           `json:"first_last_frame_silent_only,omitempty"`
	ReferenceCountsByRole      map[string]ReferenceCountRange `json:"reference_counts_by_role,omitempty"`
	RequiredAnyReferenceRoles  []string                       `json:"required_any_reference_roles,omitempty"`
	SubjectReferences          *SubjectReferenceLimits        `json:"subject_references,omitempty"`
}

// localTypeKnown reports whether this SDK can check values of the parameter's type;
// newer types are left to the Gateway.
func (p ModelParameterContract) localTypeKnown() bool {
	return p.Type == "string" || p.Type == "integer" || p.Type == "number" || p.Type == "boolean"
}

type ReferenceCountRange struct {
	Minimum                 int `json:"minimum"`
	Maximum                 int `json:"maximum"`
	MaxInputSeconds         int `json:"max_input_seconds,omitempty"`
	MaxDurationWithMultiple int `json:"max_duration_with_multiple,omitempty"`
}

type ModelOperationContract struct {
	Operation        string                          `json:"operation"`
	InputModes       []string                        `json:"input_modes"`
	InputConstraints map[string]ModelInputConstraint `json:"input_constraints"`
	RequestSchema    string                          `json:"request_schema"`
	Parameters       []ModelParameterContract        `json:"parameters"`
}

type ModelLifecycle struct {
	DeprecatedAt string `json:"deprecated_at,omitempty"`
	RetiredAt    string `json:"retired_at,omitempty"`
	Reason       string `json:"reason"`
	MigrationURL string `json:"migration_url,omitempty"`
}

type SpecificationLifecycle struct {
	ID         string              `json:"id"`
	Operation  string              `json:"operation"`
	InputModes []string            `json:"input_modes,omitempty"`
	Parameters map[string][]string `json:"parameters,omitempty"`
	Lifecycle  ModelLifecycle      `json:"lifecycle"`
}

type StaticModelContract struct {
	Lifecycle               *ModelLifecycle                `json:"lifecycle,omitempty"`
	SpecificationLifecycles []SpecificationLifecycle       `json:"specification_lifecycles,omitempty"`
	ID                      string                         `json:"id"`
	Aliases                 []string                       `json:"aliases"`
	Locales                 map[string]ModelContractLocale `json:"locales"`
	Operations              []ModelOperationContract       `json:"operations"`
}

type ModelContractCatalog struct {
	SchemaVersion string                `json:"schema_version"`
	SchemaRef     string                `json:"schema_ref"`
	Version       string                `json:"version,omitempty"`
	Models        []StaticModelContract `json:"models"`
}

func normalizeGeneratedIntegerValues(catalog *ModelContractCatalog) {
	for modelIndex := range catalog.Models {
		for operationIndex := range catalog.Models[modelIndex].Operations {
			parameters := catalog.Models[modelIndex].Operations[operationIndex].Parameters
			for parameterIndex := range parameters {
				parameter := &parameters[parameterIndex]
				if parameter.Type != "integer" {
					continue
				}
				parameter.Default = jsonNumberToInt(parameter.Default)
				for valueIndex := range parameter.Values {
					parameter.Values[valueIndex] = jsonNumberToInt(parameter.Values[valueIndex])
				}
			}
		}
	}
}

func jsonNumberToInt(value any) any {
	number, ok := value.(float64)
	if !ok {
		return value
	}
	integer := int(number)
	if float64(integer) == number {
		return integer
	}
	return value
}

func cloneStaticModelContracts(source []StaticModelContract) []StaticModelContract {
	result := make([]StaticModelContract, len(source))
	for index, contract := range source {
		result[index] = cloneStaticModelContract(contract)
	}
	return result
}

func cloneStaticModelContract(source StaticModelContract) StaticModelContract {
	result := source
	result.Aliases = append([]string(nil), source.Aliases...)
	result.Locales = cloneModelContractLocales(source.Locales)
	result.Operations = make([]ModelOperationContract, len(source.Operations))
	for index, operation := range source.Operations {
		result.Operations[index] = cloneModelOperationContract(operation)
	}
	return result
}

func cloneModelOperationContract(source ModelOperationContract) ModelOperationContract {
	result := source
	result.InputModes = append([]string(nil), source.InputModes...)
	result.InputConstraints = make(map[string]ModelInputConstraint, len(source.InputConstraints))
	for inputMode, constraint := range source.InputConstraints {
		constraint.AllowedReferenceRoles = append([]string(nil), constraint.AllowedReferenceRoles...)
		constraint.RequiredReferenceRoles = append([]string(nil), constraint.RequiredReferenceRoles...)
		constraint.ReferenceCountsByRole = maps.Clone(constraint.ReferenceCountsByRole)
		constraint.RequiredAnyReferenceRoles = append([]string(nil), constraint.RequiredAnyReferenceRoles...)
		constraint.MaxDurationByReferenceRole = cloneStringIntMap(constraint.MaxDurationByReferenceRole)
		constraint.SubjectReferences = cloneSubjectReferenceLimits(constraint.SubjectReferences)
		result.InputConstraints[inputMode] = constraint
	}
	result.Parameters = make([]ModelParameterContract, len(source.Parameters))
	for index, parameter := range source.Parameters {
		parameter.Values = append([]any(nil), parameter.Values...)
		if parameter.PixelSize != nil {
			pixels := *parameter.PixelSize
			parameter.PixelSize = &pixels
		}
		parameter.StringValues = append([]string(nil), parameter.StringValues...)
		parameter.Minimum = cloneFloatPointer(parameter.Minimum)
		parameter.Maximum = cloneFloatPointer(parameter.Maximum)
		parameter.Locales = cloneModelContractLocales(parameter.Locales)
		result.Parameters[index] = parameter
	}
	return result
}

func cloneFloatPointer(source *float64) *float64 {
	if source == nil {
		return nil
	}
	value := *source
	return &value
}

func cloneModelContractLocales(source map[string]ModelContractLocale) map[string]ModelContractLocale {
	result := make(map[string]ModelContractLocale, len(source))
	for locale, value := range source {
		result[locale] = value
	}
	return result
}

func cloneStringIntMap(source map[string]int) map[string]int {
	if source == nil {
		return nil
	}
	result := make(map[string]int, len(source))
	for key, value := range source {
		result[key] = value
	}
	return result
}

func containsString(values []string, candidate string) bool {
	for _, value := range values {
		if value == candidate {
			return true
		}
	}
	return false
}
