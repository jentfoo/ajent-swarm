package api

import (
	"errors"
	"net/http"
	"strings"

	"github.com/jentfoo/ajent-swarm/pkg/fleet"
)

// groupRequest is POST /api/sessions/{id}/group: the path session is the
// anchor, the body sessions join its group. otherId names one, others names a
// whole drag's selection; naming both refuses.
type groupRequest struct {
	OtherID string   `json:"otherId"`
	Others  []string `json:"others,omitempty"`
}

// groupCreateRequest is POST /api/groups: every listed session moves into one
// new group, each leaving its former group behind.
type groupCreateRequest struct {
	Members []string `json:"members"`
}

// groupPatch is PATCH /api/groups/{id}: at least one field, empty name clears.
type groupPatch struct {
	Name  *string `json:"name,omitempty"`
	Color *int    `json:"color,omitempty"`
}

// groupPauseReply reports the workspace whose auto-grouping the dissolve or
// last-member removal paused, empty when the group spanned several or none of
// its members were live.
type groupPauseReply struct {
	PausedWorkspace string `json:"pausedWorkspace,omitempty"`
}

// writeGroupFailure maps one group registry refusal onto its coded response.
func writeGroupFailure(w http.ResponseWriter, err error) {
	switch {
	case err == nil:
		return
	case errors.Is(err, fleet.ErrUnknownSession):
		writeError(w, http.StatusNotFound, codeSessionNotFound, "")
	case errors.Is(err, fleet.ErrGroupInvalid):
		// the registry names the refused rule, a bare field list would mislead
		writeError(w, http.StatusBadRequest, codeGroupInvalid, err.Error())
	case errors.Is(err, fleet.ErrGroupNotFound):
		writeError(w, http.StatusNotFound, codeGroupNotFound, "")
	case errors.Is(err, fleet.ErrTooManyGroups):
		writeError(w, http.StatusTooManyRequests, codeTooManyGroups, err.Error())
	default:
		writeCommandFailure(w, err)
	}
}

// handleSessionGroup groups the path's session with the named others: each
// moves into the anchor's group alone, leaving any former group behind; an
// ungrouped anchor joins a sole grouped side instead. One write carries a
// whole drag's selection through the others form.
func (s *apiServer) handleSessionGroup(w http.ResponseWriter, r *http.Request) {
	var req groupRequest
	if !readRequest(w, r, &req) {
		return
	}
	others := req.Others
	if len(others) == 0 {
		if strings.TrimSpace(req.OtherID) == "" {
			writeError(w, http.StatusBadRequest, codeGroupInvalid, "otherId must not be empty")
			return
		}
		others = []string{req.OtherID}
	} else if strings.TrimSpace(req.OtherID) != "" {
		writeError(w, http.StatusBadRequest, codeGroupInvalid, "name either otherId or others")
		return
	}
	group, err := s.fleet.GroupWith(r.Context(), r.PathValue("id"), others...)
	if err != nil {
		writeGroupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, group)
}

// handleGroupCreate groups a whole selection into one new group. Members that
// already belong to a group move alone, the members left behind keep theirs.
func (s *apiServer) handleGroupCreate(w http.ResponseWriter, r *http.Request) {
	var req groupCreateRequest
	if !readRequest(w, r, &req) {
		return
	}
	group, err := s.fleet.GroupSessions(r.Context(), req.Members)
	if err != nil {
		writeGroupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, group)
}

// pauseAutoGroup reads the optional pause opt-out on one grouping delete.
// Dissolving or emptying a group pauses auto-grouping for its directory by
// default; pause=0 or pause=false opts out, since the grouping toast's undo
// reverts one grouping rather than opting the directory out.
func pauseAutoGroup(r *http.Request) bool {
	switch r.URL.Query().Get("pause") {
	case "0", "false":
		return false
	default:
		return true
	}
}

// handleSessionUngroup clears one session's membership, idempotent the way
// the other DELETE routes are, and reports the workspace whose auto-grouping
// a last-member removal paused.
func (s *apiServer) handleSessionUngroup(w http.ResponseWriter, r *http.Request) {
	paused, err := s.fleet.RemoveFromGroup(r.Context(), r.PathValue("id"), pauseAutoGroup(r))
	if err != nil {
		writeGroupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, groupPauseReply{PausedWorkspace: paused})
}

// handleGroupUpdate renames or recolors one group in one registry write. A
// patch that changes nothing, or an out-of-range color, refuses before any
// field lands.
func (s *apiServer) handleGroupUpdate(w http.ResponseWriter, r *http.Request) {
	var req groupPatch
	if !readRequest(w, r, &req) {
		return
	}
	group, err := s.fleet.UpdateGroup(r.Context(), r.PathValue("id"), fleet.GroupPatch{
		Name:  req.Name,
		Color: req.Color,
	})
	if err != nil {
		writeGroupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, group)
}

// handleGroupDissolve deletes one group and every membership row, pausing
// auto-grouping for the directory the group belonged to.
func (s *apiServer) handleGroupDissolve(w http.ResponseWriter, r *http.Request) {
	paused, err := s.fleet.DissolveGroup(r.Context(), r.PathValue("id"), pauseAutoGroup(r))
	if err != nil {
		writeGroupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, groupPauseReply{PausedWorkspace: paused})
}
