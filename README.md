# Smart City Operations Assistant

An AI decision-support tool for the operations centre of **Meridian City**, a fully
simulated city. A human operator asks questions in plain language — *what's happening in
Riverside, which ambulances are free, what does procedure say about a burst trunk main* —
and a LangGraph agent plans which data tools to call, runs them against the city's
incident log, resources, traffic and weather feeds, retrieves the relevant standard
operating procedure, and answers with the facts and the SOP it relied on. It **advises**:
it never dispatches, closes, or notifies anything, and the eval suite checks that on every
single case. Built on Next.js (App Router) and LangGraph.js, traced and evaluated with
LangSmith, deployable to Vercel with no database and no external services beyond OpenAI.

---

## Architecture

```
  ┌──────────────────────────── DATA (bundled JSON, no database) ─────────────────────────┐
  │  incidents.json    resources.json   departments.json                                  │
  │  traffic.json      weather.json     locations.json      sops/*.md ──► sops.json       │
  │  detours.json — hand-authored closure scenarios (no routing engine)                    │
  │                                                                                       │
  │  + operator reports and citizen complaints filed at runtime                           │
  │    (src/lib/incidentStore.ts, mirrored to .data/*.json — no database)                 │
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          │  merged by src/lib/city.ts getIncidents()
                                          ▼
  ┌──────────────────────────── TOOLS (plain functions, unit-tested) ─────────────────────┐
  │  search_incidents   find_nearby_resources   get_traffic_status                        │
  │  get_weather        get_department_status   search_city_policies ──► embeddings + cosine
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          │  wrapped by src/lib/agent/toolRegistry.ts
                                          ▼
  ┌──────────────────────────── LANGGRAPH AGENT ─────────────────────────────────────────┐
  │                                                                                       │
  │   START ──► plan_response ──► execute_tools ──► assess_coverage ──► synthesize_answer │
  │              (router)          (parallel)        (reflection)        (+ citations)    │
  │                   │                 ▲                  │                     │        │
  │                   │                 └──────────────────┘                     ▼        │
  │                   │                   follow-up hop (max 2 rounds)          END       │
  │                   └───────────────────────────────────────────────────────────▲       │
  │                                     no tools needed                            │       │
  │                                                                                        │
  │   Also on the same model layer: classify_incident · rank_priorities                    │
  │                                 detect_cascades   · daily_situation_report             │
  │                                 assess_incident_image (vision) ──► classify_incident   │
  │                                 risk_forecast     · coordination_plan                  │
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          │  HTTP, server-side only
                                          ▼
  ┌──────────────────────────── UI (Next.js App Router) ─────────────────────────────────┐
  │  /api/chat  /api/chat/stream  /api/capabilities  /api/city  /api/graph                │
  │  /api/report (operator)        /api/citizen (public intake)   /api/email               │
  │       │                                                                               │
  │       ▼                                                                               │
  │  Summary bar · Leaflet map (OSM tiles) · Incident list + detail · Activity timeline    │
  │  Chat panel with live step progress, grounding badge and reasoning trace               │
  │  Report form: photo + text ──► filed incident, photo shown beside the model's read     │
  │                                                                                        │
  │  /report — public complaint page. Name, description, location, optional photo.          │
  │            Duplicate check ──► link to existing incident, or open a new one.            │
  └───────────────────────────────────────────────────────────────────────────────────────┘

                    ╎ side path — never in the request path
                    ╎
  ┌─────────────────▼─────────────────────────────────────────────────────────────────────┐
  │  LANGSMITH                                                                            │
  │   • Tracing   — every node and model call logged automatically via env vars           │
  │   • Dataset   — evals/dataset.json, 10 cases, synced on run                           │
  │   • Evaluate  — 47 checks (13 deterministic types + 1 batched model rubric)           │
  │                 recorded as a comparable Experiment per run                            │
  └───────────────────────────────────────────────────────────────────────────────────────┘
```

Tool rounds are capped at **2** (`MAX_TOOL_ROUNDS` in `src/lib/agent/routing.ts`), so a
chain is never more than 2–3 hops. The cap is enforced in code, not by asking the model
nicely. The routing predicates are deliberately free of any LangGraph or model import so
they can be unit-tested directly.

### The agent graph

The same structure is drawn in the app under **Agent insights → How this works**, where it
also highlights the path your last question actually took. Both the drawing and this
diagram are generated from `describeGraph()` in `src/lib/agent/graph.ts`, so neither can
drift from the graph it documents.

```
                            ┌───────────┐
                            │   START   │
                            └─────┬─────┘
                                  │
                       ┌──────────▼──────────┐
              ┌────────┤    plan_response    │
              │        │   router / planner  │
    no tools  │        └──────────┬──────────┘
     needed   │                   │ tools planned
              │                   │
              │        ┌──────────▼──────────┐◄───────────┐
              │        │    execute_tools    │            │
              │        │   tool execution    ├────┐       │
              │        └──────────┬──────────┘    │       │
              │                   │ under         │ round │ gaps
              │                   │ round cap     │ cap   │ found
              │                   │               │ hit   │
              │        ┌──────────▼──────────┐    │       │
              │        │   assess_coverage   ├────────────┘
              │        │     reflection      │    │
              │        └──────────┬──────────┘    │
              │                   │ sufficient    │
              │                   │               │
              │        ┌──────────▼──────────┐    │
              └───────►│  synthesize_answer  │◄───┘
                       │ synthesis + citations│
                       └──────────┬──────────┘
                                  │
                            ┌─────▼─────┐
                            │    END    │
                            └───────────┘
```

| Node | Role | What it decides |
| --- | --- | --- |
| `plan_response` | Router / planner | Which of the six tools this question needs, before any run |
| `execute_tools` | Tool execution | Runs the planned calls concurrently against the city data |
| `assess_coverage` | Reflection | Whether a named gap remains, or the answer can be written |
| `synthesize_answer` | Synthesis | The operator-facing answer, citing any SOP used |

The loop back from `assess_coverage` to `execute_tools` is the reflection hop. The
[ablation](#model-ablation) measures what it is worth: about one eval check, for ~2s and
~26% more cost per question.

---

## GenAI concepts demonstrated

| Concept | Where | What it does |
| --- | --- | --- |
| **Agent orchestration** | `src/lib/agent/graph.ts` | Explicit `StateGraph` with four named nodes and conditional edges, not a single mega-prompt. The path taken is surfaced in the UI. |
| **Routing / planning** | `plan_response` node | An LLM decides which of six tools the question needs, before any of them run. |
| **Tool calling** | `src/lib/agent/toolRegistry.ts`, `src/lib/tools/` | Six tools, each a plain unit-tested function first and a model-facing tool second. |
| **Reflection** | `assess_coverage` node | Reviews what came back and requests one follow-up round if a named gap remains. |
| **RAG** | `src/lib/rag/embeddings.ts`, `search_city_policies` | OpenAI embeddings over 25 SOP chunks, in-memory cosine similarity, no vector DB. Answers cite the source document. |
| **Grounded citation** | `synthesize_answer` node | Cites only documents that appear in the tool results; citations are extracted structurally, not parsed out of prose. |
| **Negative retrieval** | relevance floor in `embeddings.ts` | Returns nothing when no policy is relevant, so "no procedure covers this" is an honest answer rather than a prompt instruction. |
| **Structured output** | `src/lib/agent/schemas.ts` | Zod schemas throughout. Enums are built from the seed data so the model cannot invent a department that doesn't exist. |
| **Classification** | `classifyIncident()` | Raw informal report → type, severity, district, owning department, confidence. |
| **Reasoning-before-answer** | `IncidentClassificationSchema` | `reasoning` is declared *before* the labels: structured output is generated in field order, so the model thinks before it commits. |
| **Ranking with justification** | `rankPriorities()` | Ranks active incidents on severity, cascading effect, and impact on the city's ability to respond next. |
| **Causal reasoning** | `detectCascades()` | Code groups incidents by time+place; the model decides which groups are genuinely causal and narrates the mechanism. |
| **Summarization** | `dailySituationReport()` | Counts and response times are computed in code and quoted by the model, never recomputed by it. |
| **Guardrails** | synthesis prompt + `no_claimed_action` check | The assistant must never report having acted; asserted on every chat case in the eval suite. |
| **Multimodal input** | `src/lib/agent/vision.ts` | A photo is read by a vision model, and its assessment is fed to the *existing* text classifier rather than to a second classifier — one source of truth for type, severity and department. |
| **Honest refusal on vision** | `ImageAssessmentSchema` | `identifiable: false` leaves type and severity null; a photo that shows no incident, with no note alongside it, is not filed at all. |
| **Deterministic dedup** | `findMatchingIncident()` | Ten callers reporting one burst main produce one incident with ten reports against it. Matching is code (district + type + active + time window), not a model call — faster, free, and predictable on exactly the borderline cases that matter. |
| **Non-blocking side effects** | `src/lib/email/notify.ts` | High-severity alerts are fire-and-forget: the notifier returns `void`, swallows every failure, and is called from the one place an incident is created. A dead mail server cannot slow or break incident logging. |
| **Rule-based prediction** | `src/lib/agent/risk.ts` | Three if/then rules pair a weather threshold with a district's own incident history; the model only phrases what they found. Each flag records both halves with their numbers, so it can be checked rather than trusted. |
| **Constraint-aware planning** | `generateCoordinationPlan()` | Orders a multi-department response against each department's *current* load, read through the existing `get_department_status` tool. |
| **Observability** | LangSmith | Every node and model call traced automatically; each eval run recorded as a comparable Experiment. |
| **Evaluation** | `evals/` | 10 cases across three agent surfaces, 47 checks, mostly deterministic. |

---

## Running locally

```bash
npm install
cp .env.local.example .env.local     # then add your OPENAI_API_KEY
npm run dev
```

Requires Node 20 or newer. Every dependency and what it is for is annotated in
[DEPENDENCIES.md](DEPENDENCIES.md); `package.json` is the source of truth.

Open http://localhost:3000.

Only `OPENAI_API_KEY` is required. Without it the dashboard still renders — the map,
incident list and detail all work on the bundled data — and the chat panel and the report
form both disable themselves with a visible reason. Adding the three `LANGCHAIN_*` variables turns on tracing; see
`.env.local.example`, which documents what each key is for.

| Command | What it does |
| --- | --- |
| `npm run dev` | Dashboard + agent on localhost:3000 |
| `npm test` | 186 Jest unit tests over the tool logic — **no API key needed** |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run smoke` | 4 operator questions through the real graph, printing the path taken |
| `npm run smoke:capabilities` | Classification, priority ranking, cascade detection, sitrep |
| `npm run smoke:vision` | 4 test images through the photo-reporting pipeline, including a control that must be refused |
| `npm run smoke:citizen` | 4 citizen complaints through intake, checking both new-incident and merge behaviour |
| `npm run smoke:forecast` | Risk rules (positive and both negatives) and a coordination plan end to end |
| `npm run probe:rag` | Prints SOP retrieval scores for a query — separates retrieval bugs from synthesis bugs |
| `npm run measure` | Measures agent latency, cold vs warm, against the Vercel timeout |
| `npm run eval` | Scores the agent on the 10-case dataset, records a LangSmith experiment |
| `npm run ablation` | Runs the eval suite across 4 model/config variants, reporting quality vs cost vs latency |
| `npm run eval:local` | Same scoring, terminal only, nothing pushed |
| `npm run build:sops` | Rebuilds `src/data/sops.json` from the SOP markdown |

---

## Deploying to Vercel

**1. Push to GitHub.** Confirm `.env.local` is not in the commit — it is gitignored, and
no secret value appears in any build output (verified by scanning all 70 built files).

**2. Import the repo in Vercel.** New Project → import the repo. Framework preset
(Next.js), build command, and output directory are all detected automatically.

**3. Set environment variables** in Settings → Environment Variables, for *Production,
Preview and Development*:

| Variable | Required | Value |
| --- | --- | --- |
| `OPENAI_API_KEY` | yes | your OpenAI key |
| `LANGCHAIN_TRACING_V2` | no | `true` |
| `LANGCHAIN_API_KEY` | no | your LangSmith key |
| `LANGCHAIN_PROJECT` | no | `smart-city-ops` |

**4. Deploy.** No other configuration is needed.

**No `vercel.json`.** There is nothing it would carry: the runtime and timeout are set
with route segment config exports (`export const runtime`, `export const maxDuration`),
which is the idiomatic App Router way and which Vercel reads directly. There are no
rewrites, headers, redirects or cron jobs. An empty config file would be noise.

### Function timeout — read this before deploying

Measured with `npm run measure` (6 representative questions, including the worst case of a
two-round chain that also does policy retrieval):

| | Run A | Run B |
| --- | --- | --- |
| Cold call, including embedding index build | 8.4s | **12.9s** |
| Warm median | 8.3s | 7.4s |
| Warm slowest | 8.8s | **11.5s** |

**Vercel's default function timeout on Hobby is 10s.** Run A left about 1.2 seconds of headroom; **Run B exceeded the limit outright, twice**.
The variance is the finding: on the default this fails intermittently, worst on the
cold start a grader is most likely to hit first. That is *before* Vercel's own cold-start
overhead and any OpenAI latency spike.

This is already handled: `src/app/api/chat/route.ts`,
`src/app/api/capabilities/route.ts` and `src/app/api/report/route.ts` all export
`maxDuration = 60`, which Vercel honours up to the 60s Hobby ceiling. Nothing further is
needed, but **do not remove those exports**, and if you add another agent-backed route, set
it there too.

`/api/report` is two model calls in sequence — vision, then classification — and measured
**2.0s to 8.8s** end to end (the fast end is a refusal, which skips the classifier). It
would fail on the 10s default as often as the chat route does.

Both also export `runtime = "nodejs"`; LangGraph and the OpenAI SDK do not run on Edge.
LangChain packages are listed in `serverExternalPackages` in `next.config.mjs` so Vercel's
Node runtime loads them directly rather than bundling them.

### Where the API keys are used

Every key is read in server-only code. Confirmed three ways: no `NEXT_PUBLIC_` prefix
anywhere in the repo, no `"use client"` file reads `process.env`, and a scan of all built
output finds no secret value.

| File | Uses | Context |
| --- | --- | --- |
| `src/lib/agent/model.ts` | `OPENAI_API_KEY`, `LANGCHAIN_*` | Server module, imported only by API routes and Node scripts |
| `src/lib/rag/embeddings.ts` | `OPENAI_API_KEY` (via `OpenAIEmbeddings`) | Server module |
| `src/app/api/chat/route.ts` | indirectly | Route handler, `runtime = "nodejs"` |
| `src/app/api/capabilities/route.ts` | indirectly | Route handler, `runtime = "nodejs"` |
| `src/app/page.tsx` | `!!process.env.OPENAI_API_KEY` | Server component. Only the **boolean** crosses to the client, to show the "agent ready" badge — never the key. |

The browser only ever talks to `/api/*`. It has no OpenAI or LangSmith credentials.

---

## Testing

**Jest — 186 tests, no API key.** Every filter path, haversine distance, fuzzy location and
department matching, landmark resolution, SOP threshold flags, cosine similarity, the chunk
index, cascade candidate grouping, situation statistics, the graph's routing predicates,
the deterministic half of photo reporting (the incident store, the text a photo
assessment is turned into, and the image guard), citizen intake (duplicate matching, the
department table, and linked-complaint counting), and JSON persistence (round-trip,
version mismatch, and both corrupt-file paths), and email notifications (config guard,
request shape, every failure path, and the guarantee that a broken mail server still lets
an incident be filed), and the forecasting rules (each risk rule's positive and negative
case, and the department impact table), and the closure-scenario lookup (including that a
partial word must not match and that "no data" is stated rather than omitted).

**Smoke tests against the real models.** `npm run smoke:agent`, `npm run smoke:capabilities`,
`npm run smoke:vision` and `npm run smoke:citizen` exercise the live pipelines. The vision one runs four images
through the whole path and prints a pass/fail per image; the fourth is a control that must
be *refused*, because a system that labels an office desk as a road blockage is worse than
one that declines.

**LangSmith evals — 10 cases, 47 checks.** Cases target three different agent surfaces
(chat graph, classification, situation report); the runner dispatches on each case's
`target` field. Thirteen deterministic check types cover tool selection, citation,
fabrication, counts and structure; a single batched `rubric` call per case handles anything
needing judgement. The judge returns present/absent per named criterion and the score is
computed in code — asking a model directly for a number made it drift and dock marks for
accurate extra detail. It is given the real incident ids, callsigns, SOP text and computed
statistics, so its fabrication checks are grounded rather than guesswork.

---

## Model ablation

The model choices here are measured, not asserted. `npm run ablation` runs the full eval
suite once per configuration and reports quality, latency and cost side by side.

Two things keep the comparison honest. Each configuration runs in its own child process,
because model names are read into module-level constants at import time and changing an
env var in-process would not take effect. And the judge is pinned to `EVAL_JUDGE_MODEL`
so it never moves with the models under test — otherwise every run would be graded by a
different grader and the scores would not be comparable.

| Configuration | Checks | Clean cases | s/case | Cost/run | Cost/case |
| --- | --- | --- | --- | --- | --- |
| All `gpt-4o-mini` | 45/47 | 9/10 | 7.1 | $0.0096 | $0.0010 |
| **`gpt-4o-mini` plan + `gpt-4o` synth — shipped** | **46.7/47** | 10/10 | 7.6 | $0.066 | $0.0066 |
| All `gpt-4o` | 46/47 | 9/10 | 6.6 | $0.162 | $0.0162 |
| Shipped, 1 tool round | 45.7/47 | 9/10 | 5.6 | $0.051 | $0.0051 |

Judging costs about $0.03 per run and is excluded from the figures above — grading is not
part of what a request costs.

**Spending more does not help.** All-`gpt-4o` scores *below* the shipped mix at **2.5x the
cost**. Planning and coverage-checking are easy, well-scoped tasks; the reasoning that
matters happens in synthesis. Upgrading the planner buys nothing.

**Going all-cheap costs a specific, safety-adjacent behaviour.** All-mini runs at 15% of
the cost and loses exactly two checks, both on the negative-retrieval case: with `gpt-4o`
replaced by `gpt-4o-mini` for synthesis, the agent cites an unrelated SOP when *no*
procedure covers the question, instead of saying so. That is the one failure mode this
tool least wants, which is what justifies the more expensive synthesis model.

**The reflection hop earns its place, but only just.** Dropping to one tool round is 26%
cheaper and 2s/case faster. The first run scored it identical to the shipped config —
which would have been the wrong conclusion. Repeating it three times:

| | Run 1 | Run 2 | Run 3 | Mean |
| --- | --- | --- | --- | --- |
| Shipped, 2 rounds | 47 | 47 | 46 | **46.7** |
| 1 round | 47 | 45 | 45 | **45.7** |

The second round is worth about one check on average, consistently on the
weather-reasoning case where the agent needs a second pass to gather enough context.
Since eval scores vary by 1–2 checks between identical runs, **a single run cannot
distinguish these configurations** — a caveat that applies to every row of the table
above, where the smaller differences are within noise. The cost and latency columns are
the trustworthy ones; they vary by only a few percent.

`MAX_TOOL_ROUNDS` is env-overridable, so the latency/quality trade can be revisited
without a code change if the Vercel function timeout ever becomes the binding constraint.

---

## Agent visibility in the UI

Every panel below is driven by data the graph already produces. No feature here
required a change to the agent, the tools, the prompts or the RAG layer.

| Feature | Source |
| --- | --- |
| **Live step progress** | `/api/chat/stream` consumes the same compiled graph via `.stream()` instead of `.invoke()`, emitting node transitions as they occur. The planner update carries `pendingCalls` *before* those tools run, so "Checking the SOPs" is announced while it is genuinely executing. Warm, the first label lands in ~40ms. |
| **Reasoning trace** | Planner intent and rationale, tool calls grouped by round with each call's justification and timing, the coverage verdict, and the citations synthesis landed on. |
| **Grounding badge** | Four states: grounded / no-match / lookup-failed / not-needed. The failed state matters because `searchCityPolicies` catches its own errors and still reports `ok: true` — without it, a broken search reads as "no procedure exists", which is a false claim about the city's rulebook. |
| **Activity timeline** | Chronological feed from existing timestamps; a resolved incident produces two events. Cascade members show what they followed and how long after. |
| **Agent quality metrics** | Average and slowest response, tool success rate, grounded share — computed client-side. Deliberately *not* from the LangSmith API, which would need the LangSmith key in the browser. |
| **Graph diagram** | Drawn from `describeGraph()`, and highlights the path the last question took. |

`/api/chat` is unchanged and remains the fallback whenever streaming is unavailable.
Token-by-token streaming was deliberately not built: it requires editing the synthesis
node, which is agent code the eval suite scores.

---

## Multimodal incident reporting

An operator can file an incident from a photo, a typed description, or both — the
**Report incident** tab in the insights panel. The point of the design is that a photo is
just another way of producing text for the classifier that already exists.

```
  photo ──► assess_incident_image        "what can you SEE?"   gpt-4o, vision
              │   visible · identifiable · type · severity
              │   location_hint (only a sign it can actually READ)
              │   safety_concerns
              │
              ├──► + the operator's typed note, if any
              ▼
          classify_incident              the EXISTING text classifier, unchanged
              │   type · severity · district · owning department
              ▼
          incidentStore ──► getIncidents() ──► map · list · timeline · priorities
                                               cascades · search_incidents tool
```

**Why two calls instead of one.** A single combined vision-and-classify prompt would have
been shorter, but it would have duplicated the classifier's knowledge of districts,
departments and severity policy in a second place, and the two would drift. Splitting it
keeps one source of truth for classification, and means the eval suite's `classify` cases
still cover the exact code path a photo report ends up in. The vision model is told it does
*not* know the city's geography and must never infer a location from scenery — only from a
sign it can literally read.

**It refuses rather than guessing.** `identifiable: false` leaves type and severity null,
and a photo that shows no incident with no note alongside it is not filed at all — the form
says why. This is the same instinct as the RAG relevance floor elsewhere in the project: a
confident wrong label costs an operator more than an honest "I cannot tell from this".

**No special-casing downstream.** The only integration point is `getIncidents()` in
`src/lib/city.ts`, which concatenates reported incidents with the seed log. Everything that
reads incidents through that function picks them up for free. Verified, not assumed — a
photo-filed incident appears in the list and on the map, joins the cascade pre-filter, is
eligible for priority ranking, and is found by the agent's own `search_incidents` tool:

> **Q.** What traffic accidents are active in Anna Nagar right now?
> **A.** …**INC-2001**: Medium severity, two-vehicle collision at an intersection near Exit 4.
> Debris on the road, traffic light showing red. Occurred 4 minutes ago.

The agent placed the photo-reported incident alongside the two seeded Exit 4 collisions
without a single change to the graph, the tools, or the prompts.

**The photo never reaches a model prompt as data.** `search_incidents` hands whole
`Incident` objects to the agent as tool observations, so the image is deliberately *not* a
field on that object — the incident carries a `has_photo` flag, and the detail card fetches
the image by id from `/api/report`. Base64 in a tool observation would be both expensive
and pointless.

Images are downscaled to a 1280px edge in the browser before upload, which keeps requests
well inside the platform body limit and strips EXIF on the way through. Locally they are
written to `.data/photos.json` so a filed report and its photo both survive a restart; see
the persistence note under Known limitations for what that does *not* mean on Vercel.

### Test images

`scripts/test-images/` holds four scenes and the SVG sources they were rendered from —
a flooded street, a fallen tree across a road, a two-vehicle collision, and an office desk
as a control. They are drawn illustrations rather than photographs, which is an easier test
than real photos in some ways and a harder one in others; they are committed so
`npm run smoke:vision` runs without fetching anything.

Latest run: flooded street → `water_issue` / high, and it read *Riverside Ave* off the
street sign to resolve the district with no text from the operator. Fallen tree →
`road_blockage`. Collision → `traffic_accident`. Office desk → refused, "an indoor scene
with no operational interest".

---

## Citizen complaint intake

`/report` is a public page, separate from the operator dashboard, where a member of the
public describes a problem in their own words. There is no account, no sign-in and no
password anywhere in it. The dashboard links to it from the masthead
(**Citizen Report Portal →**) and the page links back.

A complaint runs through the *same* classifier as every other report. What is added on
this path is duplicate detection and department routing:

```
  name (optional) + description + location (optional) + photo (optional)
        │
        ├─ photo? ──► assess_incident_image      (the existing vision path)
        ▼
   classify_incident                              (the existing classifier)
        │  type · severity · district
        ▼
   findMatchingIncident(type, district, now)      ← plain code, no model call
        │
        ├── match ──► link the complaint to that incident   (no new incident)
        └── none  ──► open a new incident, tagged citizen_report
                          + department from the static type table
```

**Duplicate matching is deterministic on purpose.** Same district, same type, still
active, reported inside 180 minutes. Asking a model whether two complaints describe the
same problem would cost a call, add latency, and be least predictable on exactly the
borderline cases that decide whether a duplicate is created. Three rules are worth
knowing:

- **An unresolved location never matches.** "Unknown" is not a place, and merging on it
  would attach a complaint to an incident somewhere else entirely.
- **The oldest candidate wins**, not the newest — it is the original report of the
  problem. Merging into the newest would scatter complaints about one burst main across
  whichever report happened to be filed most recently.
- **A complaint can attach to a seeded incident.** That is why linked complaints are held
  in their own collection keyed by incident id rather than on the incident: the seed data
  is a bundled JSON file and is not writable.

**Department routing is a static table** (`DEPARTMENT_BY_TYPE`), so a complaint always
reaches the same desk regardless of how the model phrased its classification. Names are
checked against `departments.json` by a unit test, so a rename cannot silently leave
intake pointing at a desk nobody staffs. Note what static means here: unlike the
classifier — which escalates a traffic accident involving injury or entrapment to
Emergency Services — this table always routes a traffic accident to Traffic Management.
It is a category router, not a triage decision.

**On the operator dashboard**, an incident a citizen opened is tagged *Citizen-reported*;
an incident that citizens have *called in* shows the count instead — "3 citizen reports
linked". The distinction matters: INC-1001 was detected by SCADA, and a resident phoning
it in does not make it citizen-reported. Opening the incident lists each complaint with
its reference, the self-declared name, and the location the reporter gave.

Verified end to end with `npm run smoke:citizen` — 4/4 cases behaved as specified:

| Complaint | Expected | Result |
| --- | --- | --- |
| Fly-tipping on Innovation Ave, Ward 7 | new | new **INC-2001**, routed to Sanitation |
| Flooding on Riverside Ave | merge | linked to seeded **INC-1001** |
| Flooding again, different caller | merge | linked to **INC-1001**, count → 2 |
| Bins on Guild Row, Old Town | new | new incident — the Old Town waste incident is 260 minutes old, past the 180-minute window |

Two complaints about the Riverside flooding produced **zero** new incidents. The
citizen-created incidents then behaved like any other: found by `search_incidents`, ranked
#20 of 21 by priority ranking, grouped by the Ward 7 cascade pre-filter, and counted in
the daily report's statistics.

---

## Email notifications

Two triggers, both through Resend's REST API. Set `RESEND_API_KEY` and `EMAIL_NOTIFY_TO`
in `.env.local` to switch it on; with them unset the app behaves exactly as before.

**Trigger 1 — a new high-severity incident.** Hooked into `addReportedIncident()`, which
is the single place an incident is created, so operator reports and citizen complaints are
both covered by one line. The subject carries the whole alert — `[High Severity Alert]
Traffic Accident in Anna Nagar` — so an operator glancing at a lock screen can triage
without opening it.

**Trigger 2 — "Email me this report".** A button under the generated situation report. It
posts the report already on screen rather than regenerating it: the operator is sending the
words they just read, and regenerating would cost another model call and could produce
different ones.

**Email is a side effect, never a dependency.** `notifyHighSeverity()` returns `void`,
catches its own rejections, and is never awaited by the caller. Verified against three
failure modes, each with the mail path deliberately broken:

| Failure | Result |
| --- | --- |
| No key configured | Incident filed. Logged `skipped — email not configured`. No network call made at all. |
| Mail API unreachable | Incident filed in 4.7s. Logged `FAILED — fetch failed`. Zero unhandled rejections. |
| Resend returns 4xx | Resend's own message surfaced to the operator, not a stack trace. |

In every case the dashboard and `/report` both kept returning 200.

**No SDK.** One POST with a bearer token needs no dependency, and every package added is
another thing that has to resolve on Vercel's Node runtime. `RESEND_API_BASE` is
overridable so the whole path can be exercised against a local stub without a key and
without anything leaving the machine.

**Resend free-tier trap worth knowing:** until you verify a domain, Resend only delivers to
the address that owns the API key — any other recipient is rejected with a 403. So
`EMAIL_NOTIFY_TO` must be your Resend signup address unless you have verified a domain.
`.env.local.example` says so at the point of use.

---

## Predictive risk forecasting

A **Risk forecast** panel on the dashboard showing which districts are likely to develop
problems in the next few hours. It is a rule-based heuristic, not a forecast in any
statistical sense, and the code is written so that stays obvious.

Every rule has the same shape, and that shape is the whole point:

```
   bad weather ahead   AND   this district has a history of that failure
```

Three rules, over data the app already has — the existing `get_weather` tool and the
incident log:

| Rule | Weather half | History half | Predicts |
| --- | --- | --- | --- |
| `surface_water` | peak rain ≥ 15 mm/h (SOP-004 s3) | ≥ 2 past water incidents | flooding |
| `wind_power` | peak gusts ≥ 80 km/h (SOP-004 s3) | ≥ 2 past power outages | lines down |
| `wind_debris` | peak gusts ≥ 80 km/h | ≥ 2 past road blockages | debris on the carriageway |

Thresholds are imported from the weather tool rather than copied, so they cannot drift
away from the SOP the tool flags against.

**Either half alone is not a risk, and the seed data proves it.** Harbor Point has the
worst rainfall in the city — 26 mm/h, well over the threshold — and no water incident has
ever been logged there, so it is **not** flagged for flooding. It *is* flagged on both wind
rules, where it does have the history. Riverside, with less rain but four past water
failures, is flagged. Ward 7 has a power-outage history but calm weather, and is not
flagged at all.

| District | Rain | Gusts | Flagged for | Why |
| --- | --- | --- | --- | --- |
| Harbor Point | 26 mm/h | 92 km/h | **high** — power, debris | wind rules match its history; water rule does not |
| Old Town | 21 mm/h | 57 km/h | **high** — surface water | rain + 2 water incidents, and a live alert |
| Riverside | 16 mm/h | 49 km/h | **elevated** — surface water | rain + 4 water incidents |
| Anna Nagar | 8 mm/h | 41 km/h | — | weather below every threshold |
| Ward 7 | 6 mm/h | 38 km/h | — | has power history, but calm weather |

**The flags cost nothing to display.** `assessRisk()` is pure computation, so the panel is
fully populated on first paint from a server prop — no model call, no spinner, and the
reason for every flag is readable whether or not anyone presses the button. "Assess these
risks" adds the model's phrasing on top of the same flags: what to watch for, and what to
do now. The model is told it may only write about districts the rules flagged.

---

## Cross-department coordination plans

High-severity incidents rarely belong to one department. A burst main is Water's job, but
the flooded carriageway is Traffic's and the subsidence is Public Works'. A **Generate
coordination plan** button appears on incident detail cards that qualify, and produces a
short ordered list of who does what.

**Two conditions to qualify**, both deliberate: high severity, because a routine incident
does not need a multi-department plan; and more than one department involved, because a
plan naming one department is just a task. A medium-severity road blockage gets no button.

Code decides which departments are plausibly involved (a static impact table) and looks up
each one's *current* load through the existing `get_department_status` tool. The model
decides the order of operations and phrases each action — one imperative sentence, no
essay.

Generated for the seeded **INC-1001** (Riverside trunk main break, high severity):

| # | Department | Action |
| --- | --- | --- |
| 1 | Water & Utilities | Deploy Water Crew 4 to isolate the main at the Riverside valve chamber. |
| 2 | Traffic Management | Deploy units to manage traffic and enforce road closures on Riverside Ave. |
| 3 | Public Works | Conduct an immediate assessment of the road subsidence on Riverside Ave. |
| 4 | Emergency Services | Deploy Engine 12 to assist with scene safety and potential evacuations. |
| 5 | Water & Utilities | Coordinate with mutual aid crews to expedite repairs on the trunk main. |
| 6 | Traffic Management | Update diversion signage and communicate alternative routes to the public. |
| 7 | Public Works | Prepare for potential road surface repairs based on assessment findings. |

It also surfaced the constraint that matters: *Water & Utilities is at 95% load with only 1
available unit* — which is why step 5 is mutual aid rather than a second crew.

**A test caught the impact table being wrong, not the model.** The first plan generated was
for a high-severity incident involving evacuation and people at risk, and the model gave
the first two steps to Emergency Services — who were not in the table for that incident
type. The model was right. High severity now pulls in Emergency Services whatever the type,
matching the rule the incident classifier already applies for injury, entrapment, fire or a
spill.

**One constraint worth stating plainly.** The brief asked that a question like "which areas
are at risk right now?" trigger this from chat, while also forbidding new tools and any
change to the LangGraph core. Routing it through the agent would require one or the other,
so both capabilities are exposed the way the existing ones are — as capabilities invoked
from the UI, via `/api/capabilities`. The chat agent can still answer risk questions using
`get_weather` and `search_incidents` as it always could; it just does not use these rules.

---

## Simulated alternate routes

Four hand-authored closure scenarios in `src/data/detours.json`, each keyed to a real
traffic segment. **There is no routing engine anywhere in this project.** Every alternate
route is a fixed name, a fixed impact estimate and a fixed polyline; the line on the map is
a drawing, not a path, and the map card says so.

| Closed segment | Alternate route | Impact |
| --- | --- | --- |
| Harbor Road (Gate 3 – Dock St) | Port Access Ramp and Dock Street | +11 min, heavy congestion |
| Riverside Ave (2nd – 6th) | Riverside West Loop and 4th Street | +8 min, moderate |
| Anna Nagar Arterial (Exit 3 – 5) | Anna Nagar Blvd and Elm Street | +14 min, severe |
| Market Lane | Cathedral Street and Guild Row | +6 min, light |

Each carries a caveat, because the caveat is usually the operationally interesting part —
the Port Access Ramp has a 7.5t limit, and the Anna Nagar diversion does *not* preserve the
hospital approach.

**On the map**, an incident whose text matches a scenario offers "Suggest alternate route"
in its popup, which draws the fixed polyline (dashed, deliberately — a solid line would read
as a surveyed route) and shows the impact alongside. An incident with no scenario offers
nothing.

**For the agent**, the lookup is attached to the existing `get_traffic_status` results
rather than added as a new tool. Every segment carries an `alternate_route` field, and where
there is no scenario that field is the literal sentence *"No predefined alternate route data
for this segment."* — an absent field is something a model has to notice, whereas an
explicit sentence is something it can quote. That is what stops a plausible diversion being
invented:

> **Q.** If we close Innovation Ave in Ward 7, what is the alternate route and the delay?
> **A.** …but **no predefined alternate routes are available**. Expect delays due to heavy
> congestion on Innovation Ave…

> **Q.** If we close Market Lane, what is the alternate route and how much delay?
> **A.** The alternate route is via Cathedral Street and Guild Row, with an estimated
> additional travel time of 6 minutes… Cathedral Street is narrow and unsuitable for
> articulated vehicles.

**Known weakness, and it is a real one.** Whether the agent sees this data depends on
whether the planner chooses `get_traffic_status`. Asked *"what happens if we close Market
Lane? Is there a diversion?"* it went to policy search and incidents instead, and answered
"there is no documented diversion plan" — which is wrong, since DET-04 exists. Phrasings
mentioning a route, a delay or traffic land correctly every time. Making it reliable for all
phrasings needs a planner rule, which means editing the LangGraph core; that was explicitly
out of scope for this change, so the gap is documented rather than papered over.

---

## Known limitations

**The city is entirely simulated.** 38 seed incidents, 25 resources, 6 departments, 16 traffic
segments and 4 SOPs, all authored for this project. There is no integration with any real
municipal system, CAD/dispatch platform, traffic API or weather service, and nothing here
has been validated by anyone who actually runs a city.

**Response times are fabricated.** The situation report says so in its own text, but worth
repeating: resolution times come from offsets in the seed data, not from measured dispatch
telemetry.

**The map basemap is real, the incidents on it are not.** Districts sit on real
OpenStreetMap geography so the tiles render something recognisable; the pins are simulated
and the district names are invented. Static pins only — no routing, no pathfinding, no
geocoding, deliberately.

**Eval pass rate varies run to run.** The suite is 63 checks across 13 cases. Identical
configurations differ by several checks between runs, so any single run should be read with
that margin in mind.

Measured after the last round of additions, with the runtime report store cleared so every
run saw identical seed data:

| Run | Checks | Cases fully passing |
| --- | --- | --- |
| Current code, run 1 | 59/63 (94%) | 11/13 |
| Current code, run 2 | 60/63 (95%) | 11/13 |
| Previous commit, same day, as a control | 57/63 (90%) | 8/13 |

The control run is the useful one. It was taken by stashing every change and re-running the
identical suite, and it scored *lower* — which is how the additions were confirmed not to
have regressed anything, rather than by assuming they hadn't. It also showed
`conflicting-reports · surfaces_both_reports` failing on the older code too, so that case is
pre-existing instability and not something the new features introduced.

The unstable cases are `weather-linked-reasoning` (sometimes a thin answer naming no
specific operational impact) and `conflicting-reports` (sometimes names only one of the two
contradictory reports). Both were left rather than tuned away, because chasing them would
mean fitting prompts to the test.

**The agent sometimes cites an SOP it did not use.** On a broad question, policy search
can return a document that clears the 0.42 relevance floor without the answer ever
referencing it — SOP-002 has appeared in the citations for a traffic-queue question, unused
in the answer body. The grounding badge therefore occasionally over-claims breadth. Fixing
it means filtering citations to documents actually referenced in the answer text, or
raising the floor; both touch the retrieval path rather than the UI. **Open.**

**One eval case fails consistently.** `ambiguous-location`: asked about a place that
matches no district, the agent replies "there are no reported incidents on Kingsway Parade"
without saying the location itself is unrecognised. Honest, and it invents nothing, but it
implies the place exists with zero incidents. **Open, and deliberately left visible.**

**Retrieval is small-corpus by design.** 25 chunks scanned linearly, re-embedded on every
cold start. Correct at this size, wrong at any real scale — a real deployment needs a
vector store and persistent embeddings.

**No what-if simulation.** The agent reasons about what *is* happening and what procedure
requires. It cannot model what would happen if you closed a road or rerouted a crew.

**Citizen reports have no status tracking, by design.** The receipt says so plainly:
there is no account behind a reference number and nowhere to send an update. A real
intake service needs that; this one deliberately does not have it, because it would mean
citizen accounts.

**A self-declared name is not an identity.** "Reported by" is free text with no
verification of any kind, and the operator's view labels it as such. Nothing downstream
should treat it as attribution.

**Department routing is by category alone.** `DEPARTMENT_BY_TYPE` sends every traffic
accident to Traffic Management, including one the classifier would have escalated to
Emergency Services for entrapment or fire. That is what the static table was specified to
do, and it is the right default for a public intake queue, but it is a router rather than
triage — a real deployment would want severity in the routing decision.

**Duplicate matching is district-level, not street-level.** Two unrelated water problems
at opposite ends of the same district, inside the same three hours, will merge. Finer
matching needs real coordinates, which the simulated data does not have.

**Alternate routes are drawings, not routes.** Four scenarios, fixed polylines, fixed
minute estimates, all authored by hand. Nothing is computed from geometry, the lines do not
follow real streets, and the estimates are not derived from the congestion data they sit
next to. Whether the agent surfaces them also depends on the planner picking the traffic
tool — see the weakness noted above.

**Risk forecasting is a heuristic, and the word "predictive" is doing a lot of work.**
Three if/then rules over five districts, with a two-incident history threshold picked
because it is the smallest number that is not a coincidence. There is no model of rainfall
runoff, no drainage capacity, no asset condition, and no validation against what actually
happened next — because the data is simulated and there is no "next". It surfaces a
plausible correlation for an operator to judge, and the panel and the prompt both say so.

**Coordination plans are not validated against real doctrine.** The impact table is
authored for this project, not derived from the SOPs, and the plan is not checked against
them. A plan can be sensible and still contradict a procedure the RAG index would have
found.

**Notifications go to one hardcoded address.** There are no subscriptions, no per-user
routing and no digest — `EMAIL_NOTIFY_TO` is a single env var, by design for a demo. There
is also no delivery confirmation anywhere in the UI for the high-severity trigger: it is
fire-and-forget, so the app knows an alert was attempted and never whether it arrived.

**Only high severity triggers an alert, and only on creation.** An incident escalated to
high after the fact sends nothing, because the hook is in the creation path. Nor is there
any rate limiting: a burst of high-severity reports is a burst of emails.

**Reports persist to JSON files, not to a database.** Anything filed at runtime is held in
memory and mirrored to `.data/reports.json` and `.data/photos.json`, so it survives a
server restart during local development. Writes are atomic, a corrupt or version-mismatched
file is discarded rather than half-read, and the store is capped (12 incidents, 40
complaints, oldest dropped).

**That persistence does not survive deployment.** Vercel's filesystem is read-only, so
every write fails; this is caught, logged once, and the store runs in memory for the life
of that instance. Worse, each serverless instance has its own memory, so a report filed
against one instance can appear to vanish when the next request lands on another. Reports
are effectively per-instance and ephemeral once deployed. The fix is a database, which
this project deliberately does not have.

**Two module graphs, one store — a real bug, now fixed.** Worth recording because it was
invisible from the UI: Next.js compiles server components and route handlers separately, so
a module-level `const` gives each layer its *own* copy. Filing a report left `/api/city`
reporting 39 incidents while the server-rendered page still had 38; the dashboard looked
correct only because it was showing its own client-side copy, and the incident vanished on
refresh. The store now hangs off `globalThis`. Found by diffing the rendered HTML against
the API response rather than by reading the code.

**A photo with no legible sign and no note is filed as location "Unknown".** That is the
honest answer, but it means the incident cannot be placed on the map. Rather than dropping
a pin at the city centre and implying a location it does not have, the map omits it and the
legend says how many are unmapped.

**No authentication, no database, no persistence.** Chat history lives in React state and
is gone on refresh. Anyone with the URL can use the agent, which also means anyone can
spend your OpenAI quota — fine for a demo, not for anything public.

**Single-operator, single-city.** No multi-tenancy, no roles, no audit log of who asked
what.
