//go:build !unix

package sched

import "os/exec"

// configureTriggerCommand keeps exec's default shell-only kill off unix,
// where the service does not run anyway.
func configureTriggerCommand(*exec.Cmd) {}
