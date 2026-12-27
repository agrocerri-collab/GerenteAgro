// Cobrança automática do GerenteAgro: webhook do Asaas.
// O Asaas chama esta função quando um pagamento é confirmado (boleto, Pix ou
// cartão). A função acha a licença pelo e-mail do pagador e estende a validade:
// valor de plano anual → +365 dias; mensal (ou parcela do 12x) → +30 dias.
//
// Configuração (painel 🔑 Licenças → Cobrança automática): o dono grava em
// financeiroDono/asaas o token do webhook (o mesmo que digita no Asaas) e a
// chave da API (para descobrir o e-mail do cliente). Só o dono lê esse documento.
// Cada evento é guardado uma vez (financeiroDono/asaas/eventos/{id}) — se o
// Asaas reenviar, não renova duas vezes. Pagamento sem e-mail conhecido vira
// financeiroDono/asaasPendente_{id}, que o dono resolve no painel.
const { onRequest } = require("firebase-functions/v2/https");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");

const ACESSOS_INCLUSOS = 2;   // dono + 2 = 3 acessos no plano
// Titular pagou/renovou: quais acessos extras são os inclusos no plano dele. As vagas ainda livres ficam com os
// acessos que ele criou durante o teste grátis (os mais antigos primeiro); quem foi suspenso pelo dono não volta.
// A MESMA regra existe em agrocr-app.jsx (painel Licenças) — mudou aqui, mude lá.
function inclusosDoTitular(emailTitular, licTitular, licencas, usuarios) {
  const em = String(emailTitular || "").toLowerCase(), t = licTitular || {};
  const usados = [t.inclusoEmail, t.inclusoEmail2].filter(Boolean);
  const soPonto = new Set((usuarios || []).filter((u) => u.soPonto === true).map((u) => String(u.email || "").toLowerCase()));
  const comCadastro = new Set((usuarios || []).map((u) => String(u.email || "").toLowerCase()));
  const quando = (l) => (l.atualizadoEm && l.atualizadoEm.toDate ? l.atualizadoEm.toDate().getTime() : 0);
  const novos = (licencas || [])
    .filter((l) => l.plano === "teste7" && l.email !== em && !usados.includes(l.email) && comCadastro.has(l.email) && !soPonto.has(l.email))
    .sort((a, b) => quando(a) - quando(b)).slice(0, Math.max(0, ACESSOS_INCLUSOS - usados.length)).map((l) => l.email);
  const vagas = {}, fila = novos.slice();
  if (!t.inclusoEmail && fila.length) vagas.inclusoEmail = fila.shift();
  if (!t.inclusoEmail2 && fila.length) vagas.inclusoEmail2 = fila.shift();
  const renovar = [...usados, ...novos].filter((e) => e !== em && (licencas || []).some((l) => l.email === e && l.plano !== "suspenso"));
  return { vagas, renovar };
}

// Depois que o pagamento entrou na licença do titular, leva os inclusos junto. Se quem pagou não é titular
// (é um acesso extra), não mexe em ninguém. Devolve quantos acessos foram renovados.
async function renovarInclusos(db, email) {
  const conta = ((await db.collection("licencas").doc(email).get()).data() || {}).conta;
  if (!conta) return 0;
  const u = (await db.collection("usuarios").doc(conta).get()).data();   // o titular é o usuário que dá nome à conta
  if (!u || u.admin !== true || u.conta !== conta || String(u.email || "").toLowerCase() !== email) return 0;
  const usuarios = (await db.collection("usuarios").where("conta", "==", conta).get()).docs.map((d) => d.data());
  return db.runTransaction(async (tx) => {
    const refT = db.collection("licencas").doc(email);
    const t = (await tx.get(refT)).data();
    const ls = (await tx.get(db.collection("licencas").where("conta", "==", conta))).docs.map((d) => ({ ...d.data(), email: d.id }));
    if (!t || !t.validaAte) return 0;
    const { vagas, renovar } = inclusosDoTitular(email, t, ls, usuarios);
    if (Object.keys(vagas).length) tx.set(refT, vagas, { merge: true });
    let n = 0;
    for (const e of renovar) {
      const l = ls.find((x) => x.email === e);
      if (l.validaAte && l.validaAte.toDate && l.validaAte.toDate() > t.validaAte.toDate()) continue;   // já vale por mais tempo
      tx.set(db.collection("licencas").doc(e), { plano: "incluso", conta, validaAte: t.validaAte, atualizadoEm: Timestamp.now(), quem: "incluso no plano do titular" }, { merge: true });
      n++;
    }
    return n;
  });
}

// O pagamento é do plano do titular ou de um acesso extra? Compara o endereço do link pago com os links do painel
// (plataforma/pagamento). "vistos" guarda os links já reconhecidos: parcela de um link que o dono trocou depois
// continua valendo. Link que não dá para reconhecer devolve "?" (o dono confere); cobrança feita à mão, sem link,
// só é extra se a descrição disser.
function tipoDoPagamento(idLink, link, descricao, links, vistos) {
  const fim = (u) => String(u || "").split(/[?#]/)[0].replace(/\/+$/, "").split("/").pop().toLowerCase();
  const pago = [fim(link && link.url), String(idLink || "").toLowerCase()].filter(Boolean);
  const bate = (u) => !!fim(u) && pago.includes(fim(u));
  const l = links || {};
  if (bate(l.linkAdicionalMensal) || bate(l.linkAdicionalAnual)) return "extra";
  if (bate(l.linkMensal) || bate(l.linkAnual)) return "titular";
  if (idLink && (vistos || {})[idLink]) return vistos[idLink];
  if (/adicional|extra/i.test(`${(link && link.name) || ""} ${descricao || ""}`)) return "extra";
  return idLink ? "?" : "titular";
}

// Acesso extra pago: qual acesso ele libera? Quem não é titular pagou o próprio. Titular pagando: só escolhe sozinho
// quando as 2 vagas inclusas já têm dono e sobra UM acesso na conta; senão devolve { motivo } e o dono escolhe.
function acessoDoExtra(email, titular, licencas, usuarios) {
  const min = (x) => String(x || "").toLowerCase();
  if (min(titular && titular.email) !== email) return { alvo: email };
  const t = (licencas || []).find((l) => l.email === email) || {};
  const inclusos = [t.inclusoEmail, t.inclusoEmail2].filter(Boolean);
  const cand = (usuarios || []).filter((u) => u.soPonto !== true && min(u.email).includes("@") && min(u.email) !== email && !inclusos.includes(min(u.email)))
    .map((u) => min(u.email)).filter((e) => !(licencas || []).some((l) => l.email === e && l.plano === "suspenso"));
  if (inclusos.length >= ACESSOS_INCLUSOS && cand.length === 1) return { alvo: cand[0] };
  return { motivo: "acesso extra pago pelo titular: digite o e-mail do acesso a liberar" + (cand.length ? ` (${cand.slice(0, 6).join(", ")})` : "") };
}

// Grava o recebimento (aparece em Financeiro do dono → Recebidos) JUNTO com a renovação da licença, uma vez por
// pagamento: o Asaas avisa "confirmado" e depois "recebido" do mesmo pagamento, e só o primeiro conta.
// Devolve { repetido } | { pendente } | { nova } (data até quando a licença passou a valer).
async function lancarPagamento(db, p) {
  const refRec = db.collection("financeiroDono").doc("recebimento_" + p.chave);
  const refPend = db.collection("financeiroDono").doc("asaasPendente_" + p.chave);
  return db.runTransaction(async (tx) => {
    if ((await tx.get(refRec)).exists) return { repetido: true };
    // p.alvo = acesso extra a liberar (pode ainda não ter licença); p.motivo = o dono precisa escolher
    const quem = p.alvo || p.email;
    const refLic = quem.includes("@") ? db.collection("licencas").doc(quem) : null;
    const lic = refLic ? (await tx.get(refLic)).data() : null;
    const motivo = p.motivo ? p.motivo : !refLic ? "pagamento sem e-mail do pagador" : !lic && !p.conta ? `e-mail sem licença no app: ${p.email}` : "";
    tx.set(refRec, { tipo: "recebimento", data: p.data, nome: p.nome || p.email || "pagador?", valor: p.valor, forma: p.forma, contratoId: "", obs: "Asaas (automático)" + (motivo ? " · conferir" : ""), em: Timestamp.now() });
    if (motivo) {
      tx.set(refPend, { tipo: "asaasPendente", motivo, email: p.motivo ? "" : p.email || "", nome: p.nome || p.email || "", valor: p.valor, dias: p.dias, pagamentoId: p.id, pagoEm: p.data, descricao: p.descricao || "", em: Timestamp.now() });
      return { pendente: motivo };
    }
    const agora = new Date();
    const base = lic && lic.validaAte && lic.validaAte.toDate && lic.validaAte.toDate() > agora ? lic.validaAte.toDate() : agora;
    const nova = new Date(base.getTime() + p.dias * 86400000);
    tx.set(refLic, {
      plano: p.dias === 365 ? "anual" : "mensal", validaAte: Timestamp.fromDate(nova), atualizadoEm: Timestamp.now(),
      quem: `Asaas · pagamento ${p.id} · ${p.valor.toFixed(2)}`, suspensa: false,
      ultimoPagamento: { id: p.id, valor: p.valor, em: p.data, forma: p.forma },
      ...(p.conta && !lic ? { conta: p.conta } : {}),
    }, { merge: true });
    return { nova };
  });
}

function registrar(opcoes) {
  const db = getFirestore();
  // aviso no celular do dono da plataforma (vem do index.js); nunca derruba o webhook
  const avisar = async (titulo, corpo) => { try { if (opcoes && opcoes.avisarDonos) await opcoes.avisarDonos(titulo, corpo); } catch (e) {} };
  const asaas = onRequest({ cors: false, timeoutSeconds: 60 }, async (req, res) => {
    if (req.method !== "POST") { res.status(405).send("use POST"); return; }
    const cfg = ((await db.collection("financeiroDono").doc("asaas").get()).data()) || {};
    const token = String(req.get("asaas-access-token") || "");
    if (!cfg.webhookToken || token !== String(cfg.webhookToken)) { res.status(401).send("token do webhook inválido"); return; }

    const ev = req.body || {};
    const pag = ev.payment || {};
    const evId = String(ev.id || `${pag.id || "sem-id"}:${ev.event || "evento"}`).replace(/[\/#?]/g, "_");
    const refEv = db.collection("financeiroDono").doc("asaas").collection("eventos").doc(evId);
    await refEv.set({ evento: ev.event || "", pagamento: pag.id || "", valor: Number(pag.value || 0), em: Timestamp.now(), bruto: JSON.stringify(ev).slice(0, 6000) });

    if (!["PAYMENT_RECEIVED", "PAYMENT_CONFIRMED"].includes(ev.event)) { res.status(200).send("evento ignorado"); return; }
    const valor = Number(pag.value || 0);
    if (!(valor > 0)) { res.status(200).send("sem valor"); return; }

    // e-mail do pagador: externalReference (link gerado com o e-mail) ou o cadastro do cliente no Asaas
    let email = String(pag.externalReference || "").trim().toLowerCase();
    let nomeCliente = "";
    if (!email.includes("@") && pag.customer && cfg.apiKey) {
      try {
        const base = cfg.sandbox ? "https://sandbox.asaas.com/api/v3" : "https://api.asaas.com/v3";
        const r = await fetch(`${base}/customers/${encodeURIComponent(pag.customer)}`, { headers: { access_token: String(cfg.apiKey), "User-Agent": "GerenteAgro" } });
        if (r.ok) { const c = await r.json(); email = String(c.email || "").trim().toLowerCase(); nomeCliente = c.name || ""; }
      } catch (e) { /* sem e-mail: cai em pendente */ }
    }
    // plano pelo valor: anual (R$ 800 / R$ 1.500) → 365 dias; mensal ou parcela → 30 dias
    const dias = valor >= 500 ? 365 : 30;
    // plano do titular ou acesso extra? (ver tipoDoPagamento)
    const idLink = String(pag.paymentLink || "").replace(/[^\w-]/g, "");
    let link = null;
    if (idLink && cfg.apiKey) {
      try {
        const base = cfg.sandbox ? "https://sandbox.asaas.com/api/v3" : "https://api.asaas.com/v3";
        const r = await fetch(`${base}/paymentLinks/${idLink}`, { headers: { access_token: String(cfg.apiKey), "User-Agent": "GerenteAgro" } });
        if (r.ok) link = await r.json();
      } catch (e) { /* sem resposta: decide pelo que tem */ }
    }
    const links = (await db.collection("plataforma").doc("pagamento").get()).data() || {};
    const tipo = tipoDoPagamento(idLink, link, pag.description, links, cfg.linksVistos);
    if (idLink && tipo !== "?" && (cfg.linksVistos || {})[idLink] !== tipo) await db.collection("financeiroDono").doc("asaas").set({ linksVistos: { [idLink]: tipo } }, { merge: true });
    let extra = {};
    if (tipo === "?") extra = { motivo: "não reconheci o link deste pagamento: confira se é plano ou acesso extra e digite o e-mail do acesso" };
    else if (tipo === "extra" && email.includes("@")) {
      const conta = ((await db.collection("licencas").doc(email).get()).data() || {}).conta;
      if (conta) {
        const [tit, us, ls] = await Promise.all([db.collection("usuarios").doc(conta).get(), db.collection("usuarios").where("conta", "==", conta).get(), db.collection("licencas").where("conta", "==", conta).get()]);
        extra = { conta, ...acessoDoExtra(email, tit.data(), ls.docs.map((d) => ({ ...d.data(), email: d.id })), us.docs.map((d) => d.data())) };
      }
    }
    const r = await lancarPagamento(db, { ...extra,
      chave: String(pag.id || evId).replace(/[\/#?]/g, "_"), id: String(pag.id || ""), email, nome: nomeCliente || String(pag.customer || ""), valor, dias,
      data: String(pag.paymentDate || pag.confirmedDate || pag.clientPaymentDate || new Date(Date.now() - 3 * 3600000).toISOString()).slice(0, 10),
      forma: { PIX: "Pix", BOLETO: "Boleto", CREDIT_CARD: "Cartão" }[pag.billingType] || "Pix", descricao: String(pag.description || ""),
    });
    if (r.repetido) { res.status(200).send("já processado"); return; }
    if (r.pendente) {
      await avisar("Pagamento recebido — conferir", `${nomeCliente || email || pag.customer || "pagador?"} · R$ ${valor.toFixed(2)} · ${r.pendente}`);
      res.status(200).send("pendente: " + r.pendente); return;
    }
    const nova = r.nova;
    // os acessos inclusos vencem junto; se falhar, o pagamento do titular já está gravado e o dono fica sabendo
    let juntos = "";
    const liberado = extra.alvo || email;
    try { const n = tipo === "extra" ? 0 : await renovarInclusos(db, email); if (n) juntos = ` · + ${n} acesso${n > 1 ? "s" : ""} incluso${n > 1 ? "s" : ""}`; }
    catch (e) { console.error("inclusos:", e); juntos = " · ⚠ confira os acessos inclusos no painel"; }
    await avisar("Pagamento recebido ✓", `${nomeCliente || email} · R$ ${valor.toFixed(2)} · ${tipo === "extra" ? `acesso extra (${liberado}) · ` : ""}${dias === 365 ? "anual" : "mensal"} · válido até ${nova.toLocaleDateString("pt-BR")}${juntos}`);
    res.status(200).send(`ok: ${liberado} até ${nova.toISOString().slice(0, 10)}`);
  });
  return { asaas };
}

module.exports = { registrar, inclusosDoTitular, renovarInclusos, lancarPagamento, tipoDoPagamento, acessoDoExtra };
