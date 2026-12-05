import { stableId, type Action, type Draft } from "./domain.ts";
import { sellerUrl } from "./marketplace.ts";

export type ExecutionCapability = { direct: boolean; reason: string; approval: boolean; manualUrl?: string };
const unsupported = (manualUrl?: string): ExecutionCapability => ({
  direct: false, approval: true, manualUrl, reason: "Open Fiverr to apply this change. The documented seller API does not expose this operation.",
});
export function sellerCapabilities(advertised: string[], account?: { inboxEnabled: boolean; replyEnabled: boolean; ordersEnabled: boolean }) {
  return [
    { name: "Public profile", mode: advertised.includes("get_seller_profile") ? "supported" : "unverified", tool: "get_seller_profile" },
    { name: "Public gigs", mode: advertised.includes("list_seller_gigs") ? "supported" : "unverified", tool: "list_seller_gigs" },
    { name: "Public comparison", mode: advertised.includes("find_freelancers") ? "supported" : "unverified", tool: "find_freelancers" },
    { name: "Publish or edit gigs, update profile, upload art and create custom offers", mode: "approval and manual" },
    { name: "Import buyer messages", mode: account?.inboxEnabled ? "connected" : "Fiverr API access required" },
    { name: "Send a reply to an imported buyer message", mode: account?.replyEnabled ? "approved replies" : "Fiverr API access required" },
    { name: "Read seller orders", mode: account?.ordersEnabled ? "connected" : "Fiverr API access required" },
    { name: "Analytics", mode: "CSV import" },
  ];
}
export interface SellerExecutionAdapter {
  capabilities: Record<Action, ExecutionCapability>;
  prepare(draft: Draft, approvedDigest: string | undefined): { draft: Draft; mode: "manual"; capability: ExecutionCapability };
  execute(action: Action): Promise<{ reference: string }>;
}

export class ManualSellerExecution implements SellerExecutionAdapter {
  capabilities: Record<Action, ExecutionCapability> = {
    "profile-edit": unsupported(sellerUrl),
    "gig-publish": unsupported("https://www.fiverr.com/seller_dashboard"),
    message: { direct: false, approval: true, manualUrl: "https://www.fiverr.com/inbox", reason: "Replies to imported buyer messages can use a connected and approved Fiverr account. Other replies are manual." },
    offer: unsupported("https://www.fiverr.com/inbox"),
    promotion: { direct: false, approval: true, reason: "Promotional posts are applied manually in approved channels." },
  };

  prepare(draft: Draft, approvedDigest: string | undefined) {
    if (approvedDigest !== stableId(draft)) throw new Error("Approve this draft version before exporting it.");
    return { draft, mode: "manual" as const, capability: this.capabilities[draft.action] };
  }

  async execute(action: Action): Promise<never> {
    throw new Error(this.capabilities[action].reason);
  }
}
