package api

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jentfoo/ajent-swarm/pkg/fleet"
)

// settingsReply is the swarm-level settings document: one flat view today,
// growing per feature without a version bump.
type settingsReply struct {
	TitleModel string `json:"titleModel"`
	AutoGroup  bool   `json:"autoGroup"` // launches group by workspace
}

// settingsRequest carries one PUT body, fields omitted stay untouched.
type settingsRequest struct {
	TitleModel *string `json:"titleModel"`
	AutoGroup  *bool   `json:"autoGroup"`
}

// handleSettingsGet serves the swarm-level settings.
func (s *apiServer) handleSettingsGet(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.settingsSnapshot())
}

// settingsSnapshot reads the current settings through the fleet cache.
func (s *apiServer) settingsSnapshot() settingsReply {
	return settingsReply{
		TitleModel: s.fleet.TitleModel(),
		AutoGroup:  s.fleet.AutoGroupLaunches(),
	}
}

// handleSettingsSet writes through the one swarm-level setting a body names.
// An empty titling model clears it, so sessions name with their own model
// again. Settings never ride one request: each write stands alone, so a store
// failure can never half-apply a batch.
func (s *apiServer) handleSettingsSet(w http.ResponseWriter, r *http.Request) {
	var req settingsRequest
	if !readRequest(w, r, &req) {
		return
	}
	switch {
	case req.TitleModel != nil && req.AutoGroup != nil:
		writeError(w, http.StatusBadRequest, codeInvalidRequest,
			"send one setting per request")
		return
	case req.TitleModel == nil && req.AutoGroup == nil:
		writeError(w, http.StatusBadRequest, codeInvalidRequest,
			"titleModel or autoGroup is required")
		return
	}
	if req.TitleModel != nil {
		model := strings.TrimSpace(*req.TitleModel)
		if utf8.RuneCountInString(model) > 200 {
			writeError(w, http.StatusBadRequest, codeInvalidRequest, "titleModel is too long")
			return
		}
		switch err := s.fleet.SetTitleModel(r.Context(), model); {
		case err == nil:
		case errors.Is(err, fleet.ErrNoSettingStore):
			writeError(w, http.StatusInternalServerError, codeInternalError, err.Error())
			return
		default:
			writeError(w, http.StatusInternalServerError, codeInternalError,
				"writing the setting failed")
			return
		}
	}
	if req.AutoGroup != nil {
		switch err := s.fleet.SetAutoGroupLaunches(r.Context(), *req.AutoGroup); {
		case err == nil:
		case errors.Is(err, fleet.ErrNoSettingStore):
			writeError(w, http.StatusInternalServerError, codeInternalError, err.Error())
			return
		default:
			writeError(w, http.StatusInternalServerError, codeInternalError,
				"writing the setting failed")
			return
		}
	}
	writeJSON(w, http.StatusOK, s.settingsSnapshot())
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
