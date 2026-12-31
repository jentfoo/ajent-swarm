package fleet

import "time"

// procStartSlack bounds how far the kernel's process start time may sit from a
// record's spawn stamp: boot time carries whole seconds and the store truncates
// the stamp the same way, so seconds of slack never read a reused pid as the
// process it replaced.
const procStartSlack = 5 * time.Second

// stillOurs reports whether the pid still names the process a record was
// spawned as, proved by the kernel's start time against the record's spawn
// stamp. A dead or reused pid answers false, so no signal or seat claim can
// reach whatever inherited it. Platforms without process start times never
// prove identity and always answer false.
func stillOurs(pid int, startedAt time.Time) bool {
	start, ok := procStart(pid)
	if !ok {
		return false
	}
	d := start.Sub(startedAt)
	return -procStartSlack <= d && d <= procStartSlack
}

// childGone reports whether the process a record spawned has provably ended:
// by start time where the kernel keeps them, signal-zero liveness where it
// does not. Where start times are missing a live stranger reads as alive, so
// bookkeeping keeps the row and only identity-proven actions refuse it.
func childGone(pid int, startedAt time.Time) bool {
	if !procStartSupported() {
		return pidGone(pid)
	}
	return !stillOurs(pid, startedAt)
}
