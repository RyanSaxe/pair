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

const CHECKOUT_RETRY_DIAGRAM = [
  "flowchart LR",
  '  A["Charge gateway"] --> B{"Timeout?"}',
  '  B -->|Yes| C["Reuse key + jitter"]',
  '  C --> D["Confirm order"]',
  "  B -->|No| D",
].join("\n");

const CHECKOUT_DIFF_BEFORE = [
  "export async function chargeOrder(order: Order) {",
  "  return gateway.charge({ amount: order.total });",
  "}",
].join("\n");

const CHECKOUT_DIFF_AFTER = [
  "export async function chargeOrder(order: Order) {",
  "  const key = order.idempotencyKey;",
  "  for (let i = 0; i < 3; i++) {",
  "    try { return await gateway.charge({ amount: order.total, key }); }",
  "    catch (err) { if (!isTimeout(err) || i === 2) throw err; }",
  "    await sleep(jitterDelayMs(i));",
  "  }",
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

const SOURCE = ${JSON.stringify(CHECKOUT_RETRY_DIAGRAM)};
const BEFORE = ${JSON.stringify(CHECKOUT_DIFF_BEFORE)};
const AFTER = ${JSON.stringify(CHECKOUT_DIFF_AFTER)};

export default function CheckoutRetryArtifact() {
  const theme = usePageTheme();
  const isDark = theme === "dark";
  const isMobile =
    typeof window !== "undefined" &&
    window.matchMedia("(max-width: 720px)").matches;
  const fg = isDark ? "#cdd6f4" : "#4c4f69";
  const muted = isDark ? "#a6adc8" : "#6c6f85";
  const gridLine = isDark ? "rgba(205, 214, 244, 0.1)" : "rgba(76, 79, 105, 0.12)";
  const beforeColor = isDark ? "#6c7086" : "#9ca0b0";
  const afterColor = isDark ? "#89b4fa" : "#1e66f5";

  const chartOption = {
    animation: false,
    legend: {
      top: 0,
      right: 8,
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: muted, fontSize: 11 },
    },
    grid: { top: 28, right: 14, bottom: 24, left: 42 },
    xAxis: {
      type: "category",
      data: ["p50", "p95", "p99"],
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
        name: "Before",
        type: "bar",
        barMaxWidth: 24,
        data: [42, 184, 412],
        itemStyle: { color: beforeColor, borderRadius: [4, 4, 0, 0] },
        label: {
          show: true,
          position: "top",
          formatter: "{c}",
          color: muted,
          fontSize: 10,
        },
      },
      {
        name: "With jitter retry",
        type: "bar",
        barMaxWidth: 24,
        data: [42, 58, 68],
        itemStyle: { color: afterColor, borderRadius: [4, 4, 0, 0] },
        label: {
          show: true,
          position: "top",
          formatter: "{c}",
          color: fg,
          fontSize: 10,
          fontWeight: 600,
        },
      },
    ],
  };

  return (
    <Page
      title="Checkout payment retries"
      subtitle="Retries reuse the same idempotency key so the gateway never double-charges."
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
          max-height: 102px;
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
        <Metric label="p99 checkout" value="68 ms" delta="was 412 ms" />
        <Metric label="Retry recovery" value="99.94%" delta="3 attempts" />
        <Metric label="Duplicate charges" value="0" delta="deduped" />
      </MetricGrid>

      <div className="hero-diagram">
        <Diagram
          source={SOURCE}
          caption="Transient gateway timeouts retry with backoff while reusing the original idempotency key."
        />
      </div>

      <div className="hero-split">
        <Chart
          option={chartOption}
          height={isMobile ? 148 : 200}
          caption="Checkout latency at 500 rps with 2% gateway timeouts."
        />
        <div className="hero-tabs">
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
                  file="src/payments/charge.ts"
                  mode="unified"
                />
              ),
            },
            {
              id: "checks",
              label: "Checks",
              content: (
                <Checklist
                  id="checkout-checks"
                  items={[
                    { id: "key", label: "Reuse order.idempotencyKey on every retry" },
                    { id: "cap", label: "Stop after 3 attempts and surface gateway error" },
                  ]}
                />
              ),
            },
          ]}
        />
        </div>
      </div>

      <div className="hero-decision">
        <Section title="Backoff strategy">
          <Decision
            id="backoff-strategy"
            label="How should chargeOrder space retries after a gateway timeout?"
            options={[
              {
                value: "jitter",
                label: "Exponential + jitter",
                description: "200 ms, then 500 ms with jitter to avoid spikes.",
              },
              {
                value: "fixed",
                label: "Fixed 500 ms delay",
                description: "Simple timing, but retries cluster during pauses.",
              },
            ]}
          />
        </Section>
      </div>
    </Page>
  );
}
`;
