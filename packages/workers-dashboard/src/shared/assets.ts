export const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export async function loadAssets(directory: string) {
  const asset = (file: string) => Bun.file(directory + "/" + file).text();
  return new Map([
    ["/", [await asset("index.html"), "text/html"]],
    ["/prinpo-light.svg", [await asset("prinpo-light.svg"), "image/svg+xml"]],
    ["/prinpo-dark.svg", [await asset("prinpo-dark.svg"), "image/svg+xml"]],
    ["/dashboard.css", [await asset("dashboard.css"), "text/css"]],
    ["/dashboard.js", [await asset("dashboard.js"), "text/javascript"]],
  ]);
}
