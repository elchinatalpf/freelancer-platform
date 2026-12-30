import { signIn } from "./actions";

// GitHub and Google get theirs in step 1.8.
const NAMES: Record<string, string> = { test: "the test provider" };

export function SignInButtons({ providers }: { providers: string[] }) {
  return providers.map((id) => (
    <form key={id} action={signIn}>
      <input type="hidden" name="provider" value={id} />
      <button type="submit" className="rounded border px-4 py-2">
        Sign in with {NAMES[id] ?? id}
      </button>
    </form>
  ));
}
