-- Day-level evidence for an imported receipt never replaces a timestamp on a paid order.
BEGIN;
SET LOCAL search_path='';
SET LOCAL lock_timeout='5s';
CREATE TABLE private.rabota_prior_receipts(
  order_id uuid PRIMARY KEY REFERENCES public.rabota_orders(id),
  master_id uuid NOT NULL REFERENCES public.rabota_members(user_id),
  paid_day date NOT NULL,
  recorded_payment_at timestamptz NOT NULL,
  retained bigint NOT NULL CHECK(retained>=0),
  share bigint NOT NULL CHECK(share>=0),
  approved_by uuid NOT NULL REFERENCES public.rabota_members(user_id),
  basis text NOT NULL CHECK(length(btrim(basis)) BETWEEN 5 AND 350),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id uuid NOT NULL UNIQUE,
  CHECK(master_id<>approved_by AND paid_day<date '2026-12-20'
    AND paid_day<=(recorded_payment_at AT TIME ZONE 'Europe/Moscow')::date)
);
ALTER TABLE private.rabota_prior_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rabota_prior_receipts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.rabota_effective_paid_day(p_order uuid,p_at timestamptz) RETURNS date
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
RETURN coalesce((SELECT paid_day FROM private.rabota_prior_receipts
  WHERE order_id=p_order AND recorded_payment_at=p_at),(p_at AT TIME ZONE 'Europe/Moscow')::date);

-- Use the existing CRM outbox. The reference by itself grants no access.
CREATE FUNCTION private.rabota_earn_notify(p_target uuid,p_kind text,p_ref uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF p_target IS NULL OR p_ref IS NULL OR p_kind IS NULL OR p_kind NOT IN
      ('request','issued','dispute','confirmed','adjusted','rejected','backdated','unpaid','payday') THEN
    RAISE EXCEPTION 'Проверьте параметры уведомления' USING ERRCODE='22023';
  END IF;
  INSERT INTO private.rabota_wallet_notices(recipient,kind,source_id,detail)
    SELECT p_target,'work',p_ref,jsonb_build_object('event','earn_'||p_kind,
      'business_day',(statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date)
    FROM public.rabota_members WHERE user_id=p_target AND active AND archived_at IS NULL AND blocked_at IS NULL
    ON CONFLICT DO NOTHING;
END $$;
CREATE UNIQUE INDEX rabota_daily_earn_notice ON private.rabota_wallet_notices(
  recipient,source_id,(detail->>'business_day'),(detail->>'event'))
  WHERE kind='work' AND detail->>'event' IN ('earn_payday','earn_unpaid');
REVOKE ALL ON FUNCTION private.rabota_effective_paid_day(uuid,timestamptz),
  private.rabota_earn_notify(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
