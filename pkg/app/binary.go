package app

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// probeTimeout bounds the ajent --version check at startup.
const probeTimeout = 5 * time.Second

// locateAjent resolves the binary path and verifies it answers --version,
// returning the reported version so a missing or ancient binary fails loudly
// before any session launches. The version is the trailing token of ajent's
// first output line, e.g. "ajent version v0.1.5". The returned path is
// absolute, so every launch runs the binary the probe checked from any
// working directory.
func locateAjent(ctx context.Context, flagValue string) (path, version string, err error) {
	bin := flagValue
	if bin == "" {
		bin = "ajent"
	}
	found, err := exec.LookPath(bin)
	if err != nil {
		if flagValue == "" {
			return "", "", errors.New("ajent binary not found in PATH; pass --ajent-bin")
		}
		return "", "", fmt.Errorf("--ajent-bin %s: %w", bin, err)
	}
	// children launch from their workspace, so pin the binary the probe
	// checked to the service's working directory
	abs, err := filepath.Abs(found)
	if err != nil {
		return "", "", fmt.Errorf("ajent binary %s: %w", bin, err)
	}
	bin = abs

	pctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	out, err := exec.CommandContext(pctx, bin, "--version").Output()
	if err != nil {
		return "", "", fmt.Errorf("ajent binary check %s --version: %w", bin, err)
	}
	line, _, _ := strings.Cut(string(out), "\n")
	fields := strings.Fields(line)
	if len(fields) == 0 {
		return "", "", fmt.Errorf("ajent binary %s printed no usable --version output (%q)",
			bin, strings.TrimSpace(string(out)))
	}
	version = fields[len(fields)-1]
	return bin, version, nil
}
