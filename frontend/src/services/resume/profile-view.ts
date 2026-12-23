import type { Technology } from "@/services/api/types";

/*
 * How the extracted profile is grouped for display. Display only: the stored
 * profile is never changed.
 */

/** "Tools", "tool" and " TOOLS " are one group: case, spacing and a plural "s" are ignored. */
export function categoryKey(category: string | null | undefined): string {
  const words = (category ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!words) {
    return "other";
  }
  // Only a plain plural "s": "class", "status", "analysis" and "OS" stay as they are.
  return words.length > 3 && /[^su]s$/.test(words) && !words.endsWith("is") ? words.slice(0, -1) : words;
}

function isPlural(label: string): boolean {
  return categoryKey(label) !== label.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Technologies grouped by category, merging categories that differ only in case,
 * spacing or a plural "s"; the plural spelling names a merged group. A technology
 * named twice in one group is shown once. "Other" comes last; the rest keep the
 * order the resume introduced them.
 */
export function groupTechnologies(technologies: Technology[]): [string, string[]][] {
  const groups = new Map<string, { label: string; names: string[]; seen: Set<string> }>();
  for (const tech of technologies) {
    const raw = tech.category?.trim().replace(/\s+/g, " ") || "Other";
    const key = categoryKey(raw);
    let group = groups.get(key);
    if (!group) {
      group = { label: key === "other" ? "Other" : raw, names: [], seen: new Set() };
      groups.set(key, group);
    } else if (key !== "other" && isPlural(raw) && !isPlural(group.label)) {
      group.label = raw;
    }
    const name = tech.name.trim();
    if (name && !group.seen.has(name.toLowerCase())) {
      group.seen.add(name.toLowerCase());
      group.names.push(name);
    }
  }
  return [...groups.entries()]
    .sort(([a], [b]) => Number(a === "other") - Number(b === "other"))
    .map(([, group]) => [group.label, group.names]);
}

/** A certification link is shown only when it is an http(s) address. */
export function safeLink(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}
