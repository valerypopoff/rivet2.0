import { isInTauri } from './core.js';

export const NativeResponseType = {
  Binary: 'Binary',
} as const;

export async function nativeFetch<T>(url: string, options?: Record<string, unknown>) {
  if (!isInTauri()) {
    const response = await fetch(url, options as RequestInit | undefined);
    const data = (await response.json()) as T;
    return { data, status: response.status };
  }

  const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
  const { responseType, ...request } = options ?? {};
  const response = await tauriFetch(url, request as RequestInit);
  let data: unknown;
  if (responseType === NativeResponseType.Binary || responseType === 3) {
    data = Array.from(new Uint8Array(await response.arrayBuffer()));
  } else {
    const text = await response.text();
    if (responseType === 'Text' || responseType === 2) {
      data = text;
    } else {
      try {
        data = response.ok && text === '' ? {} : JSON.parse(text);
      } catch (error) {
        // Tauri 1 rejected malformed successful JSON but returned error bodies
        // unchanged, allowing callers to inspect the HTTP status.
        if (response.ok) throw error;
        data = text;
      }
    }
  }
  return { data: data as T, status: response.status };
}

export async function nativeHttpClientGet<T>(
  url: string,
  options?: Record<string, unknown>,
): Promise<{ data: T; status: number }> {
  if (!isInTauri()) {
    const response = await fetch(url, { headers: options?.headers as HeadersInit | undefined });
    const buffer = await response.arrayBuffer();
    return { data: Array.from(new Uint8Array(buffer)) as T, status: response.status };
  }

  return await nativeFetch<T>(url, { ...options, method: 'GET' });
}
