/* A fake OIDC provider over real HTTP: discovery, keys, the token endpoint and userinfo.
   It signs its tokens rather than being mocked out, so whatever a test forges must
   survive the actual protocol. Everything a test may vary is a field on what this returns. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { generateKeyPair, exportJWK, SignJWT } from "jose";

export async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No address");
  return `http://127.0.0.1:${addr.port}`;
}

export async function startFakeIssuer() {
  const keys = await generateKeyPair("RS256");
  const wrongKeys = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(keys.publicKey), kid: "test", alg: "RS256", use: "sig" };

  const provider = {
    /** The issuer, as discovery and the tokens state it. */
    url: "",
    /** Laid over the ID token's ordinary claims. */
    claims: {} as Record<string, unknown>,
    badSignature: false,
    endSession: undefined as string | undefined,
    discoveryReads: 0,
    clientAuthMethod: "client_secret_post",
    /** Claims served only from userinfo, as a provider that keeps its ID tokens minimal does. */
    userinfo: null as Record<string, unknown> | null,
    /** An OAuth error the token endpoint answers with, as a provider refusing the client does. */
    tokenRefusal: null as { error: string; error_description: string } | null,
    /** Codes the reader has been given, with the authorization request each one answers. */
    codes: new Map<string, URLSearchParams>(),
    close: () => { server.close(); },
  };

  const server = createServer(async (req, res) => {
    const { url: issuer, claims } = provider;
    res.setHeader("content-type", "application/json");
    if (req.url?.endsWith("/.well-known/openid-configuration")) {
      provider.discoveryReads++;
      res.end(JSON.stringify({ issuer, end_session_endpoint: provider.endSession,
        authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`, userinfo_endpoint: `${issuer}/userinfo`,
        response_types_supported: ["code"], subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: [provider.clientAuthMethod] }));
    } else if (req.url?.endsWith("/jwks")) res.end(JSON.stringify({ keys: [jwk] }));
    else if (req.url?.endsWith("/userinfo")) {
      if (req.headers.authorization !== "Bearer discard-me" || !provider.userinfo) { res.writeHead(401); res.end("{}"); return; }
      res.end(JSON.stringify(provider.userinfo));
    } else if (req.url?.endsWith("/token")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const params = new URLSearchParams(body);
      if (provider.clientAuthMethod === "client_secret_basic" && !req.headers.authorization?.startsWith("Basic ")) {
        res.writeHead(401); res.end("{}"); return;
      }
      if (provider.tokenRefusal) { res.writeHead(400); res.end(JSON.stringify(provider.tokenRefusal)); return; }
      const auth = provider.codes.get(params.get("code") ?? "");
      if (!auth) { res.writeHead(400); res.end("{}"); return; }
      provider.codes.delete(params.get("code")!);
      assert.equal(createHash("sha256").update(params.get("code_verifier")!).digest("base64url"), auth.get("code_challenge"));
      const token = await new SignJWT({ nonce: auth.get("nonce"), email: "reader@example.test", email_verified: true,
        name: "Reader", auth_time: Math.floor(Date.now() / 1000), ...claims })
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setSubject(String(claims.sub ?? "reader")).setIssuer(String(claims.iss ?? issuer))
        .setAudience(String(claims.aud ?? "khipu")).setIssuedAt()
        .setExpirationTime(typeof claims.exp === "number" ? claims.exp : "5m")
        .sign(provider.badSignature ? wrongKeys.privateKey : keys.privateKey);
      res.end(JSON.stringify({ access_token: "discard-me", token_type: "Bearer", id_token: token }));
    } else { res.writeHead(404); res.end("{}"); }
  });
  provider.url = await listen(server);
  return provider;
}
