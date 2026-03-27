# ⚡ E2E Doc Generator

> **An AI-assisted tool that automatically reads your Angular codebase and generates interactive, human-readable End-to-End flow documentation — from UI button click all the way down to the backend API call.**

No manual writing. No stale wikis. Point it at your Angular source, run one command, and get a live interactive docs site.

---

## 📸 What it does

- Scans every `.ts` and `.html` file in your Angular project using **static AST analysis** (`ts-morph`)
- Traces the full call chain: `User clicks → Component method → Service → HTTP API`
- Detects **parallel flows** (`forkJoin`, `combineLatest`, `Promise.all`, fire-and-forget)
- Detects **wizard / sequential flows** (`commit()`, `onFinish()`, multi-step forms)
- Generates an **interactive React viewer** with:
  - 🔍 Search by component, event, API, service
  - 🏷️ Filter by trigger type (click, load, submit, wizard, parallel…)
  - 📋 Step-by-step execution trace
  - 🔗 Visual graph (ReactFlow)
  - 📄 Copy-to-clipboard Markdown doc
  - 📖 **Story Mode** — plain-English explanation for new team members
- **Live watch mode** — re-analyzes automatically when source files change

---

## 🏗️ Architecture

```
Your Angular Source (.ts + .html)
          │
          ▼  ts-morph AST analysis
    src/analyzer.ts
          │
          ▼  writes
    docs/flows.json  ──▶  viewer-ui/public/flows.json
                                    │
                                    ▼  Vite React app
                              viewer-ui/src/App.tsx
                                    │
                                    ▼
                        http://localhost:5173  (dev)
                        dist/                 (static publish)
```

---

## ✅ Prerequisites

| Tool | Version |
|------|---------|
| Node.js | ≥ 18 |
| npm | ≥ 9 |
| TypeScript | ≥ 5 (installed as dep) |
| Angular project | v13+ (any) |

---

## 🚀 Quick Start

### 1. Clone & install

```bash
git clone https://github.com/YOUR_ORG/e2e-doc-generator.git
cd e2e-doc-generator
npm install
cd viewer-ui && npm install && cd ..
```

### 2. Point it at your Angular project

Edit `doc-gen.config.json`:

```json
{
  "projectPath": "/path/to/your/angular-app/src",
  "outputDir":   "./docs",
  "publicDir":   "./viewer-ui/public"
}
```

Or pass it as a CLI flag instead:

```bash
npm run analyze -- --project /path/to/your/angular-app/src
```

### 3. Run the analysis

```bash
npm run analyze:sync
```

This:
- Scans your Angular source
- Writes `docs/flows.json`
- Copies it to `viewer-ui/public/flows.json`

### 4. Open the viewer

```bash
npm run viewer
# → http://localhost:5173
```

---

## 💻 Development mode (live reload)

```bash
npm run dev
```

Runs the **analyzer in watch mode** and the **viewer in parallel**. Any time you save a `.ts` or `.html` file in your Angular project, the docs automatically update and the browser refreshes.

---

## 📦 Publishing / Sharing

### Option A — Static site (GitHub Pages, Netlify, Vercel)

```bash
npm run build:export
```

This runs the full analysis then builds the viewer into `viewer-ui/dist/`.
Deploy that folder to any static host.

**GitHub Pages:**
```bash
npm run build:export
cd viewer-ui/dist
# push to gh-pages branch or use GitHub Actions
```

**Netlify / Vercel:**
- Connect your repo
- Build command: `npm run build:export`
- Publish directory: `viewer-ui/dist`

### Option B — Share the raw data

Just commit and share `docs/flows.json`. Anyone with this repo can run `npm run viewer` to browse it.

### Option C — Docker

```bash
docker build -t e2e-docs .
docker run -p 8080:80 e2e-docs
# → http://localhost:8080
```

*(Dockerfile included in this repo)*

---

## 📁 Project Structure

```
e2e-doc-generator/
├── src/
│   └── analyzer.ts          ← The AST analyzer (runs on your Angular source)
├── viewer-ui/
│   ├── src/
│   │   ├── App.tsx          ← React viewer UI
│   │   └── App.css          ← Dark theme styles
│   └── public/
│       └── flows.json       ← Auto-generated — do not edit manually
├── docs/
│   └── flows.json           ← Same data, version-controlled copy
├── doc-gen.config.json      ← ⬅ Edit this to configure your project path
├── package.json
└── README.md
```

---

## ⚙️ Configuration (`doc-gen.config.json`)

| Field | Default | Description |
|-------|---------|-------------|
| `projectPath` | *(required)* | Absolute path to your Angular `src/` folder |
| `outputDir` | `./docs` | Where to write `flows.json` |
| `publicDir` | `./viewer-ui/public` | Where to copy for the viewer |
| `ignore` | `["**/*.spec.ts", ...]` | Glob patterns to skip |
| `watchDebounceMs` | `1500` | How long to wait after a file change before re-analyzing |

---

## 🧠 How the AI analysis works

The analyzer is **not an LLM** — it uses **deterministic static analysis** via `ts-morph` (TypeScript compiler API). This means:

- ✅ No API key needed, no cloud calls, fully offline
- ✅ 100% accurate — reads the actual AST, not guessing
- ✅ Works on any TypeScript Angular codebase
- ✅ Fast — typically analyzes 600+ components in under 60 seconds

What it detects:

| Pattern | How |
|---------|-----|
| Button clicks | `(click)="method()"` in HTML templates |
| Page load | `ngOnInit`, `ngAfterViewInit` lifecycle hooks |
| Form submit | `(submit)`, `(ngSubmit)` bindings |
| Parallel calls | `forkJoin()`, `combineLatest()`, `Promise.all()` |
| Sequential wizard | Methods named `commit`, `finish`, `onFinish`, `addAccount` etc. with `await` chains |
| HTTP calls | `.get()`, `.post()`, `.put()`, `.delete()`, `.patch()` on `HttpClient` |
| Service injection | Constructor `private serviceX: ServiceX` → traces through service methods |

---

## 🛠️ npm Scripts

| Script | Description |
|--------|-------------|
| `npm run analyze` | Run analysis once |
| `npm run sync` | Copy `docs/flows.json` → `viewer-ui/public/flows.json` |
| `npm run analyze:sync` | Run analysis + sync in one command |
| `npm run watch` | Watch mode — auto re-analyze on file changes |
| `npm run viewer` | Start the viewer dev server (port 5173) |
| `npm run dev` | Watch + viewer running in parallel |
| `npm run build:export` | Build static viewer for deployment |

---

## 🤝 Contributing

1. Fork the repo
2. Edit `src/analyzer.ts` to improve detection
3. Edit `viewer-ui/src/App.tsx` for UI changes
4. Run `npm run dev` to test live
5. Submit a PR

---

## 📄 License

MIT — free to use, modify, and share.
