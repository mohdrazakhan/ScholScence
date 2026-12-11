# SchoolSense request-signing rollout

## What this change enforces

- Protected Data API requests require an active, unrevoked session and its individual signing key. The database does not accept static client or token-derived fallback signatures.
- Public login, school lookup/profile, demo-lead submission and document verification remain public by design. Their database grants and validation still apply. Older deployments may require a compatibility signature for these public routes only.
- A writable transaction atomically consumes its nonce. Read-only transactions cannot record the nonce. Protected reads still enforce session, signature and timestamp. Do not advertise universal replay protection.
- These checks do not prove a request came from a browser or replace tenant/role checks, request-body authorization, or RLS. Storage APIs need their own policies.

## Rollout

1. Deploy the matching frontend to development. It signs protected calls with their per-session key. The tab retains the key across reloads; a tab without a key must sign in. A prior client session may need a fresh sign-in.
2. Confirm the environment has the existing request-signing baseline, including app_sessions, api_request_nonces, and the PostgREST pre-request hook. Back up the current SQL definitions before applying the narrow harden_request_signing.sql migration.
3. Apply the migration to the verified development project only. Confirm legitimate login, protected read, and logout with a synthetic account. Verify tenant permissions separately. Revoke any exposed test sessions.
4. Plan a same-origin backend for protected operations, with HttpOnly Secure session cookies, CSRF defenses, rate limiting, server-side role and tenant verification, and no browser access to privileged database credentials. Then close the old direct protected data path for browser-facing roles. Do not treat a browser header or CORS as authentication.

Local checks completed: TypeScript type check and disposable PostgreSQL tests covering valid sessions, anonymous access denial, invalid signatures, consumed nonces on writable requests, revocation, and expiry.
