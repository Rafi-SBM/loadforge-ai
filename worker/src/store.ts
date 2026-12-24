import type {
  EventEnvelope,
  Project,
  Report,
  Run,
  RunStatus,
} from "./contracts";
import { assertTransition } from "./run-state";
export interface Db {
  prepare(query: string): any;
  batch(statements: any[]): Promise<any[]>;
}
export class Store {
  private projects = new Map<string, Project>();
  private runs = new Map<string, Run>();
  private events = new Map<string, EventEnvelope[]>();
  private reports = new Map<string, Report>();
  constructor(private db?: Db) {}
  async reserveDemo(
    clientHash: string,
    runId: string,
    maxActive: number,
    cooldownMinutes: number,
    dailyMax: number,
    bypassCooldown = false,
  ) {
    const createdAt = new Date();
    const expiresAt = new Date(
      createdAt.getTime() + Math.max(cooldownMinutes, 1) * 60000,
    ).toISOString();
    if (!this.db) return { ok: true as const, expiresAt };
    const active = await this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM demo_limits WHERE status='ACTIVE' AND expires_at>? ",
      )
      .bind(createdAt.toISOString())
      .first();
    if (Number(active?.count || 0) >= maxActive)
      return { ok: false as const, reason: "demo_capacity" };
    if (!bypassCooldown) {
      const recent = await this.db
        .prepare(
          "SELECT id FROM demo_limits WHERE client_hash=? AND created_at>? ORDER BY created_at DESC LIMIT 1",
        )
        .bind(
          clientHash,
          new Date(
            createdAt.getTime() - Math.max(cooldownMinutes, 1) * 60000,
          ).toISOString(),
        )
        .first();
      if (recent) return { ok: false as const, reason: "demo_cooldown" };
    }
    const dayStart = new Date(createdAt);
    dayStart.setUTCHours(0, 0, 0, 0);
    const daily = await this.db
      .prepare("SELECT COUNT(*) AS count FROM demo_limits WHERE created_at>=?")
      .bind(dayStart.toISOString())
      .first();
    if (Number(daily?.count || 0) >= dailyMax)
      return { ok: false as const, reason: "demo_daily_limit" };
    const inserted = await this.db
      .prepare(
        "INSERT INTO demo_limits (id,client_hash,run_id,status,created_at,expires_at) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM demo_limits WHERE status='ACTIVE' AND expires_at>?) < ? AND (NOT ? OR NOT EXISTS (SELECT 1 FROM demo_limits WHERE client_hash=? AND created_at>?)) AND (SELECT COUNT(*) FROM demo_limits WHERE created_at>=?) < ?",
      )
      .bind(
        `limit_${runId}`,
        clientHash,
        runId,
        "ACTIVE",
        createdAt.toISOString(),
        expiresAt,
        createdAt.toISOString(),
        maxActive,
        bypassCooldown ? 1 : 0,
        clientHash,
        new Date(
          createdAt.getTime() - Math.max(cooldownMinutes, 1) * 60000,
        ).toISOString(),
        dayStart.toISOString(),
        dailyMax,
      )
      .run();
    if (Number(inserted.meta?.changes || 0) !== 1)
      return { ok: false as const, reason: "demo_capacity" };
    return { ok: true as const, expiresAt };
  }
  async activeDemoCount() {
    if (!this.db) return 0;
    const row = await this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM demo_limits WHERE status='ACTIVE' AND expires_at>?",
      )
      .bind(new Date().toISOString())
      .first();
    return Number(row?.count || 0);
  }
  async releaseDemo(runId: string) {
    if (this.db)
      await this.db
        .prepare(
          "UPDATE demo_limits SET status='RELEASED' WHERE run_id=? AND status='ACTIVE'",
        )
        .bind(runId)
        .run();
  }
  async dailyUserRunCount(userId: string) {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    if (!this.db)
      return [...this.runs.values()].filter(
        (run) =>
          run.requested_by === userId && run.created_at >= start.toISOString(),
      ).length;
    const row = await this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM runs WHERE requested_by=? AND created_at>=?",
      )
      .bind(userId, start.toISOString())
      .first();
    return Number(row?.count || 0);
  }
  async runCounts() {
    if (!this.db) {
      const values = [...this.runs.values()];
      return {
        active: values.filter(
          (run) =>
            ![
              "QUEUED",
              "COMPLETE",
              "INCONCLUSIVE",
              "FAILED",
              "CANCELLED",
            ].includes(run.status),
        ).length,
        queued: values.filter((run) => run.status === "QUEUED").length,
      };
    }
    const result = await this.db
      .prepare("SELECT status,COUNT(*) AS count FROM runs GROUP BY status")
      .all();
    const rows = result.results || [];
    return {
      active: rows
        .filter(
          (row: any) =>
            ![
              "QUEUED",
              "COMPLETE",
              "INCONCLUSIVE",
              "FAILED",
              "CANCELLED",
            ].includes(row.status),
        )
        .reduce((sum: number, row: any) => sum + Number(row.count || 0), 0),
      queued: Number(
        rows.find((row: any) => row.status === "QUEUED")?.count || 0,
      ),
    };
  }
  async createProject(project: Project) {
    this.projects.set(project.id, project);
    if (this.db)
      await this.db
        .prepare(
          "INSERT INTO projects (id,owner_user_id,type,name,status,repo_json,runner_id) VALUES (?,?,?,?,?,?,?)",
        )
        .bind(
          project.id,
          project.owner_user_id,
          project.type,
          project.name,
          project.status,
          JSON.stringify(project.repo || null),
          project.runner_id || null,
        )
        .run();
    return project;
  }
  async listProjects(userId: string) {
    if (!this.db)
      return [...this.projects.values()].filter(
        (project) => project.owner_user_id === userId,
      );
    const result = await this.db
      .prepare("SELECT * FROM projects WHERE owner_user_id=? ORDER BY name")
      .bind(userId)
      .all();
    return (result.results || []).map((item: any) => ({
      ...item,
      repo: item.repo_json ? JSON.parse(item.repo_json) : undefined,
    }));
  }
  async updateProject(id: string, userId: string, patch: Partial<Project>) {
    const existing = (await this.listProjects(userId)).find(
      (item: any) => item.id === id,
    ) as Project | undefined;
    if (!existing) return undefined;
    const updated = {
      ...existing,
      ...patch,
      id,
      owner_user_id: userId,
    } as Project;
    this.projects.set(id, updated);
    if (this.db)
      await this.db
        .prepare(
          "UPDATE projects SET name=?,status=?,repo_json=?,runner_id=? WHERE id=? AND owner_user_id=?",
        )
        .bind(
          updated.name,
          updated.status,
          JSON.stringify(updated.repo || null),
          updated.runner_id || null,
          id,
          userId,
        )
        .run();
    return updated;
  }
  async deleteProject(id: string, userId: string) {
    const existing = (await this.listProjects(userId)).find(
      (item: any) => item.id === id,
    );
    if (!existing) return false;
    this.projects.delete(id);
    if (!this.db) {
      for (const run of [...this.runs.values()].filter(
        (item) => item.project_id === id,
      )) {
        this.runs.delete(run.id);
        this.events.delete(run.id);
        this.reports.delete(run.id);
      }
    } else {
      await this.db.batch([
        this.db
          .prepare(
            "DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE project_id=? AND requested_by=?)",
          )
          .bind(id, userId),
        this.db
          .prepare(
            "DELETE FROM reports WHERE run_id IN (SELECT id FROM runs WHERE project_id=? AND requested_by=?)",
          )
          .bind(id, userId),
        this.db
          .prepare(
            "DELETE FROM experiments WHERE run_id IN (SELECT id FROM runs WHERE project_id=? AND requested_by=?)",
          )
          .bind(id, userId),
        this.db
          .prepare(
            "DELETE FROM hypotheses WHERE run_id IN (SELECT id FROM runs WHERE project_id=? AND requested_by=?)",
          )
          .bind(id, userId),
        this.db
          .prepare("DELETE FROM runs WHERE project_id=? AND requested_by=?")
          .bind(id, userId),
        this.db
          .prepare("DELETE FROM project_members WHERE project_id=?")
          .bind(id),
        this.db
          .prepare("DELETE FROM projects WHERE id=? AND owner_user_id=?")
          .bind(id, userId),
      ]);
    }
    return true;
  }
  async createRun(run: Run) {
    this.runs.set(run.id, run);
    this.events.set(run.id, []);
    if (this.db)
      await this.db
        .prepare(
          "INSERT INTO runs (id,project_id,requested_by,mode,status,objective_json,limits_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          run.id,
          run.project_id,
          run.requested_by || null,
          run.mode,
          run.status,
          JSON.stringify(run.objective),
          JSON.stringify(run.limits),
          run.created_at,
          run.updated_at,
        )
        .run();
    return run;
  }
  async getRun(id: string) {
    if (!this.db) return this.runs.get(id);
    const item = await this.db
      .prepare("SELECT * FROM runs WHERE id=?")
      .bind(id)
      .first();
    if (!item) return undefined;
    return {
      ...item,
      objective: JSON.parse(item.objective_json),
      limits: JSON.parse(item.limits_json),
    } as Run;
  }
  async appendEvent(event: EventEnvelope) {
    const current = this.events.get(event.run_id) || [];
    const memoryDuplicate = current.find((item) => item.seq === event.seq);
    if (memoryDuplicate) {
      if (memoryDuplicate.type !== event.type || JSON.stringify(memoryDuplicate.payload) !== JSON.stringify(event.payload))
        throw new Error("event sequence conflict");
      return;
    }
    if (!this.db) {
      const highest = current.reduce((max, item) => Math.max(max, item.seq), 0);
      if (event.seq > highest + 1) throw new Error("event sequence gap");
    } else {
      const latest = await this.db
        .prepare("SELECT MAX(seq) AS seq FROM run_events WHERE run_id=?")
        .bind(event.run_id)
        .first();
      if (event.seq > Number(latest?.seq || 0) + 1)
        throw new Error("event sequence gap");
      const duplicate = await this.db
        .prepare("SELECT type,payload_json FROM run_events WHERE run_id=? AND seq=?")
        .bind(event.run_id, event.seq)
        .first();
      if (duplicate) {
        if (duplicate.type !== event.type || duplicate.payload_json !== JSON.stringify(event.payload))
          throw new Error("event sequence conflict");
        return;
      }
    }
    current.push(event);
    current.sort((a, b) => a.seq - b.seq);
    this.events.set(event.run_id, current);
    if (this.db) {
      await this.db
        .prepare(
          "INSERT OR IGNORE INTO run_events (run_id,seq,type,payload_json,created_at) VALUES (?,?,?,?,?)",
        )
        .bind(
          event.run_id,
          event.seq,
          event.type,
          JSON.stringify(event.payload),
          event.timestamp,
        )
        .run();
      if (event.type === "EXPERIMENT_COMPLETED") {
        const summary = (event.payload.summary && typeof event.payload.summary === "object" ? event.payload.summary : event.payload) as Record<string, unknown>;
        await this.db.prepare(
          "INSERT OR REPLACE INTO experiments (id,run_id,sequence,spec_json,summary_json,sla_pass) VALUES (?,?,?,?,?,?)",
        ).bind(
          `${event.run_id}:experiment:${event.seq}`,
          event.run_id,
          event.seq,
          JSON.stringify(event.payload.spec || {}),
          JSON.stringify(summary),
          summary.sla_pass ? 1 : 0,
        ).run();
      }
      if (event.type === "HYPOTHESIS_VALIDATED") {
        await this.db.prepare(
          "INSERT OR REPLACE INTO hypotheses (id,run_id,category,status,confidence,evidence_ids_json) VALUES (?,?,?,?,?,?)",
        ).bind(
          `${event.run_id}:hypothesis:${event.seq}`,
          event.run_id,
          String(event.payload.category || "unknown"),
          String(event.payload.status || "INCONCLUSIVE"),
          Number(event.payload.confidence || 0),
          JSON.stringify(event.payload.evidence_ids || []),
        ).run();
      }
    }
  }
  async transitionRun(id: string, status: RunStatus) {
    const run = this.runs.get(id);
    if (run) {
      if (run.status !== status) assertTransition(run.status, status);
      run.status = status;
      run.updated_at = new Date().toISOString();
      this.runs.set(id, run);
    }
    if (this.db) {
      const current = await this.db.prepare("SELECT status FROM runs WHERE id=?").bind(id).first();
      if (!current) return;
      if (current.status !== status) assertTransition(current.status as RunStatus, status);
      await this.db
        .prepare("UPDATE runs SET status=?,updated_at=? WHERE id=? AND status=?")
        .bind(status, new Date().toISOString(), id, current.status)
        .run();
    }
  }
  async getEvents(id: string, after = 0) {
    if (!this.db)
      return (this.events.get(id) || []).filter((event) => event.seq > after);
    const result = await this.db
      .prepare(
        "SELECT run_id,seq,type,created_at as timestamp,payload_json FROM run_events WHERE run_id=? AND seq>? ORDER BY seq",
      )
      .bind(id, after)
      .all();
    return (result.results || []).map((item: any) => ({
      ...item,
      payload: JSON.parse(item.payload_json),
    }));
  }
  async saveReport(report: Report) {
    this.reports.set(report.run_id, report);
    if (this.db)
      await this.db
        .prepare(
          "INSERT OR REPLACE INTO reports (run_id,summary_json,markdown,created_at) VALUES (?,?,?,?)",
        )
        .bind(
          report.run_id,
          JSON.stringify(report.summary),
          report.markdown,
          report.created_at,
        )
        .run();
  }
  async getReport(id: string) {
    if (!this.db) return this.reports.get(id);
    const item = await this.db
      .prepare("SELECT * FROM reports WHERE run_id=?")
      .bind(id)
      .first();
    return item
      ? ({ ...item, summary: JSON.parse(item.summary_json) } as Report)
      : undefined;
  }
}
