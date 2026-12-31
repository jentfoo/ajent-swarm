package auth

import (
	"context"
	"errors"
	"fmt"
	"regexp"

	"github.com/jentfoo/ajent-swarm/pkg/store"
)

// tokenNamePattern keeps names URL-safe, since DELETE addresses them by name.
var tokenNamePattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// ValidateTokenName reports whether a token name may be used for a new token.
func ValidateTokenName(name string) error {
	// the mux cleans dot segments off delete paths, stranding the token
	if name == "." || name == ".." {
		return errors.New(`token name "." or ".." is not addressable for revocation`)
	}
	return ValidateTokenAddress(name)
}

// ValidateTokenAddress reports whether a name is a valid token lookup key,
// for the routes that address stored tokens by name.
func ValidateTokenAddress(name string) error {
	// looser than creation so a pre-policy dot name keeps its encoded delete path
	if !tokenNamePattern.MatchString(name) {
		return errors.New("token names are 1-64 characters of letters, digits, dot, underscore or dash")
	}
	return nil
}

// CreateToken mints a bearer API token and returns its plaintext secret,
// which the service never stores in recoverable form.
func (s *Service) CreateToken(ctx context.Context, name string) (string, error) {
	if err := ValidateTokenName(name); err != nil {
		return "", err
	}
	raw, err := newSecret()
	if err != nil {
		return "", err
	}
	secret := tokenPrefix + raw
	tok := store.APIToken{
		Name:      name,
		TokenHash: hashSecret(secret),
		CreatedAt: s.now(),
	}
	if err = s.st.CreateAPIToken(ctx, tok); err != nil {
		if errors.Is(err, store.ErrConflict) {
			return "", fmt.Errorf("%w: %q", ErrTokenNameTaken, name)
		}
		return "", err
	}
	return secret, nil
}

// Tokens lists every API token without its secrets.
func (s *Service) Tokens(ctx context.Context) ([]store.APIToken, error) {
	return s.st.Tokens(ctx)
}

// DeleteToken revokes one token by name and reports the revoked credential's
// id, empty when no token matched.
func (s *Service) DeleteToken(ctx context.Context, name string) (string, bool, error) {
	if err := ValidateTokenAddress(name); err != nil {
		return "", false, err
	}
	return s.st.DeleteAPIToken(ctx, name)
}

// Bearer validates a plaintext API token secret. Usage timestamps refresh on
// the same cadence as session slides to avoid a write per request.
func (s *Service) Bearer(ctx context.Context, raw string) (Principal, error) {
	tok, err := s.st.APITokenByHash(ctx, hashSecret(raw))
	if errors.Is(err, store.ErrNotFound) {
		return Principal{}, ErrInvalidSession
	} else if err != nil {
		return Principal{}, err
	}

	now := s.now()
	if tok.LastUsed.IsZero() || now.Sub(tok.LastUsed) >= s.slideEvery {
		err = s.st.TouchTokenUsage(ctx, tok.TokenHash, now)
		if err != nil {
			return Principal{}, err
		}
	}
	return Principal{Username: s.username, Via: ViaToken, CredentialID: tok.TokenHash}, nil
}
