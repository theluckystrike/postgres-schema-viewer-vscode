'use strict';
module.exports = {
  prefix: 'zovoPgview',
  triesKey: 'zovoPgview.proTrial',
  slot: '#protools',
  tools: [
    { id: 'auditSchema', title: 'Audit Postgres RLS and migration safety', command: 'zovoPgview.auditSchema' },
    { id: 'diffSchemas', title: 'Compare two PostgreSQL schema dumps', command: 'zovoPgview.diffSchemas' },
    { id: 'exportErdDoc', title: 'Export Mermaid ERD and schema dictionary', command: 'zovoPgview.exportErdDoc' },
  ],
};
