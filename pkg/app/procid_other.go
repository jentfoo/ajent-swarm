//go:build !linux && !darwin

package app

import "errors"

// processIdentity has no source off linux and darwin, so no pid file entry
// can verify there.
func processIdentity(int) (string, error) {
	return "", errors.New("process identity requires linux or darwin")
}
