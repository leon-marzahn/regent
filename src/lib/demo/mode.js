export function isDemoMode(env = process.env) {
  const raw = String(env?.REGENT_DEMO ?? "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true";
}
