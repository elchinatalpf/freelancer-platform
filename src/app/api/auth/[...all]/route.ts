// Sign-in's Route Handler (ADR 4, ADR 6). Every method is exported, so that
// Next.js answers none by itself: by itself it would run GET for a HEAD.
// createAuth's handle() decides which two requests reach Better Auth.
export {
  DELETE,
  GET,
  HEAD,
  OPTIONS,
  PATCH,
  POST,
  PUT,
} from "@/server/auth/handlers";
