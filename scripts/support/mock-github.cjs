// Test-only OAuth provider. Validate that the verifier matches the authorization challenge.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const actualFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (url === "https://github.com/login/oauth/access_token") {
    assert.equal(Boolean(options.dispatcher), Boolean(process.env.GITHUB_TOKEN_PROXY));
    const params = options.body;
    const code = /^profile-(\d+)-([A-Za-z0-9_-]{43})$/.exec(params.get("code"));
    const digest = createHash("sha256").update(params.get("code_verifier")).digest("base64url");
    if (!code || digest !== code[2] || params.get("redirect_uri") !== `${process.env.PUBLIC_ORIGIN}/api/auth/github/callback` ||
        params.get("client_id") !== process.env.GITHUB_CLIENT_ID || params.get("client_secret") !== process.env.GITHUB_CLIENT_SECRET) {
      return Response.json({ error: "invalid_grant" });
    }
    return Response.json({ access_token: `mock-provider-${code[1]}`, token_type: "bearer" });
  }
  if (url === "https://api.github.com/user") {
    assert.equal(options.dispatcher, undefined);
    const token = /^Bearer mock-provider-(\d+)$/.exec(options?.headers?.Authorization);
    if (!token) return new Response(null, { status: 401 });
    return Response.json({ id: Number(token[1]), login: `exam-user-${token[1]}` });
  }
  return actualFetch(url, options);
};
