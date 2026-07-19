<<<<<<< HEAD:frontend/app/page.tsx
import Link from "next/link";

export default function Home() {
  return (
    <main>
      <p className="eyebrow">$CAKE</p>
      <h1>
        The Index for the <span className="highlight">AI 5-Layer Cake.</span>
      </h1>
      <p className="lede">
        A clear view of the models, infrastructure, tooling, applications, and
        services shaping the AI stack. Coming soon.
      </p>
<<<<<<< HEAD:frontend/app/page.tsx
      <a className="wallet-link" href="/wallet">
        Open wallet access
      </a>
=======
      <Link className="dashboard-link" href="/dashboard">
        Open portfolio dashboard
      </Link>
>>>>>>> issue-19-contract-data-layer:workers/www-cakeindex/app/page.tsx
    </main>
=======
import { FiveLayerCake } from "./_components/five-layer-cake";
import { LandingCta } from "./_components/landing-cta";
import {
  ProtocolStats,
  type ProtocolStatsState,
} from "./_components/protocol-stats";

const prelaunchStats = {
  status: "prelaunch",
  detail:
    "The CAKE vault is not deployed yet, so there is no verified onchain data to report. Values will appear only after deployment and successful RPC verification.",
} satisfies ProtocolStatsState;

const principles = [
  {
    number: "01",
    title: "Rules set the recipe",
    copy: "A transparent allocation policy defines the basket and its risk limits before crowd input is applied.",
  },
  {
    number: "02",
    title: "The crowd shapes the slice",
    copy: "Stake-weighted signals can influence target allocations within those limits; they never bypass them.",
  },
  {
    number: "03",
    title: "The vault does the work",
    copy: "CAKE shares represent one basket across the five layers, rebalanced through the protocol when eligible.",
  },
] as const;

const risks = [
  {
    title: "Leverage & loss",
    copy: "Underlying positions may use leverage. Leverage amplifies losses, and CAKE can lose value, including a substantial or total loss of principal.",
  },
  {
    title: "Smart-contract risk",
    copy: "Vault, governance, oracle, adapter, and HyperEVM or HyperCore failures or exploits can cause incorrect accounting, blocked operations, or loss.",
  },
  {
    title: "Liquidity & execution",
    copy: "Thin markets, funding, slippage, congestion, or unavailable counterparties can delay or worsen rebalances and redemptions.",
  },
  {
    title: "Pre-launch & unaudited",
    copy: "CAKE is not deployed and has not completed a professional security audit. No live product is available and no funds should be sent.",
  },
] as const;

export default function Home() {
  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className="site-header">
        <div className="site-header__inner page-shell">
          <a className="brand" href="#top" aria-label="$CAKE home">
            <span className="brand__mark" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
            <span>$CAKE</span>
          </a>

          <nav aria-label="Primary navigation">
            <a href="#index">The index</a>
            <a href="#participation">Participation</a>
            <a href="#risks">Risks</a>
          </nav>

          <LandingCta compact />
        </div>
      </header>

      <main id="main-content">
        <section className="hero page-shell" id="top" aria-labelledby="hero-title">
          <div className="hero__copy">
            <p className="eyebrow">
              <span aria-hidden="true" />
              Rules-based exposure · Crowd-informed targets
            </p>
            <h1 id="hero-title">
              <span>$CAKE —</span> The Crowd-Powered AI Five Layer Cake Index
            </h1>
            <p className="hero__tagline">
              <strong>Stay passive.</strong> <strong>Get active.</strong> Own one
              index across the full AI stack—and signal how it evolves.
            </p>
            <div className="hero__actions">
              <LandingCta />
              <a className="text-link" href="#index">
                Explore the index
                <span aria-hidden="true">↓</span>
              </a>
            </div>
            <p className="access-state">
              <span aria-hidden="true" />
              Pre-launch · Connection and authentication continue inside the app
            </p>
          </div>

          <FiveLayerCake />
        </section>

        <ProtocolStats state={prelaunchStats} />

        <section className="index-story section-shell" id="index">
          <div className="section-intro">
            <p className="section-kicker">One index · Five layers</p>
            <h2>AI is a system, not a single trade.</h2>
          </div>
          <p className="section-lede">
            Energy powers chips. Chips power infrastructure. Infrastructure
            trains models. Models unlock applications. CAKE is designed to hold
            the chain together in one rules-based basket.
          </p>

          <ol className="principles">
            {principles.map((principle) => (
              <li key={principle.number}>
                <span>{principle.number}</span>
                <h3>{principle.title}</h3>
                <p>{principle.copy}</p>
              </li>
            ))}
          </ol>
        </section>

        <section
          className="participation section-shell"
          id="participation"
          aria-labelledby="participation-title"
        >
          <div className="section-intro section-intro--participation">
            <p className="section-kicker">Choose your involvement</p>
            <h2 id="participation-title">Passive exposure. Active voice.</h2>
            <p>
              Every CAKE holder gets the same basket mechanics. Signaling is an
              optional governance action, not a requirement for exposure and not
              a promise of returns.
            </p>
          </div>

          <div className="mode-grid">
            <article className="mode-card mode-card--passive">
              <div className="mode-card__topline">
                <span className="mode-card__index">P</span>
                <span className="mode-card__label">Passive</span>
              </div>
              <h3>Hold the whole stack.</h3>
              <p>
                Hold CAKE for automatic exposure to the rules-based basket. The
                protocol applies eligible rebalances; no vote is required to
                remain invested.
              </p>
              <span className="mode-card__foot">Default participation</span>
            </article>

            <article className="mode-card mode-card--active">
              <div className="mode-card__topline">
                <span className="mode-card__index">A</span>
                <span className="mode-card__label">Active</span>
              </div>
              <h3>Signal where it leans.</h3>
              <p>
                Eligible stakers can submit crowd signals that influence target
                allocations within protocol limits. Votes do not directly trade,
                guarantee a rebalance, or create promised yield.
              </p>
              <span className="mode-card__foot">Optional crowd signaling</span>
            </article>
          </div>
        </section>

        <section className="risk-section section-shell" id="risks">
          <div className="risk-section__heading">
            <p className="section-kicker">Know the risk</p>
            <h2>Built for clarity. Not certainty.</h2>
            <p>
              Tokenized index products are complex and speculative. Understand
              the mechanics and deployment status before connecting or committing
              capital.
            </p>
          </div>

          <div className="risk-list">
            {risks.map((risk, index) => (
              <article key={risk.title}>
                <span>{String(index + 1).padStart(2, "0")}</span>
                <div>
                  <h3>{risk.title}</h3>
                  <p>{risk.copy}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="closing page-shell" aria-labelledby="closing-title">
          <p className="section-kicker">The whole stack, in one slice</p>
          <h2 id="closing-title">Follow the rules. Shape the future.</h2>
          <p>
            Explore the app boundary now. Live vault actions remain unavailable
            until verified contracts are deployed.
          </p>
          <LandingCta />
        </section>
      </main>

      <footer className="site-footer page-shell">
        <a className="brand brand--footer" href="#top" aria-label="$CAKE home">
          $CAKE
        </a>
        <p>
          A crowd-powered, rules-based AI index for HyperEVM. Not investment
          advice.
        </p>
        <div className="site-footer__status">
          <span aria-hidden="true" />
          Protocol pre-launch
        </div>
      </footer>
    </>
>>>>>>> issue-18-landing-page:workers/www-cakeindex/app/page.tsx
  );
}
