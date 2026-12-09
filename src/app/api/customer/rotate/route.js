import { isSameOriginRequest } from "@/lib/auth/sameOrigin.js";
import { rotateCustomerKey } from "@/lib/customerView/rotate.js";
import {
  CUSTOMER_UNAUTHORIZED,
  customerReply,
  handleCustomerRoute,
} from "@/lib/customerView/routeHelper.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  if (!isSameOriginRequest(request)) {
    return customerReply(403, { error: "Cross-origin requests are not allowed" });
  }
  return handleCustomerRoute(request, {
    logLabel: "rotate",
    errorMessage: "Couldn't rotate API key",
    run: async ({ bearer, unauthorized }) => {
      const outcome = await rotateCustomerKey(bearer);
      if (outcome.status === "unauthorized") return unauthorized();
      if (outcome.status === "conflict") {
        return customerReply(401, CUSTOMER_UNAUTHORIZED, { "WWW-Authenticate": "Bearer" });
      }
      if (outcome.status === "rate_limited") {
        return customerReply(
          429,
          { error: "Too many key rotations. Try again later.", retryAfter: outcome.retryAfter },
          { "Retry-After": String(outcome.retryAfter) },
        );
      }
      return customerReply(200, { key: outcome.key });
    },
  });
}
