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
  );
}
