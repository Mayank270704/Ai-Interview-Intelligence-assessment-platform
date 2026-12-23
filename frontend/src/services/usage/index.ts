import { apiRequest } from "@/services/api/client";
import type { UsageStatus } from "@/services/api/types";

export function getUsageStatus(): Promise<UsageStatus> {
  return apiRequest<UsageStatus>("/usage");
}
