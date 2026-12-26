-- ==============================================================================
-- 365 Migration: Fix Recursive RLS Policy, Harden RPCs & Dynamic Config
-- ==============================================================================

-- 1. Non-recursive SECURITY DEFINER admin check helper
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users WHERE id = auth.uid() AND is_admin = true
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

-- 2. Replace recursive RLS policies with public.is_admin()
DROP POLICY IF EXISTS "Users read own profile or admin reads all" ON public.users;
DROP POLICY IF EXISTS "Public read user profiles" ON public.users;
CREATE POLICY "Users read own profile or admin reads all"
  ON public.users FOR SELECT
  USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "Users can update their own profile" ON public.users;
CREATE POLICY "Users can update their own profile"
  ON public.users FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users can view own submissions" ON public.submissions;
CREATE POLICY "Users can view own submissions"
  ON public.submissions FOR SELECT
  USING (auth.uid() = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Admins can view reports" ON public.reports;
CREATE POLICY "Admins can view reports"
  ON public.reports FOR SELECT
  USING (public.is_admin());

DROP POLICY IF EXISTS "Authenticated users can submit reports" ON public.reports;
CREATE POLICY "Authenticated users can submit reports"
  ON public.reports FOR INSERT
  WITH CHECK (auth.uid() IS NOT NULL);

-- 3. Tighten handle_new_user() trigger so it only runs on identity field changes
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  v_username TEXT;
  v_display_name TEXT;
  v_is_guest BOOLEAN;
BEGIN
  v_is_guest := (NEW.is_anonymous IS TRUE);

  IF v_is_guest THEN
    v_username := 'listener_' || substring(NEW.id::text from 1 for 6);
    v_display_name := 'Guest Listener';
  ELSE
    v_display_name := COALESCE(
      NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''),
      NULLIF(trim(NEW.raw_user_meta_data->>'name'), ''),
      split_part(COALESCE(NEW.email, 'listener'), '@', 1)
    );
    v_username := lower(regexp_replace(
      COALESCE(NEW.raw_user_meta_data->>'preferred_username', split_part(COALESCE(NEW.email, 'listener'), '@', 1)),
      '[^a-zA-Z0-9_]', '', 'g'
    ));
    IF v_username IS NULL OR length(v_username) < 2 THEN
      v_username := 'listener_' || substring(NEW.id::text from 1 for 6);
    END IF;
    IF EXISTS (SELECT 1 FROM public.users WHERE username = v_username AND id <> NEW.id) THEN
      v_username := v_username || '_' || substring(NEW.id::text from 1 for 4);
    END IF;
  END IF;

  INSERT INTO public.users (
    id, email, username, display_name, avatar_url, is_guest, created_at, updated_at
  ) VALUES (
    NEW.id, NEW.email, v_username, v_display_name, NEW.raw_user_meta_data->>'avatar_url', v_is_guest, now(), now()
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    display_name = CASE WHEN users.is_guest AND NOT EXCLUDED.is_guest THEN EXCLUDED.display_name ELSE users.display_name END,
    is_guest = EXCLUDED.is_guest,
    updated_at = now();

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT OR UPDATE OF email, raw_user_meta_data, is_anonymous ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. Update submit_song() to respect config.duplication_window_days and IST dates
CREATE OR REPLACE FUNCTION public.submit_song(
  p_song JSONB,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB AS $$
DECLARE
  v_user_id UUID;
  v_user public.users%ROWTYPE;
  v_config public.config%ROWTYPE;
  v_song_id TEXT;
  v_is_explicit BOOLEAN;
  v_allow_explicit BOOLEAN;
  v_dup_days INTEGER;
  v_submission_id UUID;
  v_clean_note TEXT;
  v_today_ist DATE;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required. Please sign in with Google to submit.';
  END IF;

  SELECT * INTO v_user FROM public.users WHERE id = v_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not found.';
  END IF;

  IF v_user.is_guest THEN
    RAISE EXCEPTION 'Guests cannot submit songs. Sign in with Google to join the community.';
  END IF;

  IF v_user.is_banned THEN
    RAISE EXCEPTION 'Your account has been restricted from submitting songs.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.submissions
    WHERE user_id = v_user_id AND status = 'queued'
  ) THEN
    RAISE EXCEPTION 'You already have an active submission in the 365 queue. You can submit another track once your current one is featured or reviewed.';
  END IF;

  v_song_id := p_song->>'id';
  IF v_song_id IS NULL OR length(v_song_id) < 3 THEN
    RAISE EXCEPTION 'Invalid song data: missing track identifier.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.submissions
    WHERE song_id = v_song_id AND status = 'queued'
  ) THEN
    RAISE EXCEPTION 'This song is already queued by another listener in the community.';
  END IF;

  SELECT * INTO v_config FROM public.config WHERE id = 'app';
  v_allow_explicit := COALESCE(v_config.allow_explicit, false);
  v_dup_days := COALESCE(v_config.duplication_window_days, 30);
  v_today_ist := (timezone(COALESCE(v_config.timezone, 'Asia/Kolkata'), now()))::date;

  IF EXISTS (
    SELECT 1 FROM public.daily_songs
    WHERE song_id = v_song_id
      AND date >= (v_today_ist - v_dup_days)
  ) THEN
    RAISE EXCEPTION 'This song was already featured on 365 within the last % days. Please pick a different track.', v_dup_days;
  END IF;

  v_is_explicit := COALESCE((p_song->'metadata'->>'isExplicit')::boolean, false);
  IF v_is_explicit AND NOT v_allow_explicit THEN
    RAISE EXCEPTION 'Explicit tracks are not permitted under the 365 listening policy.';
  END IF;

  v_clean_note := NULLIF(left(trim(COALESCE(p_note, '')), 280), '');

  INSERT INTO public.submissions (
    user_id, song_id, song, submitter_username, submitter_display_name, note, status, submitted_at
  ) VALUES (
    v_user_id, v_song_id, p_song, v_user.username, v_user.display_name, v_clean_note, 'queued', now()
  )
  RETURNING id INTO v_submission_id;

  UPDATE public.users
  SET
    stats = jsonb_set(
      COALESCE(stats, '{}'::jsonb),
      '{total_submissions}',
      to_jsonb(COALESCE((stats->>'total_submissions')::int, 0) + 1)
    ),
    updated_at = now()
  WHERE id = v_user_id;

  RETURN jsonb_build_object(
    'success', true,
    'submissionId', v_submission_id,
    'message', 'Song successfully added to the 365 community queue!'
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 5. Update execute_daily_release() to include dayNumber on alreadyPublished & GREATEST guard
CREATE OR REPLACE FUNCTION public.execute_daily_release(
  p_target_date DATE DEFAULT NULL
)
RETURNS JSONB AS $$
DECLARE
  v_target_date DATE;
  v_target_date_str TEXT;
  v_config public.config%ROWTYPE;
  v_next_day_number INTEGER;
  v_selected_song JSONB;
  v_song_id TEXT;
  v_submitter_id UUID;
  v_submitter_username TEXT;
  v_submitter_display_name TEXT;
  v_submission_record public.submissions%ROWTYPE;
  v_fallback_record public.editorial_fallback_pool%ROWTYPE;
  v_published_doc public.daily_songs%ROWTYPE;
  v_has_scheduled BOOLEAN := false;
BEGIN
  SELECT * INTO v_config FROM public.config WHERE id = 'app';
  v_target_date := COALESCE(p_target_date, (timezone(COALESCE(v_config.timezone, 'Asia/Kolkata'), now()))::date);
  v_target_date_str := to_char(v_target_date, 'YYYY-MM-DD');

  SELECT * INTO v_published_doc FROM public.daily_songs WHERE date = v_target_date;
  IF FOUND THEN
    IF v_published_doc.status = 'published' THEN
      RETURN jsonb_build_object(
        'success', true,
        'alreadyPublished', true,
        'date', v_target_date_str,
        'dayNumber', v_published_doc.day_number,
        'song', v_published_doc.song,
        'submitterId', v_published_doc.submitter_id,
        'submitterUsername', v_published_doc.submitter_username,
        'message', 'Song already published for ' || v_target_date_str
      );
    ELSIF v_published_doc.status = 'scheduled' THEN
      v_has_scheduled := true;
    END IF;
  END IF;

  SELECT GREATEST(COALESCE(v_config.last_day_number, 0), COALESCE(MAX(day_number), 0)) + 1
  INTO v_next_day_number
  FROM public.daily_songs;

  IF v_has_scheduled THEN
    v_selected_song := v_published_doc.song;
    v_song_id := v_published_doc.song_id;
    v_submitter_id := v_published_doc.submitter_id;
    v_submitter_username := v_published_doc.submitter_username;
    v_submitter_display_name := v_published_doc.submitter_display_name;
    v_next_day_number := v_published_doc.day_number;

    IF v_submitter_id IS NOT NULL THEN
      UPDATE public.users
      SET stats = jsonb_set(
        COALESCE(stats, '{}'::jsonb),
        '{songs_featured}',
        to_jsonb(COALESCE((stats->>'songs_featured')::int, 0) + 1)
      )
      WHERE id = v_submitter_id;
    END IF;
  ELSE
    SELECT * INTO v_submission_record
    FROM public.submissions
    WHERE status = 'queued'
    ORDER BY submitted_at ASC
    LIMIT 1;

    IF FOUND THEN
      v_selected_song := v_submission_record.song;
      v_song_id := v_submission_record.song_id;
      v_submitter_id := v_submission_record.user_id;
      v_submitter_username := v_submission_record.submitter_username;
      v_submitter_display_name := v_submission_record.submitter_display_name;

      UPDATE public.submissions
      SET status = 'selected', selected_date = v_target_date
      WHERE id = v_submission_record.id;

      UPDATE public.users
      SET stats = jsonb_set(
        COALESCE(stats, '{}'::jsonb),
        '{songs_featured}',
        to_jsonb(COALESCE((stats->>'songs_featured')::int, 0) + 1)
      )
      WHERE id = v_submitter_id;
    ELSE
      SELECT * INTO v_fallback_record
      FROM public.editorial_fallback_pool
      WHERE used = false
      LIMIT 1;

      IF NOT FOUND THEN
        SELECT * INTO v_fallback_record
        FROM public.editorial_fallback_pool
        ORDER BY last_used_date ASC NULLS FIRST
        LIMIT 1;
      END IF;

      IF FOUND THEN
        v_selected_song := v_fallback_record.song;
        v_song_id := v_fallback_record.song->>'id';
        v_submitter_id := NULL;
        v_submitter_username := '365editorial';
        v_submitter_display_name := '365 Editorial';

        UPDATE public.editorial_fallback_pool
        SET used = true, last_used_date = v_target_date
        WHERE id = v_fallback_record.id;
      ELSE
        RAISE EXCEPTION 'Critical: No community submissions or fallback songs available for release.';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.daily_songs (
    id, date, day_number, song_id, song, submitter_id, submitter_username, submitter_display_name, status, published_at
  ) VALUES (
    v_target_date_str, v_target_date, v_next_day_number, v_song_id, v_selected_song, v_submitter_id, v_submitter_username, v_submitter_display_name, 'published', now()
  )
  ON CONFLICT (id) DO UPDATE SET
    song = EXCLUDED.song,
    song_id = EXCLUDED.song_id,
    submitter_id = EXCLUDED.submitter_id,
    submitter_username = EXCLUDED.submitter_username,
    submitter_display_name = EXCLUDED.submitter_display_name,
    status = 'published',
    published_at = now();

  UPDATE public.config
  SET
    last_day_number = GREATEST(COALESCE(last_day_number, 0), v_next_day_number),
    updated_at = now()
  WHERE id = 'app';

  RETURN jsonb_build_object(
    'success', true,
    'alreadyPublished', false,
    'date', v_target_date_str,
    'dayNumber', v_next_day_number,
    'song', v_selected_song,
    'submitterId', v_submitter_id,
    'submitterUsername', v_submitter_username
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.execute_daily_release(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_daily_release(DATE) TO service_role;

-- 6. Validate inputs on report_item()
CREATE OR REPLACE FUNCTION public.report_item(
  p_target_type TEXT,
  p_target_id TEXT,
  p_reason TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB AS $$
DECLARE
  v_report_id UUID;
BEGIN
  IF p_target_type NOT IN ('song', 'user') THEN
    RAISE EXCEPTION 'Invalid report target type.';
  END IF;

  IF p_reason IS NULL OR length(trim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'Please provide a reason for this report.';
  END IF;

  INSERT INTO public.reports (
    reporter_id, target_type, target_id, reason, notes, status
  ) VALUES (
    auth.uid(),
    p_target_type,
    left(COALESCE(NULLIF(trim(p_target_id), ''), 'unknown'), 200),
    left(trim(p_reason), 500),
    NULLIF(left(trim(COALESCE(p_notes, '')), 500), ''),
    'pending'
  )
  RETURNING id INTO v_report_id;

  RETURN jsonb_build_object('success', true, 'reportId', v_report_id);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;
