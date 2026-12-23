// The models a thread on a new VM will have, before there's a VM to ask: as the last new one with the same environment
// and Superego reported them; else worked out from what the environment's keys are called (never what they hold) and
// what any VM ever reported of those providers. Neither: not known until it's up.
import type { PlaceDescription } from 'superego'

type Models = NonNullable<PlaceDescription['models']>
type Catalog = Models['catalog']

/** What a new machine reported when it was first linked to, before anyone signed in there by hand. */
export type Reported = { provider: string; environment: string | null; superego: string; keys: string[] | null; at: number; catalog: Catalog }

/** The variables a model provider's key goes by, as Superego reads them, and the provider whose models it brings. */
const PROVIDER_OF: Record<string, string[]> = {
  ANTHROPIC_API_KEY: ['anthropic'], ANTHROPIC_AUTH_TOKEN: ['anthropic'], ANTHROPIC_OAUTH_TOKEN: ['anthropic'], OPENAI_API_KEY: ['openai'],
  AZURE_OPENAI_API_KEY: ['azure'], GEMINI_API_KEY: ['google'], GOOGLE_CLOUD_API_KEY: ['google-vertex'], OPENROUTER_API_KEY: ['openrouter'],
  AI_GATEWAY_API_KEY: ['vercel-ai-gateway'], GROQ_API_KEY: ['groq'], CEREBRAS_API_KEY: ['cerebras'], XAI_API_KEY: ['xai'], MISTRAL_API_KEY: ['mistral'],
  DEEPSEEK_API_KEY: ['deepseek'], NVIDIA_API_KEY: ['nvidia'], ZAI_API_KEY: ['zai'], MINIMAX_API_KEY: ['minimax'], MOONSHOT_API_KEY: ['moonshotai'],
  KIMI_API_KEY: ['kimi-coding'], HF_TOKEN: ['huggingface'], FIREWORKS_API_KEY: ['fireworks'], TOGETHER_API_KEY: ['together'], BASETEN_API_KEY: ['baseten'],
  OPENCODE_API_KEY: ['opencode', 'opencode-go'], CLOUDFLARE_API_KEY: ['cloudflare-workers-ai', 'cloudflare-ai-gateway'],
}
const providerOf = (model: string) => model.slice(0, model.indexOf('/'))
const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i])
/** How many reports are kept: one for each environment and Superego used lately. */
const KEPT = 12

/** `reports` with a new machine's, the one it takes the place of gone. */
export function withReport(reports: Reported[], next: Reported): Reported[] {
  const other = (r: Reported) => r.provider !== next.provider || r.environment !== next.environment || r.superego !== next.superego
  return [next, ...reports.filter(other)].slice(0, KEPT)
}

/** `keys`: the names of the environment's variables; null, they couldn't be read. */
export function modelsOf(reports: Reported[], want: { provider: string; environment: string | null; superego: string | null; keys: string[] | null }): PlaceDescription['models'] {
  const providers = new Set((want.keys ?? []).flatMap((key) => PROVIDER_OF[key] ?? []))
  const about = (catalog: Catalog) => Object.fromEntries(catalog.models.filter((m) => providers.has(providerOf(m.value))).map((m) => [m.group, `Key from the ${want.environment} environment`]))
  const exact = reports.find((r) => r.provider === want.provider && r.environment === want.environment && r.superego === want.superego && (!r.keys || !want.keys || same(r.keys, want.keys)))
  if (exact) return { catalog: exact.catalog, from: 'machine', about: about(exact.catalog) }
  const models = new Map<string, Catalog['models'][number]>()
  for (const { catalog } of reports) for (const m of catalog.models) if (providers.has(providerOf(m.value)) && !models.has(m.value)) models.set(m.value, m)
  if (!models.size) return undefined
  const model = reports.map((r) => r.catalog.default.model).find((m) => m && models.has(m))
  const catalog: Catalog = { models: [...models.values()], default: { ...(model ? { model } : {}), thinking: null } }
  return { catalog, from: 'keys', about: about(catalog) }
}
