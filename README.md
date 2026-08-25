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
  │                                                                                       │
  │  + operator reports filed at runtime (in-memory, src/lib/incidentStore.ts)            │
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
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          │  HTTP, server-side only
                                          ▼
  ┌──────────────────────────── UI (Next.js App Router) ─────────────────────────────────┐
  │  /api/chat  /api/chat/stream  /api/capabilities  /api/city  /api/graph  /api/report   │
  │       │                                                                               │
  │       ▼                                                                               │
  │  Summary bar · Leaflet map (OSM tiles) · Incident list + detail · Activity timeline    │
  │  Chat panel with live step progress, grounding badge and reasoning trace               │
  │  Report form: photo + text ──► filed incident, photo shown beside the model's read     │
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
| **Observability** | LangSmith | Every node and model call traced automatically; each eval run recorded as a comparable Experiment. |
| **Evaluation** | `evals/` | 10 cases across three agent surfaces, 47 checks, mostly deterministic. |

---

## Running locally

```bash
npm install
cp .env.local.example .env.local     # then add your OPENAI_API_KEY
npm run dev
```

Open http://localhost:3000.

Only `OPENAI_API_KEY` is required. Without it the dashboard still renders — the map,
incident list and detail all work on the bundled data — and the chat panel and the report
form both disable themselves with a visible reason. Adding the three `LANGCHAIN_*` variables turns on tracing; see
`.env.local.example`, which documents what each key is for.

| Command | What it does |
| --- | --- |
| `npm run dev` | Dashboard + agent on localhost:3000 |
| `npm test` | 107 Jest unit tests over the tool logic — **no API key needed** |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run smoke` | 4 operator questions through the real graph, printing the path taken |
| `npm run smoke:capabilities` | Classification, priority ranking, cascade detection, sitrep |
| `npm run smoke:vision` | 4 test images through the photo-reporting pipeline, including a control that must be refused |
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

**Jest — 107 tests, no API key.** Every filter path, haversine distance, fuzzy location and
department matching, landmark resolution, SOP threshold flags, cosine similarity, the chunk
index, cascade candidate grouping, situation statistics, the graph's routing predicates,
and the deterministic half of photo reporting (the incident store, the text a photo
assessment is turned into, and the image guard).

**Smoke tests against the real models.** `npm run smoke:agent`, `npm run smoke:capabilities`
and `npm run smoke:vision` exercise the live pipelines. The vision one runs four images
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
well inside the platform body limit and strips EXIF on the way through.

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

**Eval pass rate varies run to run.** Recent runs have ranged **94–100%** (44–47 of 47
checks). The ablation section quantifies this: identical configurations differ by 1–2
checks between runs, so any single run should be read with that margin in mind. The consistently unstable case is `weather-linked-reasoning`: the agent sometimes
produces a thin answer that names no specific operational impact. Everything else has been
stable across runs. This was left rather than tuned away, because chasing it would mean
fitting prompts to the test.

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

**Reported incidents live in server memory only.** There is no database, so an incident
filed from the report form survives page reloads but not a server restart, and the photo is
held alongside it (capped at 12 reports, oldest dropped). On a serverless platform this is
worse than it sounds: a second instance starts with an empty store, so a filed incident can
appear to vanish depending on which instance serves the next request. Fine for a demo,
wrong for anything real — the fix is a database, which this project deliberately does not
have.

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
