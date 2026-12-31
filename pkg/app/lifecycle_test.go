//go:build unix

package app

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent-swarm/pkg/testutil"
)

func TestResolvePidPath(t *testing.T) {
	// not parallel: t.Setenv mutates process state

	t.Run("state_directory_next", func(t *testing.T) {
		got, err := resolvePidPath("/state", "")
		require.NoError(t, err)
		assert.Equal(t, "/state/"+pidFileName, got)
	})

	t.Run("default_under_ajent_home", func(t *testing.T) {
		home := testutil.IsolateHome(t)
		got, err := resolvePidPath("", "")
		require.NoError(t, err)
		assert.Equal(t, filepath.Join(home, swarmDirName, pidFileName), got)
		_, statErr := os.Stat(filepath.Join(home, swarmDirName))
		assert.ErrorIs(t, statErr, os.ErrNotExist)
	})
}

func TestStatus(t *testing.T) {
	t.Parallel()

	t.Run("without_pidfile_reports_stopped", func(t *testing.T) {
		dir := t.TempDir()
		var out, errOut strings.Builder
		code := Status(dir, "", &out, &errOut)
		assert.Equal(t, 1, code)
		assert.Contains(t, out.String(), "stopped")
	})

	t.Run("stale_pidfile_reports_stopped", func(t *testing.T) {
		pid := unlikelyFreePID(t)

		pidPath := filepath.Join(t.TempDir(), pidFileName)
		require.NoError(t, os.WriteFile(pidPath, []byte(strconv.Itoa(pid)), 0o600))

		var out strings.Builder
		code := Status("", pidPath, &out, &strings.Builder{})
		assert.Equal(t, 1, code)
	})

	t.Run("recycled_pid_reports_stopped", func(t *testing.T) {
		cmd := startSleeper(t)

		pidPath := filepath.Join(t.TempDir(), pidFileName)
		require.NoError(t, os.WriteFile(pidPath,
			[]byte(strconv.Itoa(cmd.Process.Pid)+" other-incarnation"), 0o600))

		var out strings.Builder
		code := Status("", pidPath, &out, &strings.Builder{})
		assert.Equal(t, 1, code)
		assert.Contains(t, out.String(), "stopped")
	})

	t.Run("legacy_pidfile_reports_stopped", func(t *testing.T) {
		if !procIdentitySupported {
			t.Skip("pid-only files are the only identity here")
		}
		// a pid-only file cannot be verified: even naming this very process
		// must not read as the service running
		pidPath := filepath.Join(t.TempDir(), pidFileName)
		require.NoError(t, os.WriteFile(pidPath, []byte(strconv.Itoa(os.Getpid())), 0o600))

		var out strings.Builder
		code := Status("", pidPath, &out, &strings.Builder{})
		assert.Equal(t, 1, code)
		assert.Contains(t, out.String(), "stopped")
	})

	t.Run("running_and_malformed", func(t *testing.T) {
		pidPath := filepath.Join(t.TempDir(), pidFileName)
		require.NoError(t, writePidfile(pidPath))

		var out strings.Builder
		code := Status("", pidPath, &out, &strings.Builder{})
		assert.Equal(t, 0, code)
		assert.Contains(t, out.String(), "running")

		require.NoError(t, os.WriteFile(pidPath, []byte("not-a-pid"), 0o600))
		code = Status("", pidPath, &out, &strings.Builder{})
		assert.Equal(t, 1, code)
	})
}

func TestStop(t *testing.T) {
	// not parallel: the stop cases swap the package stop tunables

	t.Run("without_pidfile_reports_not_running", func(t *testing.T) {
		dir := t.TempDir()
		var out, errOut strings.Builder
		code := Stop(dir, "", &out, &errOut)
		assert.Equal(t, 0, code)
		assert.Contains(t, out.String(), "not running")
	})

	t.Run("terminates_a_running_process", func(t *testing.T) {
		cmd := startSleeper(t)

		hastenStop(t, 3*time.Second)
		pidPath := writeSleeperPidfile(t, cmd)

		var out, errOut strings.Builder
		code := Stop("", pidPath, &out, &errOut)
		assert.Equal(t, 0, code)
		assert.Contains(t, out.String(), "stopped")
		assert.NoFileExists(t, pidPath)
	})

	t.Run("stopped_process_escalates_to_kill", func(t *testing.T) {
		if runtime.GOOS != "linux" {
			t.Skip("only /proc shows a stop taking effect")
		}
		cmd := startSleeper(t)
		// a stopped process never acts on SIGTERM, forcing the SIGKILL path,
		// Kill returns once the signal is queued, not once the kernel stopped
		// the thread: a SIGTERM landing before the stop takes effect kills it
		// outright, so the state is observed first
		require.NoError(t, syscall.Kill(cmd.Process.Pid, syscall.SIGSTOP))
		require.Eventually(t, func() bool { return processStopped(cmd.Process.Pid) },
			2*time.Second, 5*time.Millisecond, "SIGSTOP never took effect")

		hastenStop(t, 200*time.Millisecond)
		pidPath := writeSleeperPidfile(t, cmd)

		var out, errOut strings.Builder
		code := Stop("", pidPath, &out, &errOut)
		assert.Equal(t, 0, code)
		assert.Contains(t, out.String(), "forced")
		assert.NoFileExists(t, pidPath)
	})

	t.Run("stale_pidfile", func(t *testing.T) {
		pid := unlikelyFreePID(t)

		pidPath := filepath.Join(t.TempDir(), pidFileName)
		require.NoError(t, os.WriteFile(pidPath, []byte(strconv.Itoa(pid)), 0o600))

		var out strings.Builder
		code := Stop("", pidPath, &out, &strings.Builder{})
		assert.Equal(t, 0, code)
		assert.Contains(t, out.String(), "stale")
		assert.NoFileExists(t, pidPath)
	})

	t.Run("recycled_pid_not_signaled", func(t *testing.T) {
		cmd := startSleeper(t)

		pidPath := filepath.Join(t.TempDir(), pidFileName)
		require.NoError(t, os.WriteFile(pidPath,
			[]byte(strconv.Itoa(cmd.Process.Pid)+" other-incarnation"), 0o600))

		var out strings.Builder
		code := Stop("", pidPath, &out, &strings.Builder{})
		assert.Equal(t, 0, code)
		assert.Contains(t, out.String(), "stale")
		assert.NoFileExists(t, pidPath)
		assert.NoError(t, signalZero(cmd.Process.Pid)) // never signaled
	})

	t.Run("legacy_pidfile_not_signaled", func(t *testing.T) {
		if !procIdentitySupported {
			t.Skip("pid-only files are the only identity here")
		}
		// a pid-only file cannot be verified: even naming this very process
		// must not end in a signal
		pidPath := filepath.Join(t.TempDir(), pidFileName)
		require.NoError(t, os.WriteFile(pidPath, []byte(strconv.Itoa(os.Getpid())), 0o600))

		var out strings.Builder
		code := Stop("", pidPath, &out, &strings.Builder{})
		assert.Equal(t, 0, code)
		assert.Contains(t, out.String(), "stale")
		assert.NoFileExists(t, pidPath)
	})
}

// hastenStop shortens stop's escalation windows, restored at cleanup.
func hastenStop(t *testing.T, termWait time.Duration) {
	t.Helper()
	prevTerm, prevPoll := stopTermWait, stopPoll
	stopTermWait, stopPoll = termWait, 10*time.Millisecond
	t.Cleanup(func() { stopTermWait, stopPoll = prevTerm, prevPoll })
}

// writeSleeperPidfile records cmd's pid and identity at a temp path, pid
// only where the platform records no identity.
func writeSleeperPidfile(t *testing.T, cmd *exec.Cmd) string {
	t.Helper()
	content := strconv.Itoa(cmd.Process.Pid)
	if identity, err := processIdentity(cmd.Process.Pid); err == nil {
		content += " " + identity
	} else if procIdentitySupported {
		require.NoError(t, err)
	}
	pidPath := filepath.Join(t.TempDir(), pidFileName)
	require.NoError(t, os.WriteFile(pidPath, []byte(content), 0o600))
	return pidPath
}

// startSleeper launches a long sleep child, killed and reaped via t.Cleanup.
func startSleeper(t *testing.T) *exec.Cmd {
	t.Helper()
	if _, err := exec.LookPath("sleep"); err != nil {
		t.Skip("sleep unavailable")
	}
	cmd := exec.CommandContext(t.Context(), "sleep", "60")
	require.NoError(t, cmd.Start())
	waited := make(chan struct{})
	go func() { _, _ = cmd.Process.Wait(); close(waited) }()
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		<-waited
	})
	return cmd
}

// processStopped reports whether /proc shows pid in the stopped state, the
// point past which a pending SIGTERM can no longer reach it. False off Linux
// and for a gone pid.
func processStopped(pid int) bool {
	if runtime.GOOS != "linux" {
		return false
	}
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return false
	}
	// comm can hold spaces and parentheses, the state field follows its close
	i := bytes.LastIndexByte(data, ')')
	fields := strings.Fields(string(data)[i+1:])
	return i >= 0 && len(fields) > 0 && fields[0] == "T"
}

// unlikelyFreePID picks a pid very unlikely to exist, raised past any wrapped
// pid until free.
func unlikelyFreePID(t *testing.T) int {
	t.Helper()
	pid := (1 << 22) + 424242
	for i := 0; i < 1000 && (pidAlive(pid) || pid == os.Getpid()); i++ {
		pid++
	}
	require.False(t, pidAlive(pid))
	return pid
}

// pidAlive reports whether pid names a live process, EPERM included.
func pidAlive(pid int) bool {
	err := signalZero(pid)
	return err == nil || errors.Is(err, syscall.EPERM)
}
