package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestReadRequest(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		body        string
		contentType string // Content-Type header, empty means absent
		wantOK      bool
		wantStatus  int
		wantCode    string
		wantLine    string
	}{
		{name: "decodes_a_strict_body", body: `{"line":"hi"}`,
			contentType: "application/json", wantOK: true, wantLine: "hi"},
		{name: "accepts_charset_parameter", body: `{"line":"hi"}`,
			contentType: "application/json; charset=utf-8", wantOK: true, wantLine: "hi"},
		{name: "accepts_json_suffix_type", body: `{"line":"hi"}`,
			contentType: "application/hal+json", wantOK: true, wantLine: "hi"},
		{name: "accepts_uppercase_type", body: `{"line":"hi"}`,
			contentType: "Application/JSON", wantOK: true, wantLine: "hi"},
		{name: "accepts_trailing_whitespace", body: "{\"line\":\"hi\"}\n\t",
			contentType: "application/json", wantOK: true, wantLine: "hi"},
		{name: "unknown_field_rejected", body: `{"line":"hi","typo":1}`,
			contentType: "application/json",
			wantStatus:  http.StatusBadRequest, wantCode: "invalid_request"},
		{name: "garbage_rejected", body: `not json`,
			contentType: "application/json",
			wantStatus:  http.StatusBadRequest, wantCode: "invalid_request"},
		{name: "missing_body_rejected", body: ``,
			contentType: "application/json",
			wantStatus:  http.StatusBadRequest, wantCode: "invalid_request"},
		{name: "missing_content_type_rejected", body: `{"line":"hi"}`,
			wantStatus: http.StatusUnsupportedMediaType, wantCode: "unsupported_media_type"},
		{name: "form_type_rejected", body: `password=x`,
			contentType: "application/x-www-form-urlencoded",
			wantStatus:  http.StatusUnsupportedMediaType, wantCode: "unsupported_media_type"},
		{name: "plain_text_json_rejected", body: `{"line":"hi"}`,
			contentType: "text/plain",
			wantStatus:  http.StatusUnsupportedMediaType, wantCode: "unsupported_media_type"},
		{name: "non_json_type_rejected", body: `{"line":"hi"}`,
			contentType: "application/json-patch",
			wantStatus:  http.StatusUnsupportedMediaType, wantCode: "unsupported_media_type"},
		{name: "garbage_type_rejected", body: `{"line":"hi"}`,
			contentType: "not a media type",
			wantStatus:  http.StatusUnsupportedMediaType, wantCode: "unsupported_media_type"},
		{name: "oversize_rejected", body: `{"line":"` + strings.Repeat("x", maxBodyBytes) + `"}`,
			contentType: "application/json",
			wantStatus:  http.StatusRequestEntityTooLarge, wantCode: "body_too_large"},
		{name: "trailing_value_rejected", body: `{"line":"hi"} {"line":"bye"}`,
			contentType: "application/json",
			wantStatus:  http.StatusBadRequest, wantCode: "invalid_request"},
		{name: "trailing_garbage_rejected", body: `{"line":"hi"} junk`,
			contentType: "application/json",
			wantStatus:  http.StatusBadRequest, wantCode: "invalid_request"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var dst struct {
				Line string `json:"line"`
			}
			rec := httptest.NewRecorder()
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", tt.contentType)

			ok := readRequest(rec, req, &dst)

			require.Equal(t, tt.wantOK, ok)
			if !tt.wantOK {
				assert.Equal(t, tt.wantStatus, rec.Code)
				assert.Contains(t, rec.Body.String(), tt.wantCode)
				return
			}
			assert.Equal(t, tt.wantLine, dst.Line)
		})
	}
}

func TestReadOptionalRequest(t *testing.T) {
	t.Parallel()

	t.Run("empty_body_ok", func(t *testing.T) {
		var dst struct {
			Line string `json:"line"`
		}
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/", nil)

		ok := readOptionalRequest(rec, req, &dst)

		assert.True(t, ok)
		assert.Empty(t, dst.Line)
		assert.Empty(t, rec.Body.String()) // nothing written, the handler answers
	})

	t.Run("empty_body_skips_content_type", func(t *testing.T) {
		var dst struct {
			Line string `json:"line"`
		}
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/", nil)
		req.Header.Set("Content-Type", "text/plain")

		ok := readOptionalRequest(rec, req, &dst)

		assert.True(t, ok)
		assert.Empty(t, rec.Body.String())
	})

	t.Run("body_still_needs_json_type", func(t *testing.T) {
		var dst struct {
			Line string `json:"line"`
		}
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/",
			strings.NewReader(`{"line":"hi"}`))

		ok := readOptionalRequest(rec, req, &dst)

		assert.False(t, ok)
		assert.Equal(t, http.StatusUnsupportedMediaType, rec.Code)
		assert.Contains(t, rec.Body.String(), "unsupported_media_type")
	})

	t.Run("trailing_value_rejected", func(t *testing.T) {
		var dst struct {
			Line string `json:"line"`
		}
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/",
			strings.NewReader(`{} {}`))
		req.Header.Set("Content-Type", "application/json")

		ok := readOptionalRequest(rec, req, &dst)

		assert.False(t, ok)
		assert.Equal(t, http.StatusBadRequest, rec.Code)
		assert.Contains(t, rec.Body.String(), "invalid_request")
	})
}
