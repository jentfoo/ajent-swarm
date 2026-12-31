//go:build !linux && !darwin

package app

import "errors"

// procIdentitySupported reports whether the platform can record a process
// identity: unsupported here, so a pid file degrades to its pid and stop and
// status fall back to liveness, the pre-identity behavior.
const procIdentitySupported = false

// processIdentity has no source off linux and darwin, so no pid file entry
// can verify there.
func processIdentity(int) (string, error) {
	return "", errors.New("process identity requires linux or darwin")
}
