import Link from "next/link";
import { headers } from "next/headers";
import { devLogin } from "@/app/actions";
import { LoginForm } from "./forms";
import { LocalDataSignedOut } from "./local-data";
import { devAuth, googleAuthConfigured, supabaseConfigured } from "@/lib/env";

const ERRORS: Record<string, string> = {
  denied: "Sign-in was cancelled.",
  expired: "That sign-in took too long or was already used. Try again.",
  unverified: "That account's email isn't verified.",
  not_allowed: "SapienOs is invite-only right now. Ask the admin to add your email.",
  suspended: "This account is suspended. Contact the admin.",
  failed: "Couldn't finish signing in. Try again.",
  setup: "Sign-in isn't set up on this server yet.",
};

// Log in and sign up are the same buttons (Supabase Auth): the first sign-in creates your account.
export async function AuthCard({ mode, error, next, signedOut }: { mode: "login" | "signup"; error?: string; next?: string; signedOut?: boolean }) {
  const ready = supabaseConfigured() || googleAuthConfigured();
  // The Mac app's window is Electron: no point offering it the Mac app.
  const inMacApp = /Electron\//.test((await headers()).get("user-agent") ?? "");
  const href = `/auth/google?${new URLSearchParams({ intent: mode, ...(next ? { next } : {}) })}`;
  return (
    <div className="login">
      {/* Signed out: delete any copy of an account's data kept on this device. */}
      <LocalDataSignedOut />
      <div className="card auth">
        <span className="logo" aria-hidden="true">S</span>
        {/* The Mac app opens here for anyone not signed in, new or returning: one welcome, one button. */}
        <h1>{inMacApp ? "Welcome to SapienOs" : mode === "signup" ? "Create your SapienOs account" : "Log in to SapienOs"}</h1>
        <p className="muted" style={{ margin: 0 }}>
          {inMacApp
            ? "Sign in with Google to get started. New here? The same button creates your account."
            : mode === "signup"
              ? "Keep up with your network: new jobs, people leaving a role, promotions and who's starting something."
              : "Welcome back. See what changed across your network. New here? Continue with Google creates your account."}
        </p>
        {signedOut && !error && (
          <p className="notice" role="status" style={{ margin: 0 }}>
            You're signed out.
          </p>
        )}
        {error && ERRORS[error] && (
          <div className="err" role="alert">
            {ERRORS[error]}
          </div>
        )}
        {ready ? (
          <a className="gbtn" href={href}>
            <GoogleG />
            {mode === "signup" ? "Sign up with Google" : "Continue with Google"}
          </a>
        ) : (
          <p className="notice" style={{ margin: 0 }}>
            Sign-in isn&apos;t set up yet. Set either <code>GOOGLE_CLIENT_ID</code> + <code>GOOGLE_CLIENT_SECRET</code> (direct Google),
            or <code>SUPABASE_URL</code> + <code>SUPABASE_PUBLISHABLE_KEY</code> + <code>DATABASE_URL</code> (Supabase), in <code>apps/web/.env.local</code>.
          </p>
        )}
        {/* Until Supabase is set up, the local no-password sign-in keeps you from being locked out. */}
        {!ready && devAuth() && (
          <>
            <LoginForm action={devLogin} />
            <span className="small muted">Temporary local sign-in, goes away once Supabase sign-in is set up.</span>
          </>
        )}
        {inMacApp ? (
          ready && <span className="small muted">Google opens in your browser, then brings you back here.</span>
        ) : (
          <span className="small muted auth-switch">
            {mode === "signup" ? (
              <>
                Already have an account? <Link href="/login">Log in</Link>
              </>
            ) : (
              <>
                New to SapienOs? <Link href="/signup">Create an account</Link>
              </>
            )}
          </span>
        )}
        {!inMacApp && (
          <span className="small muted">
            On a Mac? <Link href="/download">Get the Mac app</Link>: it syncs LinkedIn in the background.
          </span>
        )}
        <span className="small muted" style={{ fontSize: 11 }}>
          We only use your name, email and photo to sign you in.
        </span>
      </div>
    </div>
  );
}

// Google's "G" mark, as Google's sign-in button guidelines ask.
function GoogleG() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
