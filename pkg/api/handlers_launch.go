package api

import (
	"errors"
	"net/http"

	"github.com/jentfoo/ajent-swarm/pkg/fleet"
	"github.com/jentfoo/ajent/pkg/ctl"
	"github.com/jentfoo/ajent/pkg/session"
)

// handleLaunch spawns one headless ajent session as a child of the service
// and answers once its control socket appeared. A child still starting at the
// launch window's end answers 202 with the process facts and pending set: it
// keeps running and binds its session id once it serves.
func (s *apiServer) handleLaunch(w http.ResponseWriter, r *http.Request) {
	var req fleet.LaunchRequest
	if !readRequest(w, r, &req) {
		return
	}
	res, err := s.fleet.Launch(r.Context(), req)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, res)
	case errors.Is(err, fleet.ErrLaunchPending):
		// still starting: not a failure, the pending result carries the facts a
		// client follows the child by
		writeJSON(w, http.StatusAccepted, res)
	case errors.Is(err, fleet.ErrInvalidLaunch):
		writeError(w, http.StatusBadRequest, codeInvalidRequest, err.Error())
	case errors.Is(err, fleet.ErrUnknownSaved):
		// unknown saved: never recorded, or dropped by ajent at exit
		writeError(w, http.StatusNotFound, codeSessionNotFound, err.Error())
	case errors.Is(err, fleet.ErrAmbiguousSaved):
		// ambiguous saved: the target reaches several transcripts
		writeError(w, http.StatusBadRequest, codeInvalidRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "launch_failed", err.Error())
	}
}

// stopRequest carries the optional instance selector: a pid above zero stops
// that one twin, an absent one stops every live instance of the session.
type stopRequest struct {
	PID int `json:"pid,omitempty"`
}

// handleStop ends a session through the stop path: /exit first, then signals
// for children swarm spawned. A pid in the body narrows the stop to one
// explicit instance, the twin that pid names, so a twin card never takes
// another twin's exit; without one every live instance of the session goes
// down and success waits for all of them.
func (s *apiServer) handleStop(w http.ResponseWriter, r *http.Request) {
	var req stopRequest
	if !readOptionalRequest(w, r, &req) {
		return
	}
	id := r.PathValue("id")
	var err error
	if req.PID > 0 {
		err = s.fleet.StopInstance(r.Context(), id, req.PID)
	} else {
		err = s.fleet.StopSession(r.Context(), id)
	}
	if err == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var ce *ctl.Error
	if errors.Is(err, fleet.ErrUnknownSession) || errors.As(err, &ce) {
		// mapped failures keep their codes, anything else names the stop itself
		writeCommandFailure(w, err)
		return
	}
	writeError(w, http.StatusInternalServerError, "stop_failed", err.Error())
}

// handleSavedSessions serves the resume picker listing: every saved session
// under the ajent home, most recently used first.
func (s *apiServer) handleSavedSessions(w http.ResponseWriter, _ *http.Request) {
	rows, err := s.fleet.SavedSessions()
	if err != nil {
		writeError(w, http.StatusInternalServerError, codeInternalError, "reading saved sessions failed")
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

// handleSavedEntries pages one recorded transcript for offline browsing,
// branching by the tip resume would continue from.
func (s *apiServer) handleSavedEntries(w http.ResponseWriter, r *http.Request) {
	limit, ok := parseLimit(w, r)
	if !ok {
		return
	}
	page, err := s.fleet.SavedEntries(r.PathValue("id"), r.URL.Query().Get("before"), limit)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, page)
	case errors.Is(err, fleet.ErrUnknownSaved):
		writeError(w, http.StatusNotFound, codeSessionNotFound, "")
	case errors.Is(err, fleet.ErrAmbiguousSaved):
		writeError(w, http.StatusBadRequest, codeInvalidRequest, err.Error())
	case errors.Is(err, session.ErrNewerFormat):
		writeError(w, http.StatusConflict, "unsupported_format", err.Error())
	default:
		writeError(w, http.StatusInternalServerError, codeInternalError, "reading transcript failed")
	}
}
