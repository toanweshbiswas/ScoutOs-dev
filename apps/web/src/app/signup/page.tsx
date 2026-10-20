import { redirect } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { sessionUserId } from "@/lib/auth";
import { db, one } from "@/lib/db";

export default async function Signup({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  // Already signed in (and the account exists): straight to the app.
  const uid = await sessionUserId();
  if (uid && (await one(await db(), "select 1 from auth.users where id = $1", [uid]))) redirect("/");
  return <AuthCard mode="signup" error={sp.error} />;
}
