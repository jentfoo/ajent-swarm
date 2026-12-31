package auth

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent-swarm/pkg/store"
)

func TestCreateToken(t *testing.T) {
	t.Parallel()

	t.Run("rejects_duplicate_names", func(t *testing.T) {
		svc, _, _ := newTestAuth(t)
		ctx := t.Context()
		require.NoError(t, svc.EnsureUser(ctx, "jent"))

		secret, err := svc.CreateToken(ctx, "ci")
		require.NoError(t, err)
		assert.NotEmpty(t, secret)

		_, err = svc.CreateToken(ctx, "ci")
		assert.ErrorIs(t, err, ErrTokenNameTaken)
	})
}

func TestBearer(t *testing.T) {
	t.Parallel()

	t.Run("resolves_the_secret", func(t *testing.T) {
		svc, _, _ := newTestAuth(t)
		ctx := t.Context()
		require.NoError(t, svc.EnsureUser(ctx, "jent"))

		secret, err := svc.CreateToken(ctx, "ci")
		require.NoError(t, err)

		p, err := svc.Bearer(ctx, secret)
		require.NoError(t, err)
		assert.Equal(t, ViaToken, p.Via)
		assert.Equal(t, "jent", p.Username)

		_, err = svc.Bearer(ctx, secret+"nope")
		require.ErrorIs(t, err, ErrInvalidSession)

		// an unknown secret that happens to hash to nothing must not authenticate
		_, err = svc.Bearer(ctx, "")
		assert.ErrorIs(t, err, ErrInvalidSession)
	})

	t.Run("usage_slides_slowly", func(t *testing.T) {
		svc, st, clock := newTestAuth(t)
		ctx := t.Context()
		require.NoError(t, svc.EnsureUser(ctx, "jent"))

		secret, err := svc.CreateToken(ctx, "ci")
		require.NoError(t, err)
		toks, err := st.Tokens(ctx)
		require.NoError(t, err)
		assert.True(t, toks[0].LastUsed.IsZero())

		// first use records the timestamp
		_, err = svc.Bearer(ctx, secret)
		require.NoError(t, err)
		toks, err = st.Tokens(ctx)
		require.NoError(t, err)
		firstUsed := toks[0].LastUsed
		assert.Equal(t, clock.now, firstUsed)

		// under the slide interval: no new write
		clock.Advance(10 * time.Minute)
		_, err = svc.Bearer(ctx, secret)
		require.NoError(t, err)
		toks, err = st.Tokens(ctx)
		require.NoError(t, err)
		assert.Equal(t, firstUsed, toks[0].LastUsed)

		// past the interval: usage refreshes
		clock.Advance(time.Hour)
		_, err = svc.Bearer(ctx, secret)
		require.NoError(t, err)
		toks, err = st.Tokens(ctx)
		require.NoError(t, err)
		assert.Equal(t, clock.now, toks[0].LastUsed)
	})
}

func TestDeleteToken(t *testing.T) {
	t.Parallel()

	t.Run("removes_and_reports", func(t *testing.T) {
		svc, _, _ := newTestAuth(t)
		ctx := t.Context()
		require.NoError(t, svc.EnsureUser(ctx, "jent"))

		secret, err := svc.CreateToken(ctx, "ci")
		require.NoError(t, err)

		credentialID, removed, err := svc.DeleteToken(ctx, "ci")
		require.NoError(t, err)
		assert.True(t, removed)
		assert.Equal(t, hashSecret(secret), credentialID)

		_, err = svc.Bearer(ctx, secret)
		require.ErrorIs(t, err, ErrInvalidSession)

		credentialID, removed, err = svc.DeleteToken(ctx, "ci")
		require.NoError(t, err)
		assert.False(t, removed)
		assert.Empty(t, credentialID)
	})

	t.Run("revokes_pre_policy_names", func(t *testing.T) {
		// rows stored under names creation now refuses still delete
		svc, st, _ := newTestAuth(t)
		ctx := t.Context()
		require.NoError(t, st.CreateAPIToken(ctx,
			store.APIToken{Name: ".", TokenHash: "hash-dot", CreatedAt: time.Unix(1, 0)}))

		_, removed, err := svc.DeleteToken(ctx, ".")
		require.NoError(t, err)
		assert.True(t, removed)
	})
}

func TestValidateTokenName(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		token   string
		wantErr bool
	}{
		{name: "letters", token: "ci"},
		{name: "mixed_safe_chars", token: "laptop.v2_3-a"},
		{name: "leading_dot", token: ".b"},
		{name: "trailing_dot", token: "b."},
		{name: "empty", token: "", wantErr: true},
		{name: "spaces", token: "my token", wantErr: true},
		{name: "slash", token: "a/b", wantErr: true},
		{name: "dot", token: ".", wantErr: true},
		{name: "dot_dot", token: "..", wantErr: true},
		{name: "too_long", token: strings.Repeat("a", 65), wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := ValidateTokenName(tt.token)
			if tt.wantErr {
				assert.Error(t, err)
				return
			}
			assert.NoError(t, err)
		})
	}
}

func TestValidateTokenAddress(t *testing.T) {
	t.Parallel()

	// ValidateTokenName owns the dot-segment rejections, so this table only
	// carries what differs from it: dot names stay addressable and one row
	// per regex rejection branch.
	tests := []struct {
		name    string
		token   string
		wantErr bool
	}{
		{name: "mixed_safe_chars", token: "laptop.v2_3-a"},
		{name: "dot", token: "."},
		{name: "dot_dot", token: ".."},
		{name: "slash", token: "a/b", wantErr: true},
		{name: "too_long", token: strings.Repeat("a", 65), wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := ValidateTokenAddress(tt.token)
			if tt.wantErr {
				assert.Error(t, err)
				return
			}
			assert.NoError(t, err)
		})
	}
}
