import { type CSSProperties, useEffect, useRef, useState } from "react";

import { JualokalLogo } from "@/components/jualokal-logo";
import { COMIC_LAST, COMIC_SCENES, createComicEngine, type ComicLayout, type Rect } from "./comic-engine";
import { COMIC_LINES, sceneLines, type ComicLine, type Corner } from "./comic-script";
import { ComicPitch, PITCH_STOPS, type PitchStopId } from "./comic-pitch";

type Stop = { id: string; label: string; thumb?: string };

const STOPS: Stop[] = [
  ...COMIC_SCENES.map((scene) => ({ id: scene.id, label: scene.label, thumb: `/comic/panels/${scene.still}.webp` })),
  ...PITCH_STOPS,
];

const CORNER: Record<Corner, string> = {
  tl: "translate(0, 0)",
  tr: "translate(-100%, 0)",
  bl: "translate(0, -100%)",
  br: "translate(-100%, -100%)",
  c: "translate(-50%, -50%)",
};

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(v, b));
const ease = (t: number) => t * t * (3 - 2 * t);
const span = (p: number, a: number, b: number) => clamp((p - a) / (b - a));

function lineSpoken(line: ComicLine) {
  if (line.kind === "caption") return line.text;
  if (line.kind === "sfx") return `Sound: ${line.text}`;
  return `${line.kind === "thought" ? "Thinks" : "Says"}: “${line.text}”`;
}

export function ComicPage() {
  const trackRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const pitchRef = useRef<HTMLDivElement>(null);
  const stopEls = useRef<Partial<Record<PitchStopId, HTMLElement | null>>>({});
  const [selected, setSelected] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [atStart, setAtStart] = useState(true);

  const stops = STOPS;
  const stopsRef = useRef(stops);
  stopsRef.current = stops;
  const seekRef = useRef<(index: number, link?: boolean) => void>(() => {});

  useEffect(() => {
    const canvas = canvasRef.current;
    const track = trackRef.current;
    const slider = sliderRef.current;
    const linesLayer = linesRef.current;
    if (!canvas || !track || !slider || !linesLayer) return;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let layout: ComicLayout | null = null;
    let stopScroll: number[] = [];
    let lastSelected = -1;
    // The canvas only repaints when the comic moves, it is still animating,
    // or something changed (size, images, fonts, motion setting).
    let dirty = true;
    let lastProgress = -1;
    let lastStill: boolean | null = null;
    const redraw = () => {
      dirty = true;
      queue();
    };
    const engine = createComicEngine(canvas, redraw);
    const lineEls = new Map<string, HTMLElement>();
    for (const el of linesLayer.querySelectorAll<HTMLElement>("[data-line]")) lineEls.set(el.dataset.line ?? "", el);

    const maxScroll = () => Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const barHeight = () => document.querySelector<HTMLElement>(".comic-bar-top")?.offsetHeight ?? 0;

    function measure() {
      layout = engine.resize();
      const top = track!.getBoundingClientRect().top + window.scrollY;
      const travel = track!.offsetHeight - window.innerHeight;
      const comic = COMIC_SCENES.map((_, i) => top + (travel * i) / COMIC_LAST);
      const pitch = stopsRef.current
        .filter((stop) => !stop.thumb)
        .map((stop) => {
          const el = stopEls.current[stop.id as PitchStopId];
          if (!el) return maxScroll();
          return Math.min(maxScroll(), el.getBoundingClientRect().top + window.scrollY - barHeight());
        });
      stopScroll = [...comic, ...pitch];
      redraw();
    }

    function comicProgress() {
      const top = track!.getBoundingClientRect().top + window.scrollY;
      const travel = Math.max(1, track!.offsetHeight - window.innerHeight);
      const p = clamp((window.scrollY - top) / travel) * COMIC_LAST;
      const nearest = Math.round(p);
      return Math.abs(p - nearest) < 0.002 ? nearest : p;
    }

    /** Scroll position as a fractional stop index. */
    function stopPosition() {
      const y = window.scrollY;
      const s = stopScroll;
      if (!s.length) return 0;
      if (y <= s[0]) return 0;
      for (let i = 0; i < s.length - 1; i++) {
        if (y < s[i + 1]) return i + clamp((y - s[i]) / Math.max(1, s[i + 1] - s[i]));
      }
      return s.length - 1;
    }

    function anchorRect(anchor: string): Rect {
      if (!layout) return { x: 0, y: 0, w: 1, h: 1 };
      if (anchor === "screen") return { x: 0, y: 0, w: layout.W, h: layout.H };
      return layout[anchor as "wide" | "tall" | "card" | "pairL" | "pairR"];
    }

    function placeLines(p: number, still: boolean) {
      for (const line of COMIC_LINES) {
        const el = lineEls.get(line.id);
        if (!el || !layout) continue;
        const typed = still ? 0 : span(p, line.type[0], line.type[1]);
        const out = still ? 1 : ease(span(p, line.leave[0], line.leave[1]));
        if (typed <= 0 || out >= 1) {
          el.hidden = true;
          continue;
        }
        el.hidden = false;
        const place = layout.narrow ? { ...line.place, ...line.narrow } : line.place;
        const r = anchorRect(place.anchor);
        el.style.left = `${r.x + r.w * place.x}px`;
        el.style.top = `${r.y + r.h * place.y}px`;
        if (place.maxWidth) el.style.maxWidth = `${Math.max(150, r.w * place.maxWidth)}px`;
        const live = el.querySelector<HTMLElement>(".comic-line-live");
        if (line.kind === "sfx") {
          const pop = 1 + 0.9 * (1 - ease(typed));
          el.style.transform = `${CORNER[place.corner]} rotate(${place.rotate ?? 0}deg) scale(${pop * (1 - out * 0.2)})`;
          if (live) live.textContent = line.text;
        } else {
          el.style.transform = `${CORNER[place.corner]} rotate(${place.rotate ?? 0}deg) translateY(${-out * 10}px)`;
          if (live) live.textContent = line.text.slice(0, Math.round(line.text.length * typed));
        }
        el.style.opacity = String(1 - out);
        el.dataset.tail = place.tail ?? "none";
      }
    }

    function draw(now: number) {
      frame = 0;
      const still = motion.matches;
      const p = comicProgress();
      let animating = false;
      if (dirty || p !== lastProgress || still !== lastStill) {
        dirty = false;
        lastProgress = p;
        lastStill = still;
        animating = engine.draw(p, now, still);
        placeLines(p, still);
        // Keep painting while the intro plays.
        if (animating) dirty = true;
      }
      const pos = stopPosition();
      slider!.value = String(pos);
      const index = Math.round(pos);
      const label = stopsRef.current[index]?.label ?? "";
      slider!.setAttribute("aria-valuetext", label);
      if (index !== lastSelected) {
        lastSelected = index;
        setSelected(index);
      }
      setAtStart(window.scrollY < 40);
      if (animating) queue();
    }

    function queue() {
      if (!frame) frame = requestAnimationFrame(draw);
    }

    function seek(index: number, link = false) {
      const s = stopScroll;
      if (!s.length) return;
      const i = clamp(index, 0, s.length - 1);
      const lo = Math.floor(i);
      const y = lo >= s.length - 1 ? s[s.length - 1] : s[lo] + (s[lo + 1] - s[lo]) * (i - lo);
      if (link) {
        const id = stopsRef.current[Math.round(i)]?.id;
        if (id && window.location.hash !== `#${id}`) window.history.pushState(null, "", `#${id}`);
      }
      window.scrollTo({ top: y, behavior: "instant" as ScrollBehavior });
      queue();
    }
    seekRef.current = seek;

    function hashJump() {
      const i = stopsRef.current.findIndex((stop) => `#${stop.id}` === window.location.hash);
      if (i >= 0) seek(i);
    }

    const onMotion = () => {
      setReduced(motion.matches);
      redraw();
    };
    onMotion();
    const resizer = new ResizeObserver(() => measure());
    resizer.observe(canvas);
    resizer.observe(document.body);
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("popstate", hashJump);
    window.addEventListener("hashchange", hashJump);
    motion.addEventListener("change", onMotion);
    document.fonts?.ready.then(() => redraw());
    measure();
    requestAnimationFrame(() => {
      measure();
      hashJump();
    });

    return () => {
      cancelAnimationFrame(frame);
      resizer.disconnect();
      window.removeEventListener("scroll", queue);
      window.removeEventListener("popstate", hashJump);
      window.removeEventListener("hashchange", hashJump);
      motion.removeEventListener("change", onMotion);
      engine.destroy();
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const last = stops.length - 1;
  const current = stops[selected] ?? stops[0];
  const comicScene = selected <= COMIC_LAST ? selected : -1;

  function onSliderKey(event: React.KeyboardEvent<HTMLInputElement>) {
    const value = Number(event.currentTarget.value);
    const next: Record<string, number> = {
      ArrowLeft: Math.ceil(value - 0.015) - 1,
      ArrowDown: Math.ceil(value - 0.015) - 1,
      ArrowRight: Math.floor(value + 0.015) + 1,
      ArrowUp: Math.floor(value + 0.015) + 1,
      Home: 0,
      End: last,
    };
    if (event.key in next) {
      event.preventDefault();
      seekRef.current(next[event.key], true);
    }
  }

  function step(direction: -1 | 1) {
    const value = Number(sliderRef.current?.value ?? 0);
    seekRef.current(direction < 0 ? Math.ceil(value - 0.015) - 1 : Math.floor(value + 0.015) + 1, true);
  }

  return (
    <div className="comic-shell">
      <header className="comic-bar comic-bar-top">
        <a aria-label="Jualokal home" className="comic-brand" href="/">
          <JualokalLogo decorative />
        </a>
        <button
          aria-controls="comic-scenes"
          aria-expanded={menuOpen}
          className="comic-menu-button"
          onClick={() => setMenuOpen((open) => !open)}
          type="button"
        >
          Scenes <span aria-hidden="true">▦</span>
        </button>
      </header>

      <nav aria-label="Jump to a scene" className="comic-scenes" hidden={!menuOpen} id="comic-scenes">
        {stops.map((stop, i) => (
          <a
            aria-current={i === selected ? "true" : undefined}
            href={`#${stop.id}`}
            key={stop.id}
            onClick={(event) => {
              event.preventDefault();
              setMenuOpen(false);
              seekRef.current(i, true);
            }}
          >
            {stop.thumb ? (
              <img alt="" loading="lazy" src={stop.thumb} />
            ) : (
              <span aria-hidden="true" className={`comic-scenes-tile comic-scenes-tile-${stop.id}`}>
                {stop.label}
              </span>
            )}
            <span>{stop.label}</span>
          </a>
        ))}
      </nav>

      <main>
        <section
          aria-label="The First Photo, a scrolling comic"
          className="comic-track"
          ref={trackRef}
          style={{ "--comic-handoffs": COMIC_LAST } as CSSProperties}
        >
          <div className="comic-stage">
            <canvas aria-hidden="true" ref={canvasRef} />
            <div aria-hidden="true" className="comic-lines" ref={linesRef}>
              {COMIC_LINES.map((line) => (
                <p
                  className={`comic-line comic-line-${line.kind}${line.whisper ? " comic-line-whisper" : ""}`}
                  data-line={line.id}
                  hidden
                  key={line.id}
                >
                  <span className="comic-line-ghost">{line.text}</span>
                  <span className="comic-line-live" />
                </p>
              ))}
            </div>
            {reduced && comicScene >= 0 && sceneLines(comicScene).length > 0 ? (
              <div aria-hidden="true" className="comic-still-lines">
                {sceneLines(comicScene).map((line) => (
                  <p className={`comic-still-line comic-still-${line.kind}`} key={line.id}>
                    {line.text}
                  </p>
                ))}
              </div>
            ) : null}
            <div aria-live="polite" className="sr-only">
              {comicScene >= 0
                ? [COMIC_SCENES[comicScene].description, ...sceneLines(comicScene).map(lineSpoken)].join(" ")
                : null}
            </div>
            <p className="comic-hint" hidden={!atStart}>
              Scroll to read <span aria-hidden="true">↓</span>
            </p>
          </div>
        </section>

        <div ref={pitchRef}>
          <ComicPitch
            register={(id, el) => {
              stopEls.current[id] = el;
            }}
          />
        </div>
      </main>

      <footer className="comic-bar comic-bar-bottom">
        <output className="comic-position" htmlFor="comic-scrub">
          {current?.label}
        </output>
        <input
          aria-label="Scrub through the comic and pitch"
          className="comic-scrub"
          id="comic-scrub"
          max={last}
          min={0}
          onChange={(event) => seekRef.current(Number(event.currentTarget.value))}
          onKeyDown={onSliderKey}
          ref={sliderRef}
          step={0.001}
          type="range"
          defaultValue={0}
        />
        <div className="comic-arrows">
          <button aria-label="Previous scene" disabled={selected === 0 && atStart} onClick={() => step(-1)} type="button">
            ←
          </button>
          <button aria-label="Next scene" disabled={selected === last} onClick={() => step(1)} type="button">
            →
          </button>
        </div>
      </footer>
    </div>
  );
}
