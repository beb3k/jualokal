import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

type PathStage = {
  id: "buy" | "sell";
  control: string;
  label: string;
  title: string;
  description: string;
  cta: { label: string; href: string; variant: "button-primary" | "button-outline" };
  image: string;
  alt: string;
  imagePosition: string;
  mediaSide: "left" | "right";
  decorSketch: string;
  decorSecondarySketch: string;
  decorTags: readonly [string, string];
};

const pathStages: PathStage[] = [
  {
    id: "buy",
    control: "Buy",
    label: "Buyer · included with membership",
    title: "Buy nearby",
    description:
      "Find secondhand items near you. Read the full listing. Then meet in person for a protected handover.",
    cta: { label: "Join Jualokal to buy", href: "/register?mode=buy", variant: "button-primary" },
    image: "/landing/path-1-buy-nearby.webp",
    alt: "Illustration of a woman in a forest-green overshirt smiling as she leafs through a secondhand book at a Bandung café table, more books stacked beside her coffee.",
    imagePosition: "40% 52%",
    mediaSide: "left",
    decorSketch: "/landing/pond/sketch-handbag.png",
    decorSecondarySketch: "/landing/pond/sketch-sneakers.png",
    decorTags: ["Browse nearby", "Meet in public"],
  },
  {
    id: "sell",
    control: "Sell",
    label: "Seller · activated separately",
    title: "Sell nearby",
    description:
      "Join as a member first. Then activate selling. Your exact home location stays private.",
    cta: { label: "Join Jualokal to sell", href: "/register?mode=sell", variant: "button-outline" },
    image: "/landing/path-2-sell-nearby.webp",
    alt: "Illustration of the same woman showing a secondhand camera to a man across a café table, with Bandung's hills behind them.",
    imagePosition: "62% 45%",
    mediaSide: "right",
    decorSketch: "/landing/pond/sketch-cap.png",
    decorSecondarySketch: "/landing/pond/sketch-dress.png",
    decorTags: ["List your item", "Private address"],
  },
];

// em-based so the split layout also gives way when the reader enlarges the default font size.
const PINNED_QUERY =
  "(min-width: 64em) and (min-height: 40em) and (prefers-reduced-motion: no-preference)";

type StageState = "before" | "active" | "after";

function stageState(index: number, active: number): StageState {
  if (index === active) return "active";
  return index < active ? "before" : "after";
}

export function MarketplacePaths() {
  const total = pathStages.length;
  const [pinned, setPinned] = useState(() => window.matchMedia(PINNED_QUERY).matches);
  const [active, setActive] = useState(0);
  const [ready, setReady] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const stageRefs = useRef<(HTMLElement | null)[]>([]);
  const controlRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const focusedStage = useRef<number | null>(null);

  // An inactive stage starts visibility:hidden and its artwork is lazy, so the
  // browser defers that work until the slide begins and the first frames pay for
  // it. Warm every stage image while the section is still off-screen instead.
  useEffect(() => {
    for (const stage of stageRefs.current) {
      for (const image of stage?.querySelectorAll("img") ?? []) {
        image.loading = "eager";
        const warm = () => void image.decode?.().catch(() => {});
        if (image.complete) warm();
        else image.addEventListener("load", warm, { once: true });
      }
    }
  }, []);

  useEffect(() => {
    const query = window.matchMedia(PINNED_QUERY);
    const update = () => setPinned(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useLayoutEffect(() => {
    const track = trackRef.current;
    const sticky = stickyRef.current;
    if (!pinned || !track || !sticky) return;

    let frame = 0;
    const measure = () => {
      frame = 0;
      const range = track.offsetHeight - sticky.offsetHeight;
      const progress = range > 0 ? -track.getBoundingClientRect().top / range : 0;
      setActive(Math.min(total - 1, Math.max(0, Math.floor(progress * total))));
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };

    measure();
    // Transitions stay off until the restored scroll position has been applied once.
    const readyFrame = window.requestAnimationFrame(() => setReady(true));
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(readyFrame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      setReady(false);
    };
  }, [pinned, total]);

  // A stage that leaves the view becomes inert; rescue focus that would otherwise drop to <body>.
  useLayoutEffect(() => {
    const stage = focusedStage.current;
    if (stage === null || stage === active) return;
    const focused = document.activeElement;
    if (focused === document.body || stageRefs.current[stage]?.contains(focused)) {
      controlRefs.current[active]?.focus({ preventScroll: true });
    }
    focusedStage.current = null;
  }, [active]);

  function goTo(index: number) {
    const track = trackRef.current;
    const sticky = stickyRef.current;
    if (!track || !sticky) return;
    const range = track.offsetHeight - sticky.offsetHeight;
    const trackTop = track.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: trackTop + (range * (index + 0.5)) / total });
  }

  return (
    <section
      aria-label="Marketplace paths"
      className="marketplace-paths"
      data-mode={pinned ? "pinned" : "flow"}
      data-ready={pinned && ready ? "true" : undefined}
    >
      <div className="paths-track" ref={trackRef} style={{ "--path-count": total } as CSSProperties}>
        <div className="paths-sticky" ref={stickyRef}>
          <header className="paths-heading" data-has-aside={pinned ? "true" : undefined}>
            <h2 id="marketplace-paths-title">
              One marketplace. <em className="pond-paths-em">Buy or sell.</em>
            </h2>
            {pinned && (
              <div className="paths-heading-aside">
                <div aria-label="Marketplace path stages" className="paths-controls" role="group">
                  {pathStages.map((stage, index) => (
                    <button
                      aria-current={index === active ? "step" : undefined}
                      className="paths-control"
                      key={stage.id}
                      onClick={() => goTo(index)}
                      ref={(node) => {
                        controlRefs.current[index] = node;
                      }}
                      type="button"
                    >
                      <span aria-hidden="true" className="paths-control-step">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      {stage.control}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </header>

          <div className="paths-stages">
            {pathStages.map((stage, index) => {
              const hidden = pinned && index !== active;
              const copySide = stage.mediaSide === "left" ? "right" : "left";
              return (
                <article
                  aria-labelledby={`path-${stage.id}-title`}
                  className={`path-stage path-stage-${stage.id}`}
                  data-media-side={stage.mediaSide}
                  data-state={pinned ? stageState(index, active) : undefined}
                  inert={hidden}
                  key={stage.id}
                  onBlur={(event) => {
                    if (event.relatedTarget) focusedStage.current = null;
                  }}
                  onFocus={() => {
                    focusedStage.current = index;
                  }}
                  ref={(node) => {
                    stageRefs.current[index] = node;
                  }}
                >
                  <div className="path-panel path-copy" data-column={copySide}>
                    <div aria-hidden="true" className="pond-path-decor">
                      <span className="pond-path-bar" />
                      <span className="pond-tint-block pond-path-tint" />
                      <img
                        alt=""
                        className="pond-path-sketch pond-path-sketch-primary"
                        decoding="async"
                        loading="lazy"
                        src={stage.decorSketch}
                      />
                      <img
                        alt=""
                        className="pond-path-sketch pond-path-sketch-secondary"
                        decoding="async"
                        loading="lazy"
                        src={stage.decorSecondarySketch}
                      />
                    </div>
                    <span className="path-label">{stage.label}</span>
                    <div aria-hidden="true" className="pond-path-chips">
                      {stage.decorTags.map((tag) => (
                        <span className="pond-path-chip" key={tag}>
                          {tag}
                        </span>
                      ))}
                    </div>
                    <h3 id={`path-${stage.id}-title`}>{stage.title}</h3>
                    <p>{stage.description}</p>
                    <a className={`button ${stage.cta.variant}`} href={stage.cta.href}>
                      {stage.cta.label}
                      <span aria-hidden="true">→</span>
                    </a>
                  </div>
                  <div className="path-panel path-media" data-column={stage.mediaSide}>
                    <img
                      alt={stage.alt}
                      decoding="async"
                      height={1536}
                      src={stage.image}
                      style={{ objectPosition: stage.imagePosition }}
                      width={1024}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
