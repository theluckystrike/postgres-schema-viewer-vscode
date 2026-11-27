'use strict';
// Pro tools for PostgreSQL Dump & Schema View:
//   1. auditSchema: Offline Markdown Postgres security, RLS & zero-downtime migration audit.
//   2. diffSchemas: Compare two SQL schema dumps in Markdown.
//   3. exportErdDoc: Non-destructive Mermaid ERD Markdown + CSV table/column dictionary export.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const {
  parsePgSchema,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildSchemaCsv,
  buildErdMarkdown,
} = require('./pgschema');

const SQL_RE = /^(schema\.sql|pg_dump\.sql|.*\.pg\.sql|.*\.psql|.*\.sql)$/i;

function uniquePath(targetPath) {
  if (!fs.existsSync(targetPath)) return targetPath;
  const dir = path.dirname(targetPath);
  const ext = path.extname(targetPath);
  const base = path.basename(targetPath, ext);
  for (let i = 1; i < 10000; i += 1) {
    const cand = path.join(dir, `${base}-${i}${ext}`);
    if (!fs.existsSync(cand)) return cand;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

async function resolveTargetUri(uri, provider, openLabel = 'Select PostgreSQL schema or dump file') {
  if (uri && uri.scheme) return uri;
  if (provider && provider.active && provider.active.uri) return provider.active.uri;
  const ed = vscode.window.activeTextEditor;
  if (ed && ed.document && SQL_RE.test(path.basename(ed.document.uri.fsPath || ed.document.uri.path))) {
    return ed.document.uri;
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel,
  });
  return picked && picked[0] ? picked[0] : null;
}

function listSqlFilesInDir(dirPath, maxDepth = 4) {
  const out = [];
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (e.isFile() && SQL_RE.test(e.name)) out.push(full);
      else if (e.isDirectory() && depth < maxDepth) walk(full, depth + 1);
    }
  }
  walk(dirPath, 0);
  return out.sort();
}

function createTools({ provider, pro, reach }) {
  async function auditSchema(uri, opts = {}) {
    if (!(await pro.allowed('auditSchema', opts))) return undefined;
    const target = await resolveTargetUri(uri, provider);
    if (!target) return undefined;

    const targetPath = target.fsPath;
    const isDir = target.scheme === 'file' && fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory();
    const files = isDir ? listSqlFilesInDir(targetPath) : [targetPath];
    if (!files.length) {
      vscode.window.showInformationMessage('No PostgreSQL SQL files were found in this folder.');
      return undefined;
    }

    const entries = [];
    for (const f of files) {
      const buf = f === targetPath && target.scheme !== 'file'
        ? Buffer.from(await vscode.workspace.fs.readFile(target))
        : fs.readFileSync(f);
      const label = isDir ? path.relative(targetPath, f) : path.basename(f);
      entries.push({ fileName: label, parsed: parsePgSchema(buf, label) });
    }
    const md = buildAuditMarkdown(entries);
    const doc = await vscode.workspace.openTextDocument({ content: md, language: 'markdown' });
    await vscode.window.showTextDocument(doc, { preview: false });
    await pro.produced('auditSchema');
    if (reach) reach.refresh();
    return { files: files.length, markdown: md };
  }

  async function diffSchemas(uri, opts = {}) {
    if (!(await pro.allowed('diffSchemas', opts))) return undefined;
    const left = await resolveTargetUri(uri, provider, 'Select baseline PostgreSQL schema dump');
    if (!left) return undefined;

    let right = opts.compareUri || null;
    if (!right) {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Select second PostgreSQL schema dump to compare',
      });
      right = picked && picked[0] ? picked[0] : null;
    }
    if (!right) return undefined;

    const leftBuf = Buffer.from(await vscode.workspace.fs.readFile(left));
    const rightBuf = Buffer.from(await vscode.workspace.fs.readFile(right));
    const leftName = path.basename(left.fsPath || left.path);
    const rightName = path.basename(right.fsPath || right.path);
    const md = buildDiffMarkdown(
      leftName,
      parsePgSchema(leftBuf, leftName),
      rightName,
      parsePgSchema(rightBuf, rightName),
    );
    const doc = await vscode.workspace.openTextDocument({ content: md, language: 'markdown' });
    await vscode.window.showTextDocument(doc, { preview: false });
    await pro.produced('diffSchemas');
    if (reach) reach.refresh();
    return { markdown: md };
  }

  async function exportErdDoc(uri, opts = {}) {
    if (!(await pro.allowed('exportErdDoc', opts))) return undefined;
    const target = await resolveTargetUri(uri, provider);
    if (!target) return undefined;

    const targetPath = target.fsPath;
    const bytes = await vscode.workspace.fs.readFile(target);
    const baseName = path.basename(targetPath);
    const parsed = parsePgSchema(Buffer.from(bytes), baseName);
    const stemRaw = baseName.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'schema';
    const defaultOut = uniquePath(path.join(path.dirname(targetPath), `${stemRaw}.columns.csv`));
    const saveUri = opts.outPath
      ? vscode.Uri.file(uniquePath(opts.outPath))
      : await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultOut),
        filters: { 'CSV Column Dictionary': ['csv'] },
        saveLabel: 'Save PostgreSQL column dictionary CSV and Mermaid ERD Markdown',
      });
    if (!saveUri) return undefined;

    const csvPath = uniquePath(saveUri.fsPath);
    const dir = path.dirname(csvPath);
    const stem = path.basename(csvPath, '.csv').replace(/\.columns$/i, '');
    const mdPath = uniquePath(path.join(dir, `${stem}.erd.md`));

    fs.writeFileSync(csvPath, buildSchemaCsv(parsed), 'utf8');
    fs.writeFileSync(mdPath, buildErdMarkdown(parsed, baseName), 'utf8');

    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(mdPath));
    await vscode.window.showTextDocument(doc, { preview: false });
    await pro.produced('exportErdDoc');
    if (reach) reach.refresh();
    return { files: [csvPath, mdPath], columns: parsed.stats.columnCount };
  }

  return { auditSchema, diffSchemas, exportErdDoc };
}

module.exports = { createTools, uniquePath, listSqlFilesInDir };
