import { describe, expect, it } from "bun:test";

import { KeeperError, sanitizedErrorMessage } from "../src/errors.ts";
import {
  AlertManager,
  MemoryAlertStateStore,
  WebhookAlertSink,
  createAlertManager,
  type AlertNotification,
  type AlertSink,
} from "../src/observability/alerts.ts";
import {
  createLogger,
  redactForLogging,
} from "../src/observability/logger.ts";
import {
  HealthState,
  KeeperMetrics,
  PrometheusRegistry,
  createMetricsHandler,
  startMetricsServer,
} from "../src/observability/metrics.ts";

const RAW_TRANSACTION = `0x${"ab".repeat(100)}`;
const TRANSACTION_HASH = `0x${"cd".repeat(32)}`;

describe("structured logger", () => {
  it("recursively redacts credentials, URLs, raw transactions, and error data", () => {
    const lines: string[] = [];
    const logger = createLogger({
      minimumLevel: "debug",
      now: () => new Date("2026-07-18T12:00:00.000Z"),
      output: (line) => lines.push(line),
      service: "keeper-test",
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    logger.error("phase_failed", {
      authorization: "Bearer never-log-this",
      circular,
      error: new KeeperError(
        `RPC https://user:password@example.invalid/rpc?apiKey=secret authorization=credential`,
        "rpc_failure",
        true,
      ),
      nested: [
        {
          rawTransaction: RAW_TRANSACTION,
          rpcUrl: "wss://secret.example.invalid/path?token=credential",
          transactionHash: TRANSACTION_HASH,
        },
      ],
      signer: { private_key: "not-a-real-key", seedPhrase: "word word word" },
      value: 42n,
    });

    expect(lines).toHaveLength(1);
    const encoded = lines[0] ?? "";
    const record = JSON.parse(encoded) as Record<string, unknown>;
    expect(record).toMatchObject({
      event: "phase_failed",
      level: "error",
      service: "keeper-test",
      timestamp: "2026-07-18T12:00:00.000Z",
      value: "42",
    });
    expect(encoded).not.toContain("never-log-this");
    expect(encoded).not.toContain("user:password");
    expect(encoded).not.toContain("secret.example.invalid");
    expect(encoded).not.toContain(RAW_TRANSACTION);
    expect(encoded).not.toContain("not-a-real-key");
    expect(encoded).not.toContain("word word word");
    expect(encoded).toContain(TRANSACTION_HASH);
    expect(encoded).toContain("[redacted-url]");
    expect(encoded).toContain("[circular]");
    expect(record.error).toMatchObject({
      class: "KeeperError",
      reason: "rpc_failure",
      retryable: true,
    });
  });

  it("redacts nested maps and honors level filtering on child loggers", () => {
    const lines: string[] = [];
    const logger = createLogger({
      baseFields: { apiKey: "base-secret", deployment: "testnet-a" },
      minimumLevel: "info",
      output: (line) => lines.push(line),
    });
    const child = logger.child({ component: "receipt-watcher" });

    child.debug("hidden", { secret: "hidden-secret" });
    child.info("visible", {
      values: new Map<string, string>([
        ["authorization", "map-secret"],
        ["public", "ok"],
      ]),
    });

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("base-secret");
    expect(lines[0]).not.toContain("map-secret");
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      apiKey: "[redacted]",
      component: "receipt-watcher",
      deployment: "testnet-a",
      event: "visible",
    });
  });

  it("fully redacts authorization headers, cookies, and mnemonic tails", () => {
    const messages = [
      "Authorization: Bearer SUPERSECRET123",
      "Proxy-Authorization=Basic cHJveHktdXNlcjpwYXNz",
      "Bearer STANDALONE-CREDENTIAL",
      "Cookie: session=COOKIE-SECRET; csrf=CSRF-SECRET",
      "Set-Cookie: sid=SET-COOKIE-SECRET; Path=/; HttpOnly",
      "mnemonic: alpha beta gamma MNEMONIC-TAIL",
    ];
    const forbidden = [
      "SUPERSECRET123",
      "cHJveHktdXNlcjpwYXNz",
      "STANDALONE-CREDENTIAL",
      "COOKIE-SECRET",
      "CSRF-SECRET",
      "SET-COOKIE-SECRET",
      "MNEMONIC-TAIL",
    ];

    for (const message of messages) {
      const errorOutput = sanitizedErrorMessage(new Error(message));
      const logOutput = JSON.stringify(redactForLogging(message));
      expect(errorOutput).toContain("[redacted]");
      expect(logOutput).toContain("[redacted]");
      for (const secret of forbidden) {
        expect(errorOutput).not.toContain(secret);
        expect(logOutput).not.toContain(secret);
      }
    }
  });

  it("bounds recursive and oversized values", () => {
    expect(
      redactForLogging({ nested: { deeper: { value: "abcdef" } } }, {
        maxDepth: 2,
        maxStringLength: 3,
      }),
    ).toEqual({ nested: { deeper: "[max-depth]" } });
    expect(redactForLogging("abcdef", { maxStringLength: 3 })).toBe(
      "abc...[truncated:3]",
    );
  });
});

describe("Prometheus metrics", () => {
  it("allows only declared bounded labels and renders valid counters and histograms", () => {
    const registry = new PrometheusRegistry({ maxSeriesPerMetric: 2 });
    const attempts = registry.counter("test_attempts_total", "Test attempts.", {
      phase: ["idle", "complete"],
    });
    const latency = registry.histogram(
      "test_latency_seconds",
      "Test latency.",
      [0.1, 1],
      { operation: ["read"] },
    );

    attempts.increment({ phase: "idle" });
    attempts.increment({ phase: "idle" }, 2);
    latency.observe({ operation: "read" }, 0.25);

    expect(() => attempts.increment({ phase: "epoch-12345" })).toThrow(
      "unapproved value",
    );
    expect(() => attempts.increment({ extra: "x", phase: "idle" })).toThrow(
      "requires exactly these labels",
    );

    const rendered = registry.render();
    expect(rendered).toContain("# TYPE test_attempts_total counter");
    expect(rendered).toContain('test_attempts_total{phase="idle"} 3');
    expect(rendered).toContain(
      'test_latency_seconds_bucket{operation="read",le="0.1"} 0',
    );
    expect(rendered).toContain(
      'test_latency_seconds_bucket{operation="read",le="1"} 1',
    );
    expect(rendered).toContain("test_latency_seconds_count{operation=\"read\"} 1");
  });

  it("exposes explicit keeper metrics with unknown phase/action bucketing", () => {
    const metrics = new KeeperMetrics({ mode: "dry-run", network: "testnet" });
    metrics.incrementPhaseAttempt(999, 999);
    metrics.incrementPhaseResult("snapshot", "start", "success");
    metrics.incrementFailure("rpc_failure", true);
    metrics.incrementReceipt("snapshot", "success");
    metrics.incrementCoreVerification("awaiting_core", "pending");
    metrics.setOrderOutcome("partial", 2);
    metrics.observeLatency("simulation", 250);
    metrics.observeGas("used", 125_000n);
    metrics.markChainRead(true, 1_700_000_000_000);
    metrics.setChainHead(1_700_000_000n, 1_000);
    metrics.setAdmissionQuarantined(true);
    metrics.setPendingAlertDeliveries(2);
    metrics.setLastCompletedEpoch(12n);
    metrics.setSignerBalanceWei(1_000_000_000_000_000_000n);
    metrics.setWindowRemainingSeconds(600);
    metrics.setPendingTransactionAgeSeconds(4);
    metrics.setJournalBacklog(1);
    metrics.setSafetySignal("accounting_healthy", true);

    const rendered = metrics.registry.render();
    expect(rendered).toContain(
      'cake_keeper_info{mode="dry-run",network="testnet"} 1',
    );
    expect(rendered).toContain(
      'cake_keeper_phase_attempts_total{action="unknown",phase="unknown"} 1',
    );
    expect(rendered).toContain(
      'cake_keeper_failures_total{reason="rpc_failure",retryable="true"} 1',
    );
    expect(rendered).toContain("cake_keeper_chain_head_age_seconds 1");
    expect(rendered).toContain("cake_keeper_admission_quarantined 1");
    expect(rendered).toContain("cake_keeper_pending_alert_sink_deliveries 2");
    expect(rendered).not.toContain(TRANSACTION_HASH);
  });
});

describe("metrics and health HTTP handler", () => {
  it("serves metrics, liveness, and fail-closed readiness", async () => {
    const registry = new PrometheusRegistry();
    const up = registry.gauge("test_up", "Test health.");
    up.set({}, 1);
    const health = new HealthState({
      now: () => new Date("2026-07-18T12:00:00.000Z"),
    });
    const handler = createMetricsHandler({ health, registry });

    const live = handler(new Request("http://keeper.local/healthz"));
    expect(live.status).toBe(200);
    expect(await live.json()).toMatchObject({ status: "ok" });

    const notReady = handler(new Request("http://keeper.local/readyz"));
    expect(notReady.status).toBe(503);
    expect(await notReady.json()).toMatchObject({
      reason: "startup_checks_pending",
      status: "not_ready",
    });

    health.setReady();
    expect(handler(new Request("http://keeper.local/readyz")).status).toBe(200);
    health.setUnhealthy(
      "RPC https://secret.example.invalid/rpc?token=hidden token=credential",
    );
    const unhealthy = handler(new Request("http://keeper.local/healthz"));
    expect(unhealthy.status).toBe(503);
    expect(await unhealthy.text()).not.toContain("secret.example.invalid");

    const metrics = handler(new Request("http://keeper.local/metrics"));
    expect(metrics.status).toBe(200);
    expect(metrics.headers.get("content-type")).toContain("version=0.0.4");
    expect(await metrics.text()).toContain("test_up 1");

    const head = handler(
      new Request("http://keeper.local/metrics", { method: "HEAD" }),
    );
    expect(await head.text()).toBe("");
    expect(
      handler(new Request("http://keeper.local/metrics", { method: "POST" })).status,
    ).toBe(405);
    expect(handler(new Request("http://keeper.local/unknown")).status).toBe(404);
  });

  it("starts a Bun HTTP server", async () => {
    const registry = new PrometheusRegistry();
    const health = new HealthState();
    const server = startMetricsServer({
      health,
      hostname: "127.0.0.1",
      port: 0,
      registry,
    });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/healthz`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "ok" });
    } finally {
      await server.stop(true);
    }
  });
});

class CaptureSink implements AlertSink {
  readonly alerts: AlertNotification[] = [];
  fail = false;

  constructor(readonly name: string) {}

  async send(alert: AlertNotification): Promise<void> {
    if (this.fail) {
      throw new Error("sink unavailable with token=do-not-log");
    }
    this.alerts.push(alert);
  }
}

describe("alert manager", () => {
  it("cancels an in-flight webhook when keeper shutdown is forced", async () => {
    const shutdown = new AbortController();
    const fetchUntilAborted = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted === true) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      })) as typeof fetch;
    const sink = new WebhookAlertSink({
      fetch: fetchUntilAborted,
      signal: shutdown.signal,
      timeoutMs: 60_000,
      url: "https://alerts.example.invalid/keeper",
    });
    const delivery = sink.send({
      alert_id: "alert-1",
      context: {},
      dedupe_key: "shutdown-test",
      failure_reason: "shutdown",
      observed_at: "2026-07-18T12:00:00.000Z",
      occurrence_count: 1,
      severity: "critical",
      summary: "shutdown",
      suppressed_since_last: 0,
    });
    shutdown.abort(new Error("forced shutdown"));
    await expect(delivery).rejects.toThrow("forced shutdown");
  });

  it("persists dedupe cooldown and recursively sanitizes alert context", async () => {
    let now = 1_000;
    const store = new MemoryAlertStateStore();
    const firstSink = new CaptureSink("capture");
    const firstManager = new AlertManager({
      cooldownMs: 1_000,
      nowMs: () => now,
      sinks: [firstSink],
      store,
    });

    const first = await firstManager.trigger({
      context: {
        epoch: 7n,
        nested: {
          rawTransaction: RAW_TRANSACTION,
          rpcUrl: "https://secret.example.invalid/rpc?token=credential",
        },
        phase: 2,
        transactionHash: TRANSACTION_HASH,
      },
      reason: "risk_tripped",
      severity: "critical",
      summary: "Risk trip from https://secret.example.invalid",
    });
    expect(first.status).toBe("delivered");
    expect(firstSink.alerts).toHaveLength(1);
    const encoded = JSON.stringify(firstSink.alerts[0]);
    expect(encoded).not.toContain("secret.example.invalid");
    expect(encoded).not.toContain(RAW_TRANSACTION);
    expect(encoded).toContain(TRANSACTION_HASH);
    expect(first.alert.context).toMatchObject({
      epoch: "7",
      phase: 2,
      phase_name: "trading",
    });

    now = 1_500;
    const secondSink = new CaptureSink("capture");
    const recoveredManager = new AlertManager({
      cooldownMs: 1_000,
      nowMs: () => now,
      sinks: [secondSink],
      store,
    });
    const suppressed = await recoveredManager.trigger({
      context: { epoch: 7n, phase: 2 },
      reason: "risk_tripped",
      severity: "critical",
      summary: "Risk still tripped",
    });
    expect(suppressed.status).toBe("suppressed");
    expect(suppressed.cooldownRemainingMs).toBe(500);
    expect(secondSink.alerts).toHaveLength(0);

    now = 2_000;
    const delivered = await recoveredManager.trigger({
      context: { epoch: 7n, phase: 2 },
      reason: "risk_tripped",
      severity: "critical",
      summary: "Risk still tripped",
    });
    expect(delivered.status).toBe("delivered");
    expect(delivered.alert.occurrence_count).toBe(3);
    expect(delivered.alert.suppressed_since_last).toBe(1);
    expect(secondSink.alerts).toHaveLength(1);
  });

  it("counts consecutive failures and resets them on success", async () => {
    let now = 10_000;
    const sink = new CaptureSink("capture");
    const manager = new AlertManager({
      cooldownMs: 0,
      nowMs: () => now++,
      sinks: [sink],
    });
    const input = {
      context: { epoch: 9n, phase: 3 },
      failureKey: "epoch-9:awaiting-core",
      reason: "rpc_failure" as const,
      threshold: 3,
    };

    expect((await manager.recordFailure(input)).consecutiveFailures).toBe(1);
    expect((await manager.recordFailure(input)).consecutiveFailures).toBe(2);
    const third = await manager.recordFailure(input);
    expect(third.consecutiveFailures).toBe(3);
    expect(third.alert?.status).toBe("delivered");
    expect(third.alert?.alert.failure_reason).toBe("repeated_failure");
    expect(third.alert?.alert.context).toMatchObject({
      consecutive_failures: 3,
      original_failure_reason: "rpc_failure",
    });

    await manager.recordSuccess(input.failureKey);
    expect((await manager.recordFailure(input)).consecutiveFailures).toBe(1);
  });

  it("adapts keeper operational alerts and permits immediate recurrence after resolution", async () => {
    const sink = new CaptureSink("capture");
    const manager = new AlertManager({
      cooldownMs: 60_000,
      nowMs: () => 50_000,
      sinks: [sink],
    });
    const alert = {
      fields: { epoch: 11n, phase: 3 },
      key: "core-delay:11",
      severity: "warning" as const,
      summary: "Core action is delayed",
      type: "core_action_delayed" as const,
    };

    await manager.emit(alert);
    expect(sink.alerts[0]).toMatchObject({
      dedupe_key: "core-delay:11",
      failure_reason: "core_verification_timeout",
    });
    await manager.resolve(alert.key);
    await manager.emit(alert);
    expect(sink.alerts).toHaveLength(2);
  });

  it("surfaces an operational alert sink failure after persisting it for retry", async () => {
    const store = new MemoryAlertStateStore();
    const unavailable = new CaptureSink("webhook");
    unavailable.fail = true;
    const manager = new AlertManager({ sinks: [unavailable], store });

    await expect(
      manager.emit({
        fields: { epoch: 11n, phase: 3 },
        key: "core-delay:11",
        severity: "warning",
        summary: "Core action is delayed",
        type: "core_action_delayed",
      }),
    ).rejects.toMatchObject({ reason: "rpc_failure", retryable: true });

    unavailable.fail = false;
    const flushed = await manager.flushPending();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.status).toBe("delivered");
    expect(unavailable.alerts).toHaveLength(1);
  });

  it("recovers pending delivery with the same durable alert ID", async () => {
    const store = new MemoryAlertStateStore();
    const unavailable = new CaptureSink("webhook");
    unavailable.fail = true;
    const firstManager = new AlertManager({ sinks: [unavailable], store });
    const pending = await firstManager.trigger({
      reason: "missed_window",
      severity: "critical",
      summary: "Epoch window missed",
    });
    expect(pending.status).toBe("pending");
    expect(pending.remainingSinks).toEqual(["webhook"]);

    const recovered = new CaptureSink("webhook");
    const recoveredManager = new AlertManager({ sinks: [recovered], store });
    const flushed = await recoveredManager.flushPending();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.status).toBe("delivered");
    expect(recovered.alerts[0]?.alert_id).toBe(pending.alert.alert_id);
  });

  it("creates a log sink plus optional sanitized webhook delivery", async () => {
    const logLines: string[] = [];
    const requests: Array<{ body: string; url: string }> = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        body: String(init?.body ?? ""),
        url: String(input),
      });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const logger = createLogger({ output: (line) => logLines.push(line) });
    const manager = createAlertManager({
      cooldownMs: 0,
      logger,
      webhook: {
        fetch: fakeFetch,
        headers: { Authorization: "Bearer webhook-secret" },
        url: "https://hooks.example.invalid/keeper?token=url-secret",
      },
    });

    const result = await manager.trigger({
      context: {
        apiKey: "context-secret",
        rpcUrl: "https://rpc.example.invalid/?key=secret",
      },
      reason: "accounting_read_failure",
      severity: "warning",
      summary: "Accounting RPC failed",
    });

    expect(result.status).toBe("delivered");
    expect(logLines).toHaveLength(1);
    expect(logLines[0]).not.toContain("context-secret");
    expect(logLines[0]).not.toContain("rpc.example.invalid");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://hooks.example.invalid/keeper?token=url-secret",
    );
    expect(requests[0]?.body).not.toContain("context-secret");
    expect(requests[0]?.body).not.toContain("rpc.example.invalid");
  });

  it("rejects insecure webhook URLs by default", () => {
    expect(
      () =>
        new WebhookAlertSink({
          url: "http://hooks.example.invalid/keeper",
        }),
    ).toThrow("must use HTTPS");
  });
});
