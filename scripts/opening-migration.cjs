// Usage: node scripts/opening-migration.cjs | psql -X -v ON_ERROR_STOP=1 ...
// Install only the payroll contracts. No opening credits are imported by this script.
const fs = require('node:fs');
const path = require('node:path');
const sources = [
  '20261221011010_rabota_opening_base.sql',
  '20261221011020_rabota_opening_manager.sql',
  '20261221011030_rabota_opening_master.sql',
  '20261221011040_rabota_opening_statements.sql',
  '20261221011050_rabota_opening_reconcile.sql'
];
const combined = sources.map(name => {
  const sql = fs.readFileSync(path.join(__dirname, '../sql', name), 'utf8');
  if (sql.match(/^BEGIN;$/gm)?.length !== 1 || sql.match(/^COMMIT;$/gm)?.length !== 1) {
    throw new Error('Review transaction boundaries in ' + name);
  }
  return sql.replace(/^BEGIN;$/m, 'SET LOCAL search_path=public,extensions,pg_catalog;')
    .replace(/^COMMIT;$/m, '');
}).join('\n');
process.stdout.write('BEGIN;\n' + combined + '\nCOMMIT;\n');
