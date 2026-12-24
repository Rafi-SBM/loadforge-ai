export function controlApiUrl(
  path: string,
  base = process.env.NEXT_PUBLIC_CONTROL_URL || "",
) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${base.replace(/\/$/, "")}${normalizedPath}`;
}
