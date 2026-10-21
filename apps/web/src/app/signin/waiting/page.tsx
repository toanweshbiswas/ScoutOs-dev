import Link from "next/link";
import type { Metadata } from "next";

// Shown in the Mac app's window while Google sign-in happens in the browser (Google won't sign in inside an
// app window). When the browser hands back to the app, the app leaves this page on its own.
export const metadata: Metadata = { title: "Finish signing in" };

export default async function Waiting({ searchParams }: { searchParams: Promise<{ intent?: string }> }) {
  const intent = (await searchParams).intent === "signup" ? "signup" : "login";
  return (
    <div className="login">
      <div className="card auth">
        <span className="logo" aria-hidden="true">S</span>
        <h1>Finish signing in in your browser</h1>
        <p className="muted" style={{ margin: 0 }}>
          We opened Google in your browser. Pick your account there. When your browser asks to open <b>SapienOs</b>, click{" "}
          <b>Open</b>, and you&apos;ll land back here, signed in.
        </p>
        <div className="waiting" role="status">
          <span className="pulse" />
          Waiting for your browser…
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {/* The app catches /auth/google and opens the browser again, with a fresh sign-in. */}
          <a className="btn" href={`/auth/google?intent=${intent}`}>
            Open the browser again
          </a>
          <Link className="btn ghost" href="/login">
            Cancel
          </Link>
        </div>
        <span className="small muted">
          Browser didn&apos;t open, or you closed it? Click <b>Open the browser again</b>.
        </span>
      </div>
    </div>
  );
}
