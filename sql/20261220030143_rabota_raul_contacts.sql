-- Only visible contact fields cross the API boundary. Read the internal note
-- from the locked order and never accept a replacement for it from a client.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path='';

CREATE FUNCTION private.rabota_edit_own_order_v1(
  p_order_id uuid,p_version timestamptz,p_request_id uuid,
  p_name text,p_phone text,p_address text,p_comment text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid:=auth.uid();
  original public.rabota_orders%ROWTYPE;
  changed public.rabota_orders%ROWTYPE;
  prior private.rabota_raul_order_actions%ROWTYPE;
  notes jsonb;
  combined text;
  receipt jsonb:=jsonb_build_object('ok',true,'order_id',p_order_id,'request_id',p_request_id);
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM private.rabota_wallet_master()
    OR private.rabota_staff_order_or_push_actor() IS DISTINCT FROM 'master'
    OR private.rabota_order_allowed('orders.edit',p_order_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к изменению заказа' USING ERRCODE='42501';
  END IF;
  IF p_version IS NULL OR p_request_id IS NULL OR p_name IS NULL OR p_phone IS NULL
    OR p_address IS NULL OR p_comment IS NULL OR length(p_name)>100 OR p_name !~ '[^[:space:]]'
    OR length(p_phone)>30 OR p_phone !~ '[[:digit:]]' OR length(p_address)>240 OR length(p_comment)>900 THEN
    RAISE EXCEPTION 'Проверьте имя, телефон, адрес и комментарий клиента' USING ERRCODE='23514';
  END IF;
  SELECT * INTO original FROM public.rabota_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR original.assigned_user_id IS DISTINCT FROM actor
    OR private.rabota_order_allowed('orders.edit',p_order_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Нет доступа к изменению заказа' USING ERRCODE='42501';
  END IF;
  SELECT * INTO prior FROM private.rabota_raul_order_actions WHERE request_id=p_request_id;
  IF FOUND THEN
    IF prior.actor_id<>actor OR prior.order_id<>p_order_id OR prior.action<>'edit'
       OR prior.prior_version<>p_version OR ROW(prior.after_data->>'name',prior.after_data->>'phone',
         prior.after_data->>'address',prior.after_data->>'comment') IS DISTINCT FROM
         ROW(p_name,p_phone,p_address,p_comment) THEN
      RAISE EXCEPTION 'Этот запрос уже выполнен с другими параметрами' USING ERRCODE='23505';
    END IF;
    RETURN receipt||jsonb_build_object('version',prior.result_version);
  END IF;
  IF original.updated_at IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'Заказ изменился. Обновите карточку' USING ERRCODE='40001';
  END IF;
  IF private.rabota_raul_unpaid(original) IS NOT TRUE THEN
    RAISE EXCEPTION 'Изменять можно только неоплаченный заказ' USING ERRCODE='23514';
  END IF;
  notes:=private.rabota_raul_notes(original.details);
  combined:=original.details;
  IF notes->>'m' IS DISTINCT FROM p_comment THEN
    -- Preserve the owner's exact text including whitespace, old free text and
    -- any additional stored keys. Never interpret the submitted text as JSON.
    notes:=jsonb_set(notes,'{m}',to_jsonb(p_comment));
    combined:=CASE WHEN notes='{"m":"","i":""}'::jsonb THEN ''
                   ELSE '[rabota-notes:1]'||notes::text END;
    -- Respect the common editor's 1,000 UTF-16 code unit limit. Existing
    -- notes of any length survive a contact-only change unchanged.
    IF length(combined)+regexp_count(combined,U&'[\+010000-\+10FFFF]')>1000 THEN
      RAISE EXCEPTION 'Сократите комментарий к заказу' USING ERRCODE='23514';
    END IF;
  END IF;
  IF ROW(original.name,original.phone,original.address,original.details)
     IS NOT DISTINCT FROM ROW(p_name,p_phone,p_address,combined) THEN
    RAISE EXCEPTION 'Данные клиента не изменились' USING ERRCODE='23514';
  END IF;

  UPDATE public.rabota_orders SET name=p_name,phone=p_phone,address=p_address,details=combined
    WHERE id=original.id RETURNING * INTO STRICT changed;
  INSERT INTO private.rabota_raul_order_actions
    (request_id,order_id,prior_version,result_version,actor_id,actor_name,action,before_data,after_data)
  VALUES (p_request_id,original.id,original.updated_at,changed.updated_at,actor,private.rabota_wallet_name(actor),
          'edit',private.rabota_raul_contact(original),private.rabota_raul_contact(changed));
  RETURN receipt||jsonb_build_object('version',changed.updated_at);
END $$;

CREATE FUNCTION public.rabota_edit_own_order_v1(
  p_order_id uuid,p_version timestamptz,p_request_id uuid,
  p_name text,p_phone text,p_address text,p_comment text
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
RETURN private.rabota_edit_own_order_v1(p_order_id,p_version,p_request_id,p_name,p_phone,p_address,p_comment);
REVOKE ALL ON FUNCTION private.rabota_edit_own_order_v1(uuid,timestamptz,uuid,text,text,text,text),
  public.rabota_edit_own_order_v1(uuid,timestamptz,uuid,text,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.rabota_edit_own_order_v1(uuid,timestamptz,uuid,text,text,text,text),
  public.rabota_edit_own_order_v1(uuid,timestamptz,uuid,text,text,text,text) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
