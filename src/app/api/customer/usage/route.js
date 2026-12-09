import { getCustomerUsage, resolveCustomerKey } from "@/lib/customerView/index.js";
import { customerReply, handleCustomerRoute } from "@/lib/customerView/routeHelper.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  return handleCustomerRoute(request, {
    logLabel: "usage",
    errorMessage: "Couldn't load usage",
    run: async ({ bearer, unauthorized }) => {
      const rec = await resolveCustomerKey(bearer);
      if (!rec) return unauthorized();
      return customerReply(200, await getCustomerUsage(rec));
    },
  });
}
