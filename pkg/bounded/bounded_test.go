package bounded

import (
	"io"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestBufferWrite(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		max    int
		chunks []string
		want   string
	}{
		{name: "under_cap", max: 8, chunks: []string{"abc"}, want: "abc"},
		{name: "exact_cap", max: 3, chunks: []string{"abc"}, want: "abc"},
		{name: "over_cap", max: 3, chunks: []string{"abcdef"}, want: "abc"},
		{name: "across_chunks", max: 5, chunks: []string{"ab", "cd", "ef"}, want: "abcde"},
		{name: "zero_cap", max: 0, chunks: []string{"abc"}, want: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := NewBuffer(tt.max)
			for _, chunk := range tt.chunks {
				n, err := io.WriteString(b, chunk)
				require.NoError(t, err)
				assert.Equal(t, len(chunk), n) // overflow still reports consumed
			}
			assert.Equal(t, tt.want, b.String())
		})
	}
}
