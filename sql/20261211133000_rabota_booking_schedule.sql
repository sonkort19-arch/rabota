-- Add planning norms as a new schedule revision. Older revisions remain
-- restorable and the contracts of the booking and reschedule RPCs are retained.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER FUNCTION private.rabota_business_settings_valid(text,jsonb)
  RENAME TO rabota_business_settings_valid_legacy;
CREATE FUNCTION private.rabota_business_settings_valid(p_section text, p_settings jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF p_section IS DISTINCT FROM 'schedule' OR
    (p_settings IS NOT NULL AND NOT (p_settings ?| ARRAY['lastArrival','setupMinutes','packMinutes','generalRadiators'])) THEN
    RETURN private.rabota_business_settings_valid_legacy(p_section,p_settings);
  END IF;

  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object' OR
    NOT (p_settings ?& ARRAY['lastArrival','setupMinutes','packMinutes','generalRadiators']) OR
    jsonb_typeof(p_settings->'lastArrival') IS DISTINCT FROM 'string' OR
    (p_settings->>'lastArrival') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR
    (p_settings->>'lastArrival') < (p_settings->>'start') OR
    (p_settings->>'lastArrival') > (p_settings->>'end') OR
    NOT private.rabota_settings_field_valid(p_settings->'setupMinutes',0,480,0) OR
    NOT private.rabota_settings_field_valid(p_settings->'packMinutes',0,480,0) OR
    NOT private.rabota_settings_field_valid(p_settings->'generalRadiators',1,500,0) THEN
    RETURN false;
  END IF;

  RETURN private.rabota_business_settings_valid_legacy(
    p_section,p_settings-ARRAY['lastArrival','setupMinutes','packMinutes','generalRadiators']);
END
$$;
REVOKE ALL ON FUNCTION private.rabota_business_settings_valid(text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

DO $norms$
DECLARE
  latest private.rabota_business_settings_versions%ROWTYPE;
  norms constant jsonb := '{"start":"11:00","lastArrival":"18:00","end":"20:00",
    "setupMinutes":25,"radiatorMinutes":25,"loopMinutes":10,"packMinutes":30,
    "cityTravelMinutes":40,"outsideTravelMinutes":60,"generalRadiators":1}';
  desired jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(74005204,2);
  SELECT * INTO STRICT latest FROM private.rabota_business_settings_versions
    WHERE section='schedule' ORDER BY revision DESC LIMIT 1;
  desired := latest.settings || norms;
  IF NOT private.rabota_business_settings_valid('schedule',desired) THEN
    RAISE EXCEPTION 'Unexpected schedule settings schema';
  END IF;
  INSERT INTO private.rabota_business_settings_versions(section,revision,settings)
  VALUES('schedule',latest.revision+1,desired);
END
$norms$;

NOTIFY pgrst, 'reload schema';
COMMIT;
