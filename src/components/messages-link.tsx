import { Link } from "@tanstack/react-router";
import { getInboxUnreadCount } from "@/utils/chat";
import { useInboxValue } from "./use-inbox-value";

export function MessagesLink() {
  const { value: unread } = useInboxValue(getInboxUnreadCount);
  return (
    <Link
      className="button button-compact button-outline"
      to="/dashboard"
      search={{ mode: "messages" }}
      aria-label={unread ? `Messages, ${unread} unread conversations` : "Messages"}
    >
      Messages
      {!!unread && <span className="messages-unread">{unread}</span>}
    </Link>
  );
}
