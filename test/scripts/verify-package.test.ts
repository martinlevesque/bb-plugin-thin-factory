import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const scriptPath = fileURLToPath(new URL("../../scripts/verify-package.mjs", import.meta.url));
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "thin-factory-package-"));
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "bb-plugin-thin-factory",
      version: "1.2.3",
      bb: { server: "./server.ts", app: "./app.tsx" },
    }),
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeArtifact(name: string, contents = "artifact") {
  writeFileSync(join(root, "dist", name), contents);
}

function writeMetadata(entry: string, overrides: Record<string, string> = {}) {
  writeArtifact(
    `${entry}.meta.json`,
    JSON.stringify({ pluginId: "thin-factory", pluginVersion: "1.2.3", ...overrides }),
  );
}

function writeValidPackage() {
  for (const artifact of ["server.js", "app.js", "app.css"]) writeArtifact(artifact);
  writeMetadata("server");
  writeMetadata("app");
}

function runValidator() {
  return spawnSync(process.execPath, [scriptPath], { cwd: root, encoding: "utf8" });
}

describe("generated package validation", () => {
  describe("valid artifacts", () => {
    it("accepts the declared server and app bundles", () => {
      writeValidPackage();

      const result = runValidator();

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("thin-factory@1.2.3");
    });
  });

  describe("invalid artifacts", () => {
    it("rejects a missing declared bundle", () => {
      writeValidPackage();
      rmSync(join(root, "dist", "app.js"));

      const result = runValidator();

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("dist/app.js is missing");
    });

    it("rejects an empty declared bundle", () => {
      writeValidPackage();
      writeArtifact("server.js", "");

      const result = runValidator();

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("dist/server.js must be a non-empty file");
    });

    it("rejects stale plugin version metadata", () => {
      writeValidPackage();
      writeMetadata("server", { pluginVersion: "1.2.2" });

      const result = runValidator();

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("dist/server.meta.json pluginVersion must be 1.2.3");
    });

    it("rejects metadata for a different plugin ID", () => {
      writeValidPackage();
      writeMetadata("app", { pluginId: "another-plugin" });

      const result = runValidator();

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("dist/app.meta.json pluginId must be thin-factory");
    });
  });
});
