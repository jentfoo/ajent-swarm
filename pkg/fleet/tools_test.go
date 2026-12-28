package fleet

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent/pkg/ctl"
)

func TestToolOptions(t *testing.T) {
	t.Parallel()

	t.Run("twins_union_both_snapshots", func(t *testing.T) {
		t.Parallel()
		m, home := newTestFleet(t, nil)
		const id = "01TOOLSTWIN00000000"
		older, newer := twinStubs(t, home, id, "tools-twin-a.jsonl", "tools-twin-b.jsonl")
		older.SetSnapshot(ctl.State{Tools: []ctl.ToolState{
			{Name: "web_search", Source: "built-in", Enabled: true},
			{Name: "repo_search", Source: "mcp:repo", Enabled: true},
		}})
		newer.SetSnapshot(ctl.State{Tools: []ctl.ToolState{
			{Name: "bash", Source: "built-in", Enabled: true},
			{Name: "repo_search", Source: "mcp:other", Enabled: true}, // duplicates a name, not a row
		}})
		publishTwins(t, m, older, newer)

		opts := m.ToolOptions(t.Context())
		require.Len(t, opts, 3) // a tool only one twin reports still lists
		assert.Equal(t, "bash", opts[0].Name)
		assert.Equal(t, "repo_search", opts[1].Name)
		assert.Equal(t, "web_search", opts[2].Name)
	})
}
