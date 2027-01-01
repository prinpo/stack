import type { SearchItem } from "./model";

export function findSections(index: SearchItem[], query: string) {
  const phrase = query.toLowerCase().trim();
  const terms = phrase.split(/\s+/);
  if (!terms[0]) return index.filter((entry) => !entry.path.includes("#")).slice(0, 10);
  return index
    .map((entry) => {
      const title = entry.heading.toLowerCase();
      const label = entry.label.toLowerCase();
      const body = entry.text.toLowerCase();
      const exactGuide = !entry.path.includes("#") && (label === phrase || title === phrase);
      const score = terms.reduce(
        (total, t) =>
          total +
          (label === t && !entry.path.includes("#")
            ? 20
            : title.includes(t)
              ? 10
              : label.includes(t)
                ? 5
                : body.includes(t)
                  ? 1
                  : -Infinity),
        exactGuide
          ? 60
          : title === phrase
            ? 40
            : title.includes(phrase)
              ? 20
              : body.includes(phrase)
                ? 8
                : 0,
      );
      return { entry, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 25)
    .map((x) => x.entry);
}
