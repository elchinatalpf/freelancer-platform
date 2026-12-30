import { z } from "zod";

// The sign-in form. z.object drops every other field, so the visitor cannot
// choose where the sign-in leads (docs/specs/1.4.md).
export function signInSchema(providers: string[]) {
  return z.object({
    provider: z.string().refine((id) => providers.includes(id)),
  });
}
