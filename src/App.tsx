import { lazy, Suspense, useState } from "react";
import { LandingCoverflow } from "./components/landing-coverflow";
import { MarketplacePaths } from "./components/marketplace-paths";
import { MarketplacePrinciples } from "./components/marketplace-principles";

const DemoExperience = lazy(() => import("./DemoExperience"));

function App() {
  const [demoOpen, setDemoOpen] = useState(
    () => new URLSearchParams(window.location.search).get("demo") === "1",
  );

  function openDemo() {
    const url = new URL(window.location.href);
    url.searchParams.set("demo", "1");
    window.history.replaceState(null, "", url);
    setDemoOpen(true);
  }

  function closeDemo() {
    const url = new URL(window.location.href);
    for (const key of ["demo", "account", "workspace", "category", "view", "seller"]) {
      url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
    setDemoOpen(false);
  }

  if (demoOpen) {
    return (
      <Suspense fallback={<p className="loading">Opening the fictional demo…</p>}>
        <DemoExperience onExit={closeDemo} />
      </Suspense>
    );
  }

  return (
    <div className="public-shell">
      <header className="site-header">
        <a aria-label="Jualokal home" className="brand" href="#top">
          <span className="brand-mark" aria-hidden="true">
            J
          </span>
          <span>jualokal</span>
        </a>
        <a className="button button-compact button-outline" href="/login">
          Log in
          <span aria-hidden="true">→</span>
        </a>
      </header>

      <main id="top">
        <section className="hero">
          <div aria-hidden="true" className="pond-hero-decor">
            <img
              alt=""
              className="pond-hero-linen-band"
              decoding="async"
              src="/landing/pond/linen-band.png"
            />
            <img
              alt=""
              className="pond-hero-sketch"
              decoding="async"
              src="/landing/pond/sketch-camera.png"
            />
            <span className="pond-tint-block pond-hero-tint" />
          </div>

          <div className="hero-copy">
            <div className="pond-hero-kicker-row">
              <img
                alt=""
                aria-hidden="true"
                className="pond-hero-swatch"
                decoding="async"
                src="/landing/pond/linen-accent.png"
              />
              <p className="eyebrow">Private by design · Bandung context</p>
            </div>
            <h1>
              Secondhand goods,{" "}
              <span className="pond-headline-mark">
                <span aria-hidden="true" className="pond-headline-block" />
                <em className="pond-headline-em">handed over nearby.</em>
              </span>
            </h1>
            <p className="hero-lead">
              Jualokal is a private, hyperlocal marketplace for accountable people to buy
              and sell portable secondhand goods near home—without turning the neighbourhood
              into a public catalogue.
            </p>
            <div className="hero-actions">
              <a className="button button-primary" href="/register">
                See listing
                <span aria-hidden="true">→</span>
              </a>
              <button className="button button-outline" onClick={openDemo} type="button">
                Explore Demo Mode
                <span aria-hidden="true">↗</span>
              </button>
              <a className="button button-quiet" href="/login">
                Log in
                <span aria-hidden="true">→</span>
              </a>
            </div>
            <ul className="hero-terms">
              <li className="pond-term pond-term-1">
                <span aria-hidden="true" className="pond-term-bg" />
                <span className="pond-term-label">Portable goods</span>
              </li>
              <li className="pond-term pond-term-2">
                <span aria-hidden="true" className="pond-term-bg" />
                <span className="pond-term-label">Nearby handover</span>
              </li>
              <li className="pond-term pond-term-3">
                <span aria-hidden="true" className="pond-term-bg" />
                <span className="pond-term-label">Protected location</span>
              </li>
            </ul>
          </div>

          <LandingCoverflow />
        </section>

        <MarketplacePaths />

        <MarketplacePrinciples onOpenDemo={openDemo} />
      </main>

      <footer className="pond-footer">
        <div aria-hidden="true" className="pond-footer-decor">
          <img
            alt=""
            className="pond-footer-sketch"
            decoding="async"
            loading="lazy"
            src="/landing/pond/sketch-books-lamp.png"
          />
          <img
            alt=""
            className="pond-footer-swatch"
            decoding="async"
            loading="lazy"
            src="/landing/pond/linen-accent.png"
          />
        </div>
        <a className="brand brand-footer" href="#top">
          <span className="brand-mark" aria-hidden="true">
            J
          </span>
          <span>jualokal</span>
        </a>
        <p className="pond-footer-tagline">
          <span className="pond-footer-block pond-footer-block-forest">
            Nearby secondhand handovers,
          </span>{" "}
          <span className="pond-footer-block pond-footer-block-lime">
            designed around privacy.
          </span>
        </p>
        <nav aria-label="Footer">
          <a href="https://github.com/beb3k/jualokal">GitHub</a>
          <a href="/terms">Terms</a>
          <a href="/privacy">Privacy</a>
        </nav>
      </footer>
    </div>
  );
}

export default App;
