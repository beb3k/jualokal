import * as React from "react";

import { LiquidGlass } from "@/components/ui/liquid-glass";
import { cn } from "@/lib/utils";

type MessageFrom = "user" | "assistant";

type MessageContextValue = {
  from: MessageFrom;
  groupedWithPrev: boolean;
  groupedWithNext: boolean;
};

const MessageContext = React.createContext<MessageContextValue>({
  from: "assistant",
  groupedWithPrev: false,
  groupedWithNext: false,
});

/** A scrollable column of messages. */
function GlassMessageList({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="glass-message-list"
      role="log"
      aria-live="polite"
      className={cn("flex flex-col gap-2.5", className)}
      {...props}
    />
  );
}

/**
 * One chat message. `user` messages sit on the right in a Pond forest glass
 * bubble; `assistant` messages sit on the left on frosted cream glass.
 */
function GlassMessage({
  from = "assistant",
  avatar,
  name,
  footer,
  groupedWithPrev = false,
  groupedWithNext = false,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  from?: MessageFrom;
  avatar?: React.ReactNode;
  name?: React.ReactNode;
  footer?: React.ReactNode;
  groupedWithPrev?: boolean;
  groupedWithNext?: boolean;
}) {
  const mine = from === "user";
  return (
    <MessageContext.Provider value={{ from, groupedWithPrev, groupedWithNext }}>
      <div
        data-slot="glass-message"
        data-from={from}
        className={cn(
          "group/message flex max-w-full items-end gap-2",
          mine ? "flex-row-reverse self-end" : "self-start",
          groupedWithPrev ? "-mt-1.5" : "mt-0.5",
          className,
        )}
        {...props}
      >
        {avatar !== undefined ? (
          groupedWithNext ? (
            <span aria-hidden="true" className="size-7 shrink-0" />
          ) : (
            <GlassMessageAvatar>{avatar}</GlassMessageAvatar>
          )
        ) : null}
        <div
          className={cn(
            "flex min-w-0 flex-col gap-0.5",
            mine ? "items-end" : "items-start",
          )}
        >
          {name && !groupedWithPrev ? (
            <span className="px-3 text-[11.5px] font-medium text-[#42554b]">
              {name}
            </span>
          ) : null}
          {children}
          {footer ? (
            <span className="px-2.5 text-[11px] text-[#42554b]/80">{footer}</span>
          ) : null}
        </div>
      </div>
    </MessageContext.Provider>
  );
}

function GlassMessageAvatar({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  const src =
    typeof children === "string" && /^(https?:|\/|data:)/.test(children)
      ? children
      : null;
  return (
    <span
      data-slot="glass-message-avatar"
      className={cn(
        "grid size-7 shrink-0 place-items-center overflow-hidden rounded-full bg-[#edf7e5] text-[11px] font-semibold text-[#173c2b] ring-1 ring-[rgba(23,60,43,0.16)]",
        className,
      )}
      {...props}
    >
      {src ? (
        <img src={src} alt="" className="size-full object-cover" />
      ) : (
        children
      )}
    </span>
  );
}

/** The glass bubble with iPhone-like grouping corners and Pond forest tint. */
function GlassMessageContent({
  className,
  tint,
  ...props
}: React.ComponentProps<typeof LiquidGlass>) {
  const { from, groupedWithPrev, groupedWithNext } = React.useContext(MessageContext);
  const mine = from === "user";

  const cornerClass = mine
    ? cn(
        "origin-bottom-right text-[#fbfef8]",
        groupedWithPrev && "rounded-tr-[8px]",
        groupedWithNext ? "rounded-br-[8px]" : "rounded-br-[5px]",
      )
    : cn(
        "origin-bottom-left text-(--glass-foreground)",
        groupedWithPrev && "rounded-tl-[8px]",
        groupedWithNext ? "rounded-bl-[8px]" : "rounded-bl-[5px]",
      );

  return (
    <LiquidGlass
      data-slot="glass-message-content"
      variant={mine ? "clear" : "frosted"}
      tint={tint ?? (mine ? "var(--glass-tint-mine)" : undefined)}
      bezel={14}
      className={cn(
        "max-w-[min(30rem,82vw)] rounded-[20px] px-3.5 py-2 text-[14.5px] leading-[1.4] tracking-[-0.01em] break-words whitespace-pre-wrap",
        "motion-safe:animate-[opaline-glass-in_360ms_cubic-bezier(0.34,1.25,0.64,1)] [--glass-enter-scale:0.92] [--glass-enter-y:6px]",
        cornerClass,
        className,
      )}
      {...props}
    />
  );
}

/** Three bouncing dots while the other side is typing. */
function GlassMessageTyping({
  className,
  ...props
}: React.ComponentProps<typeof LiquidGlass>) {
  return (
    <LiquidGlass
      data-slot="glass-message-typing"
      role="status"
      aria-label="Typing"
      variant="frosted"
      bezel={12}
      className={cn(
        "flex h-9 w-fit items-center gap-1 self-start rounded-[20px] rounded-bl-[5px] px-3.5 text-(--glass-foreground)",
        className,
      )}
      {...props}
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="size-1.5 rounded-full bg-current opacity-60 motion-safe:animate-[opaline-typing_1.2s_ease-in-out_infinite]"
          style={{ animationDelay: `${i * 0.16}s` }}
        />
      ))}
    </LiquidGlass>
  );
}

export {
  GlassMessage,
  GlassMessageAvatar,
  GlassMessageContent,
  GlassMessageList,
  GlassMessageTyping,
  type MessageFrom,
};
