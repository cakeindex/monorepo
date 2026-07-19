import { loadConfig } from "./config.ts";
import { ViemProtocolGateway } from "./chain/viem-gateway.ts";
import { KeeperError, errorClass, sanitizedErrorMessage } from "./errors.ts";
import { KeeperJournal } from "./journal.ts";
import { RebalanceKeeper } from "./keeper.ts";
import {
  FileAlertStateStore,
  createAlertManager,
} from "./observability/alerts.ts";
import { createLogger } from "./observability/logger.ts";
import {
  HealthState,
  KeeperMetrics,
  startMetricsServer,
} from "./observability/metrics.ts";

interface CliOptions {
  readonly fencedLockTakeover: boolean;
  readonly help: boolean;
  readonly once: boolean;
}

const FENCED_LOCK_TAKEOVER_ACKNOWLEDGEMENT =
  "I_HAVE_FENCED_THE_PREVIOUS_KEEPER_HOST";

function parseCli(arguments_: readonly string[]): CliOptions {
  let help = false;
  let once = false;
  let fencedLockTakeover = false;
  for (const argument of arguments_) {
    if (argument === "--help" || argument === "-h") help = true;
    else if (argument === "--once") once = true;
    else if (argument === "--fenced-lock-takeover") fencedLockTakeover = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }
  return { fencedLockTakeover, help, once };
}

function printHelp(): void {
  process.stdout.write(
    [
      "CAKE rebalance keeper",
      "",
      "Usage: bun run src/main.ts [--once]",
      "",
      "  --once  Run one discovery/recovery cycle and exit.",
      "  --fenced-lock-takeover  Recover a journal from an externally fenced host.",
      "  --help  Show this help.",
      "",
      "Configuration is read from the environment; see .env.example.",
      "",
    ].join("\n"),
  );
}

export async function main(arguments_: readonly string[] = process.argv.slice(2)): Promise<number> {
  const cli = parseCli(arguments_);
  if (cli.help) {
    printHelp();
    return 0;
  }

  const config = loadConfig();
  if (
    cli.fencedLockTakeover &&
    process.env.FENCED_LOCK_TAKEOVER_ACK !==
      FENCED_LOCK_TAKEOVER_ACKNOWLEDGEMENT
  ) {
    throw new KeeperError(
      `FENCED_LOCK_TAKEOVER_ACK must equal ${FENCED_LOCK_TAKEOVER_ACKNOWLEDGEMENT}`,
      "invalid_configuration",
      false,
    );
  }
  const mode = config.dryRun ? "dry-run" : config.network;
  const logger = createLogger({
    baseFields: {
      chainId: config.chainId,
      controller: config.contracts.controller,
      deployment: config.deploymentNamespace,
      keeper: config.contracts.keeper,
      mode,
      network: config.network,
    },
    minimumLevel: config.logLevel,
  });
  const health = new HealthState();
  const metrics = new KeeperMetrics({
    mode,
    namespace: config.metrics.namespace,
    network: config.network,
  });
  let metricsServer: Bun.Server<undefined> | undefined;
  let journal: KeeperJournal | undefined;

  let stopping = false;
  const abortController = new AbortController();
  let forcedShutdownTimer: ReturnType<typeof setTimeout> | undefined;
  const requestShutdown = (signalName: string): void => {
    if (stopping) {
      abortController.abort(
        new KeeperError(
          `Keeper received a second shutdown signal (${signalName})`,
          "shutdown",
          false,
        ),
      );
      return;
    }
    stopping = true;
    health.setNotReady(`shutdown_requested:${signalName}`);
    logger.warn("shutdown_requested", {
      graceMs: config.timing.shutdownGraceMs,
      signal: signalName,
    });
    forcedShutdownTimer = setTimeout(() => {
      abortController.abort(
        new KeeperError("Keeper shutdown grace period elapsed", "shutdown", false),
      );
    }, config.timing.shutdownGraceMs);
  };
  const onSigint = (): void => requestShutdown("SIGINT");
  const onSigterm = (): void => requestShutdown("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  try {
    const openedJournal = new KeeperJournal(config.journalPath, {
      allowFencedCrossHostTakeover: cli.fencedLockTakeover,
      hostIdentity: config.hostIdentity,
    });
    journal = openedJournal;
    if (openedJournal.processLock?.fencedCrossHostTakeover === true) {
      logger.error("fenced_cross_host_journal_takeover", {
        journalPath: config.journalPath,
      });
    }
    const alertManager = createAlertManager({
      cooldownMs: config.alerts.cooldownMs,
      logger,
      store: new FileAlertStateStore(`${config.journalPath}.alerts.json`),
      ...(config.alerts.enabled && config.alerts.webhookUrl !== undefined
        ? {
            webhook: {
              signal: abortController.signal,
              timeoutMs: config.timing.rpcTimeoutMs,
              url: config.alerts.webhookUrl.reveal(),
            },
          }
        : {}),
    });
    const gateway = new ViemProtocolGateway({
      confirmations: config.timing.receiptConfirmations,
      controller: config.contracts.controller,
      expectedInterfaceVersion: config.contracts.expectedInterfaceVersion,
      ...(config.checkpoint === undefined
        ? {}
        : { expectedCheckpoint: config.checkpoint }),
      keeper: config.contracts.keeper,
      maximumFeePerGas: config.gas.maxFeePerGasWei,
      network: config.network,
      ...(config.contracts.expectedControllerCodeHash === undefined
        ? {}
        : {
            expectedControllerCodeHash:
              config.contracts.expectedControllerCodeHash,
          }),
      ...(config.contracts.expectedVaultCodeHash === undefined
        ? {}
        : {
            expectedVaultCodeHash: config.contracts.expectedVaultCodeHash,
          }),
      ...(config.signing.mode === "private-key"
        ? { privateKey: config.signing.privateKey.reveal() }
        : {}),
      rpcTimeoutMs: config.timing.rpcTimeoutMs,
      rpcUrl: config.rpcUrl,
      signal: abortController.signal,
      vault: config.contracts.vault,
    });
    const keeper = new RebalanceKeeper({
      admissionAllowed: () => !stopping,
      alerts: alertManager,
      config,
      gateway,
      journal: openedJournal,
      logger,
      metrics,
    });
    metricsServer = config.metrics.enabled
      ? startMetricsServer({
          health,
          hostname: config.metrics.host,
          metricsPath: config.metrics.path,
          port: config.metrics.port,
          registry: metrics.registry,
        })
      : undefined;

    logger.info("keeper_starting", {
      dryRun: config.dryRun,
      journalPath: config.journalPath,
      metricsEnabled: config.metrics.enabled,
    });
    const flushAlertDeliveries = async (): Promise<boolean> => {
      try {
        const results = await alertManager.flushPending();
        const pending = results.filter((result) => result.status === "pending");
        const pendingSinkDeliveries = pending.reduce(
          (total, result) => total + result.remainingSinks.length,
          0,
        );
        metrics.setPendingAlertDeliveries(pendingSinkDeliveries);
        if (pending.length > 0) {
          logger.error("alert_recovery_delivery_pending", {
            pendingAlerts: pending.length,
            pendingSinkDeliveries,
            remainingSinks: [
              ...new Set(pending.flatMap((result) => result.remainingSinks)),
            ],
          });
          return false;
        }
        return true;
      } catch (error) {
        logger.error("alert_recovery_failed", {
          errorClass: errorClass(error),
          errorMessage: sanitizedErrorMessage(error),
          failureReason:
            error instanceof KeeperError ? error.reason : "repeated_failure",
        });
        return false;
      }
    };
    await flushAlertDeliveries();
    await keeper.initialize(abortController.signal);
    logger.info("keeper_started", {
      recoveredActiveAction: openedJournal.getActive()?.actionKey,
    });

    while (!stopping) {
      try {
        const outcome = await keeper.runCycle(abortController.signal);
        logger.info("keeper_cycle_completed", { outcome });
        if (outcome === "blocked") {
          health.setNotReady("safety_guard_blocked");
        } else {
          health.setReady();
        }
      } catch (error) {
        if (stopping && abortController.signal.aborted) break;
        if (cli.once) throw error;
        health.setNotReady(error instanceof Error ? error : "keeper_cycle_failed");
        logger.error("keeper_cycle_failed", {
          errorClass: errorClass(error),
          errorMessage: sanitizedErrorMessage(error),
          failureReason:
            error instanceof KeeperError ? error.reason : "repeated_failure",
        });
      } finally {
        if (!(await flushAlertDeliveries())) {
          health.setNotReady("alert_delivery_pending");
        }
      }

      if (cli.once || stopping) break;

      if (!stopping) {
        try {
          await new Promise<void>((resolve, reject) => {
            const onAbort = (): void => {
              clearTimeout(timer);
              reject(abortController.signal.reason);
            };
            const timer = setTimeout(() => {
              abortController.signal.removeEventListener("abort", onAbort);
              resolve();
            }, config.timing.loopIntervalMs);
            abortController.signal.addEventListener(
              "abort",
              onAbort,
              { once: true },
            );
          });
        } catch {
          if (!stopping) throw abortController.signal.reason;
        }
      }
    }

    logger.info("keeper_stopped", {
      activeAction: openedJournal.getActive()?.actionKey,
      graceful: !abortController.signal.aborted,
    });
    return 0;
  } catch (error) {
    health.setUnhealthy(error instanceof Error ? error : "keeper_fatal_error");
    logger.error("keeper_fatal_error", {
      errorClass: errorClass(error),
      errorMessage: sanitizedErrorMessage(error),
      failureReason:
        error instanceof KeeperError ? error.reason : "repeated_failure",
    });
    return 1;
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    if (forcedShutdownTimer !== undefined) clearTimeout(forcedShutdownTimer);
    metricsServer?.stop(true);
    journal?.close();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({
        errorClass: errorClass(error),
        errorMessage: sanitizedErrorMessage(error),
        event: "keeper_bootstrap_failed",
        level: "error",
        timestamp: new Date().toISOString(),
      })}\n`,
    );
    process.exitCode = 1;
  }
}
