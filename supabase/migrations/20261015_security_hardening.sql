-- ==============================================================================
-- 365 Security Migration: Privilege Escalation Protection & Function Hardening
-- ==============================================================================

-- 1. Prevent non-service-role clients from escalating privileges on public.users
CREATE OR REPLACE FUNCTION public.protect_user_roles()
RETURNS TRIGGER AS $$
BEGIN
  -- Check if sensitive system fields are being altered by a non-service-role user
  IF (
    NEW.is_admin IS DISTINCT FROM OLD.is_admin OR
    NEW.is_banned IS DISTINCT FROM OLD.is_banned OR
    NEW.is_guest IS DISTINCT FROM OLD.is_guest
  ) THEN
    IF (auth.role() IS NULL OR auth.role() != 'service_role') THEN
      RAISE EXCEPTION 'Access Denied: Modifying role, ban status, or guest state is restricted to service administrators.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_protect_user_roles ON public.users;
CREATE TRIGGER trg_protect_user_roles
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.protect_user_roles();

-- 2. Restrict direct execution on execute_daily_release to service_role only
REVOKE EXECUTE ON FUNCTION public.execute_daily_release(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_daily_release(DATE) TO service_role;

-- 3. Set explicit search_path on all SECURITY DEFINER functions to prevent search-path hijacking
ALTER FUNCTION public.handle_new_user() SET search_path = public, pg_temp;
ALTER FUNCTION public.submit_song(JSONB, TEXT) SET search_path = public, pg_temp;
ALTER FUNCTION public.execute_daily_release(DATE) SET search_path = public, pg_temp;
ALTER FUNCTION public.report_item(TEXT, TEXT, TEXT, TEXT) SET search_path = public, pg_temp;
