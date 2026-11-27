'use strict';
// Offline PostgreSQL DDL / pg_dump parser and static migration & security analyzer.
// Pure JavaScript, zero live Postgres server, CLI or cloud calls.

function cleanIdent(s) {
  return String(s || '').trim().replace(/^"+|"+$/g, '').replace(/"/g, '');
}

function splitSchemaName(raw) {
  const cleaned = String(raw || '').trim().replace(/;$/, '');
  const parts = cleaned.split('.');
  if (parts.length >= 2) {
    return { schema: cleanIdent(parts[0]), name: cleanIdent(parts.slice(1).join('.')), full: `${cleanIdent(parts[0])}.${cleanIdent(parts.slice(1).join('.'))}` };
  }
  const n = cleanIdent(cleaned);
  return { schema: 'public', name: n, full: `public.${n}` };
}

function splitStatements(text) {
  const stmts = [];
  let cur = '';
  let startLine = 1;
  let line = 1;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = null;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1] || '';

    if (ch === '\n') {
      line += 1;
      inLineComment = false;
    }

    if (inLineComment) { cur += ch; continue; }
    if (inBlockComment) {
      cur += ch;
      if (ch === '*' && next === '/') { cur += next; i += 1; inBlockComment = false; }
      continue;
    }

    if (dollarTag) {
      if (text.startsWith(dollarTag, i)) {
        cur += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
      } else {
        cur += ch;
      }
      continue;
    }

    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') { inLineComment = true; cur += ch; continue; }
      if (ch === '/' && next === '*') { inBlockComment = true; cur += ch; continue; }
      if (ch === '$') {
        const m = text.slice(i).match(/^\$([A-Za-z0-9_]*)\$/);
        if (m) {
          dollarTag = m[0];
          cur += dollarTag;
          i += dollarTag.length - 1;
          continue;
        }
      }
    }

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }

    if (ch === ';' && !inSingle && !inDouble) {
      const trimmed = cur.trim();
      if (trimmed) stmts.push({ line: startLine, sql: `${trimmed};` });
      cur = '';
      startLine = line;
      continue;
    }

    if (!cur.trim() && !/\s/.test(ch)) startLine = line;
    cur += ch;
  }
  if (cur.trim()) stmts.push({ line: startLine, sql: cur.trim() });
  return stmts;
}

function stripLeadingComments(sql) {
  let s = sql.trim();
  while (s.startsWith('--') || s.startsWith('/*')) {
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      s = nl === -1 ? '' : s.slice(nl + 1).trim();
    } else {
      const end = s.indexOf('*/');
      s = end === -1 ? '' : s.slice(end + 2).trim();
    }
  }
  return s;
}

function splitTopLevelCommas(body) {
  const parts = [];
  let cur = '';
  let depth = 0;
  let inSingle = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "'" && body[i - 1] !== '\\') inSingle = !inSingle;
    if (!inSingle) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        if (cur.trim()) parts.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parsePgSchema(input, fileName = 'schema.sql') {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input || '');
  const clean = text.replace(/^\uFEFF/, '');
  const totalLines = clean.split(/\r?\n/).length;
  const stmts = splitStatements(clean);

  const rows = [];
  const columns = [];
  const foreignKeys = [];
  const findings = [];
  const tables = new Map();
  const rlsEnabledTables = new Set();
  const policyTables = new Set();

  let tableCount = 0;
  let indexCount = 0;
  let viewCount = 0;
  let triggerCount = 0;
  let policyCount = 0;
  let roleCount = 0;

  for (const st of stmts) {
    const sql = stripLeadingComments(st.sql);
    if (!sql) continue;
    const oneLine = sql.replace(/\s+/g, ' ').trim();

    // 1. CREATE TABLE
    const tblMatch = sql.match(/^CREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."]+)\s*\(([\s\S]*)\)/i);
    if (tblMatch) {
      tableCount += 1;
      const ident = splitSchemaName(tblMatch[1]);
      const body = tblMatch[2];
      const defs = splitTopLevelCommas(body);
      const rowIndex = rows.length + 1;
      const tblCols = [];
      const tablePks = new Set();

      for (const rawDef of defs) {
        const def = stripLeadingComments(rawDef);
        if (!def) continue;
        // Table-level PRIMARY KEY
        const pkM = def.match(/^(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/i);
        if (pkM) {
          pkM[1].split(',').map((c) => cleanIdent(c)).forEach((c) => tablePks.add(c));
          continue;
        }
        // Table-level FOREIGN KEY
        const fkM = def.match(/^(?:CONSTRAINT\s+(\S+)\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s+REFERENCES\s+([A-Za-z0-9_."]+)\s*(?:\(([^)]+)\))?(.*)$/i);
        if (fkM) {
          const toIdent = splitSchemaName(fkM[3]);
          const tail = fkM[5] || '';
          const onDel = (tail.match(/ON\s+DELETE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i) || [])[1] || 'NO ACTION';
          const onUpd = (tail.match(/ON\s+UPDATE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i) || [])[1] || 'NO ACTION';
          foreignKeys.push({
            line: st.line,
            rowIndex,
            constraint: cleanIdent(fkM[1] || `${ident.name}_fk`),
            fromTable: ident.full,
            fromColumn: cleanIdent(fkM[2]),
            toTable: toIdent.full,
            toColumn: cleanIdent(fkM[4] || 'id'),
            onDelete: onDel.toUpperCase(),
            onUpdate: onUpd.toUpperCase(),
          });
          continue;
        }
        if (/^(?:CONSTRAINT|UNIQUE|CHECK|EXCLUDE)\b/i.test(def)) continue;

        // Column definition
        const colM = def.match(/^("?[A-Za-z_][A-Za-z0-9_$]*"?)\s+([A-Za-z0-9_[\]()\s]+?)(?=\s+(?:NOT\s+NULL|NULL|PRIMARY\s+KEY|UNIQUE|DEFAULT|REFERENCES|CHECK|GENERATED|COLLATE|CONSTRAINT)\b|$)(.*)$/i);
        if (colM) {
          const colName = cleanIdent(colM[1]);
          const colType = colM[2].replace(/\s+/g, ' ').trim();
          const rest = (colM[3] || '').trim();
          const constraints = [];
          if (/\bPRIMARY\s+KEY\b/i.test(rest)) constraints.push('PK');
          if (/\bNOT\s+NULL\b/i.test(rest)) constraints.push('NOT NULL');
          if (/\bUNIQUE\b/i.test(rest)) constraints.push('UNIQUE');
          const defVal = (rest.match(/\bDEFAULT\s+([^,\s]+(?:\([^)]*\))?)/i) || [])[1] || '';
          if (defVal) constraints.push(`DEFAULT ${defVal}`);
          const refM = rest.match(/\bREFERENCES\s+([A-Za-z0-9_."]+)\s*(?:\(([^)]+)\))?(.*)$/i);
          let refStr = '';
          if (refM) {
            const toIdent = splitSchemaName(refM[1]);
            const toCol = cleanIdent(refM[2] || 'id');
            refStr = `${toIdent.full}(${toCol})`;
            constraints.push(`FK -> ${refStr}`);
            const tail = refM[3] || '';
            const onDel = (tail.match(/ON\s+DELETE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i) || [])[1] || 'NO ACTION';
            const onUpd = (tail.match(/ON\s+UPDATE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i) || [])[1] || 'NO ACTION';
            foreignKeys.push({
              line: st.line,
              rowIndex,
              constraint: `${ident.name}_${colName}_fkey`,
              fromTable: ident.full,
              fromColumn: colName,
              toTable: toIdent.full,
              toColumn: toCol,
              onDelete: onDel.toUpperCase(),
              onUpdate: onUpd.toUpperCase(),
            });
          }
          const colObj = {
            line: st.line,
            rowIndex,
            table: ident.full,
            tableName: ident.name,
            name: colName,
            type: colType,
            nullable: !/\bNOT\s+NULL\b/i.test(rest) && !/\bPRIMARY\s+KEY\b/i.test(rest),
            isPk: /\bPRIMARY\s+KEY\b/i.test(rest),
            defaultVal: defVal || '-',
            constraints: constraints.join(', ') || '-',
            references: refStr,
          };
          tblCols.push(colObj);
          columns.push(colObj);
        }
      }
      for (const c of tblCols) {
        if (tablePks.has(c.name)) {
          c.isPk = true;
          c.nullable = false;
          if (!c.constraints.includes('PK')) c.constraints = c.constraints === '-' ? 'PK' : `PK, ${c.constraints}`;
        }
      }

      const row = {
        index: rowIndex,
        line: st.line,
        kind: 'table',
        schema: ident.schema,
        name: ident.full,
        shortName: ident.name,
        signature: `${tblCols.length} cols`,
        badge: ident.schema,
        risk: 'clean',
        errorCount: 0,
        warningCount: 0,
        raw: sql,
        findings: [],
        attrs: [
          { key: 'Object', value: 'TABLE' },
          { key: 'Schema', value: ident.schema },
          { key: 'Name', value: ident.name },
          { key: 'Columns', value: String(tblCols.length) },
          { key: 'Line', value: String(st.line) },
        ],
      };
      rows.push(row);
      tables.set(ident.full.toLowerCase(), row);
      continue;
    }

    // 2. CREATE INDEX
    const idxMatch = oneLine.match(/^CREATE\s+(UNIQUE\s+)?INDEX\s+(CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."]+)\s+ON\s+(?:ONLY\s+)?([A-Za-z0-9_."]+)\s*(?:USING\s+([A-Za-z0-9_]+)\s*)?\(([^)]+)\)/i);
    if (idxMatch) {
      indexCount += 1;
      const isUnique = !!idxMatch[1];
      const isConcurrent = !!idxMatch[2];
      const idxName = cleanIdent(idxMatch[3]);
      const tblIdent = splitSchemaName(idxMatch[4]);
      const method = (idxMatch[5] || 'btree').toLowerCase();
      const idxCols = idxMatch[6].trim();
      const rowFindings = [];
      if (!isConcurrent) {
        const f = {
          severity: 'warning',
          category: 'Migration Safety',
          rule: 'index-missing-concurrently',
          line: st.line,
          target: idxName,
          message: `CREATE INDEX "${idxName}" on ${tblIdent.full} omits CONCURRENTLY and will lock table writes during migration.`,
        };
        findings.push(f);
        rowFindings.push(f);
      }
      rows.push({
        index: rows.length + 1,
        line: st.line,
        kind: 'index',
        schema: tblIdent.schema,
        name: idxName,
        shortName: idxName,
        signature: `${isUnique ? 'UNIQUE ' : ''}${method} on ${tblIdent.name}(${idxCols})`,
        badge: isConcurrent ? 'concurrent' : 'blocking',
        risk: rowFindings.length ? `${rowFindings.length} warn` : 'clean',
        errorCount: 0,
        warningCount: rowFindings.length,
        raw: sql,
        findings: rowFindings,
        attrs: [
          { key: 'Object', value: isUnique ? 'UNIQUE INDEX' : 'INDEX' },
          { key: 'Table', value: tblIdent.full },
          { key: 'Method', value: method },
          { key: 'Columns', value: idxCols },
          { key: 'CONCURRENTLY', value: isConcurrent ? 'yes' : 'no' },
        ],
      });
      continue;
    }

    // 3. CREATE VIEW / MATERIALIZED VIEW
    const viewMatch = oneLine.match(/^CREATE\s+(?:OR\s+REPLACE\s+)?(MATERIALIZED\s+)?VIEW\s+([A-Za-z0-9_."]+)\s+AS\b/i);
    if (viewMatch) {
      viewCount += 1;
      const isMat = !!viewMatch[1];
      const ident = splitSchemaName(viewMatch[2]);
      rows.push({
        index: rows.length + 1,
        line: st.line,
        kind: 'view',
        schema: ident.schema,
        name: ident.full,
        shortName: ident.name,
        signature: isMat ? 'MATERIALIZED VIEW' : 'VIEW',
        badge: ident.schema,
        risk: 'clean',
        errorCount: 0,
        warningCount: 0,
        raw: sql,
        findings: [],
        attrs: [
          { key: 'Object', value: isMat ? 'MATERIALIZED VIEW' : 'VIEW' },
          { key: 'Schema', value: ident.schema },
          { key: 'Name', value: ident.name },
          { key: 'Line', value: String(st.line) },
        ],
      });
      continue;
    }

    // 4. CREATE TRIGGER
    const trigMatch = oneLine.match(/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+([A-Za-z0-9_."]+)\s+(BEFORE|AFTER|INSTEAD\s+OF)\s+(.+?)\s+ON\s+([A-Za-z0-9_."]+)/i);
    if (trigMatch) {
      triggerCount += 1;
      const tName = cleanIdent(trigMatch[1]);
      const timing = trigMatch[2].toUpperCase();
      const events = trigMatch[3].trim();
      const tblIdent = splitSchemaName(trigMatch[4]);
      rows.push({
        index: rows.length + 1,
        line: st.line,
        kind: 'trigger',
        schema: tblIdent.schema,
        name: tName,
        shortName: tName,
        signature: `${timing} ${events} ON ${tblIdent.name}`,
        badge: tblIdent.name,
        risk: 'clean',
        errorCount: 0,
        warningCount: 0,
        raw: sql,
        findings: [],
        attrs: [
          { key: 'Object', value: 'TRIGGER' },
          { key: 'Table', value: tblIdent.full },
          { key: 'Timing', value: timing },
          { key: 'Events', value: events },
          { key: 'Line', value: String(st.line) },
        ],
      });
      continue;
    }

    // 5. CREATE POLICY (RLS)
    const polMatch = oneLine.match(/^CREATE\s+POLICY\s+([A-Za-z0-9_." ]+?)\s+ON\s+([A-Za-z0-9_."]+)(?:\s+AS\s+(PERMISSIVE|RESTRICTIVE))?(?:\s+FOR\s+(ALL|SELECT|INSERT|UPDATE|DELETE))?/i);
    if (polMatch) {
      policyCount += 1;
      const pName = cleanIdent(polMatch[1]);
      const tblIdent = splitSchemaName(polMatch[2]);
      const cmd = (polMatch[4] || 'ALL').toUpperCase();
      policyTables.add(tblIdent.full.toLowerCase());
      rows.push({
        index: rows.length + 1,
        line: st.line,
        kind: 'policy',
        schema: tblIdent.schema,
        name: pName,
        shortName: pName,
        signature: `RLS FOR ${cmd} ON ${tblIdent.name}`,
        badge: 'RLS',
        risk: 'clean',
        errorCount: 0,
        warningCount: 0,
        raw: sql,
        findings: [],
        attrs: [
          { key: 'Object', value: 'RLS POLICY' },
          { key: 'Table', value: tblIdent.full },
          { key: 'Command', value: cmd },
          { key: 'Line', value: String(st.line) },
        ],
      });
      continue;
    }

    // 6. ALTER TABLE ... ENABLE ROW LEVEL SECURITY or ADD FOREIGN KEY
    const rlsM = oneLine.match(/^ALTER\s+TABLE\s+(?:ONLY\s+)?([A-Za-z0-9_."]+)\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    if (rlsM) {
      const tblIdent = splitSchemaName(rlsM[1]);
      rlsEnabledTables.add(tblIdent.full.toLowerCase());
      continue;
    }
    const alterFkM = oneLine.match(/^ALTER\s+TABLE\s+(?:ONLY\s+)?([A-Za-z0-9_."]+)\s+ADD\s+(?:CONSTRAINT\s+(\S+)\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s+REFERENCES\s+([A-Za-z0-9_."]+)\s*(?:\(([^)]+)\))?(.*)$/i);
    if (alterFkM) {
      const fromIdent = splitSchemaName(alterFkM[1]);
      const toIdent = splitSchemaName(alterFkM[4]);
      const tail = alterFkM[6] || '';
      const onDel = (tail.match(/ON\s+DELETE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i) || [])[1] || 'NO ACTION';
      const onUpd = (tail.match(/ON\s+UPDATE\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/i) || [])[1] || 'NO ACTION';
      const tRow = tables.get(fromIdent.full.toLowerCase());
      foreignKeys.push({
        line: st.line,
        rowIndex: tRow ? tRow.index : 1,
        constraint: cleanIdent(alterFkM[2] || `${fromIdent.name}_fk`),
        fromTable: fromIdent.full,
        fromColumn: cleanIdent(alterFkM[3]),
        toTable: toIdent.full,
        toColumn: cleanIdent(alterFkM[5] || 'id'),
        onDelete: onDel.toUpperCase(),
        onUpdate: onUpd.toUpperCase(),
      });
      continue;
    }

    // 7. DROP TABLE without IF EXISTS or TRUNCATE
    const dropM = oneLine.match(/^DROP\s+TABLE\s+(IF\s+EXISTS\s+)?([A-Za-z0-9_."]+)/i);
    if (dropM && !dropM[1]) {
      const ident = splitSchemaName(dropM[2]);
      const f = {
        severity: 'error',
        category: 'Migration Safety',
        rule: 'destructive-ddl-unguarded',
        line: st.line,
        target: ident.full,
        message: `DROP TABLE ${ident.full} omits IF EXISTS and destroys table data without a guard.`,
      };
      findings.push(f);
      rows.push({
        index: rows.length + 1,
        line: st.line,
        kind: 'ddl',
        schema: ident.schema,
        name: `DROP TABLE ${ident.name}`,
        shortName: ident.name,
        signature: 'Unguarded DROP TABLE',
        badge: 'destructive',
        risk: '1 error',
        errorCount: 1,
        warningCount: 0,
        raw: sql,
        findings: [f],
        attrs: [{ key: 'Statement', value: 'DROP TABLE' }, { key: 'Target', value: ident.full }, { key: 'Line', value: String(st.line) }],
      });
      continue;
    }
    const truncM = oneLine.match(/^TRUNCATE\s+(?:TABLE\s+)?([A-Za-z0-9_."]+)/i);
    if (truncM) {
      const ident = splitSchemaName(truncM[1]);
      const f = {
        severity: 'error',
        category: 'Migration Safety',
        rule: 'destructive-ddl-unguarded',
        line: st.line,
        target: ident.full,
        message: `TRUNCATE on ${ident.full} permanently deletes all rows and acquires an ACCESS EXCLUSIVE lock.`,
      };
      findings.push(f);
      rows.push({
        index: rows.length + 1,
        line: st.line,
        kind: 'ddl',
        schema: ident.schema,
        name: `TRUNCATE ${ident.name}`,
        shortName: ident.name,
        signature: 'Destructive TRUNCATE',
        badge: 'destructive',
        risk: '1 error',
        errorCount: 1,
        warningCount: 0,
        raw: sql,
        findings: [f],
        attrs: [{ key: 'Statement', value: 'TRUNCATE' }, { key: 'Target', value: ident.full }, { key: 'Line', value: String(st.line) }],
      });
      continue;
    }

    // 8. GRANT ALL ... TO PUBLIC
    const grantPubM = oneLine.match(/^GRANT\s+ALL(?:\s+PRIVILEGES)?\s+ON\s+(.+?)\s+TO\s+PUBLIC\b/i);
    if (grantPubM) {
      const target = grantPubM[1].trim();
      const f = {
        severity: 'error',
        category: 'Security',
        rule: 'grant-all-public',
        line: st.line,
        target,
        message: `GRANT ALL ON ${target} TO PUBLIC exposes full privileges to every database role.`,
      };
      findings.push(f);
      rows.push({
        index: rows.length + 1,
        line: st.line,
        kind: 'grant',
        schema: 'public',
        name: `GRANT ALL TO PUBLIC`,
        shortName: target,
        signature: `ON ${target}`,
        badge: 'security',
        risk: '1 error',
        errorCount: 1,
        warningCount: 0,
        raw: sql,
        findings: [f],
        attrs: [{ key: 'Statement', value: 'GRANT ALL TO PUBLIC' }, { key: 'Target', value: target }, { key: 'Line', value: String(st.line) }],
      });
      continue;
    }

    // 9. CREATE ROLE / CREATE USER / ALTER ROLE with plaintext PASSWORD
    const roleM = oneLine.match(/^(?:CREATE|ALTER)\s+(?:ROLE|USER)\s+([A-Za-z0-9_."]+)\b(.*)$/i);
    if (roleM) {
      roleCount += 1;
      const roleName = cleanIdent(roleM[1]);
      const rest = roleM[2] || '';
      const hasPlainPw = /\bPASSWORD\s+'[^']+'/i.test(rest) && !/\bPASSWORD\s+'(?:md5|SCRAM-SHA-256\$)/i.test(rest);
      const rowFindings = [];
      if (hasPlainPw) {
        const f = {
          severity: 'error',
          category: 'Security',
          rule: 'plaintext-role-password',
          line: st.line,
          target: roleName,
          message: `Role "${roleName}" sets a plaintext PASSWORD literal in SQL source.`,
        };
        findings.push(f);
        rowFindings.push(f);
      }
      rows.push({
        index: rows.length + 1,
        line: st.line,
        kind: 'role',
        schema: 'pg_catalog',
        name: roleName,
        shortName: roleName,
        signature: hasPlainPw ? 'ROLE with plaintext PASSWORD' : 'ROLE definition',
        badge: hasPlainPw ? 'secret' : 'role',
        risk: rowFindings.length ? '1 error' : 'clean',
        errorCount: rowFindings.length,
        warningCount: 0,
        raw: sql,
        findings: rowFindings,
        attrs: [{ key: 'Object', value: 'ROLE' }, { key: 'Name', value: roleName }, { key: 'Line', value: String(st.line) }],
      });
    }
  }

  // Post-check: public tables missing ENABLE ROW LEVEL SECURITY
  for (const [key, tRow] of tables.entries()) {
    if (tRow.schema.toLowerCase() === 'public' && !rlsEnabledTables.has(key)) {
      const f = {
        severity: 'warning',
        category: 'Security',
        rule: 'missing-rls-public-table',
        line: tRow.line,
        target: tRow.name,
        message: `Public table ${tRow.name} does not enable Row Level Security (ALTER TABLE ... ENABLE ROW LEVEL SECURITY).`,
      };
      findings.push(f);
      tRow.findings.push(f);
      tRow.warningCount += 1;
      tRow.risk = tRow.errorCount ? `${tRow.errorCount} error` : `${tRow.warningCount} warn`;
    }
  }

  const findingErrors = findings.filter((f) => f.severity === 'error').length;
  const findingWarnings = findings.filter((f) => f.severity === 'warning').length;

  return {
    title: fileName,
    totalLines,
    statementCount: stmts.length,
    rows,
    columns,
    foreignKeys,
    findings,
    rlsEnabledCount: rlsEnabledTables.size,
    stats: {
      objectCount: rows.length,
      tableCount,
      indexCount,
      viewCount,
      triggerCount,
      policyCount,
      roleCount,
      columnCount: columns.length,
      fkCount: foreignKeys.length,
      rlsEnabledCount: rlsEnabledTables.size,
      findingErrors,
      findingWarnings,
    },
  };
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildAuditMarkdown(entries) {
  const lines = [
    '# PostgreSQL Security, RLS & Migration Safety Audit',
    '',
    `Audited **${entries.length}** SQL file(s) offline.`,
    '',
    '| File | Tables | Indexes | Views | Triggers | RLS Policies | FKs | Errors | Warnings |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const { fileName, parsed } of entries) {
    const s = parsed.stats;
    lines.push(`| \`${fileName}\` | ${s.tableCount} | ${s.indexCount} | ${s.viewCount} | ${s.triggerCount} | ${s.policyCount} | ${s.fkCount} | ${s.findingErrors} | ${s.findingWarnings} |`);
  }
  lines.push('');
  for (const { fileName, parsed } of entries) {
    lines.push(`## ${fileName}`, '');
    if (!parsed.findings.length) {
      lines.push('No static PostgreSQL security or migration findings.', '');
      continue;
    }
    lines.push('| Severity | Category | Rule | Line | Target | Message |', '| --- | --- | --- | ---: | --- | --- |');
    for (const f of parsed.findings) {
      lines.push(`| ${f.severity.toUpperCase()} | ${f.category} | \`${f.rule}\` | ${f.line} | \`${f.target}\` | ${f.message.replace(/\|/g, '\\|')} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function buildDiffMarkdown(leftName, left, rightName, right) {
  const keyOf = (r) => `${r.kind}:${r.name}`;
  const leftMap = new Map(left.rows.map((r) => [keyOf(r), r]));
  const rightMap = new Map(right.rows.map((r) => [keyOf(r), r]));
  const added = [...rightMap.keys()].filter((k) => !leftMap.has(k));
  const removed = [...leftMap.keys()].filter((k) => !rightMap.has(k));

  const leftCols = new Map(left.columns.map((c) => [`${c.table}.${c.name}`, c]));
  const rightCols = new Map(right.columns.map((c) => [`${c.table}.${c.name}`, c]));
  const addedCols = [...rightCols.keys()].filter((k) => !leftCols.has(k));
  const removedCols = [...leftCols.keys()].filter((k) => !rightCols.has(k));
  const changedCols = [...rightCols.keys()].filter((k) => leftCols.has(k) && leftCols.get(k).type !== rightCols.get(k).type);

  const lines = [
    `# PostgreSQL Schema Diff: \`${leftName}\` vs \`${rightName}\``,
    '',
    '## Summary',
    '',
    '| Metric | Baseline | Candidate | Delta |',
    '| --- | ---: | ---: | ---: |',
    `| Tables | ${left.stats.tableCount} | ${right.stats.tableCount} | ${right.stats.tableCount - left.stats.tableCount} |`,
    `| Indexes | ${left.stats.indexCount} | ${right.stats.indexCount} | ${right.stats.indexCount - left.stats.indexCount} |`,
    `| Views | ${left.stats.viewCount} | ${right.stats.viewCount} | ${right.stats.viewCount - left.stats.viewCount} |`,
    `| Triggers | ${left.stats.triggerCount} | ${right.stats.triggerCount} | ${right.stats.triggerCount - left.stats.triggerCount} |`,
    `| RLS Policies | ${left.stats.policyCount} | ${right.stats.policyCount} | ${right.stats.policyCount - left.stats.policyCount} |`,
    `| Foreign Keys | ${left.stats.fkCount} | ${right.stats.fkCount} | ${right.stats.fkCount - left.stats.fkCount} |`,
    '',
    '## Schema Object Deltas',
    '',
    `- Added objects (${added.length}): ${added.length ? added.map((k) => `\`${k}\``).join(', ') : '(none)'}`,
    `- Removed objects (${removed.length}): ${removed.length ? removed.map((k) => `\`${k}\``).join(', ') : '(none)'}`,
    '',
    '## Column Deltas',
    '',
    `- Added columns (${addedCols.length}): ${addedCols.length ? addedCols.map((k) => `\`${k}\``).join(', ') : '(none)'}`,
    `- Removed columns (${removedCols.length}): ${removedCols.length ? removedCols.map((k) => `\`${k}\``).join(', ') : '(none)'}`,
    `- Type changes (${changedCols.length}): ${changedCols.length ? changedCols.map((k) => `\`${k}\` (${leftCols.get(k).type} -> ${rightCols.get(k).type})`).join(', ') : '(none)'}`,
    '',
    '## Finding Deltas',
    '',
    `- Baseline findings: ${left.findings.length} (${left.stats.findingErrors} errors, ${left.stats.findingWarnings} warnings)`,
    `- Candidate findings: ${right.findings.length} (${right.stats.findingErrors} errors, ${right.stats.findingWarnings} warnings)`,
    '',
  ];
  return lines.join('\n');
}

function buildSchemaCsv(parsed) {
  const header = ['table', 'column', 'type', 'nullable', 'primary_key', 'default', 'constraints', 'references', 'line'];
  const rows = [header.join(',')];
  for (const c of parsed.columns) {
    rows.push([c.table, c.name, c.type, c.nullable ? 'yes' : 'no', c.isPk ? 'yes' : 'no', c.defaultVal, c.constraints, c.references, c.line].map(csvCell).join(','));
  }
  return `${rows.join('\n')}\n`;
}

function buildErdMarkdown(parsed, fileName) {
  const mmdSafe = (s) => String(s || '').replace(/[^A-Za-z0-9_]/g, '_');
  const lines = [
    `# PostgreSQL ERD & Schema Dictionary: \`${fileName}\``,
    '',
    '## Mermaid Entity-Relationship Diagram',
    '',
    '```mermaid',
    'erDiagram',
  ];
  const byTable = new Map();
  for (const c of parsed.columns) {
    if (!byTable.has(c.table)) byTable.set(c.table, []);
    byTable.get(c.table).push(c);
  }
  for (const [tbl, cols] of byTable.entries()) {
    lines.push(`  ${mmdSafe(tbl)} {`);
    for (const c of cols) {
      const t = c.type.replace(/\s+/g, '_').replace(/[^A-Za-z0-9_()]/g, '');
      const keyTag = c.isPk ? ' PK' : (c.references ? ' FK' : '');
      lines.push(`    ${t || 'text'} ${mmdSafe(c.name)}${keyTag}`);
    }
    lines.push('  }');
  }
  for (const fk of parsed.foreignKeys) {
    lines.push(`  ${mmdSafe(fk.toTable)} ||--o{ ${mmdSafe(fk.fromTable)} : "${fk.fromColumn}"`);
  }
  lines.push('```', '', '## Column Dictionary', '', '| Table | Column | Type | Nullable | Constraints | Line |', '| --- | --- | --- | --- | --- | ---: |');
  for (const c of parsed.columns) {
    lines.push(`| \`${c.table}\` | \`${c.name}\` | \`${c.type}\` | ${c.nullable ? 'yes' : 'no'} | ${c.constraints} | ${c.line} |`);
  }
  lines.push('');
  return lines.join('\n');
}

module.exports = {
  parsePgSchema,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildSchemaCsv,
  buildErdMarkdown,
};
