package api

import (
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/jentfoo/ajent-swarm/pkg/ajentconfig"
	"github.com/jentfoo/ajent-swarm/pkg/fleet"
)

// maxModelRunes bounds every model key a settings body names, registry keys
// sit far below it.
const maxModelRunes = 200

// settingsFields lists every field the PUT body accepts, for its required
// message. Keep in step with settingsRequest.
var settingsFields = []string{"titleModel", "autoGroup", "subagentModel", "classifierModel"}

// settingsReply is the swarm-level settings document: one flat view today,
// growing per feature without a version bump. The two role models ride
// ajent's own user config layer rather than swarm's store, since every ajent
// process on the machine reads that layer at start.
type settingsReply struct {
	TitleModel      string `json:"titleModel"`
	AutoGroup       bool   `json:"autoGroup"`       // launches group by workspace
	SubagentModel   string `json:"subagentModel"`   // ajent's subagent.model, empty for the session model
	ClassifierModel string `json:"classifierModel"` // ajent's permissions.classifierModel, empty for the session model
	// RoleModelsError says why the two role models could not be read, so the
	// pickers stand down with the reason while the other settings stay live.
	RoleModelsError string `json:"roleModelsError,omitempty"`
}

// settingsRequest carries one PUT body, fields omitted stay untouched.
type settingsRequest struct {
	TitleModel      *string `json:"titleModel"`
	AutoGroup       *bool   `json:"autoGroup"`
	SubagentModel   *string `json:"subagentModel"`
	ClassifierModel *string `json:"classifierModel"`
}

// named lists the fields a body set, in document order.
func (q settingsRequest) named() []string {
	return slices.Concat(
		namedField("titleModel", q.TitleModel),
		namedField("autoGroup", q.AutoGroup),
		namedField("subagentModel", q.SubagentModel),
		namedField("classifierModel", q.ClassifierModel),
	)
}

// namedField renders one field's name when the body set it.
func namedField[T any](name string, v *T) []string {
	if v == nil {
		return nil
	}
	return []string{name}
}

// handleSettingsGet serves the swarm-level settings.
func (s *apiServer) handleSettingsGet(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.settingsSnapshot())
}

// settingsSnapshot reads the current settings through the fleet cache. The
// role models re-read ajent's config file per call: it is small, and a hand
// edit or an ajent save between two dialogs must show without a restart.
func (s *apiServer) settingsSnapshot() settingsReply {
	rep := settingsReply{
		TitleModel: s.fleet.TitleModel(),
		AutoGroup:  s.fleet.AutoGroupLaunches(),
	}
	rm, err := ajentconfig.ReadRoleModels()
	if err != nil {
		rep.RoleModelsError = err.Error()
		return rep
	}
	rep.SubagentModel, rep.ClassifierModel = rm.Subagent, rm.Classifier
	return rep
}

// handleSettingsSet writes through the one swarm-level setting a body names.
// An empty titling model clears it, so sessions name with their own model
// again. An empty role model removes ajent's user-layer key, so the role
// follows the session model again. Settings never ride one request: each
// write stands alone, so a store failure can never half-apply a batch.
func (s *apiServer) handleSettingsSet(w http.ResponseWriter, r *http.Request) {
	var req settingsRequest
	if !readRequest(w, r, &req) {
		return
	}
	named := req.named()
	switch len(named) {
	case 1:
	case 0:
		writeError(w, http.StatusBadRequest, codeInvalidRequest,
			"one of "+strings.Join(settingsFields, ", ")+" is required")
		return
	default:
		writeError(w, http.StatusBadRequest, codeInvalidRequest,
			"send one setting per request")
		return
	}

	var applied bool
	switch named[0] {
	case "titleModel":
		applied = s.setTitleModel(w, r, *req.TitleModel)
	case "autoGroup":
		applied = s.setAutoGroup(w, r, *req.AutoGroup)
	case "subagentModel":
		applied = s.setRoleModel(w, "subagentModel", ajentconfig.KeySubagentModel, *req.SubagentModel)
	case "classifierModel":
		applied = s.setRoleModel(w, "classifierModel", ajentconfig.KeyClassifierModel, *req.ClassifierModel)
	default:
		writeError(w, http.StatusBadRequest, codeInvalidRequest, "unknown setting "+named[0])
		return
	}
	if !applied {
		return
	}
	writeJSON(w, http.StatusOK, s.settingsSnapshot())
}

// setTitleModel writes the titling model through the fleet, answering the
// refusal itself. False means the write did not land.
func (s *apiServer) setTitleModel(w http.ResponseWriter, r *http.Request, model string) bool {
	model, ok := normalizeModel(w, model, "titleModel")
	if !ok {
		return false
	}
	if err := s.fleet.SetTitleModel(r.Context(), model); err != nil {
		writeError(w, http.StatusInternalServerError, codeInternalError,
			"writing the setting failed")
		return false
	}
	return true
}

// setAutoGroup writes the launch grouping switch through the fleet, answering
// the refusal itself. False means the write did not land.
func (s *apiServer) setAutoGroup(w http.ResponseWriter, r *http.Request, on bool) bool {
	if err := s.fleet.SetAutoGroupLaunches(r.Context(), on); err != nil {
		writeError(w, http.StatusInternalServerError, codeInternalError,
			"writing the setting failed")
		return false
	}
	return true
}

// setRoleModel writes one role model key into ajent's user config layer,
// answering the refusal itself. field names the body field, false means the
// write did not land.
func (s *apiServer) setRoleModel(w http.ResponseWriter, field, key, model string) bool {
	model, ok := normalizeModel(w, model, field)
	if !ok {
		return false
	}
	if err := ajentconfig.WriteRoleModel(key, model); err != nil {
		writeError(w, http.StatusInternalServerError, codeInternalError,
			"writing the setting failed")
		return false
	}
	return true
}

// normalizeModel trims one model key and bounds its length, answering the
// bad request itself when the bound fails. field names the body field.
func normalizeModel(w http.ResponseWriter, model, field string) (string, bool) {
	model = strings.TrimSpace(model)
	if utf8.RuneCountInString(model) > maxModelRunes {
		writeError(w, http.StatusBadRequest, codeInvalidRequest, field+" is too long")
		return "", false
	}
	return model, true
}

// autoGroupResumeRequest names the directory whose auto-grouping a dissolve
// paused, and the session whose launch stood down so resuming can group it
// now instead of waiting out the next launch.
type autoGroupResumeRequest struct {
	Workspace string `json:"workspace"`
	SessionID string `json:"sessionId,omitempty"`
}

// autoGroupResumeReply carries the grouping resuming performed, absent when
// the named session already ended or the directory still cannot group.
type autoGroupResumeReply struct {
	Group *fleet.LaunchGroup `json:"group,omitempty"`
}

// handleAutoGroupResume clears one directory's auto-group pause and groups the
// named session now when it still runs, so the client can announce the
// grouping with an undo the way it announces a launch.
func (s *apiServer) handleAutoGroupResume(w http.ResponseWriter, r *http.Request) {
	var req autoGroupResumeRequest
	if !readRequest(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Workspace) == "" {
		writeError(w, http.StatusBadRequest, codeInvalidRequest, "workspace is required")
		return
	}
	writeJSON(w, http.StatusOK, autoGroupResumeReply{
		Group: s.fleet.ResumeAutoGroup(strings.TrimSpace(req.SessionID), req.Workspace),
	})
}

// handleModelOptions serves the union of every live instance's model
// registry: the choices swarm-level model pickers offer.
func (s *apiServer) handleModelOptions(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, orEmptySlice(s.fleet.ModelOptions(r.Context())))
}

// handleToolOptions serves the union of every live instance's /tools rows:
// the best-effort suggestion list job editors offer for a custom tool set.
func (s *apiServer) handleToolOptions(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, orEmptySlice(s.fleet.ToolOptions(r.Context())))
}
