import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SignOutButton } from "@/features/auth/sign-out-button";
import { getSession } from "@/server/auth";

export const metadata: Metadata = { title: "Dashboard" };

// Read on every request: nothing here may use `use cache`.
async function Account() {
  const session = await getSession();
  if (!session) {
    redirect("/sign-in");
  }
  const { user, workspace } = session;

  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt>Name</dt>
        <dd>{user.name}</dd>
        <dt>Email</dt>
        <dd>{user.email}</dd>
        <dt>Workspace</dt>
        <dd>{workspace.name}</dd>
        <dt>Workspace id</dt>
        <dd className="font-mono" data-testid="workspace-id">
          {workspace.id}
        </dd>
      </dl>
      <SignOutButton />
    </>
  );
}

export default function DashboardPage() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
      <h1 className="text-3xl font-semibold tracking-tight">Dashboard</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <Account />
      </Suspense>
    </main>
  );
}
