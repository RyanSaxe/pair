/**
 * TSX and HTML page fixtures for README and documentation screenshots.
 */
const WAKE_DELIVER_BEFORE = [
  "export async function deliverWake(",
  "  socketPath: string,",
  "  payload: WakePayload,",
  "  timeoutMs = 5000,",
  "): Promise<SocketSendResult> {",
  "  const result = await sendSocketRequest(socketPath, payload, { timeoutMs });",
  "  if (result.ok) return result;",
  "  return {",
  "    ok: false,",
  "    code: result.code,",
  "    reason: result.reason,",
  "  };",
  "}",
].join("\n");

const WAKE_DELIVER_AFTER = [
  'const RETRYABLE_CODES = new Set(["EAGAIN", "ECONNRESET"]);',
  "",
  "export async function deliverWake(",
  "  socketPath: string,",
  "  payload: WakePayload,",
  "  timeoutMs = 5000,",
  "): Promise<SocketSendResult> {",
  "  const first = await sendSocketRequest(socketPath, payload, { timeoutMs });",
  "  if (first.ok || !first.code || !RETRYABLE_CODES.has(first.code)) {",
  "    return first;",
  "  }",
  "  await delay(200);",
  "  return sendSocketRequest(socketPath, payload, { timeoutMs });",
  "}",
].join("\n");

export const SOCKET_RETRY_TSX = `
import { Callout, Checklist, CodeView, Decision, Page, Section } from "@/ui";

const BEFORE = ${JSON.stringify(WAKE_DELIVER_BEFORE)};
const AFTER = ${JSON.stringify(WAKE_DELIVER_AFTER)};

export default function SocketRetryPage() {
  return (
    <Page
      title="Retry failed wake deliveries"
      subtitle="The wake client returns a failure on the first transient socket error."
    >
      <Callout tone="warn">
        When an agent restarts its listener, the hub sends one socket write and
        fails on ECONNRESET.
      </Callout>
      <p>
        The wake helper retries once after 200 ms when a socket write fails with
        EAGAIN or ECONNRESET. If the listener exited with ENOENT or
        ECONNREFUSED, the helper returns the failure right away.
      </p>
      <Section title="Retry policy">
        <CodeView
          before={BEFORE}
          after={AFTER}
          language="typescript"
          file="packages/wake/src/deliver.ts"
          mode="unified"
        />
      </Section>
      <Section title="Retry scope">
        <Decision
          id="wake-retry-scope"
          label="Which socket errors should trigger one retry?"
          options={[
            {
              value: "transient",
              label: "EAGAIN and ECONNRESET only",
              description:
                "Retry busy or reset sockets once, and fail immediately on closed listeners.",
            },
            {
              value: "all",
              label: "All non-timeout socket errors",
              description:
                "Also retry ECONNREFUSED in case the agent is restarting.",
            },
          ]}
        />
      </Section>
      <Section title="Checks">
        <Checklist
          id="wake-checks"
          items={[
            {
              id: "econnreset",
              label: "deliverWake retries once after ECONNRESET and succeeds",
            },
            {
              id: "enoent",
              label: "deliverWake does not retry ENOENT or ECONNREFUSED",
            },
          ]}
        />
      </Section>
    </Page>
  );
}
`;

export const FAILURE_MODES_HTML = [
  "<h1>Wake failure cases</h1>",
  "<p>What the hub does when a wake attempt cannot reach the agent listener.</p>",
  '<table style="width:100%;border-collapse:collapse;margin-top:16px">',
  '<thead><tr><th style="text-align:left;padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.25)">Case</th><th style="text-align:left;padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.25)">Hub behavior</th></tr></thead>',
  "<tbody>",
  '<tr><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Socket busy (EAGAIN)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Wait 200 ms and send the wake payload one more time.</td></tr>',
  '<tr><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Closed socket (ENOENT or ECONNREFUSED)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Skip retries, log the failure, and show the copy handoff.</td></tr>',
  '<tr><td style="padding:8px 10px">Missing lease</td><td style="padding:8px 10px">Save the feedback batch on disk without sending a wake.</td></tr>',
  "</tbody></table>",
].join("");

const PAIR_MCP_PIPELINE_DIAGRAM = [
  "flowchart LR",
  '  A["create_artifact"] --> B["esbuild + import map"]',
  '  B --> C["Shadow DOM overlay"]',
  '  C --> D{"Agent leased?"}',
  '  D -->|Yes| E["Wake over socket"]',
  '  D -->|No| F["Copy handoff"]',
].join("\n");

const COMPILER_DIFF_BEFORE = [
  "export function resolveImport(specifier: string) {",
  "  return { path: `https://esm.sh/${specifier}`, external: true };",
  "}",
].join("\n");

const COMPILER_DIFF_AFTER = [
  "export function resolveImport(specifier: string, cdn: CdnMode) {",
  "  if (VENDOR_SPECIFIERS.has(specifier))",
  "    return { path: specifier, external: true }; // /__pair/vendor/*",
  "  const local = resolveNodeModules(specifier, cwd);",
  "  if (local) return { path: local };",
  '  if (cdn === "off") throw new OfflineImportError(specifier);',
  "  return { path: `https://esm.sh/${specifier}`, external: true };",
  "}",
].join("\n");

export const HUB_WAKE_FLOW_TSX = `
import {
  Chart,
  Checklist,
  CodeView,
  Decision,
  Diagram,
  Metric,
  MetricGrid,
  Page,
  Section,
  Tabs,
  usePageTheme,
} from "@/ui";

const SOURCE = ${JSON.stringify(PAIR_MCP_PIPELINE_DIAGRAM)};
const BEFORE = ${JSON.stringify(COMPILER_DIFF_BEFORE)};
const AFTER = ${JSON.stringify(COMPILER_DIFF_AFTER)};

export default function PairMcpPipelineArtifact() {
  const theme = usePageTheme();
  const isDark = theme === "dark";
  const isMobile =
    typeof window !== "undefined" &&
    window.matchMedia("(max-width: 720px)").matches;
  const fg = isDark ? "#cdd6f4" : "#4c4f69";
  const muted = isDark ? "#a6adc8" : "#6c6f85";
  const gridLine = isDark ? "rgba(205, 214, 244, 0.1)" : "rgba(76, 79, 105, 0.12)";
  const rawColor = isDark ? "#6c7086" : "#9ca0b0";
  const gzipColor = isDark ? "#89b4fa" : "#1e66f5";

  const chartOption = {
    animation: false,
    legend: {
      top: 0,
      right: 8,
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: muted, fontSize: 11 },
    },
    grid: { top: 28, right: 10, bottom: 24, left: 42 },
    xAxis: {
      type: "category",
      data: ["base", "temml", "plot", "lucide", "pele", "echarts"],
      axisLine: { lineStyle: { color: gridLine } },
      axisLabel: { color: muted, fontSize: 10 },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      name: "KB",
      nameTextStyle: { color: muted, fontSize: 10, padding: [0, 20, 0, 0] },
      splitLine: { lineStyle: { color: gridLine } },
      axisLabel: { color: muted, fontSize: 10 },
    },
    series: [
      {
        name: "Raw KB",
        type: "bar",
        barMaxWidth: 14,
        data: [286, 214, 387, 635, 729, 1141],
        itemStyle: { color: rawColor, borderRadius: [3, 3, 0, 0] },
      },
      {
        name: "Gzip KB",
        type: "bar",
        barMaxWidth: 14,
        data: [87, 60, 131, 156, 274, 383],
        itemStyle: { color: gzipColor, borderRadius: [3, 3, 0, 0] },
        label: {
          show: true,
          position: "top",
          formatter: "{c}",
          color: fg,
          fontSize: 9.5,
          fontWeight: 600,
        },
      },
    ],
  };

  return (
    <Page
      title="pair-mcp: TSX compiler & overlay pipeline"
      subtitle="Compiles agent TSX with esbuild, maps lazy vendor chunks, and injects the Shadow DOM review overlay."
    >
      <style>{\`
        .pk-page {
          max-width: 1140px !important;
          padding: 10px 34px 16px !important;
        }
        .pk-head {
          margin-bottom: 8px !important;
        }
        .pk-title {
          font-size: 22px !important;
          margin-bottom: 2px !important;
        }
        .pk-grid {
          display: grid !important;
          grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
          gap: 10px !important;
          margin-bottom: 8px !important;
        }
        .pk-metric {
          padding: 6px 12px !important;
        }
        .pk-metric-val {
          font-size: 18px !important;
        }
        .hero-diagram .pk-figure {
          margin: 4px 0 6px !important;
          padding: 6px 14px !important;
        }
        .hero-diagram .pk-figure-stage svg {
          width: 100%;
          max-height: 92px;
          height: auto;
          margin: 0 auto;
        }
        .hero-diagram .pk-caption {
          margin-top: 4px !important;
          font-size: 11.5px !important;
        }
        .hero-split {
          display: grid;
          grid-template-columns: 0.92fr 1.38fr;
          gap: 12px;
          align-items: stretch;
          margin: 0 0 10px;
        }
        .hero-split > * {
          min-width: 0;
        }
        .hero-split .pk-figure {
          margin: 0 !important;
          padding: 8px 12px !important;
          height: 100%;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        }
        .hero-split .pk-code pre {
          font-size: 11px !important;
          line-height: 1.38 !important;
        }
        .hero-decision {
          max-width: 71%;
        }
        .hero-decision .pk-sec {
          margin-top: 0 !important;
        }
        .hero-decision .pk-sec-title {
          display: none !important;
        }
        .hero-decision .pk-decision {
          padding: 8px 12px !important;
        }
        .hero-decision .pk-decision-legend {
          margin-bottom: 6px !important;
        }
        .hero-decision .pk-decision-opt {
          padding: 7px 10px !important;
        }
        .hero-decision .pk-decision-list {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
        }
        @media (max-width: 720px) {
          .pk-page {
            padding: 14px 14px 136px !important;
          }
          .pk-head {
            margin-bottom: 10px !important;
          }
          .pk-title {
            font-size: 20px !important;
            line-height: 1.2 !important;
            margin-bottom: 4px !important;
          }
          .pk-sub {
            font-size: 13px !important;
            line-height: 1.4 !important;
          }
          .pk-grid {
            gap: 8px !important;
            margin-bottom: 10px !important;
          }
          .pk-metric {
            padding: 7px 9px !important;
          }
          .pk-metric-label {
            font-size: 10.5px !important;
          }
          .pk-metric-val {
            font-size: 15px !important;
          }
          .hero-diagram,
          .hero-tabs {
            display: none !important;
          }
          .hero-split {
            grid-template-columns: 1fr;
            gap: 10px;
          }
          .hero-split .pk-figure {
            padding: 8px 12px !important;
          }
          .hero-split .pk-caption {
            font-size: 11px !important;
            margin-top: 4px !important;
          }
          .hero-decision {
            max-width: 100%;
          }
          .hero-decision .pk-decision-list {
            grid-template-columns: 1fr !important;
          }
        }
      \`}</style>

      <MetricGrid>
        <Metric label="Baseline TSX" value="87 KB" delta="gzipped" />
        <Metric label="Vendor kit" value="1.09 MB" delta="13 chunks" />
        <Metric label="MCP tools" value="13" delta="stdio + hub" />
      </MetricGrid>

      <div className="hero-diagram">
        <Diagram
          source={SOURCE}
          caption="Artifacts compile locally, load vendor chunks lazily, and wake the leased agent on Send."
        />
      </div>

      <div className="hero-split">
        <Chart
          option={chartOption}
          height={isMobile ? 148 : 192}
          caption="Measured @ryansaxe/pair-ui lazy vendor chunks."
        />
        <div className="hero-tabs">
          <Tabs
            tabs={[
              {
                id: "diff",
                label: "3-tier resolver",
                content: (
                  <CodeView
                    before={BEFORE}
                    after={AFTER}
                    language="typescript"
                    file="packages/server/src/compiler/tsx.ts"
                    mode="unified"
                  />
                ),
              },
              {
                id: "checks",
                label: "Invariants",
                content: (
                  <Checklist
                    id="compiler-checks"
                    items={[
                      { id: "offline", label: "Serve bundled vendor chunks from /__pair/vendor/* offline" },
                      { id: "cdn", label: "Reject esm.sh imports unless cdn mode is explicitly enabled" },
                    ]}
                  />
                ),
              },
            ]}
          />
        </div>
      </div>

      <div className="hero-decision">
        <Section title="Tailwind v4 strategy">
          <Decision
            id="tailwind-strategy"
            label="Where should pair-mcp compile Tailwind v4 utilities for HTML and TSX?"
            options={[
              {
                value: "server-jit",
                label: "Pure-JS server JIT",
                description: "Inline CSS in 1-5 ms offline, zero client JS.",
              },
              {
                value: "browser-runtime",
                label: "Browser runtime",
                description: "Ships 284 KB client compiler and causes FOUC.",
              },
            ]}
          />
        </Section>
      </div>
    </Page>
  );
}
`;
