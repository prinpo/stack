export type Section = { id: string; title: string; depth: number };
export type SearchItem = { path: string; label: string; heading: string; text: string };
export type Guide = {
  path: string;
  raw: string;
  title: string;
  label: string;
  group: string;
  description: string;
  topics: string[];
  related: { title: string; links: string[] };
};
export type Article = { headings: Section[]; body: Node[] };
export type Node =
  | string
  | {
      tag: string;
      children: Node[];
      id?: string;
      href?: string;
      className?: string;
      start?: number;
    };

export type DemoStep = {
  name: string;
  detail: string;
  description: string;
  guide: string;
  file: string;
  code: Node[];
};
