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
      date:
        new Date(rel.published_at).toLocaleString("en-US", {
          day: "numeric",
          month: "short",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZone: "Asia/Kolkata",
        }) + " IST",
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
          {rel ? `Version ${rel.version} · ${rel.sizeMb} MB · Updated ${rel.date} · ` : ""}For Macs with Apple silicon (M1 or newer)
        </span>

        <ol className="dl-steps">
          <li>
            <b>Open the downloaded file</b> and drag <b>SapienOs</b> onto the <b>Applications</b> folder in that window.{" "}
            <b>Don&apos;t open it from the installer window</b>: macOS keeps blocking it there. Then eject the installer.
          </li>
          <li>
            <b>Open SapienOs from Applications.</b> The first time, macOS says it could not verify SapienOs (it isn&apos;t from the App
            Store). Click <b>Done</b>, then right away open <b>System Settings → Privacy &amp; Security</b>, scroll to <b>Security</b> and
            click <b>Open Anyway</b>. You only do this once. (The button only shows for a while after macOS blocks the app; if
            it&apos;s not there, open SapienOs again first.)
          </li>
          <li>
            <b>Continue with Google</b> to sign in. It opens your browser and brings you back to the app.
          </li>
          <li>
            Click <b>Sign in to LinkedIn</b> and log in with your own account. Your connections start syncing.
          </li>
        </ol>

        <details className="dl-help">
          <summary>Still says it can&apos;t be opened?</summary>
          <p className="small muted" style={{ margin: "8px 0 6px" }}>
            Make sure SapienOs is in Applications, then open <b>Terminal</b>, paste this and press Return. It removes the
            &quot;downloaded from the internet&quot; flag from SapienOs only. Then open SapienOs again.
          </p>
          <code className="dl-cmd">xattr -dr com.apple.quarantine /Applications/SapienOs.app</code>
        </details>

        <span className="small muted">
          Not on a Mac, or prefer the browser? <Link href="/login">Use SapienOs on the web</Link>.
        </span>
      </div>
    </div>
  );
}
