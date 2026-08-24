import { z } from "zod";
import { getDepartments } from "@/lib/city";

/**
 * Built from the department data rather than hardcoded, so the schema and the
 * seed data can never drift apart. Constraining this to an enum stops the model
 * inventing plausible-sounding departments that do not exist.
 */
const DEPARTMENT_NAMES = getDepartments().map((d) => d.name) as [string, ...string[]];

export const TOOL_NAMES = [
  "search_incidents",
  "find_nearby_resources",
  "get_traffic_status",
  "get_weather",
  "search_city_policies",
  "get_department_status",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

/**
 * One planned tool call.
 *
 * This is deliberately a flat "superset of arguments" object rather than a
 * discriminated union: models produce flat schemas far more reliably, and each
 * tool adapter simply reads the fields it cares about and ignores the rest.
 */
export const PlannedToolCallSchema = z.object({
  tool: z.enum(TOOL_NAMES).describe("Which tool to call."),
  reason: z
    .string()
    .describe("One short sentence on why this call is needed for the question."),

  location: z
    .string()
    .nullable()
    .describe(
      "District name: Anna Nagar, Riverside, Harbor Point, Old Town, or Ward 7."
    ),
  incident_type: z
    .enum([
      "traffic_accident",
      "road_blockage",
      "water_issue",
      "power_outage",
      "complaint",
      "waste",
      "weather",
    ])
    .nullable()
    .describe("Incident type filter for search_incidents."),
  severity: z
    .enum(["low", "medium", "high"])
    .nullable()
    .describe("Severity filter for search_incidents."),
  status: z
    .enum(["active", "resolved"])
    .nullable()
    .describe("Status filter for search_incidents."),
  since_minutes: z
    .number()
    .nullable()
    .describe("Only incidents reported within this many minutes."),

  resource_type: z
    .enum(["ambulance", "fire", "police", "utility_crew", "waste_crew"])
    .nullable()
    .describe("Resource type filter for find_nearby_resources."),
  radius_km: z
    .number()
    .nullable()
    .describe("Search radius in km for find_nearby_resources. Default 5."),

  forecast_hours: z
    .number()
    .nullable()
    .describe("Hours ahead for get_weather. Default 6, maximum 12."),

  query: z
    .string()
    .nullable()
    .describe("Natural-language query for search_city_policies."),
  department: z
    .string()
    .nullable()
    .describe("Department name for get_department_status, or to scope a policy search."),
});

export type PlannedToolCall = z.infer<typeof PlannedToolCallSchema>;

export const PlanSchema = z.object({
  intent: z
    .string()
    .describe(
      "A short label for what the operator is asking for, e.g. 'status of active water incidents'."
    ),
  reasoning: z
    .string()
    .describe("Two sentences at most on how you will answer this."),
  tool_calls: z
    .array(PlannedToolCallSchema)
    .describe(
      "Tools to call now, in no particular order. Empty if the question needs no city data."
    ),
});

export type Plan = z.infer<typeof PlanSchema>;

export const CoverageSchema = z.object({
  sufficient: z
    .boolean()
    .describe("True if the observations already answer the operator's question."),
  reasoning: z.string().describe("One or two sentences justifying the decision."),
  follow_up_calls: z
    .array(PlannedToolCallSchema)
    .describe("Extra tool calls needed. Empty when sufficient is true."),
});

export type Coverage = z.infer<typeof CoverageSchema>;

/** Step 4: structured incident classification from free text. */
export const IncidentClassificationSchema = z.object({
  // Reasoning is declared first on purpose: structured output is generated in
  // field order, so putting the analysis before the labels lets the model think
  // before it commits rather than justifying a guess after the fact.
  reasoning: z
    .string()
    .describe(
      "Work through what the report actually describes, then why this type and severity follow."
    ),
  type: z.enum([
    "traffic_accident",
    "road_blockage",
    "water_issue",
    "power_outage",
    "complaint",
    "waste",
    "weather",
  ]),
  severity: z.enum(["low", "medium", "high"]),
  location: z
    .string()
    .describe(
      "The district it belongs to, or 'Unknown' if the text names no recognisable place."
    ),
  confidence: z.number().min(0).max(1).describe("Confidence in this classification."),
  suggested_department: z
    .enum(DEPARTMENT_NAMES)
    .describe(
      "Which city department owns this. Where a major accident involves injury, entrapment, fire, or a spill, Emergency Services owns it and Traffic Management only supports."
    ),
});

export type IncidentClassification = z.infer<typeof IncidentClassificationSchema>;

/** Step 4: priority ranking of active incidents. */
export const PriorityRankingSchema = z.object({
  ranking: z.array(
    z.object({
      incident_id: z.string(),
      rank: z.number().describe("1 is the highest priority."),
      priority_score: z
        .number()
        .min(0)
        .max(100)
        .describe(
          "Urgency on a 0-100 scale where 100 is the most urgent. Use the full range."
        ),
      severity_factor: z.string().describe("How intrinsic severity contributed."),
      cascade_factor: z
        .string()
        .describe("How knock-on effects on other incidents contributed."),
      response_impact: z
        .string()
        .describe("How this affects the city's ability to respond to anything else."),
      justification: z.string().describe("Two sentences at most."),
    })
  ),
  summary: z.string().describe("What the operator should do first, in one paragraph."),
});

export type PriorityRanking = z.infer<typeof PriorityRankingSchema>;

/** Step 4: cascading incident detection. */
export const CascadeAnalysisSchema = z.object({
  chains: z.array(
    z.object({
      chain_id: z.string().describe("A short slug naming the chain."),
      title: z.string(),
      location: z.string(),
      root_cause_incident_id: z.string(),
      incident_ids: z.array(z.string()).describe("All incidents in this chain, in causal order."),
      confidence: z.enum(["low", "medium", "high"]),
      narrative: z
        .string()
        .describe("How one incident plausibly led to the next. Three to five sentences."),
      operational_implication: z
        .string()
        .describe("What treating these as one event changes about the response."),
    })
  ),
  unlinked_incident_ids: z
    .array(z.string())
    .describe("Active incidents that do not belong to any chain."),
});

export type CascadeAnalysis = z.infer<typeof CascadeAnalysisSchema>;

/** Step 4: daily situation report. */
export const SituationReportSchema = z.object({
  headline: z.string().describe("One sentence an operations manager could read aloud."),
  active_summary: z.string(),
  resolved_summary: z.string(),
  response_time_commentary: z.string(),
  recurring_issues: z.array(
    z.object({
      issue: z.string(),
      evidence: z.string().describe("Which incidents support this pattern."),
      recommendation: z.string(),
    })
  ),
  watch_items: z.array(z.string()).describe("What could deteriorate in the next few hours."),
});

export type SituationReport = z.infer<typeof SituationReportSchema>;
