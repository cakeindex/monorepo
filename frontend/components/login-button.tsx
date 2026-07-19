"use client";

import { useLogin, useLogout, usePrivy } from "@privy-io/react-auth";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAccount } from "wagmi";

function truncateAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Header login/account control. When the global web3 providers were skipped
 * (config missing or invalid) it degrades to a plain link to the isolated
 * wallet page and never touches the Privy or wagmi hooks.
 */
export function LoginButton({ enabled }: { enabled: boolean }) {
  if (!enabled) {
    return (
      <Link
        className="button button--compact login-button"
        href="/wallet"
        prefetch={false}
      >
        <span>Login</span>
        <span className="button__arrow" aria-hidden="true">
          →
        </span>
      </Link>
    );
  }

  return <PrivyLoginButton />;
}

function PrivyLoginButton() {
  const { ready, authenticated } = usePrivy();
  const account = useAccount();
  const { login } = useLogin();
  const { logout } = useLogout();
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1_600);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  useEffect(() => {
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (
        menuRef.current?.open &&
        event.target instanceof Node &&
        !menuRef.current.contains(event.target)
      ) {
        menuRef.current.open = false;
      }
    };
    document.addEventListener("click", closeOnOutsideClick);
    return () => document.removeEventListener("click", closeOnOutsideClick);
  }, []);

  const address = account.address;

  if (!ready || !authenticated || !address) {
    return (
      <button
        className="button button--compact login-button"
        type="button"
        disabled={!ready}
        onClick={() => login()}
      >
        <span>{ready ? "Login" : "Loading…"}</span>
        <span className="button__arrow" aria-hidden="true">
          →
        </span>
      </button>
    );
  }

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <details className="account-menu" ref={menuRef}>
      <summary className="account-menu__trigger">
        <span className="account-menu__dot" aria-hidden="true" />
        {truncateAddress(address)}
      </summary>
      <div className="account-menu__list" role="menu">
        <button
          type="button"
          role="menuitem"
          onClick={() => void copyAddress()}
        >
          {copied ? "Copied" : "Copy address"}
        </button>
        <button type="button" role="menuitem" onClick={() => void logout()}>
          Disconnect
        </button>
      </div>
    </details>
  );
}
