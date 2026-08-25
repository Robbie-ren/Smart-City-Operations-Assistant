import Dashboard from "@/components/Dashboard";
import { CITY_NAME, getDistricts, getIncidents, getResources } from "@/lib/city";
import { cityPosture } from "@/lib/posture";
import { tracingStatus, FAST_MODEL, QUALITY_MODEL } from "@/lib/agent/model";
import { assessRisk } from "@/lib/agent/risk";

// The seed data is relative to the current time, so render fresh on each load.
export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <Dashboard
      city={CITY_NAME}
      districts={getDistricts()}
      incidents={getIncidents()}
      resources={getResources()}
      posture={cityPosture()}
      // Rule-based and cheap, so it is computed on the server for every render
      // rather than costing a model call the operator has to wait for.
      risk={assessRisk()}
      tracing={tracingStatus()}
      models={{ fast: FAST_MODEL, quality: QUALITY_MODEL }}
      // Only ever a boolean crosses to the client — never the key itself.
      hasKey={!!process.env.OPENAI_API_KEY}
    />
  );
}
