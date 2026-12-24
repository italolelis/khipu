/**
 * Hand the reader a small text file from the browser. A Blob and a throwaway link, because the content
 * (a public key) is already in memory and a round trip to a route handler would only be a second place
 * to serve it from. Browser only: call it from a click handler.
 */
export function downloadText(filename: string, content: string, type = "application/x-pem-file"): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
