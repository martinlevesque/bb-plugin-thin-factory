import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const entryArtifacts = {
  server: ["server.js", "server.meta.json"],
  app: ["app.js", "app.css", "app.meta.json"],
  host: ["host.js", "host.meta.json"],
};

function main() {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const packageName = manifest.name.split("/").at(-1);
  const expectedPluginId = packageName
    .replace(/^bb-plugin-/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const declaredEntries = Object.entries(entryArtifacts).filter(([entry]) => manifest.bb?.[entry]);
  const errors = [];
  const presentArtifacts = new Set();

  for (const [, artifacts] of declaredEntries) {
    for (const artifact of artifacts) {
      const relativePath = `dist/${artifact}`;
      try {
        const stats = statSync(join(root, relativePath));
        if (!stats.isFile() || stats.size === 0) {
          errors.push(`${relativePath} must be a non-empty file`);
        } else {
          presentArtifacts.add(artifact);
        }
      } catch {
        errors.push(`${relativePath} is missing`);
      }
    }
  }

  for (const [entry] of declaredEntries) {
    const metadataFile = `${entry}.meta.json`;
    if (!presentArtifacts.has(metadataFile)) continue;

    const metadataPath = `dist/${metadataFile}`;
    try {
      const metadata = JSON.parse(readFileSync(join(root, metadataPath), "utf8"));
      if (metadata?.pluginId !== expectedPluginId) {
        errors.push(`${metadataPath} pluginId must be ${expectedPluginId}`);
      }
      if (metadata?.pluginVersion !== manifest.version) {
        errors.push(`${metadataPath} pluginVersion must be ${manifest.version}`);
      }
    } catch {
      errors.push(`${metadataPath} must contain valid JSON`);
    }
  }

  if (errors.length > 0) {
    console.error(`Generated package validation failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
    process.exitCode = 1;
    return;
  }

  console.log(`Generated package validation passed for ${expectedPluginId}@${manifest.version}.`);
}

try {
  main();
} catch (error) {
  console.error(`Generated package validation failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
