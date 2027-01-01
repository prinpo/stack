import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";

import { releaseTools } from "./test-utils/release";

test.each([
  { channel: "nightly", workflowChanged: false, versionOverride: "" },
  { channel: "nightly", workflowChanged: false, versionOverride: "0.3.0" },
  { channel: "latest", workflowChanged: false, versionOverride: "" },
  { channel: "latest", workflowChanged: true, versionOverride: "" },
  { channel: "latest", workflowChanged: false, versionOverride: "0.3.0" },
] as const)(
  "channel $channel selects source and version (workflows changed: $workflowChanged, override: $versionOverride)",
  async ({ channel, workflowChanged, versionOverride }) => {
    const directory = await releaseTools();
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    try {
      git("init", "-b", "main");
      git("config", "user.name", "Release fixture");
      git("config", "user.email", "fixture@example.invalid");
      git("config", "tag.gpgSign", "false");
      git("config", "core.hooksPath", "/dev/null");
      await mkdir(join(directory, "packages/stack"), { recursive: true });
      await writeFile(join(directory, "package.json"), '{"private":true}\n');
      await writeFile(join(directory, "packages/stack/package.json"), '{"version":"0.1.0"}\n');
      git("add", ".");
      git("-c", "commit.gpgsign=false", "commit", "-m", "fixture: nightly source");
      const nightlySource = git("rev-parse", "HEAD");
      git("tag", "v0.2.0-nightly.20261101.9");
      git("tag", "v0.2.0-nightly.20261101.10");
      await writeFile(join(directory, "packages/stack/package.json"), '{"version":"0.2.0"}\n');
      if (workflowChanged) {
        await mkdir(join(directory, ".github/workflows"), { recursive: true });
        await writeFile(
          join(directory, ".github/workflows/release.yml"),
          "name: Updated release\n",
        );
      }
      git("add", ".");
      git("-c", "commit.gpgsign=false", "commit", "-m", "fixture: advance main");
      const mainSource = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/main", mainSource);
      await writeFile(
        join(directory, "github.ts"),
        `
globalThis.fetch = async (input) => {
  const url = String(input);
  if (url.endsWith("actions/runs/123")) return Response.json({created_at: "2026-11-01T12:00:00Z"});
  if (url.startsWith("https://registry.npmjs.org/")) return Response.json({versions: {}, "dist-tags": {}});
  if (url.endsWith("releases?per_page=100&page=1")) return Response.json([9,10].map(run => ({tag_name: "v0.2.0-nightly.20261101." + run, draft: false, prerelease: true, published_at: "2026-11-01T00:00:00Z"})));
  throw new Error("Unexpected request: " + url);
};
`,
      );
      const result = spawnSync(
        "bun",
        [
          "--no-env-file",
          "--no-install",
          "--preload",
          join(directory, "github.ts"),
          join(directory, "scripts/release/main.ts"),
          "resolve",
        ],
        {
          cwd: directory,
          env: {
            ...process.env,
            GH_TOKEN: "",
            RELEASE_CHANNEL: channel,
            RELEASE_VERSION_OVERRIDE: versionOverride,
            GITHUB_SHA: mainSource,
            GITHUB_REF: "refs/heads/main",
            GITHUB_RUN_ID: "123",
            GITHUB_RUN_NUMBER: "42",
            GITHUB_OUTPUT: join(directory, "actions-output"),
            SOURCE_DIR: directory,
            ARTIFACT_DIR: join(directory, "output"),
          },
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      if (workflowChanged) {
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("fresh nightly");
        return;
      }
      expect(result.status, result.stdout + result.stderr).toBe(0);
      const release = JSON.parse(await readFile(join(directory, "output/release.json"), "utf8"));
      expect(release.source).toBe(channel === "latest" ? nightlySource : mainSource);
      expect(release.version).toBe(
        channel === "latest"
          ? versionOverride || "0.2.0"
          : `${versionOverride || "0.2.1"}-nightly.20261101.42`,
      );
      expect(release.nightlyTag).toBe(
        channel === "latest" ? "v0.2.0-nightly.20261101.10" : undefined,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("packing uses the selected checkout's generator and validation pins without editing it", async () => {
  const tools = await releaseTools();
  const source = join(tools, "source");
  try {
    await mkdir(join(source, "scripts/release"), { recursive: true });
    await mkdir(join(source, "packages/stack"), { recursive: true });
    await writeFile(join(source, "package.json"), '{"devDependencies":{"vite":"1.0.0"}}');
    await writeFile(join(source, "packages/stack/package.json"), '{"dependencies":{"gt":"2.0.0"}}');
    await writeFile(
      join(source, "scripts/release/package.ts"),
      `
import {devDependencies} from "../../package.json";
import {dependencies} from "../../packages/stack/package.json";
export async function preparePackage(output, version) {
  const path = output + "/candidate";
  await Bun.write(path, [devDependencies.vite, dependencies.gt, version].join(","));
  return path;
}
export async function validatePackage(path, version) {
  console.log("validated", await Bun.file(path).text(), version);
}
`,
    );
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: source, encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    git("init", "-b", "main");
    git("add", ".");
    git(
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "user.name=Release",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "fixture: selected source",
    );
    const pack = () =>
      spawnSync("bun", ["--no-env-file", "--no-install", "scripts/release/main.ts", "pack"], {
        cwd: tools,
        encoding: "utf8",
        env: { ...process.env, SOURCE_DIR: source, ARTIFACT_DIR: tools },
      });
    const plan = (commit: string) =>
      writeFile(join(tools, "release.json"), JSON.stringify({ source: commit, version: "0.3.0" }));
    await plan("a".repeat(40));
    expect(pack().stderr).toContain("does not match the selected release source");
    await plan(git("rev-parse", "HEAD"));
    const result = pack();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("validated 1.0.0,2.0.0,0.3.0 0.3.0");
    expect(git("status", "--porcelain")).toBe("");
    await writeFile(join(source, "packages/stack/package.json"), "{}");
    expect(pack().stderr).toContain("does not match the selected release source");
  } finally {
    await rm(tools, { recursive: true, force: true });
  }
});
