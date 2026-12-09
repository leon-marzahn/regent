import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";

export async function resolveRequestApiKeyId(apiKey) {
  if (!apiKey) return null;
  return (await getApiKeyByKey(apiKey))?.id ?? null;
}
