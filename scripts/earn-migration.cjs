// Usage: node scripts/earn-migration.cjs | psql -X -v ON_ERROR_STOP=1 ...
// Install all earnings contracts together. No historical records or assignments are included.
const fs = require('node:fs');
const path = require('node:path');
const sources = [
  '20261221040000_rabota_earn_base.sql',
  '20261221040010_rabota_earn_minimum.sql',
  '20261221040020_rabota_earn_payment_time.sql',
  '20261221040030_rabota_earn_requests.sql',
  '20261221040040_rabota_earn_statement.sql',
  '20261221040050_rabota_earn_reconcile.sql',
  '20261221040060_rabota_earn_notices.sql',
  '20261221040070_rabota_earn_enabled.sql'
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
