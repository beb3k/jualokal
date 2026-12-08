// Adapted from 21st.dev Menu Toggle Icon (Efferd) and Menu Icon (Animate UI):
// - https://21st.dev/@shaban/components/menu-toggle-icon
// - https://21st.dev/@skyleen77/components/icons-menu
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export type MenuToggleIconProps = ComponentProps<"svg"> & {
  open: boolean;
  duration?: number;
  size?: number | string;
};

export function MenuToggleIcon({
  open,
  className,
  fill = "none",
  stroke = "currentColor",
  strokeWidth = 2.2,
  strokeLinecap = "round",
  strokeLinejoin = "round",
  duration = 360,
  size = 24,
  style,
  ...props
}: MenuToggleIconProps) {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        "shrink-0 transition-transform ease-in-out motion-reduce:transition-none",
        open && "-rotate-45",
        className,
      )}
      data-open={open ? "true" : "false"}
      data-slot="menu-toggle-icon"
      fill={fill}
      height={size}
      stroke={stroke}
      strokeLinecap={strokeLinecap}
      strokeLinejoin={strokeLinejoin}
      strokeWidth={strokeWidth}
      style={{
        transitionDuration: `${duration}ms`,
        ...style,
      }}
      viewBox="0 0 32 32"
      width={size}
      {...props}
    >
      <path
        className={cn(
          "transition-all ease-in-out motion-reduce:transition-none",
          open
            ? "[stroke-dasharray:20_300] [stroke-dashoffset:-32.42px]"
            : "[stroke-dasharray:12_63]",
        )}
        d="M27 10 13 10C10.8 10 9 8.2 9 6 9 3.5 10.8 2 13 2 15.2 2 17 3.8 17 6L17 26C17 28.2 18.8 30 21 30 23.2 30 25 28.2 25 26 25 23.8 23.2 22 21 22L7 22"
        style={{
          transitionDuration: `${duration}ms`,
        }}
      />
      <path d="M7 16 27 16" />
    </svg>
  );
}
