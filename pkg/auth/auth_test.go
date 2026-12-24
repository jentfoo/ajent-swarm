package auth

import (
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/go-analyze/bulk"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestEnsureUser(t *testing.T) {
	t.Parallel()

	t.Run("seeds_the_user", func(t *testing.T) {
		svc, _, _ := newTestAuth(t)

		require.NoError(t, svc.EnsureUser(t.Context(), "jent"))
		assert.Equal(t, "jent", svc.username)
	})

	t.Run("adopts_existing_row", func(t *testing.T) {
		svc, _, _ := newTestAuth(t)
		ctx := t.Context()
		require.NoError(t, svc.EnsureUser(ctx, "jent"))

		// a second start adopts the existing row instead of reseeding
		require.NoError(t, svc.EnsureUser(ctx, "someoneelse"))
		assert.Equal(t, "jent", svc.username)
	})
}

func TestSetPassword(t *testing.T) {
	t.Parallel()

	t.Run("sets_the_first_password", func(t *testing.T) {
		svc, _, _ := newTestAuth(t)
		ctx := t.Context()
		require.NoError(t, svc.EnsureUser(ctx, "jent"))

		// login fails before any hash exists
		_, err := svc.Login(ctx, "jent", "hunter2")
		require.ErrorIs(t, err, ErrInvalidCredentials)

		require.NoError(t, svc.SetPassword(ctx, "hunter2"))
		assert.False(t, svc.BootstrapRequired())

		token, err := svc.Login(ctx, "jent", "hunter2")
		require.NoError(t, err)
		assert.NotEmpty(t, token)

		// upsert replaces the hash
		require.NoError(t, svc.SetPassword(ctx, "new-pass"))
		_, err = svc.Login(ctx, "jent", "hunter2")
		assert.ErrorIs(t, err, ErrInvalidCredentials)
	})

	t.Run("rejects_too_long", func(t *testing.T) {
		svc, _, _ := newTestAuth(t)
		ctx := t.Context()
		require.NoError(t, svc.EnsureUser(ctx, "jent"))

		err := svc.SetPassword(ctx, strings.Repeat("a", MaxPasswordBytes+1))
		require.ErrorIs(t, err, ErrPasswordTooLong)

		// the boundary value itself hashes fine
		require.NoError(t, svc.SetPassword(ctx, strings.Repeat("a", MaxPasswordBytes)))
	})

	t.Run("without_user", func(t *testing.T) {
		svc, _, _ := newTestAuth(t)
		err := svc.SetPassword(t.Context(), "x")
		assert.ErrorContains(t, err, "no user row")
	})
}

func TestBootstrap(t *testing.T) {
	t.Parallel()

	svc, _, _ := newTestAuth(t)
	ctx := t.Context()
	require.NoError(t, svc.EnsureUser(ctx, "jent"))

	t.Run("required_before_seeding", func(t *testing.T) {
		assert.True(t, svc.BootstrapRequired())
	})

	t.Run("failed_attempt_allows_retry", func(t *testing.T) {
		err := svc.Bootstrap(ctx, strings.Repeat("a", MaxPasswordBytes+1))
		require.ErrorIs(t, err, ErrPasswordTooLong)
		assert.True(t, svc.BootstrapRequired())
	})

	t.Run("sets_the_first_password", func(t *testing.T) {
		require.NoError(t, svc.Bootstrap(ctx, "hunter2"))
		assert.False(t, svc.BootstrapRequired())

		_, err := svc.Login(ctx, "jent", "hunter2")
		assert.NoError(t, err)
	})

	t.Run("refuses_later_attempts", func(t *testing.T) {
		err := svc.Bootstrap(ctx, "again")
		require.ErrorIs(t, err, ErrAlreadyBootstrapped)

		// the refused attempt changed nothing
		_, err = svc.Login(ctx, "jent", "again")
		assert.ErrorIs(t, err, ErrInvalidCredentials)
	})
}

func TestBootstrapConcurrent(t *testing.T) {
	t.Parallel()

	svc, _, _ := newTestAuth(t)
	ctx := t.Context()
	require.NoError(t, svc.EnsureUser(ctx, "jent"))

	const attempts = 8
	start := make(chan struct{})
	results := make([]error, attempts)
	var wg sync.WaitGroup
	wg.Add(attempts)
	for i := range attempts {
		go func() {
			defer wg.Done()
			<-start
			results[i] = svc.Bootstrap(ctx, fmt.Sprintf("pw-%d", i))
		}()
	}

	// middleware-grade flag reads stay in flight across the writes above
	var readers sync.WaitGroup
	readers.Add(4)
	done := make(chan struct{})
	for range 4 {
		go func() {
			defer readers.Done()
			for {
				select {
				case <-done:
					return
				default:
					_ = svc.BootstrapRequired()
				}
			}
		}()
	}

	close(start)
	wg.Wait()
	close(done)
	readers.Wait()

	winners := bulk.SliceFilter(func(err error) bool { return err == nil }, results)
	require.Len(t, winners, 1)
	winner := slices.Index(results, nil)
	for i, err := range results {
		if i != winner {
			require.ErrorIs(t, err, ErrAlreadyBootstrapped)
		}
	}

	// the stored credential is the winner's, no loser replaced it
	_, err := svc.Login(ctx, "jent", fmt.Sprintf("pw-%d", winner))
	require.NoError(t, err)
	for i := range attempts {
		if i == winner {
			continue
		}
		_, err := svc.Login(ctx, "jent", fmt.Sprintf("pw-%d", i))
		require.ErrorIs(t, err, ErrInvalidCredentials)
	}
	assert.False(t, svc.BootstrapRequired())
}
