//go:build unix

package sched

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

// configureTriggerCommand runs the gate in its own process group, so a
// shutdown or an elapsed bound kills the shell's children with it instead of
// leaving them holding the output pipes or outliving the run.
func configureTriggerCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
}
