// GerenteAgro: lista de onde veio cada cliente e quem indicou (só leitura; não mostra e-mail, CPF nem telefone).
// Uso: ferramentas\node\node.exe ferramentas\lista-indicacoes.js
const raiz = "C:/Users/DANIEL CERRI/Desktop/app agrocr/ferramentas/cli/node_modules/firebase-tools";
const { configstore } = require(raiz + "/lib/configstore"); const auth = require(raiz + "/lib/auth");
const v = (f) => (f ? (f.stringValue ?? f.booleanValue ?? f.timestampValue ?? f.doubleValue ?? f.integerValue ?? null) : null);
(async () => {
  const t = await auth.getAccessToken(configstore.get("tokens").refresh_token, []);
  const base = "https://firestore.googleapis.com/v1/projects/gerenteagro/databases/(default)/documents/";
  const lerTudo = async (col, campos) => {
    let docs = [], pg = "";
    do {
      const r = await (await fetch(base + col + "?pageSize=300&" + campos.map((c) => "mask.fieldPaths=" + c).join("&") + (pg ? "&pageToken=" + encodeURIComponent(pg) : ""), { headers: { Authorization: "Bearer " + t.access_token } })).json();
      if (r.error) throw new Error(r.error.message);
      docs = docs.concat(r.documents || []); pg = r.nextPageToken || "";
    } while (pg);
    return docs.map((d) => ({ id: d.name.split("/").pop(), f: d.fields || {} }));
  };
  const us = await lerTudo("usuarios", ["nome", "admin", "conta", "ondeConheceu", "ondeDetalhe", "criadoEm", "cidade", "uf"]);
  const ls = await lerTudo("licencas", ["plano", "conta", "validaAte", "inclusoEmail"]);
  const tit = us.filter((u) => v(u.f.admin) === true && v(u.f.conta) === u.id);
  const linhas = tit.map((u) => {
    const lic = ls.filter((l) => (v(l.f.conta) === u.id) && !["teste7", "incluso", "suspenso"].includes(v(l.f.plano)));
    const venc = lic.length ? new Date(Math.max(...lic.map((l) => +new Date(v(l.f.validaAte))))) : null;
    const teste = ls.filter((l) => v(l.f.conta) === u.id && v(l.f.plano) === "teste7" && new Date(v(l.f.validaAte)) > new Date());
    return { em: String(v(u.f.criadoEm) || "").slice(0, 10), nome: v(u.f.nome), cidade: [v(u.f.cidade), v(u.f.uf)].filter(Boolean).join("-"), onde: v(u.f.ondeConheceu) || "(sem resposta)", quem: v(u.f.ondeDetalhe) || "", sit: lic.length ? (venc > new Date() ? "assinante" : "VENCIDO") + " (" + v(lic[0].f.plano) + " até " + venc.toISOString().slice(0, 10) + ")" : teste.length ? "em teste" : "teste vencido" };
  }).sort((a, b) => a.em.localeCompare(b.em));
  linhas.forEach((l) => console.log([l.em, l.nome, l.cidade, l.onde, l.quem, l.sit].join(" | ")));
  console.log(linhas.length + " titulares");
})().catch((e) => { console.error("ERRO:", e.message); process.exit(1); });
