// Usage: node scripts/payments-migration.cjs | psql -X -v ON_ERROR_STOP=1 ...
// Keep the balance checks, staff, actions, orders, reports and capability in one transaction.
const fs = require('node:fs');
const path = require('node:path');
const sources = [
  '20261220220005_rabota_payment_staff.sql',
  '20261220220010_rabota_payment_balances.sql',
  '20261220220020_rabota_payment_actions.sql',
  '20261220220025_rabota_payment_statements.sql',
  '20261220220030_rabota_payment_orders.sql',
  '20261220220040_rabota_payment_income.sql',
  '20261220220050_rabota_payments_enabled.sql'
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
