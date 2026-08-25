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

/**
 * Multimodal: what a vision model reads off an uploaded photo.
 *
 * This is deliberately NOT the same shape as IncidentClassification. It is the
 * evidence, not the verdict: the photo can show water across a road, but only
 * the classifier knows the district list and which department owns what. Keeping
 * them separate is what lets the image feed the existing text classifier instead
 * of replacing it.
 */
export const ImageAssessmentSchema = z.object({
  // Description before labels, for the same reason as the classifier's
  // reasoning field: make the model look before it commits.
  visible: z
    .string()
    .describe(
      "What is literally visible in the image, in two or three sentences. Describe only what you can actually see."
    ),
  identifiable: z
    .boolean()
    .describe(
      "True only if the image plainly shows a city incident of one of the listed types. False for an unclear, unrelated, or ambiguous image."
    ),
  unclear_reason: z
    .string()
    .nullable()
    .describe(
      "When identifiable is false, one sentence on why — too dark, too close, nothing of operational interest, and so on. Null when identifiable is true."
    ),
  type: z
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
    .describe("The incident type the image shows. Null when identifiable is false."),
  severity: z
    .enum(["low", "medium", "high"])
    .nullable()
    .describe(
      "Apparent severity judged from the image alone. Null when identifiable is false."
    ),
  location_hint: z
    .string()
    .nullable()
    .describe(
      "A place name you can actually READ in the image — a street sign, a shopfront, a bus stop. Null if no name is legible. Never infer a place from scenery."
    ),
  safety_concerns: z
    .array(z.string())
    .describe(
      "Hazards visible to anyone approaching: live cables, deep water, fuel, unstable structures, people at risk. Empty if none are visible."
    ),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe("Confidence in the type assessment, from the image alone."),
});

export type ImageAssessment = z.infer<typeof ImageAssessmentSchema>;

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

/**
 * Predictive risk forecasting: the model's phrasing of what the rules found.
 *
 * `location` is a plain string rather than an enum because the model is told to
 * copy the flagged districts back verbatim; a check in the UI would be cheaper
 * than an enum here, and the prompt already forbids introducing a district that
 * was not flagged.
 */
export const RiskForecastSchema = z.object({
  summary: z
    .string()
    .describe(
      "One or two sentences an operator could read aloud at a shift handover, naming the districts at risk and of what."
    ),
  areas: z.array(
    z.object({
      location: z.string().describe("The district, copied exactly from the flagged list."),
      level: z.enum(["elevated", "high"]),
      expects: z
        .string()
        .describe("What could develop here, in plain words: surface water flooding, lines down, debris on the carriageway."),
      why: z
        .string()
        .describe(
          "The rule in plain English: the weather figure and the district's own history, both quoted from the input."
        ),
      watch_for: z
        .string()
        .describe("The first sign an operator would actually see if this starts happening."),
      recommended_action: z
        .string()
        .describe("One sentence. Something an operations desk can do before it happens."),
    })
  ),
  caveat: z
    .string()
    .describe(
      "State that this is a rule-based heuristic over simulated data, not a statistical forecast."
    ),
});

export type RiskForecast = z.infer<typeof RiskForecastSchema>;

/** Cross-department coordination plan for a multi-department incident. */
export const CoordinationPlanSchema = z.object({
  incident_id: z.string(),
  lead_department: z
    .enum(DEPARTMENT_NAMES)
    .describe("The department holding command for this incident."),
  summary: z
    .string()
    .describe("One sentence on what the combined response is trying to achieve."),
  steps: z
    .array(
      z.object({
        order: z.number().describe("1 is done first."),
        department: z
          .enum(DEPARTMENT_NAMES)
          .describe("Exactly one department, from those given."),
        action: z
          .string()
          .describe("A single imperative sentence. Not a paragraph."),
        depends_on: z
          .string()
          .nullable()
          .describe(
            "The department or step this cannot start until, or null if it can start now."
          ),
      })
    )
    .describe("Ordered by what has to happen first. Life safety, then service, then clear-up."),
  constraints: z
    .array(z.string())
    .describe(
      "Real limits visible in the load data, such as a department with no spare units. Empty if none."
    ),
});

export type CoordinationPlan = z.infer<typeof CoordinationPlanSchema>;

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
