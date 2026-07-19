import {
  ArrowDown,
  Blocks,
  ChartNoAxesCombined,
  CircleGauge,
  Landmark,
  Scale,
  Sparkles,
  Vote,
} from "lucide-react";

import { AppShell } from "@/components/app-shell";
import { MethodologyDialog } from "@/components/methodology-dialog";
import { StatusBadge } from "@/components/status-badge";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const layers = [
  {
    name: "Models",
    role: "Intelligence and model networks",
    colorClass: "bg-layer-models",
  },
  {
    name: "Infrastructure",
    role: "Compute, data, and decentralized rails",
    colorClass: "bg-layer-infrastructure",
  },
  {
    name: "Tooling",
    role: "Developer platforms and orchestration",
    colorClass: "bg-layer-tooling",
  },
  {
    name: "Applications",
    role: "Products that turn intelligence into utility",
    colorClass: "bg-layer-applications",
  },
  {
    name: "Services",
    role: "Markets, agents, and enabling services",
    colorClass: "bg-layer-services",
  },
] as const;

const principles = [
  {
    icon: Landmark,
    title: "Vault-native ownership",
    description:
      "ERC-4626 shares represent pro-rata exposure to one transparent basket.",
  },
  {
    icon: Scale,
    title: "Rules before discretion",
    description:
      "Published constraints translate allocation signals into reproducible targets.",
  },
  {
    icon: Vote,
    title: "Stake-weighted direction",
    description:
      "The crowd shapes target weights while execution remains independently verifiable.",
  },
] as const;

export default function Home() {
  return (
    <AppShell>
      <section className="relative overflow-hidden border-b">
        <div
          aria-hidden="true"
          className="cake-grid pointer-events-none absolute inset-0 [mask-image:linear-gradient(to_bottom,black,transparent_82%)] opacity-35"
        />
        <div className="page-container relative grid min-h-[calc(100dvh-4rem)] items-center gap-14 py-20 lg:grid-cols-[minmax(0,1.05fr)_minmax(25rem,0.95fr)] lg:py-24">
          <div className="max-w-3xl">
            <Badge variant="outline" className="mb-6 bg-background/80">
              <Sparkles aria-hidden="true" />
              Rules-based · Crowd-governed
            </Badge>
            <h1 className="font-display text-display text-balance">
              One share. Five layers of the AI economy.
            </h1>
            <div
              aria-hidden="true"
              className="cake-rule my-7 h-1.5 w-24 rounded-full"
            />
            <p className="max-w-2xl text-lg leading-relaxed text-pretty text-muted-foreground md:text-xl">
              $CAKE is a tokenized index designed to make the AI stack legible:
              models, infrastructure, tooling, applications, and services in one
              transparent vault.
            </p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row">
              <Button size="lg" asChild>
                <a href="#index">
                  Explore the index
                  <ArrowDown aria-hidden="true" />
                </a>
              </Button>
              <MethodologyDialog />
            </div>
          </div>

          <Card className="relative overflow-hidden border-primary/20 bg-card/90 backdrop-blur-sm">
            <div
              aria-hidden="true"
              className="cake-rule absolute inset-x-0 top-0 h-1"
            />
            <CardHeader>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs font-bold tracking-[0.16em] text-muted-foreground uppercase">
                  Illustrative target
                </p>
                <StatusBadge status="info" label="Pre-launch" />
              </div>
              <CardTitle className="font-display text-5xl tracking-tight">
                5 × 20%
              </CardTitle>
              <CardDescription>
                An equal-weight view demonstrates the five-layer framework. Live
                targets will follow the protocol&apos;s approved rules.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div
                role="img"
                aria-label="Five illustrative index layers, each at twenty percent"
                className="mb-7 flex h-3 overflow-hidden rounded-full"
              >
                {layers.map((layer) => (
                  <span
                    key={layer.name}
                    aria-hidden="true"
                    className={`flex-1 ${layer.colorClass}`}
                  />
                ))}
              </div>
              <ul className="grid gap-3" aria-label="Index layers">
                {layers.map((layer) => (
                  <li
                    key={layer.name}
                    className="grid grid-cols-[auto_1fr_auto] items-center gap-3 text-sm"
                  >
                    <span
                      aria-hidden="true"
                      className={`size-2.5 rounded-full ${layer.colorClass}`}
                    />
                    <span className="font-medium">{layer.name}</span>
                    <span className="text-tabular font-mono text-xs text-muted-foreground">
                      20.0%
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </section>

      <section id="index" className="section-space scroll-mt-16">
        <div className="page-container">
          <div className="max-w-3xl">
            <p className="mb-4 text-xs font-bold tracking-[0.18em] text-primary uppercase">
              The index
            </p>
            <h2 className="font-display text-title text-balance">
              A clear frame for a fast-moving stack.
            </h2>
            <p className="mt-5 text-lg leading-relaxed text-muted-foreground">
              Five durable layers organize the assets. A single share packages
              the resulting basket without hiding how it is constructed.
            </p>
          </div>

          <div className="mt-12 grid gap-5 lg:grid-cols-3">
            {principles.map(({ icon: Icon, title, description }) => (
              <Card key={title} className="h-full shadow-none">
                <CardHeader>
                  <span className="mb-3 flex size-11 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                    <Icon aria-hidden="true" className="size-5" />
                  </span>
                  <CardTitle>{title}</CardTitle>
                  <CardDescription>{description}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>

          <Card className="mt-10 gap-0 overflow-hidden py-0">
            <Table containerLabel="Illustrative five-layer index allocation">
              <TableCaption className="sr-only">
                The five index layers and their illustrative equal target
                weights.
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Layer</TableHead>
                  <TableHead scope="col">Role in the stack</TableHead>
                  <TableHead scope="col" className="text-right">
                    Illustrative target
                  </TableHead>
                  <TableHead scope="col">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {layers.map((layer) => (
                  <TableRow key={layer.name}>
                    <TableCell className="font-semibold">
                      <span className="inline-flex items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className={`size-2.5 rounded-full ${layer.colorClass}`}
                        />
                        {layer.name}
                      </span>
                    </TableCell>
                    <TableCell className="min-w-72 whitespace-normal text-muted-foreground">
                      {layer.role}
                    </TableCell>
                    <TableCell className="text-tabular text-right font-mono text-xs">
                      20.0%
                    </TableCell>
                    <TableCell>
                      <StatusBadge label="Illustrative" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </div>
      </section>

      <section id="methodology" className="scroll-mt-16 border-y bg-card">
        <div className="page-container section-space grid gap-12 lg:grid-cols-[0.8fr_1.2fr] lg:gap-20">
          <div>
            <p className="mb-4 text-xs font-bold tracking-[0.18em] text-primary uppercase">
              Methodology
            </p>
            <h2 className="font-display text-title text-balance">
              Govern the target. Verify the path.
            </h2>
            <p className="mt-5 text-lg leading-relaxed text-muted-foreground">
              The protocol is designed around explicit stages, keeping
              collective choice, rule resolution, and execution easy to inspect.
            </p>
          </div>

          <Accordion type="single" collapsible defaultValue="signal">
            <AccordionItem value="signal">
              <AccordionTrigger>1. Stake-weighted signal</AccordionTrigger>
              <AccordionContent>
                Eligible participants express target allocations across the five
                layers. Voting power is weighted by stake under the governance
                rules.
              </AccordionContent>
            </AccordionItem>
            <AccordionItem value="resolve">
              <AccordionTrigger>2. Deterministic resolution</AccordionTrigger>
              <AccordionContent>
                Public constraints convert the crowd&apos;s signal into a valid
                target basket, including any bounds and normalization required
                by the methodology.
              </AccordionContent>
            </AccordionItem>
            <AccordionItem value="execute">
              <AccordionTrigger>3. HyperCore execution</AccordionTrigger>
              <AccordionContent>
                Approved target changes are rebalanced through HyperCore&apos;s
                CoreWriter path while the ERC-4626 vault continues to account
                for shares.
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>
      </section>

      <section id="governance" className="section-space scroll-mt-16">
        <div className="page-container">
          <Card className="relative overflow-hidden border-0 bg-foreground px-1 py-1 text-background shadow-card dark:border dark:bg-card dark:p-0 dark:text-card-foreground">
            <div
              aria-hidden="true"
              className="cake-rule absolute inset-0 opacity-55"
            />
            <CardContent className="relative grid gap-10 rounded-[calc(var(--radius)+0.65rem)] bg-foreground/94 px-6 py-10 sm:px-10 lg:grid-cols-[1fr_auto] lg:items-end lg:px-14 lg:py-14 dark:bg-card/94">
              <div className="max-w-3xl">
                <div className="mb-5 flex size-12 items-center justify-center rounded-xl bg-white/10 dark:bg-primary/15">
                  <ChartNoAxesCombined aria-hidden="true" className="size-5" />
                </div>
                <h2 className="font-display text-title text-balance">
                  An index shaped in public.
                </h2>
                <p className="mt-5 max-w-2xl text-base leading-relaxed text-white/75 dark:text-muted-foreground">
                  Allocation intent belongs to the crowd; accounting and
                  execution belong to transparent, auditable systems.
                </p>
              </div>
              <Button variant="secondary" size="lg" asChild>
                <a href="#methodology">Review the process</a>
              </Button>
            </CardContent>
          </Card>

          <Separator className="my-10" />

          <Alert variant="info">
            <CircleGauge aria-hidden="true" />
            <AlertTitle>Interface foundation</AlertTitle>
            <AlertDescription>
              This scaffold establishes the visual and accessibility system.
              Live vault, voting, and allocation data will connect through their
              own reviewed interfaces.
            </AlertDescription>
          </Alert>

          <div className="mt-6 flex items-center gap-2 text-xs text-muted-foreground">
            <Blocks aria-hidden="true" className="size-4" />
            <span>
              Composable by design; no live protocol data is shown here.
            </span>
          </div>
        </div>
      </section>
    </AppShell>
  );
}
