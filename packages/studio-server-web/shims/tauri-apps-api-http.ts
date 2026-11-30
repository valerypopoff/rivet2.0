// Hosted equivalent of the Tauri 2 HTTP plugin. Native response decoding lives
// in the shared platform adapter, so return the browser Response unchanged.
export async function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}
