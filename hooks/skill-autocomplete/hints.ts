import { readdirSync } from "node:fs";
import type { SkillInfo } from "./skills";

const SUPPORTING_DIRECTORIES = ["references", "scripts", "assets"];

export function formatSkillHint(skill: SkillInfo): string {
  const entries = readdirSync(skill.baseDir, { withFileTypes: true });
  const available = new Set(
    entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  );
  const supporting = SUPPORTING_DIRECTORIES.filter((name) =>
    available.has(name),
  );
  const lines = [
    "The user explicitly selected this skill as relevant to the request.",
    `Read ${skill.fullPath} and follow its instructions for this request.`,
  ];
  if (supporting.length > 0) {
    lines.push(
      `Supporting directories: ${supporting.map((name) => `${name}/`).join(", ")}.`,
    );
  }
  return lines.join("\n");
}
