// DGCP returns the same concept with different types across endpoints.
// Everything is normalized here before it reaches the database.

export function siNo(value: unknown): number | null {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (v === "si" || v === "sí" || v === "yes" || v === "true") return 1;
  if (v === "no" || v === "false") return 0;
  return null;
}

export function toInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^\s*-?\d+\s*$/.test(value)) return parseInt(value, 10);
  return null;
}

export function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

export function toText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === "" ? null : s;
}

/** UNSPSC codes are 8 digits. Some endpoints send them as numbers. */
export function unspsc(value: unknown): string | null {
  const s = toText(value);
  if (!s || !/^\d{1,8}$/.test(s)) return null;
  return s.padStart(8, "0");
}

/** Ley 47-25 took effect on 2026-01-28. Earlier processes stay under Ley 340-06. */
export function regimenLegal(fechaPublicacion: string | null): string | null {
  if (!fechaPublicacion) return null;
  return fechaPublicacion >= "2026-01-28" ? "Ley 47-25" : "Ley 340-06";
}

/** DocumentId query parameter of a portal download URL. */
export function documentIdFromUrl(url: string | null): number | null {
  if (!url) return null;
  const match = /[?&]DocumentId=(\d+)/i.exec(url);
  return match ? parseInt(match[1]!, 10) : null;
}
