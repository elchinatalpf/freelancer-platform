"use server";

// The two Server Actions that call no requireWorkspace() (ADR 4): sign-in only
// sends the visitor to a configured provider, and sign-out ends only the
// caller's own session. Both always end in a redirect, so neither returns an
// ActionResult (ADR 7).
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { signInSchema } from "@/contracts/auth";
import { auth } from "@/server/auth";

const FAILED = "/sign-in?error=unexpected";

export async function signIn(formData: FormData) {
  const parsed = signInSchema(auth.providers).safeParse({
    provider: formData.get("provider"),
  });
  let url = FAILED;
  if (parsed.success) {
    try {
      url = await auth.startSignIn(parsed.data.provider);
    } catch {
      // startSignIn has logged it.
    }
  }
  // Outside the try: redirect() works by throwing.
  redirect(url);
}

export async function signOut() {
  let url = "/sign-in";
  try {
    await auth.endSession(await headers());
  } catch {
    // endSession has logged it.
    url = FAILED;
  }
  redirect(url);
}
