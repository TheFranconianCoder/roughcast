-- +goose Up
CREATE TABLE takes (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    status      TEXT NOT NULL,
    source      TEXT NOT NULL DEFAULT '',
    mime        TEXT NOT NULL DEFAULT 'video/webm',
    width       INTEGER NOT NULL DEFAULT 0,
    height      INTEGER NOT NULL DEFAULT 0,
    fps         INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    size_bytes  INTEGER NOT NULL DEFAULT 0,
    has_poster  INTEGER NOT NULL DEFAULT 0,
    project_json TEXT NOT NULL
);

CREATE INDEX takes_created_at_idx ON takes (created_at DESC);

-- +goose Down
DROP TABLE takes;
