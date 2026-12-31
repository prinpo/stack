import { readFile, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

/** Extract the configuration example from the documentation installed with this release. */
export async function documentedExample(
  packageRoot: string,
  file: string,
  heading: string,
  language: string,
) {
  const markdown = await readFile(join(packageRoot, "docs", "consumer", file), "utf8");
  const section = markdown.split(`## ${heading}\n`)[1]?.split("\n## ")[0];
  const example = section?.split(`\`\`\`${language}\n`)[1]?.split("\n```")[0];
  if (!example) throw new Error(`Missing documented ${heading} example in ${file}`);
  return example;
}

const metadataSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  type: z.enum(["index", "reference", "pattern", "workflow"]),
  topics: z.array(z.string().min(1)).min(1),
  related: z.object({ title: z.string().min(1), links: z.array(z.string().min(1)) }),
});

function withoutCode(markdown: string) {
  return markdown.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, "");
}

function headingIds(markdown: string) {
  const ids = new Set<string>();
  for (const match of withoutCode(markdown).matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = match[1]!
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\-\s]/gu, "")
      .replace(/\s/g, "-");
    let id = base;
    for (let suffix = 1; ids.has(id); suffix++) id = `${base}-${suffix}`;
    ids.add(id);
  }
  return ids;
}

const upgradeDirectory = "docs/consumer/upgrades/";
const upgradeIndex = upgradeDirectory + "README.md";

function checkUpgradeGuides(files: string[], linked: Set<string>) {
  const guides = files.filter(
    (file) => file.startsWith(upgradeDirectory) && file !== upgradeIndex && file.endsWith(".md"),
  );
  if (!guides.length) throw new Error("Missing installed upgrade guides");
  for (const guide of guides) {
    if (!/^\d+\.\d+\.\d+\.md$/.test(guide.slice(upgradeDirectory.length)))
      throw new Error(`Name upgrade guide for its target version: ${guide}`);
    if (!linked.has(guide)) throw new Error(`Unlisted upgrade guide: ${guide}`);
  }
  const versions = [...linked]
    .filter((file) => guides.includes(file))
    .map((file) => file.slice(upgradeDirectory.length, -3));
  if (versions.some((version, i) => i > 0 && Bun.semver.order(versions[i - 1]!, version) >= 0))
    throw new Error("List upgrade guides in ascending release order");
}

/** Check the documentation consumers actually receive, after tarball installation. */
export async function validateDocumentation(packageRoot: string) {
  const files = await Array.fromAsync(
    new Bun.Glob("docs/**/*").scan({ cwd: packageRoot, dot: true }),
  );
  if (
    !files.includes("docs/consumer/README.md") ||
    !files.includes("docs/consumer/capabilities.md")
  )
    throw new Error(
      "Installed package must include its documentation entry point and capability map",
    );

  if (!files.includes(upgradeIndex)) throw new Error("Missing installed upgrade index");

  for (const file of files) {
    if (!file.startsWith("docs/consumer/"))
      throw new Error(`Unexpected non-consumer documentation in installed package: ${file}`);
  }

  for (const file of [...files.filter((file) => file.endsWith(".md")), "README.md"]) {
    const path = resolve(packageRoot, file);
    const markdown = await readFile(path, "utf8");
    let related: string[] = [];
    let body = markdown;
    if (file !== "README.md") {
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
      if (!frontmatter) throw new Error(`Missing YAML metadata in ${file}`);
      const metadata = metadataSchema.parse(Bun.YAML.parse(frontmatter[1]!));
      related = metadata.related.links;
      body = markdown.slice(frontmatter[0].length);
    }
    const linked = new Set<string>();
    const links = [...withoutCode(body).matchAll(/\[[^\]]*\]\(([^\s)]+)\)/g)].map(
      (match) => match[1]!,
    );
    for (const [i, link] of [...links, ...related].entries()) {
      if (/^(?:https?:|mailto:)/.test(link)) continue;
      const [destination, fragment] = link.split("#");
      const target = resolve(dirname(path), decodeURIComponent(destination!));
      const local = relative(packageRoot, target);
      if (i < links.length) linked.add(local);
      if (local === ".." || local.startsWith(`..${sep}`) || destination!.startsWith("/"))
        throw new Error(`Documentation link escapes the installed package: ${file} -> ${link}`);
      if (!(await stat(target).catch(() => undefined))?.isFile())
        throw new Error(`Broken installed documentation link: ${file} -> ${link}`);
      if (fragment && !headingIds(await readFile(target, "utf8")).has(decodeURIComponent(fragment)))
        throw new Error(`Broken documentation heading link: ${file} -> ${link}`);
    }
    if (
      (file === "README.md" ||
        file === "docs/consumer/README.md" ||
        file === "docs/consumer/capabilities.md") &&
      !linked.has(upgradeIndex)
    )
      throw new Error(`Missing upgrade index link in ${file}`);
    if (file === upgradeIndex) checkUpgradeGuides(files, linked);
  }
}

if (import.meta.main) await validateDocumentation(resolve(process.argv[2]!));
