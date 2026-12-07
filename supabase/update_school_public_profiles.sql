-- ==============================================================================
-- Migration: School Public Profiles & Logo Fix
-- Preserves existing table & view structure without column position conflict.
-- ==============================================================================

SET search_path = public, extensions;

-- 1. Safely replace school_public_profiles view by dropping it first
-- (PostgreSQL error 42P16 occurs when column order changes in CREATE OR REPLACE VIEW)
DROP VIEW IF EXISTS public.school_public_profiles CASCADE;

CREATE VIEW public.school_public_profiles
WITH (security_invoker = false) AS
  SELECT 
    s.id,
    s.name,
    s.code,
    s.city,
    s.state,
    s.logo_url,
    s.affiliation_board,
    s.affiliation,
    s.motto,
    s.status,
    s.subdomain,
    -- Additional public institutional contact details
    s.phone,
    s.email,
    s.address_line1,
    s.address_line2,
    s.postal_code,
    s.country
  FROM public.schools s
  WHERE s.deleted_at IS NULL
    AND s.status = 'ACTIVE'
    AND s.code <> 'PLATFORM';

COMMENT ON VIEW public.school_public_profiles IS
  'Public school profile information for login page branding (name, logo, city, address, contact).';

REVOKE ALL ON public.school_public_profiles FROM PUBLIC;
GRANT SELECT ON public.school_public_profiles TO anon, authenticated;


-- 2. Safely replace search_schools function
DROP FUNCTION IF EXISTS public.search_schools(TEXT);

CREATE OR REPLACE FUNCTION public.search_schools(p_query TEXT)
RETURNS TABLE (
  id UUID,
  name VARCHAR(200),
  code VARCHAR(50),
  city VARCHAR(100),
  state VARCHAR(100),
  logo_url TEXT,
  phone VARCHAR(20),
  email VARCHAR(255),
  address_line1 VARCHAR(255),
  affiliation_board VARCHAR(100),
  affiliation TEXT,
  motto TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_cleaned TEXT;
BEGIN
  v_cleaned := TRIM(COALESCE(p_query, ''));

  IF LENGTH(v_cleaned) < 2 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT 
    s.id,
    s.name,
    s.code,
    s.city,
    s.state,
    s.logo_url,
    s.phone,
    s.email,
    s.address_line1,
    s.affiliation_board,
    s.affiliation,
    s.motto
  FROM public.schools s
  WHERE s.status = 'ACTIVE'
    AND UPPER(s.code) != 'PLATFORM'
    AND (
      s.name ILIKE '%' || v_cleaned || '%'
      OR s.code ILIKE '%' || v_cleaned || '%'
      OR s.city ILIKE '%' || v_cleaned || '%'
    )
  ORDER BY 
    CASE WHEN s.name ILIKE v_cleaned || '%' THEN 1 ELSE 2 END,
    s.name ASC
  LIMIT 8;
END;
$$;

GRANT EXECUTE ON FUNCTION public.search_schools(TEXT) TO anon, authenticated;


-- 3. Set the official emblem logo and public details for Delhi Heritage Academy
DO $$
DECLARE
  v_logo_svg TEXT;
BEGIN
  -- High-contrast emblem logo for Delhi Heritage Academy
  v_logo_svg := 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><defs><linearGradient id="shieldGrad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%23312e81"/><stop offset="100%" stop-color="%231e1b4b"/></linearGradient><linearGradient id="goldGrad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%23fbbf24"/><stop offset="100%" stop-color="%23d97706"/></linearGradient></defs><path d="M64 8L108 24V64C108 92 88 114 64 122C40 114 20 92 20 64V24L64 8Z" fill="url(%23shieldGrad)" stroke="%23fbbf24" stroke-width="3"/><path d="M64 16L100 30V64C100 87 84 105 64 113C44 105 28 87 28 64V30L64 16Z" fill="none" stroke="%23fbbf24" stroke-width="1.2" stroke-dasharray="3,2"/><path d="M64 36L78 46V68L64 78L50 68V46L64 36Z" fill="url(%23goldGrad)"/><path d="M48 84C48 84 56 80 64 80C72 80 80 84 80 84C80 84 76 96 64 96C52 96 48 84 48 84Z" fill="%23ffffff"/><text x="64" y="63" font-family="serif" font-size="14" font-weight="900" fill="%231e1b4b" text-anchor="middle">DHA</text><text x="64" y="106" font-family="sans-serif" font-size="7" font-weight="800" fill="%23fbbf24" text-anchor="middle" letter-spacing="1.5">EST. 1998</text></svg>';

  UPDATE public.schools
     SET logo_url = v_logo_svg,
         phone = COALESCE(NULLIF(TRIM(phone), ''), '+91 11 2689 4400'),
         email = COALESCE(NULLIF(TRIM(email), ''), 'admissions@delhiheritage.edu.in'),
         address_line1 = COALESCE(NULLIF(TRIM(address_line1), ''), 'Plot 12, Institutional Area, Vasant Kunj'),
         city = COALESCE(NULLIF(TRIM(city), ''), 'New Delhi'),
         state = COALESCE(NULLIF(TRIM(state), ''), 'Delhi'),
         postal_code = COALESCE(NULLIF(TRIM(postal_code), ''), '110070'),
         affiliation_board = COALESCE(NULLIF(TRIM(affiliation_board), ''), 'CBSE'),
         affiliation = COALESCE(NULLIF(TRIM(affiliation), ''), 'Affiliated to CBSE • New Delhi (Affiliation # 2130842)'),
         motto = COALESCE(NULLIF(TRIM(motto), ''), 'Excellence in Education, Rooted in Values')
   WHERE UPPER(code) = 'DHA12'
      OR LOWER(name) LIKE '%delhi heritage academy%';
END;
$$;
