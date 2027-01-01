declare module "*articles.js" {
  const loaders: Record<string, () => Promise<import("./lib/model").Article>>;
  export default loaders;
}
declare module "*catalog.json" {
  const catalog: {
    guides: import("./lib/model").Guide[];
    edition: string;
    stable: boolean;
    origin: string;
    version: string;
  };
  export default catalog;
}
declare module "*search.json" {
  const search: import("./lib/model").SearchItem[];
  export default search;
}

declare module "*demo.json" {
  const demo: import("./lib/model").DemoStep[];
  export default demo;
}
