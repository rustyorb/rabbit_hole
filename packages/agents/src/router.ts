import type { AgentRole } from "./contract.js";
import { modelFromSpec, resolveModelFromEnv, type LanguageModel, type ModelProbe } from "./model.js";

/**
 * Light work (decomposition, ledger lookups) and deep work (adversarial examination, adjudication)
 * do not need the same model. A tier is a routing hint; the ledger records the model that actually
 * answered, so the routing decision is always auditable after the fact.
 */
export type ModelTier = "light" | "deep";

export type ModelLane = {
  tier: ModelTier;
  model: LanguageModel;
  /** How this lane was configured: "RABBIT_MODEL_DEEP", "RABBIT_MODEL_PANEL[1]", "default". */
  source: string;
};

export type LaneReport = { tier: ModelTier; model: string; source: string; roles: AgentRole[] } & ModelProbe;

export type ModelRouter = {
  kind: "router";
  lanes: ModelLane[];
  /** The model for one role. Falls back to any lane when no lane carries the role's tier. */
  pick(role: AgentRole): LanguageModel;
  /**
   * Models for a panel of roles run in parallel. Distinct lanes are used where the tier has several,
   * so independent judgments come from independent models; with one lane, independence rests on
   * context isolation alone and the report says so.
   */
  panel(roles: AgentRole[]): { role: AgentRole; model: LanguageModel }[];
  /** Lane roster plus live reachability, for the health view. Never throws. */
  probe(): Promise<LaneReport[]>;
  /** Config problems found while building the router (a lane spec with no credentials, etc). */
  warnings: string[];
};

export type ModelSource = LanguageModel | ModelRouter;

const DEFAULT_TIERS: Record<AgentRole, ModelTier> = {
  planner: "light",
  investigator: "light",
  evidence: "deep",
  skeptic: "deep",
  source: "deep",
  adjudicator: "deep",
};

const ROLES = Object.keys(DEFAULT_TIERS) as AgentRole[];

/** RABBIT_ROUTE_SKEPTIC=light overrides the default tier for one role. */
export function roleTier(role: AgentRole, env: NodeJS.ProcessEnv = process.env): ModelTier {
  const override = env[`RABBIT_ROUTE_${role.toUpperCase()}`]?.toLowerCase();
  return override === "light" || override === "deep" ? override : DEFAULT_TIERS[role];
}

export function isRouter(source: ModelSource): source is ModelRouter {
  return (source as ModelRouter).kind === "router";
}

export function resolveModel(source: ModelSource, role: AgentRole): LanguageModel {
  return isRouter(source) ? source.pick(role) : source;
}

export function createRouter(lanes: ModelLane[], options?: { env?: NodeJS.ProcessEnv; warnings?: string[] }): ModelRouter {
  if (lanes.length === 0) throw new Error("A router needs at least one lane.");
  const env = options?.env ?? process.env;
  const tierLanes = (tier: ModelTier) => {
    const exact = lanes.filter((lane) => lane.tier === tier);
    return exact.length > 0 ? exact : lanes;
  };
  const pick = (role: AgentRole) => tierLanes(roleTier(role, env))[0]!.model;
  return {
    kind: "router",
    lanes,
    warnings: options?.warnings ?? [],
    pick,
    panel(roles) {
      const counters = new Map<ModelTier, number>();
      return roles.map((role) => {
        const tier = roleTier(role, env);
        const pool = tierLanes(tier);
        const index = counters.get(tier) ?? 0;
        counters.set(tier, index + 1);
        return { role, model: pool[index % pool.length]!.model };
      });
    },
    async probe() {
      return Promise.all(
        lanes.map(async (lane) => {
          const probe = lane.model.probe ? await lane.model.probe() : { reachable: true, detail: "Configured (not probed)." };
          const roles = ROLES.filter((role) => tierLanes(roleTier(role, env))[0] === lane);
          return { tier: lane.tier, model: lane.model.id, source: lane.source, roles, ...probe };
        }),
      );
    },
  };
}

/** One model serving every role: the single-provider configuration expressed as a router. */
export function singleLaneRouter(model: LanguageModel, source = "default"): ModelRouter {
  return createRouter([
    { tier: "light", model, source },
    { tier: "deep", model, source },
  ]);
}

/**
 * Builds the fabric from the environment. RABBIT_MODEL_LIGHT and RABBIT_MODEL_DEEP each take one
 * "provider:model" spec; RABBIT_MODEL_PANEL takes a comma-separated list of deep lanes so the
 * tribunal can spread its panel across models. Whatever is missing falls back to the single-model
 * detection path. Returns null only when no model can be built at all.
 */
export async function routerFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<ModelRouter | null> {
  return (await fabricFromEnv(env)).router;
}

/**
 * The router, and everything the environment asked for that could not be built. The notes are
 * returned even when there is no router at all, so "no model" always comes with the reason: a key
 * with no model id beside it, a lane spec with no credentials, a local server with nothing loaded.
 */
export async function fabricFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<{ router: ModelRouter | null; notes: string[] }> {
  const lanes: ModelLane[] = [];
  const warnings: string[] = [];
  const add = (spec: string | undefined, tier: ModelTier, source: string) => {
    if (!spec?.trim()) return;
    const built = modelFromSpec(spec, env);
    if (built.model) lanes.push({ tier, model: built.model, source });
    else warnings.push(built.reason);
  };
  add(env["RABBIT_MODEL_LIGHT"], "light", "RABBIT_MODEL_LIGHT");
  add(env["RABBIT_MODEL_DEEP"], "deep", "RABBIT_MODEL_DEEP");
  (env["RABBIT_MODEL_PANEL"] ?? "")
    .split(",")
    .map((spec) => spec.trim())
    .filter(Boolean)
    .forEach((spec, index) => add(spec, "deep", `RABBIT_MODEL_PANEL[${index}]`));

  const hasLight = lanes.some((lane) => lane.tier === "light");
  const hasDeep = lanes.some((lane) => lane.tier === "deep");
  if (!hasLight || !hasDeep) {
    const fallback = await resolveModelFromEnv(env);
    if (fallback.model) {
      if (!hasLight) lanes.push({ tier: "light", model: fallback.model, source: "default" });
      if (!hasDeep) lanes.push({ tier: "deep", model: fallback.model, source: "default" });
    }
    // Why a configured provider was passed over matters most when a lane had to fall back to it, or nothing was left.
    warnings.push(...fallback.notes);
  }
  if (lanes.length === 0) return { router: null, notes: warnings };
  return { router: createRouter(lanes, { env, warnings }), notes: warnings };
}
