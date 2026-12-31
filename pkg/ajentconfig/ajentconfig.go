// Package ajentconfig is swarm's one door to ajent's own configuration: the
// startup gate on the control socket and the two role model keys the global
// settings pick. Reads and writes go through ajent's config package, so the
// user file keeps its key order, unknown keys and hand-edit relaxation exactly
// as an ajent /settings save leaves it.
package ajentconfig

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/jentfoo/ajent/pkg/config"
)

// Role model keys inside ajent's user config. Keep in step with ajent's
// pkg/config Settings: Subagent.Model and Permissions.ClassifierModel.
const (
	KeySubagentModel   = "subagent.model"
	KeyClassifierModel = "permissions.classifierModel"
)

// modelInheritKey is the keyword ajent reads as the session model beside the
// empty string. Keep in step with ajent's config.ModelInherits.
const modelInheritKey = "default"

// envControlEnabled is the variable ajent derives from control.enabled.
// Keep in step with ajent's config.EnvLayer derivation.
const envControlEnabled = "AJENT_CONTROL_ENABLED"

// RoleModels holds the user layer's role model keys. An empty key means the
// role follows the session model.
type RoleModels struct {
	Subagent   string
	Classifier string
}

// ValidRoleModelKey reports whether key names a role model key.
func ValidRoleModelKey(key string) bool {
	return key == KeySubagentModel || key == KeyClassifierModel
}

// ReadRoleModels reads both role model keys from the user config layer. A
// missing file reads as unset. The read fails only on an I/O error or a file
// that is not a JSON object, so a caller surfaces that rather than guessing.
func ReadRoleModels() (RoleModels, error) {
	path, raw, err := read()
	if err != nil {
		return RoleModels{}, err
	}
	return parseRoleModels(path, raw)
}

// WriteRoleModel writes one role model key into the user config layer under
// ajent's save lock: a trimmed value lands through config.SetKey, an empty
// one removes the key so the role inherits again. A value already in place
// writes nothing, so a no-op save keeps the file's comments. An unknown key
// fails before anything is read.
func WriteRoleModel(key, value string) error {
	if !ValidRoleModelKey(key) {
		return fmt.Errorf("unknown role model key %q", key)
	}
	value = strings.TrimSpace(value)
	// the lock an ajent /settings save holds too, so two writers never
	// interleave their read-modify-write
	release := config.LockSave()
	defer release()

	path, raw, err := read()
	if err != nil {
		return err
	}
	current, err := parseRoleModels(path, raw)
	if err != nil {
		return err
	}
	if current.Value(key) == value {
		return nil
	}
	var out []byte
	if value == "" {
		out, err = config.DeleteKey(raw, key)
	} else {
		out, err = config.SetKey(raw, key, value)
	}
	if err != nil {
		return config.JSONError(path, raw, err)
	}
	return config.WriteFileAtomic(path, out, config.SecretPerm)
}

// CheckControlEnabled gates startup on ajent's control socket: the registry it
// feeds is swarm's only window into sessions. The verdict merges the user file
// with the AJENT_* environment layer above it, project files and flags sit
// outside a startup gate's reach. Keys keep ajent's exact spelling, an
// odd-case hand edit its loader would normalize reads as unset here. A
// missing file reads as unset, the default is off, a file that cannot parse
// fails with its path.
func CheckControlEnabled() error {
	path, raw, err := read()
	if err != nil {
		return err
	}
	// the environment layer rides above the user file in ajent's resolution
	// order; an unparseable env value warns in ajent and skips its binding, so
	// discarding the warnings leaves the same verdict ajent reaches
	envLayer, _ := config.EnvLayer(os.Getenv)
	merged, err := config.Merge(config.Layer{Name: "user", Path: path, Data: raw}, envLayer)
	if err != nil {
		return fmt.Errorf("parse %s: %w", path, err)
	}
	var set config.Settings
	if err = json.Unmarshal(merged.Bytes(), &set); err != nil {
		return fmt.Errorf("parse %s: %w", path, err)
	}
	if !set.Control.Enabled {
		return fmt.Errorf("ajent's control socket is disabled; "+
			"set \"control\": {\"enabled\": true} in %s or export %s=true",
			path, envControlEnabled)
	}
	return nil
}

// read loads the user config document relaxed the way an ajent save reads
// it, so comments and trailing commas never fail a reader. A missing file
// reads as empty. The path rides along for error messages.
func read() (path string, raw []byte, err error) {
	path, err = configPath()
	if err != nil {
		return "", nil, err
	}
	raw, _, err = config.ReadForSave(path)
	return path, raw, err
}

// Value reads one role model key out of the pair.
func (rm RoleModels) Value(key string) string {
	if key == KeyClassifierModel {
		return rm.Classifier
	}
	return rm.Subagent
}

// configPath resolves the user config file without creating the configuration
// directory, so a read never leaves an empty directory behind.
func configPath() (string, error) {
	home, err := config.Home()
	if err != nil {
		return "", fmt.Errorf("resolve ajent home: %w", err)
	}
	return filepath.Join(home, config.ConfigFileName), nil
}

// roleModelsDoc mirrors the two sections by field name, so an odd-case hand
// edit still reads while a section of another shape reads as unset.
type roleModelsDoc struct {
	Subagent    json.RawMessage `json:"subagent"`
	Permissions json.RawMessage `json:"permissions"`
}

// subagentLeaf is the subagent section's model key.
type subagentLeaf struct {
	Model string `json:"model"`
}

// permissionsLeaf is the permissions section's classifier key.
type permissionsLeaf struct {
	ClassifierModel string `json:"classifierModel"`
}

// parseRoleModels decodes both role model keys from one user config document.
func parseRoleModels(path string, raw []byte) (RoleModels, error) {
	var doc roleModelsDoc
	if trimmed := bytes.TrimSpace(raw); len(trimmed) > 0 {
		if err := json.Unmarshal(trimmed, &doc); err != nil {
			return RoleModels{}, fmt.Errorf("parse %s: %w", path, err)
		}
	}
	var out RoleModels
	var sub subagentLeaf
	if json.Unmarshal(doc.Subagent, &sub) == nil {
		out.Subagent = normalizeRoleModel(sub.Model)
	}
	var perm permissionsLeaf
	if json.Unmarshal(doc.Permissions, &perm) == nil {
		out.Classifier = normalizeRoleModel(perm.ClassifierModel)
	}
	return out, nil
}

// normalizeRoleModel maps ajent's inherit keyword onto the empty string, so
// one spelling means "follow the session model" everywhere in swarm.
func normalizeRoleModel(key string) string {
	if key == modelInheritKey {
		return ""
	}
	return key
}
