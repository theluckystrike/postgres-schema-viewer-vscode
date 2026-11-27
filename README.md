# PostgreSQL Dump & Schema View for VS Code

Inspect `schema.sql`, `pg_dump.sql`, `*.pg.sql`, `*.psql` and `migrations/*.sql` PostgreSQL files in VS Code without connecting to a live database server or running `psql`. Production schema dumps and migration scripts can hide blocking `CREATE INDEX` statements without `CONCURRENTLY`, unguarded `DROP TABLE` or `TRUNCATE` commands, public tables missing Row Level Security (RLS), `GRANT ALL TO PUBLIC` permissions and plaintext passwords in `CREATE ROLE`. This extension parses PostgreSQL DDL locally in plain JavaScript with zero database connection or cloud calls.

![PostgreSQL Dump & Schema View showing CREATE TABLE, INDEX, VIEW, TRIGGER, RLS POLICY explorer, foreign keys and static migration findings](images/screenshot.png)

## What it opens

- `schema.sql` and `pg_dump.sql`.
- Any `*.pg.sql`, `*.psql` and `migrations/*.sql` file.
- Any open PostgreSQL file via the Command Palette or Explorer context menu (Open in PostgreSQL Dump & Schema View).
- Nothing to install, no live Postgres server required, no network or cloud calls.

## The free part

- Schema object explorer: lists every `CREATE TABLE`, `CREATE INDEX`, `CREATE VIEW`, `CREATE TRIGGER`, `CREATE POLICY` (RLS), `CREATE ROLE` and `GRANT` statement with line numbers, object schema and risk badges.
- Column type and constraint matrix: flattens every table column with its SQL type, `NOT NULL`, `PRIMARY KEY`, `UNIQUE`, `DEFAULT` and `REFERENCES` constraints.
- Foreign-key relationship table: maps every inline and `ALTER TABLE` foreign key (`source.column -> target.column`) with `ON DELETE` and `ON UPDATE` actions.
- Static migration and security findings: flags `CREATE INDEX` missing `CONCURRENTLY`, unguarded `DROP TABLE` or `TRUNCATE`, public tables missing `ENABLE ROW LEVEL SECURITY`, `GRANT ALL TO PUBLIC` and plaintext passwords in `CREATE ROLE`.

## The Pro tools, with 1 free try

Pro adds the security audit, schema diff and Mermaid ERD export steps: generate a Markdown PostgreSQL security, RLS and zero-downtime migration audit for one file or a folder, compare two SQL schema dumps in Markdown for table, column, index, RLS policy and foreign-key deltas, or export a Mermaid ERD plus Markdown and CSV table and column dictionary locally. Your first try of each Pro tool is free. Zovo Pro is USD 19 once, and the team licence is USD 59.

## Why not plain text

Reading a 2,000-line `pg_dump.sql` or migration script in plain text makes it easy to miss an index that locks writes in production, a public table without RLS enabled, or a `GRANT ALL TO PUBLIC` line buried near the bottom. A local inspector puts the schema object explorer, column matrix, foreign-key table and static findings on one screen.

## More tools by Zovo

See full docs and install options at [vscode.zovo.one/extensions/zovo-postgres-schema-viewer/](https://vscode.zovo.one/extensions/zovo-postgres-schema-viewer/), browse all Zovo VS Code extensions at [vscode.zovo.one](https://vscode.zovo.one/), or explore [Zovo Pro](https://vscode.zovo.one/pro/).
