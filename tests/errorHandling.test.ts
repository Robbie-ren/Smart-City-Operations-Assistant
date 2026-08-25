import { executeToolCall, summariseObservation } from "@/lib/agent/toolRegistry";
import { TOOL_SPECS } from "@/lib/agent/toolRegistry";
import type { PlannedToolCall } from "@/lib/agent/schemas";

const call = (over: Partial<PlannedToolCall> = {}): PlannedToolCall =>
  ({ tool: "search_incidents", reason: "test", ...over }) as PlannedToolCall;

// A failing tool must degrade the answer, never abort the graph. These pin that
// contract so a future change cannot quietly turn a tool error into a crash.

describe("tool failure containment", () => {
  it("catches a throwing tool and reports it as a failed observation", async () => {
    const spec = TOOL_SPECS.get_traffic_status;
    const original = spec.run;
    spec.run = () => {
      throw new Error("simulated upstream outage");
    };

    try {
      const obs = await executeToolCall(call({ tool: "get_traffic_status" }));

      expect(obs.ok).toBe(false);
      expect((obs.result as { error: string }).error).toContain("simulated upstream outage");
      // Still a well-formed observation, so synthesis can describe the gap.
      expect(obs.tool).toBe("get_traffic_status");
      expect(typeof obs.duration_ms).toBe("number");
    } finally {
      spec.run = original;
    }
  });

  it("catches a rejecting async tool the same way", async () => {
    const spec = TOOL_SPECS.search_city_policies;
    const original = spec.run;
    spec.run = async () => {
      throw new Error("embedding endpoint unreachable");
    };

    try {
      const obs = await executeToolCall(call({ tool: "search_city_policies", query: "x" }));
      expect(obs.ok).toBe(false);
      expect((obs.result as { error: string }).error).toContain("unreachable");
    } finally {
      spec.run = original;
    }
  });

  it("never throws out of executeToolCall, whatever the tool does", async () => {
    const spec = TOOL_SPECS.get_weather;
    const original = spec.run;
    // Throwing a non-Error is the case that usually escapes a naive catch.
    spec.run = () => {
      throw "a bare string, not an Error";
    };

    try {
      const obs = await executeToolCall(
        call({ tool: "get_weather", location: "Riverside" })
      );
      expect(obs.ok).toBe(false);
      // A bare string must still produce a readable message, not undefined.
      const message = (obs.result as { error: string }).error;
      expect(typeof message).toBe("string");
      expect(message).toContain("a bare string, not an Error");
    } finally {
      spec.run = original;
    }
  });

  it("renders a failed observation into prompt text without crashing", () => {
    const summary = summariseObservation({
      tool: "get_traffic_status",
      args: { location: "Riverside" },
      reason: "check congestion",
      ok: false,
      result: { error: "simulated upstream outage" },
      duration_ms: 3,
    });

    expect(summary).toContain("get_traffic_status");
    expect(summary).toContain("simulated upstream outage");
  });

  it("reports an unknown tool name instead of throwing", async () => {
    const obs = await executeToolCall(
      call({ tool: "not_a_real_tool" as PlannedToolCall["tool"] })
    );
    expect(obs.ok).toBe(false);
    expect((obs.result as { error: string }).error).toMatch(/unknown tool/i);
  });
});
