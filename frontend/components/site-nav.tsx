"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { LoginButton } from "@/components/login-button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { VaultRoll } from "@/components/vault-roll";
import type { HyperEvmNetwork } from "@/lib/web3/chains";

const LINKS = [
  { href: "/buy", label: "Buy" },
  { href: "/yield", label: "Yield" },
  { href: "/governance", label: "Governance" },
  { href: "/dividends", label: "Dividends" },
] as const;

function BrandMark({ network }: { network: HyperEvmNetwork | null }) {
  return (
    <Link className="brand" href="/" aria-label="$CAKE home">
      <span className="brand__mark" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      <span>$CAKE</span>
      {network ? (
        <span className={`brand__network brand__network--${network}`}>
          {network === "testnet" ? "Testnet" : "Mainnet"}
        </span>
      ) : null}
    </Link>
  );
}

export function SiteNav({
  web3Enabled,
  network,
}: {
  web3Enabled: boolean;
  network: HyperEvmNetwork | null;
}) {
  const pathname = usePathname();
  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);

  return (
    <header className="site-header">
      <div className="site-header__inner page-shell">
        <BrandMark network={network} />

        <nav aria-label="Primary navigation">
          {LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              aria-current={isActive(link.href) ? "page" : undefined}
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="site-header__actions">
          <VaultRoll />
          <LoginButton enabled={web3Enabled} />
          <Sheet>
            <SheetTrigger asChild>
              <button
                type="button"
                className="site-header__menu"
                aria-label="Open navigation"
              >
                <Menu aria-hidden="true" size={18} />
              </button>
            </SheetTrigger>
            <SheetContent side="right">
              <SheetHeader>
                <SheetTitle>Navigate $CAKE</SheetTitle>
                <SheetDescription>
                  Buy, track, govern, and manage the index.
                </SheetDescription>
              </SheetHeader>
              <nav aria-label="Mobile navigation" className="grid gap-2 py-4">
                {LINKS.map((link) => (
                  <SheetClose key={link.href} asChild>
                    <Link
                      href={link.href}
                      aria-current={isActive(link.href) ? "page" : undefined}
                      className="flex min-h-12 items-center rounded-lg px-4 text-base font-semibold transition-colors hover:bg-accent hover:text-accent-foreground"
                    >
                      {link.label}
                    </Link>
                  </SheetClose>
                ))}
              </nav>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
