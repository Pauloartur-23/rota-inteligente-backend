import nodemailer from 'nodemailer'

const host = process.env.SMTP_HOST?.trim()
const transporte = host
  ? nodemailer.createTransport({
      host,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null
const remetente = process.env.EMAIL_REMETENTE?.trim() || 'Rota Inteligente <nao-responda@rota-inteligente.local>'

/** Sem SMTP configurado o email só vai para o console (desenvolvimento). */
export async function enviarEmail(para: string, assunto: string, texto: string) {
  if (!transporte) {
    console.log(`\n[email não enviado: SMTP_HOST vazio]\nPara: ${para}\nAssunto: ${assunto}\n${texto}\n`)
    return
  }
  await transporte.sendMail({ from: remetente, to: para, subject: assunto, text: texto })
}

export const emailDeAcesso = (nome: string, email: string, senha: string) =>
  `Olá, ${nome}!\n\nSeu acesso à Rota Inteligente foi liberado.\n\nLogin: ${email}\nSenha: ${senha}\n\nGuarde esta senha em lugar seguro.`
