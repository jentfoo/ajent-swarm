package api

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
	"github.com/jentfoo/ajent/pkg/ctl"
	"github.com/jentfoo/ajent/pkg/paths"
)

// roleModelsReply reads the two role model fields off a settings document.
type roleModelsReply struct {
	SubagentModel   string `json:"subagentModel"`
	ClassifierModel string `json:"classifierModel"`
}

func TestSettingsHandlers(t *testing.T) {
	t.Run("global_settings_endpoints", func(t *testing.T) {
		t.Run("put_trims_the_model", func(t *testing.T) {
			h := newSessionAPI(t)

			code, got := put[struct {
				TitleModel string `json:"titleModel"`
			}](h, "/api/settings", map[string]string{"titleModel": " namer-model "})
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, "namer-model", got.TitleModel)
		})

		t.Run("write_through_survives_reread", func(t *testing.T) {
			h := newSessionAPI(t)
			code, _ := put[struct {
				TitleModel string `json:"titleModel"`
			}](h, "/api/settings", map[string]string{"titleModel": " namer-model "})
			require.Equal(t, http.StatusOK, code)

			// the write lands in swarm's own database, not just the reply
			code, got := get[struct {
				TitleModel string `json:"titleModel"`
			}](h, "/api/settings")
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, "namer-model", got.TitleModel)
		})

		t.Run("empty_model_clears", func(t *testing.T) {
			h := newSessionAPI(t)
			code, _ := put[struct {
				TitleModel string `json:"titleModel"`
			}](h, "/api/settings", map[string]string{"titleModel": "namer-model"})
			require.Equal(t, http.StatusOK, code)

			// an empty model clears the setting back to the per-session default
			code, got := put[struct {
				TitleModel string `json:"titleModel"`
			}](h, "/api/settings", map[string]string{"titleModel": ""})
			require.Equal(t, http.StatusOK, code)
			assert.Empty(t, got.TitleModel)
		})

		t.Run("missing_field_bad_request", func(t *testing.T) {
			h := newSessionAPI(t)

			// a body without any known field is a bad request, not a silent clear
			code, _ := put[struct{}](h, "/api/settings", map[string]string{})
			assert.Equal(t, http.StatusBadRequest, code)
		})

		t.Run("one_setting_per_request", func(t *testing.T) {
			h := newSessionAPI(t)

			// both fields in one body refuse: each write stands alone, so a
			// store failure can never half-apply a batch
			code, _ := put[struct{}](h, "/api/settings",
				map[string]any{"titleModel": "namer-model", "autoGroup": true})
			assert.Equal(t, http.StatusBadRequest, code)

			// a role model never rides along another setting either
			code, _ = put[struct{}](h, "/api/settings",
				map[string]any{"subagentModel": "a/haiku", "classifierModel": "a/haiku"})
			assert.Equal(t, http.StatusBadRequest, code)
		})

		t.Run("role_models_land_in_ajent_config", func(t *testing.T) {
			h := newSessionAPI(t) // the harness isolates AJENT_HOME
			path := filepath.Join(os.Getenv(paths.EnvHome), "config.json")
			require.NoError(t, os.WriteFile(path, []byte(
				"{\n  // note\n  \"control\": {\"enabled\": true},\n}\n"), 0o600))

			// an unset config reads as the session model for both roles
			code, got := get[roleModelsReply](h, "/api/settings")
			require.Equal(t, http.StatusOK, code)
			assert.Empty(t, got.SubagentModel)
			assert.Empty(t, got.ClassifierModel)

			// the write lands in ajent's own user layer, trimmed, beside the
			// keys already there and without a live session to ride
			code, got = put[roleModelsReply](h, "/api/settings",
				map[string]string{"subagentModel": " anthropic/haiku "})
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, "anthropic/haiku", got.SubagentModel)
			assert.Empty(t, got.ClassifierModel)
			code, got = put[roleModelsReply](h, "/api/settings",
				map[string]string{"classifierModel": "openai/gpt-5"})
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, "anthropic/haiku", got.SubagentModel)
			assert.Equal(t, "openai/gpt-5", got.ClassifierModel)
			raw, err := os.ReadFile(path)
			require.NoError(t, err)
			assert.JSONEq(t, `{
				"control": {"enabled": true},
				"subagent": {"model": "anthropic/haiku"},
				"permissions": {"classifierModel": "openai/gpt-5"}
			}`, string(raw))

			// empty removes the key, so the role follows the session model again
			code, got = put[roleModelsReply](h, "/api/settings", map[string]string{"subagentModel": ""})
			require.Equal(t, http.StatusOK, code)
			assert.Empty(t, got.SubagentModel)
			assert.Equal(t, "openai/gpt-5", got.ClassifierModel)
			raw, err = os.ReadFile(path)
			require.NoError(t, err)
			assert.NotContains(t, string(raw), "\"subagent\"")

			// a hand edit between two dialogs shows without a restart
			require.NoError(t, os.WriteFile(path, []byte(
				`{"subagent": {"model": "local/tuned"}}`), 0o600))
			code, got = get[roleModelsReply](h, "/api/settings")
			require.Equal(t, http.StatusOK, code)
			assert.Equal(t, "local/tuned", got.SubagentModel)
			assert.Empty(t, got.ClassifierModel)
		})

		t.Run("role_model_too_long_bad_request", func(t *testing.T) {
			h := newSessionAPI(t)

			code, body := put[errorBody](h, "/api/settings",
				map[string]string{"classifierModel": strings.Repeat("m", maxModelRunes+1)})
			require.Equal(t, http.StatusBadRequest, code)
			assert.Equal(t, "classifierModel is too long", body.Message)
		})

		t.Run("unreadable_ajent_config_reports_role_models_only", func(t *testing.T) {
			h := newSessionAPI(t)
			path := filepath.Join(os.Getenv(paths.EnvHome), "config.json")
			require.NoError(t, os.WriteFile(path, []byte(`{"subagent": {"model": `), 0o600))

			// the other settings stay readable, the role pickers learn why not
			code, got := get[struct {
				roleModelsReply
				AutoGroup       bool   `json:"autoGroup"`
				RoleModelsError string `json:"roleModelsError"`
			}](h, "/api/settings")
			require.Equal(t, http.StatusOK, code)
			assert.True(t, got.AutoGroup)
			assert.Empty(t, got.SubagentModel)
			assert.Contains(t, got.RoleModelsError, "parse")

			code, _ = put[struct{}](h, "/api/settings", map[string]string{"subagentModel": "a/haiku"})
			assert.Equal(t, http.StatusInternalServerError, code)
		})

		t.Run("auto_group_flips_through_the_api", func(t *testing.T) {
			h := newSessionAPI(t)

			code, got := put[struct {
				AutoGroup bool `json:"autoGroup"`
			}](h, "/api/settings", map[string]any{"autoGroup": false})
			require.Equal(t, http.StatusOK, code)
			assert.False(t, got.AutoGroup)

			// the flip lands in swarm's database and reads back on GET
			code, read := get[struct {
				TitleModel string `json:"titleModel"`
				AutoGroup  bool   `json:"autoGroup"`
			}](h, "/api/settings")
			require.Equal(t, http.StatusOK, code)
			assert.False(t, read.AutoGroup)

			// a title-model-only write never disturbs the switch
			code, got = put[struct {
				AutoGroup bool `json:"autoGroup"`
			}](h, "/api/settings", map[string]string{"titleModel": "namer-model"})
			require.Equal(t, http.StatusOK, code)
			assert.False(t, got.AutoGroup)
		})
	})

	t.Run("model_options_endpoint", func(t *testing.T) {
		h := newSessionAPI(t)
		f := h.addSession("01MODELOPTS000000000", fleettest.Options{})
		f.Result(ctl.MethodModelsGet, ctl.ModelsData{
			Active: "anthropic/claude-sonnet",
			Models: []ctl.ModelState{
				{Key: "anthropic/claude-sonnet", Short: "sonnet", Window: 200000},
				{Key: "anthropic/claude-haiku", Short: "haiku", Window: 100000},
			},
		})

		code, got := get[[]ctl.ModelState](h, "/api/models/options")
		require.Equal(t, http.StatusOK, code)
		require.Len(t, got, 2)
		// the union comes back sorted by key, whatever order sessions reported
		assert.Equal(t, "anthropic/claude-haiku", got[0].Key)
		assert.Equal(t, "anthropic/claude-sonnet", got[1].Key)
		assert.Equal(t, "haiku", got[0].Short)
	})

	t.Run("tool_options_endpoint", func(t *testing.T) {
		h := newSessionAPI(t)
		// snapshots seed each actor's view at attach, so they precede serving, the
		// two sessions share one tool name, which the union must collapse
		a := h.newStub("01TOOLSOPTS0000000000", fleettest.Options{})
		a.SetSnapshot(ctl.State{
			Tools: []ctl.ToolState{
				{Name: "web_search", Source: "built-in"},
				{Name: "repo_search", Source: "mcp:repo"},
			},
		})
		h.serve(a)
		b := h.newStub("01TOOLSOPTS0000000001", fleettest.Options{})
		b.SetSnapshot(ctl.State{
			Tools: []ctl.ToolState{
				{Name: "bash", Source: "built-in"},
				{Name: "repo_search", Source: "mcp:repo"}, // duplicates a's row
			},
		})
		h.serve(b)

		code, got := get[[]ctl.ToolState](h, "/api/tools/options")
		require.Equal(t, http.StatusOK, code)
		require.Len(t, got, 3)
		// the union comes back sorted by name and carries each row's source
		assert.Equal(t, "bash", got[0].Name)
		assert.Equal(t, "repo_search", got[1].Name)
		assert.Equal(t, "mcp:repo", got[1].Source)
		assert.Equal(t, "web_search", got[2].Name)
	})

	t.Run("model_lists_empty_fleet_body", func(t *testing.T) {
		h := newSessionAPI(t)

		for _, path := range []string{"/api/models", "/api/models/options", "/api/tools/options"} {
			resp := call(t, h.client, h.server.URL, http.MethodGet, path, nil)
			require.Equal(t, http.StatusOK, resp.StatusCode)
			raw, err := io.ReadAll(resp.Body)
			require.NoError(t, err)
			// raw text: a typed decode would accept null silently
			assert.Equal(t, "[]", strings.TrimSpace(string(raw)))
		}
	})
}
