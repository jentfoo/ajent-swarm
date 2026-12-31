//go:build darwin

package app

import (
	"errors"
	"fmt"

	"golang.org/x/sys/unix"
)

// procIdentitySupported reports whether the platform can record a process
// identity, so a pid-only file never passes for the service here.
const procIdentitySupported = true

// processIdentity returns the start identity of pid: the process start time
// plus the boot time, two wall-clock stamps that change whenever the machine
// reboots or the pid moves to a new process.
func processIdentity(pid int) (string, error) {
	if pid <= 0 {
		return "", errors.New("bad pid")
	}
	kp, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil {
		return "", err
	}
	boot, err := unix.SysctlTimeval("kern.boottime")
	if err != nil {
		return "", err
	}
	start := kp.Proc.P_starttime
	return fmt.Sprintf("%d.%d@%d.%d", start.Sec, start.Usec, boot.Sec, boot.Usec), nil
}
