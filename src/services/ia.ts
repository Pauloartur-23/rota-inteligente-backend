import { z } from 'zod'
import { erroHttp } from '../util'

// IA generativa (DeepSeek, API no formato da OpenAI). Ela só sugere ou escreve: quem usa confere e confirma.
// Sem DEEPSEEK_API_KEY no .env, as rotas de IA respondem 503 e o resto do site segue igual.
const CHAVE = () => process.env.DEEPSEEK_API_KEY?.trim() || ''
const URL_IA = () => process.env.DEEPSEEK_URL?.trim() || 'https://api.deepseek.com/chat/completions'
const MODELO = () => process.env.DEEPSEEK_MODELO?.trim() || 'deepseek-chat'

export const iaLigada = () => !!CHAVE()

async function conversar(sistema: string, usuario: string, json: boolean) {
  if (!iaLigada()) throw erroHttp(503, 'A IA não está ligada: coloque DEEPSEEK_API_KEY no .env do servidor')
  let r: Response
  try {
    r = await fetch(URL_IA(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CHAVE()}` },
      body: JSON.stringify({
        model: MODELO(),
        temperature: json ? 0.1 : 0.5,
        max_tokens: 900,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: sistema },
          { role: 'user', content: usuario },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    })
  } catch (e) {
    throw erroHttp(502, `A IA não respondeu: ${(e as Error).message}`)
  }
  if (!r.ok) throw erroHttp(502, `A IA respondeu com erro ${r.status}`)
  const j = (await r.json()) as { choices?: { message?: { content?: string } }[] }
  const texto = j.choices?.[0]?.message?.content?.trim()
  if (!texto) throw erroHttp(502, 'A IA respondeu vazio')
  return texto
}

/** Resposta em JSON, validada pelo esquema: o que a IA inventar fora do formato é recusado. */
export async function perguntarJson<T extends z.ZodTypeAny>(sistema: string, usuario: string, esquema: T): Promise<z.infer<T>> {
  const texto = await conversar(`${sistema}\nResponda só com um objeto JSON válido, sem texto fora dele.`, usuario, true)
  let bruto: unknown
  try {
    bruto = JSON.parse(texto.replace(/^```(?:json)?\s*|\s*```$/g, ''))
  } catch {
    throw erroHttp(502, 'A IA não devolveu um JSON válido')
  }
  const r = esquema.safeParse(bruto)
  if (!r.success) throw erroHttp(502, 'A IA devolveu dados fora do formato esperado')
  return r.data
}

export const perguntarTexto = (sistema: string, usuario: string) => conversar(sistema, usuario, false)
