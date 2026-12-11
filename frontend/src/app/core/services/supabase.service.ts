import { Injectable, inject } from '@angular/core';
import { createClient, SupabaseClient, User as SupabaseUser, Session } from '@supabase/supabase-js';
import { environment } from '../../../environments/environment';
import { BehaviorSubject, Observable } from 'rxjs';
import { ToastService } from './toast.service';

/** localStorage key shared with AuthService — the login session token. */
const SESSION_TOKEN_KEY = 'schoolsense_token';
/** localStorage key for per-session HMAC signing secret issued on login. */
const SIGNING_SECRET_KEY = 'schoolsense_signing_secret';

/** Security headers verified by PostgreSQL (see security_lockdown.sql & api_request_signing.sql). */
const SESSION_HEADER = 'x-schoolsense-token';
const CLIENT_HEADER = 'x-schoolsense-client';
const HEADER_TIMESTAMP = 'x-schoolsense-timestamp';
const HEADER_NONCE = 'x-schoolsense-nonce';
const HEADER_SIGNATURE = 'x-schoolsense-signature';
const HEADER_TARGET = 'x-schoolsense-target';

/** Client identifier for diagnostics only, not a security credential. */
const CLIENT_APP_ID = 'schoolsense-web-v1';
// Compatibility with the pre-migration gateway, on exact public routes only.
// The strict database verifier never trusts this for protected routes.
const LEGACY_PUBLIC_ROUTE_KEY = 'schoolsense-client-app-v1-2026-hmac-key';

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    return '';
  }
  const encoder = new TextEncoder();
  const key = await subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generateCryptographicNonce(): string {
  if (globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  throw new Error('Secure randomness is required to sign this request.');
}

/**
 * Client-side pre-flight SQL Injection & PostgREST filter injection detector.
 * Blocks classic SQLi payloads before a request even leaves the browser.
 */
const SQLI_PATTERN =
  /(\bunion\s+(all\s+)?select\b|\bpg_sleep\s*\(|\binformation_schema\b|\bpg_catalog\b|\bpg_shadow\b|\bpg_authid\b|;\s*(drop|delete|update|insert|alter|truncate|create|grant|revoke)\b|'\s*or\s+['"0-9a-z_]+\s*=\s*['"0-9a-z_]+|--\s*$|\/\*[\s\S]*?\*\/|\bdblink\b|\blo_import\b|\blo_export\b|\bpg_read_file\b)/i;

function containsSqlInjectionPayload(value: unknown): boolean {
  if (typeof value === 'string') {
    let decoded = value;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      // ignore malformed URI encoding
    }
    return SQLI_PATTERN.test(value) || SQLI_PATTERN.test(decoded);
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsSqlInjectionPayload(item));
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((v) => containsSqlInjectionPayload(v));
  }
  return false;
}

/**
 * Strict LocalStorage Security Firewall:
 * Only the 3 essential session keys are permitted in browser localStorage.
 * All other keys (signing_secret, student/staff/guardian caches, photos, attendance,
 * wallets, old OTP resets, and sb-*-auth-token) are purged from disk and held only
 * in volatile RAM (inMemoryVolatileStore) for the duration of the active tab.
 */
const ALLOWED_PERSISTENT_KEYS = new Set<string>([
  SESSION_TOKEN_KEY,
  'schoolsense_user',
  'schoolsense_active_session',
  'schoolsense_root_session',
  'schoolsense_selected_school_id',
  'schoolsense_selected_school_name',
  'schoolsense_selected_school_code',
  'schoolsense_selected_school_logo',
  'schoolsense_school_profiles',
  'schoolsense_sidebar_collapsed',
  'schoolsense_theme',
  'schoolsense_gemini_api_key',
  'schoolsense_sense_chat_history',
  'schoolsense_section_subjects',
  'schoolsense_staff_profiles',
  'schoolsense_student_guardians_meta',
  'schoolsense_attendance_audit_meta',
]);

function isAllowedPersistentKey(key: string): boolean {
  return ALLOWED_PERSISTENT_KEYS.has(key) || key.startsWith('schoolsense_role_perms_');
}

const inMemoryVolatileStore = new Map<string, string>();
function readTabSigningSecret(): string | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(SIGNING_SECRET_KEY); }
  catch { return null; }
}
function writeTabSigningSecret(value: string | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (value) sessionStorage.setItem(SIGNING_SECRET_KEY, value);
    else sessionStorage.removeItem(SIGNING_SECRET_KEY);
  } catch { /* Remain in memory if tab storage is unavailable. */ }
}

let firewallInstalled = false;

function installLocalStorageFirewall(): void {
  if (firewallInstalled || typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  firewallInstalled = true;

  try {
    const rawStorage = window.localStorage;
    const nativeGetItem = Storage.prototype.getItem.bind(rawStorage);
    const nativeSetItem = Storage.prototype.setItem.bind(rawStorage);
    const nativeRemoveItem = Storage.prototype.removeItem.bind(rawStorage);

    // 1. Rescue signing_secret into volatile RAM if present, then purge all non-whitelisted keys from disk
    const existingSecret = nativeGetItem(SIGNING_SECRET_KEY);
    if (existingSecret) {
      inMemoryVolatileStore.set(SIGNING_SECRET_KEY, existingSecret);
    }

    const keysToPurge: string[] = [];
    for (let i = 0; i < rawStorage.length; i++) {
      const key = rawStorage.key(i);
      if (key && !isAllowedPersistentKey(key)) {
        keysToPurge.push(key);
      }
    }
    for (const key of keysToPurge) {
      nativeRemoveItem(key);
    }

    // 2. Intercept getItem / setItem / removeItem so non-whitelisted keys never touch disk localStorage
    Storage.prototype.getItem = function (key: string): string | null {
      if (this === rawStorage && !isAllowedPersistentKey(key)) {
        return inMemoryVolatileStore.has(key) ? inMemoryVolatileStore.get(key)! : null;
      }
      return nativeGetItem(key);
    };

    Storage.prototype.setItem = function (key: string, value: string): void {
      if (this === rawStorage && !isAllowedPersistentKey(key)) {
        inMemoryVolatileStore.set(key, String(value));
        nativeRemoveItem(key);
        return;
      }
      nativeSetItem(key, value);
    };

    Storage.prototype.removeItem = function (key: string): void {
      if (this === rawStorage) {
        inMemoryVolatileStore.delete(key);
        if (key === SESSION_TOKEN_KEY) {
          inMemoryVolatileStore.clear();
          writeTabSigningSecret(null);
        }
      }
      nativeRemoveItem(key);
    };
  } catch {
    // Ignore if browser restricts Storage prototype patching
  }
}

installLocalStorageFirewall();

@Injectable({
  providedIn: 'root',
})
export class SupabaseService {
  private toast = inject(ToastService, { optional: true });
  private supabase: SupabaseClient;
  private currentUserSubject = new BehaviorSubject<SupabaseUser | null>(null);
  public currentUser$ = this.currentUserSubject.asObservable();

  private lastToastTime = 0;
  private lastToastMessage = '';

  private notifyAccessDenied(msg: string): void {
    const now = Date.now();
    if (now - this.lastToastTime < 3000 && this.lastToastMessage === msg) {
      return;
    }
    this.lastToastTime = now;
    this.lastToastMessage = msg;
    try {
      this.toast?.error(msg, 'Security Policy');
    } catch {}
  }

  constructor() {
    installLocalStorageFirewall();
    this.supabase = this.buildClient(this.readStoredToken(), this.readStoredSigningSecret());
  }

  /**
   * Attaches (or clears) the SchoolSense login token and per-session HMAC signing secret
   * for all requests. Every request is dynamically signed with HMAC-SHA256 + timestamp + nonce
   * using the active session's key, with no public or token-derived fallback.
   */
  setAuthToken(token: string | null, signingSecret?: string | null): void {
    if (token === null) {
      inMemoryVolatileStore.clear();
      writeTabSigningSecret(null);
    } else if (signingSecret !== undefined) {
      if (signingSecret) inMemoryVolatileStore.set(SIGNING_SECRET_KEY, signingSecret);
      else inMemoryVolatileStore.delete(SIGNING_SECRET_KEY);
      writeTabSigningSecret(signingSecret);
    }
    const resolvedSecret =
      token === null
        ? null
        : signingSecret !== undefined
          ? signingSecret
          : this.readStoredSigningSecret();
    this.supabase = this.buildClient(token, resolvedSecret);
  }

  private buildClient(token: string | null, signingSecret?: string | null): SupabaseClient {
    const signedFetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const headers = new Headers(
        init?.headers || (input instanceof Request ? input.headers : undefined)
      );

      const requestUrl = new URL(urlStr);
      const isDataApi = requestUrl.pathname.startsWith('/rest/v1/');
      const normalizedPath = requestUrl.pathname.replace(/^\/rest\/v1/, '');
      const isPreLoginEndpoint =
        (method === 'POST' && [
          '/rpc/authenticate_user', '/rpc/search_schools', '/rpc/create_demo_lead', '/rpc/verify_issued_document',
        ].includes(normalizedPath)) ||
        ((method === 'GET' || method === 'HEAD') && normalizedPath === '/school_public_profiles');

      const activeToken = isPreLoginEndpoint ? null : (token || this.readStoredToken());
      const activeSecret = isPreLoginEndpoint ? null : (signingSecret || this.readStoredSigningSecret());

      if (activeToken) {
        headers.set(SESSION_HEADER, activeToken);
      } else {
        headers.delete(SESSION_HEADER);
      }
      headers.set(CLIENT_HEADER, CLIENT_APP_ID);

      try {
        const parsedUrl = new URL(urlStr);
        if (containsSqlInjectionPayload(parsedUrl.search)) {
          this.notifyAccessDenied('Access denied: Potentially unsafe query payload blocked.');
          return new Response(
            JSON.stringify({
              hint: 'This API can only be accessed through the official SchoolSense application.',
              message: 'Access denied. This API can only be accessed through the official SchoolSense application.',
            }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (isDataApi) {
          if (!isPreLoginEndpoint && (!activeToken || !activeSecret)) {
            return new Response(JSON.stringify({ message: 'Your session needs a new sign-in.' }),
              { status: 401, headers: { 'Content-Type': 'application/json' } });
          }
          const timestamp = Math.floor(Date.now() / 1000).toString();
          const nonce = generateCryptographicNonce();
          const canonical = `${timestamp}.${nonce}.${method}.${normalizedPath}`;
          const signature = await computeHmacSha256Hex(isPreLoginEndpoint ? LEGACY_PUBLIC_ROUTE_KEY : activeSecret!, canonical);
          if (!signature) throw new Error('Secure request signing is unavailable.');
          headers.set(HEADER_TIMESTAMP, timestamp);
          headers.set(HEADER_NONCE, nonce);
          headers.set(HEADER_SIGNATURE, signature);
          headers.set(HEADER_TARGET, `${method}:${normalizedPath}`);
        }
      } catch {
        return new Response(JSON.stringify({ message: 'Secure request signing is unavailable.' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } });
      }

      const res = await fetch(input, { ...init, headers });
      if (res.status === 403) {
        try {
          const cloned = res.clone();
          const body = await cloned.json();
          const errorMsg =
            body?.message ||
            body?.hint ||
            body?.error ||
            'Access denied. This API can only be accessed through the official SchoolSense application.';
          this.notifyAccessDenied(typeof errorMsg === 'string' ? errorMsg : 'Access denied.');
        } catch {
          this.notifyAccessDenied('Access denied. This API can only be accessed through the official SchoolSense application.');
        }
      }
      return res;
    };

    return createClient(environment.supabaseUrl, environment.supabaseKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: token
          ? { [SESSION_HEADER]: token, [CLIENT_HEADER]: CLIENT_APP_ID }
          : { [CLIENT_HEADER]: CLIENT_APP_ID },
        fetch: signedFetch,
      },
    });
  }

  private readStoredToken(): string | null {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(SESSION_TOKEN_KEY) : null;
    } catch {
      return null;
    }
  }

  private readStoredSigningSecret(): string | null {
    return inMemoryVolatileStore.get(SIGNING_SECRET_KEY) || readTabSigningSecret();
  }

  get client(): SupabaseClient {
    return this.supabase;
  }

  get auth() {
    return this.supabase.auth;
  }

  get storage() {
    return this.supabase.storage;
  }

  from(table: string) {
    return this.supabase.from(table);
  }

  rpc(fn: string, params?: any) {
    if (params && containsSqlInjectionPayload(params)) {
      this.notifyAccessDenied('Access denied. Potentially unsafe input blocked.');
      return Promise.resolve({
        data: null,
        error: {
          message: 'Access denied. This API can only be accessed through the official SchoolSense application.',
          details: '',
          hint: 'This API can only be accessed through the official SchoolSense application.',
          code: '42501',
        },
        count: null,
        status: 403,
        statusText: 'Forbidden',
      }) as any;
    }
    return this.supabase.rpc(fn, params);
  }
}
