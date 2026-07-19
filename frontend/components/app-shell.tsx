"use client";

import type { ReactNode } from "react";
import { Layers3, Menu } from "lucide-react";

import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

type NavigationItem = {
  href: string;
  label: string;
};

const defaultNavigation: readonly NavigationItem[] = [
  { href: "#index", label: "The index" },
  { href: "#methodology", label: "Methodology" },
  { href: "#governance", label: "Governance" },
];

type AppShellProps = {
  children: ReactNode;
  navigation?: readonly NavigationItem[];
};

function Brand() {
  return (
    <a
      href="#top"
      aria-label="$CAKE home"
      className="inline-flex min-h-11 items-center gap-2.5 rounded-lg font-semibold tracking-tight"
    >
      <span
        aria-hidden="true"
        className="inline-flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm"
      >
        <Layers3 className="size-4" />
      </span>
      <span>$CAKE</span>
    </a>
  );
}

function AppShell({ children, navigation = defaultNavigation }: AppShellProps) {
  return (
    <div id="top" className="flex min-h-dvh flex-col">
      <a
        href="#main-content"
        className="fixed top-3 left-3 z-[100] -translate-y-24 rounded-lg bg-primary px-4 py-3 font-semibold text-primary-foreground transition-transform focus:translate-y-0 motion-reduce:transition-none"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-40 border-b border-border/80 bg-background/88 backdrop-blur-xl">
        <div className="page-container flex h-16 items-center justify-between gap-4">
          <Brand />

          <nav
            aria-label="Primary"
            className="hidden items-center gap-1 md:flex"
          >
            {navigation.map((item) => (
              <Button key={item.href} variant="ghost" size="sm" asChild>
                <a href={item.href}>{item.label}</a>
              </Button>
            ))}
          </nav>

          <div className="flex items-center gap-1">
            <ThemeToggle />
            <Sheet>
              <SheetTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="md:hidden"
                  aria-label="Open navigation"
                >
                  <Menu aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent side="right">
                <SheetHeader>
                  <SheetTitle>Navigate $CAKE</SheetTitle>
                  <SheetDescription>
                    Explore the index, methodology, and governance model.
                  </SheetDescription>
                </SheetHeader>
                <nav aria-label="Mobile" className="grid gap-2 py-4">
                  {navigation.map((item) => (
                    <SheetClose key={item.href} asChild>
                      <a
                        href={item.href}
                        className="flex min-h-12 items-center rounded-lg px-4 text-base font-semibold transition-colors hover:bg-accent hover:text-accent-foreground"
                      >
                        {item.label}
                      </a>
                    </SheetClose>
                  ))}
                </nav>
              </SheetContent>
            </Sheet>
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>

      <footer className="border-t py-8">
        <div className="page-container flex flex-col gap-3 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <p>$CAKE · The Five Layer Cake index.</p>
          <p>Protocol interface foundation · Not an offer to invest.</p>
        </div>
      </footer>
    </div>
  );
}

export { AppShell, type AppShellProps, type NavigationItem };
