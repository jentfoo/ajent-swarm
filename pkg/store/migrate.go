package store

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"slices"
	"strconv"
	"strings"
	"time"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// migration is one versioned step of the schema.
type migration struct {
	version int
	name    string
	sql     string
}

// readMigrations loads the embedded SQL files, ordered by version.
func readMigrations() []migration {
	entries, err := fs.ReadDir(migrationsFS, "migrations")
	if err != nil {
		panic("store: embedded migrations missing: " + err.Error())
	}
	out := make([]migration, 0, len(entries))
	for _, e := range entries {
		m, err := parseMigration(e.Name())
		if err != nil {
			panic("store: " + err.Error())
		}
		out = append(out, m)
	}
	slices.SortFunc(out, func(a, b migration) int { return a.version - b.version })
	return out
}

// parseMigration reads one numbered SQL file, e.g. 0001_init.sql.
func parseMigration(name string) (migration, error) {
	versionStr, rest, ok := strings.Cut(strings.TrimSuffix(name, ".sql"), "_")
	if !ok {
		return migration{}, fmt.Errorf("migration %s: missing version prefix", name)
	}
	version, err := strconv.Atoi(versionStr)
	if err != nil {
		return migration{}, fmt.Errorf("migration %s: bad version %q", name, versionStr)
	}
	body, err := migrationsFS.ReadFile("migrations/" + name)
	if err != nil {
		return migration{}, fmt.Errorf("migration %s: %w", name, err)
	}
	return migration{version: version, name: rest, sql: string(body)}, nil
}

// migrate creates the bookkeeping table and applies every pending migration,
// each in its own transaction.
func (s *Store) migrate() error {
	ctx := context.Background()
	const createBookkeeping = `CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL)`
	if _, err := s.db.ExecContext(ctx, createBookkeeping); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	rows, err := s.db.QueryContext(ctx, `SELECT version FROM schema_migrations`)
	if err != nil {
		return fmt.Errorf("read applied migrations: %w", err)
	}
	defer func() { _ = rows.Close() }()

	applied := make(map[int]struct{})
	for rows.Next() {
		var version int
		if err = rows.Scan(&version); err != nil {
			return fmt.Errorf("scan schema_migrations: %w", err)
		}
		applied[version] = struct{}{}
	}
	if err = rows.Err(); err != nil {
		return fmt.Errorf("read applied migrations: %w", err)
	}

	for _, m := range readMigrations() {
		if _, ok := applied[m.version]; ok {
			continue
		}
		if err = s.applyMigration(ctx, m); err != nil {
			return err
		}
	}
	// the chains columns joined already-applied migrations during pre-release, so
	// the numbered files cannot add them to those databases
	return s.repairChains(ctx)
}

// repairChains adds the chains table's evolved columns when a pre-release
// database recorded their migrations before the columns existed. Idempotent:
// a fresh database already carries every one and nothing changes.
func (s *Store) repairChains(ctx context.Context) error {
	cols, err := s.tableColumns(ctx, "chains")
	if err != nil {
		return err
	}
	if len(cols) == 0 {
		return nil // no chains table, migrations own its creation
	}
	for _, col := range []struct{ name, decl string }{
		{"command", `TEXT NOT NULL DEFAULT ''`},
		{"stop_parent", `INTEGER NOT NULL DEFAULT 0`},
		{"mark", `TEXT NOT NULL DEFAULT ''`},
		{"final_at", `INTEGER NOT NULL DEFAULT 0`},
	} {
		if _, ok := cols[col.name]; ok {
			continue
		}
		if _, err := s.db.ExecContext(ctx,
			`ALTER TABLE chains ADD COLUMN `+col.name+` `+col.decl); err != nil {
			return fmt.Errorf("repair chains %s: %w", col.name, err)
		}
	}
	return nil
}

// tableColumns names one table's columns, empty when the table is absent.
func (s *Store) tableColumns(ctx context.Context, table string) (map[string]struct{}, error) {
	rows, err := s.db.QueryContext(ctx, `PRAGMA table_info(`+table+`)`)
	if err != nil {
		return nil, fmt.Errorf("read %s columns: %w", table, err)
	}
	defer func() { _ = rows.Close() }()

	cols := make(map[string]struct{})
	for rows.Next() {
		var cid, notnull, pk int
		var name, typ string
		var dflt sql.NullString
		if err = rows.Scan(&cid, &name, &typ, &notnull, &dflt, &pk); err != nil {
			return nil, fmt.Errorf("scan %s columns: %w", table, err)
		}
		cols[name] = struct{}{}
	}
	return cols, rows.Err()
}

// applyMigration runs one migration and records its version atomically.
func (s *Store) applyMigration(ctx context.Context, m migration) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("migration %04d_%s: %w", m.version, m.name, err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err = tx.ExecContext(ctx, m.sql); err != nil {
		return fmt.Errorf("migration %04d_%s: %w", m.version, m.name, err)
	}
	_, err = tx.ExecContext(ctx,
		`INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`,
		m.version, time.Now().Unix())
	if err != nil {
		return fmt.Errorf("migration %04d_%s: record version: %w", m.version, m.name, err)
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("migration %04d_%s: commit: %w", m.version, m.name, err)
	}
	return nil
}
