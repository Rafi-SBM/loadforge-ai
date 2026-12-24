# LoadForge architecture

```mermaid
flowchart LR
  UI[Next.js static dashboard] --> API[Cloudflare Worker API]
  API --> D1[(Cloudflare D1)]
  API --> GH[GitHub App / Actions]
  GH --> RUN[Python runner]
  LOCAL[Local runner] --> API
  RUN --> LAB[Compose DemoShop]
  RUN --> K6[k6 trusted compiler]
  RUN --> EVID[Normalized evidence + report]
  EVID --> API
```

The Worker is control-plane only. Every runner consumes the same immutable `RunSpec`, emits ordered typed events, performs cleanup in a `finally` path, and returns a `RunResult`. This is the core separation that makes public demo, user GitHub projects, and private local execution share one investigation engine without moving secrets into D1.
