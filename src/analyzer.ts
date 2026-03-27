import fg from "fast-glob";
import { Project, SyntaxKind, Node } from "ts-morph";
import fs from "fs";
import path from "path";
// @ts-ignore — chokidar has no bundled types in all versions
import chokidar from "chokidar";

// ─────────────────────────────────────────────
//  Load config  (doc-gen.config.json at repo root)
// ─────────────────────────────────────────────

interface DocGenConfig {
  projectPath:      string;
  tsConfigPath?:    string;   // path to the Angular project's tsconfig (relative to projectPath or absolute)
  outputDir:        string;
  publicDir:        string;
  ignore?:          string[];
  watchDebounceMs?: number;
}

const CONFIG_PATH = path.resolve(__dirname, "../doc-gen.config.json");

// Allow CLI override:  ts-node src/analyzer.ts --project /path/to/angular/src
const cliProjectArg = (() => {
  const idx = process.argv.indexOf("--project");
  return idx !== -1 ? process.argv[idx + 1] : null;
})();

let cfg: DocGenConfig = {
  projectPath:      "/opt/corestack-repo/central/core-ui/angular-ui/src",
  tsConfigPath:     "/opt/corestack-repo/central/core-ui/angular-ui/src/tsconfig.json",
  outputDir:        "./docs",
  publicDir:        "./viewer-ui/public",
  ignore:           ["**/*.spec.ts", "**/*.test.ts", "**/node_modules/**", "**/*.d.ts"],
  watchDebounceMs:  1500,
};

if (fs.existsSync(CONFIG_PATH)) {
  try {
    cfg = { ...cfg, ...JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8")) };
    console.log(`📄 Loaded config from ${CONFIG_PATH}`);
  } catch (e) {
    console.warn("⚠️  Could not parse doc-gen.config.json — using defaults");
  }
}

if (cliProjectArg) {
  cfg.projectPath = cliProjectArg;
  console.log(`📌 CLI override: projectPath = ${cliProjectArg}`);
}

const projectPath = cfg.projectPath;
const OUT_DOCS    = path.resolve(__dirname, "..", cfg.outputDir,  "flows.json");
const OUT_PUBLIC  = path.resolve(__dirname, "..", cfg.publicDir,  "flows.json");

// ─────────────────────────────────────────────
//  Type definitions
// ─────────────────────────────────────────────

interface RawFlow {
  from: string;
  to: string;
  meta?: {
    triggerType?: string;
    selector?: string;
    label?: string;
    httpMethod?: string;
    endpoint?: string;
    lifecycle?: boolean;
    // parallel group: all calls fired together (forkJoin / Promise.all / fire-and-forget)
    parallelGroup?: string;
    parallelLabel?: string;
    // sequential step inside a wizard/commit method
    sequenceIndex?: number;
    sequenceTotal?: number;
    isWizardFinish?: boolean;
  };
}

interface E2EStep {
  step: number;
  layer: "UI" | "Component" | "Service" | "API" | "Other";
  node: string;
  label: string;
  description: string;
  httpMethod?: string;
  endpoint?: string;
  triggerType?: string;
  // NEW — execution pattern
  executionType?: "sequential" | "parallel" | "normal";
  parallelWith?: string[];   // sibling nodes fired at the same time
  parallelGroupLabel?: string;
  sequenceIndex?: number;
  sequenceTotal?: number;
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
  // NEW
  hasParallelCalls: boolean;
  isWizardFlow: boolean;
}

// ─────────────────────────────────────────────
//  Helpers
// ─────────────────────────────────────────────

const ignoredCalls = [
  "console", "JSON", "window", "localStorage",
  "Date", "Math", "setTimeout", "setInterval",
  "Object", "Array", "Promise", "Error"
];

function shouldIgnore(call: string) {
  return ignoredCalls.some(x => call.startsWith(x));
}

function deriveLayer(node: string): E2EStep["layer"] {
  if (node.startsWith("UI:")) return "UI";
  if (node.startsWith("API:")) return "API";
  if (node.includes("Service")) return "Service";
  if (node.includes("Component")) return "Component";
  return "Other";
}

function humanLabel(node: string): string {
  if (node.startsWith("UI:")) return `UI Event: ${node.replace("UI:", "")}`;
  if (node.startsWith("API:")) return node;
  const parts = node.split(".");
  if (parts.length === 2) return `${parts[0]} → ${parts[1]}()`;
  return node;
}

function humanDescription(node: string, triggerType?: string): string {
  if (node.startsWith("UI:")) {
    const evt = node.replace("UI:", "");
    const trigger = triggerType || evt;
    return `User performs "${trigger}" action on the UI`;
  }
  if (node.startsWith("API:")) {
    const rest = node.replace("API:", "");
    return `HTTP ${rest} is called`;
  }
  const parts = node.split(".");
  if (parts.length === 2) {
    const [cls, method] = parts;
    if (cls.endsWith("Service")) return `${cls} executes ${method}()`;
    if (cls.endsWith("Component")) return `${cls} handles ${method}()`;
    return `${cls}.${method}() is invoked`;
  }
  return `${node} is invoked`;
}

function slugify(str: string): string {
  return str.replace(/[^a-zA-Z0-9]/g, "_").replace(/_+/g, "_").toLowerCase();
}

// ─────────────────────────────────────────────
//  HTML event extraction  (enriched)
// ─────────────────────────────────────────────

function extractHtmlEvents(htmlContent: string, componentName: string, filePath: string): RawFlow[] {
  const flows: RawFlow[] = [];

  // Map Angular event → trigger type
  const triggerMap: Record<string, string> = {
    click: "click", dblclick: "click",
    submit: "submit", ngSubmit: "submit",
    change: "change", ngModelChange: "change", selectionChange: "change",
    input: "input", keyup: "keyup", keydown: "keydown",
    focus: "focus", blur: "blur",
    mouseenter: "hover", mouseleave: "hover",
    ngOnInit: "load",
    buttonClick: "click", navigateBack: "navigate",
    close: "close", open: "open",
    scroll: "scroll", resize: "resize",
  };

  // (click)="method(..."  or  (eventName)="method(..."
  const eventRegex = /\(([^)]+)\)="([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/g;
  let match: RegExpExecArray | null;

  while ((match = eventRegex.exec(htmlContent)) !== null) {
    const event = match[1].trim();
    const method = match[2].trim();
    const triggerType = triggerMap[event] || event;

    // Try to extract selector/label from nearby element context (attribute heuristic)
    // Look for id= or data-label= or aria-label= near the same tag
    const tagStart = htmlContent.lastIndexOf("<", match.index);
    const tagEnd = htmlContent.indexOf(">", match.index);
    const tagSnippet = htmlContent.slice(tagStart, tagEnd + 1);

    const idMatch = tagSnippet.match(/\bid=["']([^"']+)["']/);
    const labelMatch = tagSnippet.match(/(?:aria-label|data-label|title)=["']([^"']+)["']/);
    const buttonTextMatch = tagSnippet.match(/<button[^>]*>\s*([^<]{1,50})/);

    const selector = idMatch ? `#${idMatch[1]}` : undefined;
    const label = labelMatch ? labelMatch[1] : (buttonTextMatch ? buttonTextMatch[1].trim() : undefined);

    flows.push({
      from: `UI:${event}`,
      to: `${componentName}.${method}`,
      meta: { triggerType, selector, label }
    });
  }

  // Detect routerLink for navigation events
  const routerLinkRegex = /\[routerLink\]=["']([^"']+)["']|routerLink=["']([^"']+)["']/g;
  while ((match = routerLinkRegex.exec(htmlContent)) !== null) {
    const route = match[1] || match[2];
    flows.push({
      from: `UI:navigate`,
      to: `Route:${route}`,
      meta: { triggerType: "navigate" }
    });
  }

  return flows;
}

// ─────────────────────────────────────────────
//  E2E Chain builder
// ─────────────────────────────────────────────

function buildE2EChains(rawFlows: RawFlow[]): E2EChain[] {
  // Build a fast lookup map: from → [to, ...]
  const flowMap = new Map<string, RawFlow[]>();
  for (const f of rawFlows) {
    if (!flowMap.has(f.from)) flowMap.set(f.from, []);
    flowMap.get(f.from)!.push(f);
  }

  const chains: E2EChain[] = [];

  // Entry points are UI events → ComponentMethod
  const uiFlows = rawFlows.filter(f => f.from.startsWith("UI:"));

  for (const entry of uiFlows) {
    const triggerEvent = entry.from.replace("UI:", "");
    const triggerType = entry.meta?.triggerType || triggerEvent;
    const entryNode = entry.to; // e.g. "SomeComponent.someMethod"

    if (!entryNode.includes(".")) continue;
    const [component, entryMethod] = entryNode.split(".");

    const steps: E2EStep[] = [];
    const visited = new Set<string>();
    const apisCalled: string[] = [];
    const servicesCalled: string[] = [];
    let hasParallelCalls = false;
    let isWizardFlow = false;

    // Step 1 – UI event
    steps.push({
      step: 1,
      layer: "UI",
      node: entry.from,
      label: humanLabel(entry.from),
      description: humanDescription(entry.from, triggerType),
      triggerType,
      executionType: "normal",
    });

    // Step 2 – entry component method
    steps.push({
      step: 2,
      layer: deriveLayer(entryNode),
      node: entryNode,
      label: humanLabel(entryNode),
      description: humanDescription(entryNode),
      executionType: "normal",
    });

    // DFS through the flow graph — parallel-aware
    function dfs(node: string, depth: number) {
      if (visited.has(node) || depth > 12) return;
      visited.add(node);

      const nexts = flowMap.get(node) || [];

      // ── Group parallel flows ──────────────────────────────────────
      // Collect all parallel groups at this node
      const parallelGroups = new Map<string, RawFlow[]>();
      const normalFlows: RawFlow[] = [];
      const wizardFlows: RawFlow[] = [];

      for (const next of nexts) {
        if (next.meta?.parallelGroup) {
          // Deduplicate: only take first occurrence per group label
          const groupKey = next.meta.parallelLabel || next.meta.parallelGroup;
          if (!parallelGroups.has(groupKey)) parallelGroups.set(groupKey, []);
          parallelGroups.get(groupKey)!.push(next);
        } else if (next.meta?.isWizardFinish) {
          wizardFlows.push(next);
        } else {
          normalFlows.push(next);
        }
      }

      // Emit parallel groups as a single merged step block
      parallelGroups.forEach((members, groupLabel) => {
        hasParallelCalls = true;
        const siblingNodes = members.map(m => m.to);

        members.forEach(next => {
          const layer = deriveLayer(next.to);
          if (next.to.startsWith("API:")) {
            const apiRest = next.to.replace("API:", "");
            const spaceIdx = apiRest.indexOf(" ");
            const httpMethod = spaceIdx > -1 ? apiRest.slice(0, spaceIdx) : "";
            const endpoint   = spaceIdx > -1 ? apiRest.slice(spaceIdx + 1) : apiRest;
            if (!apisCalled.includes(next.to)) apisCalled.push(next.to);
            steps.push({
              step: steps.length + 1, layer, node: next.to,
              label: humanLabel(next.to),
              description: humanDescription(next.to),
              httpMethod, endpoint,
              executionType: "parallel",
              parallelWith: siblingNodes.filter(s => s !== next.to),
              parallelGroupLabel: groupLabel,
            });
            return;
          }
          if (next.to.includes("Service")) {
            const svc = next.to.split(".")[0];
            if (svc && !servicesCalled.includes(svc)) servicesCalled.push(svc);
          }
          steps.push({
            step: steps.length + 1, layer, node: next.to,
            label: humanLabel(next.to),
            description: humanDescription(next.to),
            executionType: "parallel",
            parallelWith: siblingNodes.filter(s => s !== next.to),
            parallelGroupLabel: groupLabel,
          });
          dfs(next.to, depth + 1);
        });
      });

      // Emit wizard sequential steps
      if (wizardFlows.length > 0) {
        isWizardFlow = true;
        // Sort by sequenceIndex
        wizardFlows.sort((a, b) => (a.meta?.sequenceIndex || 0) - (b.meta?.sequenceIndex || 0));
        const total = wizardFlows.length;

        wizardFlows.forEach((next, idx) => {
          const layer = deriveLayer(next.to);
          if (next.to.startsWith("API:")) {
            const apiRest = next.to.replace("API:", "");
            const spaceIdx = apiRest.indexOf(" ");
            const httpMethod = spaceIdx > -1 ? apiRest.slice(0, spaceIdx) : "";
            const endpoint   = spaceIdx > -1 ? apiRest.slice(spaceIdx + 1) : apiRest;
            if (!apisCalled.includes(next.to)) apisCalled.push(next.to);
            steps.push({
              step: steps.length + 1, layer, node: next.to,
              label: humanLabel(next.to),
              description: humanDescription(next.to),
              httpMethod, endpoint,
              executionType: "sequential",
              sequenceIndex: idx + 1,
              sequenceTotal: total,
            });
            return;
          }
          if (next.to.includes("Service")) {
            const svc = next.to.split(".")[0];
            if (svc && !servicesCalled.includes(svc)) servicesCalled.push(svc);
          }
          steps.push({
            step: steps.length + 1, layer, node: next.to,
            label: humanLabel(next.to),
            description: humanDescription(next.to),
            executionType: "sequential",
            sequenceIndex: idx + 1,
            sequenceTotal: total,
          });
          dfs(next.to, depth + 1);
        });
      }

      // Emit normal flows
      for (const next of normalFlows) {
        const layer = deriveLayer(next.to);

        if (next.to.startsWith("API:")) {
          const apiRest = next.to.replace("API:", "");
          const spaceIdx = apiRest.indexOf(" ");
          const httpMethod = spaceIdx > -1 ? apiRest.slice(0, spaceIdx) : "";
          const endpoint   = spaceIdx > -1 ? apiRest.slice(spaceIdx + 1) : apiRest;
          if (!apisCalled.includes(next.to)) apisCalled.push(next.to);
          steps.push({
            step: steps.length + 1, layer, node: next.to,
            label: humanLabel(next.to),
            description: humanDescription(next.to),
            httpMethod, endpoint,
            executionType: "normal",
          });
          continue;
        }

        if (next.to.includes("Service")) {
          const svc = next.to.split(".")[0];
          if (svc && !servicesCalled.includes(svc)) servicesCalled.push(svc);
        }

        steps.push({
          step: steps.length + 1, layer, node: next.to,
          label: humanLabel(next.to),
          description: humanDescription(next.to),
          executionType: "normal",
        });
        dfs(next.to, depth + 1);
      }
    }

    dfs(entryNode, 0);

    // Re-number steps sequentially
    steps.forEach((s, i) => s.step = i + 1);

    const summary = buildSummary(
      triggerType, triggerEvent, component, entryMethod,
      apisCalled, servicesCalled, hasParallelCalls, isWizardFlow
    );

    chains.push({
      id: slugify(`${component}_${triggerEvent}_${entryMethod}`),
      triggerEvent,
      triggerType,
      component,
      entryMethod,
      selector: entry.meta?.selector,
      label: entry.meta?.label,
      summary,
      steps,
      apisCalled,
      servicesCalled,
      hasParallelCalls,
      isWizardFlow,
    });
  }

  return chains;
}

function buildSummary(
  triggerType: string,
  triggerEvent: string,
  component: string,
  entryMethod: string,
  apis: string[],
  services: string[],
  hasParallel = false,
  isWizard = false,
): string {
  let s = `On ${triggerType} event ("${triggerEvent}"), ${component}.${entryMethod}() is triggered.`;
  if (isWizard) s += ` This is a multi-step wizard/commit flow.`;
  if (hasParallel) s += ` Parallel API/service calls are made simultaneously.`;
  if (services.length > 0) s += ` It interacts with: ${services.join(", ")}.`;
  if (apis.length > 0) {
    const apiList = apis.map(a => a.replace("API:", "")).join("; ");
    s += ` API calls: ${apiList}.`;
  }
  return s;
}

// ─────────────────────────────────────────────
//  Main runner
// ─────────────────────────────────────────────

async function run() {

  const tsFiles   = await fg([`${projectPath}/**/*.ts`],   { ignore: cfg.ignore ?? ["**/*.spec.ts"] });
  const htmlFiles = await fg([`${projectPath}/**/*.html`], { ignore: cfg.ignore ?? [] });

  // ── Resolve tsconfig: use Angular project's own tsconfig if available ──
  //    This ensures path aliases, experimentalDecorators, moduleResolution
  //    etc. from the Angular project are all respected.
  const resolvedTsConfig = (() => {
    if (cfg.tsConfigPath) {
      const abs = path.isAbsolute(cfg.tsConfigPath)
        ? cfg.tsConfigPath
        : path.resolve(projectPath, cfg.tsConfigPath);
      if (fs.existsSync(abs)) {
        console.log(`📐 Using tsconfig: ${abs}`);
        return abs;
      }
      console.warn(`⚠️  tsConfigPath not found: ${abs} — falling back to no tsconfig`);
    }
    // Auto-discover: look for tsconfig.json in projectPath or one level up
    const candidates = [
      path.join(projectPath, "tsconfig.json"),
      path.join(projectPath, "..", "tsconfig.json"),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        console.log(`📐 Auto-discovered tsconfig: ${c}`);
        return c;
      }
    }
    console.warn("⚠️  No tsconfig found — using ts-morph defaults (path aliases won't resolve)");
    return undefined;
  })();

  const project = resolvedTsConfig
    ? new Project({
        tsConfigFilePath:        resolvedTsConfig,
        skipAddingFilesFromTsConfig: true,   // we add files ourselves to control scope
        skipFileDependencyResolution: false,
        compilerOptions: {
          // suppress Angular-specific options ts-morph doesn't know about
          // (they are in angularCompilerOptions, not compilerOptions, so no clash)
          noEmit: true,
        },
      })
    : new Project();

  const rawFlows: RawFlow[] = [];

  tsFiles.forEach(file => project.addSourceFileAtPath(file));
  const sourceFiles = project.getSourceFiles();

  const components: string[] = [];
  const services: string[] = [];

  // ── HTML EVENT EXTRACTION ──────────────────
  htmlFiles.forEach(file => {
    const html = fs.readFileSync(file, "utf-8");
    const componentName = path.basename(file)
      .replace(".component.html", "")
      .replace(/(^\w|-\w)/g, s => s.replace("-", "").toUpperCase())
      + "Component";

    rawFlows.push(...extractHtmlEvents(html, componentName, file));
  });

  // ── TYPESCRIPT ANALYSIS ────────────────────
  sourceFiles.forEach(file => {

    file.getClasses().forEach(cls => {
      const className = cls.getName();
      if (!className) return;

      const decorators = cls.getDecorators().map(d => d.getName());
      if (decorators.includes("Component")) components.push(className);
      if (decorators.includes("Injectable")) services.push(className);

      // ── Injected services ──
      cls.getConstructors().forEach(constructor => {
        constructor.getParameters().forEach(param => {
          const type = param.getType().getText();
          if (type.endsWith("Service")) {
            rawFlows.push({ from: className, to: type });
          }
        });
      });

      // ── Lifecycle hooks → treat as "load" trigger ──
      const lifecycleMethods = ["ngOnInit", "ngAfterViewInit", "ngOnChanges", "ngOnDestroy"];

      // ── Wizard / finish method names (heuristic) ──
      const wizardFinishNames = ["commit", "finish", "save", "submit", "onFinish", "onSubmit",
                                  "onCreate", "onSave", "onComplete", "addAccount", "onboard",
                                  "createWorkflow", "createPolicy", "createRule"];

      cls.getMethods().forEach(method => {
        const methodName = method.getName();

        if (lifecycleMethods.includes(methodName)) {
          rawFlows.push({
            from: `UI:${methodName}`,
            to: `${className}.${methodName}`,
            meta: { triggerType: methodName === "ngOnInit" || methodName === "ngAfterViewInit" ? "load" : "lifecycle", lifecycle: true }
          });
        }

        // ── Detect parallel calls (forkJoin / Promise.all / fire-and-forget) ──
        const allCalls = method.getDescendantsOfKind(SyntaxKind.CallExpression);

        // 1) Explicit forkJoin / combineLatest / Promise.all
        allCalls.forEach(call => {
          const expr = call.getExpression().getText();
          const isParallelOperator =
            expr === "forkJoin" ||
            expr === "combineLatest" ||
            expr.endsWith(".forkJoin") ||
            expr === "Promise.all" ||
            expr === "Promise.allSettled";

          if (!isParallelOperator) return;

          // Collect all inner calls passed as arguments
          const innerTargets: string[] = [];
          call.getArguments().forEach(arg => {
            arg.getDescendantsOfKind(SyntaxKind.CallExpression).forEach(inner => {
              const innerExpr = inner.getExpression().getText();
              if (!shouldIgnore(innerExpr) && innerExpr.includes(".")) {
                const dotIdx = innerExpr.lastIndexOf(".");
                const obj = innerExpr.slice(0, dotIdx);
                const fn  = innerExpr.slice(dotIdx + 1);
                innerTargets.push(`${obj}.${fn}`);
              }
            });
            // Also handle arrow fn calls like this.someMethod()
            if (Node.isCallExpression(arg)) {
              const innerExpr = arg.getExpression().getText();
              if (!shouldIgnore(innerExpr) && innerExpr.includes(".")) {
                const dotIdx = innerExpr.lastIndexOf(".");
                innerTargets.push(`${innerExpr.slice(0, dotIdx)}.${innerExpr.slice(dotIdx + 1)}`);
              }
            }
          });

          const groupLabel = `${expr}(${innerTargets.length} calls)`;
          innerTargets.forEach((target, idx) => {
            rawFlows.push({
              from: `${className}.${methodName}`,
              to: target,
              meta: {
                parallelGroup: `${className}.${methodName}::parallel::${idx}`,
                parallelLabel: groupLabel,
              },
            });
          });
        });

        // 2) Fire-and-forget parallel: multiple void calls in ngOnInit / load methods
        //    Detect: two or more non-awaited CallExpressionStatements at the top level of the method body
        if (lifecycleMethods.includes(methodName) || methodName === "ngOnInit" || methodName === "ngAfterViewInit") {
          const body = method.getBody();
          if (body && Node.isBlock(body)) {
            const stmts = body.getStatements();
            const fireAndForgetCalls: string[] = [];

            stmts.forEach(stmt => {
              // ExpressionStatement that is a plain call (not await)
              if (Node.isExpressionStatement(stmt)) {
                const expr = stmt.getExpression();
                if (Node.isCallExpression(expr)) {
                  const callExpr = expr.getExpression().getText();
                  if (!shouldIgnore(callExpr) && callExpr.startsWith("this.")) {
                    const fn = callExpr.replace("this.", "");
                    fireAndForgetCalls.push(`${className}.${fn}`);
                  }
                }
              }
            });

            if (fireAndForgetCalls.length >= 2) {
              const groupLabel = `parallel load (${fireAndForgetCalls.length} calls)`;
              fireAndForgetCalls.forEach((target, idx) => {
                rawFlows.push({
                  from: `${className}.${methodName}`,
                  to: target,
                  meta: {
                    parallelGroup: `${className}.${methodName}::fireforget::${idx}`,
                    parallelLabel: groupLabel,
                  },
                });
              });
            }
          }
        }

        // ── Detect sequential await chain in wizard/finish methods ──
        const isWizardMethod = wizardFinishNames.some(n =>
          methodName.toLowerCase().includes(n.toLowerCase())
        );

        if (isWizardMethod) {
          const body = method.getBody();
          if (body && Node.isBlock(body)) {
            const stmts = body.getStatements();
            const awaitedCalls: string[] = [];

            stmts.forEach(stmt => {
              // await this.something() — AwaitExpression inside ExpressionStatement or VariableStatement
              const awaitExprs = stmt.getDescendantsOfKind(SyntaxKind.AwaitExpression);
              awaitExprs.forEach(aw => {
                const inner = aw.getExpression();
                if (Node.isCallExpression(inner)) {
                  const callExpr = inner.getExpression().getText();
                  if (!shouldIgnore(callExpr) && callExpr.includes(".")) {
                    const dotIdx = callExpr.lastIndexOf(".");
                    const obj = callExpr.slice(0, dotIdx);
                    const fn  = callExpr.slice(dotIdx + 1);
                    awaitedCalls.push(`${obj}.${fn}`);
                    // HTTP detection inside wizard steps
                    const httpMethods = ["get", "post", "put", "delete", "patch"];
                    if (httpMethods.includes(fn)) {
                      const args = inner.getArguments();
                      if (args.length > 0) {
                        const endpoint = args[0].getText().replace(/['"]/g, "");
                        rawFlows.push({
                          from: `${className}.${methodName}`,
                          to: `API:${fn.toUpperCase()} ${endpoint}`,
                          meta: { httpMethod: fn.toUpperCase(), endpoint,
                                  isWizardFinish: true,
                                  sequenceIndex: awaitedCalls.length,
                                  sequenceTotal: 0 /* filled below */ }
                        });
                      }
                    }
                  }
                }
              });
            });

            // Emit sequential flows with index metadata
            awaitedCalls.forEach((target, idx) => {
              rawFlows.push({
                from: `${className}.${methodName}`,
                to: target,
                meta: {
                  isWizardFinish: true,
                  sequenceIndex: idx + 1,
                  sequenceTotal: awaitedCalls.length,
                },
              });
            });
          }
        }

        // ── Method call tracking (general) ──
        const calls = method.getDescendantsOfKind(SyntaxKind.CallExpression);

        calls.forEach(call => {
          const expression = call.getExpression().getText();
          if (shouldIgnore(expression)) return;

          if (expression.includes(".")) {
            const dotIdx = expression.lastIndexOf(".");
            const object = expression.slice(0, dotIdx);
            const func = expression.slice(dotIdx + 1);

            if (!func) return;

            rawFlows.push({
              from: `${className}.${methodName}`,
              to: `${object}.${func}`,
            });

            // ── HTTP call detection ──
            const httpMethods = ["get", "post", "put", "delete", "patch"];
            if (httpMethods.includes(func)) {
              const args = call.getArguments();
              if (args.length > 0) {
                const endpoint = args[0].getText().replace(/['"]/g, "");
                rawFlows.push({
                  from: `${className}.${methodName}`,
                  to: `API:${func.toUpperCase()} ${endpoint}`,
                  meta: { httpMethod: func.toUpperCase(), endpoint }
                });
              }
            }
          }
        });
      });
    });
  });

  // ── BUILD E2E CHAINS ───────────────────────
  console.log("Building E2E chains…");
  const chains = buildE2EChains(rawFlows);

  // ── WRITE OUTPUT ───────────────────────────
  const output = {
    generatedAt: new Date().toISOString(),
    stats: {
      components: components.length,
      services: services.length,
      rawFlows: rawFlows.length,
      e2eChains: chains.length,
      uniqueApis: [...new Set(chains.flatMap(c => c.apisCalled))].length,
    },
    chains,
    rawFlows,
  };

  fs.mkdirSync(path.dirname(OUT_DOCS), { recursive: true });
  const json = JSON.stringify(output, null, 2);
  fs.writeFileSync(OUT_DOCS, json);

  // Always mirror to viewer-ui/public so Vite picks up the update immediately
  fs.mkdirSync(path.dirname(OUT_PUBLIC), { recursive: true });
  fs.writeFileSync(OUT_PUBLIC, json);

  const ts = new Date().toLocaleTimeString();
  console.log(`✅  [${ts}] Components: ${components.length}`);
  console.log(`✅  [${ts}] Services  : ${services.length}`);
  console.log(`✅  [${ts}] Raw flows : ${rawFlows.length}`);
  console.log(`✅  [${ts}] E2E chains: ${chains.length}`);
  console.log(`✅  [${ts}] Written → ${OUT_DOCS}`);
  console.log(`✅  [${ts}] Synced  → ${OUT_PUBLIC}`);
}

// ─── Entry point ────────────────────────────────────────────────────────────

const isWatch = process.argv.includes("--watch");

if (isWatch) {
  console.log(`👁️  Watch mode — monitoring ${projectPath}`);
  console.log("    Running initial analysis…\n");

  run();   // run once immediately

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const watcher = chokidar.watch([
    `${projectPath}/**/*.ts`,
    `${projectPath}/**/*.html`,
  ], {
    ignoreInitial: true,
    persistent: true,
    awaitWriteFinish: { stabilityThreshold: cfg.watchDebounceMs ?? 1500, pollInterval: 200 },
  });

  function scheduleRerun(filePath: string) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      console.log(`\n🔄  Change detected: ${path.relative(projectPath, filePath)}`);
      console.log("    Re-analyzing…");
      try {
        run();
      } catch (err) {
        console.error("❌  Analysis failed:", err);
      }
    }, 300);
  }

  watcher
    .on("change", scheduleRerun)
    .on("add",    scheduleRerun)
    .on("unlink", scheduleRerun)
    .on("error",  (err: unknown) => console.error("Watcher error:", err));

  console.log("    Watching for changes — press Ctrl+C to stop.\n");
} else {
  run();
}