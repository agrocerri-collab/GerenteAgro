// Avisos do ponto dos funcionários (pedido do Daniel, 30/12/2026):
// quem esqueceu de bater a entrada, o almoço que passou da hora, quem completou a jornada
// e quem passou do limite de hora extra (esqueceu a saída). Serve à função vigiaDoPonto (servidor).
// O app tem a MESMA conta em agrocr-app.jsx (pendenciasDoPonto); o testar-contas.js confere as duas.

const LEI_5X2_INICIO = "2026-12-15", LEI_40H_INICIO = "2027-12-15";
const JORNADA_ANTIGA = { semana: 480, sabado: 240, domingo: 0 };
const num = (v) => { const n = Number(String(v == null ? "" : v).replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const p2 = (n) => String(n).padStart(2, "0");
const minDaHora = (h) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(h || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const fmtHM = (min) => { const m = Math.max(0, Math.round(num(min))); return `${Math.floor(m / 60)}h${p2(m % 60)}`; };

// o que vale quando a fazenda não mexeu na configuração
const AVISOS_PONTO_PADRAO = { ligado: true, batidas: true, entradaAte: "08:00", almocoAte: "12:30", almocoMax: 75, extraMax: 120 };
function regrasAvisoPonto(cfg) {
  const a = (cfg && cfg.avisos) || {};
  const r = { ...AVISOS_PONTO_PADRAO, ...a };
  r.almocoMax = num(r.almocoMax) > 0 ? num(r.almocoMax) : AVISOS_PONTO_PADRAO.almocoMax;
  r.extraMax = num(r.extraMax) > 0 ? num(r.extraMax) : AVISOS_PONTO_PADRAO.extraMax;
  return r;
}

function batidasValidas(lista) {
  const fora = new Set((lista || []).filter((b) => b && b.substitui).map((b) => b.substitui));
  return (lista || []).filter((b) => b && !fora.has(b.id) && !b.anula);
}
function escalaDoPonto(j) {
  if (j && j.escala) return j.escala;
  const x = j || {};
  return ["semana", "sabado", "domingo"].every((k) => x[k] == null || num(x[k]) === JORNADA_ANTIGA[k]) ? "lei" : "propria";
}
function jornadaDaLei(dia) {
  const d = String(dia || "");
  if (d < LEI_5X2_INICIO) return { semana: 480, sabado: 240, domingo: 0 };
  if (d < LEI_40H_INICIO) return { semana: 504, sabado: 0, domingo: 0 };
  return { semana: 480, sabado: 0, domingo: 0 };
}
function pascoaDoAno(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return `${ano}-${p2(mes)}-${p2(dia)}`;
}
function feriadoDoDia(dia, j) {
  j = j || {};
  if (Array.isArray(j.feriados) && j.feriados.includes(dia)) return true;
  if (j.semNacionais || !/^\d{4}-/.test(String(dia || ""))) return false;
  const ano = Number(String(dia).slice(0, 4));
  const fixos = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"].map((md) => `${ano}-${md}`);
  const p = new Date(pascoaDoAno(ano) + "T12:00:00Z"); p.setUTCDate(p.getUTCDate() - 2);
  return fixos.includes(dia) || p.toISOString().slice(0, 10) === dia;
}
function jornadaDoDia(dia, jornada) {
  const j0 = { ...JORNADA_ANTIGA, ...(jornada || {}) };
  if (feriadoDoDia(dia, j0)) return 0;
  const j = escalaDoPonto(jornada) === "lei" ? jornadaDaLei(dia) : j0;
  const w = new Date(dia + "T12:00:00Z").getUTCDay();
  return w === 0 ? num(j.domingo) : w === 6 ? num(j.sabado) : num(j.semana);
}

// Pendências do ponto de HOJE, na hora "agora" (minutos do dia). Uma linha por pessoa e por tipo:
//   semEntrada  — dia de trabalho, passou da hora da entrada e a pessoa (do cadastro) não bateu nada
//   semAlmoco   — trabalhando desde a entrada, jornada > 6 h e passou da hora de sair para o almoço
//   almocoLongo — saiu para o almoço e passou do tempo máximo sem bater a volta
//   jornada     — completou as horas do dia e não bateu a saída (dali para frente é hora extra)
//   extra       — passou do limite de hora extra: provavelmente esqueceu de bater a saída
function pendenciasDoPonto(batidas, cfg, dia, agoraMin) {
  const r = regrasAvisoPonto(cfg);
  const jor = jornadaDoDia(dia, { ...((cfg && cfg.jornada) || {}), feriados: (cfg && cfg.feriados) || [] });
  const doDia = batidasValidas((batidas || []).filter((b) => b && b.dia === dia));
  const porPessoa = new Map();
  for (const b of doDia) { if (!porPessoa.has(b.pessoaId)) porPessoa.set(b.pessoaId, []); porPessoa.get(b.pessoaId).push(b); }
  const nomes = new Map();
  for (const p of (cfg && cfg.pessoas) || []) nomes.set(p.id, p.nome);
  for (const b of doDia) if (!nomes.has(b.pessoaId)) nomes.set(b.pessoaId, b.pessoaNome || "?");
  const out = [];
  const add = (pessoaId, tipo, texto, desde) => out.push({ pessoaId, nome: nomes.get(pessoaId) || "?", tipo, texto, desde: desde || "" });
  // não bateu a entrada: só quem está no cadastro do ponto, ativo
  const entradaAte = minDaHora(r.entradaAte);
  if (jor > 0 && entradaAte != null && agoraMin >= entradaAte) {
    for (const p of (cfg && cfg.pessoas) || []) {
      if (!p || p.inativa || porPessoa.has(p.id)) continue;
      add(p.id, "semEntrada", `não bateu a entrada (até ${r.entradaAte})`);
    }
  }
  for (const [pessoaId, lista] of porPessoa) {
    const bs = lista.slice().sort((a, b) => (minDaHora(a.hora) || 0) - (minDaHora(b.hora) || 0));
    const ult = bs[bs.length - 1];
    if (!ult) continue;
    // minutos trabalhados até agora (o trecho aberto conta até este minuto)
    let aberto = null, total = 0;
    for (const b of bs) {
      const m = minDaHora(b.hora); if (m == null) continue;
      if (b.tipo === "entrada" || b.tipo === "volta_almoco") aberto = m;
      else if ((b.tipo === "saida" || b.tipo === "saida_almoco") && aberto != null) { total += Math.max(0, m - aberto); aberto = null; }
    }
    const trabalhando = ult.tipo === "entrada" || ult.tipo === "volta_almoco";
    if (trabalhando && aberto != null) total += Math.max(0, agoraMin - aberto);
    const almocoAte = minDaHora(r.almocoAte);
    const jaAlmocou = bs.some((b) => b.tipo === "saida_almoco");
    if (ult.tipo === "entrada" && !jaAlmocou && jor > 360 && almocoAte != null && agoraMin >= almocoAte && (minDaHora(ult.hora) || 0) < almocoAte) {
      add(pessoaId, "semAlmoco", `não bateu a saída para o almoço (até ${r.almocoAte}) · entrou ${ult.hora}`, ult.hora);
    }
    if (ult.tipo === "saida_almoco") {
      const fora = agoraMin - (minDaHora(ult.hora) || 0);
      if (fora >= r.almocoMax) add(pessoaId, "almocoLongo", `saiu para o almoço às ${ult.hora} e não bateu a volta (${fmtHM(fora)}, limite ${fmtHM(r.almocoMax)})`, ult.hora);
    }
    if (trabalhando && jor > 0) {
      if (total >= jor + r.extraMax) add(pessoaId, "extra", `passou do limite de ${fmtHM(r.extraMax)} de hora extra (${fmtHM(total)} trabalhadas) — esqueceu de bater a saída?`, String(jor + r.extraMax));
      else if (total >= jor) add(pessoaId, "jornada", `completou a jornada de ${fmtHM(jor)} — bater a saída (passando disso é hora extra)`, String(jor));
    }
  }
  return out;
}

module.exports = { AVISOS_PONTO_PADRAO, regrasAvisoPonto, pendenciasDoPonto, jornadaDoDia, batidasValidas, minDaHora, fmtHM };
