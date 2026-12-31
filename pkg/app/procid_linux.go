//go:build linux

package app

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
)

// procIdentitySupported reports whether the platform can record a process
// identity, so a pid-only file never passes for the service here.
const procIdentitySupported = true

// processIdentity returns the start identity of pid: the kernel boot id plus
// the scheduler ticks elapsed when the process started. Both change on every
// boot and the ticks change whenever the pid is reused, so the pair names one
// process incarnation.
func processIdentity(pid int) (string, error) {
	boot, err := readBootID()
	if err != nil {
		return "", err
	}
	ticks, err := procStartTicks(pid)
	if err != nil {
		return "", err
	}
	return boot + "@" + strconv.FormatUint(ticks, 10), nil
}

// readBootID reads the kernel's per-boot random id.
func readBootID() (string, error) {
	boot, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	if err != nil {
		return "", fmt.Errorf("read boot id: %w", err)
	}
	id := strings.TrimSpace(string(boot))
	if id == "" {
		return "", errors.New("empty boot id")
	}
	return id, nil
}

// procStartTicks reads field 22 of /proc/<pid>/stat, the scheduler ticks
// elapsed when the process started.
func procStartTicks(pid int) (uint64, error) {
	stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return 0, err
	}
	return parseStatStartTicks(stat)
}

// parseStatStartTicks extracts the start ticks from a proc stat blob. comm
// can hold spaces and extra parentheses, so parsing starts after its closing
// parenthesis: fields[0] is state, overall field 3, putting starttime
// (overall field 22) at index 19.
func parseStatStartTicks(stat []byte) (uint64, error) {
	i := bytes.LastIndexByte(stat, ')')
	if i < 0 {
		return 0, errors.New("malformed stat")
	}
	fields := strings.Fields(string(stat[i+1:]))
	if len(fields) < 20 {
		return 0, errors.New("malformed stat")
	}
	return strconv.ParseUint(fields[19], 10, 64)
}
