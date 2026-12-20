// Usage: node scripts/raul-migration.cjs | psql -X -v ON_ERROR_STOP=1 ...
// Keep the wallet projections, order guards, notifications and personal rights in one transaction.
const fs = require('node:fs');
const path = require('node:path');
const sources = [
  '20261220030110_rabota_raul_earnings.sql',
  '20261220030120_rabota_raul_archive.sql',
  '20261220030130_rabota_raul_orders.sql',
  '20261220030140_rabota_raul_notifications.sql',
  '20261220030142_rabota_raul_notes.sql',
  '20261220030143_rabota_raul_contacts.sql',
  '20261220030150_rabota_raul_workspace.sql'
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
