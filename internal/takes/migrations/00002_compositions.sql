-- +goose Up
ALTER TABLE takes ADD COLUMN kind TEXT NOT NULL DEFAULT 'take';
CREATE INDEX takes_kind_idx ON takes (kind);

-- +goose Down
DROP INDEX takes_kind_idx;
ALTER TABLE takes DROP COLUMN kind;
