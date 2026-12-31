import "server-only";

import { auth } from ".";

// What src/app/api/auth/[...all]/route.ts exports. Here, because no import path
// may hold the brackets of that folder's name, so no test could import that file.
const handle = (request: Request) => auth.handle(request);

export {
  handle as DELETE,
  handle as GET,
  handle as HEAD,
  handle as OPTIONS,
  handle as PATCH,
  handle as POST,
  handle as PUT,
};
