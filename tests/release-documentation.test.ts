import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";

import { createTestDirectory } from "../packages/stack/tests/test-utils/directory";
import { validateDocumentation } from "../scripts/release/documentation";

function page(body: string, related: string[] = []) {
  return `---
title: Stack
description: Upgrade Stack
type: index
topics: [upgrades]
related: { title: See also, links: ${JSON.stringify(related)} }
---
${body}`;
}

const first = "[0.2.0](0.2.0.md)";
const second = "[0.10.0](0.10.0.md)";

async function installedDocs(run: (root: string, docs: string) => Promise<void>) {
  const root = await createTestDirectory("release-docs");
  const docs = join(root, "docs/consumer");
  try {
    await mkdir(join(docs, "upgrades"), { recursive: true });
    await writeFile(join(root, "README.md"), "[Upgrade](docs/consumer/upgrades/README.md)");
    for (const name of ["README.md", "capabilities.md"])
      await writeFile(join(docs, name), page("[Upgrade](upgrades/README.md)"));
    await writeFile(join(docs, "upgrades/README.md"), page(`${first}\n${second}`));
    for (const version of ["0.2.0", "0.10.0"])
      await writeFile(join(docs, `upgrades/${version}.md`), page("# Changes"));
    await run(root, docs);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("installed guides follow numeric release order across skipped versions", async () => {
  await installedDocs(async (root) => {
    await validateDocumentation(root);
  });
});

test("readers must be able to reach the upgrade index from both READMEs", async () => {
  await installedDocs(async (root, docs) => {
    await writeFile(join(root, "README.md"), "# Stack");
    await expect(validateDocumentation(root)).rejects.toThrow(
      "Missing upgrade index link in README.md",
    );
    await writeFile(join(root, "README.md"), "[Upgrade](docs/consumer/upgrades/README.md)");
    await writeFile(join(docs, "README.md"), page("# Stack", ["upgrades/README.md"]));
    await expect(validateDocumentation(root)).rejects.toThrow(
      "Missing upgrade index link in docs/consumer/README.md",
    );
  });
});

test("a metadata link cannot hide an orphaned guide", async () => {
  await installedDocs(async (root, docs) => {
    await writeFile(join(docs, "upgrades/README.md"), page(first, ["0.10.0.md"]));
    await expect(validateDocumentation(root)).rejects.toThrow("Unlisted upgrade guide");
  });
});

test("the upgrade index rejects reversed versions and missing packaged guides", async () => {
  await installedDocs(async (root, docs) => {
    await writeFile(join(docs, "upgrades/README.md"), page(`${second}\n${first}`));
    await expect(validateDocumentation(root)).rejects.toThrow("ascending release order");
    await rm(join(docs, "upgrades/0.2.0.md"));
    await expect(validateDocumentation(root)).rejects.toThrow(
      "Broken installed documentation link",
    );
  });
});
