package app

import (
	"fmt"
	"io"
	"path/filepath"
	"syscall"
	"time"

	"github.com/jentfoo/ajent/pkg/paths"
)

// Stop escalation windows and poll cadence, tunable so tests stay quick.
var (
	stopTermWait = 10 * time.Second
	stopKillWait = 5 * time.Second
	stopPoll     = 50 * time.Millisecond
)

// Stop terminates the service instance named by the pid file: SIGTERM first,
// SIGKILL when the graceful window passes. The recorded process identity is
// verified before any signal, so a stale pid file is cleaned up and a
// recycled pid is never signaled. Stopping an already-stopped instance
// succeeds.
func Stop(stateDir, pidfile string, stdout, stderr io.Writer) int {
	path, err := resolvePidPath(stateDir, pidfile)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "ajent-swarm: %v\n", err)
		return 1
	}

	entry, err := readPidFile(path)
	if err != nil {
		_, _ = fmt.Fprintln(stdout, "ajent-swarm is not running")
		return 0
	}
	if !entry.matches() {
		removePidfile(path)
		_, _ = fmt.Fprintf(stdout, "ajent-swarm is not running (stale pid file removed, pid %d)\n", entry.pid)
		return 0
	}

	if err = signalPid(entry.pid, syscall.SIGTERM); err != nil {
		_, _ = fmt.Fprintf(stderr, "ajent-swarm: signal pid %d: %v\n", entry.pid, err)
		return 1
	}
	if waitGone(entry, stopTermWait) {
		removePidfile(path) // the service usually removed it itself on the way out
		_, _ = fmt.Fprintf(stdout, "ajent-swarm stopped (pid %d)\n", entry.pid)
		return 0
	}

	_ = signalPid(entry.pid, syscall.SIGKILL)
	if waitGone(entry, stopKillWait) {
		removePidfile(path) // SIGKILL leaves the file behind
		_, _ = fmt.Fprintf(stdout, "ajent-swarm stopped (pid %d, forced)\n", entry.pid)
		return 0
	}
	_, _ = fmt.Fprintf(stderr, "ajent-swarm: pid %d did not exit; see %s\n", entry.pid, path)
	return 1
}

// Status reports whether the pid file names the live service instance. The
// exit code is the answer: 0 when running, 1 when stopped. A pid recycled by
// another process reads as stopped.
func Status(stateDir, pidfile string, stdout, stderr io.Writer) int {
	path, err := resolvePidPath(stateDir, pidfile)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "ajent-swarm: %v\n", err)
		return 1
	}

	entry, err := readPidFile(path)
	if err != nil {
		_, _ = fmt.Fprintln(stdout, "ajent-swarm stopped")
		return 1
	}
	if !entry.matches() {
		_, _ = fmt.Fprintf(stdout, "ajent-swarm stopped (stale pid file, pid %d)\n", entry.pid)
		return 1
	}
	_, _ = fmt.Fprintf(stdout, "ajent-swarm running (pid %d)\n", entry.pid)
	return 0
}

// resolvePidPath resolves the pid file location: an explicit path wins, then
// one inside the state directory, then the default under the ajent home. The
// default resolves without creating anything, so status and stop never leave
// directories behind.
func resolvePidPath(stateDir, pidfile string) (string, error) {
	if pidfile != "" {
		if !filepath.IsAbs(pidfile) {
			abs, err := filepath.Abs(pidfile)
			if err != nil {
				return "", fmt.Errorf("resolve --pidfile %s: %w", pidfile, err)
			}
			pidfile = abs
		}
		return pidfile, nil
	}
	if stateDir != "" {
		return filepath.Join(stateDir, pidFileName), nil
	}
	home, err := paths.Home()
	if err != nil {
		return "", fmt.Errorf("resolve state directory: %w", err)
	}
	return filepath.Join(home, swarmDirName, pidFileName), nil
}

// waitGone polls until the recorded process is gone or replaced, or the wait
// elapses. The identity check re-runs each round, so a pid recycled mid-wait
// reads as gone instead of prolonging the stop or re-targeting the kill.
func waitGone(entry pidEntry, wait time.Duration) bool {
	deadline := time.Now().Add(wait)
	for {
		if !entry.matches() {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(stopPoll)
	}
}
