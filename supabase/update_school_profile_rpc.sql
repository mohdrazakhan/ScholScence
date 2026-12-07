-- ==============================================================================
-- School Profile & Logo Update RPC & Column Expansion
-- ==============================================================================

SET search_path = public, extensions;

-- 1. Ensure columns exist and have appropriate capacity in public.schools
ALTER TABLE public.schools ALTER COLUMN logo_url TYPE TEXT;
ALTER TABLE public.schools ALTER COLUMN address_line2 TYPE TEXT;

ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS affiliation_board TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS affiliation_number TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS affiliation TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS custom_board_name TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS udise_code TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS school_registration_number TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS starting_class TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS last_class TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS school_type TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS school_shift TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS established_year TEXT;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS motto TEXT;

-- 2. Update whoami() to properly select logo_url from schools
CREATE OR REPLACE FUNCTION public.whoami()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess jsonb;
  v_user RECORD;
  v_school RECORD;
  v_usr RECORD;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  SELECT id, email, phone, first_name, last_name, status, department, designation, custom_permissions
    INTO v_user FROM public.users WHERE id = (v_sess ->> 'user_id')::uuid;

  SELECT id, name, code, logo_url
    INTO v_school FROM public.schools WHERE id = nullif(v_sess ->> 'school_id', '')::uuid;

  SELECT coalesce(usr.custom_permissions, v_user.custom_permissions, '[]'::jsonb) as custom_permissions,
         coalesce(usr.department, v_user.department, '') as department,
         coalesce(usr.designation, v_user.designation, '') as designation
    INTO v_usr
    FROM public.user_school_roles usr
   WHERE usr.user_id = v_user.id AND (v_school.id IS NULL OR usr.school_id = v_school.id)
   LIMIT 1;

  RETURN jsonb_build_object(
    'valid', true,
    'user', jsonb_build_object(
      'id', v_user.id, 'email', v_user.email, 'phone', v_user.phone,
      'firstName', v_user.first_name, 'lastName', coalesce(v_user.last_name, ''),
      'status', v_user.status,
      'department', coalesce(v_usr.department, v_user.department, ''),
      'designation', coalesce(v_usr.designation, v_user.designation, ''),
      'customPermissions', coalesce(v_usr.custom_permissions, v_user.custom_permissions, '[]'::jsonb)
    ),
    'school', CASE WHEN v_school.id IS NULL THEN null ELSE
      jsonb_build_object('id', v_school.id, 'name', v_school.name, 'code', v_school.code, 'logoUrl', v_school.logo_url, 'logo_url', v_school.logo_url) END,
    'role', v_sess ->> 'role',
    'isSupportSession', coalesce((v_sess ->> 'is_support')::boolean, false)
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.whoami() TO anon, authenticated;

-- 3. Dedicated SECURITY DEFINER RPC to update school profile and logo atomically
CREATE OR REPLACE FUNCTION public.update_school_profile(
  p_school_data JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_logo TEXT;
  v_name TEXT;
  v_code TEXT;
  v_phone TEXT;
  v_email TEXT;
  v_address_line1 TEXT;
  v_address_line2 TEXT;
  v_city TEXT;
  v_state TEXT;
  v_postal_code TEXT;
  v_country TEXT;
  v_affiliation_board TEXT;
  v_affiliation_number TEXT;
  v_affiliation TEXT;
  v_motto TEXT;
  v_res RECORD;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT (public.is_platform_admin() OR public.is_staff_role()) THEN
    RAISE EXCEPTION 'Unauthorized to update school profile';
  END IF;

  IF public.is_platform_admin() AND (p_school_data ->> 'school_id' IS NOT NULL OR p_school_data ->> 'id' IS NOT NULL) THEN
    v_school_id := COALESCE(NULLIF(p_school_data ->> 'school_id', '')::uuid, NULLIF(p_school_data ->> 'id', '')::uuid);
  ELSE
    v_school_id := public.current_school_id();
  END IF;

  IF v_school_id IS NULL THEN
    RAISE EXCEPTION 'No school context found for user';
  END IF;

  v_logo := COALESCE(p_school_data ->> 'logo_url', p_school_data ->> 'logoUrl');
  v_name := NULLIF(TRIM(p_school_data ->> 'name'), '');
  v_code := NULLIF(TRIM(p_school_data ->> 'code'), '');
  v_phone := NULLIF(TRIM(p_school_data ->> 'phone'), '');
  v_email := NULLIF(TRIM(p_school_data ->> 'email'), '');
  v_address_line1 := NULLIF(TRIM(COALESCE(p_school_data ->> 'address_line1', p_school_data ->> 'addressLine1')), '');
  v_address_line2 := NULLIF(TRIM(COALESCE(p_school_data ->> 'address_line2', p_school_data ->> 'addressLine2')), '');
  -- If address_line2 was sent as stringified JSON, don't store raw JSON as address
  IF v_address_line2 IS NOT NULL AND v_address_line2 LIKE '{%' THEN
    v_address_line2 := NULL;
  END IF;
  v_city := NULLIF(TRIM(p_school_data ->> 'city'), '');
  v_state := NULLIF(TRIM(p_school_data ->> 'state'), '');
  v_postal_code := NULLIF(TRIM(COALESCE(p_school_data ->> 'postal_code', p_school_data ->> 'postalCode')), '');
  v_country := COALESCE(NULLIF(TRIM(p_school_data ->> 'country'), ''), 'India');
  v_affiliation_board := NULLIF(TRIM(COALESCE(p_school_data ->> 'affiliation_board', p_school_data ->> 'affiliationBoard')), '');
  v_affiliation_number := NULLIF(TRIM(COALESCE(p_school_data ->> 'affiliation_number', p_school_data ->> 'affiliationNumber')), '');
  v_affiliation := NULLIF(TRIM(p_school_data ->> 'affiliation'), '');
  v_motto := NULLIF(TRIM(COALESCE(p_school_data ->> 'motto', p_school_data ->> 'tagline')), '');

  UPDATE public.schools
     SET name = COALESCE(v_name, name),
         code = COALESCE(v_code, code),
         logo_url = CASE WHEN v_logo IS NOT NULL THEN v_logo ELSE logo_url END,
         phone = COALESCE(v_phone, phone),
         email = COALESCE(v_email, email),
         address_line1 = COALESCE(v_address_line1, address_line1),
         address_line2 = COALESCE(v_address_line2, address_line2),
         city = COALESCE(v_city, city),
         state = COALESCE(v_state, state),
         postal_code = COALESCE(v_postal_code, postal_code),
         country = COALESCE(v_country, country),
         affiliation_board = COALESCE(v_affiliation_board, affiliation_board),
         affiliation_number = COALESCE(v_affiliation_number, affiliation_number),
         affiliation = COALESCE(v_affiliation, affiliation),
         motto = COALESCE(v_motto, motto),
         metadata = COALESCE(metadata, '{}'::jsonb) || p_school_data,
         updated_at = NOW()
   WHERE id = v_school_id
  RETURNING * INTO v_res;

  RETURN jsonb_build_object(
    'success', true,
    'school', jsonb_build_object(
      'id', v_res.id,
      'name', v_res.name,
      'code', v_res.code,
      'logo_url', v_res.logo_url,
      'logoUrl', v_res.logo_url,
      'phone', v_res.phone,
      'email', v_res.email,
      'city', v_res.city,
      'state', v_res.state,
      'affiliation_board', v_res.affiliation_board,
      'affiliation_number', v_res.affiliation_number,
      'motto', v_res.motto
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_school_profile(JSONB) TO anon, authenticated;
