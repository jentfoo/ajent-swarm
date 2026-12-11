package api

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jentfoo/ajent-swarm/pkg/fleet"
	fleettest "github.com/jentfoo/ajent-swarm/pkg/fleet/fleettest"
)

func TestGroupEndpoints(t *testing.T) {
	parent := "01PARENTSESSION00000A"
	child := "01CHILDSESSION00000B"
	other := "01THIRDSESSION000000C"
	sessionGroup := "/api/sessions/" + parent + "/group"

	t.Run("post_creates_and_folds_the_group", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})

		code, g := post[fleet.Group](h, sessionGroup, map[string]any{"otherId": child})
		require.Equal(t, http.StatusOK, code)
		assert.NotEmpty(t, g.ID)
		assert.Empty(t, g.Name) // auto groups start unnamed
		assert.Positive(t, g.Color)
		assert.LessOrEqual(t, g.Color, 8)
		assert.ElementsMatch(t, []string{parent, child}, g.Members)

		// the facts fold onto the listing and digest rows
		code, rows := get[[]fleet.Status](h, "/api/sessions")
		require.Equal(t, http.StatusOK, code)
		for _, row := range rows {
			if row.SessionID != parent && row.SessionID != child {
				continue
			}
			assert.Equal(t, g.ID, row.GroupID)
			assert.Equal(t, g.Color, row.GroupColor)
		}

		code, digest := get[[]fleet.Attention](h, "/api/attention")
		require.Equal(t, http.StatusOK, code)
		for _, row := range digest {
			if row.SessionID != parent && row.SessionID != child {
				continue
			}
			assert.Equal(t, g.ID, row.GroupID)
			assert.Equal(t, g.Color, row.GroupColor)
		}
	})

	t.Run("second_post_joins", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})
		h.addSession(other, fleettest.Options{})

		code, first := post[fleet.Group](h, sessionGroup, map[string]any{"otherId": child})
		require.Equal(t, http.StatusOK, code)

		// an ungrouped anchor joins the grouped side
		code, g := post[fleet.Group](h, "/api/sessions/"+other+"/group",
			map[string]any{"otherId": parent})
		require.Equal(t, http.StatusOK, code)
		assert.Equal(t, first.ID, g.ID)
		assert.ElementsMatch(t, []string{parent, child, other}, g.Members)
	})

	t.Run("post_groups_over_a_selection", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})
		h.addSession(other, fleettest.Options{})
		first := requireGroup(t, h, parent, child)

		// the batch carries a duplicate, which names one session
		code, g := post[fleet.Group](h, "/api/groups", map[string]any{
			"members": []string{parent, other, child, parent},
		})
		require.Equal(t, http.StatusOK, code)
		assert.NotEqual(t, first.ID, g.ID)
		assert.ElementsMatch(t, []string{parent, child, other}, g.Members)

		// the facts fold onto the listing rows
		code, rows := get[[]fleet.Status](h, "/api/sessions")
		require.Equal(t, http.StatusOK, code)
		for _, row := range rows {
			if row.SessionID == parent || row.SessionID == child || row.SessionID == other {
				assert.Equal(t, g.ID, row.GroupID)
			}
		}
	})

	t.Run("post_groups_refuses_bad_batches", func(t *testing.T) {
		h := newSessionAPI(t)
		p := h.addSession(parent, fleettest.Options{})
		c := h.addSession(child, fleettest.Options{})

		code, body := post[errorBody](h, "/api/groups", map[string]any{"members": []string{parent}})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)

		code, body = post[errorBody](h, "/api/groups", map[string]any{
			"members": []string{parent, "01MISSING000000000"},
		})
		requireCoded(h, http.StatusNotFound, codeSessionNotFound, code, body)

		// ended rows stay listed, but a batch with no live member could only
		// form a group the prune dissolves at once
		p.Exit("done")
		c.Exit("done")
		awaitSessionState(h, parent, fleet.ChildExited)
		awaitSessionState(h, child, fleet.ChildExited)
		code, body = post[errorBody](h, "/api/groups", map[string]any{
			"members": []string{parent, child},
		})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)
		assert.Contains(t, body.Message, "every session has ended")
	})

	t.Run("patch_renames_and_recolors", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})
		g := requireGroup(t, h, parent, child)

		code, updated := patch[fleet.Group](h, "/api/groups/"+g.ID,
			map[string]any{"name": "renamed", "color": 4})
		require.Equal(t, http.StatusOK, code)
		assert.Equal(t, g.ID, updated.ID)
		assert.Equal(t, "renamed", updated.Name)
		assert.Equal(t, 4, updated.Color)

		code, cleared := patch[fleet.Group](h, "/api/groups/"+g.ID, map[string]any{"name": ""})
		require.Equal(t, http.StatusOK, code)
		assert.Empty(t, cleared.Name) // an empty name clears
	})
	t.Run("patch_refuses_out_of_range_and_empty", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})
		g := requireGroup(t, h, parent, child)

		code, body := patch[errorBody](h, "/api/groups/"+g.ID, map[string]any{"color": 9})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)

		// a refused color leaves the name riding the same patch alone
		code, body = patch[errorBody](h, "/api/groups/"+g.ID, map[string]any{"name": "x", "color": 9})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)
		code, rows := get[[]fleet.Status](h, "/api/sessions")
		require.Equal(t, http.StatusOK, code)
		for _, row := range rows {
			if row.SessionID == parent {
				assert.Empty(t, row.GroupName)
			}
		}

		code, body = patch[errorBody](h, "/api/groups/"+g.ID, map[string]any{})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)
	})

	t.Run("patch_unknown_group_404s", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})

		code, body := patch[errorBody](h, "/api/groups/grp_missing", map[string]any{"name": "x"})
		requireCoded(h, http.StatusNotFound, codeGroupNotFound, code, body)
	})

	t.Run("delete_membership_and_group", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})
		h.addSession(other, fleettest.Options{})
		g := requireGroup(t, h, parent, child)

		// removing one member leaves the group alive, so no pause answers
		code, reply := drop[groupPauseReply](h, "/api/sessions/"+child+"/group")
		require.Equal(t, http.StatusOK, code)
		assert.Empty(t, reply.PausedWorkspace)
		code, rows := get[[]fleet.Status](h, "/api/sessions")
		require.Equal(t, http.StatusOK, code)
		for _, row := range rows {
			if row.SessionID == child {
				assert.NotEqual(t, g.ID, row.GroupID) // membership cleared
			}
		}

		// a dissolve answers the workspace whose auto-grouping it paused
		code, reply = drop[groupPauseReply](h, "/api/groups/"+g.ID)
		require.Equal(t, http.StatusOK, code)
		assert.Equal(t, "/repo", reply.PausedWorkspace) // both members run in /repo

		// the dissolve folded off the parent's row at once
		code, rows = get[[]fleet.Status](h, "/api/sessions")
		require.Equal(t, http.StatusOK, code)
		for _, row := range rows {
			if row.SessionID == parent {
				assert.NotEqual(t, g.ID, row.GroupID)
			}
		}
	})

	t.Run("delete_is_idempotent_and_unknown_groups_404", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})

		code, reply := drop[groupPauseReply](h, "/api/sessions/"+parent+"/group")
		require.Equal(t, http.StatusOK, code)
		assert.Empty(t, reply.PausedWorkspace)

		code, body := drop[errorBody](h, "/api/groups/grp_missing")
		requireCoded(h, http.StatusNotFound, codeGroupNotFound, code, body)
	})

	t.Run("undo_dissolve_skips_the_pause", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})
		g := requireGroup(t, h, parent, child)

		// the toast's undo sends pause=0: it reverts the grouping without
		// opting the directory out. Both opt-out spellings read the same.
		code, reply := drop[groupPauseReply](h, "/api/groups/"+g.ID+"?pause=0")
		require.Equal(t, http.StatusOK, code)
		assert.Empty(t, reply.PausedWorkspace)

		g = requireGroup(t, h, parent, child)
		code, reply = drop[groupPauseReply](h, "/api/groups/"+g.ID+"?pause=false")
		require.Equal(t, http.StatusOK, code)
		assert.Empty(t, reply.PausedWorkspace)
	})

	t.Run("resume_groups_the_paused_directory", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})
		g := requireGroup(t, h, parent, child)

		// a plain dissolve pauses /repo, so the next launch there stands down
		code, _ := drop[groupPauseReply](h, "/api/groups/"+g.ID)
		require.Equal(t, http.StatusOK, code)

		// resuming from the paused toast clears it and groups the session now
		code, body := post[autoGroupResumeReply](h, "/api/settings/auto-group/resume", map[string]string{
			"workspace": "/repo",
			"sessionId": child,
		})
		require.Equal(t, http.StatusOK, code)
		require.NotNil(t, body.Group)
		assert.Equal(t, "created", body.Group.Action)
		assert.Equal(t, 2, body.Group.Members)
	})

	t.Run("resume_needs_a_workspace", func(t *testing.T) {
		h := newSessionAPI(t)

		code, body := post[errorBody](h, "/api/settings/auto-group/resume", map[string]string{})
		requireCoded(h, http.StatusBadRequest, codeInvalidRequest, code, body)
	})

	t.Run("post_groups_a_drag_selection_into_the_anchors_group", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})
		h.addSession(other, fleettest.Options{})
		fourth := h.addSession("01FOURTHSESSION00000D", fleettest.Options{})
		first := requireGroup(t, h, parent, child)
		requireGroup(t, h, other, fourth.SessionID())

		// one write moves every named session into the anchor's group; the
		// batch carries a duplicate, which names one session
		code, g := post[fleet.Group](h, sessionGroup, map[string]any{
			"others": []string{other, fourth.SessionID(), other},
		})
		require.Equal(t, http.StatusOK, code)
		assert.Equal(t, first.ID, g.ID) // the anchor's group survives with its facts
		assert.ElementsMatch(t,
			[]string{parent, child, other, fourth.SessionID()}, g.Members)

		// the emptied former groups folded off every row at once
		code, rows := get[[]fleet.Status](h, "/api/sessions")
		require.Equal(t, http.StatusOK, code)
		for _, row := range rows {
			switch row.SessionID {
			case parent, child, other, fourth.SessionID():
				assert.Equal(t, first.ID, row.GroupID)
			}
		}

		// a selection naming the anchor refuses instead of guessing
		code, body := post[errorBody](h, sessionGroup, map[string]any{
			"others": []string{child, parent},
		})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)

		// one unknown member refuses the whole batch before any move lands
		code, body = post[errorBody](h, sessionGroup, map[string]any{
			"others": []string{"01MISSING000000000"},
		})
		requireCoded(h, http.StatusNotFound, codeSessionNotFound, code, body)

		// both forms together refuse rather than guess the batch
		code, body = post[errorBody](h, sessionGroup, map[string]any{
			"otherId": child, "others": []string{other},
		})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)
	})

	t.Run("post_refuses_unknown_sessions_and_itself", func(t *testing.T) {
		h := newSessionAPI(t)
		p := h.addSession(parent, fleettest.Options{})

		code, body := post[errorBody](h, sessionGroup, map[string]any{"otherId": "01MISSING000000000"})
		requireCoded(h, http.StatusNotFound, codeSessionNotFound, code, body)

		code, body = post[errorBody](h, sessionGroup, map[string]any{"otherId": parent})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)

		// the listing keeps ended rows, but two of them could only form a
		// group the prune dissolves at once, so the write refuses up front
		c := h.addSession(child, fleettest.Options{})
		p.Exit("done")
		c.Exit("done")
		awaitSessionState(h, parent, fleet.ChildExited)
		awaitSessionState(h, child, fleet.ChildExited)
		code, body = post[errorBody](h, sessionGroup, map[string]any{"otherId": child})
		requireCoded(h, http.StatusBadRequest, codeGroupInvalid, code, body)
		assert.Contains(t, body.Message, "every session has ended")
	})

	t.Run("strict_json_refuses_unknown_fields_and_empty_bodies", func(t *testing.T) {
		h := newSessionAPI(t)
		h.addSession(parent, fleettest.Options{})
		h.addSession(child, fleettest.Options{})

		code, body := post[errorBody](h, sessionGroup, map[string]any{"otherId": child, "bogus": 1})
		require.Equal(t, http.StatusBadRequest, code)
		assert.Equal(t, codeInvalidRequest, body.Error)

		code, _ = callJSON[errorBody](t, h.client, h.server.URL, http.MethodPost, sessionGroup, nil)
		require.Equal(t, http.StatusBadRequest, code)

		code, _ = patch[errorBody](h, "/api/groups/grp_x", map[string]any{"bogus": 1})
		require.Equal(t, http.StatusBadRequest, code)
	})

	t.Run("wrong_methods_answer_the_allow_set", func(t *testing.T) {
		h := newSessionAPI(t)
		// Allow keys on the registered pattern, a concrete id under a wrong
		// method falls through to the JSON 404 like every wildcard route
		for _, tc := range []struct{ path, want string }{
			{"/api/sessions/{id}/group", "POST, DELETE"},
			{"/api/groups", "POST"},
			{"/api/groups/{id}", "PATCH, DELETE"},
		} {
			resp := call(t, h.client, h.server.URL, http.MethodPut, tc.path, nil)
			assert.Equal(t, http.StatusMethodNotAllowed, resp.StatusCode)
			assert.Equal(t, tc.want, resp.Header.Get("Allow"))
		}
	})
}

// requireGroup groups two sessions through the API and returns the record.
func requireGroup(t *testing.T, h *sessionHarness, anchor, other string) fleet.Group {
	t.Helper()
	code, g := post[fleet.Group](h, "/api/sessions/"+anchor+"/group",
		map[string]any{"otherId": other})
	require.Equal(t, http.StatusOK, code)
	return g
}
