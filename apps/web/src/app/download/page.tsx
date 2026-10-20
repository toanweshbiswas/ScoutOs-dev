import Link from "next/link";
import type { Metadata } from "next";

// Public page (no sign-in): the Mac app installer, from the latest GitHub release of the public releases repo
// (the app's own code stays private). Release a new version with `pnpm --filter desktop release`.
export const metadata: Metadata = { title: "Download SapienOs for Mac", description: "Install the SapienOs Mac app" };
export const revalidate = 600;

const REPO = process.env.DOWNLOADS_REPO || "toanweshbiswas/sapienos-releases";
const FILE = "SapienOs-mac-arm64.dmg";
const DOWNLOAD = `https://github.com/${REPO}/releases/latest/download/${FILE}`;

async function latest(): Promise<{ version: string; sizeMb: number; date: string } | null> {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { accept: "application/vnd.github+json" },
      next: { revalidate: 600 },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return null;
    const rel = (await r.json()) as { tag_name: string; published_at: string; assets: { name: string; size: number }[] };
    const asset = rel.assets.find((a) => a.name === FILE);
    if (!asset) return null;
    return {
      version: rel.tag_name.replace(/^v/, ""),
      sizeMb: Math.round(asset.size / 1048576),
      date: new Date(rel.published_at).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" }),
    };
  } catch {
    return null;
  }
}

export default async function Download() {
  const rel = await latest();
  return (
    <div className="login">
      <div className="card auth dl">
        <span className="logo" aria-hidden="true">S</span>
        <h1>SapienOs for Mac</h1>
        <p className="muted" style={{ margin: 0 }}>
          Keeps your LinkedIn network up to date: new jobs, people changing roles, promotions and who&apos;s starting something.
          The Mac app signs in to LinkedIn with your own account and syncs in the background.
        </p>
        {rel ? (
          <a className="btn dl-btn" href={DOWNLOAD}>
            Download for Mac
          </a>
        ) : (
          <p className="notice" style={{ margin: 0 }}>The installer isn&apos;t available right now. Try again in a few minutes.</p>
        )}
        <span className="small muted">
          {rel ? `Version ${rel.version} · ${rel.sizeMb} MB · ${rel.date} · ` : ""}For Macs with Apple silicon (M1 or newer)
        </span>

        <ol className="dl-steps">
          <li>
            <b>Open the downloaded file</b> and drag <b>SapienOs</b> into <b>Applications</b>.
          </li>
          <li>
            <b>Open SapienOs.</b> The first time, macOS says it can&apos;t check the app for malicious software (it isn&apos;t from the
            App Store). Click <b>Done</b>, then go to <b>System Settings → Privacy &amp; Security</b>, scroll down and click{" "}
            <b>Open Anyway</b>. You only do this once.
          </li>
          <li>
            <b>Continue with Google</b> to sign in. It opens your browser and brings you back to the app.
          </li>
          <li>
            Click <b>Sign in to LinkedIn</b> and log in with your own account. Your connections start syncing.
          </li>
        </ol>

        <span className="small muted">
          Not on a Mac, or prefer the browser? <Link href="/login">Use SapienOs on the web</Link>.
        </span>
      </div>
    </div>
  );
}
