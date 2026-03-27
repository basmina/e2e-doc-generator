import { useEffect, useMemo, useState, useCallback } from "react";
import ReactFlow, {
  Background,
  Controls,
  MiniMap,
  MarkerType,
} from "reactflow";
import "reactflow/dist/style.css";
import "./App.css";

// ─── Types (mirror analyzer output) ────────────────────────────────────────

interface E2EStep {
  step: number;
  layer: "UI" | "Component" | "Service" | "API" | "Other";
  node: string;
  label: string;
  description: string;
  httpMethod?: string;
  endpoint?: string;
  triggerType?: string;
  executionType?: "sequential" | "parallel" | "normal";
  parallelWith?: string[];
  parallelGroupLabel?: string;
  sequenceIndex?: number;
  sequenceTotal?: number;
  // Story mode extras
  wizardStepName?: string;
  userAction?: string;
  wizardContext?: string;
}

interface WizardStep {
  stepName: string;
  component: string;
  description: string;
}

interface E2EChain {
  id: string;
  triggerEvent: string;
  triggerType: string;
  component: string;
  entryMethod: string;
  selector?: string;
  label?: string;
  summary: string;
  steps: E2EStep[];
  apisCalled: string[];
  servicesCalled: string[];
  hasParallelCalls?: boolean;
  isWizardFlow?: boolean;
  wizardSteps?: WizardStep[];
}

interface FlowsData {
  generatedAt: string;
  stats: {
    components: number;
    services: number;
    rawFlows: number;
    e2eChains: number;
    uniqueApis: number;
  };
  chains: E2EChain[];
}

// ─── Freshness helpers ──────────────────────────────────────────────────────

function useRelativeTime(isoDate: string): string {
  const [label, setLabel] = useState("");

  useEffect(() => {
    function compute() {
      const diff = Math.floor((Date.now() - new Date(isoDate).getTime()) / 1000);
      if (diff < 60)         return `${diff}s ago`;
      if (diff < 3600)       return `${Math.floor(diff / 60)}m ago`;
      if (diff < 86400)      return `${Math.floor(diff / 3600)}h ago`;
      return `${Math.floor(diff / 86400)}d ago`;
    }
    setLabel(compute());
    const id = setInterval(() => setLabel(compute()), 30_000);
    return () => clearInterval(id);
  }, [isoDate]);

  return label;
}

function FreshnessBar({ generatedAt }: { generatedAt: string }) {
  const age = useRelativeTime(generatedAt);
  const ageSeconds = Math.floor((Date.now() - new Date(generatedAt).getTime()) / 1000);
  const isStale    = ageSeconds > 3600;   // warn if older than 1 hour
  return (
    <div className={`freshness-bar ${isStale ? "stale" : "fresh"}`}>
      <span className="freshness-icon">{isStale ? "⚠️" : "✅"}</span>
      <span className="freshness-text">
        Last analyzed <strong>{age}</strong>
        {isStale && " — run `npm run analyze:sync` to refresh"}
      </span>
    </div>
  );
}

// ─── Layer styling ──────────────────────────────────────────────────────────

const LAYER_COLOR: Record<string, string> = {
  UI:        "#f59e0b",
  Component: "#3b82f6",
  Service:   "#10b981",
  API:       "#ef4444",
  Other:     "#8b5cf6",
};

const LAYER_BG: Record<string, string> = {
  UI:        "#fef3c7",
  Component: "#dbeafe",
  Service:   "#d1fae5",
  API:       "#fee2e2",
  Other:     "#ede9fe",
};

const TRIGGER_ICONS: Record<string, string> = {
  click:     "🖱️",
  load:      "📄",
  change:    "✏️",
  input:     "⌨️",
  submit:    "📤",
  navigate:  "🔗",
  hover:     "👆",
  lifecycle: "⚙️",
  close:     "✖️",
  open:      "📂",
  keyup:     "⌨️",
  keydown:   "⌨️",
  scroll:    "📜",
  focus:     "🎯",
  blur:      "💨",
  wizard:    "🔢",
  parallel:  "⚡",
};

const ALL_TRIGGERS = ["click", "load", "change", "input", "submit", "navigate", "lifecycle", "hover", "wizard", "parallel"];

// ─── Helpers ────────────────────────────────────────────────────────────────

function buildGraphFromChain(chain: E2EChain) {
  const nodeMap: Record<string, any> = {};
  const edges: any[] = [];
  const colX: Record<string, number> = { UI: 0, Component: 280, Service: 560, API: 840, Other: 1100 };
  const yTracker: Record<string, number> = {};
  const Y_GAP = 110;

  chain.steps.forEach((step, idx) => {
    const nodeName = step.node;
    if (!nodeMap[nodeName]) {
      const layer = step.layer;
      yTracker[layer] = yTracker[layer] ?? 0;
      nodeMap[nodeName] = {
        id: nodeName,
        position: { x: colX[layer] ?? 0, y: yTracker[layer] * Y_GAP },
        data: { label: nodeName.replace("API:", "🌐 ").replace("UI:", "🎯 ") },
        style: {
          background: LAYER_BG[layer] ?? "#f3f4f6",
          border: `2px solid ${LAYER_COLOR[layer] ?? "#aaa"}`,
          borderRadius: 10,
          fontSize: 11,
          maxWidth: 220,
          padding: "6px 10px",
        },
      };
      yTracker[layer]++;
    }

    if (idx > 0) {
      const prev = chain.steps[idx - 1].node;
      if (prev !== nodeName) {
        edges.push({
          id: `e${idx}`,
          source: prev,
          target: nodeName,
          animated: true,
          markerEnd: { type: MarkerType.ArrowClosed },
          style: { stroke: LAYER_COLOR[step.layer] ?? "#aaa", strokeWidth: 2 },
        });
      }
    }
  });

  return { nodes: Object.values(nodeMap), edges };
}

// ─── Step Card ──────────────────────────────────────────────────────────────

function StepCard({ step, allSteps }: { step: E2EStep; allSteps: E2EStep[] }) {
  const color = LAYER_COLOR[step.layer] ?? LAYER_COLOR.Other;
  const bg    = LAYER_BG[step.layer]    ?? "#f3f4f6";

  const isParallel   = step.executionType === "parallel";
  const isSequential = step.executionType === "sequential";

  // Find sibling parallel steps to render a group header
  const parallelSiblings = isParallel && step.parallelWith
    ? allSteps.filter(s => s.executionType === "parallel" && s.parallelGroupLabel === step.parallelGroupLabel && s.node !== step.node)
    : [];

  const seqBadge = isSequential
    ? `Step ${step.sequenceIndex} of ${step.sequenceTotal}`
    : null;

  return (
    <div
      className={`step-card ${isParallel ? "step-parallel" : ""} ${isSequential ? "step-sequential" : ""}`}
      style={{ borderLeft: `4px solid ${color}`, background: bg }}
    >
      <div className="step-number" style={{ background: color }}>#{step.step}</div>
      <div className="step-body">
        <div className="step-top-row">
          <div className="step-layer" style={{ color }}>{step.layer}</div>
          {isParallel && (
            <span className="exec-badge exec-parallel" title={step.parallelGroupLabel}>
              ⚡ parallel {step.parallelGroupLabel ? `· ${step.parallelGroupLabel}` : ""}
            </span>
          )}
          {isSequential && seqBadge && (
            <span className="exec-badge exec-sequential">
              🔢 sequential · {seqBadge}
            </span>
          )}
        </div>
        <div className="step-label">{step.label}</div>
        <div className="step-desc">{step.description}</div>
        {isParallel && parallelSiblings.length > 0 && (
          <div className="parallel-siblings">
            🔀 Runs in parallel with:&nbsp;
            {parallelSiblings.map(s => (
              <span key={s.node} className="sibling-chip">{s.label}</span>
            ))}
          </div>
        )}
        {step.httpMethod && (
          <div className="step-api">
            <span className={`http-badge http-${step.httpMethod.toLowerCase()}`}>{step.httpMethod}</span>
            <span className="step-endpoint">{step.endpoint}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Generate prose documentation ───────────────────────────────────────────

function generateDoc(chain: E2EChain): string {
  const icon = TRIGGER_ICONS[chain.triggerType] ?? "⚡";
  const lines: string[] = [
    `# E2E Flow: ${chain.id}`,
    ``,
    `**Trigger:** ${icon} ${chain.triggerType} — \`${chain.triggerEvent}\``,
    `**Component:** \`${chain.component}\``,
    `**Entry Method:** \`${chain.entryMethod}()\``,
  ];
  if (chain.selector) lines.push(`**Selector:** \`${chain.selector}\``);
  if (chain.label)    lines.push(`**Label:** ${chain.label}`);
  if (chain.isWizardFlow)    lines.push(`**Flow Type:** 🔢 Wizard / Multi-step sequential`);
  if (chain.hasParallelCalls) lines.push(`**Flow Type:** ⚡ Parallel data loading`);
  lines.push(``, `## Summary`, chain.summary, ``, `## Steps`);

  // Group parallel steps so doc describes them together
  const parallelGroupsSeen = new Set<string>();

  chain.steps.forEach(step => {
    const isParallel   = step.executionType === "parallel";
    const isSequential = step.executionType === "sequential";

    if (isParallel && step.parallelGroupLabel) {
      if (!parallelGroupsSeen.has(step.parallelGroupLabel)) {
        parallelGroupsSeen.add(step.parallelGroupLabel);
        const groupMembers = chain.steps.filter(
          s => s.executionType === "parallel" && s.parallelGroupLabel === step.parallelGroupLabel
        );
        lines.push(``, `### ⚡ Parallel Group — ${step.parallelGroupLabel}`);
        lines.push(`The following calls are fired simultaneously:`);
        groupMembers.forEach(m => {
          lines.push(`- **[${m.layer}]** ${m.label}`);
          if (m.httpMethod) lines.push(`  > \`${m.httpMethod} ${m.endpoint}\``);
        });
      }
      return;
    }

    lines.push(``, `### Step ${step.step} — [${step.layer}] ${step.label}`);
    if (isSequential) {
      lines.push(`> 🔢 Sequential step ${step.sequenceIndex} of ${step.sequenceTotal} in wizard flow`);
    }
    lines.push(step.description);
    if (step.httpMethod) lines.push(`> \`${step.httpMethod} ${step.endpoint}\``);
  });

  if (chain.servicesCalled.length) {
    lines.push(``, `## Services Involved`);
    chain.servicesCalled.forEach(s => lines.push(`- \`${s}\``));
  }
  if (chain.apisCalled.length) {
    lines.push(``, `## API Calls`);
    chain.apisCalled.forEach(a => lines.push(`- \`${a.replace("API:", "")}\``));
  }
  return lines.join("\n");
}

// ─── Story Mode ─────────────────────────────────────────────────────────────

const LAYER_STORY_ICON: Record<string, string> = {
  UI:        "🖱️",
  Component: "🧩",
  Service:   "⚙️",
  API:       "🌐",
  Other:     "🔧",
};

const SEQ_COLORS = ["#3b82f6","#8b5cf6","#10b981","#ef4444","#f59e0b","#06b6d4","#ec4899","#84cc16"];

function StoryMode({ chain }: { chain: E2EChain }) {
  const hasWizardSteps = chain.wizardSteps && chain.wizardSteps.length > 0;

  return (
    <div className="story-mode">

      {/* ── Page Header ── */}
      <div className="story-header">
        <div className="story-title">📖 How does "{chain.entryMethod.replace(/([A-Z])/g,' $1').trim()}" work?</div>
        <div className="story-subtitle">
          A step-by-step guide for anyone joining the team — from user action to backend API.
        </div>
      </div>

      {/* ── Quick Summary ── */}
      <div className="story-section">
        <div className="story-section-title">💡 What happens?</div>
        <div className="story-summary-card">
          <p>{chain.summary}</p>
          {chain.label && <p className="story-meta">Button / Element: <strong>{chain.label}</strong></p>}
          {chain.selector && <p className="story-meta">Selector: <code>{chain.selector}</code></p>}
        </div>
      </div>

      {/* ── Wizard Steps (if available) ── */}
      {hasWizardSteps && (
        <div className="story-section">
          <div className="story-section-title">🧭 User Journey — Wizard Steps</div>
          <p className="story-section-desc">
            The user walks through these screens before clicking Finish:
          </p>
          <div className="wizard-steps-timeline">
            {chain.wizardSteps!.map((ws, i) => (
              <div key={i} className="wizard-step-item">
                <div className="wizard-step-bubble" style={{ background: SEQ_COLORS[i % SEQ_COLORS.length] }}>
                  {i + 1}
                </div>
                {i < chain.wizardSteps!.length - 1 && <div className="wizard-step-connector" />}
                <div className="wizard-step-body">
                  <div className="wizard-step-name">{ws.stepName}</div>
                  <div className="wizard-step-desc">{ws.description}</div>
                  <div className="wizard-step-comp"><code>{ws.component}</code></div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── What happens on Finish / trigger ── */}
      <div className="story-section">
        <div className="story-section-title">
          ⚡ What happens when the user {chain.triggerType === "submit" ? "clicks Finish" : `triggers "${chain.triggerEvent}"`}?
        </div>
        <p className="story-section-desc">
          These are the exact steps the code executes, in order:
        </p>
        <div className="story-steps">
          {chain.steps.map((step, idx) => {
            const icon = LAYER_STORY_ICON[step.layer] ?? "🔧";
            const isParallel   = step.executionType === "parallel";
            const isSequential = step.executionType === "sequential";
            const color = LAYER_COLOR[step.layer] ?? "#8b5cf6";
            return (
              <div key={idx} className={`story-step ${isParallel ? "story-step-parallel" : ""} ${isSequential ? "story-step-sequential" : ""}`}>
                <div className="story-step-left">
                  <div className="story-step-icon" style={{ background: color }}>{icon}</div>
                  {idx < chain.steps.length - 1 && (
                    <div className="story-step-line" style={{ background: isParallel ? "#f59e0b44" : isSequential ? "#8b5cf644" : "#334155" }} />
                  )}
                </div>
                <div className="story-step-right">
                  <div className="story-step-header">
                    <span className="story-step-layer" style={{ color }}>{step.layer}</span>
                    {isSequential && step.sequenceIndex !== undefined && (
                      <span className="story-exec-tag seq">🔢 step {step.sequenceIndex}/{step.sequenceTotal}</span>
                    )}
                    {isParallel && (
                      <span className="story-exec-tag par">⚡ parallel</span>
                    )}
                  </div>
                  <div className="story-step-label">{step.label}</div>
                  <div className="story-step-desc">{step.description}</div>
                  {step.wizardContext && (
                    <div className="story-step-context">ℹ️ {step.wizardContext}</div>
                  )}
                  {step.httpMethod && (
                    <div className="story-step-api">
                      <span className={`http-badge http-${step.httpMethod.toLowerCase()}`}>{step.httpMethod}</span>
                      <code className="story-endpoint">{step.endpoint}</code>
                    </div>
                  )}
                  {isParallel && step.parallelWith && step.parallelWith.length > 0 && (
                    <div className="story-parallel-note">
                      🔀 Runs simultaneously with: {step.parallelWith.map((p, pi) => (
                        <code key={pi}>{p.split(".").pop()}</code>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Services & APIs summary ── */}
      {(chain.servicesCalled.length > 0 || chain.apisCalled.length > 0) && (
        <div className="story-section">
          <div className="story-section-title">🗺️ What does it touch?</div>
          <div className="story-touch-grid">
            {chain.servicesCalled.length > 0 && (
              <div className="story-touch-col">
                <div className="story-touch-heading">⚙️ Services</div>
                {chain.servicesCalled.map((s, i) => (
                  <div key={i} className="story-touch-item">{s}</div>
                ))}
              </div>
            )}
            {chain.apisCalled.length > 0 && (
              <div className="story-touch-col">
                <div className="story-touch-heading">🌐 API Calls</div>
                {chain.apisCalled.map((a, i) => (
                  <div key={i} className="story-touch-item api">{a.replace("API:", "")}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  );
}

// ─── Chain Detail Panel ─────────────────────────────────────────────────────

function ChainDetail({ chain, onClose }: { chain: E2EChain; onClose: () => void }) {
  const [tab, setTab] = useState<"steps" | "graph" | "doc" | "story">("steps");
  const [copied, setCopied] = useState(false);
  const { nodes, edges } = useMemo(() => buildGraphFromChain(chain), [chain]);
  const docText = generateDoc(chain);
  const icon = TRIGGER_ICONS[chain.triggerType] ?? "⚡";

  function copyDoc() {
    navigator.clipboard.writeText(docText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="chain-detail">
      <div className="chain-detail-header">
        <div className="chain-title">
          <span className="trigger-icon-lg">{icon}</span>
          <div>
            <div className="chain-id-text">{chain.id.replace(/_/g, " ")}</div>
            <div className="chain-component-text">
              {chain.component}&nbsp;·&nbsp;<code>{chain.entryMethod}()</code>
            </div>
          </div>
        </div>
        <button className="close-btn" onClick={onClose}>✕</button>
      </div>

      <div className="chain-summary-text">{chain.summary}</div>

      <div className="chain-badges">
        <span className="badge badge-trigger">{icon} {chain.triggerType}</span>
        {chain.isWizardFlow && <span className="badge badge-wizard">🔢 wizard flow</span>}
        {chain.hasParallelCalls && <span className="badge badge-parallel">⚡ parallel calls</span>}
        {chain.servicesCalled.map((s, i) => (
          <span key={`svc-${i}-${s}`} className="badge badge-service">⚙️ {s}</span>
        ))}
        {chain.apisCalled.map((a, i) => (
          <span key={`api-${i}-${a}`} className="badge badge-api">🌐 {a.replace("API:", "")}</span>
        ))}
      </div>

      <div className="tabs">
        {(["steps", "graph", "doc"] as const).map(t => (
          <button
            key={t}
            className={`tab-btn ${tab === t ? "active" : ""}`}
            onClick={() => setTab(t)}
          >
            {t === "steps" ? "📋 Steps" : t === "graph" ? "🔗 Graph" : "📄 Doc"}
          </button>
        ))}
        {(chain.wizardSteps || chain.isWizardFlow) && (
          <button
            className={`tab-btn story-tab-btn ${tab === "story" ? "active" : ""}`}
            onClick={() => setTab("story")}
          >
            📖 Story
          </button>
        )}
      </div>

      {tab === "steps" && (
        <div className="steps-list">
          {chain.steps.map((s, idx) => <StepCard key={`step-${idx}-${s.node}`} step={s} allSteps={chain.steps} />)}
        </div>
      )}

      {tab === "graph" && (
        <div className="graph-panel">
          <ReactFlow nodes={nodes} edges={edges} fitView>
            <Background />
            <Controls />
            <MiniMap />
          </ReactFlow>
        </div>
      )}

      {tab === "doc" && (
        <div className="doc-panel">
          <button className={`copy-btn ${copied ? "copied" : ""}`} onClick={copyDoc}>
            {copied ? "✅ Copied!" : "📋 Copy to clipboard"}
          </button>
          <pre className="doc-text">{docText}</pre>
        </div>
      )}

      {tab === "story" && <StoryMode chain={chain} />}
    </div>
  );
}

// ─── Chain List Item ────────────────────────────────────────────────────────

function ChainListItem({
  chain, isSelected, onClick,
}: { chain: E2EChain; isSelected: boolean; onClick: () => void }) {
  const icon = TRIGGER_ICONS[chain.triggerType] ?? "⚡";
  return (
    <div className={`chain-item ${isSelected ? "selected" : ""}`} onClick={onClick}>
      <div className="chain-item-icon">{icon}</div>
      <div className="chain-item-body">
        <div className="chain-item-name">{chain.entryMethod}()</div>
        <div className="chain-item-comp">{chain.component}</div>
        <div className="chain-item-trigger">on: <em>{chain.triggerEvent}</em></div>
        <div className="chain-item-meta">
          <span className="chain-item-steps">{chain.steps.length} steps</span>
          {chain.hasParallelCalls && <span className="chain-item-parallel">⚡</span>}
          {chain.isWizardFlow     && <span className="chain-item-wizard">🔢</span>}
          {chain.apisCalled.length > 0 && (
            <span className="chain-item-api">🌐 {chain.apisCalled.length}</span>
          )}
          {chain.servicesCalled.length > 0 && (
            <span className="chain-item-svc">⚙️ {chain.servicesCalled.length}</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Stat Tile ──────────────────────────────────────────────────────────────

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="stat-tile">
      <div className="stat-value">{value.toLocaleString()}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

// ─── Main App ───────────────────────────────────────────────────────────────

export default function App() {
  const [data, setData]               = useState<FlowsData | null>(null);
  const [search, setSearch]           = useState("");
  const [activeTriggers, setActiveTriggers] = useState<Set<string>>(new Set());
  const [selectedChain, setSelectedChain]   = useState<E2EChain | null>(null);
  const [componentFilter, setComponentFilter] = useState("");

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}flows.json`)
      .then(r => r.json())
      .then((d: FlowsData | any[]) => {
        if (Array.isArray(d)) {
          setData({
            generatedAt: new Date().toISOString(),
            stats: { components: 0, services: 0, rawFlows: d.length, e2eChains: 0, uniqueApis: 0 },
            chains: [],
          });
        } else {
          setData(d as FlowsData);
        }
      });
  }, []);

  const allComponents = useMemo(() => {
    if (!data?.chains) return [];
    return [...new Set(data.chains.map(c => c.component))].sort();
  }, [data]);

  const filteredChains = useMemo(() => {
    if (!data?.chains) return [];
    const q = search.toLowerCase();
    return data.chains.filter(chain => {
      const matchSearch =
        !q ||
        chain.id.toLowerCase().includes(q) ||
        chain.component.toLowerCase().includes(q) ||
        chain.entryMethod.toLowerCase().includes(q) ||
        chain.triggerEvent.toLowerCase().includes(q) ||
        chain.apisCalled.some(a => a.toLowerCase().includes(q)) ||
        chain.servicesCalled.some(s => s.toLowerCase().includes(q));

      const matchTrigger =
        activeTriggers.size === 0 ||
        activeTriggers.has(chain.triggerType) ||
        (activeTriggers.has("wizard") && chain.isWizardFlow) ||
        (activeTriggers.has("parallel") && chain.hasParallelCalls);
      const matchComp    = !componentFilter || chain.component === componentFilter;
      return matchSearch && matchTrigger && matchComp;
    });
  }, [data, search, activeTriggers, componentFilter]);

  const toggleTrigger = useCallback((t: string) => {
    setActiveTriggers(prev => {
      const next = new Set(prev);
      next.has(t) ? next.delete(t) : next.add(t);
      return next;
    });
  }, []);

  if (!data) {
    return (
      <div className="loading">
        <div className="spinner" />
        <p>Loading flow data…</p>
      </div>
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-header">
          <h1 className="app-title">⚡ E2E Doc</h1>
          <p className="app-subtitle">Auto-generated flow documentation</p>
          {data.generatedAt && (
            <FreshnessBar generatedAt={data.generatedAt} />
          )}
        </div>

        {data.stats && (
          <div className="stats-grid">
            <Stat label="Chains"     value={data.stats.e2eChains} />
            <Stat label="Components" value={data.stats.components} />
            <Stat label="Services"   value={data.stats.services} />
            <Stat label="APIs"       value={data.stats.uniqueApis} />
          </div>
        )}

        <div className="search-box">
          <input
            placeholder="🔍  Search component, event, API…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>

        <div className="filter-section">
          <div className="filter-label">Filter by trigger</div>
          <div className="trigger-pills">
            {ALL_TRIGGERS.map(t => (
              <button
                key={t}
                className={`pill ${activeTriggers.has(t) ? "active" : ""}`}
                onClick={() => toggleTrigger(t)}
              >
                {TRIGGER_ICONS[t] ?? "⚡"} {t}
              </button>
            ))}
          </div>
        </div>

        <div className="filter-section">
          <div className="filter-label">Filter by component</div>
          <select value={componentFilter} onChange={e => setComponentFilter(e.target.value)}>
            <option value="">All components</option>
            {allComponents.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>

        <div className="chain-count">{filteredChains.length} flows</div>

        <div className="chain-list">
          {filteredChains.map((chain, idx) => (
            <ChainListItem
              key={`${chain.id}-${idx}`}
              chain={chain}
              isSelected={selectedChain?.id === chain.id}
              onClick={() => setSelectedChain(chain)}
            />
          ))}
        </div>
      </aside>

      <main className="main">
        {selectedChain ? (
          <ChainDetail chain={selectedChain} onClose={() => setSelectedChain(null)} />
        ) : (
          <div className="empty-state">
            <div className="empty-icon">⚡</div>
            <h2>Select a flow to see its E2E documentation</h2>
            <p>
              {filteredChains.length} flows available — search, filter by trigger, or pick a component.
            </p>
            {data.stats && (
              <div className="overview-stats">
                <p>📦 <strong>{data.stats.components}</strong> Angular components analysed</p>
                <p>⚙️ <strong>{data.stats.services}</strong> services tracked</p>
                <p>🌐 <strong>{data.stats.uniqueApis}</strong> unique API endpoints discovered</p>
                <p>🔗 <strong>{data.stats.rawFlows?.toLocaleString()}</strong> raw call-graph edges</p>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
