// Fazenda modelo do GerenteAgro a partir da Gisata (AgroCR), com os dados LIMPOS (Daniel 28/11/2026).
// Lê a Gisata no AgroCR (só leitura), troca nomes de pessoas e fornecedores por exemplos, tira notas fiscais,
// CNPJ, histórico, avisos, funcionários e fotos, e monta uma "cópia limpa".
//
//   node modelo-da-gisata.js                    → só mostra o que faria (não grava nada)
//   node modelo-da-gisata.js --plataforma       → grava a cópia limpa em plataforma/modelo (fazenda de exemplo do cliente novo)
//   node modelo-da-gisata.js --fazenda-modelo   → grava na Fazenda Modelo da conta administrativa (edita no lugar)
//   ... --apagar-antigos                        → junto com --fazenda-modelo: tira da Fazenda Modelo o que era do exemplo antigo
const fs = require("fs");
const raiz = "C:/Users/DANIEL CERRI/Desktop/app agrocr/ferramentas/cli/node_modules/firebase-tools";
const { configstore } = require(raiz + "/lib/configstore"); const auth = require(raiz + "/lib/auth");
const ARG = process.argv.slice(2);
const GRAVAR_PLAT = ARG.includes("--plataforma"), GRAVAR_FAZ = ARG.includes("--fazenda-modelo"), APAGAR = ARG.includes("--apagar-antigos");
const ORIGEM = { proj: "agrocr-campo", fid: "mt2v3wcppx3f7" };   // Gisata
const DESTINO = { proj: "gerenteagro", fid: "modelo-k19ms4wsia8i" };  // Fazenda Modelo (exemplo) da conta administrativa
const LISTAS = ["almoxarifado", "chuvas", "compras", "custos", "entregas", "execucoes", "lavoura", "manutencoes", "maquinas", "recomendacoes", "visitas"];
const ARQUIVOS = ["kml", "programas"];
const SAFRA = "2026/2027";

const v = (f) => { if (!f) return undefined; const k = Object.keys(f)[0]; const x = f[k]; if (k === "integerValue") return Number(x); if (k === "doubleValue") return Number(x); if (k === "arrayValue") return (x.values || []).map(v); if (k === "mapValue") return Object.fromEntries(Object.entries(x.fields || {}).map(([a, b]) => [a, v(b)])); if (k === "nullValue") return null; if (k === "timestampValue") return x; return x; };
const rest = (x) => x === null || x === undefined ? { nullValue: null } : typeof x === "boolean" ? { booleanValue: x } : typeof x === "number" ? (Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x }) : typeof x === "string" ? { stringValue: x } : Array.isArray(x) ? { arrayValue: { values: x.map(rest) } } : { mapValue: { fields: Object.fromEntries(Object.entries(x).map(([a, b]) => [a, rest(b)])) } };
const campos = (o) => rest(o).mapValue.fields;

(async () => {
  const t = await auth.getAccessToken(configstore.get("tokens").refresh_token, []);
  const H = { Authorization: "Bearer " + t.access_token, "Content-Type": "application/json" };
  const base = (p) => `https://firestore.googleapis.com/v1/projects/${p}/databases/(default)/documents`;
  async function listar(p, caminho) { let out = [], tok = ""; do { const r = await (await fetch(`${base(p)}/${caminho}?pageSize=300${tok ? "&pageToken=" + tok : ""}`, { headers: H })).json(); if (r.error) throw new Error(caminho + ": " + r.error.message); out = out.concat((r.documents || []).map((d) => ({ id: d.name.split("/").pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([a, b]) => [a, v(b)])) }))); tok = r.nextPageToken || ""; } while (tok); return out; }
  async function doc(p, caminho) { const r = await (await fetch(`${base(p)}/${caminho}`, { headers: H })).json(); if (r.error) return null; return Object.fromEntries(Object.entries(r.fields || {}).map(([a, b]) => [a, v(b)])); }

  // ---------- 1) lê a Gisata ----------
  const faz = await doc(ORIGEM.proj, `fazendas/${ORIGEM.fid}`);
  const dados = {};
  for (const c of LISTAS) dados[c] = (await listar(ORIGEM.proj, `fazendas/${ORIGEM.fid}/${c}`)).filter((d) => !d.safra || d.safra === SAFRA);
  const arqs = {};
  for (const a of ARQUIVOS) { const d = await doc(ORIGEM.proj, `fazendas/${ORIGEM.fid}/arquivos/${a}`); if (d) arqs[a] = d; }
  // nomes que precisam sumir: pessoas (de quem lançou), fornecedores e emitentes das notas
  const pessoas = new Set(), forn = new Set();
  const CAMPOS_PESSOA = ["quem", "operador", "recomendadoPor", "tecnico", "motorista", "responsavel", "autor", "nomeUsuario", "aplicadoPor", "conferidoPor"];
  for (const lista of Object.values(dados)) for (const d of lista) for (const k of CAMPOS_PESSOA) if (typeof d[k] === "string" && d[k].trim()) pessoas.add(d[k].trim());
  for (const h of await listar(ORIGEM.proj, `fazendas/${ORIGEM.fid}/historico`)) if (h.quem) pessoas.add(String(h.quem).trim());
  for (const f of await listar(ORIGEM.proj, `fazendas/${ORIGEM.fid}/funcionarios`)) if (f.nome) pessoas.add(String(f.nome).trim());
  for (const n of await listar(ORIGEM.proj, `fazendas/${ORIGEM.fid}/notas`)) if (n.emitente) forn.add(String(n.emitente).trim());
  for (const lista of Object.values(dados)) for (const d of lista) for (const k of ["fornecedor", "fornecedorNome", "emitente"]) if (typeof d[k] === "string" && d[k].trim()) forn.add(d[k].trim());
  // primeiro nome sozinho também (ex.: "Rubinho", "Rubens") — só nomes de gente, com 4+ letras
  for (const p of [...pessoas]) { if (/@/.test(p)) continue; const pn = p.split(/\s+/)[0]; if (pn.length >= 4) pessoas.add(pn); }
  pessoas.add(String(faz.produtor || "").trim());
  const letras = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"; const mapaForn = new Map();
  const fornGenerico = (n) => { const k = String(n).trim().toUpperCase(); if (!mapaForn.has(k)) mapaForn.set(k, `Fornecedor ${letras[mapaForn.size % 26]}${mapaForn.size >= 26 ? Math.floor(mapaForn.size / 26) : ""} (exemplo)`); return mapaForn.get(k); };
  const rotuloPessoa = (k) => (/operador|aplicado|motorista/i.test(k) ? "Operador (exemplo)" : /recomendado|tecnico/i.test(k) ? "Agrônomo (exemplo)" : "Equipe (exemplo)");
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const nomesOrdenados = [...pessoas].filter((x) => x && x.length >= 3).sort((a, b) => b.length - a.length);
  const fornOrdenados = [...forn].filter(Boolean).sort((a, b) => b.length - a.length);
  const TIRAR = new Set(["cnpj", "cnpjEmitente", "cpf", "placa", "chassi", "renavam", "ie", "inscricao", "telefone", "email", "fornecedorId", "notaId", "notaIds", "chaveNfe", "chave", "xml", "pdf", "audioB64", "audios", "img", "foto", "fiscal", "conta", "criadoPor", "copiadoDe", "copiaParaVideo"]);
  let trocas = 0;
  function limparTexto(s) {
    let x = s;
    if (/^data:/.test(x) || /^foto:/.test(x)) return null;
    x = x.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, () => { trocas++; return "Equipe (exemplo)"; });
    for (const n of nomesOrdenados) { if (/@/.test(n)) continue; const re = new RegExp(`(^|[^\\p{L}])${esc(n)}(?=$|[^\\p{L}])`, "giu"); x = x.replace(re, (m, a) => { trocas++; return a + "Equipe (exemplo)"; }); }
    for (const f of fornOrdenados) { const re = new RegExp(esc(f), "gi"); x = x.replace(re, () => { trocas++; return fornGenerico(f); }); }
    // nomes das fazendas e do grupo (rateio de barter, transferências): a própria vira "Fazenda Modelo", as irmãs viram vizinhas
    x = x.replace(/Fazenda Gisata|\bGisata\b/gi, () => { trocas++; return "Fazenda Modelo"; });
    x = x.replace(/Fazenda (Calif[oó]rnia|Solo Rico|Boa Sorte|Fazendinha)|\b(Calif[oó]rnia|Solo Rico|Boa Sorte|Fazendinha)\b/gi, () => { trocas++; return "Fazenda vizinha (exemplo)"; });
    x = x.replace(/Grupo AgroCRD|\bAgroCRD\b/gi, () => { trocas++; return "Grupo (exemplo)"; });
    return x;
  }
  function limpar(o, chave) {
    if (Array.isArray(o)) { const l = o.map((x) => limpar(x)).filter((x) => x !== null && x !== undefined); return l; }
    if (o && typeof o === "object") {
      const r = {};
      for (const [k, x] of Object.entries(o)) {
        if (TIRAR.has(k)) continue;
        if (k === "fotos") continue;
        if (CAMPOS_PESSOA.includes(k) && typeof x === "string") { r[k] = x.trim() ? rotuloPessoa(k) : x; continue; }
        if (["fornecedor", "fornecedorNome", "emitente"].includes(k) && typeof x === "string") { r[k] = x.trim() ? fornGenerico(x) : x; continue; }
        const y = limpar(x, k); if (y !== null && y !== undefined) r[k] = y;
      }
      return r;
    }
    if (typeof o === "string") return limparTexto(o);
    return o;
  }
  const limpo = {};
  for (const [c, l] of Object.entries(dados)) limpo[c] = l.map((d) => limpar(d));
  const fazLimpa = limpar({ talhoes: faz.talhoes || [], pluviometros: faz.pluviometros || [], produtividade: faz.produtividade || null, precoSacaCusto: faz.precoSacaCusto || null, niveis: faz.niveis || null, fungicidas: faz.fungicidas || null, municipio: faz.municipio || "" });
  const arqLimpos = {}; for (const [a, d] of Object.entries(arqs)) arqLimpos[a] = { valor: d.valor, formato: d.formato || "json" };
  const copia = { origem: "fazenda real do Tocantins, dados limpos", em: new Date().toISOString(), safra: SAFRA, fazenda: fazLimpa, listas: limpo, arquivos: arqLimpos };
  const texto = JSON.stringify(copia);
  // conferência: nenhum nome de pessoa ou fornecedor sobrou
  const sobrou = [...nomesOrdenados.filter((n) => !/@/.test(n) && n.length >= 4), ...fornOrdenados].filter((n) => new RegExp(`(^|[^\\p{L}])${esc(n)}(?=$|[^\\p{L}])`, "iu").test(texto.replace(/Fornecedor [A-Z]\d* \(exemplo\)/g, "")));
  const emails = (texto.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) || []);
  fs.writeFileSync("C:/Users/DANIEL CERRI/Desktop/app agrocr/ferramentas/copia-modelo-gisata-limpa.json", JSON.stringify(copia, null, 1));
  console.log(`Gisata lida e limpa · ${Math.round(texto.length / 1024)} KB · ${trocas} trocas de nome em textos`);
  console.log("listas:", Object.entries(limpo).map(([c, l]) => `${c}=${l.length}`).join(" "), "· arquivos:", Object.keys(arqLimpos).join(","));
  console.log(`talhões ${fazLimpa.talhoes.length} · pluviômetros ${fazLimpa.pluviometros.length} · fornecedores trocados ${mapaForn.size} · pessoas conhecidas ${nomesOrdenados.length}`);
  console.log("CONFERÊNCIA — nomes que sobraram:", sobrou.length ? sobrou.join(", ") : "nenhum", "· e-mails que sobraram:", emails.length ? emails.join(", ") : "nenhum");
  if (sobrou.length || emails.length) { console.log("NÃO grava: ainda tem nome real."); return; }

  async function commit(writes, rotulo) {
    for (let i = 0; i < writes.length; i += 400) {
      const r = await fetch(`https://firestore.googleapis.com/v1/projects/gerenteagro/databases/(default)/documents:commit`, { method: "POST", headers: H, body: JSON.stringify({ writes: writes.slice(i, i + 400) }) });
      if (!r.ok) throw new Error(rotulo + ": " + (await r.text()).slice(0, 300));
    }
  }
  const nomeDoc = (c) => `projects/gerenteagro/databases/(default)/documents/${c}`;

  // ---------- 2) plataforma/modelo: fazenda de exemplo de cada cliente novo ----------
  const plat = await doc("gerenteagro", "plataforma/modelo");
  console.log(`\nplataforma/modelo hoje: ${plat ? Object.keys(plat).join(",") : "(não existe)"} → passa a ter a cópia limpa (${Math.round(texto.length / 1024)} KB), talhões e mapa da Gisata`);
  if (GRAVAR_PLAT) {
    await commit([{ update: { name: nomeDoc("plataforma/modelo"), fields: campos({ dados: texto, talhoes: JSON.stringify(fazLimpa.talhoes.map((x) => ({ id: x.id, nome: x.nome, areaHa: x.areaHa }))), kml: arqLimpos.kml ? arqLimpos.kml.valor : "", origem: copia.origem, atualizadoEm: copia.em }) }, updateMask: { fieldPaths: ["dados", "talhoes", "kml", "origem", "atualizadoEm"] } }], "plataforma");
    console.log("✓ plataforma/modelo gravado");
  }

  // ---------- 3) Fazenda Modelo da conta administrativa (edita no lugar) ----------
  const alvo = await doc(DESTINO.proj, `fazendas/${DESTINO.fid}`);
  if (!alvo) { console.log("Fazenda Modelo não encontrada:", DESTINO.fid); return; }
  const antigos = {};
  for (const c of [...LISTAS, "funcionarios", "ponto", "combustivel", "colheita"]) {
    const atuais = await listar(DESTINO.proj, `fazendas/${DESTINO.fid}/${c}`);
    const novos = new Set((limpo[c] || []).map((d) => d.id));
    antigos[c] = atuais.filter((d) => !novos.has(d.id)).map((d) => d.id);
  }
  const nAnt = Object.values(antigos).reduce((s, l) => s + l.length, 0);
  console.log(`\nFazenda Modelo (${alvo.nome}) hoje: ${(alvo.talhoes || []).length} talhões, safra ${alvo.safraAtual}. Vai receber ${Object.values(limpo).reduce((s, l) => s + l.length, 0)} documentos da Gisata limpa, ${fazLimpa.talhoes.length} talhões e safra ${SAFRA}.`);
  console.log(`Do exemplo antigo ficam ${nAnt} documentos (${Object.entries(antigos).filter(([, l]) => l.length).map(([c, l]) => `${c}=${l.length}`).join(" ")})${APAGAR ? " → SERÃO APAGADOS" : " — continuam lá (use --apagar-antigos para tirar)"}`);
  if (GRAVAR_FAZ) {
    const safras = [...new Set([...(alvo.safras || []), SAFRA])];
    const fz = { talhoes: fazLimpa.talhoes, pluviometros: fazLimpa.pluviometros, safraAtual: SAFRA, safras, ...(fazLimpa.produtividade ? { produtividade: fazLimpa.produtividade } : {}), ...(fazLimpa.precoSacaCusto ? { precoSacaCusto: fazLimpa.precoSacaCusto } : {}), ...(fazLimpa.niveis ? { niveis: fazLimpa.niveis } : {}), ...(fazLimpa.fungicidas ? { fungicidas: fazLimpa.fungicidas } : {}) };
    const writes = [{ update: { name: nomeDoc(`fazendas/${DESTINO.fid}`), fields: campos(fz) }, updateMask: { fieldPaths: Object.keys(fz) } }];
    for (const [c, l] of Object.entries(limpo)) for (const d of l) { const { id, ...resto } = d; writes.push({ update: { name: nomeDoc(`fazendas/${DESTINO.fid}/${c}/${id}`), fields: campos(resto) } }); }
    for (const [a, d] of Object.entries(arqLimpos)) writes.push({ update: { name: nomeDoc(`fazendas/${DESTINO.fid}/arquivos/${a}`), fields: campos(d) } });
    if (APAGAR) for (const [c, l] of Object.entries(antigos)) for (const id of l) writes.push({ delete: nomeDoc(`fazendas/${DESTINO.fid}/${c}/${id}`) });
    await commit(writes, "fazenda modelo");
    console.log(`✓ Fazenda Modelo atualizada: ${writes.length} gravações${APAGAR ? ` (inclui ${nAnt} apagados do exemplo antigo)` : ""}`);
  }
})().catch((e) => { console.error("ERRO:", e.message); process.exit(1); });
