//go:build linux || darwin

package app

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestProcessIdentity(t *testing.T) {
	t.Parallel()

	t.Run("self_is_stable", func(t *testing.T) {
		identity, err := processIdentity(os.Getpid())
		require.NoError(t, err)
		assert.NotEmpty(t, identity)

		again, err := processIdentity(os.Getpid())
		require.NoError(t, err)
		assert.Equal(t, identity, again)
	})

	t.Run("child_differs", func(t *testing.T) {
		cmd := startSleeper(t)

		identity, err := processIdentity(cmd.Process.Pid)
		require.NoError(t, err)
		assert.NotEmpty(t, identity)

		self, err := processIdentity(os.Getpid())
		require.NoError(t, err)
		assert.NotEqual(t, self, identity)
	})

	t.Run("dead_pid_fails", func(t *testing.T) {
		_, err := processIdentity(unlikelyFreePID(t))
		assert.Error(t, err)
	})
}

func TestPidEntryMatches(t *testing.T) {
	t.Parallel()

	self, err := processIdentity(os.Getpid())
	require.NoError(t, err)

	t.Run("recorded_identity", func(t *testing.T) {
		assert.True(t, pidEntry{pid: os.Getpid(), identity: self}.matches())
	})

	t.Run("wrong_identity", func(t *testing.T) {
		assert.False(t, pidEntry{pid: os.Getpid(), identity: self + "-x"}.matches())
	})

	t.Run("identityless_never_matches", func(t *testing.T) {
		// a pid-only file cannot be verified where identity is available
		assert.False(t, pidEntry{pid: os.Getpid()}.matches())
	})

	t.Run("dead_pid", func(t *testing.T) {
		assert.False(t, pidEntry{pid: unlikelyFreePID(t), identity: self}.matches())
	})
}

func TestWritePidfileIdentity(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), pidFileName)
	require.NoError(t, writePidfile(path))

	entry, err := readPidFile(path)
	require.NoError(t, err)
	assert.Equal(t, os.Getpid(), entry.pid)

	self, err := processIdentity(os.Getpid())
	require.NoError(t, err)
	assert.Equal(t, self, entry.identity)
	assert.True(t, entry.matches())
}
