package store

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSettings(t *testing.T) {
	t.Parallel()

	t.Run("missing_key_reads_empty", func(t *testing.T) {
		st := newTestStore(t)
		value, err := st.Setting(t.Context(), "title_model")
		require.NoError(t, err)
		assert.Empty(t, value)
	})

	t.Run("trims_on_write", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()
		require.NoError(t, st.SetSetting(ctx, "title_model", " m1 "))
		value, err := st.Setting(ctx, "title_model")
		require.NoError(t, err)
		assert.Equal(t, "m1", value)
	})

	t.Run("upsert_overwrites", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()
		require.NoError(t, st.SetSetting(ctx, "title_model", "m1"))
		require.NoError(t, st.SetSetting(ctx, "title_model", "m2"))
		value, err := st.Setting(ctx, "title_model")
		require.NoError(t, err)
		assert.Equal(t, "m2", value)
	})

	t.Run("empty_clears", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()
		require.NoError(t, st.SetSetting(ctx, "title_model", "m1"))
		require.NoError(t, st.SetSetting(ctx, "title_model", ""))
		value, err := st.Setting(ctx, "title_model")
		require.NoError(t, err)
		assert.Empty(t, value)
	})

	t.Run("blank_key_rejected", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()
		require.Error(t, st.SetSetting(ctx, " ", "x"))
		_, err := st.Setting(ctx, " ")
		assert.Error(t, err)
	})

	t.Run("json_array_roundtrips", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		// a paused-workspace sized value, far past any model key's length
		dirs := make([]string, 0, 48)
		for i := range 48 {
			dirs = append(dirs, fmt.Sprintf("/home/jent/workspaces/project-%02d/very-long-directory-name", i))
		}
		raw, err := json.Marshal(dirs)
		require.NoError(t, err)
		require.Greater(t, len(raw), 200)

		require.NoError(t, st.SetSetting(ctx, "auto_group_paused", string(raw)))
		got, err := st.Setting(ctx, "auto_group_paused")
		require.NoError(t, err)
		assert.Equal(t, string(raw), got)

		var parsed []string
		require.NoError(t, json.Unmarshal([]byte(got), &parsed))
		assert.Equal(t, dirs, parsed)
	})

	t.Run("bound_value_accepted", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()

		// padding does not count toward the bound, trimming runs first
		value := strings.Repeat("m", maxSettingRunes)
		require.NoError(t, st.SetSetting(ctx, "title_model", "  "+value+"  "))
		got, err := st.Setting(ctx, "title_model")
		require.NoError(t, err)
		assert.Equal(t, value, got)
	})

	t.Run("oversize_value_rejected", func(t *testing.T) {
		st := newTestStore(t)
		ctx := t.Context()
		require.NoError(t, st.SetSetting(ctx, "auto_group_paused", `["/keep"]`))

		over := strings.Repeat("x", maxSettingRunes+1)
		require.ErrorIs(t, st.SetSetting(ctx, "auto_group_paused", over), ErrSettingTooLong)

		// the rejected write leaves the stored value whole
		got, err := st.Setting(ctx, "auto_group_paused")
		require.NoError(t, err)
		assert.Equal(t, `["/keep"]`, got)
	})
}
