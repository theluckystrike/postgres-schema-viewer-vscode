# Changelog

## 0.1.0

- First release: `schema.sql`, `pg_dump.sql`, `*.pg.sql`, `*.psql` and `migrations/*.sql` PostgreSQL files in a read-only offline inspector, parsed locally in plain JavaScript with zero live Postgres server or cloud calls.
- `CREATE TABLE`, `INDEX`, `VIEW`, `TRIGGER` and `POLICY` (RLS) explorer, foreign-key relationship table, column type and constraint matrix, and static migration/security findings (missing `CONCURRENTLY`, unguarded `DROP TABLE`/`TRUNCATE`, missing RLS on public tables, `GRANT ALL TO PUBLIC`, plaintext passwords in `CREATE ROLE`).
- Zovo Pro tools with 1 free try each: Markdown Postgres security, RLS and zero-downtime migration audit, two-file SQL schema diff, and Mermaid ERD plus Markdown and CSV table/column dictionary export. Get Zovo Pro first shows what Pro includes and the tries left, in an editor tab.
