package app

import (
	"errors"
	"os"
	"strconv"
	"strings"
)

// pidEntry is the process identity a pid file records. The file format is one
// line, `<pid> [<identity>]`, where identity is a platform-defined start
// stamp that changes whenever that pid is reused.
type pidEntry struct {
	pid      int
	identity string
}

// matches reports whether the entry names the same live process it was
// written for: the pid must answer signal zero unwrapped and its current
// start identity must equal the recorded one. A pid-only file, legacy or
// written on a platform without identity support, matches only where identity
// is unsupported, so on linux and darwin it never reads as the service, and
// neither does a pid recycled to another user.
func (e pidEntry) matches() bool {
	if !signalZeroOK(e.pid) {
		return false
	}
	if e.identity == "" {
		return !procIdentitySupported
	}
	live, err := processIdentity(e.pid)
	return err == nil && live == e.identity
}

// readPidFile reads the pid and start identity recorded in path, any
// unreadable or malformed file reports an error.
func readPidFile(path string) (pidEntry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return pidEntry{}, err
	}
	pidText, identity, _ := strings.Cut(strings.TrimSpace(string(data)), " ")
	pid, err := strconv.Atoi(pidText)
	if err != nil || pid <= 0 {
		return pidEntry{}, errors.New("malformed pid file")
	}
	return pidEntry{pid: pid, identity: identity}, nil
}
