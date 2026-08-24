import { getDepartments } from "@/lib/city";
import type { Department } from "@/lib/types";

export interface GetDepartmentStatusParams {
  department: string;
}

export interface GetDepartmentStatusResult {
  matched: boolean;
  department: Department | null;
  known_departments: string[];
  error?: string;
}

/**
 * Looks up one department's current load. Matching is fuzzy because the model
 * will say things like "water" or "the water department" rather than the exact
 * registered name.
 */
export function getDepartmentStatus(
  params: GetDepartmentStatusParams
): GetDepartmentStatusResult {
  const { department } = params;
  const departments = getDepartments();
  const known = departments.map((d) => d.name);

  const needle = (department ?? "").trim().toLowerCase();
  if (!needle) {
    return {
      matched: false,
      department: null,
      known_departments: known,
      error: "No department name supplied.",
    };
  }

  const exact = departments.find((d) => d.name.toLowerCase() === needle);
  if (exact) {
    return { matched: true, department: exact, known_departments: known };
  }

  const partial = departments.find(
    (d) =>
      d.name.toLowerCase().includes(needle) ||
      needle.includes(d.name.toLowerCase())
  );
  if (partial) {
    return { matched: true, department: partial, known_departments: known };
  }

  // Last resort: match on the first significant word ("water" -> "Water & Utilities").
  const word = needle.split(/\s+/).find((w) => w.length > 3);
  const byWord = word
    ? departments.find((d) => d.name.toLowerCase().includes(word))
    : undefined;
  if (byWord) {
    return { matched: true, department: byWord, known_departments: known };
  }

  return {
    matched: false,
    department: null,
    known_departments: known,
    error: `Unknown department "${department}".`,
  };
}
