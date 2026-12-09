import { createServerFn } from "@tanstack/react-start";
import { countUnreadConversations, loadInbox } from "./inbox.server";
import type { ChatTarget } from "@/chat";
import { readChat, writeChat, listingQuestions, stopContact, recoverBlockedOrder } from "./chat.server";

function fields(input: unknown, allowed: string[]): Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !allowed.includes(key))
  )
    throw new Error("Invalid chat request.");
  return input as Record<string, unknown>;
}

function id(input: unknown) {
  if (typeof input !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(input))
    throw new Error("Invalid conversation.");
  return input;
}

function target(input: unknown): ChatTarget {
  const data = fields(input, ["kind", "id", "buyerId"]);
  if (data.kind !== "listing" && data.kind !== "order") throw new Error("Invalid conversation.");
  if (data.buyerId !== undefined && data.kind !== "listing") throw new Error("Invalid conversation.");
  return {
    kind: data.kind,
    id: id(data.id),
    ...(data.buyerId === undefined ? {} : { buyerId: id(data.buyerId) }),
  };
}

async function result<T>(operation: Promise<T>) {
  try {
    return { ok: true as const, value: await operation };
  } catch (error) {
    return {
      ok: false as const,
      message:
        error instanceof Error && !("code" in error)
          ? error.message
          : "Chat is unavailable. Please try again.",
    };
  }
}

export const getInboxUnreadCount = createServerFn({ method: "POST" }).handler(() => result(countUnreadConversations()));

export const getInbox = createServerFn({ method: "POST" }).handler(() => result(loadInbox()));

export const getChat = createServerFn({ method: "POST" })
  .validator(target)
  .handler(({ data }) => result(readChat(data)));

export const getListingQuestions = createServerFn({ method: "POST" })
  .validator(id)
  .handler(({ data }) => result(listingQuestions(data)));

export const sendChat = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const data = fields(input, ["target", "promptId", "text"]);
    const chat = target(data.target);
    if (typeof data.promptId === "string" && data.text === undefined)
      return { target: chat, message: { promptId: id(data.promptId) } };
    if (typeof data.text === "string" && data.promptId === undefined)
      return { target: chat, message: { text: data.text } };
    throw new Error("Choose one question or write one reply.");
  })
  .handler(({ data }) => result(writeChat(data.target, data.message)));

export const cancelBlockedOrder = createServerFn({ method: "POST" }).validator(target)
  .handler(({ data }) => result(recoverBlockedOrder(data)));

export const blockChatContact = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const data = fields(input, ["target", "report"]);
    const chat = target(data.target);
    if (data.report === undefined) return { target: chat, report: null };
    const report = fields(data.report, ["category", "description"]);
    if (report.category !== "immediate-physical-danger" && report.category !== "threat-or-harassment")
      throw new Error("Choose a report category.");
    if (
      typeof report.description !== "string" ||
      !report.description.trim() ||
      report.description.trim().length > 1000
    ) {
      throw new Error("Describe what happened in 1 to 1,000 characters.");
    }
    return {
      target: chat,
      report: { category: report.category, description: report.description.trim() },
    };
  })
  .handler(({ data }) => result(stopContact(data.target, data.report)));
