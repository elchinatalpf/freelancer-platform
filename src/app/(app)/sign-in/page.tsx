import type { Metadata } from "next";
import { Suspense } from "react";
import { SignInButtons } from "@/features/auth/sign-in-buttons";
import { auth } from "@/server/auth";

export const metadata: Metadata = { title: "Sign in" };

// The code from the address is never shown: anyone can write any code there.
function explain(error: string | string[]) {
  return error === "account_not_linked"
    ? "This email address already has an account with another provider. Sign in with that one."
    : "Signing in did not work. Please try again.";
}

async function SignIn({
  searchParams,
}: Pick<PageProps<"/sign-in">, "searchParams">) {
  const { error } = await searchParams;

  return (
    <>
      {error !== undefined && <p role="alert">{explain(error)}</p>}
      {auth.providers.length > 0 ? (
        <SignInButtons providers={auth.providers} />
      ) : (
        <p>Sign-in is not available yet.</p>
      )}
    </>
  );
}

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
      <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <SignIn searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
