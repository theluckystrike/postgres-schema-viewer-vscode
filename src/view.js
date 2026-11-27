'use strict';
// View model for PostgreSQL Dump & Schema View: pagination and filtering by object kind, findings and text.

class PgViewModel {
  constructor(parsed, name, fileSize) {
    this.parsed = parsed;
    this.name = name;
    this.fileSize = fileSize;
    this.filter = { text: '', kind: '' };
    this.filtered = parsed.rows.slice();
  }

  summary() {
    const p = this.parsed;
    const s = p.stats;
    return {
      name: this.name,
      fileSize: this.fileSize,
      title: p.title,
      totalLines: p.totalLines,
      statementCount: p.statementCount,
      objectCount: s.objectCount,
      tableCount: s.tableCount,
      indexCount: s.indexCount,
      viewCount: s.viewCount,
      triggerCount: s.triggerCount,
      policyCount: s.policyCount,
      columnCount: s.columnCount,
      fkCount: s.fkCount,
      rlsEnabledCount: s.rlsEnabledCount,
      findingErrors: s.findingErrors,
      findingWarnings: s.findingWarnings,
      columns: p.columns,
      foreignKeys: p.foreignKeys,
      findings: p.findings,
    };
  }

  totalCount() {
    return this.parsed.rows.length;
  }

  count() {
    return this.filtered.length;
  }

  setFilter(f) {
    const text = f && typeof f.text === 'string' ? f.text.trim().toLowerCase() : '';
    const kind = f && typeof f.kind === 'string' ? f.kind.trim() : '';
    this.filter = { text, kind };
    this.filtered = this.parsed.rows.filter((r) => {
      if (kind === 'table' && r.kind !== 'table') return false;
      if (kind === 'index' && r.kind !== 'index') return false;
      if (kind === 'view' && r.kind !== 'view') return false;
      if (kind === 'trigger' && r.kind !== 'trigger') return false;
      if (kind === 'policy' && r.kind !== 'policy') return false;
      if (kind === 'findings' && !r.errorCount && !r.warningCount) return false;
      if (text) {
        const hay = `${r.name} ${r.kind} ${r.signature} ${r.badge} ${r.raw}`.toLowerCase();
        if (!hay.includes(text)) return false;
      }
      return true;
    });
    return this.filtered.length;
  }

  rows(from, limit) {
    const start = Math.max(0, Number(from) || 0);
    const n = Math.max(1, Math.min(500, Number(limit) || 100));
    return this.filtered.slice(start, start + n).map((r) => ({
      index: r.index,
      line: r.line,
      name: r.name,
      kind: r.kind,
      signature: r.signature,
      badge: r.badge,
      risk: r.risk,
      errorCount: r.errorCount,
      warningCount: r.warningCount,
    }));
  }

  detail(index) {
    const r = this.parsed.rows.find((x) => x.index === index) || this.parsed.rows[0] || null;
    if (!r) return null;
    return {
      index: r.index,
      line: r.line,
      name: r.name,
      kind: r.kind,
      badge: r.badge,
      risk: r.risk,
      raw: r.raw,
      findings: r.findings,
      attrs: r.attrs,
    };
  }
}

module.exports = { PgViewModel };
