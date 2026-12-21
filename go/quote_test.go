package yir

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestQuotePriceDifferenceMetadata(t *testing.T) {
	var q Quote
	if err := json.Unmarshal([]byte(`{"object":"quote","supply":{"available":true,"requires_max_cost":true,"issues":[]},"model":"future/image","operation":"generate_image","input_mode":"text","parameters":{},"currency":"USD","expires_at":1,"primary":{"kind":"fixed","amount":"0.02"},"max":{"kind":"fixed","amount":"0.05"},"official":{"kind":"unavailable","reason":"missing"},"price_difference_percent":{"min":-10,"max":20,"reference_amount_micros":50000}}`), &q); err != nil {
		t.Fatal(err)
	}
	if q.PriceDifferencePercent == nil || q.PriceDifferencePercent.Min != -10 || q.PriceDifferencePercent.ReferenceAmountMicros == nil || *q.PriceDifferencePercent.ReferenceAmountMicros != 50000 {
		t.Fatal("comparison metadata lost")
	}
	if err := q.Validate(); err != nil {
		t.Fatal(err)
	}
	negative := int64(-1)
	for _, diff := range []QuotePriceDifference{{Min: 2, Max: 1}, {Min: math.NaN()}, {Max: math.Inf(1)}, {ReferenceAmountMicros: &negative}} {
		q.PriceDifferencePercent = &diff
		if q.Validate() == nil {
			t.Fatal("invalid comparison accepted")
		}
	}
}

func fixedQuotePrice(amount string) QuotePrice { return QuotePrice{Kind: "fixed", Amount: &amount} }

func TestQuoteOutputEstimateDoesNotRequireOrCreateBudget(t *testing.T) {
	q := Quote{Object: "quote", Model: "openai/gpt-image-2", Operation: "generate_image", InputMode: "text", Parameters: map[string]any{}, Currency: "USD", ExpiresAt: 1,
		Supply:   QuoteSupply{Available: true},
		Primary:  QuotePrice{Kind: "unavailable", Reason: "missing"},
		Official: QuotePrice{Kind: "estimate", Amount: fixedQuotePrice("0.042390").Amount, Estimate: &QuoteEstimate{Scope: "output_only", OutputTokens: 1413}}}
	if err := q.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, assumption := range []*QuoteEstimate{nil, {OutputTokens: 1413}, {Scope: "output_only", OutputTokens: -1}, {Scope: "output_only", OutputTokens: 1_000_001}} {
		q.Official.Estimate = assumption
		if q.Validate() == nil {
			t.Fatal("invalid estimate accepted")
		}
	}
	var newer QuotePrice
	if err := json.Unmarshal([]byte(`{"kind":"estimate","amount":"0.04","estimate":{"scope":"complete","output_seconds":8}}`), &newer); err != nil {
		t.Fatal(err)
	}
	q.Official = newer
	if err := q.Validate(); err != nil {
		t.Fatalf("newer estimate scope rejected: %v", err)
	}
	if err := json.Unmarshal([]byte(`{"kind":"estimate","amount":"0.04","estimate":{"scope":"output_only","output_tokens":0}}`), &newer); err != nil {
		t.Fatal(err)
	}
	q.Official = newer
	if q.Validate() == nil {
		t.Fatal("zero usage accepted")
	}
}

func TestQuoteValidatesUnavailableAndExactAmounts(t *testing.T) {
	base := Quote{Object: "quote", Model: "openai/gpt-image-2", Operation: "generate_image", InputMode: "text", Parameters: map[string]any{}, Currency: "USD", ExpiresAt: 1,
		Supply:  QuoteSupply{Available: true},
		Primary: fixedQuotePrice("0.02"), Official: QuotePrice{Kind: "unavailable", Reason: "missing"}}
	if err := base.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Quote){
		func(q *Quote) { q.Primary.Amount = nil },
		func(q *Quote) { q.Primary = fixedQuotePrice("1e-2") },
		func(q *Quote) { q.Official.Amount = fixedQuotePrice("0").Amount },
		func(q *Quote) { q.Official.Reason = "" },
		func(q *Quote) { q.Currency = "CNY" },
		func(q *Quote) { q.ExpectedAmount = fixedQuotePrice("-0.01").Amount },
		func(q *Quote) { q.ExpectedAmount = fixedQuotePrice("").Amount },
	} {
		q := base
		change(&q)
		if err := q.Validate(); err == nil {
			t.Fatal("invalid quote accepted")
		}
	}
	expected := base
	expected.ExpectedAmount = fixedQuotePrice("0.035").Amount
	if err := expected.Validate(); err != nil {
		t.Fatal(err)
	}
	unknown := base
	unknown.Primary = QuotePrice{Kind: "unavailable", Reason: "missing"}
	if err := unknown.Validate(); err != nil {
		t.Fatal(err)
	}
}

// The Gateway still returns deprecated compatibility fields; this SDK ignores them.
func TestQuoteIgnoresDeprecatedCompatibilityFields(t *testing.T) {
	var q Quote
	if err := json.Unmarshal([]byte(`{"object":"quote","supply":{"available":true,"requires_max_cost":false,"issues":[]},"model":"openai/gpt-image-2","operation":"generate_image","input_mode":"text","parameters":{},"currency":"USD","expires_at":1,"primary":{"kind":"fixed","amount":"0.02"},"max":{"kind":"fixed","amount":"0.02"},"official":{"kind":"fixed","amount":"0.04"},"has_verifiable_upper_bound":false,"single_attempt_upper_bound":null}`), &q); err != nil {
		t.Fatal(err)
	}
	if err := q.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestQuoteSupplyConsistency(t *testing.T) {
	base := Quote{Object: "quote", Model: "openai/gpt-image-2", Operation: "generate_image", InputMode: "text",
		Parameters: map[string]any{}, Currency: "USD", ExpiresAt: 1,
		Supply: QuoteSupply{Available: true}, Primary: fixedQuotePrice("0.02"),
		Official: QuotePrice{Kind: "unavailable", Reason: "official_price_unavailable"}}
	noSupply := QuotePrice{Kind: "unavailable", Reason: "no_matching_supply"}
	for _, tc := range []struct {
		name   string
		change func(*Quote)
		valid  bool
	}{
		{"available priced", func(q *Quote) {}, true},
		// Issue names and price kinds are server data; amounts stay strict.
		{"available with advisory issue", func(q *Quote) { q.Supply.Issues = []string{"slow_supply"} }, true},
		{"blank issue", func(q *Quote) { q.Supply.Issues = []string{" "} }, false},
		{"newer price kind", func(q *Quote) { q.Official = QuotePrice{Kind: "tiered", Amount: fixedQuotePrice("0.03").Amount} }, true},
		{"newer price kind bad amount", func(q *Quote) { q.Official = QuotePrice{Kind: "tiered", Amount: fixedQuotePrice("1e-2").Amount} }, false},
		{"unavailable priced", func(q *Quote) { q.Supply = QuoteSupply{Issues: []string{"no_matching_supply"}} }, false},
		{"unavailable without issue", func(q *Quote) {
			q.Supply = QuoteSupply{}
			q.Primary = noSupply
		}, false},
		{"unavailable newer issue", func(q *Quote) {
			q.Supply = QuoteSupply{Issues: []string{"region_restricted"}}
			q.Primary = QuotePrice{Kind: "unavailable", Reason: "region_restricted"}
		}, true},
		{"unavailable consistent", func(q *Quote) {
			q.Supply = QuoteSupply{Issues: []string{"no_matching_supply"}}
			q.Primary = noSupply
		}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q := base
			tc.change(&q)
			if err := q.Validate(); (err == nil) != tc.valid {
				t.Fatalf("valid=%v, error=%v", tc.valid, err)
			}
		})
	}
}

// A quote in another currency fails closed with its own error so callers can
// tell it apart from a malformed response.
func TestQuoteReportsUnsupportedCurrency(t *testing.T) {
	q := Quote{Object: "quote", Currency: "EUR"}
	if err := q.Validate(); !errors.Is(err, ErrQuoteCurrencyUnsupported) {
		t.Fatalf("EUR: %v", err)
	}
	for _, currency := range []string{"", " "} {
		q.Currency = currency
		if err := q.Validate(); err == nil || err.Error() != "quote_response_invalid" {
			t.Fatalf("%q: %v", currency, err)
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		quote := `{"object":"quote","supply":{"available":true,"requires_max_cost":false,"issues":[]},"model":"openai/gpt-image-2","operation":"generate_image","input_mode":"text","parameters":{},"currency":"EUR","expires_at":3000000000,"has_verifiable_upper_bound":true,"single_attempt_upper_bound":"0.05","primary":{"kind":"fixed","amount":"0.02"},"max":{"kind":"fixed","amount":"0.05"},"official":{"kind":"unavailable","amount":null,"reason":"official_price_unavailable"}}`
		if r.URL.Path == "/v1/quotes" {
			quote = `{"object":"quote_batch","request_id":"test","data":[{"index":0,"quote":` + quote + `}]}`
		}
		io.WriteString(w, quote)
	}))
	defer server.Close()
	client, _ := NewClient("test-key", ClientOptions{BaseURL: server.URL})
	if _, err := client.QuoteImage(context.Background(), imageRequest()); !errors.Is(err, ErrQuoteCurrencyUnsupported) {
		t.Fatalf("QuoteImage: %v", err)
	}
	if _, err := client.QuoteBatch(context.Background(), []QuoteBatchRequestItem{{Operation: "generate_image", Request: imageRequest()}}); !errors.Is(err, ErrQuoteCurrencyUnsupported) {
		t.Fatalf("QuoteBatch: %v", err)
	}
}

func TestQuoteAdaptiveDurationEcho(t *testing.T) {
	raw := []byte(`{"object":"quote","model":"bytedance/seedance-2.5","operation":"generate_video","input_mode":"reference","parameters":{"duration":"auto","resolution":"480p","aspect_ratio":"auto","n":1},"currency":"USD","expires_at":1,"supply":{"available":true,"issues":[]},"primary":{"amount":null,"kind":"unavailable","reason":"complete_price_unavailable"},"official":{"amount":null,"kind":"unavailable","reason":"official_price_unavailable"}}`)
	var quote Quote
	if err := json.Unmarshal(raw, &quote); err != nil {
		t.Fatal(err)
	}
	if err := quote.Validate(); err != nil {
		t.Fatal(err)
	}
	if quote.Parameters["duration"] != "auto" {
		t.Fatalf("lost adaptive intent: %v", quote.Parameters)
	}
	var job Job
	if err := json.Unmarshal([]byte(`{"parameters":{"duration":"auto"}}`), &job); err != nil {
		t.Fatal(err)
	}
	if job.Parameters["duration"] != "auto" {
		t.Fatalf("lost Job adaptive intent: %v", job.Parameters)
	}
}

func TestQuoteFallbackBudget(t *testing.T) {
	cap := "0.14"
	request := imageRequest()
	request.MaxCost = &cap
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			MaxCost  string                  `json:"max_cost"`
			Requests []QuoteBatchRequestItem `json:"requests"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		quote := `{"object":"quote","supply":{"available":true,"issues":[]},"model":"openai/gpt-image-2","operation":"generate_image","input_mode":"text","parameters":{},"currency":"USD","expires_at":3000000000,"primary":{"kind":"fixed","amount":"0.120"},"official":{"kind":"unavailable","reason":"missing"},"fallback":{"enabled":true,"available":false,"reason":"budget_insufficient","minimum_budget":"0.156"}}`
		if r.URL.Path == "/v1/quotes" {
			if len(body.Requests) != 1 || body.Requests[0].Request.MaxCost == nil || *body.Requests[0].Request.MaxCost != cap {
				t.Error("batch lost budget")
			}
			quote = `{"object":"quote_batch","request_id":"test","data":[{"index":0,"quote":` + quote + `}]}`
		} else if body.MaxCost != cap {
			t.Error("single quote lost budget")
		}
		io.WriteString(w, quote)
	}))
	defer server.Close()
	client, _ := NewClient("test-key", ClientOptions{BaseURL: server.URL})
	quote, err := client.QuoteImage(context.Background(), request)
	if err != nil || quote.Fallback == nil || !quote.Fallback.Enabled || quote.Fallback.Available || quote.Fallback.Reason != "budget_insufficient" ||
		quote.Fallback.MinimumBudget == nil || *quote.Fallback.MinimumBudget != "0.156" {
		t.Fatalf("fallback: %+v %v", quote.Fallback, err)
	}
	batch, err := client.QuoteBatch(context.Background(), []QuoteBatchRequestItem{{Operation: "generate_image", Request: request}})
	if err != nil || batch.Data[0].Quote.Fallback == nil || batch.Data[0].Quote.Fallback.Reason != quote.Fallback.Reason {
		t.Fatalf("batch: %+v %v", batch, err)
	}
	for _, f := range []*QuoteFallback{{Available: true}, {Enabled: true}, {Enabled: true, Available: true, Reason: "unexpected"}, {Enabled: true, Available: true, MinimumBudget: fixedQuotePrice("-1").Amount}} {
		quote.Fallback = f
		if quote.Validate() == nil {
			t.Fatal("invalid preview accepted")
		}
	}
	quote.Fallback = &QuoteFallback{Enabled: true, Reason: "future_reason"}
	if err := quote.Validate(); err != nil {
		t.Fatal(err)
	}
	quote.Fallback = nil
	if err := quote.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestSubmitPreservesQuoteBudget(t *testing.T) {
	cap, other := "0.14", "0.156"
	req := imageRequest()
	req.MaxCost = &cap
	for _, submit := range []SubmitRequest{{GenerationRequest: req}, {GenerationRequest: req, MaxCost: &cap}, {GenerationRequest: imageRequest(), MaxCost: &cap}} {
		encoded, err := json.Marshal(submit)
		if err != nil {
			t.Fatal(err)
		}
		var restored SubmitRequest
		if err = json.Unmarshal(encoded, &restored); err != nil || restored.MaxCost == nil || *restored.MaxCost != cap {
			t.Fatalf("budget did not round-trip: %v", err)
		}
	}
	conflict := SubmitRequest{GenerationRequest: req, MaxCost: &other}
	if _, err := json.Marshal(conflict); err == nil {
		t.Fatal("different budgets accepted")
	}
	client, _ := NewClient("test-key", ClientOptions{BaseURL: "http://127.0.0.1:1"})
	if _, err := client.SubmitImage(context.Background(), conflict, "idem"); err == nil {
		t.Fatal("different budgets accepted")
	} else {
		var field *ParameterError
		if !errors.As(err, &field) {
			t.Fatal(err)
		}
	}
}
