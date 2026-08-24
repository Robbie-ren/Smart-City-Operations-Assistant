import { NextResponse } from "next/server";
import {
  CITY_NAME,
  getDepartments,
  getDistricts,
  getIncidents,
  getResources,
  getSopDocuments,
  getTrafficSegments,
} from "@/lib/city";
import { situationStats } from "@/lib/agent/capabilities";

export const runtime = "nodejs";
// The seed data is relative to "now", so this must not be cached.
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    city: CITY_NAME,
    districts: getDistricts(),
    incidents: getIncidents(),
    resources: getResources(),
    departments: getDepartments(),
    traffic: getTrafficSegments(),
    sops: getSopDocuments(),
    stats: situationStats(),
  });
}
