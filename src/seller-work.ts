import { MongoServerError } from "mongodb";
import { stableId, type Approval, type Draft, type Lead } from "./domain.ts";
import { SellerApiError, type FiverrSellerApi } from "./seller-api.ts";
import type { FiverrDelivery, Store } from "./store.ts";

export async function syncSellerInquiries(store: Pick<Store, "leads">, seller: FiverrSellerApi, signal?: AbortSignal) {
  const result = await seller.inquiries(signal);
  let imported = 0;
  for (const lead of result.leads) {
    signal?.throwIfAborted();
    const { _id, addedAt, status, ...facts } = lead;
    const saved = await store.leads.updateOne({ _id }, { $setOnInsert: { addedAt, status }, $set: facts }, { upsert: true });
    imported += saved.upsertedCount;
    await store.leads.updateMany({ _id: { $ne: _id }, "fiverrReply.username": lead.fiverrReply!.username,
      publishedAt: { $lt: lead.publishedAt }, status: { $in: ["discovered", "qualified", "proposal-prepared", "approved"] } },
    { $set: { status: "superseded" } });
  }
  return { imported, checked: result.checked, failed: result.failed, found: result.leads.length };
}

export function approvedReply(draft: Draft, approval: Approval | undefined, lead: Lead | null) {
  const digest = stableId(draft);
  if (!approval || !["approved", "applied"].includes(approval.state) || approval.digest !== digest) {
    throw new SellerApiError("Approve the exact reply before sending it to Fiverr.", 409);
  }
  const anchor = draft.fiverrReply;
  if (draft.action !== "message" || !anchor || !draft.leadId || draft.leadId !== lead?._id || lead.source !== "fiverr-inbound" ||
    !lead.fiverrReply || stableId(anchor) !== stableId(lead.fiverrReply) || ["closed", "lost", "won", "superseded"].includes(lead.status)) {
    throw new SellerApiError("Only replies tied to a current, imported Fiverr buyer message can be sent here.", 409);
  }
  const content = draft.content.trim();
  if (!content || content.length > 2500) throw new SellerApiError("Fiverr replies must be between 1 and 2,500 characters.", 400);
  return { anchor, content, digest };
}

export async function deliverSellerReply(ledger: Store["fiverrDeliveries"], seller: Pick<FiverrSellerApi, "checkReply" | "sendReply">,
  draft: Draft, approval: Approval, lead: Lead | null) {
  const { anchor, content, digest } = approvedReply(draft, approval, lead);
  const _id = stableId(["seller-reply", anchor.username.toLowerCase(), anchor.messageId]);
  const previous = await ledger.findOne({ _id });
  if (previous) {
    if (previous.state === "sent" && previous.approvalId === approval._id && previous.digest === digest && previous.messageId) return previous.messageId;
    throw new SellerApiError(previous.state === "sent" ? "A reply was already sent to this message."
      : "A previous send may still be pending. Check the Fiverr inbox before replying.", 409);
  }
  if (approval.state !== "approved") throw new SellerApiError("This reply was already marked as used.", 409);
  await seller.checkReply(anchor);
  const reservation: FiverrDelivery = { _id, approvalId: approval._id, digest, state: "sending", startedAt: new Date().toISOString() };
  try { await ledger.insertOne(reservation); }
  catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) throw new SellerApiError("A reply to this message is already being processed.", 409);
    throw error;
  }
  try {
    const messageId = await seller.sendReply(anchor, content);
    await ledger.updateOne({ _id }, { $set: { state: "sent", messageId } });
    return messageId;
  } catch (error) {
    if (error instanceof SellerApiError && [400, 401, 403, 404, 409, 429].includes(error.status)) {
      await ledger.deleteOne({ _id, state: "sending" });
      throw error;
    }
    await ledger.updateOne({ _id, state: "sending" }, { $set: { state: "unknown" } }).catch(() => {});
    throw new SellerApiError("Delivery could not be confirmed. Open the Fiverr conversation to check whether it arrived.");
  }
}
