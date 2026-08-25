/**
 * Tests for email notifications.
 *
 * The behaviour under test is mostly *negative*: what happens when email is not
 * configured, when Resend returns an error, when the network fails, and when
 * the call hangs. Email is a side effect of filing an incident, so the thing
 * worth proving is that none of those can break incident creation.
 */
import { emailConfig, sendEmail } from "@/lib/email/client";
import { highSeverityAlert, situationReportEmail } from "@/lib/email/templates";
import { notifyHighSeverity } from "@/lib/email/notify";
import { addReportedIncident, resetReportedIncidents } from "@/lib/incidentStore";
import { getIncidents } from "@/lib/city";
import type { Incident } from "@/lib/types";
import type { SituationReport } from "@/lib/agent/schemas";
import type { SitrepStats } from "@/lib/agent/capabilities";

const ORIGINAL_ENV = { ...process.env };
const realFetch = global.fetch;

function configure() {
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.EMAIL_NOTIFY_TO = "ops@example.com";
  process.env.EMAIL_FROM = "Meridian City Ops <onboarding@resend.dev>";
}

function unconfigure() {
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_NOTIFY_TO;
}

const incident = (over: Partial<Incident> = {}): Incident => ({
  id: "INC-2001",
  type: "road_blockage",
  severity: "high",
  location: "Anna Nagar",
  status: "active",
  description: "Fallen tree blocking both lanes on the arterial.",
  cluster: null,
  minutes_ago: 0,
  timestamp: "2026-08-25T12:00:00.000Z",
  resolved_at: null,
  response_minutes: null,
  ...over,
});

afterEach(() => {
  global.fetch = realFetch;
  process.env = { ...ORIGINAL_ENV };
  jest.restoreAllMocks();
});

describe("configuration", () => {
  it("reports precisely which variables are missing", () => {
    unconfigure();
    const config = emailConfig();
    expect(config.configured).toBe(false);
    expect(config.missing).toEqual(["RESEND_API_KEY", "EMAIL_NOTIFY_TO"]);
  });

  it("is configured once both variables are present", () => {
    configure();
    expect(emailConfig().configured).toBe(true);
    expect(emailConfig().to).toBe("ops@example.com");
  });

  it("falls back to Resend's shared sender when EMAIL_FROM is unset", () => {
    configure();
    delete process.env.EMAIL_FROM;
    expect(emailConfig().from).toContain("onboarding@resend.dev");
  });
});

describe("sendEmail", () => {
  it("skips without calling the API when nothing is configured", async () => {
    unconfigure();
    const spy = jest.fn();
    global.fetch = spy as unknown as typeof fetch;

    const outcome = await sendEmail({ subject: "s", text: "t" });

    expect(outcome).toEqual({
      ok: false,
      skipped: true,
      reason: "email not configured (missing RESEND_API_KEY, EMAIL_NOTIFY_TO)",
    });
    // The important part: no network call at all when unconfigured.
    expect(spy).not.toHaveBeenCalled();
  });

  it("posts the expected request to Resend", async () => {
    configure();
    let captured: { url: string; init: RequestInit } | null = null;

    global.fetch = (async (url: string, init: RequestInit) => {
      captured = { url, init };
      return new Response(JSON.stringify({ id: "abc-123" }), { status: 200 });
    }) as unknown as typeof fetch;

    const outcome = await sendEmail({ subject: "Subject", text: "Body", html: "<p>Body</p>" });

    expect(outcome).toEqual({ ok: true, id: "abc-123" });

    const call = captured as unknown as { url: string; init: RequestInit };
    expect(call.url).toBe("https://api.resend.com/emails");
    expect(call.init.method).toBe("POST");
    expect(
      (call.init.headers as Record<string, string>).Authorization
    ).toBe("Bearer re_test_key");

    const body = JSON.parse(call.init.body as string);
    expect(body.to).toEqual(["ops@example.com"]);
    expect(body.subject).toBe("Subject");
    expect(body.text).toBe("Body");
    expect(body.html).toBe("<p>Body</p>");
  });

  it("omits html when there is none, rather than sending an empty string", async () => {
    configure();
    let body: Record<string, unknown> = {};
    global.fetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ id: "x" }), { status: 200 });
    }) as unknown as typeof fetch;

    await sendEmail({ subject: "s", text: "t" });
    expect(body).not.toHaveProperty("html");
  });

  it("returns Resend's own message on a 4xx instead of throwing", async () => {
    configure();
    global.fetch = (async () =>
      new Response(
        JSON.stringify({ message: "You can only send testing emails to your own address" }),
        { status: 403 }
      )) as unknown as typeof fetch;

    const outcome = await sendEmail({ subject: "s", text: "t" });

    expect(outcome.ok).toBe(false);
    expect(outcome).toMatchObject({
      status: 403,
      error: "You can only send testing emails to your own address",
    });
  });

  it("survives a non-JSON error body, such as a gateway HTML page", async () => {
    configure();
    global.fetch = (async () =>
      new Response("<html>502 Bad Gateway</html>", { status: 502 })) as unknown as typeof fetch;

    const outcome = await sendEmail({ subject: "s", text: "t" });
    expect(outcome.ok).toBe(false);
    expect(outcome).toMatchObject({ status: 502 });
  });

  it("returns an error rather than throwing when the network fails", async () => {
    configure();
    global.fetch = (async () => {
      throw new Error("getaddrinfo ENOTFOUND api.resend.com");
    }) as unknown as typeof fetch;

    const outcome = await sendEmail({ subject: "s", text: "t" });
    expect(outcome.ok).toBe(false);
    expect(outcome).toMatchObject({ error: "getaddrinfo ENOTFOUND api.resend.com" });
  });
});

describe("notifyHighSeverity", () => {
  it("sends nothing for medium or low severity", () => {
    configure();
    const spy = jest.fn();
    global.fetch = spy as unknown as typeof fetch;

    notifyHighSeverity(incident({ severity: "medium" }));
    notifyHighSeverity(incident({ severity: "low" }));

    expect(spy).not.toHaveBeenCalled();
  });

  it("fires for high severity and returns immediately", async () => {
    configure();
    let called = false;
    global.fetch = (async () => {
      called = true;
      return new Response(JSON.stringify({ id: "id" }), { status: 200 });
    }) as unknown as typeof fetch;

    // Returns void, synchronously — the caller never awaits the mail path.
    expect(notifyHighSeverity(incident())).toBeUndefined();

    await new Promise((resolve) => setImmediate(resolve));
    expect(called).toBe(true);
  });

  it("does not throw or reject when the send fails", async () => {
    configure();
    jest.spyOn(console, "error").mockImplementation(() => {});
    global.fetch = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;

    expect(() => notifyHighSeverity(incident())).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
  });
});

describe("incident creation is never blocked by email", () => {
  beforeEach(() => resetReportedIncidents());
  afterAll(() => resetReportedIncidents());

  it("files the incident even when the email API is completely broken", async () => {
    configure();
    jest.spyOn(console, "error").mockImplementation(() => {});
    global.fetch = (async () => {
      throw new Error("mail server on fire");
    }) as unknown as typeof fetch;

    const filed = addReportedIncident({
      type: "power_outage",
      severity: "high",
      location: "Ward 7",
      description: "Substation TP-2 down.",
    });

    // The incident exists and is complete regardless of what email did.
    expect(filed.id).toBe("INC-2001");
    expect(getIncidents().some((i) => i.id === filed.id)).toBe(true);

    await new Promise((resolve) => setImmediate(resolve));
  });

  it("files the incident when email is not configured at all", () => {
    unconfigure();
    const filed = addReportedIncident({
      type: "water_issue",
      severity: "high",
      location: "Riverside",
      description: "Main burst.",
    });

    expect(getIncidents().some((i) => i.id === filed.id)).toBe(true);
  });
});

describe("templates", () => {
  it("puts severity, type and location in the alert subject line", () => {
    const message = highSeverityAlert(incident());
    expect(message.subject).toBe("[High Severity Alert] Road Blockage in Anna Nagar");
  });

  it("carries the key facts in the plain-text body", () => {
    const message = highSeverityAlert(
      incident({ source: "citizen_report", department: "Public Works" })
    );

    expect(message.text).toContain("INC-2001");
    expect(message.text).toContain("Road Blockage");
    expect(message.text).toContain("high");
    expect(message.text).toContain("Anna Nagar");
    expect(message.text).toContain("citizen report");
    expect(message.text).toContain("Public Works");
    // The timestamp, in a form a person can read without parsing ISO.
    expect(message.text).toContain("2026");
  });

  it("escapes description text going into the HTML body", () => {
    const message = highSeverityAlert(
      incident({ description: 'Tree down <script>alert("x")</script>' })
    );
    expect(message.html).not.toContain("<script>");
    expect(message.html).toContain("&lt;script&gt;");
  });

  it("summarises the situation report with counts in the subject", () => {
    const report: SituationReport = {
      headline: "22 active incidents across five districts.",
      active_summary: "Riverside dominates.",
      resolved_summary: "Seventeen closed.",
      response_time_commentary: "Simulated response times.",
      recurring_issues: [
        { issue: "Repeat flooding", evidence: "INC-1001", recommendation: "Inspect the main" },
      ],
      watch_items: ["Rain band moving inland"],
    };
    const stats = {
      total: 39,
      active: 22,
      resolved: 17,
      by_severity: { high: 9, medium: 12, low: 3 },
      by_type: {},
      by_location: {},
      response_minutes: {
        count: 0,
        mean: 0,
        median: 0,
        fastest: 0,
        slowest: 0,
        by_severity: {},
      },
      repeat_location_type: [],
    } as unknown as SitrepStats;

    const message = situationReportEmail(report, stats);

    expect(message.subject).toBe(
      "[Daily Situation Report] 22 active, 17 resolved — Meridian City"
    );
    expect(message.text).toContain("22 active incidents across five districts.");
    expect(message.text).toContain("Repeat flooding");
    expect(message.text).toContain("Rain band moving inland");
    expect(message.html).toContain("Daily Situation Report");
  });
});
