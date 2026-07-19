"use client";

import * as React from "react";
import {
  CircleGauge,
  CloudOff,
  Database,
  Info,
  Menu,
  Sparkles,
} from "lucide-react";
import { ThemeProvider } from "next-themes";
import { toast } from "sonner";

import { EmptyState } from "@/components/states/empty-state";
import { ErrorState } from "@/components/states/error-state";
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
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Toaster } from "@/components/ui/sonner";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type UiSmokeStoryProps = {
  theme?: "dark" | "light";
};

function UiSmokeStory({ theme = "light" }: UiSmokeStoryProps) {
  const [allocation, setAllocation] = React.useState([40]);
  const [savedMessage, setSavedMessage] = React.useState("");

  function showSavedToast() {
    setSavedMessage("Preview settings saved locally.");
    toast.success("Preview saved", {
      description: "Your component preferences were saved for this session.",
    });
  }

  return (
    <ThemeProvider attribute="class" forcedTheme={theme}>
      <div className={theme}>
        <main
          data-testid="ui-smoke"
          className="min-h-screen bg-background p-5 text-foreground sm:p-8 lg:p-12"
        >
          <div className="mx-auto grid max-w-6xl gap-8">
            <header className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
              <div>
                <Badge variant="outline" className="mb-3">
                  <Sparkles aria-hidden="true" />
                  Component smoke
                </Badge>
                <h1 className="font-display text-4xl font-semibold tracking-tight sm:text-5xl">
                  $CAKE interface system
                </h1>
                <p className="mt-2 max-w-2xl text-muted-foreground">
                  Deterministic coverage for the shared shell, data, feedback,
                  and input patterns.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button>Primary action</Button>
                <Button variant="outline">Secondary</Button>
                <Button variant="ghost" size="icon" aria-label="Open menu">
                  <Menu aria-hidden="true" />
                </Button>
              </div>
            </header>

            <Separator />

            <section aria-labelledby="status-heading">
              <h2 id="status-heading" className="mb-4 text-lg font-semibold">
                Status and cards
              </h2>
              <div className="grid gap-4 md:grid-cols-3">
                <Card className="shadow-none">
                  <CardHeader>
                    <StatusBadge label="Healthy" status="success" />
                    <CardTitle>Vault connection</CardTitle>
                    <CardDescription>
                      Labels and icons reinforce every status color.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <p className="text-tabular font-display text-4xl">99.98%</p>
                  </CardContent>
                </Card>
                <Card className="shadow-none">
                  <CardHeader>
                    <StatusBadge label="Review" status="warning" />
                    <CardTitle>Allocation guardrail</CardTitle>
                    <CardDescription>
                      Warning surfaces remain readable in both themes.
                    </CardDescription>
                  </CardHeader>
                  <CardFooter>
                    <Button variant="secondary" size="sm">
                      Inspect
                    </Button>
                  </CardFooter>
                </Card>
                <Card className="shadow-none">
                  <CardHeader>
                    <StatusBadge label="Unavailable" status="danger" />
                    <CardTitle>Price source</CardTitle>
                    <CardDescription>
                      Error language explains the next useful action.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <StatusBadge label="Reference only" status="info" />
                  </CardContent>
                </Card>
              </div>
            </section>

            <section
              className="grid gap-6 lg:grid-cols-2"
              aria-label="Inputs and overlays"
            >
              <Card className="shadow-none">
                <CardHeader>
                  <CardTitle>Labelled inputs</CardTitle>
                  <CardDescription>
                    Error and description relationships are explicit.
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-6">
                  <Field>
                    <Label htmlFor="smoke-email">Notification email</Label>
                    <Input
                      id="smoke-email"
                      type="email"
                      defaultValue="invalid-address"
                      aria-invalid="true"
                      aria-describedby="smoke-email-description smoke-email-error"
                      aria-errormessage="smoke-email-error"
                    />
                    <FieldDescription id="smoke-email-description">
                      Used only for this component fixture.
                    </FieldDescription>
                    <FieldError id="smoke-email-error">
                      Enter an email address with an @ symbol.
                    </FieldError>
                  </Field>

                  <Field>
                    <div className="flex items-center justify-between gap-4">
                      <Label id="allocation-label">Models allocation</Label>
                      <output
                        htmlFor="allocation-slider"
                        className="text-tabular font-mono text-sm"
                      >
                        {allocation[0]}%
                      </output>
                    </div>
                    <Slider
                      id="allocation-slider"
                      value={allocation}
                      onValueChange={setAllocation}
                      thumbLabels={["Models allocation"]}
                      min={0}
                      max={100}
                      step={1}
                    />
                  </Field>
                </CardContent>
                <CardFooter className="flex flex-wrap gap-2">
                  <Dialog>
                    <DialogTrigger asChild>
                      <Button variant="outline">Open dialog</Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>Confirm target allocation</DialogTitle>
                        <DialogDescription>
                          Review the proposed weight before saving this local
                          component preview.
                        </DialogDescription>
                      </DialogHeader>
                      <DialogFooter>
                        <Button>Confirm preview</Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>

                  <Sheet>
                    <SheetTrigger asChild>
                      <Button variant="outline">Open sheet</Button>
                    </SheetTrigger>
                    <SheetContent>
                      <SheetHeader>
                        <SheetTitle>Allocation details</SheetTitle>
                        <SheetDescription>
                          A responsive side panel with trapped focus and Escape
                          dismissal.
                        </SheetDescription>
                      </SheetHeader>
                    </SheetContent>
                  </Sheet>
                </CardFooter>
              </Card>

              <Card className="shadow-none">
                <CardHeader>
                  <CardTitle>Disclosure and feedback</CardTitle>
                  <CardDescription>
                    Keyboard-operable detail and persistent confirmation.
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-5">
                  <Accordion type="single" collapsible>
                    <AccordionItem value="targets">
                      <AccordionTrigger>
                        How are targets resolved?
                      </AccordionTrigger>
                      <AccordionContent>
                        Public constraints normalize the crowd signal into a
                        valid five-layer target.
                      </AccordionContent>
                    </AccordionItem>
                    <AccordionItem value="execution">
                      <AccordionTrigger>
                        How is execution verified?
                      </AccordionTrigger>
                      <AccordionContent>
                        The resulting transaction path can be inspected
                        separately from the governance signal.
                      </AccordionContent>
                    </AccordionItem>
                  </Accordion>
                  <Alert variant="info">
                    <Info aria-hidden="true" />
                    <AlertTitle>Component fixture</AlertTitle>
                    <AlertDescription>
                      Values shown here are deterministic test content, not
                      protocol data.
                    </AlertDescription>
                  </Alert>
                  <Button onClick={showSavedToast}>Show toast</Button>
                  <p
                    role="status"
                    aria-live="polite"
                    className="min-h-5 text-sm"
                  >
                    {savedMessage}
                  </p>
                </CardContent>
              </Card>
            </section>

            <section aria-labelledby="table-heading">
              <h2 id="table-heading" className="mb-4 text-lg font-semibold">
                Responsive data table
              </h2>
              <Card className="gap-0 overflow-hidden py-0 shadow-none">
                <Table containerLabel="Layer target fixture">
                  <TableCaption className="sr-only">
                    Deterministic target weights used for component coverage.
                  </TableCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">Layer</TableHead>
                      <TableHead scope="col">Target</TableHead>
                      <TableHead scope="col">State</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell className="font-semibold">Models</TableCell>
                      <TableCell className="text-tabular">40.0%</TableCell>
                      <TableCell>
                        <StatusBadge label="In range" status="success" />
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="font-semibold">
                        Infrastructure
                      </TableCell>
                      <TableCell className="text-tabular">25.0%</TableCell>
                      <TableCell>
                        <StatusBadge label="Review" status="warning" />
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </Card>
            </section>

            <section
              className="grid gap-6 lg:grid-cols-2"
              aria-label="System states"
            >
              <EmptyState
                icon={<Database />}
                title="No proposals yet"
                description="New governance proposals will appear here when they are available."
                action={<Button variant="outline">Review methodology</Button>}
              />
              <ErrorState
                title="Unable to load the preview"
                description="Check the connection and try the component request again."
                action={<Button variant="outline">Try again</Button>}
              />
            </section>

            <section
              aria-busy="true"
              aria-label="Loading allocation preview"
              className="grid gap-3 rounded-2xl border p-6"
            >
              <span className="sr-only">Loading allocation preview</span>
              <div className="flex items-center gap-3">
                <Skeleton className="size-10 rounded-full" />
                <div className="grid flex-1 gap-2">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-64 max-w-full" />
                </div>
              </div>
              <Skeleton className="h-24 w-full" />
            </section>

            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <CircleGauge aria-hidden="true" className="size-4" />
              <span>
                Light, dark, mobile, keyboard, and reduced-motion coverage.
              </span>
              <CloudOff
                aria-hidden="true"
                className="ml-auto hidden size-4 sm:block"
              />
            </div>
          </div>
        </main>
        <Toaster position="bottom-right" richColors closeButton />
      </div>
    </ThemeProvider>
  );
}

export { UiSmokeStory, type UiSmokeStoryProps };
