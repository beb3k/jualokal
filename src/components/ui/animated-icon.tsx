// Adapted from 21st.dev Animated Icon (000h by Cojeev, MIT license):
// https://21st.dev/@luv-jeri_c92deb60/components/animated-icon
// Adapted to render an SVG root element directly with Jualokal's tokens and Lucide-compatible props.
import { animate, motionValue, type Transition } from "motion";
import * as React from "react";
import { useSyncExternalStore } from "react";

import { cn } from "@/lib/utils";
import {
  ICON_DATA,
  ICON_RECIPES,
  type AnimatedIconName,
  type IconNode,
  type IconRecipe,
} from "./animated-icon-data";

export type IconMotion =
  | "auto"
  | "tremor"
  | "draw"
  | "spin"
  | "bounce"
  | "validation"
  | "pulse"
  | "none";

export type IconMotionEase =
  | "gentle"
  | "settle"
  | "linear"
  | readonly [number, number, number, number];

export type AnimatedIconProps = Omit<React.ComponentProps<"svg">, "children"> & {
  name: AnimatedIconName;
  size?: number | string;
  strokeWidth?: number | string;
  absoluteStrokeWidth?: boolean;
  color?: string;
  preset?: IconMotion;
  active?: boolean;
  amplitude?: number;
  duration?: number;
  ease?: IconMotionEase;
};

type IconMotionFrame = Record<
  string,
  { transform?: string; draw?: number; opacity?: number }
>;

const ICON_CONTROL_SELECTOR =
  'button,a[href],summary,[role="button"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],label';

const ICON_SURFACE_SELECTOR =
  ".jl-bento-card,.jl-hero-trust-chip,.jl-icon-chip,.buyer-confirm-icon";

const GENTLE_EASE = [0.22, 0.72, 0.22, 1] as const;
const SETTLE_EASE = [0.2, 0.65, 0.25, 1] as const;

let reducedMotionQuery: MediaQueryList | undefined;
const reducedMotionListeners = new Set<() => void>();

function notifyReducedMotion() {
  reducedMotionListeners.forEach((listener) => listener());
}

function getReducedMotionMedia(): MediaQueryList {
  reducedMotionQuery ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return reducedMotionQuery;
}

function subscribePreferences(listener: () => void) {
  const media = getReducedMotionMedia();
  if (!reducedMotionListeners.size) {
    media.addEventListener("change", notifyReducedMotion);
    document.addEventListener("visibilitychange", notifyReducedMotion);
  }
  reducedMotionListeners.add(listener);
  return () => {
    reducedMotionListeners.delete(listener);
    if (!reducedMotionListeners.size) {
      media.removeEventListener("change", notifyReducedMotion);
      document.removeEventListener("visibilitychange", notifyReducedMotion);
      reducedMotionQuery = undefined;
    }
  };
}

function readMotionPermitted() {
  if (typeof window === "undefined") return false;
  return (
    document.visibilityState === "visible" &&
    !getReducedMotionMedia().matches
  );
}

function serverMotionPermitted() {
  return false;
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): () => void {
  if (typeof ref === "function") {
    const cleanup = ref(value);
    return () => {
      if (typeof cleanup === "function") cleanup();
      else ref(null);
    };
  }
  if (ref && "current" in ref) {
    (ref as React.MutableRefObject<T | null>).current = value;
    return () => {
      (ref as React.MutableRefObject<T | null>).current = null;
    };
  }
  return () => {};
}

function createMotionLane(initial: number, render: (value: number) => void) {
  const value = motionValue(initial);
  const unsubscribe = value.on("change", render);
  let cancel = () => {};
  let generation = 0;

  const stop = () => {
    generation++;
    cancel();
    cancel = () => {};
    value.stop();
  };

  const jump = (target: number) => {
    stop();
    value.jump(target);
    render(target);
  };

  return {
    jump,
    to(target: number, transition: Transition, complete?: () => void) {
      stop();
      if (transition.duration === 0) {
        jump(target);
        complete?.();
        return;
      }
      const owner = generation;
      const controls = animate(value, target, {
        ...transition,
        onComplete: () => {
          if (generation === owner) complete?.();
        },
      });
      cancel = () => {
        controls.stop();
      };
    },
    stop,
    dispose: () => {
      stop();
      unsubscribe();
      value.destroy();
    },
  };
}

function getIconDirection(name: AnimatedIconName): readonly [number, number] {
  const x = name.includes("left") ? -1 : name.includes("right") ? 1 : 0;
  const y = name.includes("up") ? -1 : name.includes("down") ? 1 : 0;
  return [x, y];
}

function recipeFrame(
  recipe: IconRecipe,
  progress: number,
  amount: number,
): IconMotionFrame {
  const frame: IconMotionFrame = {};
  for (const motion of recipe.motions) {
    const delay = motion.delay ?? 0;
    const t = Math.max(0, Math.min(1, (progress - delay) / (1 - delay)));
    const pulse =
      (motion.waves
        ? Math.sin(Math.PI * t * motion.waves) * (1 - t)
        : Math.sin(Math.PI * t)) * amount;
    const [cx, cy] = motion.pivot ?? [12, 12];
    const transform: string[] = [];

    if (motion.move) {
      transform.push(
        `translate(${(motion.move[0] * pulse).toFixed(3)} ${(motion.move[1] * pulse).toFixed(3)})`,
      );
    }
    if (motion.rotate) {
      transform.push(
        `rotate(${(motion.rotate * (motion.turn ? t : pulse)).toFixed(3)} ${cx} ${cy})`,
      );
    }
    if (motion.scale) {
      const sx = Math.max(0.08, 1 + motion.scale[0] * pulse);
      const sy = Math.max(0.08, 1 + motion.scale[1] * pulse);
      transform.push(
        `translate(${cx} ${cy}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(${-cx} ${-cy})`,
      );
    }

    const targets = motion.parts === "glyph" ? (["glyph"] as const) : motion.parts;
    for (const part of targets) {
      const key = String(part);
      const existing = frame[key];
      frame[key] = {
        ...existing,
        ...(transform.length
          ? {
              transform: existing?.transform
                ? `${existing.transform} ${transform.join(" ")}`
                : transform.join(" "),
            }
          : {}),
        ...(motion.trace ? { draw: Math.min(1, t * 1.8) } : {}),
        ...(motion.opacity !== undefined
          ? { opacity: Math.max(0.15, Math.min(1, 1 + motion.opacity * pulse)) }
          : {}),
      };
    }
  }
  return frame;
}

function getIconMotionFrame(
  name: AnimatedIconName,
  progress: number,
  amplitude = 1,
): IconMotionFrame {
  const p = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 1;
  const amount = Number.isFinite(amplitude)
    ? Math.max(0, Math.min(3, amplitude))
    : 1;
  if (!amount) return {};
  return recipeFrame(ICON_RECIPES[name], p, amount);
}

function createIconMotionPainter(
  svg: SVGSVGElement,
  name: AnimatedIconName,
  amplitude = 1,
  frames?: (progress: number) => IconMotionFrame,
) {
  const groups = new Map(
    Array.from(svg.querySelectorAll<SVGGElement>("[data-icon-part]")).map(
      (group) => [group.dataset.iconPart ?? "", group],
    ),
  );
  const written = new Map<
    Element,
    Map<string, { before: string | null; value: string }>
  >();
  const lengths = new Map<SVGGeometryElement, number>();

  const set = (node: Element, attribute: string, value: string) => {
    let attributes = written.get(node);
    if (!attributes) {
      attributes = new Map();
      written.set(node, attributes);
    }
    const previous = attributes.get(attribute);
    if (previous && node.getAttribute(attribute) !== previous.value) return;
    attributes.set(attribute, {
      before: previous ? previous.before : node.getAttribute(attribute),
      value,
    });
    node.setAttribute(attribute, value);
  };

  return {
    paint(progress: number) {
      const resolved = frames
        ? frames(progress)
        : getIconMotionFrame(name, progress, amplitude);
      for (const [part, frame] of Object.entries(resolved)) {
        const group = groups.get(part);
        if (!group) continue;
        if (frame.transform) set(group, "transform", frame.transform);
        if (frame.opacity !== undefined) {
          set(group, "opacity", String(frame.opacity));
        }
        if (frame.draw !== undefined) {
          for (const path of group.querySelectorAll<SVGGeometryElement>(
            "path,line,polyline,polygon,rect,circle,ellipse",
          )) {
            let length = lengths.get(path);
            if (length === undefined) {
              try {
                length = path.getTotalLength();
              } catch {
                length = 24;
              }
              lengths.set(path, length);
            }
            if (length > 0) {
              set(path, "stroke-dasharray", `${length} ${length}`);
              set(path, "stroke-dashoffset", String(length * (1 - frame.draw)));
            }
          }
        }
      }
    },
    restore() {
      for (const [node, attributes] of written) {
        for (const [attribute, { before, value }] of attributes) {
          if (node.getAttribute(attribute) !== value) continue;
          if (before === null) node.removeAttribute(attribute);
          else node.setAttribute(attribute, before);
        }
      }
      written.clear();
    },
  };
}

function renderIconNode(node: IconNode, key: number): React.ReactNode {
  return React.createElement(node.tag, { ...node.attrs, key });
}

export function AnimatedIcon({
  name,
  size = 24,
  strokeWidth = 2,
  absoluteStrokeWidth = false,
  color = "currentColor",
  preset = "auto",
  active,
  amplitude = 1,
  duration,
  ease = "gentle",
  className,
  style,
  ref,
  ...props
}: AnimatedIconProps) {
  const hostRef = React.useRef<SVGSVGElement | null>(null);
  const permitted = useSyncExternalStore(
    subscribePreferences,
    readMotionPermitted,
    serverMotionPermitted,
  );
  const [inView, setInView] = React.useState(false);
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const [allowed, setAllowed] = React.useState(false);
  const [replay, setReplay] = React.useState(0);
  const [replayActive, setReplayActive] = React.useState(false);

  const attach = React.useCallback(
    (node: SVGSVGElement | null) => {
      hostRef.current = node;
      const release = assignRef(ref, node);
      return () => {
        hostRef.current = null;
        release();
      };
    },
    [ref],
  );

  const seconds =
    duration !== undefined && Number.isFinite(duration)
      ? Math.max(0.08, Math.min(duration, 10))
      : undefined;

  // Avoid competing with consumer CSS spin (e.g. Tailwind animate-spin during loading).
  const hasExternalSpin =
    typeof className === "string" && /\banimate-spin\b/.test(className);

  React.useEffect(() => {
    const svg = hostRef.current;
    if (!svg) {
      setInView(false);
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setInView(Boolean(entry?.isIntersecting)),
      { threshold: 0.05 },
    );
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  React.useEffect(() => {
    if (!replayActive) return;
    const timer = setTimeout(
      () => setReplayActive(false),
      (seconds ?? 0.56) * 1000,
    );
    return () => clearTimeout(timer);
  }, [replay, replayActive, seconds]);

  React.useEffect(() => {
    const svg = hostRef.current;
    if (!svg) return;

    const control = svg.closest<HTMLElement>(ICON_CONTROL_SELECTOR);
    const surface = control
      ? null
      : svg.closest<HTMLElement>(ICON_SURFACE_SELECTOR);
    const target: Element = control ?? surface ?? svg;
    const associated =
      target instanceof HTMLLabelElement ? target.control : target;

    const isEligible = () =>
      !target.closest('[inert],[hidden],[data-motion="off"]') &&
      !target.matches(
        ':disabled,[disabled],[aria-disabled="true"],[data-disabled]:not([data-disabled="false"])',
      ) &&
      !associated?.matches(
        ':disabled,[disabled],[aria-disabled="true"],[data-disabled]:not([data-disabled="false"])',
      );

    const sync = () => {
      const next = isEligible();
      setAllowed(next);
      if (!next) {
        setHovered(false);
        setFocused(false);
        setReplayActive(false);
      }
    };
    sync();

    const startReplay = () => {
      if (!isEligible()) return;
      setReplay((value) => value + 1);
      setReplayActive(true);
    };

    const onEnter = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerType === "touch") return;
      if (isEligible()) setHovered(true);
    };
    const onLeave = () => setHovered(false);
    const onFocus = () => {
      if (isEligible()) setFocused(true);
    };
    const onBlur = (event: Event) => {
      const related =
        event instanceof FocusEvent ? (event.relatedTarget as Node | null) : null;
      if (!target.contains(related)) setFocused(false);
    };

    let pendingClick: "pointer" | "keyboard" | null = null;
    let releaseTimer: ReturnType<typeof setTimeout> | null = null;
    const queueRelease = () => {
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => {
        pendingClick = null;
        releaseTimer = null;
      }, 0);
    };

    const onPointerDown = (event: Event) => {
      if (event instanceof PointerEvent && event.button !== 0) return;
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      pendingClick = "pointer";
      startReplay();
    };
    const onPointerUp = () => {
      if (pendingClick === "pointer") queueRelease();
    };
    const onPointerCancel = () => {
      if (pendingClick === "pointer") pendingClick = null;
    };
    const onKeyDown = (event: Event) => {
      if (!(event instanceof KeyboardEvent)) return;
      if (event.repeat || !(event.key === "Enter" || event.key === " ")) return;
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      pendingClick = "keyboard";
      startReplay();
    };
    const onKeyUp = (event: Event) => {
      if (!(event instanceof KeyboardEvent)) return;
      if (
        (event.key === "Enter" || event.key === " ") &&
        pendingClick === "keyboard"
      ) {
        queueRelease();
      }
    };
    const onClick = () => {
      if (pendingClick) {
        pendingClick = null;
        if (releaseTimer !== null) {
          clearTimeout(releaseTimer);
          releaseTimer = null;
        }
        return;
      }
      startReplay();
    };

    target.addEventListener("pointerenter", onEnter);
    target.addEventListener("pointerleave", onLeave);
    if (control) {
      target.addEventListener("focusin", onFocus);
      target.addEventListener("focusout", onBlur);
      target.addEventListener("pointerdown", onPointerDown);
      target.addEventListener("keydown", onKeyDown);
      target.addEventListener("keyup", onKeyUp);
      target.addEventListener("click", onClick);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("blur", queueRelease);
    }

    const attributes = new MutationObserver(sync);
    const observe = (element: Element) =>
      attributes.observe(element, {
        attributes: true,
        attributeFilter: [
          "disabled",
          "aria-disabled",
          "data-disabled",
          "inert",
          "hidden",
          "data-motion",
        ],
      });
    for (let ancestor: Element | null = target; ancestor; ancestor = ancestor.parentElement) {
      observe(ancestor);
    }
    if (associated && associated !== target) observe(associated);

    return () => {
      target.removeEventListener("pointerenter", onEnter);
      target.removeEventListener("pointerleave", onLeave);
      if (control) {
        target.removeEventListener("focusin", onFocus);
        target.removeEventListener("focusout", onBlur);
        target.removeEventListener("pointerdown", onPointerDown);
        target.removeEventListener("keydown", onKeyDown);
        target.removeEventListener("keyup", onKeyUp);
        target.removeEventListener("click", onClick);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);
        window.removeEventListener("blur", queueRelease);
      }
      if (releaseTimer !== null) clearTimeout(releaseTimer);
      attributes.disconnect();
    };
  }, []);

  const amount = Number.isFinite(amplitude)
    ? Math.max(0, Math.min(amplitude, 3))
    : 1;
  const intent = preset !== "auto" ? preset : "semantic";
  const running =
    allowed &&
    permitted &&
    inView &&
    amount > 0 &&
    !hasExternalSpin &&
    intent !== "none" &&
    (active ?? (hovered || focused || replayActive));

  React.useEffect(() => {
    if (!running || !hostRef.current) return;
    const svg = hostRef.current;
    const direction = getIconDirection(name);
    const [dx, dy] = direction[0] || direction[1] ? direction : [1, 0];

    const painter = createIconMotionPainter(
      svg,
      name,
      amount,
      intent === "semantic"
        ? undefined
        : (p) => {
            const pulse = Math.sin(Math.PI * p) * amount;
            if (intent === "draw") return { glyph: { draw: p } };
            if (intent === "spin") {
              return { glyph: { transform: `rotate(${360 * p} 12 12)` } };
            }
            if (intent === "tremor") {
              return {
                glyph: {
                  transform: `rotate(${Math.sin(p * Math.PI * 5) * (1 - p) * 9 * amount} 12 12)`,
                },
              };
            }
            if (intent === "bounce") {
              return {
                glyph: { transform: `translate(${3 * pulse * dx} ${3 * pulse * dy})` },
              };
            }
            const scale =
              intent === "validation"
                ? 1 - 0.15 * Math.sin(p * Math.PI * 2) * (1 - p) * amount
                : 1 + 0.12 * pulse;
            return {
              glyph: {
                transform: `translate(12 12) scale(${scale}) translate(-12 -12)`,
              },
            };
          },
    );

    const lane = createMotionLane(0, painter.paint);
    const looping = intent === "spin";
    lane.jump(0);
    const timing = looping
      ? "linear"
      : ease === "gentle"
        ? GENTLE_EASE
        : ease === "settle"
          ? SETTLE_EASE
          : ease;

    lane.to(
      1,
      {
        duration: seconds ?? (looping ? 1.25 : 0.56),
        ease: timing,
        repeat: looping ? Infinity : 0,
      },
      painter.restore,
    );

    return () => {
      lane.dispose();
      painter.restore();
    };
  }, [intent, running, name, amount, seconds, ease, active, replay]);

  const numericSize = Number(size);
  const numericStroke = Number(strokeWidth);
  const resolvedStrokeWidth =
    absoluteStrokeWidth && Number.isFinite(numericSize) && numericSize > 0
      ? (numericStroke * 24) / numericSize
      : strokeWidth;

  const hasLabel =
    props["aria-label"] !== undefined || props["aria-labelledby"] !== undefined;
  const ariaHidden =
    props["aria-hidden"] !== undefined
      ? props["aria-hidden"]
      : hasLabel
        ? undefined
        : true;

  const nodes = ICON_DATA[name];

  return (
    <svg
      ref={attach}
      aria-hidden={ariaHidden}
      className={cn("overflow-visible shrink-0", className)}
      data-animated={running ? "true" : undefined}
      data-icon-name={name}
      data-slot="animated-icon"
      fill="none"
      height={size}
      stroke={color}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={resolvedStrokeWidth}
      style={style}
      viewBox="0 0 24 24"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <g data-icon-part="glyph">
        {nodes.map((node, index) => (
          <g data-icon-part={index} key={index}>
            {renderIconNode(node, index)}
          </g>
        ))}
      </g>
    </svg>
  );
}
