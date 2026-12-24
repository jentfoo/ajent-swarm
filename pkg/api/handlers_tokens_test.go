package api

import (
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"

	"github.com/jentfoo/ajent-swarm/pkg/auth"
	"github.com/jentfoo/ajent-swarm/pkg/store"
)

func TestTokenHandlers(t *testing.T) {
	t.Parallel()

	// each case runs against its own server so ordering cannot matter
	newAuthed := func(t *testing.T) (string, *http.Client) {
		t.Helper()
		server, client := newTestAPI(t)
		bootstrapAndLogin(t, client, server.URL)
		return server.URL, client
	}

	t.Run("create_returns_the_secret_once", func(t *testing.T) {
		base, client := newAuthed(t)

		code, body := callJSON[map[string]string](t, client, base,
			http.MethodPost, "/api/tokens", map[string]string{"name": "ci"})
		require.Equal(t, http.StatusCreated, code)
		assert.NotEmpty(t, body["token"])
		assert.True(t, strings.HasPrefix(body["token"], "swt_"))

		code, _ = callJSON[map[string]string](t, client, base,
			http.MethodPost, "/api/tokens", map[string]string{"name": "ci"})
		assert.Equal(t, http.StatusConflict, code)
	})

	t.Run("list_omits_secrets", func(t *testing.T) {
		base, client := newAuthed(t)
		code, _ := callJSON[map[string]string](t, client, base,
			http.MethodPost, "/api/tokens", map[string]string{"name": "ci"})
		require.Equal(t, http.StatusCreated, code)

		code, body := callJSON[[]map[string]any](t, client, base, http.MethodGet, "/api/tokens", nil)
		require.Equal(t, http.StatusOK, code)
		require.Len(t, body, 1)
		assert.Equal(t, "ci", body[0]["name"])
		assert.NotContains(t, body[0], "token")
	})

	t.Run("invalid_names_rejected", func(t *testing.T) {
		base, client := newAuthed(t)

		code, _ := callJSON[struct{}](t, client, base,
			http.MethodPost, "/api/tokens", map[string]string{"name": "has space"})
		assert.Equal(t, http.StatusBadRequest, code)
	})

	t.Run("dot_names_rejected", func(t *testing.T) {
		// the mux cleans dot segments off delete paths, so creation must refuse them
		base, client := newAuthed(t)

		for _, name := range []string{".", ".."} {
			code, _ := callJSON[struct{}](t, client, base,
				http.MethodPost, "/api/tokens", map[string]string{"name": name})
			assert.Equal(t, http.StatusBadRequest, code, name)
		}
	})

	t.Run("created_names_revocable", func(t *testing.T) {
		base, client := newAuthed(t)

		// every name creation accepts must round-trip the plain delete route
		for _, name := range []string{"ci", "a.b", ".b", "b.", "...", "-", "0"} {
			code, _ := callJSON[map[string]string](t, client, base,
				http.MethodPost, "/api/tokens", map[string]string{"name": name})
			require.Equal(t, http.StatusCreated, code, name)

			code, _ = callJSON[struct{}](t, client, base, http.MethodDelete, "/api/tokens/"+name, nil)
			require.Equal(t, http.StatusNoContent, code, name)

			code, _ = callJSON[struct{}](t, client, base, http.MethodDelete, "/api/tokens/"+name, nil)
			assert.Equal(t, http.StatusNotFound, code, name)
		}
	})

	t.Run("delete_reaches_encoded_dot", func(t *testing.T) {
		// a pre-policy dot row keeps one delete form, the encoded path the mux
		// still delivers
		st, err := store.Open(filepath.Join(t.TempDir(), store.FileName))
		require.NoError(t, err)
		t.Cleanup(func() { _ = st.Close() })

		svc, err := auth.NewService(st, auth.WithBcryptCost(bcrypt.MinCost))
		require.NoError(t, err)
		require.NoError(t, svc.EnsureUser(t.Context(), "jent"))
		require.NoError(t, st.CreateAPIToken(t.Context(),
			store.APIToken{Name: ".", TokenHash: "hash-dot", CreatedAt: time.Unix(1, 0)}))

		server := httptest.NewServer(Handler(Config{Auth: svc, Fleet: newTestFleet(t), Log: testLogger()}))
		t.Cleanup(server.Close)
		jar, err := cookiejar.New(nil)
		require.NoError(t, err)
		client := &http.Client{Jar: jar}
		bootstrapAndLogin(t, client, server.URL)

		code, _ := callJSON[struct{}](t, client, server.URL, http.MethodDelete, "/api/tokens/%2E", nil)
		assert.Equal(t, http.StatusNoContent, code)
	})

	t.Run("server_fault_maps_to_500", func(t *testing.T) {
		// a store the test closes forces CreateToken down its failure path,
		// answering 400 would blame the client for a swarm-side fault
		st, err := store.Open(filepath.Join(t.TempDir(), store.FileName))
		require.NoError(t, err)
		svc, err := auth.NewService(st)
		require.NoError(t, err)
		require.NoError(t, st.Close())

		srv := &apiServer{auth: svc}
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/tokens",
			strings.NewReader(`{"name":"ci"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.handleTokenCreate(rec, req)

		require.Equal(t, http.StatusInternalServerError, rec.Code)
		var body struct {
			Error   string `json:"error"`
			Message string `json:"message"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		assert.Equal(t, codeInternalError, body.Error)
		assert.NotContains(t, body.Message, "sql:") // internals stay out of the reply
	})

	t.Run("delete_revokes", func(t *testing.T) {
		base, client := newAuthed(t)
		code, _ := callJSON[map[string]string](t, client, base,
			http.MethodPost, "/api/tokens", map[string]string{"name": "ci"})
		require.Equal(t, http.StatusCreated, code)

		code, _ = callJSON[struct{}](t, client, base, http.MethodDelete, "/api/tokens/ci", nil)
		require.Equal(t, http.StatusNoContent, code)

		code, _ = callJSON[struct{}](t, client, base, http.MethodDelete, "/api/tokens/ci", nil)
		assert.Equal(t, http.StatusNotFound, code)
	})
}
