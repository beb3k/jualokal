import { lazy, Suspense, useState } from "react";
import { JualokalLogo } from "./components/jualokal-logo";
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
          <JualokalLogo decorative />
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
            <h1>
              Buy and sell secondhand items{" "}
              <span className="pond-headline-mark">
                <span aria-hidden="true" className="pond-headline-block" />
                <em className="pond-headline-em">near you.</em>
              </span>
            </h1>
            <p className="hero-lead">
              Jualokal is a marketplace for secondhand items. Buy or sell things you can
              carry, then meet nearby to hand them over. Your home address stays private.
            </p>
            <div className="hero-actions">
              <a className="button button-primary" href="/register">
                Join Jualokal
                <span aria-hidden="true">→</span>
              </a>
              <a className="button button-outline" href="/login">
                Log in
                <span aria-hidden="true">→</span>
              </a>
              <button className="button button-quiet" onClick={openDemo} type="button">
                Open the demo
                <span aria-hidden="true">↗</span>
              </button>
              <a className="button button-quiet" href="/comic">
                Read the comic
                <span aria-hidden="true">→</span>
              </a>
            </div>
            <ul className="hero-terms">
              <li className="pond-term pond-term-1">
                <span aria-hidden="true" className="pond-term-bg" />
                <span className="pond-term-label">Secondhand items</span>
              </li>
              <li className="pond-term pond-term-2">
                <span aria-hidden="true" className="pond-term-bg" />
                <span className="pond-term-label">Nearby handover</span>
              </li>
              <li className="pond-term pond-term-3">
                <span aria-hidden="true" className="pond-term-bg" />
                <span className="pond-term-label">Private address</span>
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
        <a aria-label="Jualokal home" className="brand brand-footer" href="#top">
          <JualokalLogo decorative />
        </a>
        <p className="pond-footer-tagline">
          <span className="pond-footer-block pond-footer-block-forest">
            Buy and sell secondhand items nearby.
          </span>{" "}
          <span className="pond-footer-block pond-footer-block-lime">
            Your home address stays private.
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
