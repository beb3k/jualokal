import * as React from "react";

import { cn } from "@/lib/utils";

export type LiquidGlassProps = React.ComponentProps<"div"> & {
  variant?: "clear" | "frosted";
  tint?: string;
  bezel?: number;
};

/**
 * Translucent glass surface backed by the Pond liquid-glass tokens in styles.css.
 */
function LiquidGlass({
  variant = "frosted",
  tint,
  bezel = 12,
  style,
  className,
  children,
  ...props
}: LiquidGlassProps) {
  const background =
    tint ?? (variant === "clear" ? "var(--glass-tint)" : "var(--glass-tint-frosted)");

  return (
    <div
      data-slot="liquid-glass"
      data-variant={variant}
      className={cn("jl-liquid-glass", className)}
      style={{
        background,
        backdropFilter: `blur(${bezel}px) saturate(1.5)`,
        WebkitBackdropFilter: `blur(${bezel}px) saturate(1.5)`,
        ...style,
      }}
      {...props}
    >
      {children}
    </div>
  );
}

export { LiquidGlass };
