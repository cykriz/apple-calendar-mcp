#!/usr/bin/env bun
// Mechanical part of the review rules (see `.claude/review/checks.md § Documentation Sync`).
// Exit 1 with one line per problem on stderr; exit 0 when consistent.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SELF = "scripts/check-consistency.mjs";
const MARKER = "<!-- load-bearing -->";
/** @type {string[]} */
const problems = [];

/** @param {string} rel */
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** Tracked plus untracked-but-not-ignored files, repo-relative. */
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  .filter((f) => f && existsSync(join(ROOT, f)));
const markdown = files.filter((f) => f.endsWith(".md"));

/**
 * Resolves a reference target: repo-relative path first, else a unique basename match.
 * @param {string} target
 */
function resolveDoc(target) {
  if (markdown.includes(target)) return target;
  const hits = markdown.filter((f) => basename(f) === basename(target));
  return hits.length === 1 ? hits[0] : undefined;
}

// 1. Section references `file.md § Heading` resolve, and the heading carries the load-bearing marker.
for (const file of markdown) {
  for (const [, target, heading] of read(file).matchAll(/`([\w./-]+\.md) § ([^`]+)`/g)) {
    const doc = resolveDoc(target);
    if (!doc) {
      problems.push(`${file}: reference to unknown file ${target}`);
      continue;
    }
    const lines = read(doc).split("\n");
    const at = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+ /, "").trim() === heading.trim());
    if (at === -1) problems.push(`${file}: ${doc} has no heading "${heading}"`);
    else if (lines[at - 1]?.trim() !== MARKER) problems.push(`${doc}: heading "${heading}" lacks ${MARKER}`);
  }
}

/**
 * @param {string} rel
 * @returns {Record<string, string>}
 */
function frontmatter(rel) {
  const m = /^---\n([\s\S]*?)\n---/.exec(read(rel));
  if (!m) return {};
  return Object.fromEntries(
    m[1]
      .split("\n")
      .map((l) => /^([\w-]+):\s*(.*)$/.exec(l))
      .filter((x) => x !== null)
      .map((x) => [x[1], x[2]]),
  );
}

// 2. Frontmatter of agents, commands and skills.
for (const file of markdown) {
  const fm = frontmatter(file);
  const agent = /^\.claude\/agents\/([\w-]+)\.md$/.exec(file);
  if (agent) {
    if (fm.name !== agent[1]) problems.push(`${file}: frontmatter name must be "${agent[1]}"`);
    if (!fm.description || !fm.tools) problems.push(`${file}: frontmatter needs description and tools`);
  }
  if (/^\.claude\/commands\/[\w-]+\.md$/.test(file) && !fm.description) {
    problems.push(`${file}: frontmatter needs description`);
  }
  const skill = /^\.claude\/skills\/([\w-]+)\/SKILL\.md$/.exec(file);
  if (skill && (fm.name !== skill[1] || !fm.description)) {
    problems.push(`${file}: frontmatter needs name "${skill[1]}" and description`);
  }
}

// 3. Documentation sync: tools, scripts and env vars are documented.
const server = read("index.mjs");
const readme = read("README.md");
const claudeMd = read("CLAUDE.md");
for (const [, tool] of server.matchAll(/\.(?:tool|registerTool)\(\s*"([\w.-]+)"/g)) {
  if (!new RegExp(`^### ${tool}$`, "m").test(readme))
    problems.push(`README.md: tool ${tool} has no "### ${tool}" section`);
}
for (const script of Object.keys(JSON.parse(read("package.json")).scripts ?? {})) {
  if (!claudeMd.includes(`bun run ${script}`)) problems.push(`CLAUDE.md: script "${script}" is not documented`);
}
const code = files.filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"));
for (const file of code) {
  for (const [, name] of read(file).matchAll(/(?:process\.env|Bun\.env)\.([A-Z_][A-Z0-9_]*)/g)) {
    if (!claudeMd.includes(name) && !readme.includes(name)) problems.push(`${file}: env var ${name} is not documented`);
  }
}

// 4. Hard rules that a grep can decide.
if (/process\.stdout/.test(server)) problems.push("index.mjs: writes to process.stdout (stdio transport)");
const GERMAN = /[äöüÄÖÜß]|\b(?:und|nicht|oder|wird|Termin|Kalender)\b/;
// R10; `<…>` marks a placeholder.
const HOME_PATH = /\/(?:Users|home)\/(?!<)[\w.-]+/;
for (const file of files.filter((f) => f !== SELF && /\.(?:md|mjs|json|sh)$|^scripts\/git-hooks\//.test(f))) {
  read(file)
    .split("\n")
    .forEach((line, i) => {
      if (GERMAN.test(line)) problems.push(`${file}:${i + 1}: non-English text`);
      if (HOME_PATH.test(line)) problems.push(`${file}:${i + 1}: non-generic home path`);
    });
}

if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
