package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// maxSettingRunes bounds one stored setting value. Scalar keys like the
// titling model sit far below it, the paused-workspace key stores a JSON
// array of paths and needs the headroom.
const maxSettingRunes = 64 << 10

// ErrSettingTooLong reports a setting write past the value bound.
var ErrSettingTooLong = errors.New("setting value too long")

// SetSetting writes one swarm-level setting, upserting by key. An empty value
// clears the row. A value past the bound is rejected, never clipped, since
// clipping can turn a structured value into shorter valid-looking garbage.
func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	if strings.TrimSpace(key) == "" {
		return errors.New("setting key must not be empty")
	}
	value = strings.TrimSpace(value)
	if n := utf8.RuneCountInString(value); n > maxSettingRunes {
		return fmt.Errorf("%w: %d runes, bound %d", ErrSettingTooLong, n, maxSettingRunes)
	}
	if value == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM app_settings WHERE key = ?`, key)
		if err != nil {
			return fmt.Errorf("delete setting: %w", err)
		}
		return nil
	}

	const q = `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
	if _, err := s.db.ExecContext(ctx, q, key, value, time.Now().Unix()); err != nil {
		return fmt.Errorf("upsert setting: %w", err)
	}
	return nil
}

// Setting reads one swarm-level setting. A missing key reads back as the
// empty string, never an error.
func (s *Store) Setting(ctx context.Context, key string) (string, error) {
	if strings.TrimSpace(key) == "" {
		return "", errors.New("setting key must not be empty")
	}
	var value string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM app_settings WHERE key = ?`, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("read setting: %w", err)
	}
	return value, nil
}
