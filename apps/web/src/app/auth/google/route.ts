import { startSignIn } from "@/lib/signin";

// "Continue with Google", through Supabase Auth.
export const GET = (req: Request) => startSignIn("google", req);
