"use client";

/**
 * A drawn view of the LangGraph state machine.
 *
 * Node labels and roles come from `/api/graph`, which reads `describeGraph()`
 * in the agent itself — so the diagram cannot silently drift from the graph it
 * documents. Only the geometry is fixed here, because the graph has a known,
 * small shape and an auto-layout would produce something less readable.
 *
 * When a chat answer has just been produced, the path it actually took through
 * the graph is highlighted, which is the clearest way to show that the routing
 * is real and not decorative.
 */

interface NodeInfo {
  id: string;
  role: string;
  detail: string;
}

interface Props {
  nodes: NodeInfo[];
  /** Node names visited by the most recent run, in order. */
  activePath?: string[];
  maxToolRounds: number;
}

const BOX_W = 190;
const BOX_H = 44;
const CX = 262;
const LEFT = CX - BOX_W / 2;
const RIGHT = CX + BOX_W / 2;

/** Vertical placement of each node, top edge. */
const ROW: Record<string, number> = {
  plan_response: 40,
  execute_tools: 108,
  assess_coverage: 176,
  synthesize_answer: 244,
};

const START_Y = 16;
const END_Y = 312;

export default function GraphDiagram({ nodes, activePath = [], maxToolRounds }: Props) {
  const visited = new Set(activePath);

  // Consecutive pairs in the path are the edges that were actually traversed.
  const traversed = new Set<string>();
  for (let i = 0; i < activePath.length - 1; i++) {
    traversed.add(`${activePath[i]}->${activePath[i + 1]}`);
  }
  if (activePath.length > 0) traversed.add(`START->${activePath[0]}`);
  if (activePath.includes("synthesize_answer")) traversed.add("synthesize_answer->END");

  const nodeMeta = (id: string) => nodes.find((n) => n.id === id);

  const edgeClass = (from: string, to: string) =>
    traversed.has(`${from}->${to}`) ? "gd-edge active" : "gd-edge";

  const box = (id: string) => {
    const y = ROW[id];
    const meta = nodeMeta(id);
    const active = visited.has(id);
    return (
      <g key={id}>
        <rect
          className={`gd-node${active ? " active" : ""}`}
          x={LEFT}
          y={y}
          width={BOX_W}
          height={BOX_H}
          rx={7}
        />
        <text className="gd-node-id" x={CX} y={y + 18}>
          {id}
        </text>
        <text className="gd-node-role" x={CX} y={y + 33}>
          {meta?.role ?? ""}
        </text>
      </g>
    );
  };

  return (
    <div className="gd-wrap">
      <svg viewBox="0 0 524 332" role="img" aria-label="LangGraph agent structure">
        <defs>
          <marker
            id="gd-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" className="gd-arrowhead" />
          </marker>
          <marker
            id="gd-arrow-active"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" className="gd-arrowhead active" />
          </marker>
        </defs>

        {/* terminals */}
        <rect className="gd-terminal" x={CX - 34} y={START_Y - 11} width={68} height={22} rx={11} />
        <text className="gd-terminal-label" x={CX} y={START_Y + 4}>
          START
        </text>

        <rect className="gd-terminal" x={CX - 30} y={END_Y - 11} width={60} height={22} rx={11} />
        <text className="gd-terminal-label" x={CX} y={END_Y + 4}>
          END
        </text>

        {/* START -> plan_response */}
        <line
          className={edgeClass("START", "plan_response")}
          markerEnd={
            traversed.has("START->plan_response") ? "url(#gd-arrow-active)" : "url(#gd-arrow)"
          }
          x1={CX}
          y1={START_Y + 11}
          x2={CX}
          y2={ROW.plan_response - 2}
        />

        {/* plan_response -> execute_tools */}
        <line
          className={edgeClass("plan_response", "execute_tools")}
          markerEnd={
            traversed.has("plan_response->execute_tools")
              ? "url(#gd-arrow-active)"
              : "url(#gd-arrow)"
          }
          x1={CX}
          y1={ROW.plan_response + BOX_H}
          x2={CX}
          y2={ROW.execute_tools - 2}
        />
        <text className="gd-edge-label" x={CX + 8} y={ROW.plan_response + BOX_H + 16}>
          tools planned
        </text>

        {/* plan_response -> synthesize_answer, bypass down the left */}
        <path
          className={edgeClass("plan_response", "synthesize_answer")}
          markerEnd={
            traversed.has("plan_response->synthesize_answer")
              ? "url(#gd-arrow-active)"
              : "url(#gd-arrow)"
          }
          d={`M ${LEFT} ${ROW.plan_response + BOX_H / 2}
              H 96 V ${ROW.synthesize_answer + BOX_H / 2} H ${LEFT - 2}`}
          fill="none"
        />
        <text className="gd-edge-label anchor-start" x={16} y={ROW.execute_tools + 20}>
          no tools
        </text>
        <text className="gd-edge-label anchor-start" x={16} y={ROW.execute_tools + 31}>
          needed
        </text>

        {/* execute_tools -> assess_coverage */}
        <line
          className={edgeClass("execute_tools", "assess_coverage")}
          markerEnd={
            traversed.has("execute_tools->assess_coverage")
              ? "url(#gd-arrow-active)"
              : "url(#gd-arrow)"
          }
          x1={CX}
          y1={ROW.execute_tools + BOX_H}
          x2={CX}
          y2={ROW.assess_coverage - 2}
        />
        <text className="gd-edge-label" x={CX + 8} y={ROW.execute_tools + BOX_H + 16}>
          under round cap
        </text>

        {/* assess_coverage -> execute_tools, inner right lane (the reflection loop) */}
        <path
          className={edgeClass("assess_coverage", "execute_tools")}
          markerEnd={
            traversed.has("assess_coverage->execute_tools")
              ? "url(#gd-arrow-active)"
              : "url(#gd-arrow)"
          }
          d={`M ${RIGHT} ${ROW.assess_coverage + BOX_H / 2}
              H 388 V ${ROW.execute_tools + BOX_H / 2} H ${RIGHT + 2}`}
          fill="none"
        />
        <text className="gd-edge-label anchor-start" x={394} y={ROW.assess_coverage - 6}>
          gaps found
        </text>

        {/* execute_tools -> synthesize_answer, outer right lane */}
        <path
          className={edgeClass("execute_tools", "synthesize_answer")}
          markerEnd={
            traversed.has("execute_tools->synthesize_answer")
              ? "url(#gd-arrow-active)"
              : "url(#gd-arrow)"
          }
          d={`M ${RIGHT} ${ROW.execute_tools + BOX_H / 2 - 12}
              H 448 V ${ROW.synthesize_answer + BOX_H / 2 - 8} H ${RIGHT + 2}`}
          fill="none"
        />
        <text className="gd-edge-label anchor-start" x={452} y={ROW.execute_tools + 4}>
          round cap
        </text>
        <text className="gd-edge-label anchor-start" x={452} y={ROW.execute_tools + 15}>
          reached
        </text>

        {/* assess_coverage -> synthesize_answer */}
        <line
          className={edgeClass("assess_coverage", "synthesize_answer")}
          markerEnd={
            traversed.has("assess_coverage->synthesize_answer")
              ? "url(#gd-arrow-active)"
              : "url(#gd-arrow)"
          }
          x1={CX}
          y1={ROW.assess_coverage + BOX_H}
          x2={CX}
          y2={ROW.synthesize_answer - 2}
        />
        <text className="gd-edge-label" x={CX + 8} y={ROW.assess_coverage + BOX_H + 16}>
          sufficient
        </text>

        {/* synthesize_answer -> END */}
        <line
          className={edgeClass("synthesize_answer", "END")}
          markerEnd={
            traversed.has("synthesize_answer->END")
              ? "url(#gd-arrow-active)"
              : "url(#gd-arrow)"
          }
          x1={CX}
          y1={ROW.synthesize_answer + BOX_H}
          x2={CX}
          y2={END_Y - 13}
        />

        {["plan_response", "execute_tools", "assess_coverage", "synthesize_answer"].map(box)}
      </svg>

      <p className="gd-caption">
        {activePath.length > 0 ? (
          <>
            Highlighted: the path your last question actually took. Tool rounds are capped
            at {maxToolRounds}, so a chain is never more than 2–3 hops.
          </>
        ) : (
          <>
            Ask the agent something and this lights up with the path that question took.
            Tool rounds are capped at {maxToolRounds} in code, not by prompting.
          </>
        )}
      </p>
    </div>
  );
}
