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

const WAKE_FLOW_DIAGRAM = [
  "flowchart LR",
  '  A["Browser sends feedback"] --> B["Local hub saves batch"]',
  '  B --> C{"Agent leased?"}',
  '  C -->|Yes| D["Wake over socket"]',
  '  C -->|No| E["Show copy handoff"]',
].join("\n");

const COMPACT_DIFF_BEFORE = [
  "const res = await sendSocketRequest(path, payload);",
  "if (!res.ok) return { ok: false, code: res.code };",
  "return res;",
].join("\n");

const COMPACT_DIFF_AFTER = [
  "const res = await sendSocketRequest(path, payload);",
  'if (res.ok || res.code !== "EAGAIN") return res;',
  "await delay(200);",
  "return sendSocketRequest(path, payload);",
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

const SOURCE = ${JSON.stringify(WAKE_FLOW_DIAGRAM)};
const BEFORE = ${JSON.stringify(COMPACT_DIFF_BEFORE)};
const AFTER = ${JSON.stringify(COMPACT_DIFF_AFTER)};

export default function HubWakeFlowArtifact() {
  const theme = usePageTheme();
  const isDark = theme === "dark";
  const fg = isDark ? "#cdd6f4" : "#4c4f69";
  const muted = isDark ? "#a6adc8" : "#6c6f85";
  const gridLine = isDark ? "rgba(205, 214, 244, 0.1)" : "rgba(76, 79, 105, 0.12)";
  const accent = isDark ? "#89b4fa" : "#1e66f5";
  const teal = isDark ? "#94e2d5" : "#179299";
  const peach = isDark ? "#fab387" : "#fe640b";

  const chartOption = {
    animation: false,
    grid: { top: 26, right: 16, bottom: 28, left: 42 },
    xAxis: {
      type: "category",
      data: ["Unix socket", "Named pipe", "Retry path"],
      axisLine: { lineStyle: { color: gridLine } },
      axisLabel: { color: muted, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      name: "ms",
      nameTextStyle: { color: muted, fontSize: 11, padding: [0, 22, 0, 0] },
      splitLine: { lineStyle: { color: gridLine } },
      axisLabel: { color: muted, fontSize: 11 },
    },
    series: [
      {
        type: "bar",
        barWidth: 34,
        data: [
          { value: 18, itemStyle: { color: accent, borderRadius: [6, 6, 0, 0] } },
          { value: 34, itemStyle: { color: teal, borderRadius: [6, 6, 0, 0] } },
          { value: 224, itemStyle: { color: peach, borderRadius: [6, 6, 0, 0] } },
        ],
        label: {
          show: true,
          position: "top",
          formatter: "{c} ms",
          color: fg,
          fontSize: 11,
          fontWeight: 600,
        },
      },
    ],
  };

  return (
    <Page
      title="Hub wake delivery"
      subtitle="Feedback stays on disk even if the agent socket is closed."
    >
      <style>{\`
        .pk-page {
          max-width: 1140px !important;
          padding: 18px 40px 84px !important;
        }
        .pk-grid {
          display: grid !important;
          grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
          gap: 10px !important;
          margin-bottom: 12px !important;
        }
        .pk-metric {
          padding: 10px 14px !important;
        }
        .hero-diagram .pk-figure {
          margin: 10px 0 12px !important;
        }
        .hero-diagram .pk-figure-stage svg {
          width: 100%;
          max-height: 155px;
          height: auto;
          margin: 0 auto;
        }
        .hero-split {
          display: grid;
          grid-template-columns: 1fr 1.25fr;
          gap: 14px;
          align-items: stretch;
          margin: 0 0 12px;
        }
        .hero-split > * {
          min-width: 0;
        }
        .hero-split .pk-figure {
          margin: 0 !important;
          height: 100%;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        }
        .hero-decision {
          max-width: 68%;
        }
        .hero-decision .pk-sec {
          margin-top: 0 !important;
        }
        .hero-decision .pk-opts {
          display: grid !important;
          grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          gap: 8px !important;
        }
        @media (max-width: 720px) {
          .pk-page {
            padding: 18px 14px 88px !important;
          }
          .pk-title {
            font-size: 20px !important;
            line-height: 1.22 !important;
          }
          .pk-sub {
            font-size: 13px !important;
          }
          .pk-metric {
            padding: 8px 10px !important;
          }
          .pk-metric-label {
            font-size: 11px !important;
          }
          .pk-metric-val {
            font-size: 15px !important;
          }
          .hero-diagram .pk-figure-stage svg {
            max-height: 215px;
          }
          .hero-split {
            grid-template-columns: 1fr;
          }
          .hero-decision {
            max-width: 100%;
          }
          .hero-decision .pk-opts {
            grid-template-columns: 1fr !important;
          }
        }
      \`}</style>

      <MetricGrid>
        <Metric label="Hub port" value="4747" />
        <Metric label="Socket timeout" value="5 s" />
        <Metric label="Lease limit" value="30 min" />
      </MetricGrid>

      <div className="hero-diagram">
        <Diagram
          source={SOURCE}
          caption="The hub stores each batch before it tries to wake the agent."
        />
      </div>

      <div className="hero-split">
        <Chart
          option={chartOption}
          height={190}
          caption="Measured p95 wake delivery by transport (local loopback)."
        />
        <Tabs
          tabs={[
            {
              id: "diff",
              label: "Retry diff",
              content: (
                <CodeView
                  before={BEFORE}
                  after={AFTER}
                  language="typescript"
                  file="packages/wake/src/deliver.ts"
                  mode="unified"
                />
              ),
            },
            {
              id: "checks",
              label: "Checks",
              content: (
                <Checklist
                  id="wake-hero-checks"
                  items={[
                    { id: "retry", label: "Retry once after 200 ms on EAGAIN" },
                    { id: "handoff", label: "Show copy handoff when no lease is active" },
                  ]}
                />
              ),
            },
          ]}
        />
      </div>

      <div className="hero-decision">
        <Section title="Wake timeout">
          <Decision
            id="wake-timeout"
            label="How long should the hub wait for a socket reply?"
            options={[
              {
                value: "5s",
                label: "Keep 5 seconds",
                description:
                  "Match sendSocketRequest defaults on slower hosts.",
              },
              {
                value: "2s",
                label: "Lower to 2 seconds",
                description:
                  "Show copy handoff sooner when a listener stalls.",
              },
            ]}
          />
        </Section>
      </div>
    </Page>
  );
}
`;
