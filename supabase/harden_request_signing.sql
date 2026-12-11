-- Apply after api_request_signing.sql. Deploy the matching frontend first.
-- Existing tabs without a signing key must sign in again.
begin;

create or replace function public.verify_request_signature(
  p_session_id uuid default null,
  p_signing_secret text default null,
  p_raw_token text default null
)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  v_headers jsonb := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  v_method text := upper(coalesce(current_setting('request.method', true), ''));
  v_path text := regexp_replace(coalesce(current_setting('request.path', true), ''), '^/rest/v1', '');
  v_token text := nullif(v_headers ->> 'x-schoolsense-token', '');
  v_timestamp text := coalesce(v_headers ->> 'x-schoolsense-timestamp', '');
  v_nonce text := coalesce(v_headers ->> 'x-schoolsense-nonce', '');
  v_signature text := coalesce(v_headers ->> 'x-schoolsense-signature', '');
  v_target text := coalesce(v_headers ->> 'x-schoolsense-target', '');
  v_session_id uuid;
  v_secret text;
  v_nonce_hash text;
  v_canonical text;
  v_cache_key text;
begin
  -- These endpoints intentionally have no signed-in session. Grants and their
  -- own server-side validation still apply; no public signing key is trusted.
  if v_token is null and p_session_id is null and p_raw_token is null then
    return (v_method = 'POST' and v_path in (
      '/rpc/authenticate_user', '/rpc/search_schools', '/rpc/create_demo_lead', '/rpc/verify_issued_document'
    )) or (v_method in ('GET', 'HEAD') and v_path = '/school_public_profiles');
  end if;

  if v_token is null or (p_raw_token is not null and p_raw_token <> v_token)
      or v_method = '' or v_path = '' or v_target <> v_method || ':' || v_path
      or v_timestamp !~ '^[0-9]{1,12}$' or v_nonce !~ '^[a-f0-9]{32}$'
      or v_signature !~ '^[a-f0-9]{64}$' then
    return false;
  end if;

  if abs(extract(epoch from clock_timestamp())::bigint - v_timestamp::bigint) > 30 then
    return false;
  end if;

  -- Ignore caller-supplied signing secrets. Retrieve the key from the same
  -- active server-side session that authorizes the request.
  select s.id, s.signing_secret into v_session_id, v_secret
    from public.app_sessions s
   where s.token_hash = encode(digest(v_token, 'sha256'), 'hex')
     and s.revoked_at is null and s.expires_at > now()
     and (p_session_id is null or s.id = p_session_id)
   limit 1;
  if v_session_id is null or nullif(v_secret, '') is null then
    return false;
  end if;

  v_cache_key := v_session_id::text || ':' || v_nonce;
  if current_setting('request.ss_verified_nonce', true) = v_cache_key then
    return true;
  end if;

  v_canonical := v_timestamp || '.' || v_nonce || '.' || v_method || '.' || v_path;
  if v_signature <> encode(hmac(v_canonical::bytea, v_secret::bytea, 'sha256'), 'hex') then
    return false;
  end if;

  v_nonce_hash := encode(digest('ss_nonce:' || v_nonce, 'sha256'), 'hex');
  if exists (select 1 from public.api_request_nonces where nonce_hash = v_nonce_hash) then
    return false;
  end if;

  -- PostgREST read-only transactions cannot consume a nonce. They still
  -- require a valid session, signature and timestamp. Full read replay
  -- protection needs a gateway with a separate writable nonce store.
  if current_setting('transaction_read_only') <> 'on' then
    delete from public.api_request_nonces
     where created_at < clock_timestamp() - interval '2 minutes';
    insert into public.api_request_nonces (nonce_hash, session_id, created_at)
    values (v_nonce_hash, v_session_id, clock_timestamp())
    on conflict (nonce_hash) do nothing;
    if not found then
      return false;
    end if;
  end if;

  perform set_config('request.ss_verified_nonce', v_cache_key, true);
  return true;
end;
$$;

revoke all on function public.verify_request_signature(uuid, text, text) from public, anon, authenticated;

commit;
