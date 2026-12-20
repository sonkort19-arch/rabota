// Usage: node scripts/wallet-migration.cjs | psql -X -v ON_ERROR_STOP=1 ...
// Keep the CRM rights, new endpoints and the cutover in one transaction.
const fs = require('node:fs');
const path = require('node:path');
const sources = [
  '20261220011030_rabota_personal_access.sql',
  '20261220011032_rabota_wallet.sql',
  '20261220011033_rabota_order_money.sql',
  '20261220011034_rabota_wallet_cutover.sql'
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
