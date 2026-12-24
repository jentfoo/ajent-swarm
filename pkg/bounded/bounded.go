// Package bounded captures the head of a stream whose total size must never
// drive memory, for command output a prompt or a history line clips anyway.
package bounded

// Buffer keeps the first max bytes written and drops the rest. Write reports
// all of p consumed: exec pipes command output through here, and a write
// error would surface as a bogus command failure instead of its exit code.
type Buffer struct {
	buf []byte
	max int
}

// NewBuffer returns a Buffer capturing at most max bytes.
func NewBuffer(max int) *Buffer {
	return &Buffer{max: max}
}

// Write stores the head of p, reporting all of it consumed.
func (b *Buffer) Write(p []byte) (int, error) {
	if room := b.max - len(b.buf); room > 0 {
		if room > len(p) {
			room = len(p)
		}
		b.buf = append(b.buf, p[:room]...)
	}
	return len(p), nil
}

// String returns everything captured so far.
func (b *Buffer) String() string {
	return string(b.buf)
}
