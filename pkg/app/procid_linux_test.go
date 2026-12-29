//go:build linux

package app

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestParseStatStartTicks(t *testing.T) {
	t.Parallel()

	t.Run("simple_comm", func(t *testing.T) {
		ticks, err := parseStatStartTicks([]byte(
			`4242 (ajent-swarm) S 1 4242 4242 0 -1 4194304 100 0 0 0 10 5 0 0 20 0 5 0 ` +
				`18472938 1234567890 100 18446744073709551615 1 1 0 0 0 0 17 0`))
		require.NoError(t, err)
		assert.Equal(t, uint64(18472938), ticks)
	})

	t.Run("comm_with_parens_and_spaces", func(t *testing.T) {
		ticks, err := parseStatStartTicks([]byte(
			`4242 (my (weird) comm) S 1 4242 4242 0 -1 4194304 100 0 0 0 10 5 0 0 20 0 5 0 ` +
				`18472938 1234567890 100`))
		require.NoError(t, err)
		assert.Equal(t, uint64(18472938), ticks)
	})

	t.Run("no_closing_paren", func(t *testing.T) {
		_, err := parseStatStartTicks([]byte(`4242 (ajent-swarm S 1`))
		assert.Error(t, err)
	})

	t.Run("truncated_fields", func(t *testing.T) {
		_, err := parseStatStartTicks([]byte(`4242 (ajent-swarm) S 1 4242`))
		assert.Error(t, err)
	})

	t.Run("non_numeric_ticks", func(t *testing.T) {
		_, err := parseStatStartTicks([]byte(
			`4242 (ajent-swarm) S 1 4242 4242 0 -1 4194304 100 0 0 0 10 5 0 0 20 0 5 0 ` +
				`never 1234567890 100`))
		assert.Error(t, err)
	})
}
