import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { compilerOptions } from "../../../../../tsconfig.base.json";
import {
  aiAccessNeedsYouBlocks,
  checkAiAccessAgain,
  letAiCallsThroughNow,
  noteAiProviderAccessFailure,
  onAiAccessChange,
  resetAiAccessState,
} from "@nestor/ai-providers/access-state";
import {
  emitModelUsageEvent,
  registerModelUsageSink,
} from "@nestor/ai-providers/model-usage-scope";
import { describeAssistantModelRouteFromEnvironment } from "@nestor/ai-providers/assistant-model-route";
import { applicationIdentity } from "@nestor/job-finder/application-identity";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, "../../../../..");

const options: ts.CompilerOptions = {
  baseUrl: repoRoot,
  paths: compilerOptions.paths,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};
const imports = new Map<string, string[]>();

// Follow runtime import/export declarations, including re-exports, but never
// type-only references or import() calls inside deferred handlers.
function staticImports(file: string): string[] {
  const cached = imports.get(file);
  if (cached) return cached;
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const names: string[] = [];
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.isTypeOnly) continue;
      const bindings = clause?.namedBindings;
      if (
        !clause?.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length &&
        bindings.elements.every((e) => e.isTypeOnly)
      )
        continue;
    } else if (ts.isExportDeclaration(node)) {
      if (node.isTypeOnly) continue;
      const bindings = node.exportClause;
      if (
        bindings &&
        ts.isNamedExports(bindings) &&
        bindings.elements.length &&
        bindings.elements.every((e) => e.isTypeOnly)
      )
        continue;
    } else continue;
    if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
      names.push(node.moduleSpecifier.text);
  }
  imports.set(file, names);
  return names;
}

function traceStaticGraph(...entries: string[]) {
  const files = new Set(entries);
  const externals = new Set<string>();
  for (const relative of files) {
    const current = path.join(repoRoot, relative);
    for (const name of staticImports(current)) {
      if (!name.startsWith(".") && !name.startsWith("@nestor/")) {
        externals.add(name);
        continue;
      }
      const resolved = ts.resolveModuleName(
        name,
        current,
        options,
        ts.sys,
      ).resolvedModule;
      if (!resolved) throw new Error(`Cannot resolve ${name} from ${relative}`);
      files.add(
        path
          .relative(repoRoot, resolved.resolvedFileName)
          .replaceAll("\\", "/"),
      );
    }
  }
  return { files, externals };
}

describe("Job Finder main-process startup and first-navigation import boundaries", () => {
  it("keeps heavy AI SDK, browser agent/runtime, apply, resume, and runtime modules off main startup", () => {
    const graph = traceStaticGraph(
      "apps/desktop/src/main/bootstrap.ts",
      "apps/desktop/src/main/routes/browser.ts",
      "apps/desktop/src/main/index.ts",
    );

    for (const forbidden of [
      "packages/ai-providers/src/index.ts",
      "packages/ai-providers/src/messages-protocol/messages-streaming.ts",
      "packages/ai-providers/src/openai-compatible.ts",
      "packages/browser-agent/src/index.ts",
      "packages/browser-runtime/src/index.ts",
      "packages/job-finder/src/index.ts",
      "packages/job-finder/src/job-commands.ts",
      "packages/job-finder/src/applications/application-service.ts",
      "packages/job-finder/src/resumes/resume-service.ts",
      "apps/desktop/src/main/services/job-finder/startup/runtime.ts",
      "apps/desktop/src/main/services/browser/embedded-browser.ts",
      "apps/desktop/src/main/services/browser/companion/companion-relay.ts",
      "apps/desktop/src/main/services/assistant/assistant-service.ts",
      "apps/desktop/src/main/services/ai-provider-control.ts",
      "apps/desktop/src/shared/job-finder-resume-renderer.ts",
    ]) {
      expect(
        graph.files.has(forbidden),
        `main startup statically imported ${forbidden}`,
      ).toBe(false);
    }

    for (const external of [
      "ws",
      "@anthropic-ai/sdk",
      "graphql",
      "jszip",
      "@modelcontextprotocol/sdk/server/index.js",
      "zod-to-json-schema",
    ]) {
      expect(
        graph.externals.has(external),
        `main startup statically imported ${external}`,
      ).toBe(false);
    }
  });

  it("keeps deferred Job Finder route registration free of runtime, assistant host, PDF, and apply graphs", () => {
    const graph = traceStaticGraph(
      "apps/desktop/src/main/setup/register-job-finder-routes.ts",
      "apps/desktop/src/main/setup/register-job-finder-asset-routes.ts",
    );

    for (const forbidden of [
      "apps/desktop/src/main/services/job-finder/startup/runtime.ts",
      "apps/desktop/src/main/services/job-finder/diagnostics/diagnostics-export.ts",
      "apps/desktop/src/main/services/job-finder/reset/reset-workspace.ts",
      "apps/desktop/src/main/services/job-finder/resume-import/import-resume.ts",
      "apps/desktop/src/main/services/job-finder/resume-import/resume-import-benchmark.ts",
      "apps/desktop/src/main/services/assistant/assistant-service.ts",
      "apps/desktop/src/main/services/applications.ts",
      "apps/desktop/src/main/services/browser/embedded-browser.ts",
      "apps/desktop/src/main/adapters/resume-document/pdf.ts",
      "apps/desktop/src/shared/job-finder-resume-renderer.ts",
      "packages/job-finder/src/index.ts",
      "packages/job-finder/src/applications/application-service.ts",
      "packages/ai-providers/src/index.ts",
      "packages/browser-agent/src/index.ts",
      "packages/browser-runtime/src/index.ts",
    ]) {
      expect(
        graph.files.has(forbidden),
        `Job Finder route registration statically imported ${forbidden}`,
      ).toBe(false);
    }
  });

  it("keeps assistant-service status/conversation boot free of runtime, MCP, prompt/tools, PDF, and provider SDKs", () => {
    const graph = traceStaticGraph(
      "apps/desktop/src/main/services/assistant/assistant-service.ts",
    );

    for (const forbidden of [
      "apps/desktop/src/main/services/job-finder/startup/runtime.ts",
      "apps/desktop/src/main/services/job-finder/resume-import/import-resume.ts",
      "apps/desktop/src/main/services/browser/embedded-browser.ts",
      "apps/desktop/src/main/services/assistant/app-commands.ts",
      "apps/desktop/src/main/services/assistant/assistant-browser-port.ts",
      "apps/desktop/src/main/adapters/resume-document.ts",
      "packages/job-finder/src/index.ts",
      "packages/job-finder/src/assistant/mcp.ts",
      "packages/job-finder/src/assistant/prompt.ts",
      "packages/job-finder/src/assistant/tools/index.ts",
      "packages/ai-providers/src/index.ts",
      "packages/ai-providers/src/messages-protocol/messages-streaming.ts",
    ]) {
      expect(
        graph.files.has(forbidden),
        `assistant-service statically imported ${forbidden}`,
      ).toBe(false);
    }

    for (const external of [
      "@anthropic-ai/sdk",
      "@modelcontextprotocol/sdk/server/index.js",
      "zod-to-json-schema",
      "jszip",
    ]) {
      expect(graph.externals.has(external)).toBe(false);
    }
  });

  it("keeps packages/job-finder/src/job-commands.ts free of AI provider SDKs and browser runtime barrels", () => {
    const graph = traceStaticGraph("packages/job-finder/src/job-commands.ts");

    for (const forbidden of [
      "packages/ai-providers/src/index.ts",
      "packages/browser-agent/src/index.ts",
      "packages/browser-runtime/src/index.ts",
    ]) {
      expect(graph.files.has(forbidden)).toBe(false);
    }
    expect(graph.externals.has("@anthropic-ai/sdk")).toBe(false);
    expect(graph.externals.has("graphql")).toBe(false);
  });

  it("keeps lazy startup and route imports off the full Job Finder entries", () => {
    // A dynamic import of a barrel makes its entire namespace a chunk entry,
    // including the assistant tools and resume benchmarks.
    const broadImports: string[] = [];
    for (const file of [
      "index.ts",
      "setup/import-job-finder-services.ts",
      "services/job-finder/startup/runtime.ts",
      "routes/browser.ts",
      "routes/resumes.ts",
      "routes/application-store.ts",
    ]) {
      const source = ts.createSourceFile(
        file,
        readFileSync(path.join(currentDir, "..", file), "utf8"),
        ts.ScriptTarget.Latest,
      );
      function visit(node: ts.Node) {
        if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword
        ) {
          const entry = node.arguments[0];
          if (
            entry &&
            ts.isStringLiteral(entry) &&
            [
              "@nestor/job-finder",
              "./services/job-finder",
              "../services/job-finder",
            ].includes(entry.text)
          )
            broadImports.push(file);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(broadImports).toEqual([]);
  });

  it("keeps runtime.ts free of the full @nestor/job-finder barrel, Anthropic client, MCP, JSZip, and PDF parser modules", () => {
    const graph = traceStaticGraph(
      "apps/desktop/src/main/services/job-finder/startup/runtime.ts",
    );

    for (const forbidden of [
      "packages/job-finder/src/index.ts",
      "packages/job-finder/src/assistant/session-host.ts",
      "apps/desktop/src/main/adapters/resume-document.ts",
      "apps/desktop/src/main/adapters/resume-document/pdf.ts",
    ]) {
      expect(graph.files.has(forbidden)).toBe(false);
    }
    expect(graph.externals.has("@anthropic-ai/sdk")).toBe(false);
    expect(graph.externals.has("jszip")).toBe(false);
    expect(graph.externals.has("zod-to-json-schema")).toBe(false);
  });
});

describe("Job Finder subpath exports", () => {
  // Reading these sources takes seconds on a cold run and is no part of what
  // a test times.
  beforeAll(
    () =>
      Promise.all([
        import("@nestor/ai-providers"),
        import("@nestor/job-finder/applications"),
      ]),
    60_000,
  );

  it("shares singleton usage sink and AI access state between subpaths and @nestor/ai-providers", async () => {
    const barrel = await import("@nestor/ai-providers");

    // Model usage sink singleton identity
    const received: string[] = [];
    const detach = registerModelUsageSink((event) => {
      received.push(event.requestId);
    });
    try {
      emitModelUsageEvent({
        requestId: "req_subpath_check",
        attempt: 1,
        startedAt: "2026-12-12T10:00:00.000Z",
        finishedAt: "2026-12-12T10:00:01.000Z",
        purpose: "test",
        provider: "https://example.test",
        model: "test-model",
        inputTokens: 10,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 5,
        reasoningTokens: 0,
        outcome: "completed",
      });
      expect(received).toEqual(["req_subpath_check"]);
    } finally {
      detach();
    }
    expect(barrel.registerModelUsageSink).toBe(registerModelUsageSink);

    // AI access state singleton identity
    resetAiAccessState();
    const changes: string[] = [];
    const stopListening = onAiAccessChange((status) => changes.push(status));
    try {
      noteAiProviderAccessFailure({
        credentials: "subpath-cred",
        provider: "https://example.test",
        status: 402,
        providerMessage: "Insufficient balance",
        retryAt: Date.now() + 60_000,
        fetchImpl: vi.fn<typeof fetch>(),
      });
      expect(aiAccessNeedsYouBlocks()).toHaveLength(1);
      expect(barrel.aiAccessNeedsYouBlocks()).toEqual(aiAccessNeedsYouBlocks());
      expect(barrel.checkAiAccessAgain).toBe(checkAiAccessAgain);
      expect(barrel.letAiCallsThroughNow).toBe(letAiCallsThroughNow);
      expect(changes).toContain("blocked");
    } finally {
      stopListening();
      resetAiAccessState();
    }
  });

  it("matches subpath helpers with their parent package exports", async () => {
    const applicationsBarrel = await import("@nestor/job-finder/applications");
    expect(applicationsBarrel.applicationIdentity).toBe(applicationIdentity);
    expect(applicationIdentity(42, 3)).toEqual({
      applicationRecordId: "application_42",
      runId: "application_run_42",
      resultId: "application_42_attempt_3",
    });

    const summary = describeAssistantModelRouteFromEnvironment({
      NESTOR_AI_API_KEY: "test-key",
      NESTOR_AI_ASSISTANT_FALLBACK_MODEL: "deepseek-v4.1-flash",
    });
    expect(JSON.stringify(summary)).not.toContain("test-key");
    expect(summary.available).toBe(true);
    if (summary.available) {
      expect(summary.route.model).toBe("muse-ember-1.1");
      expect(summary.fallback?.apiMode).toBe("chat_completions");
    }
  });
});
