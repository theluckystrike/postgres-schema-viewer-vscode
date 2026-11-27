'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  parsePgSchema,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildSchemaCsv,
  buildErdMarkdown,
} = require('../src/pgschema');
const { PgViewModel } = require('../src/view');
const { editorHtml, csp } = require('../src/html');

test('parses pg_dump.sql and flags missing CONCURRENTLY, unguarded DROP/TRUNCATE, missing RLS, GRANT ALL TO PUBLIC and plaintext role password', () => {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'samples', 'pg_dump.sql'));
  const parsed = parsePgSchema(buf, 'pg_dump.sql');
  assert.equal(parsed.stats.tableCount, 2);
  assert.equal(parsed.stats.indexCount, 1);
  assert.equal(parsed.stats.viewCount, 1);
  assert.equal(parsed.stats.triggerCount, 1);
  assert.equal(parsed.stats.policyCount, 1);
  assert.equal(parsed.stats.fkCount, 1);
  assert.equal(parsed.foreignKeys[0].fromTable, 'public.invoices');
  assert.equal(parsed.foreignKeys[0].toTable, 'public.accounts');
  const rules = new Set(parsed.findings.map((f) => f.rule));
  assert.ok(rules.has('index-missing-concurrently'));
  assert.ok(rules.has('destructive-ddl-unguarded'));
  assert.ok(rules.has('missing-rls-public-table'));
  assert.ok(rules.has('grant-all-public'));
  assert.ok(rules.has('plaintext-role-password'));
});

test('parses clean-schema.pg.sql with RLS enabled and zero findings', () => {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'samples', 'clean-schema.pg.sql'));
  const parsed = parsePgSchema(buf, 'clean-schema.pg.sql');
  assert.equal(parsed.stats.tableCount, 2);
  assert.equal(parsed.stats.policyCount, 2);
  assert.equal(parsed.stats.rlsEnabledCount, 2);
  assert.equal(parsed.findings.length, 0);
});

test('PgViewModel filters by kind, findings and text', () => {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'samples', 'pg_dump.sql'));
  const parsed = parsePgSchema(buf, 'pg_dump.sql');
  const vm = new PgViewModel(parsed, 'pg_dump.sql', buf.length);
  assert.equal(vm.setFilter({ text: '', kind: 'table' }), 2);
  assert.equal(vm.setFilter({ text: '', kind: 'policy' }), 1);
  assert.ok(vm.setFilter({ text: '', kind: 'findings' }) >= 4);
  assert.equal(vm.setFilter({ text: 'open_invoices', kind: '' }), 1);
  const det = vm.detail(1);
  assert.ok(det && det.name);
});

test('Pro report builders produce audit Markdown, diff Markdown, CSV and Mermaid ERD Markdown', () => {
  const left = parsePgSchema(fs.readFileSync(path.join(__dirname, '..', 'samples', 'pg_dump.sql')), 'pg_dump.sql');
  const right = parsePgSchema(fs.readFileSync(path.join(__dirname, '..', 'samples', 'clean-schema.pg.sql')), 'clean-schema.pg.sql');
  const audit = buildAuditMarkdown([{ fileName: 'pg_dump.sql', parsed: left }]);
  assert.match(audit, /PostgreSQL Security, RLS & Migration Safety Audit/);
  assert.match(audit, /index-missing-concurrently/);
  const diff = buildDiffMarkdown('pg_dump.sql', left, 'clean-schema.pg.sql', right);
  assert.match(diff, /Schema Object Deltas/);
  assert.match(diff, /Column Deltas/);
  const csv = buildSchemaCsv(left);
  assert.match(csv, /^table,column,type,nullable,primary_key,default,constraints,references,line/);
  const md = buildErdMarkdown(left, 'pg_dump.sql');
  assert.match(md, /erDiagram/);
  assert.match(md, /public_accounts \|\|--o\{ public_invoices/);
});

test('editorHtml enforces strict CSP with nonce and no unsafe-inline', () => {
  const html = editorHtml({ cspSource: 'vscode-webview://test', script: 'v.js', styleUri: 'v.css', title: 'pg_dump.sql', nonce: 'pg123' });
  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'nonce-pg123'/);
  assert.doesNotMatch(csp('vscode-webview://test', 'pg123'), /unsafe-inline/);
});
