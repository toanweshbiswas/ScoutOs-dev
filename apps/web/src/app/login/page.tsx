import { devLogin } from "../actions";
import { LoginForm } from "@/components/forms";
import { devAuth } from "@/lib/env";

export default function Login() {
  return (
    <div className="login">
      <div className="card">
        <span className="logo" aria-hidden="true">mc</span>
        <h1>Sign in to Connection Signals</h1>
        <p className="muted" style={{ margin: 0 }}>See what changed across your LinkedIn network: new jobs, people leaving a role, promotions.</p>
        {devAuth() ? (
          <>
            <LoginForm action={devLogin} />
            <span className="small muted">Local development sign-in: any email, no password.</span>
          </>
        ) : (
          <p className="muted">Sign-in uses Supabase Auth in production.</p>
        )}
      </div>
    </div>
  );
}
