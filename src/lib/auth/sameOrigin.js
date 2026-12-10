export function isSameOriginRequest(request) {
  const origin = request.headers.get("origin");
  const host = (request.headers.get("host") || "").toLowerCase();
  if (origin) {
    try {
      const url = new URL(origin);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        Boolean(host) &&
        url.host.toLowerCase() === host
      );
    } catch {
      return false;
    }
  }
  return request.headers.get("sec-fetch-site") === "same-origin";
}
