# Dependencies

This is a TypeScript / Node.js project, so its dependency manifest is
[`package.json`](package.json), with exact resolved versions locked in
`package-lock.json`. Install everything with:

```bash
npm install
```

This document is the annotated version of that manifest — what each package is
for, and where in the codebase it is used. It is documentation; `package.json`
is the source of truth.

## Runtime environment

| | Version |
| --- | --- |
| Node.js | 22.17.1 (project requires >= 20) |
| npm | 10.9.2 |

## Runtime dependencies

These ship with the deployed application.

| Package | Version | What it is used for |
| --- | --- | --- |
| `next` | 16.3.2 | The application framework. App Router for pages, route handlers for the API, React Server Components for the dashboard, and `next/font` to self-host Inter and JetBrains Mono. |
| `react` | 19.2.8 | UI library. Every interactive panel is a client component. |
| `react-dom` | 19.2.8 | React's DOM renderer, used by Next.js. |
| `@langchain/langgraph` | 1.4.12 | The agent itself. `StateGraph` and `Annotation.Root` build the four-node graph in `src/lib/agent/graph.ts`, including the conditional edge that drives the reflection loop. |
| `@langchain/openai` | 1.5.10 | OpenAI integration. `ChatOpenAI` for every model call (`src/lib/agent/model.ts`) and `OpenAIEmbeddings` for the SOP index (`src/lib/rag/embeddings.ts`). |
| `@langchain/core` | 1.2.9 | Shared LangChain primitives — message types, callbacks, and the `withStructuredOutput` binding used by every schema-constrained call. |
| `langsmith` | 0.9.0 | Tracing and evaluation. Tracing switches on from environment variables alone; the package is used directly by `evals/run-eval.ts` to sync the dataset and record each run as an Experiment. |
| `zod` | 4.4.3 | Schema definition and validation. Every structured model output in `src/lib/agent/schemas.ts` is a Zod schema, which is what constrains the model to valid JSON. |
| `leaflet` | 1.9.4 | The map engine behind the incident map. |
| `react-leaflet` | 5.0.0 | React bindings for Leaflet — `MapContainer`, `CircleMarker`, `Polyline`, `Popup` in `src/components/CityMap.tsx`. |

## Development dependencies

Used for tests, type checking and the command-line scripts. None of these are
part of the deployed bundle.

| Package | Version | What it is used for |
| --- | --- | --- |
| `typescript` | 5.9.3 | Type checking (`npm run typecheck`). Pinned to 5.x because `ts-jest` requires the 5.x compiler API. |
| `jest` | 30.4.2 | Test runner for the 186 unit tests. |
| `ts-jest` | 29.4.12 | Runs the TypeScript test files through Jest without a separate build step. |
| `@types/jest` | 30.0.0 | Type definitions for the Jest globals. |
| `tsx` | 4.23.12 | Executes the TypeScript scripts in `scripts/` and `evals/` directly — the smoke tests, the latency measurement, the ablation and the eval runner. |
| `dotenv` | 17.4.2 | Loads `.env.local` for those command-line scripts. The Next.js server reads env files on its own. |
| `@types/node` | 26.2.0 | Node.js type definitions. |
| `@types/react` | 19.2.18 | React type definitions. |
| `@types/react-dom` | 19.2.5 | React DOM type definitions. |
| `@types/leaflet` | 1.9.22 | Leaflet type definitions. |

## External services

Reached over HTTPS with a key, not installed as packages.

| Service | Required | Used for |
| --- | --- | --- |
| OpenAI API | Yes | Chat completions (`gpt-4o-mini` for planning and reflection, `gpt-4o` for synthesis, ranking, vision and forecasting) and embeddings (`text-embedding-3-small`). |
| LangSmith | Optional | Tracing and evaluation experiments. |
| Resend | Optional | Email notifications. Called with `fetch` directly rather than through an SDK, so it adds no package. |

Configure these in `.env.local`; see [`.env.local.example`](.env.local.example)
for what each key does and where to obtain it.

## A note on `requirements.txt`

There isn't one, and there should not be: `requirements.txt` is the Python
packaging convention, read by `pip`. Adding one to a Node project invites
someone to run `pip install -r requirements.txt`, which would fail confusingly.
The equivalent files here are:

| Python | This project |
| --- | --- |
| `requirements.txt` | `package.json` (`dependencies` and `devDependencies`) |
| `pip freeze` output / `requirements.lock` | `package-lock.json` |
| `pip install -r requirements.txt` | `npm install` |
