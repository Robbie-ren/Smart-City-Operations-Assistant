import {
  MAX_TOOL_ROUNDS,
  afterAssess,
  afterPlan,
  afterTools,
} from "@/lib/agent/routing";
import {
  TOOL_SPECS,
  executeToolCall,
  summariseObservation,
  toolCatalogue,
} from "@/lib/agent/toolRegistry";
import { TOOL_NAMES, type PlannedToolCall } from "@/lib/agent/schemas";

const call = (over: Partial<PlannedToolCall> = {}): PlannedToolCall =>
  ({ tool: "search_incidents", reason: "test", ...over }) as PlannedToolCall;

describe("graph routing", () => {
  it("goes straight to synthesis when the planner asks for no tools", () => {
    expect(afterPlan({ pendingCalls: [], rounds: 0 })).toBe("synthesize_answer");
  });

  it("goes to tool execution when tools are planned", () => {
    expect(afterPlan({ pendingCalls: [call()], rounds: 0 })).toBe("execute_tools");
  });

  it("reflects after the first tool round", () => {
    expect(afterTools({ pendingCalls: [], rounds: 1 })).toBe("assess_coverage");
  });

  it("stops reflecting once the round cap is reached", () => {
    expect(afterTools({ pendingCalls: [], rounds: MAX_TOOL_ROUNDS })).toBe(
      "synthesize_answer"
    );
    // Even past the cap, which is what guarantees the loop terminates.
    expect(afterTools({ pendingCalls: [], rounds: MAX_TOOL_ROUNDS + 3 })).toBe(
      "synthesize_answer"
    );
  });

  it("loops back to tools only when the coverage check asked for follow-ups", () => {
    expect(afterAssess({ pendingCalls: [call()], rounds: 1 })).toBe("execute_tools");
    expect(afterAssess({ pendingCalls: [], rounds: 1 })).toBe("synthesize_answer");
  });

  it("caps tool rounds at 2, keeping the chain within 2-3 hops", () => {
    expect(MAX_TOOL_ROUNDS).toBe(2);
  });
});

describe("tool registry", () => {
  it("has a spec for every declared tool name", () => {
    for (const name of TOOL_NAMES) {
      expect(TOOL_SPECS[name]).toBeDefined();
      expect(TOOL_SPECS[name].name).toBe(name);
    }
  });

  it("lists every tool in the planner catalogue", () => {
    const catalogue = toolCatalogue();
    for (const name of TOOL_NAMES) {
      expect(catalogue).toContain(name);
    }
  });

  it("maps flat planner arguments onto search_incidents", async () => {
    const obs = await executeToolCall(
      call({
        tool: "search_incidents",
        location: "Riverside",
        incident_type: "water_issue",
        status: "active",
      })
    );

    expect(obs.ok).toBe(true);
    expect(obs.args).toEqual({
      location: "Riverside",
      type: "water_issue",
      status: "active",
    });

    const result = obs.result as { incidents: Array<{ location: string }> };
    expect(result.incidents.length).toBeGreaterThan(0);
    expect(result.incidents.every((i) => i.location === "Riverside")).toBe(true);
  });

  it("omits arguments the planner did not supply", async () => {
    const obs = await executeToolCall(call({ tool: "get_traffic_status" }));
    expect(obs.args).toEqual({});
    expect(obs.ok).toBe(true);
  });

  it("routes resource and weather arguments to the right tools", async () => {
    const resources = await executeToolCall(
      call({
        tool: "find_nearby_resources",
        location: "Harbor Point",
        resource_type: "fire",
        radius_km: 8,
      })
    );
    expect(resources.args).toEqual({
      location: "Harbor Point",
      resource_type: "fire",
      radius_km: 8,
    });

    const weather = await executeToolCall(
      call({ tool: "get_weather", location: "Harbor Point", forecast_hours: 3 })
    );
    const weatherResult = weather.result as { forecast: unknown[] };
    expect(weatherResult.forecast).toHaveLength(3);
  });

  it("reports tool-level errors as ok results rather than throwing", async () => {
    const obs = await executeToolCall(
      call({ tool: "get_department_status", department: "Ministry of Magic" })
    );
    // The call itself succeeded; the tool reported that it could not match.
    expect(obs.ok).toBe(true);
    expect((obs.result as { matched: boolean }).matched).toBe(false);
  });

  it("truncates oversized tool output before it reaches a prompt", () => {
    const summary = summariseObservation({
      tool: "search_incidents",
      args: {},
      reason: "test",
      ok: true,
      result: { blob: "x".repeat(10_000) },
      duration_ms: 1,
    });
    expect(summary).toContain("[truncated]");
    expect(summary.length).toBeLessThan(4300);
  });
});
