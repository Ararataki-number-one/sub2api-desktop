import * as electron from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  buildDiagnosticReport,
  redactDiagnosticText,
  type DiagnosticSnapshot,
} from "./diagnostic-format.js";

export { buildDiagnosticReport, redactDiagnosticText } from "./diagnostic-format.js";
export type { DiagnosticSnapshot, IncidentSnapshotV2 } from "./diagnostic-format.js";

function timestamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z").replace("T", "-");
}

export class DiagnosticReportService {
  private readonly automaticDir: string;
  private readonly downloadsDir: string;

  constructor(private readonly dataDir: string, downloadsDir?: string) {
    this.automaticDir = path.join(dataDir, "diagnostics");
    this.downloadsDir = downloadsDir ?? electron.app.getPath("downloads");
  }

  async writeAutomatic(snapshot: DiagnosticSnapshot): Promise<string> {
    await fs.mkdir(this.automaticDir, { recursive: true });
    const target = await this.writeUnique(this.automaticDir, snapshot);
    await this.trimAutomaticReports();
    return target;
  }

  async export(snapshot: DiagnosticSnapshot): Promise<string> {
    return this.writeUnique(this.downloadsDir, snapshot);
  }

  async exportAutomatic(sourcePath: string): Promise<string> {
    const source = path.resolve(sourcePath);
    const relative = path.relative(path.resolve(this.automaticDir), source);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("Automatic diagnostic path is outside the diagnostics directory");
    }
    if (!/^Sub2API-Desktop-Diagnostic-.*\.md$/.test(path.basename(source))) {
      throw new Error("Automatic diagnostic filename is invalid");
    }
    const sourceStat = await fs.lstat(source);
    if (!sourceStat.isFile()) throw new Error("Automatic diagnostic is not a regular file");
    const report = redactDiagnosticText(await fs.readFile(source, "utf8"));
    return this.writeContent(this.downloadsDir, report);
  }

  private async writeUnique(directory: string, snapshot: DiagnosticSnapshot): Promise<string> {
    return this.writeContent(directory, buildDiagnosticReport(snapshot));
  }

  private async writeContent(directory: string, report: string): Promise<string> {
    await fs.mkdir(directory, { recursive: true });
    const name = `Sub2API-Desktop-Diagnostic-${timestamp()}-${randomBytes(3).toString("hex")}.md`;
    const target = path.join(directory, name);
    await fs.writeFile(target, report, { encoding: "utf8", flag: "wx", mode: 0o600 });
    return target;
  }

  private async trimAutomaticReports(): Promise<void> {
    const entries = await fs.readdir(this.automaticDir, { withFileTypes: true });
    const reports = entries
      .filter((entry) => entry.isFile() && /^Sub2API-Desktop-Diagnostic-.*\.md$/.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();
    await Promise.all(reports.slice(10).map((name) => fs.rm(path.join(this.automaticDir, name), { force: true })));
  }
}
