-- Extend only the assigned-order JSON projection. Preserve the existing RPC and grants.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path='';

DO $preflight$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_proc WHERE oid='private.rabota_helper_orders()'::regprocedure
    AND md5(prosrc)='0b7d4873168d529dc77dcdb6f0545283' AND prosecdef
    AND proowner=current_user::regrole::oid AND proconfig=ARRAY['search_path=""']) THEN
  RAISE EXCEPTION 'Unexpected helper order projection. Review before changing it.';
 END IF;
 PERFORM client_source FROM public.rabota_orders LIMIT 0;
END
$preflight$;

CREATE OR REPLACE FUNCTION private.rabota_helper_orders() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT (private.rabota_helper_can_use('orders') OR private.rabota_helper_can_use('home')) THEN
  RAISE EXCEPTION 'Нет доступа к расписанию' USING ERRCODE='42501';
 END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'number',o.order_number,
  'date',o.appointment_date,'time',o.appointment_time,'status',o.status,'address',o.address,
  -- client_source is unconstrained text. Never expose free-form values to helpers.
  'client_source',CASE WHEN o.client_source IN ('avito','instagram','2gis','yandex','google','vk',
    'telegram','website','recommendation','walk_in','regular','other') THEN o.client_source ELSE '' END,
  'radiators',o.radiators,'floor_loops',o.floor_loops,'radiator_type',o.radiator_type,
  'master',o.master,'confirmed',a.confirmed,'reported',a.reported_at IS NOT NULL,'paid',o.paid,'changed_at',greatest(a.changed_at,o.updated_at))
  ORDER BY o.appointment_date,o.appointment_time,o.id)
  FROM private.rabota_helper_assignments a JOIN public.rabota_orders o ON o.id=a.order_id
  WHERE a.helper_id=auth.uid() AND a.master_id=o.assigned_user_id
  AND (private.rabota_helper_can_use('orders') OR o.appointment_date=(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date)),'[]'::jsonb);
END $$;
COMMIT;
