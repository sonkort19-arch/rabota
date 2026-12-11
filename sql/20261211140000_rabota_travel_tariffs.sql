-- Version schedule-only travel tariffs without rewriting appointments or financial records.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_advisory_xact_lock(74005204,2);

ALTER FUNCTION private.rabota_business_settings_valid(text,jsonb)
  RENAME TO rabota_business_settings_valid_pre_travel_tariffs;
CREATE FUNCTION private.rabota_business_settings_valid(p_section text, p_settings jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  tariffs jsonb := p_settings->'travelTariffs';
  tariff jsonb;
  amount numeric;
  seen numeric[] := ARRAY[]::numeric[];
BEGIN
  -- History can restore any previously validated schedule revision.
  IF p_section IS DISTINCT FROM 'schedule' OR tariffs IS NULL THEN
    RETURN private.rabota_business_settings_valid_pre_travel_tariffs(p_section,p_settings);
  END IF;
  IF jsonb_typeof(tariffs) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(tariffs)<>5 THEN RETURN false; END IF;
  FOR tariff IN SELECT value FROM jsonb_array_elements(tariffs) LOOP
    IF jsonb_typeof(tariff) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF (tariff-ARRAY['amount','minutes'])<>'{}'::jsonb OR
      NOT private.rabota_settings_field_valid(tariff->'amount',0,10000000,2) OR
      NOT private.rabota_settings_field_valid(tariff->'minutes',0,480,0) THEN
      RETURN false;
    END IF;
    amount := (tariff->>'amount')::numeric;
    IF amount=ANY(seen) THEN RETURN false; END IF;
    seen := array_append(seen,amount);
  END LOOP;
  RETURN private.rabota_business_settings_valid_pre_travel_tariffs(p_section,p_settings-'travelTariffs');
END
$$;
REVOKE ALL ON FUNCTION private.rabota_business_settings_valid(text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

DO $seed$
DECLARE
  latest private.rabota_business_settings_versions%ROWTYPE;
  desired jsonb;
BEGIN
  SELECT * INTO STRICT latest FROM private.rabota_business_settings_versions
    WHERE section='schedule' ORDER BY revision DESC LIMIT 1;
  desired := latest.settings || '{"travelTariffs":[
    {"amount":0,"minutes":40},{"amount":500,"minutes":60},{"amount":1000,"minutes":120},
    {"amount":2000,"minutes":180},{"amount":5000,"minutes":240}
  ]}';
  IF private.rabota_business_settings_valid('schedule',desired) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Unexpected schedule settings schema';
  END IF;
  INSERT INTO private.rabota_business_settings_versions(section,revision,settings)
  VALUES('schedule',latest.revision+1,desired);
END
$seed$;

NOTIFY pgrst, 'reload schema';
COMMIT;
