import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);

interface BenchSummary {
  medianMs: number;
  meanMs: number;
  samples: number;
}

interface ActionLatencyReport {
  iterations: number;
  bench1: {
    simple5: { total: BenchSummary; rpc: { controls: number; totalCalls: number } };
    dense35: {
      total: BenchSummary;
      rpc: { controls: number; totalCalls: number };
      observation: {
        serializedChars: number;
        rawJsonChars: number;
        observationJsonChars: number;
        clickablesCount: number;
      };
    };
    shadowDom: {
      total: BenchSummary;
      rpc: { clickables: number; totalCalls: number };
      breakdown: { closedShadow: BenchSummary & { cdpCalls: number } };
    };
  };
  bench2: {
    totalBrowserBetweenTurns: BenchSummary;
    offScreenScrollClick: BenchSummary & {
      medianCalls: number;
      medianRafCalls: number;
    };
    byControlType: Record<string, BenchSummary & { medianCalls: number }>;
  };
  bench3: {
    turns: number;
    historyChars: number;
    loop25Turns: BenchSummary;
  };
  bench4: {
    totalRequestsHandled: number;
    sequential20: { total: BenchSummary; newTcpConnectionsInLastIter: number };
    concurrent8: { wave2: BenchSummary; wave2NewTcpConnections: number };
    largeStream500Chunks: BenchSummary;
  };
}

test(
  "action-latency benchmark harness runs all 4 local benchmarks cleanly",
  async () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const scriptPath = path.resolve(
      dir,
      "../scripts/bench-action-latency.mjs",
    );
    const { stdout } = await execFileAsync(
      process.execPath,
      [scriptPath, "--iterations", "1"],
      {
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    const report = JSON.parse(stdout) as ActionLatencyReport;

    expect(report.iterations).toBe(1);
    expect(report.bench1.simple5.rpc.controls).toBe(5);
    expect(report.bench1.dense35.rpc.controls).toBe(35);
    expect(report.bench1.dense35.observation.serializedChars).toBeGreaterThan(0);
    expect(report.bench1.dense35.observation.serializedChars).toBeLessThan(12_000);
    expect(report.bench1.shadowDom.rpc.clickables).toBeGreaterThan(0);
    expect(report.bench1.shadowDom.breakdown.closedShadow.cdpCalls).toBeLessThan(
      60,
    );
    expect(report.bench2.totalBrowserBetweenTurns.medianMs).toBeGreaterThan(0);
    expect(report.bench2.offScreenScrollClick.medianMs).toBeGreaterThan(0);
    expect(report.bench2.offScreenScrollClick.medianRafCalls).toBe(0);
    expect(report.bench2.byControlType.text?.medianCalls).toBe(1);
    expect(report.bench2.byControlType.customDropdown?.medianCalls).toBeLessThan(
      25,
    );
    expect(report.bench3.turns).toBe(25);
    expect(report.bench3.historyChars).toBeGreaterThan(100_000);
    expect(report.bench4.totalRequestsHandled).toBeGreaterThanOrEqual(47);
    expect(report.bench4.sequential20.newTcpConnectionsInLastIter).toBeLessThanOrEqual(2);
    expect(report.bench4.concurrent8.wave2NewTcpConnections).toBeLessThanOrEqual(2);
  },
  60_000,
);
