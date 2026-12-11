import { useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * The pitch that follows the comic. The camera's red wrist strap leaves the
 * last panel and runs down the page, holding each card in place.
 */

/** Video ads, shown once they have a YouTube ID. Paste the ID from the video URL. */
export const COMIC_ADS: { title: string; youtubeId: string; vertical?: boolean }[] = [
  { title: "The lamp", youtubeId: "wJl6gM5oT9g" },
  { title: "Teaser 3", youtubeId: "zMjw9--g1Xg" },
  { title: "Teaser 2", youtubeId: "2orMTxhfRQ8" },
  { title: "Teaser 1", youtubeId: "LfFzwh316Lo" },
];
const LIVE_ADS = COMIC_ADS.filter((ad) => ad.youtubeId.trim() !== "");

export type PitchStopId = "compared" | "why" | "ads" | "log-in";

export const PITCH_STOPS: { id: PitchStopId; label: string }[] = [
  { id: "compared", label: "Compared" },
  { id: "why", label: "Why Jualokal" },
  ...(LIVE_ADS.length ? [{ id: "ads" as const, label: "Ads" }] : []),
  { id: "log-in", label: "Log in" },
];

const ROWS = ["Finding it", "Paying", "Getting it", "What the other person learns"] as const;

const SERVICES = [
  {
    name: "Facebook Marketplace",
    cells: [
      "A local feed",
      "You and the seller agree on it in chat",
      "You and the seller arrange a meetup",
      "Your profile, plus anything you share in chat",
    ],
  },
  {
    name: "Tokopedia",
    cells: [
      "A search across Indonesia",
      "Checkout in the app. The payment is held until you confirm receipt",
      "A courier ships it",
      "Your shipping address",
    ],
  },
  {
    name: "Jualokal",
    ours: true,
    cells: [
      "Listings near you, shown as a distance band",
      "Checkout in the app. The payment is held until both of you confirm the handover",
      "You meet at a public place nearby",
      "A distance band only, never your home",
    ],
  },
];

const REASONS = [
  {
    title: "Your home stays private.",
    body: "Buyers see how far, never where. You meet at a public place.",
    art: "/comic/panels/04-nearby-listing.webp",
    fit: "contain",
  },
  {
    title: "The money waits for the handover.",
    body: "The seller is paid only when both of you confirm.",
    art: "/comic/panels/07-one-confirmation.webp",
    fit: "contain",
  },
  {
    title: "Verified members.",
    body: "You know the other person has a verified account.",
    art: "/comic/panels/06-cafe-handover.webp",
    fit: "cover",
  },
];

const MARQUEE = ["Secondhand items", "Nearby handover", "Private address", "Paid when both confirm"];

function PopWord({ text }: { text: string }) {
  return (
    <span aria-label={text} className="comic-pop" role="text">
      {[...text].map((ch, i) => (
        <span aria-hidden="true" key={i} style={{ "--i": i } as CSSProperties}>
          {ch === " " ? " " : ch}
        </span>
      ))}
    </span>
  );
}

/**
 * A poster with a play button. The YouTube player loads only after a click,
 * so the pitch does not load four players while the reader scrolls.
 */
function AdVideo({ ad }: { ad: (typeof COMIC_ADS)[number] }) {
  const [playing, setPlaying] = useState(false);
  const id = encodeURIComponent(ad.youtubeId);
  return (
    <figure className={`comic-ad comic-enter${ad.vertical ? " comic-ad-vertical" : ""}`}>
      <div className="comic-ad-frame">
        {playing ? (
          <iframe
            allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            src={`https://www.youtube-nocookie.com/embed/${id}?rel=0&autoplay=1`}
            title={ad.title}
          />
        ) : (
          <button aria-label={`Play ${ad.title}`} className="comic-ad-poster" onClick={() => setPlaying(true)} type="button">
            <img alt="" decoding="async" loading="lazy" src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`} />
            <span aria-hidden="true" className="comic-ad-play">
              ▶
            </span>
          </button>
        )}
      </div>
      <figcaption>{ad.title}</figcaption>
    </figure>
  );
}

function StrapTab({ x, y, r }: { x: string; y: string; r: number }) {
  return <i aria-hidden="true" className="comic-strap-tab" style={{ left: x, top: y, "--r": `${r}deg` } as CSSProperties} />;
}

function OneLiner({ as: Tag = "h2" }: { as?: "h2" | "p" }) {
  return (
    <Tag className="comic-oneliner">
      Buy and sell secondhand items{" "}
      <span className="comic-mark">
        <span aria-hidden="true" className="comic-mark-block" />
        <em>near you.</em>
      </span>
    </Tag>
  );
}

export function ComicPitch({ register }: { register: (id: PitchStopId, el: HTMLElement | null) => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const strapRef = useRef<SVGSVGElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const marqueeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const svg = strapRef.current;
    const clip = clipRef.current;
    if (!root || !svg || !clip) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const paths = svg.querySelectorAll<SVGPathElement>("path");
    let frame = 0;
    let height = 0;
    let lastHidden = -1;
    let lastShift = Number.NaN;

    function build() {
      const w = root!.offsetWidth;
      const h = root!.offsetHeight;
      height = h;
      lastHidden = -1;
      svg!.setAttribute("viewBox", `0 0 ${w} ${h}`);
      // A loose strap that swings from side to side behind the cards.
      const turns = Math.max(3, Math.round(h / 620));
      let d = `M ${w * 0.5} -10`;
      let prevX = w * 0.5;
      let prevY = -10;
      for (let i = 1; i <= turns; i++) {
        const y = (h * i) / turns - (i === turns ? 40 : 0);
        const x = i === turns ? w * 0.5 : i % 2 ? w * 0.9 : w * 0.1;
        const dy = y - prevY;
        d += ` C ${prevX} ${prevY + dy * 0.55}, ${x} ${y - dy * 0.55}, ${x} ${y}`;
        prevX = x;
        prevY = y;
      }
      for (const path of paths) path.setAttribute("d", d);
      update();
    }

    function update() {
      frame = 0;
      const box = root!.getBoundingClientRect();
      // Only work while the pitch is on screen.
      if (box.bottom < 0 || box.top > window.innerHeight) return;
      const reveal = motion.matches ? 1 : clamp((window.innerHeight * 0.75 - box.top) / box.height);
      // Whole pixels, so the layers keep their cached raster.
      const hidden = Math.round((1 - reveal) * height);
      if (hidden !== lastHidden) {
        lastHidden = hidden;
        clip!.style.transform = `translate3d(0, ${-hidden}px, 0)`;
        svg!.style.transform = `translate3d(0, ${hidden}px, 0)`;
      }
      if (marqueeRef.current && !motion.matches) {
        const shift = Math.round((window.scrollY * 0.35) % 1200);
        if (shift !== lastShift) {
          lastShift = shift;
          marqueeRef.current.style.transform = `translate3d(${-shift}px, 0, 0)`;
        }
      }
    }
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) entry.target.classList.add("is-in");
        }
      },
      { threshold: 0.25 },
    );
    for (const el of root.querySelectorAll(".comic-enter")) seen.observe(el);

    const resizer = new ResizeObserver(build);
    resizer.observe(root);
    window.addEventListener("scroll", queue, { passive: true });
    build();
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      resizer.disconnect();
      window.removeEventListener("scroll", queue);
    };
  }, []);

  return (
    <div className="comic-pitch" ref={rootRef}>
      {/* The strap is drawn once. Scrolling only slides the clip and the strap
          in opposite directions, so the browser moves layers and does not repaint. */}
      <div aria-hidden="true" className="comic-strap-clip" ref={clipRef}>
        <svg className="comic-strap" preserveAspectRatio="none" ref={strapRef}>
          <path className="comic-strap-shadow" />
          <path className="comic-strap-body" />
          <path className="comic-strap-stitch" />
        </svg>
      </div>

      <section aria-labelledby="comic-compared-title" className="comic-section comic-compared" id="compared" ref={(el) => register("compared", el)}>
        <div className="comic-intro comic-enter">
          <ul className="comic-chips">
            <li>Secondhand items</li>
            <li>Nearby handover</li>
            <li>Private address</li>
          </ul>
          <OneLiner />
          <p className="comic-lead">Meet nearby to hand them over. Your home address stays private.</p>
        </div>

        <h2 className="comic-section-title comic-enter" id="comic-compared-title">
          The same camera, <em>three ways.</em>
        </h2>
        <div className="comic-compare">
          {SERVICES.map((service, i) => (
            <article
              className={`comic-compare-card comic-enter${service.ours ? " comic-compare-ours" : ""}`}
              key={service.name}
              style={{ "--d": `${i * 120}ms`, "--tilt": `${[-1.6, 1.2, -0.6][i]}deg` } as CSSProperties}
            >
              <StrapTab r={-14} x="-14px" y="-12px" />
              <StrapTab r={11} x="calc(100% - 52px)" y="-10px" />
              <h3>{service.name}</h3>
              <dl>
                {ROWS.map((row, r) => (
                  <div key={row}>
                    <dt>{row}</dt>
                    <dd>{service.cells[r]}</dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>
        <p className="comic-sources">
          From the{" "}
          <a href="https://www.facebook.com/help/marketplace" rel="noreferrer" target="_blank">
            Facebook Marketplace
          </a>{" "}
          and{" "}
          <a href="https://www.tokopedia.com/help/article/cara-mengecek-status-pemesanan" rel="noreferrer" target="_blank">
            Tokopedia
          </a>{" "}
          help pages, December 2026.
        </p>
      </section>

      <div aria-hidden="true" className="comic-ribbon">
        <div className="comic-ribbon-track" ref={marqueeRef}>
          {Array.from({ length: 6 }, (_, k) =>
            MARQUEE.map((word) => (
              <span key={`${k}-${word}`}>
                {word}
                <b>✦</b>
              </span>
            )),
          )}
        </div>
      </div>

      <section aria-labelledby="comic-why-title" className="comic-section comic-why" id="why" ref={(el) => register("why", el)}>
        <h2 className="comic-section-title comic-why-title comic-enter" id="comic-why-title">
          <PopWord text="Why Jualokal" />
        </h2>
        <div className="comic-reasons">
          {REASONS.map((reason, i) => (
            <article
              className="comic-reason comic-enter"
              key={reason.title}
              style={{ "--d": `${i * 140}ms`, "--tilt": `${[1.4, -1.2, 0.8][i]}deg` } as CSSProperties}
            >
              <StrapTab r={8} x="calc(50% - 40px)" y="-14px" />
              <img alt="" className={`comic-reason-art-${reason.fit}`} loading="lazy" src={reason.art} />
              <span className="comic-reason-number">{String(i + 1).padStart(2, "0")}</span>
              <h3>{reason.title}</h3>
              <p>{reason.body}</p>
            </article>
          ))}
        </div>
      </section>

      {LIVE_ADS.length ? (
        <section aria-labelledby="comic-ads-title" className="comic-section comic-ads" id="ads" ref={(el) => register("ads", el)}>
          <h2 className="comic-section-title comic-enter" id="comic-ads-title">
            The <em>ads.</em>
          </h2>
          <p className="comic-lead comic-ads-note comic-enter">Optional. Short videos, if you have a minute.</p>
          <div className="comic-ads-grid">
            {LIVE_ADS.map((ad) => (
              <AdVideo ad={ad} key={ad.youtubeId} />
            ))}
          </div>
        </section>
      ) : null}

      <section aria-label="Log in" className="comic-section comic-login" id="log-in" ref={(el) => register("log-in", el)}>
        <div className="comic-login-card comic-enter">
          <StrapTab r={-9} x="-16px" y="18px" />
          <StrapTab r={12} x="calc(100% - 58px)" y="calc(100% - 30px)" />
          <OneLiner as="p" />
          <p className="comic-lead">Meet nearby to hand them over. Your home address stays private.</p>
          <a className="button button-primary comic-login-button" href="/login">
            Log in
            <span aria-hidden="true">→</span>
          </a>
          <a className="comic-restart" href="#window">
            Back to the first scene
          </a>
        </div>
      </section>
    </div>
  );
}

function clamp(v: number, a = 0, b = 1) {
  return Math.max(a, Math.min(v, b));
}
