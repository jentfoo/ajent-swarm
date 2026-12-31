package ajentconfig

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent-swarm/pkg/testutil"
)

func TestReadRoleModels(t *testing.T) {
	// IsolateHome pins AJENT_HOME via t.Setenv, so no t.Parallel here
	home := testutil.IsolateHome(t)
	path := filepath.Join(home, "config.json")

	t.Run("missing_file_reads_unset", func(t *testing.T) {
		rm, err := ReadRoleModels()
		require.NoError(t, err)
		assert.Equal(t, RoleModels{}, rm)
		// a read never creates the file
		_, statErr := os.Stat(path)
		assert.ErrorIs(t, statErr, os.ErrNotExist)
	})

	t.Run("reads_both_keys", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(`{
			"model": "anthropic/sonnet",
			"subagent": {"model": "anthropic/haiku", "maxConcurrent": 4},
			"permissions": {"mode": "auto", "classifierModel": "openai/gpt-5"}
		}`), 0o600))
		rm, err := ReadRoleModels()
		require.NoError(t, err)
		assert.Equal(t, RoleModels{Subagent: "anthropic/haiku", Classifier: "openai/gpt-5"}, rm)
	})

	t.Run("inherit_keyword_reads_unset", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(
			`{"subagent": {"model": "default"}, "permissions": {"classifierModel": ""}}`), 0o600))
		rm, err := ReadRoleModels()
		require.NoError(t, err)
		assert.Equal(t, RoleModels{}, rm)
	})

	t.Run("hand_edit_artifacts_relaxed", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(
			"{ // roles\n  \"subagent\": {\"model\": \"a/haiku\",},\n}"), 0o600))
		rm, err := ReadRoleModels()
		require.NoError(t, err)
		assert.Equal(t, "a/haiku", rm.Subagent)
		assert.Empty(t, rm.Classifier)
	})

	t.Run("odd_case_keys_read", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(
			`{"Subagent": {"Model": "a/haiku"}, "Permissions": {"ClassifierModel": "a/sonnet"}}`), 0o600))
		rm, err := ReadRoleModels()
		require.NoError(t, err)
		assert.Equal(t, RoleModels{Subagent: "a/haiku", Classifier: "a/sonnet"}, rm)
	})

	t.Run("wrong_shapes_read_unset", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(
			`{"subagent": "haiku", "permissions": {"classifierModel": 7}}`), 0o600))
		rm, err := ReadRoleModels()
		require.NoError(t, err)
		assert.Equal(t, RoleModels{}, rm)
	})

	t.Run("malformed_document_fails", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(`{"subagent": {"model": `), 0o600))
		_, err := ReadRoleModels()
		require.Error(t, err)
		assert.Contains(t, err.Error(), "parse")
	})

	t.Run("non_object_document_fails", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(`["haiku"]`), 0o600))
		_, err := ReadRoleModels()
		require.Error(t, err)
	})
}

func TestWriteRoleModel(t *testing.T) {
	// IsolateHome pins AJENT_HOME via t.Setenv, so no t.Parallel here
	home := testutil.IsolateHome(t)
	path := filepath.Join(home, "config.json")

	t.Run("creates_the_file_with_the_key", func(t *testing.T) {
		require.NoError(t, WriteRoleModel(KeySubagentModel, " anthropic/haiku "))
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.JSONEq(t, `{"subagent": {"model": "anthropic/haiku"}}`, string(raw))
		// the file holds credentials-class content, so it lands closed
		fi, err := os.Stat(path)
		require.NoError(t, err)
		assert.Equal(t, os.FileMode(0o600), fi.Mode().Perm())
	})

	t.Run("preserves_unrelated_keys_and_order", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(
			`{"control": {"enabled": true}, "model": "m", "subagent": {"model": "a/haiku"}}`), 0o600))

		require.NoError(t, WriteRoleModel(KeyClassifierModel, "a/sonnet"))
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.JSONEq(t, `{"control": {"enabled": true}, "model": "m",
			"subagent": {"model": "a/haiku"}, "permissions": {"classifierModel": "a/sonnet"}}`, string(raw))
		// the untouched keys keep their order ahead of the new section
		text := string(raw)
		assert.Less(t, strings.Index(text, `"control"`), strings.Index(text, `"subagent"`))
		assert.Less(t, strings.Index(text, `"subagent"`), strings.Index(text, `"permissions"`))
	})

	t.Run("empty_value_removes_the_key", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(
			`{"model": "m", "subagent": {"model": "a/haiku"}, "permissions": {"mode": "auto", "classifierModel": "a/sonnet"}}`),
			0o600))

		require.NoError(t, WriteRoleModel(KeySubagentModel, ""))
		// the emptied subagent object prunes, the sibling mode key keeps permissions
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.JSONEq(t, `{"model": "m", "permissions": {"mode": "auto", "classifierModel": "a/sonnet"}}`,
			string(raw))
		assert.NotContains(t, string(raw), "subagent")
	})

	t.Run("remove_a_missing_key_writes_nothing", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte("{\n  // note\n  \"model\": \"m\"\n}\n"), 0o600))
		before := statMod(t, path)

		require.NoError(t, WriteRoleModel(KeyClassifierModel, ""))
		after := statMod(t, path)
		assert.Equal(t, before, after)
	})

	t.Run("unchanged_value_keeps_comments", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(
			"{\n  // note\n  \"subagent\": {\"model\": \"a/haiku\"}\n}\n"), 0o600))
		before := statMod(t, path)

		require.NoError(t, WriteRoleModel(KeySubagentModel, "a/haiku"))
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.Contains(t, string(raw), "// note")
		assert.Equal(t, before, statMod(t, path))
	})

	t.Run("inherit_keyword_already_reads_unset", func(t *testing.T) {
		require.NoError(t, os.WriteFile(path, []byte(`{"subagent": {"model": "default"}}`), 0o600))
		before := statMod(t, path)

		// the keyword is ajent's spelling of unset, so clearing it is no change
		// and the file keeps the user's own spelling
		require.NoError(t, WriteRoleModel(KeySubagentModel, ""))
		rm, err := ReadRoleModels()
		require.NoError(t, err)
		assert.Equal(t, RoleModels{}, rm)
		raw, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.JSONEq(t, `{"subagent": {"model": "default"}}`, string(raw))
		assert.Equal(t, before, statMod(t, path))
	})

	t.Run("unknown_key_fails_before_reading", func(t *testing.T) {
		body := `{"subagent": {"model": "a/haiku"}}`
		require.NoError(t, os.WriteFile(path, []byte(body), 0o600))

		err := WriteRoleModel("subagent.maxConcurrent", "4")
		require.Error(t, err)
		assert.Contains(t, err.Error(), "unknown role model key")
		raw, readErr := os.ReadFile(path)
		require.NoError(t, readErr)
		assert.Equal(t, body, string(raw))
	})

	t.Run("malformed_file_fails_without_writing", func(t *testing.T) {
		torn := `{"subagent": {"model": `
		require.NoError(t, os.WriteFile(path, []byte(torn), 0o600))

		err := WriteRoleModel(KeySubagentModel, "a/haiku")
		require.Error(t, err)
		raw, readErr := os.ReadFile(path)
		require.NoError(t, readErr)
		assert.Equal(t, torn, string(raw))
	})
}

func TestValue(t *testing.T) {
	t.Parallel()
	rm := RoleModels{Subagent: "a/haiku", Classifier: "a/sonnet"}
	assert.Equal(t, "a/haiku", rm.Value(KeySubagentModel))
	assert.Equal(t, "a/sonnet", rm.Value(KeyClassifierModel))
}

func TestValidRoleModelKey(t *testing.T) {
	t.Parallel()
	tests := []struct {
		key  string
		want bool
	}{
		{KeySubagentModel, true},
		{KeyClassifierModel, true},
		{"model", false},
		{"", false},
	}
	for _, tt := range tests {
		t.Run(tt.key, func(t *testing.T) {
			assert.Equal(t, tt.want, ValidRoleModelKey(tt.key))
		})
	}
}

// statMod reads the file's modification time, so a test can prove a write
// never touched it.
func statMod(t *testing.T, path string) int64 {
	t.Helper()
	fi, err := os.Stat(path)
	require.NoError(t, err)
	return fi.ModTime().UnixNano()
}

func TestCheckControlEnabled(t *testing.T) {
	// IsolateHome pins AJENT_HOME via t.Setenv, so no t.Parallel here
	home := testutil.IsolateHome(t)
	path := filepath.Join(home, "config.json")

	tests := []struct {
		name    string
		body    string // written when non-empty, empty means the file is absent
		env     string // AJENT_CONTROL_ENABLED, empty reads as unset
		wantErr string
	}{
		{
			name:    "missing_file_is_disabled",
			wantErr: "control socket is disabled",
		},
		{
			name:    "absent_key_is_disabled",
			body:    `{ "model": "m" }`,
			wantErr: "control socket is disabled",
		},
		{
			name:    "disabled_fails_with_path",
			body:    `{ "control": { "enabled": false } }`,
			wantErr: path,
		},
		{
			name: "enabled_passes",
			body: `{ "control": { "enabled": true } }`,
		},
		{
			name: "hand_edit_artifacts_relaxed",
			body: "{ // note\n  \"control\": { \"enabled\": true, },\n}",
		},
		{
			name:    "malformed_json_fails_parse",
			body:    `{ "control": `,
			wantErr: "parse",
		},
		{
			name:    "non_object_document_fails_parse",
			body:    `["control"]`,
			wantErr: "parse",
		},
		{
			name:    "disabled_error_hints_env",
			wantErr: envControlEnabled,
		},
		{
			name: "env_enables_without_a_file",
			env:  "true",
		},
		{
			name: "env_enable_beats_disabled_file",
			body: `{ "control": { "enabled": false } }`,
			env:  "true",
		},
		{
			name:    "env_disable_beats_enabled_file",
			body:    `{ "control": { "enabled": true } }`,
			env:     "false",
			wantErr: "control socket is disabled",
		},
		{
			name:    "env_disable_without_a_file",
			env:     "false",
			wantErr: "control socket is disabled",
		},
		{
			// the bogus value skips its binding, so the enabled file decides
			name: "env_unparseable_keeps_file_enabled",
			body: `{ "control": { "enabled": true } }`,
			env:  "bogus",
		},
		{
			// the bogus value never enables the missing file's socket
			name:    "env_unparseable_stays_disabled",
			env:     "bogus",
			wantErr: "control socket is disabled",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// pinned either way, so a host AJENT_CONTROL_ENABLED cannot leak in
			t.Setenv(envControlEnabled, tt.env)
			if tt.body == "" {
				_ = os.Remove(path) // a missing file reads as unset
			} else {
				require.NoError(t, os.WriteFile(path, []byte(tt.body), 0o600))
			}
			err := CheckControlEnabled()
			if tt.wantErr != "" {
				require.Error(t, err)
				assert.Contains(t, err.Error(), tt.wantErr)
				return
			}
			require.NoError(t, err)
		})
	}
}
