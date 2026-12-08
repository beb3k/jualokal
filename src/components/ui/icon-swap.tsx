// Adapted from 21st.dev Icon Swap (chanhdai):
// - https://21st.dev/@ncdai/components/icon-swap
import type { AnimatePresenceProps, HTMLMotionProps } from "motion/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { PropsWithChildren } from "react";

import { cn } from "@/lib/utils";

export function IconSwap(props: PropsWithChildren<AnimatePresenceProps>) {
  return <AnimatePresence initial={false} mode="popLayout" {...props} />;
}

export function IconSwapItem({
  className,
  ...props
}: HTMLMotionProps<"span">) {
  const reduced = useReducedMotion();

  return (
    <motion.span
      animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
      className={cn("inline-flex items-center justify-center", className)}
      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.45, filter: "blur(2px)" }}
      initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.45, filter: "blur(2px)" }}
      transition={
        reduced
          ? { duration: 0.01 }
          : {
              type: "spring",
              duration: 0.28,
              bounce: 0,
            }
      }
      {...props}
    />
  );
}

export default IconSwap;
