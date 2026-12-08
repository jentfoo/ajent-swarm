package fleet

import "encoding/json"

// OnNotice registers one broadcast sink for frames no single session's stream
// carries, today the automatic directory grouping an adopted external opens
// or joins. The sink must never block: a slow browser drops its own notices,
// mirroring the stream's fail-open rule. The returned cancel unregisters.
func (m *Manager) OnNotice(deliver func([]byte)) (cancel func()) {
	if deliver == nil {
		return func() {}
	}

	m.noticeMu.Lock()
	defer m.noticeMu.Unlock()
	m.noticeNext++
	id := m.noticeNext
	m.noticeSinks[id] = deliver
	return func() {
		m.noticeMu.Lock()
		defer m.noticeMu.Unlock()
		delete(m.noticeSinks, id)
	}
}

// publishGroupNotice fans one automatic grouping outcome out to every open
// browser stream, so an adopted external announces the change no launch
// response carried. best effort: a full sink drops its own copy.
func (m *Manager) publishGroupNotice(sessionID, workspace string, group *LaunchGroup) {
	if group == nil {
		return
	}
	frame, err := json.Marshal(NoticeFrame{
		Type:      FrameNotice,
		Kind:      "group",
		SessionID: sessionID,
		Workspace: workspace,
		Group:     group,
	})
	if err != nil {
		m.log.Warn("encoding group notice failed", "err", err)
		return
	}

	m.noticeMu.Lock()
	defer m.noticeMu.Unlock()
	for _, deliver := range m.noticeSinks {
		deliver(frame)
	}
}
