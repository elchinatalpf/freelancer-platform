import { signOut } from "./actions";

export function SignOutButton() {
  return (
    <form action={signOut}>
      <button type="submit" className="rounded border px-4 py-2">
        Sign out
      </button>
    </form>
  );
}
