package api

import (
	"errors"
	"net/http"
	"strings"

	"github.com/jentfoo/ajent-swarm/pkg/fleet"
)

// groupRequest is POST /api/sessions/{id}/group: the path session is the
// anchor, the body session joins or merges into the anchor's group.
type groupRequest struct {
	OtherID string `json:"otherId"`
}

// groupPatch is PATCH /api/groups/{id}: at least one field, empty name clears.
type groupPatch struct {
	Name  *string `json:"name,omitempty"`
	Color *int    `json:"color,omitempty"`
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

// handleSessionGroup groups the path's session with another one: a body
// session that is ungrouped joins, one already grouped merges its whole group
// into the anchor's.
func (s *apiServer) handleSessionGroup(w http.ResponseWriter, r *http.Request) {
	var req groupRequest
	if !readRequest(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.OtherID) == "" {
		writeError(w, http.StatusBadRequest, codeGroupInvalid, "otherId must not be empty")
		return
	}
	group, err := s.fleet.GroupWith(r.Context(), r.PathValue("id"), req.OtherID)
	if err != nil {
		writeGroupFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, group)
}

// handleSessionUngroup clears one session's membership, idempotent the way
// the other DELETE routes are.
func (s *apiServer) handleSessionUngroup(w http.ResponseWriter, r *http.Request) {
	if err := s.fleet.RemoveFromGroup(r.Context(), r.PathValue("id")); err != nil {
		writeGroupFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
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

// handleGroupDissolve deletes one group and every membership row.
func (s *apiServer) handleGroupDissolve(w http.ResponseWriter, r *http.Request) {
	if err := s.fleet.DissolveGroup(r.Context(), r.PathValue("id")); err != nil {
		writeGroupFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
