/** Text that is safe in a link, holding any JSON value. */
export async function pack(value: unknown): Promise<string> {
  const packed = await pipe(new TextEncoder().encode(JSON.stringify(value)), new CompressionStream("deflate-raw"));
  const base64 = btoa(Array.from(packed, (b) => String.fromCharCode(b)).join(""));
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const MAX_LENGTH = 20_000;

/** The value in a link's hash, or null when it does not start with `name`. Throws if the link is damaged. */
export async function unpackHash<T>(
  hash: string,
  name: string,
  version: number,
  isValid: (v: unknown) => v is T,
): Promise<T | null> {
  if (!hash.startsWith(`#${name}=`)) return null;
  const prefix = `#${name}=${version}.`;
  try {
    if (!hash.startsWith(prefix) || hash.length > MAX_LENGTH) throw new Error("unsupported");
    const packed = atob(hash.slice(prefix.length).replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = await pipe(Uint8Array.from(packed, (c) => c.charCodeAt(0)), new DecompressionStream("deflate-raw"));
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isValid(value)) throw new Error("unexpected contents");
    return value;
  } catch {
    throw new Error("This trade link is incomplete or damaged. Ask for it to be copied again.");
  }
}

async function pipe(bytes: Uint8Array, through: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(through)).arrayBuffer());
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isListOf<T>(v: unknown, ok: (item: unknown) => item is T): v is T[] {
  return Array.isArray(v) && v.every(ok);
}

export const isText = (v: unknown): v is string => typeof v === "string";
