package app

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// writeScript creates an executable shell script with the given body.
func writeScript(t *testing.T, dir, name, body string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	require.NoError(t, os.WriteFile(path, []byte("#!/bin/sh\n"+body+"\n"), 0o755))
	// an exec racing this close can read the inode's write count as still held
	// (kernel fput runs via task_work, golang/go#22487): settle before the probe
	time.Sleep(50 * time.Millisecond)
	return path
}

func TestLocateAjent(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell scripts are unix only")
	}
	t.Parallel()

	dir := t.TempDir()

	tests := []struct {
		name    string
		bin     string // written into dir when empty
		body    string
		wantVer string
		wantErr string
	}{
		{
			name:    "reports_version",
			body:    `echo "ajent version v9.9.9"`,
			wantVer: "v9.9.9",
		},
		{
			name:    "devel_build_still_parses",
			body:    `echo "ajent version devel"`,
			wantVer: "devel",
		},
		{
			name:    "fails_loudly_on_nonzero_exit",
			body:    `exit 3`,
			wantErr: "--version",
		},
		{
			name:    "fails_loudly_without_output",
			body:    `exit 0`,
			wantErr: "no usable --version output",
		},
		{
			name:    "missing_binary_names_the_flag",
			bin:     filepath.Join(dir, "absent"),
			wantErr: "--ajent-bin",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			bin := tt.bin
			if bin == "" {
				bin = writeScript(t, dir, "ajent-"+tt.name, tt.body)
			}
			path, version, err := locateAjent(t.Context(), bin)
			if tt.wantErr != "" {
				require.Error(t, err)
				assert.Contains(t, err.Error(), tt.wantErr)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, bin, path)
			assert.Equal(t, tt.wantVer, version)
		})
	}
}

func TestLocateAjentRelativePath(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell scripts are unix only")
	}

	dir := t.TempDir()
	// match os.Getwd, which relative flags resolve against
	dir, err := filepath.EvalSymlinks(dir)
	require.NoError(t, err)
	binDir := filepath.Join(dir, "bin")
	require.NoError(t, os.MkdirAll(binDir, 0o700))
	writeScript(t, binDir, "ajent", `echo "ajent version v1.2.3"`)
	want := filepath.Join(binDir, "ajent")

	tests := []struct {
		name string
		flag string
	}{
		{name: "dot_slashed", flag: "./bin/ajent"},
		{name: "nested", flag: "bin/ajent"},
		{name: "path_name", flag: "ajent"},
		{name: "empty_defaults_to_path", flag: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("PATH", binDir)
			t.Chdir(dir)

			path, version, err := locateAjent(t.Context(), tt.flag)
			require.NoError(t, err)
			assert.Equal(t, "v1.2.3", version)
			assert.Equal(t, want, path)
		})
	}
}
