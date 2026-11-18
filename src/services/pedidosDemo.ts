import { prisma } from '../db'
import { hojeAs } from '../util'

// shortcut: a área do cliente ainda não existe; para o operador ter pedidos para abrir, criamos estes
// pedidos de demonstração quando a tabela está vazia. Sai quando o cliente puder criar pedidos.
export const PEDIDOS_DEMO = [
  { codigo: 'PED-SOJA-01', cliente: 'Empresa A', tipoOperacao: 'exportacao', produto: 'Soja', toneladas: 370, origem: 'Ponta Grossa (PR)', navio: 'MV Babitonga Star' },
  { codigo: 'PED-SOJA-02', cliente: 'Empresa B', tipoOperacao: 'exportacao', produto: 'Soja', toneladas: 222, origem: 'Canoinhas (SC)', navio: 'MV Babitonga Star' },
  { codigo: 'PED-FERT-01', cliente: 'Empresa D', tipoOperacao: 'importacao', produto: 'Fertilizante', toneladas: 296, origem: 'Joinville (SC)', navio: 'MV Ilha Bela' },
]

export async function garantirPedidosDemo() {
  if (await prisma.pedido.count()) return
  const prazo = new Date(+hojeAs(18) + 3 * 86_400_000)
  await prisma.pedido.createMany({ data: PEDIDOS_DEMO.map((p) => ({ ...p, prazo })) })
}
