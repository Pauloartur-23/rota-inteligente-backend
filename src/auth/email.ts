// Envio pela API HTTP da Brevo (https://developers.brevo.com/reference/sendtransacemail).
const chave = process.env.BREVO_API_KEY?.trim()
const remetenteBruto = process.env.EMAIL_REMETENTE?.trim() || 'Rota Inteligente <nao-responda@rota-inteligente.local>'
// "Nome <email>" ou só "email"
const [, nomeRemetente, emailRemetente] = remetenteBruto.match(/^(.*?)\s*<(.+)>$/) ?? [, 'Rota Inteligente', remetenteBruto]

/** Sem BREVO_API_KEY o email só vai para o console (desenvolvimento). */
export async function enviarEmail(para: string, assunto: string, texto: string) {
  if (!chave) {
    console.log(`\n[email não enviado: BREVO_API_KEY vazia]\nPara: ${para}\nAssunto: ${assunto}\n${texto}\n`)
    return
  }
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': chave, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ sender: { name: nomeRemetente, email: emailRemetente }, to: [{ email: para }], subject: assunto, textContent: texto }),
  })
  if (!r.ok) {
    console.error('Brevo recusou o email:', r.status, await r.text())
    throw Object.assign(new Error('Não foi possível enviar o email de acesso. Tente de novo.'), { status: 502 })
  }
}

export const emailDeAcesso = (nome: string, email: string, senha: string) =>
  `Olá, ${nome}!\n\nSeu acesso à Rota Inteligente foi liberado.\n\nLogin: ${email}\nSenha: ${senha}\n\nGuarde esta senha em lugar seguro.`
