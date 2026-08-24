import Dashboard from "@/components/Dashboard";
import { CITY_NAME, getDistricts, getIncidents, getResources } from "@/lib/city";
import { cityPosture } from "@/lib/posture";
import { tracingStatus, FAST_MODEL, QUALITY_MODEL } from "@/lib/agent/model";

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
      tracing={tracingStatus()}
      models={{ fast: FAST_MODEL, quality: QUALITY_MODEL }}
      // Only ever a boolean crosses to the client — never the key itself.
      hasKey={!!process.env.OPENAI_API_KEY}
    />
  );
}
