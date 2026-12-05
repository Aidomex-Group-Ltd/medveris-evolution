import { AUTHORIZATION_MATRIX } from "./actions/index.js";
import { NON_PERMISSION_ENDPOINTS } from "./exemptions/index.js";
import type { MatrixEntry, NonPermissionEndpoint } from "./types/index.js";

/**
 * Canonical route → action resolution (ENHANCEMENTS Phase 6).
 *
 * Matrix patterns are written without the `/api/v1` mount prefix, use `:name` parameters and may end
 * in `/*`; the method `ALL` matches any method. Resolution prefers an exact literal match, then the
 * pattern with the most literal segments, so `/patients/discover` never resolves to `/patients/:key`.
 */

export type RouteBinding =
  | { kind: "action"; entry: MatrixEntry; pattern: string }
  | { kind: "exempt"; endpoint: NonPermissionEndpoint; pattern: string }
  | { kind: "unmapped" };

interface CompiledPattern {
  method: string;
  segments: string[];
  wildcard: boolean;
  literalCount: number;
  source: string;
  target: { kind: "action"; entry: MatrixEntry } | { kind: "exempt"; endpoint: NonPermissionEndpoint };
}

function compile(pattern: string, target: CompiledPattern["target"]): CompiledPattern | null {
  const [method, rawPath] = pattern.split(" ");
  if (!method || !rawPath) return null;
  const wildcard = rawPath.endsWith("/*");
  const segments = (wildcard ? rawPath.slice(0, -2) : rawPath).split("/").filter(Boolean);
  return { method, segments, wildcard, literalCount: segments.filter((s) => !s.startsWith(":")).length, source: pattern, target };
}

const COMPILED: CompiledPattern[] = [
  ...AUTHORIZATION_MATRIX.flatMap((entry) => entry.routePatterns.map((p) => compile(p, { kind: "action", entry }))),
  ...NON_PERMISSION_ENDPOINTS.flatMap((endpoint) => endpoint.routePatterns.map((p) => compile(p, { kind: "exempt", endpoint }))),
].filter((value): value is CompiledPattern => value !== null);

/** Strips the API mount prefix so request paths and matrix patterns share one shape. */
export function canonicalRoutePath(path: string): string {
  const stripped = path.replace(/^\/api\/v1(?=\/|$)/, "");
  return stripped.length > 1 ? stripped.replace(/\/+$/, "") : stripped || "/";
}

function matches(pattern: CompiledPattern, method: string, parts: string[]): boolean {
  if (pattern.method !== "ALL" && pattern.method !== method) return false;
  if (pattern.wildcard ? parts.length < pattern.segments.length : parts.length !== pattern.segments.length) return false;
  return pattern.segments.every((segment, index) => segment.startsWith(":") || segment === parts[index]);
}

export function resolveRouteBinding(method: string, path: string): RouteBinding {
  const parts = canonicalRoutePath(path).split("/").filter(Boolean);
  const upper = method.toUpperCase();
  let best: CompiledPattern | null = null;
  for (const pattern of COMPILED) {
    if (!matches(pattern, upper, parts)) continue;
    if (!best
      || pattern.literalCount > best.literalCount
      || (pattern.literalCount === best.literalCount && best.wildcard && !pattern.wildcard)
      || (pattern.literalCount === best.literalCount && best.method === "ALL" && pattern.method !== "ALL")) {
      best = pattern;
    }
  }
  if (!best) return { kind: "unmapped" };
  return best.target.kind === "action"
    ? { kind: "action", entry: best.target.entry, pattern: best.source }
    : { kind: "exempt", endpoint: best.target.endpoint, pattern: best.source };
}
