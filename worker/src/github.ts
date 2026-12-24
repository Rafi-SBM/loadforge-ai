type OidcClaims = {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  repository?: string;
  repository_id?: string;
  ref?: string;
  job_workflow_ref?: string;
  workflow_ref?: string;
  workflow?: string;
  jti?: string;
  run_id?: string;
  sub?: string;
};
type Jwk = {
  kid: string;
  kty: string;
  alg: string;
  crv: string;
  x: string;
  y: string;
};
let jwks: { expires: number; keys: Jwk[] } | undefined;
const decode = (value: string) =>
  JSON.parse(new TextDecoder().decode(b64(value)));
const b64 = (value: string) => {
  const padded =
    value.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
};
export async function verifyGitHubOidc(
  token: string,
  expected: { repository: string; repositoryId?: string; audience?: string; workflow?: string; ref?: string },
) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed OIDC token");
  const header = decode(parts[0]) as { kid: string; alg: string };
  if (header.alg !== "RS256" || !header.kid)
    throw new Error("OIDC algorithm or key ID mismatch");
  const claims = decode(parts[1]) as OidcClaims;
  if (claims.iss !== "https://token.actions.githubusercontent.com")
    throw new Error("OIDC issuer mismatch");
  const audience = claims.aud;
  const requiredAudience = expected.audience || "loadforge-control";
  if (!(
    audience === requiredAudience ||
    (Array.isArray(audience) &&
      audience.includes(requiredAudience))
  ))
    throw new Error("OIDC audience mismatch");
  if (!claims.exp || claims.exp * 1000 < Date.now())
    throw new Error("OIDC token expired");
  if (!claims.jti) throw new Error("OIDC token ID missing");
  if (claims.repository !== expected.repository)
    throw new Error("OIDC repository mismatch");
  if (expected.repositoryId && claims.repository_id !== expected.repositoryId)
    throw new Error("OIDC repository ID mismatch");
  if (expected.ref && claims.ref !== expected.ref)
    throw new Error("OIDC ref mismatch");
  if (
    expected.workflow &&
    !(claims.job_workflow_ref || claims.workflow_ref || "").includes(
      `/.github/workflows/${expected.workflow}@`,
    )
  )
    throw new Error("OIDC workflow mismatch");
  if (!jwks || jwks.expires < Date.now()) {
    const response = await fetch(
      "https://token.actions.githubusercontent.com/.well-known/jwks",
    );
    jwks = {
      keys: ((await response.json()) as { keys: Jwk[] }).keys,
      expires: Date.now() + 3600000,
    };
  }
  const key = jwks.keys.find((item) => item.kid === header.kid);
  if (!key) throw new Error("OIDC signing key unavailable");
  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    key as JsonWebKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signature = b64(parts[2]);
  const valid = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    cryptoKey,
    signature,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new Error("OIDC signature invalid");
  return claims;
}
export async function dispatchWorkflow(
  token: string,
  repository: string,
  workflow: string,
  ref: string,
  inputs: Record<string, string>,
) {
  const response = await fetch(
    `https://api.github.com/repos/${repository}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "loadforge-control",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ref, inputs }),
    },
  );
  if (!response.ok)
    throw new Error(`GitHub dispatch failed (${response.status})`);
}
