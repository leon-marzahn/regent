import { checkLock, getClientIp, recordFail } from "@/lib/auth/loginLimiter";
import { bearerFrom } from "@/lib/customerView/index.js";

export const CUSTOMER_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
  Vary: "Authorization",
};

export const CUSTOMER_UNAUTHORIZED = { error: "Invalid or unauthorized API key" };

export function customerReply(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CUSTOMER_HEADERS, ...extra },
  });
}

function redactBearer(message, bearer) {
  const text = String(message || "");
  return bearer ? text.split(bearer).join("[redacted]") : text;
}

let warnedUnknownIp = false;

export async function handleCustomerRoute(request, { errorMessage, logLabel, run }) {
  const ip = getClientIp(request);
  const bucket = ip && ip !== "unknown" ? `customer:${ip}` : null;
  if (!bucket && !warnedUnknownIp) {
    warnedUnknownIp = true;
    console.warn(
      "[customer-view] client IP unknown (not behind custom-server.js / TRUST_PROXY): failed-key lockout is off",
    );
  }
  const bearer = bearerFrom(request);
  try {
    const lock = bucket ? checkLock(bucket) : { locked: false };
    if (lock.locked) {
      return customerReply(
        429,
        { error: "Too many failed attempts. Try again later.", retryAfter: lock.retryAfter },
        { "Retry-After": String(lock.retryAfter) },
      );
    }
    return await run({
      bearer,
      unauthorized: () => {
        if (bucket) recordFail(bucket);
        return customerReply(401, CUSTOMER_UNAUTHORIZED, { "WWW-Authenticate": "Bearer" });
      },
    });
  } catch (error) {
    console.warn(
      `[customer-view] ${logLabel} failed:`,
      redactBearer(error?.message || error, bearer),
    );
    return customerReply(500, { error: errorMessage });
  }
}
