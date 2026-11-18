function serializeSorted(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const result = JSON.stringify(value);
    if (result === undefined) throw new TypeError("Unserializable value");
    return result;
  }

  if (Array.isArray(value)) {
    return `[${value.map(serializeSorted).join(",")}]`;
  }

  const object = value as Record<string, unknown>;
  // Default sorting compares keys in UTF-16 code-unit order.
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${serializeSorted(object[key])}`)
    .join(",")}}`;
}

export function canonicalEnvelopeJSON(
  service: "period" | "bau",
  envelope: unknown,
): string {
  if (service !== "period" && service !== "bau") {
    throw new TypeError("Invalid service");
  }

  const serialized = JSON.stringify({ version: 1, service, envelope });
  if (serialized === undefined) throw new TypeError("Unserializable envelope");

  const parsed: unknown = JSON.parse(serialized);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("Invalid wrapper");
  }

  const parsedEnvelope = (parsed as Record<string, unknown>).envelope;
  if (
    parsedEnvelope === null ||
    typeof parsedEnvelope !== "object" ||
    Array.isArray(parsedEnvelope)
  ) {
    throw new TypeError("Envelope must serialize to an object");
  }

  return serializeSorted(parsed);
}

// This digest is not authentication; historical receipt hashes remain unchanged.
export async function envelopeDigest(
  service: "period" | "bau",
  envelope: unknown,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") {
    throw new Error("Web Crypto is unavailable");
  }

  const bytes = new TextEncoder().encode(canonicalEnvelopeJSON(service, envelope));
  const digest = await subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
