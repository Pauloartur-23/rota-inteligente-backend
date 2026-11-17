import './tz'
import { prisma } from './db'
import { seed } from './seed'

const r = await seed()
console.log(`Seed pronto: ${r.terminais} terminal, ${r.empresas} empresas, ${r.caminhoes} caminhões, ${r.cotas} cotas (${r.liberados} caminhões liberados).`)
await prisma.$disconnect()
