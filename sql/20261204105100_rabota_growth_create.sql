BEGIN;

CREATE OR REPLACE FUNCTION public.rabota_growth_create_item_v1(
  p_id uuid,
  p_kind text,
  p_title text,
  p_details text,
  p_date date,
  p_parent_id uuid,
  p_target_rub numeric
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor uuid := auth.uid();
  title text := btrim(p_title);
  details text := btrim(coalesce(p_details, ''));
  first_day date;
  last_day date;
  parent_kind text;
  item public.rabota_growth_plan%ROWTYPE;
BEGIN
  IF actor IS NULL OR private.rabota_my_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'План доступен только активному владельцу.' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('year', 'month', 'week', 'day')
    OR p_date IS NULL OR p_date NOT BETWEEN DATE '2000-01-01' AND DATE '9998-12-31'
    OR title IS NULL OR length(title) NOT BETWEEN 1 AND 180 OR length(details) > 1500
    OR (p_target_rub IS NOT NULL AND (p_kind <> 'year' OR p_target_rub NOT BETWEEN 0 AND 999999999999.99
      OR p_target_rub <> round(p_target_rub, 2))) THEN
    RAISE EXCEPTION 'Проверьте название, период и целевую сумму.' USING ERRCODE = '22023';
  END IF;

  first_day := date_trunc(p_kind, p_date::timestamp)::date;
  last_day := CASE p_kind
    WHEN 'year' THEN (first_day + interval '1 year - 1 day')::date
    WHEN 'month' THEN (first_day + interval '1 month - 1 day')::date
    WHEN 'week' THEN first_day + 6
    ELSE first_day
  END;
  parent_kind := CASE p_kind WHEN 'month' THEN 'year' WHEN 'week' THEN 'month' WHEN 'day' THEN 'week' END;

  SELECT * INTO item FROM public.rabota_growth_plan WHERE id = p_id AND owner_id = actor;
  IF NOT FOUND THEN
    IF p_parent_id IS NOT NULL AND (parent_kind IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.rabota_growth_plan parent
      WHERE parent.id = p_parent_id AND parent.owner_id = actor AND parent.kind = parent_kind
        AND parent.start_on <= last_day AND parent.end_on >= first_day
    )) THEN
      RAISE EXCEPTION 'Выберите цель или задачу владельца с подходящим сроком.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.rabota_growth_plan (id, owner_id, kind, title, details, start_on, end_on, parent_id, target_rub)
    VALUES (p_id, actor, p_kind, title, details, first_day, last_day, p_parent_id, p_target_rub)
    ON CONFLICT (id) DO NOTHING RETURNING * INTO item;
    IF NOT FOUND THEN
      SELECT * INTO item FROM public.rabota_growth_plan WHERE id = p_id AND owner_id = actor;
    END IF;
  END IF;

  IF item.id IS NULL OR (item.kind, item.title, item.details, item.start_on, item.end_on, item.parent_id, item.target_rub)
    IS DISTINCT FROM (p_kind, title, details, first_day, last_day, p_parent_id, p_target_rub) THEN
    RAISE EXCEPTION 'Номер операции уже использован для другой записи.' USING ERRCODE = '23505';
  END IF;
  RETURN to_jsonb(item);
END;
$function$;

REVOKE ALL ON FUNCTION public.rabota_growth_create_item_v1(uuid, text, text, text, date, uuid, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rabota_growth_create_item_v1(uuid, text, text, text, date, uuid, numeric)
  TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
