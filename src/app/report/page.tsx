import Link from "next/link";
import type { Metadata } from "next";
import CitizenReportForm from "@/components/CitizenReportForm";
import { CITY_NAME, getDistricts } from "@/lib/city";

export const metadata: Metadata = {
  title: "Report a problem — Meridian City",
  description:
    "Report a street, water, power or waste problem to Meridian City. No account needed.",
};

// Nothing here is cached: the districts list is static, but the page shares a
// layout with the dashboard and should behave the same way.
export const dynamic = "force-dynamic";

/**
 * The public complaint intake page.
 *
 * Deliberately a different register from the operator dashboard: no incident
 * ids, no severity language, no agent internals. A member of the public
 * describes a problem in their own words; everything else — the classification,
 * the district, the duplicate check, the department — happens behind this form
 * and is summarised back in plain language.
 */
export default function ReportPage() {
  const districts = getDistricts();

  return (
    <div className="citizen-shell">
      <header className="citizen-head">
        <Link href="/" className="back-link">
          ← Back to Dashboard
        </Link>

        <h1>Report a problem</h1>
        <p className="citizen-sub">
          Tell {CITY_NAME} about a problem in your street — flooding, a blocked road,
          a power cut, fly-tipping or anything else that needs attention. No account
          is needed and nothing here asks for a password.
        </p>
      </header>

      <CitizenReportForm disabled={!process.env.OPENAI_API_KEY} />

      <section className="citizen-aside">
        <h2>What happens to your report</h2>
        <ol>
          <li>
            Your description, and your photo if you attach one, are read and sorted
            into a category — water, power, roads, waste and so on.
          </li>
          <li>
            We check whether the problem you are describing has already been reported
            in the same area. If it has, your report is added to that one instead of
            starting a duplicate.
          </li>
          <li>
            It is passed to the department that handles that kind of problem and
            appears on the operations desk straight away.
          </li>
        </ol>

        <p className="field-hint">
          Areas covered: {districts.map((d) => d.name).join(", ")}. If you are
          reporting something outside these, mention the street name in your
          description.
        </p>

        <p className="citizen-emergency">
          This form is not for emergencies. If someone is hurt or in danger, call the
          emergency services.
        </p>

        <p className="field-hint">
          This is a demonstration built on simulated city data. Reports submitted here
          are not seen by any real municipal service.
        </p>
      </section>
    </div>
  );
}
