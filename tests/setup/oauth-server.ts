// A stand-in for GitHub or Google, for the integration and e2e tests
// (docs/specs/1.4.md). Its sign-in page lets anyone be any user, so it listens on
// localhost only. It reports every email as verified and hands out an access, a
// refresh and an id token, so that the tests have something to miss.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

type Profile = { id: string; name: string; email: string };
type Tokens = {
  access_token: string;
  refresh_token: string;
  id_token: string;
};

const random = () => randomBytes(16).toString("hex");

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function readForm(request: IncomingMessage) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
  }
  return new URLSearchParams(body);
}

function signInPage(query: URLSearchParams) {
  const hidden = ["redirect_uri", "state"]
    .map(
      (name) =>
        `<input type="hidden" name="${name}" value="${escapeHtml(query.get(name) ?? "")}">`,
    )
    .join("");
  return `<!doctype html>
<html lang="en">
<title>Test provider</title>
<h1>Test provider</h1>
<form method="post" action="/authorize">
  ${hidden}
  <p><label>Id <input name="id" required></label></p>
  <p><label>Name <input name="name" required></label></p>
  <p><label>Email <input name="email" type="email" required></label></p>
  <button>Continue</button>
</form>
</html>`;
}

// Port 0 takes a free one.
export async function startOAuthServer(port = 0) {
  const codes = new Map<string, Profile>();
  const users = new Map<string, Profile>();
  // What the token endpoint handed out, for the tests.
  const issued: Tokens[] = [];

  const server = createServer(async (request, response) => {
    const send = (status: number, type: string, body: string) => {
      response.writeHead(status, { "content-type": type });
      response.end(body);
    };
    const json = (body: unknown) =>
      send(200, "application/json", JSON.stringify(body));

    // Unknown paths first: a browser also asks for /favicon.ico, and it has no
    // Authorization header.
    const url = new URL(request.url ?? "/", "http://localhost");
    const route = `${request.method} ${url.pathname}`;
    if (route === "GET /authorize") {
      send(200, "text/html; charset=utf-8", signInPage(url.searchParams));
    } else if (route === "POST /authorize") {
      const form = await readForm(request);
      const code = random();
      codes.set(code, {
        id: form.get("id") ?? "",
        name: form.get("name") ?? "",
        email: form.get("email") ?? "",
      });
      const back = new URL(form.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", form.get("state") ?? "");
      response.writeHead(302, { location: back.href });
      response.end();
    } else if (route === "POST /token") {
      const code = (await readForm(request)).get("code") ?? "";
      const profile = codes.get(code);
      // A code works once.
      codes.delete(code);
      if (!profile) {
        send(400, "application/json", '{"error":"invalid_grant"}');
        return;
      }
      const tokens = {
        access_token: random(),
        refresh_token: random(),
        id_token: random(),
      };
      issued.push(tokens);
      users.set(tokens.access_token, profile);
      json({ ...tokens, token_type: "Bearer", expires_in: 3600 });
    } else if (route === "GET /userinfo") {
      const token = request.headers.authorization?.replace("Bearer ", "");
      const profile = users.get(token ?? "");
      if (!profile) {
        send(401, "application/json", '{"error":"invalid_token"}');
        return;
      }
      json({ ...profile, email_verified: true });
    } else {
      send(404, "text/plain", "Not found");
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "localhost", resolve);
  });

  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    issued,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
