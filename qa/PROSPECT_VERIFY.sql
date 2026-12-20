-- Counts only. Never return customer or payment details.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
DO $$
DECLARE
  snapshot record;
  missing bigint;
BEGIN
  FOR snapshot IN SELECT relation_name,records FROM private.rabota_prospect_backup_20261220
    WHERE relation_name LIKE 'public.rabota_%' OR relation_name LIKE 'private.rabota_%'
  LOOP
    EXECUTE format('SELECT count(*) FROM (SELECT value FROM jsonb_array_elements($1)
      EXCEPT ALL SELECT to_jsonb(t) FROM %s t) delta',snapshot.relation_name::regclass)
      USING snapshot.records INTO missing;
    IF missing>0 THEN
      RAISE EXCEPTION 'Rows needing review in %: %. Check for concurrent staff activity',snapshot.relation_name,missing;
    END IF;
  END LOOP;
END $$;
SELECT relation_name,jsonb_array_length(records) AS preserved FROM private.rabota_prospect_backup_20261220
WHERE relation_name NOT LIKE 'metadata.%' ORDER BY 1;
COMMIT;
