package sched

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRetention(t *testing.T) {
	t.Parallel()

	t.Run("prune_child_logs_by_age", func(t *testing.T) {
		dir := t.TempDir()
		fresh := filepath.Join(dir, "100.log")
		stale := filepath.Join(dir, "200.log")
		staleArchive := filepath.Join(dir, "300.log.1")
		freshArchive := filepath.Join(dir, "400.log.2")
		nested := filepath.Join(dir, "nested.log")
		require.NoError(t, os.WriteFile(fresh, []byte("keep"), 0o600))
		require.NoError(t, os.WriteFile(stale, []byte("drop"), 0o600))
		require.NoError(t, os.WriteFile(staleArchive, []byte("drop"), 0o600))
		require.NoError(t, os.WriteFile(freshArchive, []byte("keep"), 0o600))
		require.NoError(t, os.WriteFile(nested, []byte("drop"), 0o600))
		old := time.Now().Add(-time.Hour)
		for _, path := range []string{stale, staleArchive, nested} {
			require.NoError(t, os.Chtimes(path, old, old))
		}
		require.NoError(t, os.Mkdir(filepath.Join(dir, "500.dir.log"), 0o700))

		nothingHeld := func(string) bool { return false }
		pruneChildLogs(dir, time.Now().Add(-30*time.Minute), nothingHeld, testLogger())

		assert.FileExists(t, fresh)
		assert.NoFileExists(t, stale)
		assert.NoFileExists(t, staleArchive) // rotated archives age out with the logs
		assert.FileExists(t, freshArchive)
		assert.NoFileExists(t, nested)
		assert.DirExists(t, filepath.Join(dir, "500.dir.log"))
	})

	t.Run("prune_spares_live_child_logs", func(t *testing.T) {
		dir := t.TempDir()
		held := filepath.Join(dir, "4242.log") // a live child idle past the cutoff
		archive := filepath.Join(dir, "4242.log.3")
		bound := filepath.Join(dir, "01LIVELOG000000001-5152.log")
		gone := filepath.Join(dir, "77.log") // its child exited long ago
		goneArchive := filepath.Join(dir, "77.log.1")
		old := time.Now().Add(-time.Hour)
		for _, path := range []string{held, archive, bound, gone, goneArchive} {
			require.NoError(t, os.WriteFile(path, []byte("x"), 0o600))
			require.NoError(t, os.Chtimes(path, old, old))
		}
		heldNames := func(name string) bool {
			return name == "4242.log" || name == "4242.log.3" ||
				name == "01LIVELOG000000001-5152.log"
		}

		pruneChildLogs(dir, time.Now().Add(-30*time.Minute), heldNames, testLogger())

		assert.FileExists(t, held)
		assert.FileExists(t, archive) // a live child's rotation archives stay too
		assert.FileExists(t, bound)
		assert.NoFileExists(t, gone)
		assert.NoFileExists(t, goneArchive)
	})

	t.Run("rotate_child_logs_over_cap", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "4242.log")
		require.NoError(t, os.WriteFile(path, []byte(strings.Repeat("x", 64)), 0o600))
		require.NoError(t, os.WriteFile(filepath.Join(dir, "notes.txt"), []byte(strings.Repeat("x", 64)), 0o600))

		RotateChildLogs(dir, 32, 1, testLogger())

		live, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.Empty(t, live)
		one, err := os.ReadFile(path + ".1")
		require.NoError(t, err)
		assert.Len(t, one, 64)
		txt, err := os.ReadFile(filepath.Join(dir, "notes.txt"))
		require.NoError(t, err)
		assert.Len(t, txt, 64)
	})

	t.Run("rotate_child_logs_repeat", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "4242.log")
		first := strings.Repeat("x", 64)
		require.NoError(t, os.WriteFile(path, []byte(first), 0o600))
		RotateChildLogs(dir, 32, 1, testLogger())

		// the second pass replaces the first archive instead of failing on it
		second := strings.Repeat("y", 64)
		require.NoError(t, os.WriteFile(path, []byte(second), 0o600))
		RotateChildLogs(dir, 32, 1, testLogger())

		live, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.Empty(t, live)
		one, err := os.ReadFile(path + ".1")
		require.NoError(t, err)
		assert.Equal(t, second, string(one))
	})

	t.Run("zero_cap_disables_rotation", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "4242.log")
		require.NoError(t, os.WriteFile(path, []byte(strings.Repeat("x", 64)), 0o600))

		RotateChildLogs(dir, 0, 1, testLogger())
		got, err := os.ReadFile(path)
		require.NoError(t, err)
		assert.Len(t, got, 64)
	})
}
