const encoder = new TextEncoder();
export function randomToken(bytes = 32) {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return [...value].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
export async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
export function safeCookie(token: string, maxAge = 604800, secure = true) {
  return `lf_session=${token}; HttpOnly;${secure ? " Secure;" : ""} SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}
export function transientCookie(
  name: string,
  value: string,
  maxAge = 600,
  secure = true,
) {
  return `${name}=${value}; HttpOnly;${secure ? " Secure;" : ""} SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}
export function cookieValue(request: Request, name: string) {
  return request.headers
    .get("cookie")
    ?.match(new RegExp(`(?:^|; )${name}=([^;]+)`))?.[1];
}
export function bearer(request: Request) {
  return request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
}
export function isExpired(value: string) {
  return Date.parse(value) <= Date.now();
}
export function verifyFixedTarget(url: string) {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === "demoshop" ||
      parsed.hostname === "api" ||
      parsed.hostname === "localhost"
    );
  } catch {
    return false;
  }
}
export async function pkceChallenge(verifier: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(verifier),
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
