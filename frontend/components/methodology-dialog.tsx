"use client";

import { ArrowRight, Vote } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

function MethodologyDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="lg">
          How rebalancing works
          <ArrowRight aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <div className="mb-2 flex size-11 items-center justify-center rounded-xl bg-accent text-accent-foreground">
            <Vote aria-hidden="true" className="size-5" />
          </div>
          <DialogTitle>From collective signal to target basket</DialogTitle>
          <DialogDescription>
            $CAKE separates transparent allocation intent from execution so each
            step can be inspected independently.
          </DialogDescription>
        </DialogHeader>
        <ol className="grid gap-4 text-sm">
          {[
            [
              "01",
              "Signal",
              "Stake-weighted voting expresses target allocations.",
            ],
            [
              "02",
              "Resolve",
              "Published rules turn the vote into one target basket.",
            ],
            [
              "03",
              "Rebalance",
              "The vault routes approved changes through HyperCore.",
            ],
          ].map(([step, title, description]) => (
            <li key={step} className="grid grid-cols-[2.5rem_1fr] gap-3">
              <span className="text-tabular font-mono text-xs font-bold text-primary">
                {step}
              </span>
              <span>
                <strong className="block font-semibold">{title}</strong>
                <span className="mt-1 block leading-relaxed text-muted-foreground">
                  {description}
                </span>
              </span>
            </li>
          ))}
        </ol>
        <DialogFooter>
          <DialogClose asChild>
            <Button asChild>
              <a href="#methodology">Read the methodology</a>
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { MethodologyDialog };
