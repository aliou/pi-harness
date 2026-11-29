import { fs } from "memfs";
import { expect, test } from "vitest";
import { formatSkillHint } from "./hints";
import type { SkillInfo } from "./skills";

const { mkdirSync, writeFileSync } = fs;

function skill(): SkillInfo {
  return {
    name: "alpha",
    fullPath: "/skills/alpha/SKILL.md",
    baseDir: "/skills/alpha",
    directory: "/skills/alpha",
    sourceLabel: "test",
  };
}

test("includes the path and existing supporting directories without the body", () => {
  mkdirSync("/skills/alpha/references", { recursive: true });
  mkdirSync("/skills/alpha/scripts");
  writeFileSync("/skills/alpha/SKILL.md", "complete skill body");
  writeFileSync("/skills/alpha/notes.txt", "not a supporting directory");

  const hint = formatSkillHint(skill());

  expect(hint).toContain("Read /skills/alpha/SKILL.md");
  expect(hint).toContain("Supporting directories: references/, scripts/.");
  expect(hint).not.toContain("assets/");
  expect(hint).not.toContain("complete skill body");
});

test("omits the supporting directory line when none exist", () => {
  mkdirSync("/skills/alpha", { recursive: true });
  writeFileSync("/skills/alpha/SKILL.md", "body");

  expect(formatSkillHint(skill())).not.toContain("Supporting directories");
});
