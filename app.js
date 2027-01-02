/* Vero -- controlo financeiro da casa. Local-first: nada sai deste aparelho.
   Decisoes de arquitectura e as cicatrizes que as pagaram:

   1. DINHEIRO EM CENTIMOS INTEIROS. Nunca float. 0.1+0.2 nao da 0.3 em
      binario, e num livro de contas isso vira um centimo que ninguem explica.
   2. DATAS NO DIA LOCAL, nunca toISOString(). Depois da meia-noite em BRT o
      toISOString() devolve o dia seguinte em UTC, e um gasto da noite cai no
      dia errado -- precisamente o dia em que ele olha para o limite.
   3. UMA SO FUNCAO CALCULA (calc). Nenhuma tela soma um total proprio. Numero
      que diverge entre duas telas derruba a confianca no painel inteiro.
   4. O QUE TENHO A RECEBER NUNCA ENTRA NO QUE SOBROU. Quase metade de quem
      emprestou ainda nao pediu de volta (LendingTree 2021). Contar com esse
      dinheiro e gastar o que talvez nao volte.
   5. DEGRADAR, NUNCA PARTIR. Se o armazenamento do navegador falhar (janela
      privada, dados bloqueados), o app funciona em memoria e DIZ que esta a
      funcionar em memoria. Nunca morre em silencio.
   6. DESFAZER VENCE CONFIRMAR. Nenhum dialogo a perguntar "tem certeza?".
*/

'use strict';

// ── armazenamento ────────────────────────────────────────────────────────────

const CHAVE = 'casa.v1';
// Sobe junto com CACHE em sw.js; a prova confere os dois.
const VERSAO = 107;
let soMemoria = false;

const VAZIO = {
  v: 1,
  lancamentos: [],
  contas: [],
  emprestimos: [],
  categorias: [],
  agenda: [],
  config: { folga: 0.10, redondo: 500, limite: null, copia: null, oculto: false, tema: '' }
};

function carregar() {
  try {
    const bruto = localStorage.getItem(CHAVE);
    if (!bruto) return estrutura();
    const lido = JSON.parse(bruto);
    // v77: lista que não é lista (ou dado que não é um objeto) conta como ilegível. Antes abria vazio
    // e o próximo salvamento passava por cima do original.
    if (!lido || typeof lido !== 'object' || Array.isArray(lido) || ['lancamentos', 'contas', 'emprestimos', 'categorias', 'agenda'].some(function (k) { return lido[k] !== undefined && !Array.isArray(lido[k]); })) throw new Error('formato');
    return estrutura(lido);
  } catch (e) {
    // Dados ilegiveis valem menos que um app que abre: nao apagamos nada,
    // passamos a memoria e avisamos na tela.
    soMemoria = true;
    return estrutura();
  }
}

// Ler o contrato, nunca a memoria: campo que falta nasce com valor, para uma
// versao antiga dos dados nao rebentar numa tela.
function estrutura(d) {
  // ⚠️ As listas nascem aqui, nunca as do VAZIO: partilhadas, o que se lançava na primeira
  // abertura ficava no molde e voltava a aparecer depois de sair da conta.
  const s = Object.assign({}, VAZIO, d || {});
  s.lancamentos = Array.isArray(d && d.lancamentos) ? d.lancamentos : [];
  s.contas      = Array.isArray(d && d.contas) ? d.contas : [];
  s.emprestimos = Array.isArray(d && d.emprestimos) ? d.emprestimos : [];
  s.categorias  = Array.isArray(d && d.categorias) ? d.categorias : [];
  s.agenda      = Array.isArray(d && d.agenda) ? d.agenda : [];
  s.config     = Object.assign({}, VAZIO.config, s.config || {});
  return s;
}

let S = carregar();
/* v81 (revisão de 05/12): até a v80 a folha abria JÁ ouvindo. Na v81 ela abre calada (L1.4). Quem chega da
   v80 com dados (e nunca escolheu) recebe um aviso na folha, até 3 vezes, com "Abrir sempre ouvindo" a um
   toque. App novo: sem aviso. S.config só vive neste aparelho. */
const AVISO_MICROFONE_VEZES = 3;
if (S.config.ouvirAoAbrir === undefined) {
  if (S.lancamentos.length) S.config.avisoMicrofone = 0;
  S.config.ouvirAoAbrir = false;
}

function guardar() {
  if (window.veroAoGuardar) window.veroAoGuardar();
  if (soMemoria) return;
  try {
    localStorage.setItem(CHAVE, JSON.stringify(S));
  } catch (e) {
    soMemoria = true;
    desenhar();
  }
}

// Pedir ao navegador para nao despejar estes dados quando o aparelho aperta.
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persisted().then(function (ok) { if (!ok) navigator.storage.persist(); });
}

// ── dinheiro e datas ─────────────────────────────────────────────────────────

function p2(n) { return String(n).padStart(2, '0'); }
function iso(d) { return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
function hoje() { return iso(new Date()); }
function mesDe(data) { return String(data).slice(0, 7); }
function diaDe(data) { return Number(String(data).slice(8, 10)); }

function diasNoMes(mes) {
  const a = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7));
  return new Date(a, m, 0).getDate();   // dia 0 do mes seguinte = ultimo deste
}
function diasRestantes() {
  const h = hoje();
  return Math.max(1, diasEntre(h, cicloDe(h).ate) + 1);
}
function dataMais(dias) {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return iso(d);
}

/* ── O MÊS COMEÇA QUANDO O SALÁRIO CAI (11/11, pedido dele) ─────────────────────────────
   "o mês ele vai começar a partir de quando ela recebe ... dia 5, só que tem vez que o dia
   5 não cai no dia útil ... se ele tiver como calcular o dia útil que vai receber". Lente:
   o fechamento da fatura do cartão, um "mês" que não começa no dia 1. A Ana recebe no 5º
   dia útil: de segunda a sexta, sem os feriados nacionais que o Vero já calcula. Sábado
   fica de fora (ele não sabia dizer; cada mês pode ser corrigido à mão). Desligado, o
   ciclo É o mês do calendário, e tudo fica exatamente como era: as provas antigas são a
   prova disso. Fica em S.config.ciclo = { ligado, corrigido: { 'AAAA-MM': 'AAAA-MM-DD' } }. */
const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function cicloLigado() { return !!(S.config.ciclo && S.config.ciclo.ligado); }
function quintoDiaUtil(mes) {
  const a = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7)), fim = diasNoMes(mes);
  let n = 0, d = 0, data = mes + '-01';
  while (n < 5 && d < fim) {
    d++; data = mes + '-' + p2(d);
    const w = new Date(a, m - 1, d).getDay();
    if (w === 0 || w === 6 || feriadoEm(data)) continue;
    n++;
  }
  return data;
}
function salarioCorrigido(mes) { const c = S.config.ciclo && S.config.ciclo.corrigido; return (c && c[mes]) || ''; }
/* v81 (L1.6, plano profissional): o 5º dia útil deixou de ser o único jeito de receber. O ciclo aceita
   dia X do mês, 5º dia útil, último dia útil, quinzenal (dois dias) e semanal (dia da semana). Quem
   recebe por dia ou sem dia certo fica com o mês do calendário (ciclo desligado). Sem `tipo` gravado
   (quem ligou antes da v81) é o 5º dia útil de sempre: nada muda para ele. Só neste aparelho. */
function tipoDoCiclo() { const c = S.config.ciclo || {}; return ['quinto-util', 'dia', 'ultimo-util', 'quinzenal', 'semanal'].indexOf(c.tipo) >= 0 ? c.tipo : 'quinto-util'; }
function cicloMensal() { return ['quinto-util', 'dia', 'ultimo-util'].indexOf(tipoDoCiclo()) >= 0; }
function ultimoDiaUtil(mes) {
  const a = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7));
  for (let d = diasNoMes(mes); d > 1; d--) {
    const data = mes + '-' + p2(d), w = new Date(a, m - 1, d).getDay();
    if (w !== 0 && w !== 6 && !feriadoEm(data)) return data;
  }
  return mes + '-01';
}
function diaCerto(mes, dia) { return mes + '-' + p2(Math.min(Math.max(1, Number(dia) || 1), diasNoMes(mes))); }
function pagamentoDoMes(mes) {
  const c = S.config.ciclo || {}, t = tipoDoCiclo();
  return t === 'dia' ? diaCerto(mes, c.dia) : t === 'ultimo-util' ? ultimoDiaUtil(mes) : quintoDiaUtil(mes);
}
function diaDoSalario(mes) { return salarioCorrigido(mes) || pagamentoDoMes(mes); }
function vespera(data) { const x = dataDe(data); return iso(new Date(x.getFullYear(), x.getMonth(), x.getDate() - 1)); }
function dataCurta(data) { return diaDe(data) + ' ' + MESES_CURTOS[Number(data.slice(5, 7)) - 1]; }
/** O período que contém `data`. `mes` é o mês em que o ciclo abre (o do salário). */
function cicloDe(data) {
  let mes = mesDe(data);
  if (!cicloLigado()) return { de: mes + '-01', ate: mes + '-' + p2(diasNoMes(mes)), mes: mes, nome: MESES[Number(mes.slice(5, 7)) - 1] + ' de ' + mes.slice(0, 4) };
  const t = tipoDoCiclo(), c = S.config.ciclo;
  if (t === 'semanal') {
    // da última vez que caiu o dia da semana (hoje incluído) até a véspera da próxima
    const x = dataDe(data), w = Math.min(6, Math.max(0, Number(c.semana) || 0));
    const de = iso(new Date(x.getFullYear(), x.getMonth(), x.getDate() - ((x.getDay() - w + 7) % 7)));
    const y = dataDe(de), ate = iso(new Date(y.getFullYear(), y.getMonth(), y.getDate() + 6));
    return { de: de, ate: ate, mes: mesDe(de), nome: dataCurta(de) + ' a ' + dataCurta(ate) };
  }
  if (t === 'quinzenal') {
    const ds = (Array.isArray(c.dias) ? c.dias : [5, 20]).map(Number).filter(function (n) { return n >= 1 && n <= 31; }).sort(function (a, b) { return a - b; });
    const a = ds[0] || 5, b = ds[1] && ds[1] !== a ? ds[1] : Math.min(28, a + 15);
    const A = diaCerto(mes, a), B = diaCerto(mes, b);
    let de, ate;
    if (data >= B) { de = B; ate = vespera(diaCerto(mesSeguinte(mes), a)); }
    else if (data >= A) { de = A; ate = vespera(B); }
    else { de = diaCerto(mesSomado(mes, -1), b); ate = vespera(A); }
    return { de: de, ate: ate, mes: mesDe(de), nome: dataCurta(de) + ' a ' + dataCurta(ate) };
  }
  if (data < diaDoSalario(mes)) mes = mesSomado(mes, -1);
  const de = diaDoSalario(mes), ate = vespera(diaDoSalario(mesSeguinte(mes)));
  return { de: de, ate: ate, mes: mes, nome: dataCurta(de) + ' a ' + dataCurta(ate) };
}
/** "salário" quando o dinheiro cai uma vez por mês; "pagamento" na semana e na quinzena. */
function nomeDoPagamento() { return cicloMensal() ? 'salário' : 'pagamento'; }
function rotuloDoMes() { return cicloLigado() ? 'Desde o ' + nomeDoPagamento() : 'No mês'; }
/* v81 (L1.5/L1.6): como a pessoa recebe ('dia', 'semana', 'quinzena', 'mes', 'varia' ou '' = não disse).
   Só neste aparelho (S.config não vai ao banco). Quem ligou o ciclo antes da v81 e nunca respondeu
   recebe uma vez por mês: é o que o ciclo dele já dizia. */
function recebe() {
  const r = S.config.recebe;
  if (['dia', 'semana', 'quinzena', 'mes', 'varia'].indexOf(r) >= 0) return r;
  return cicloLigado() ? (tipoDoCiclo() === 'semanal' ? 'semana' : tipoDoCiclo() === 'quinzenal' ? 'quinzena' : 'mes') : '';
}
/** Já entrou dinheiro no ciclo (ou a pessoa disse que recebe por dia)? Só aí cabe a Contenção. */
function rendaJaEntrou(n) { return (n && n.entradas > 0) || recebe() === 'dia'; }

/** Centimos -> partes, para o numero poder ser grande e os centimos pequenos. */
function partes(c) {
  const neg = c < 0;
  const a = Math.abs(Math.round(c));
  const inteiro = Math.floor(a / 100).toLocaleString('pt-BR');
  return { sinal: neg ? '−' : '', inteiro: inteiro, cent: p2(a % 100) };
}
function dinheiroReal(c) {
  const p = partes(c);
  return p.sinal + 'R$ ' + p.inteiro + ',' + p.cent;
}
/* Esconder os valores vive aqui, num só sítio, para nenhuma tela o esquecer.
   Mecanismo do Vero de 10/09: ele abre o app na rua, entre entregas. */
function dinheiro(c) {
  return S.config.oculto ? 'R$ ••••' : dinheiroReal(c);
}
/* v82 (L2.0, a régua): numa frase que quebra linha, o "R$" e o número ficam juntos.
   Só muda ONDE a linha quebra: o texto, o valor e a conta são os mesmos. Recebe HTML já escapado. */
function valorInteiro(html) {
  return String(html).replace(/−?R\$ (?:••••|[\d.]+(?:,\d{2})?)/g, function (v) { return '<span class="sem-quebra">' + v + '</span>'; });
}
function numeroGrande(c, real) {
  if (S.config.oculto && !real) return '<span class="moeda">R$</span>••••';
  const p = partes(c);
  return '<span class="moeda">R$</span>' + p.sinal + p.inteiro + '<span class="cent">,' + p.cent + '</span>';
}
function numeroMedio(c) {
  return numeroGrande(c);
}
function porExtensoData(data) {
  const d = diaDe(data), m = Number(mesDe(data).slice(5, 7));
  return p2(d) + '/' + p2(m);
}
function id() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function esc(t) {
  return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
  });
}

// ── de quem são os números ───────────────────────────────────────────────────

/* Mecanismo do Vero de 11/09: Total ou uma carteira. Até 03/11 eram duas vagas fixas
   ('sas' e 'ela'); agora são as carteiras da casa, quantas houver. O filtro fica aqui,
   antes de calc(), para as quatro telas continuarem a somar pela mesma função. Sem conta
   ligada não há carteiras, logo a tela mostra tudo. */
const K_VISTA = 'vero.vista';
let verConta = (function () {
  try { return localStorage.getItem(K_VISTA) || 'todos'; } catch (e) { return 'todos'; }
})();

function haContas() { return !!(window.veroLigado && window.veroLigado()); }
function minhaVaga() { return window.veroMinhaVaga ? window.veroMinhaVaga() : 'sas'; }
function carteiras() { return window.veroCarteiras ? window.veroCarteiras() : []; }
function contaVista() {
  if (!haContas() || verConta === 'todos') return 'todos';
  // Carteira apagada ou que deixou de ser visível: volta ao Total em vez de mostrar zero.
  return carteiras().some(function (c) { return c.id === verConta; }) ? verConta : 'todos';
}
function daVista(x) {
  const v = contaVista();
  return v === 'todos' || (x.vaga || minhaVaga()) === v;
}
function lancamentosVistos() {
  // v106: a carteira aberta se descobre uma vez, e não de novo a cada lançamento
  const v = contaVista();
  if (v === 'todos') return S.lancamentos.slice();
  const minha = minhaVaga();
  return S.lancamentos.filter(function (x) { return (x.vaga || minha) === v; });
}
/* v82 (L2.1): a entrada programada (salário, vale) e a compra parcelada no cartão moram na mesma lista, mas não
   são conta a pagar: ficam fora daqui, e por isso fora do "Falta pagar", do Sobrou e do limite do dia. */
function contasVistas() { return S.contas.filter(function (c) { return !ehEntrada(c) && !c.cartao && papelNaVista(c) !== null; }); }
/** v65 (25/11): UMA regra para "esta conta conta neste mês" — ativa e já começada. O Painel dizia
    "6 de 6 pagas" e a tela Contas "1 de 7 por pagar": cada um filtrava de um jeito. */
function contaValeNoMes(c, mes) {
  /* v68 (25/11, aprovado por ele: "conta paga dentro do mês vale naquele mês", regime de caixa).
     A "Internet celular" começava em dezembro mas foi paga a 11/11: Gastos somava o pagamento e
     Painel/Contas ignoravam a conta — os "R$ 40 fantasmas". Paga no mês, conta no mês. */
  if (c.pagos && c.pagos[mes]) return true;
  return c.ativa !== false && !(/^\d{4}-\d{2}$/.test(c.desde || '') && c.desde > mes) && caiNoMes(c, mes);   // v82: a repetição
}

/* ── v82 · L2.1 LANÇAMENTO PROGRAMADO (05/12) ───────────────────────────────────────────────────────────────────
   A conta fixa virou um caso de um modelo só, para tudo o que se repete. Campos novos, todos opcionais: a conta
   antiga, sem eles, é "a pagar, todo mês, valor fixo", exatamente como era (a prova da migração confere).
     tipo      'saida' (padrão) | 'entrada': a entrada programada NUNCA soma no Sobrou antes de chegar ("Recebi")
     cada      'mes' (padrão) | 'meses' (a cada n meses) | 'ano' | 'semana' e 'quinzena' (só entrada)
     n         o intervalo de 'meses' (2, 3 ou 6)
     mesBase   'AAAA-MM', o mês em que cai ('ano' e 'meses')
     parcelas  quantas são; p1 = 'AAAA-MM' da 1.ª. "3 de 10" é o 3.º mês contado de p1; depois da última, some
     fim       'AAAA-MM', o último mês (opcional)
     estimado  o valor aprende com a média dos 3 últimos pagamentos
     debito    débito automático: "Paguei" de 1 toque, sem perguntar o valor (e sem aviso no celular)
     cartao    id da carteira-cartão: compra parcelada no cartão (cada parcela vira um lançamento no mês dela)
     aparelho  nasceu com algo que o banco ainda não guarda: NUNCA vai pela sincronização (etapa B)
   Com conta, tudo isto fica SÓ NESTE APARELHO (sync.js não envia e devolve ao ler): "neste aparelho por enquanto". */
function ehEntrada(c) { return !!c && c.tipo === 'entrada'; }
function ehMes(m) { return /^\d{4}-\d{2}$/.test(m || ''); }
function mesesEntre(a, b) { return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)); }
/** A ocorrência deste mês existe pela regra de repetição? (Todo mês: sempre.) */
function caiNoMes(c, mes) {
  if (c.parcelas > 0 && ehMes(c.p1)) { const k = mesesEntre(c.p1, mes); return k >= 0 && k < c.parcelas; }
  if (ehMes(c.fim) && mes > c.fim) return false;
  if (c.cada === 'ano' || c.cada === 'meses') {
    const base = ehMes(c.mesBase) ? c.mesBase : c.desde;
    if (!ehMes(base)) return true;
    const passo = c.cada === 'ano' ? 12 : Math.max(2, Math.min(12, Number(c.n) || 2)), k = mesesEntre(base, mes);
    return k >= 0 && k % passo === 0;
  }
  return true;
}
/** "3 de 10": a parcela que cai neste mês (0 = não é parcelada). */
function numeroDaParcela(c, mes) { return c.parcelas > 0 && ehMes(c.p1) ? mesesEntre(c.p1, mes) + 1 : 0; }
/** O valor que se espera: o cadastrado ou, se muda todo mês, a média dos 3 últimos pagamentos. Dividida fica no fixo. */
function centavosDe(c) {
  if (!c.estimado || eDividida(c)) return c.centavos;
  const ult = Object.keys(c.pagos || {}).sort().slice(-3).map(function (m) { return c.pagos[m].centavos; }).filter(function (v) { return v > 0; });
  return ult.length ? Math.round(ult.reduce(function (a, v) { return a + v; }, 0) / ult.length) : c.centavos;
}

/* 10/11 noite: a conta dividida existe UMA vez, na carteira de quem a cadastrou, mas pesa
   em três sítios. Na vista do dono pesa a parte dele (`centavos`); na vista de quem paga o
   resto, a parte dessa pessoa (`total - centavos`); no Total, a conta INTEIRA. Antes disto o
   Total só via a metade do dono e a vista da outra pessoa via zero: a casa parecia pagar
   R$ 1.115 quando paga R$ 2.230. A outra pessoa acha-se pelo nome (`com`) contra as carteiras
   da casa, porque é o que já está guardado: nenhuma coluna nova, nenhuma migração.
   Uma função decide o peso (`faltaDaConta`); calc() e todas as telas leem dela. */
function semAcentoMin(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase(); }
function vagaDoOutro(c) {
  if (!haContas() || !eDividida(c) || !c.com) return null;
  const alvo = semAcentoMin(c.com);
  let k = carteiras().find(function (x) { return semAcentoMin(x.nome) === alvo; });
  // v60: "Ana Clara" digitado e a carteira "Ana": casa pelo primeiro nome, só se for uma pessoa só.
  if (!k) {
    const pn = function (t) { return semAcentoMin(t).split(/\s+/)[0]; };
    const iguais = carteiras().filter(function (x) { return pn(x.nome) === pn(c.com); });
    if (iguais.length === 1) k = iguais[0];
  }
  return k && k.id !== (c.vaga || minhaVaga()) ? k.id : null;
}
/** 'tudo' no Total, 'dono' na carteira da conta, 'outro' na de quem paga o resto, ou null. */
function papelNaVista(c) {
  const v = contaVista();
  if (v === 'todos') return 'tudo';
  if ((c.vaga || minhaVaga()) === v) return 'dono';
  if (vagaDoOutro(c) === v) return 'outro';
  return null;
}
function parteDoOutro(c) { return eDividida(c) ? c.total - c.centavos : 0; }
function donoPagou(c, mes) { return !!(c.pagos && c.pagos[mes]); }
/* A parte do outro só passou a pesar na v36 (nov/2026). Antes era registro opcional e
   ninguém marcou os meses que passaram: contá-los agora inventaria atrasos que não houve. */
const DIVISAO_PESA_DESDE = '2026-11';
function outroJaPagou(c, mes) { return eDividida(c) && (mes < DIVISAO_PESA_DESDE || (c.outroPagou || []).includes(mes)); }
/** Quanto desta conta ainda falta pagar no mês, na vista aberta. */
function faltaDaConta(c, mes) {
  const p = papelNaVista(c);
  const a = donoPagou(c, mes) ? 0 : centavosDe(c);   // v82: o estimado aprende; sem ele, c.centavos
  const b = outroJaPagou(c, mes) ? 0 : parteDoOutro(c);
  // O Total é a soma das carteiras da casa: a parte de quem não tem carteira aqui (ou de
  // quem usa o app sem conta) não é dinheiro desta casa, e não entra.
  return p === 'tudo' ? a + (vagaDoOutro(c) ? b : 0) : p === 'dono' ? a : p === 'outro' ? b : 0;
}
/** O valor da conta na vista aberta, pago ou não: o que a linha mostra. */
function valorNaVista(c) {
  const p = papelNaVista(c);
  return p === 'tudo' ? (vagaDoOutro(c) ? c.total : centavosDe(c)) : p === 'outro' ? parteDoOutro(c) : centavosDe(c);
}
/** Na vista de quem paga o resto, "Paguei" marca a parte dessa pessoa (o registro que a v35
    já tinha), nunca a do dono: senão a Ana tocava em Paguei e quitava a metade do SAS. */
function acaoDePagar(c, mes) {
  const p = papelNaVista(c);
  if (p === 'outro') return 'outro-pagou';
  // No Total, se o dono já pagou, o que falta é a parte do outro: "Paguei" não pode pagar o dono de novo.
  if (p === 'tudo' && donoPagou(c, mes) && !outroJaPagou(c, mes) && vagaDoOutro(c)) return 'outro-pagou';
  return c.debito && !eDividida(c) ? 'pagar-debito' : 'pagar';   // v82 (L2.1): débito automático = 1 toque
}
/** A ref que acompanha a ação: 'outro-pagou' leva sempre o mês; 'pagar' só quando é de mês passado. */
function refDePagar(c, mes) {
  return acaoDePagar(c, mes) === 'outro-pagou' || mes !== mesDe(hoje()) ? c.id + '|' + mes : c.id;
}
function emprestimosVistos() { return S.emprestimos.filter(daVista); }

function nomeDaVaga(v) { return window.veroNomeDaVaga ? window.veroNomeDaVaga(v) : ''; }
function nomeDaVista() { return contaVista() === 'todos' ? 'Total' : nomeDaVaga(verConta); }
function mudarVista(v) {
  verConta = v && carteiras().some(function (c) { return c.id === v; }) ? v : 'todos';
  try { localStorage.setItem(K_VISTA, verConta); } catch (e) { /* vale até fechar */ }
}

/** A conta aberta decide de quem é o que se lança. No Total, é de quem está a lançar. */
function donoPadrao() { return contaVista() === 'todos' ? minhaVaga() : verConta; }
function opcoesDono(atual) {
  const lista = carteiras().slice();
  // Um registro antigo numa carteira que já não existe não pode perder o dono ao corrigir.
  if (atual && !lista.some(function (c) { return c.id === atual; })) lista.push({ id: atual, nome: nomeDaVaga(atual) });
  return lista.map(function (c) {
    return '<option value="' + esc(c.id) + '"' + (c.id === atual ? ' selected' : '') + '>' + esc(c.nome) + (c.privada ? ' (só eu)' : '') + '</option>';
  }).join('');
}
function campoDono(nome, atual) {
  // Com uma carteira só, a pergunta não tem resposta a dar: fica de fora.
  if (!haContas() || carteiras().length < 2) return '';
  return '<label class="campo"><span class="rotulo">Carteira</span><select id="' + nome + '">' + opcoesDono(atual) + '</select></label>';
}
function lerDono(nome, atual) {
  const campo = document.getElementById(nome);
  return haContas() && campo ? (campo.value || atual) : atual;
}

// ── a UNICA funcao que calcula ───────────────────────────────────────────────

function falta(e) {
  if (e.estado !== 'aberto') return 0;
  const devolvido = S.lancamentos
    .filter(function (l) { return l.emprestimo === e.id; })
    .reduce(function (a, l) { return a + l.centavos; }, 0);
  return Math.max(0, e.centavos - devolvido);
}

function contasPorPagar(mes) {
  return contasVistas().filter(function (c) {
    // v65: a mesma regra do Painel e da tela Contas (contaValeNoMes): conta que só começa no mês que vem não falta neste.
    return contaValeNoMes(c, mes) && faltaDaConta(c, mes) > 0;
  });
}

/** Contas que vencem dentro do ciclo de hoje e ainda faltam, a mais perto primeiro. Com
    o ciclo desligado é exatamente contasPorPagar(mês de hoje). O pagamento continua guardado
    pelo mês do vencimento (pagos['2026-12']): nada migra, nada muda na sincronização. */
function contasDoCiclo() {
  const ci = cicloDe(hoje()), lista = [];
  const meses = mesDe(ci.de) === mesDe(ci.ate) ? [mesDe(ci.de)] : [mesDe(ci.de), mesDe(ci.ate)];
  meses.forEach(function (mes) {
    contasPorPagar(mes).forEach(function (c) {
      const venc = vencimentoEm(c, mes);
      if (venc >= ci.de && venc <= ci.ate) lista.push({ c: c, mes: mes, venc: venc, centavos: faltaDaConta(c, mes) });
    });
  });
  return lista.sort(function (a, b) { return a.venc < b.venc ? -1 : a.venc > b.venc ? 1 : 0; });
}

/** Em que mês de conta cai a ocorrência desta conta dentro do ciclo de hoje. Desligado, é
    sempre o mês de hoje (como era). Ligado, de 9/11 a 6/12, o aluguel do dia 5 é o de
    DEZEMBRO (o de novembro venceu antes do salário e vai para "atrasadas"). */
function mesDaContaNoCiclo(c) {
  const ci = cicloDe(hoje()), m1 = mesDe(ci.de);
  if (!cicloLigado()) return mesDe(hoje());
  return vencimentoEm(c, m1) >= ci.de ? m1 : mesDe(ci.ate);
}

function mesSeguinte(mes) {
  const a = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7));
  return m === 12 ? (a + 1) + '-01' : a + '-' + p2(m + 1);
}
function nomeDoMes(mes) { return MESES[Number(mes.slice(5, 7)) - 1]; }
function vencimentoEm(c, mes) { return mes + '-' + p2(Math.min(c.dia, diasNoMes(mes))); }

/** A que mês um pagamento pertence. A conta de outubro paga em novembro saiu do dinheiro
    de novembro, mas quita outubro: sem isto, novembro aparecia pago e outubro não. */
function mesDoPagamento(l) {
  const m = /^mes:(\d{4}-\d{2}(?:-\d{2})?)$/.exec(l.origem || '');   // v82: 'mes:AAAA-MM-DD' = a entrada daquela semana
  return m ? m[1] : mesDe(l.data);
}

/** Contas de meses passados que ninguém pagou nem dispensou, a mais antiga primeiro.
    `desde` é o primeiro mês que a conta cobra: quem o não tem nunca aparece atrasado,
    porque um alarme falso sobre dinheiro é pior do que nenhum. */
function contasAtrasadas() {
  // "Atrasada" = venceu antes de o ciclo de hoje abrir. Desligado, o ciclo abre no dia 1 e
  // isto é o "mês passado" de sempre. Ligado, a conta do dia 2 que ficou por pagar antes do
  // salário de dia 9 é atrasada, mesmo sem `desde`: senão sumia entre dois ciclos.
  const ci = cicloDe(hoje()), ultimo = mesDe(ci.ate), lista = [];
  contasVistas().forEach(function (c) {
    if (c.ativa === false) return;
    const temDesde = /^\d{4}-\d{2}$/.test(c.desde || '');
    if (!temDesde && !cicloLigado()) return;
    for (let m = temDesde ? c.desde : mesDe(ci.de); m <= ultimo; m = mesSeguinte(m)) {
      const venc = vencimentoEm(c, m);
      if (venc >= ci.de) break;
      if (!caiNoMes(c, m)) continue;   // v82: IPVA de março não fica "atrasado" em abril
      if (faltaDaConta(c, m) > 0) lista.push({ conta: c, mes: m, venc: venc, centavos: faltaDaConta(c, m) });
    }
  });
  return lista.sort(function (a, b) { return a.venc < b.venc ? -1 : a.venc > b.venc ? 1 : 0; });
}

function abertos(direcao) {
  return emprestimosVistos().filter(function (e) {
    return e.direcao === direcao && e.estado === 'aberto' && falta(e) > 0;
  });
}

/** O que EU devo e que pesa até `limite`: prometido até lá, ou sem data. */
function euDevoAte(limite) {
  return abertos('peguei')
    .filter(function (e) { return !e.prometida || e.prometida <= limite; })
    .reduce(function (a, e) { return a + falta(e); }, 0);
}

/** Gasto que come o limite do dia.
    Transferencia NAO come: emprestar nao e gastar (achado dele, 11/09 22h), e
    pagar uma conta fixa ja estava descontada do que sobrou -- contar outra vez
    seria cobra-la duas vezes. */
function gastoDeHoje() {
  const h = hoje();
  return lancamentosVistos().filter(function (l) {
    return l.tipo === 'saida' && l.data === h && !l.emprestimo && !l.conta && !emprestimoDeOrigem(l);   // v77: emprestar também não é gastar (só a devolução ficava de fora)
  }).reduce(function (a, l) { return a + l.centavos; }, 0);
}

/** Limite do dia.
    Congelado durante o dia CONTRA O GASTO -- se o numero encolhesse a cada
    compra, deixava de ser um limite e passava a ser um cronometro de culpa.
    Mas sobe quando entra dinheiro: dinheiro novo muda legitimamente o que se
    pode gastar hoje.
    ⚠️ A folga de 10% nao tem fonte -- e escolha nossa, para testar no uso. */
function limiteDoDia(livre) {
  const h = hoje();
  const red = S.config.redondo;
  const bruto = livre <= 0 ? 0 : Math.floor(livre * (1 - S.config.folga) / diasRestantes() / red) * red;
  // Cada conta congela o seu: trocar de conta na tela não pode mexer no limite de ninguém.
  const chave = contaVista() === 'todos' ? 'limite' : 'limite_' + verConta;
  const c = S.config[chave];
  /* 28/12: o congelamento é só contra o GASTO de hoje. Se o dinheiro caiu por outro motivo (entrada apagada ou
     desfeita, conta nova, empréstimo, gasto com data de ontem), o limite antigo prometia dinheiro que não existe. */
  const total = livre + gastoDeHoje();
  // A queda não é gravada: enquanto dura, o limite é menor; se o dinheiro volta (Desfazer), o limite volta junto.
  if (c && c.dia === h && livre <= c.base) return c.total === undefined || total >= c.total ? c.centavos
    : Math.min(c.centavos, total <= 0 ? 0 : Math.floor(total * (1 - S.config.folga) / diasRestantes() / red) * red);
  S.config[chave] = { dia: h, centavos: bruto, base: livre, total: total };
  guardar();
  return bruto;
}

/** O que entrou e saiu num mês. Serve o mês corrente e os fechados, para os dois
    nunca poderem divergir. */
function resumoEntre(de, ate) {
  let entradas = 0, saidas = 0;
  /* 10/11 noite, pedido dele: "essas coisas que eu paguei não devem aparecer lá em cima...
     aquela parada do dia não deve afetar". Pagar o aluguel hoje não é o resultado do DIA:
     a conta fixa pertence ao mês, já saiu do Sobrou do mês e do limite do dia quando foi
     cadastrada (é a mesma regra do gastoDeHoje). Num dia só, ela fica fora; no mês, conta. */
  const umDia = de === ate;
  for (const l of lancamentosVistos()) {
    if (l.data < de || l.data > ate) continue;
    if (umDia && l.tipo === 'saida' && l.conta) continue;
    if (l.tipo === 'entrada') entradas += l.centavos; else saidas += l.centavos;
  }
  return { entradas: entradas, saidas: saidas, resultado: entradas - saidas };
}
function resumoDoMes(mes) {
  return resumoEntre(mes + '-01', mes + '-' + p2(diasNoMes(mes)));
}

/* v74 · RESERVA (25/11). Porcentagem inteira (0, 5, 10, 15 ou 20) guardada em S.config.reserva.
   Padrão 0: nada muda até a pessoa ligar. Sai do livre, nunca das contas: as contas fixas já têm a
   gaveta delas (contasFalta). v81 (revisão 2 de 05/12): nasceu "para o colchão", que era a meta do
   dono; na tela agora é "Separar uma parte do que entra" e "Separado neste período". */
function reservaPct() { return Math.min(20, Math.max(0, Math.round(Number(S.config.reserva) || 0))); }
function reservaSobre(entradas) { return Math.floor(entradas * reservaPct() / 100); }

function calc() {
  const mes = mesDe(hoje()), ciclo = cicloDe(hoje());
  const { entradas, saidas } = resumoEntre(ciclo.de, ciclo.ate);
  // A conta atrasada ainda vai sair: sem ela aqui, o limite do dia prometia esse dinheiro.
  const contasFalta = contasDoCiclo().reduce(function (a, x) { return a + x.centavos; }, 0) +
    contasAtrasadas().reduce(function (a, x) { return a + x.centavos; }, 0);
  const euDevo = euDevoAte(ciclo.ate);
  const reserva = reservaSobre(entradas);
  const livre = entradas - saidas - contasFalta - euDevo - reserva;
  return {
    mes: mes,
    ciclo: ciclo,
    entradas: entradas,
    saidas: saidas,
    contasFalta: contasFalta,
    euDevo: euDevo,
    reserva: reserva,
    // O cartão do Início mostra entrou − saiu − falta pagar = sobrou. Sem a dívida
    // aqui a conta não fechava na tela, e o número mudava sem mostrar porquê.
    faltaPagar: contasFalta + euDevo,
    livre: livre,
    aReceber: abertos('emprestei').reduce(function (a, e) { return a + falta(e); }, 0),
    // v82 (L2.1): a entrada programada que ainda não chegou. Só se MOSTRA ("Vai entrar"); fora do livre e do limite.
    aReceberProg: aReceberProgramado().reduce(function (a, x) { return a + x.centavos; }, 0),
    limite: limiteDoDia(livre),
    gastoHoje: gastoDeHoje()
  };
}

/** Quanto saiu em cada dia do mês. Conta as mesmas saídas de calc(), para as
    barras do Início somarem exactamente o "saiu". */
function gastoPorDiaEntre(de, ate) {
  const dias = [];
  for (let d = de; d <= ate; d = diaSeguinte(d)) dias.push({ data: d, v: 0 });
  const pos = {}; dias.forEach(function (x, i) { pos[x.data] = i; });
  const umDia = de === ate;   // v67: num dia só, a mesma exclusão do resumoEntre
  for (const l of lancamentosVistos()) {
    if (umDia && l.conta) continue;
    if (l.tipo === 'saida' && pos[l.data] !== undefined) dias[pos[l.data]].v += l.centavos;
  }
  return dias;
}

// ── desfazer ─────────────────────────────────────────────────────────────────

let ultimoDesfazer = null, relogioDesfazer = null;
/* v101 (20/12): apagar duas coisas em 7 segundos perdia o Desfazer da primeira, porque só cabia um. Agora as ações
   com volta se empilham: o Desfazer devolve a última e a faixa mostra a de antes. Um aviso sem volta, ou uma folha
   nova, limpa a pilha como sempre limpou. `desfazerEmPausa` segura o toque duplo, que desfaria duas sem querer. */
let pilhaDesfazer = [], desfazerEmPausa = false;

function oferecerDesfazer(texto, repor) {
  if (!repor || !ultimoDesfazer) pilhaDesfazer = [];
  if (repor) pilhaDesfazer.push({ texto: texto, repor: repor });
  mostrarDesfazer(texto, repor);
}
function desfazerAgora() {
  if (desfazerEmPausa) return;
  const resto = ultimoDesfazer ? pilhaDesfazer.slice(0, -1) : [];
  if (ultimoDesfazer) ultimoDesfazer();
  esconderDesfazer();
  if (!resto.length) return;
  pilhaDesfazer = resto;
  desfazerEmPausa = true;
  setTimeout(function () { desfazerEmPausa = false; }, 600);
  const antes = resto[resto.length - 1];
  mostrarDesfazer('Antes: ' + antes.texto, antes.repor);
}
function mostrarDesfazer(texto, repor) {
  ultimoDesfazer = repor;
  // Sem nada para repor é só um aviso: um "Desfazer" que não faz nada engana.
  document.getElementById('desfazer-btn').hidden = !repor;
  document.getElementById('desfazer-btn').textContent = 'Desfazer';
  document.getElementById('desfazer-texto').textContent = texto;
  document.getElementById('desfazer').hidden = false;
  clearTimeout(relogioDesfazer);
  relogioDesfazer = setTimeout(esconderDesfazer, 7000);
}
function esconderDesfazer() {
  document.getElementById('desfazer').hidden = true;
  ultimoDesfazer = null;
  pilhaDesfazer = [];
}

// ── telas ────────────────────────────────────────────────────────────────────

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function rota() {
  const r = (location.hash || '#/inicio').replace('#/', '');
  // v80 (02/12, decisão dele): Gastos fundiu no Painel. O endereço velho (#/gastos) abre o Painel.
  if (r === 'gastos') return 'painel';
  return ['inicio', 'painel', 'contas', 'pessoas', 'ajustes', 'sabe'].includes(r) ? r : 'inicio';
}

/* PARA ONDE FOI O DINHEIRO.
   Palavras dele a 2026-10-26: "Eu trabalho e não vejo o dinheiro. E eu preciso
   saber para onde que esse dinheiro está indo." E a correcção que ele fez na
   mesma frase: a pergunta nº1 do app é RETROSPECTIVA -- para onde foi -- e não
   "quanto posso gastar", que é prospectiva. As duas cabem, mas a ordem muda.
   Agrupa por categoria. Categoria nunca é obrigatória: o que ele não escolher é
   reconhecido pela nota, e o que não se reconhece fica com o nome que ele deu.
   Os empréstimos saem numa linha própria em vez de desaparecerem: dinheiro que
   saiu e não foi consumo ainda tem de ser explicado. */
const CAT_SAIDA = ['Moradia', 'Alimentação', 'Mercado', 'Transporte', 'Saúde', 'Educação', 'Filhos', 'Lazer', 'Pessoal', 'Outros'];
const CAT_ENTRADA = ['Salário', 'Serviços', 'Freelance', 'Vendas', 'Reembolso'];
const PISTAS = [
  [/mercado|feira|compras?\b|padaria|a[cç]ougue/, 'Mercado'],
  [/lanche|comida|almo[cç]o|jantar|pizza|caf[eé]|restaurante/, 'Alimentação'],
  // v67 (25/11): o que se compra na rua, num balcão; antes caía sem categoria e picava a lista.
  [/pa[cç]oca|bolacha|chocolate|\bdoces?\b|sorvete|a[cç]a[ií]|refri/, 'Alimentação'],
  [/gasolina|combust|(^|[^m])posto|[aá]lcool|uber|[oô]nibus|moto\b|oficina|pneu|mec[aâ]nico/, 'Transporte'],
  [/farm[aá]cia|rem[eé]dio|m[eé]dico|dentista|consulta/, 'Saúde'],
  [/moradia|aluguel|condom[ií]nio|\bluz\b|energia|[aá]gua|internet|wi-?fi|\bg[aá]s\b/, 'Moradia'],
  [/escola|curso|faculdade|livro/, 'Educação'],
  [/fralda|creche|brinquedo/, 'Filhos'],
  [/cinema|show|viagem|netflix|bar\b/, 'Lazer']
];
/* ⭐ A CATEGORIA APRENDE COM ELE (14/11, pedido dele: "quando eu começar a escrever bistrô
   ... a categoria já sabe que é para aquela lá ... deve ser auto-inteligente").
   A lente é a do autocompletar dos bancos digitais: a melhor pista para "bistrô" não é uma
   lista de palavras minha, é o que ELE escolheu da última vez que escreveu bistrô.
   Ordem: (1) a mesma descrição já lançada → a categoria que ele mais lhe deu;
   (2) uma descrição que começa com o que ele está a escrever (3+ letras) → a mais recente;
   (3) só então a lista fixa de pistas. Só conta onde ELE escolheu a categoria. */
function categoriaAprendida(nota) {
  const t = semAcentoMin(nota);
  if (t.length < 3) return '';
  const iguais = {}, ordenados = S.lancamentos.filter(function (l) { return l.categoria && l.nota && !l.emprestimo; })
    .sort(function (a, b) { return a.data < b.data ? 1 : a.data > b.data ? -1 : 0; });
  let doComeco = '';
  ordenados.forEach(function (l) {
    const n = semAcentoMin(l.nota);
    if (n === t) iguais[l.categoria] = (iguais[l.categoria] || 0) + 1;
    else if (!doComeco && n.indexOf(t) === 0) doComeco = l.categoria;
  });
  const melhor = Object.keys(iguais).sort(function (a, b) { return iguais[b] - iguais[a]; })[0];
  return melhor || doComeco;
}
function categoriaParaNota(nota) { return categoriaAprendida(nota) || categoriaSugerida(nota); }

/* ── NECESSÁRIO OU EMOÇÃO, E A OCASIÃO (14/11, pedido dele, por voz) ────────────────────────
   "no mercado, o que foi para o necessário, o que foi casual, pela emoção, um chocolate...
   esse final de semana eu gastei com festa, no final do mês eu quero saber quanto foi".
   Três camadas no mesmo gasto: ONDE (categoria), PORQUÊ (natureza) e QUANDO (ocasião).
   Lente: a regra 50/30/20 de Elizabeth Warren (necessidade × desejo) e a contabilidade
   mental de Richard Thaler (a cabeça já gasta por envelopes; o app mostra os dele).
   l.natureza: 'necessario' | 'emocao' (sem marca = deduzido pela pista, nunca gravado).
   l.ocasiao: texto livre curto ("Festa do fim de semana"); atravessa categorias.
   A natureza aprende como a categoria (v45): o que ele já marcou para a mesma descrição. */
const PISTA_EMOCAO = /pa[cç]oca|bolacha|chocolate|doce|bombom|sorvete|refri|cerveja|bebida|vinho|festa|balada|\bbar\b|a[cç]a[ií]|cinema|presente|aposta|\bbet\b/;
function naturezaDe(l) {
  if (l.natureza === 'emocao' || l.natureza === 'necessario') return l.natureza;
  if (l.tipo !== 'saida' || l.conta || l.emprestimo) return 'necessario';
  return (categoriaDe(l) === 'Lazer' || PISTA_EMOCAO.test(semAcentoMin(l.nota))) ? 'emocao' : 'necessario';
}
function naturezaParaNota(nota, categoria) {
  const t = semAcentoMin(nota);
  if (t.length >= 3) {
    const conta = { emocao: 0, necessario: 0 };
    let doComeco = '';
    S.lancamentos.forEach(function (l) {
      if (l.tipo !== 'saida' || !l.natureza || !l.nota) return;
      const n = semAcentoMin(l.nota);
      if (n === t) conta[l.natureza] = (conta[l.natureza] || 0) + 1;
      else if (!doComeco && n.indexOf(t) === 0) doComeco = l.natureza;
    });
    if (conta.emocao || conta.necessario) return conta.emocao > conta.necessario ? 'emocao' : 'necessario';
    if (doComeco) return doComeco;
  }
  return naturezaDe({ tipo: 'saida', nota: nota, categoria: categoria || '' });
}
/** As ocasiões já usadas, as mais recentes primeiro: para escolher com um toque. */
function ocasioesRecentes() {
  const vistas = {}, lista = [];
  S.lancamentos.slice().sort(function (a, b) { return a.data < b.data ? 1 : a.data > b.data ? -1 : 0; })
    .forEach(function (l) {
      const o = String(l.ocasiao || '').trim(), k = semAcentoMin(o);
      if (o && !vistas[k]) { vistas[k] = 1; lista.push(o); }
    });
  return lista.slice(0, 8);
}
function categoriaSugerida(nota) {
  const t = String(nota || '').toLowerCase();
  for (const p of PISTAS) if (p[0].test(t)) return p[1];
  return '';
}
/** O lançamento que nasceu de um empréstimo. `origem` só existe desde 31/10; o
    que veio antes reconhece-se pela nota, pelo valor e pela data. */
function emprestimoDeOrigem(l) {
  if (l.emprestimo) return null;
  return S.emprestimos.find(function (e) {
    if (l.origem) return e.id === l.origem;
    return l.nota === (e.direcao === 'emprestei' ? 'Emprestei a ' : 'Peguei com ') + e.pessoa &&
      l.centavos === e.centavos && l.data === e.data;
  }) || null;
}
function categoriaDe(l) {
  if (l.emprestimo || emprestimoDeOrigem(l)) return 'Empréstimos';
  if (l.conta) return 'Contas fixas';
  return l.categoria || categoriaSugerida(l.nota);
}

function paraOndeFoi(mes) {
  return paraOndeEntre(mes + '-01', mes + '-' + p2(diasNoMes(mes)));
}
/* v80 (02/12, decisão dele: "Gastos funde no Painel"): UMA função responde "para onde foi".
   Antes eram duas: esta (Gastos e Início) e gastosDoPeriodo (Painel), e os totais não batiam
   num dia só (uma contava a conta fixa paga no dia, a outra não). Agora a regra é a do
   resumoEntre e do calc(): num dia só a conta fixa fica fora; em qualquer período maior, conta.
   Assim o "Saiu" do herói, a soma das categorias e o calc() são o mesmo número.
   Devolve o total, a parte do gosto, as categorias (com vezes, gosto e as notas) e o índice. */
function paraOndeEntre(de, ate) {
  const cats = {};
  let total = 0, emocao = 0, semMarca = 0;
  const umDia = de === ate;   // v67: a mesma regra do resumoEntre — num dia só, a conta fixa fica fora
  for (const l of lancamentosVistos()) {
    if (l.tipo !== 'saida' || l.data < de || l.data > ate) continue;
    if (umDia && l.conta) continue;
    // v67: sem categoria vai para "Sem categoria"; a descrição nunca vira categoria.
    const nome = categoriaDe(l) || 'Sem categoria', k = nome.toLowerCase();
    const g = cats[k] || (cats[k] = { nome: nome, centavos: 0, vezes: 0, emocao: 0, notas: {} });
    g.centavos += l.centavos; g.vezes++; total += l.centavos;
    if (naturezaDe(l) === 'emocao') { g.emocao += l.centavos; emocao += l.centavos; }
    if (!l.natureza && !l.conta && !l.emprestimo) semMarca++;
    const nt = String(l.nota || '').trim().toLowerCase();
    if (nt) g.notas[nt] = (g.notas[nt] || 0) + l.centavos;
  }
  const lista = Object.keys(cats).map(function (k) { return cats[k]; }).sort(function (a, b) { return b.centavos - a.centavos; });
  return { total: total, emocao: emocao, semMarca: semMarca, lista: lista, por: cats };
}

// Ícones de traço, uma cor só. O emoji traz cor própria e o porteiro reprova.
const ICONES = {
  recibo: 'M7 3h10v18l-2.5-1.6L12 21l-2.5-1.6L7 21zM10 8h4M10 12h4',   // v79: o mesmo recibo da aba Contas
  entrou: 'M17 7L7 17M7 9v8h8', saiu: 'M7 17L17 7M9 7h8v8', falta: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  receber: 'M12 3v12M7 10l5 5 5-5M4 20h16', outros: 'M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9',
  mercado: 'M3 4h2l2.4 11h10.2L20 8H6.2M9.5 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM16.5 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  gasolina: 'M5 21V5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v16M3 21h13M7.5 8h4M14 12h2a2 2 0 0 1 2 2v3a1.5 1.5 0 0 0 3 0V9l-3-3',
  farmacia: 'M9.5 20.5a5 5 0 0 1-7-7l9-9a5 5 0 0 1 7 7zM7 9l8 8', lanche: 'M4 11a8 6 0 0 1 16 0zM3 14.5h18M5 18h14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z',
  internet: 'M2.5 9a14 14 0 0 1 19 0M6 13a9 9 0 0 1 12 0M9.5 16.5a4 4 0 0 1 5 0M12 20h.01', luz: 'M13 3L5 14h6l-1 7 8-11h-6z',
  agua: 'M12 3s6.5 6.8 6.5 11.5a6.5 6.5 0 0 1-13 0C5.5 9.8 12 3 12 3z', casa: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  celular: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2', pessoa: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7',
  voltar: 'M15 5l-7 7 7 7', avancar: 'M9 5l7 7-7 7', lapis: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  agenda: 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM4 10h16M8 3v4M16 3v4',
  certo: 'M5 12l5 5 9-10',
  carteira: 'M4 7a2 2 0 0 1 2-2h12v4M4 7v11a2 2 0 0 0 2 2h14V9H6a2 2 0 0 1-2-2zM16 14.5h.01',   // v89
  conversa: 'M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4v-4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 10h8M8 13h5',
  fechar: 'M6 6l12 12M18 6L6 18',
  lixo: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  sol: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  lua: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  auto: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 3v18',
  camera: 'M4 8h3.2l1.6-2.4h6.4L16.8 8H20a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 16.6a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8z',
  olho: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  'olho-fechado': 'M3 3l18 18M10.6 5.1A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.1 3.9M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2'
};
function icone(n) {
  return '<svg class="traco" viewBox="0 0 24 24" aria-hidden="true"><path d="' + ICONES[n] + '"/></svg>';
}
/* ⭐ COR POR FAMÍLIA (10/11, pedido dele: "bater o olho no registro e já saber procurar por
   cor"). A lente é da visualização de dados: o olho separa de relance poucas cores, e com
   15 categorias 15 cores viravam ruído. Por isso a cor é da FAMÍLIA, e são cinco:
     entrou = gelo · casa e contas = azul · comida = damasco · transporte = creme ·
     cuidado (saúde, filhos, escola) = rosado. Lazer, pessoal e o resto ficam sem cor.
   Medido a 10/11 (CIEDE2000): o par mais próximo, gelo × azul, está a 19; para quem não
   distingue verde de vermelho (deuteranopia simulada), o mais próximo fica a 15.
   ⚠️ A cor diz SÓ a família. Entrou e saiu continuam na seta e no sinal (DESIGN.md), e
   nenhuma família é verde nem vermelha: cor de categoria não é juízo de valor.
   Paleta declarada em _marca/DESIGN.md, onde o porteiro-de-cor a lê. */
const FAMILIA_DA_CATEGORIA = {
  'Moradia': 'casa', 'Contas fixas': 'casa', 'Alimentação': 'comida', 'Mercado': 'comida',
  'Transporte': 'transporte', 'Saúde': 'cuidado', 'Filhos': 'cuidado', 'Educação': 'cuidado'
};
function familiaDe(nome, tipo) {
  if (tipo === 'entrada' || CAT_ENTRADA.includes(nome)) return 'entra';
  if (FAMILIA_DA_CATEGORIA[nome]) return FAMILIA_DA_CATEGORIA[nome];
  const pista = categoriaSugerida(nome);
  if (FAMILIA_DA_CATEGORIA[pista]) return FAMILIA_DA_CATEGORIA[pista];
  if (/celular|telefone|internet|wi-?fi|g[aá]s/.test(String(nome).toLowerCase())) return 'casa';
  return '';
}
/** A família do lançamento: o empréstimo não tem família, é uma transferência. */
function familiaDoLancamento(l) {
  if (l.emprestimo || emprestimoDeOrigem(l)) return '';
  if (l.tipo === 'entrada') return 'entra';
  return familiaDe(categoriaDe(l) || l.nota, l.tipo);
}
function classeCor(f) { return f ? ' cor-' + f : ''; }

/** Só se reconhece a palavra, seja categoria ou nota, e o que não se conhece leva
    a caixa. */
function iconeDoGasto(nome) {
  const t = String(nome).toLowerCase();
  const regras = [
    [/mercado|feira|compras?\b|padaria|açougue/, 'mercado'], [/gasolina|combust|(^|[^m])posto|álcool|alcool|transporte/, 'gasolina'],
    [/farm[aá]cia|rem[eé]dio|sa[uú]de/, 'farmacia'], [/lanche|comida|almo[cç]o|jantar|pizza|caf[eé]|alimenta/, 'lanche'],
    [/internet|wi-?fi/, 'internet'], [/\bluz\b|energia/, 'luz'], [/[aá]gua/, 'agua'], [/aluguel|condom[ií]nio|moradia|contas fixas/, 'casa'],
    [/celular|telefone/, 'celular'], [/emprest|devolvi|peguei|recebi/, 'pessoa']
  ];
  for (const r of regras) if (r[0].test(t)) return r[1];
  return 'outros';
}

let buscaTexto = '';

function dataDe(s) { const a = s.split('-').map(Number); return new Date(a[0], a[1] - 1, a[2]); }
function mesSomado(mes, d) {
  return iso(new Date(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 1 + d, 1)).slice(0, 7);
}
/** v69 (25/11, decisão dele: "não quero criar algo para mim, quero criar algo para todos"):
    UMA semana para o app inteiro, de domingo a sábado — o padrão do Brasil (CLDR pt-BR: firstDay
    domingo; calendários de parede e Google Agenda). Explícita, sem depender do Intl do aparelho
    (iPhone antigo e PC com outro idioma dariam semanas diferentes). O Painel e o calendário
    do Início (D S T Q Q S S) usam esta. Antes, a tela Gastos (fundida no Painel na v80) começava na segunda. */
function semanaDe(ref) {
  const d = dataDe(ref), de = iso(new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()));
  return { de: de, ate: somaDias(de, 6) };
}
/** O dia mais antigo com lançamento: as setas não levam a períodos vazios. */
function primeiroDia() {
  return lancamentosVistos().reduce(function (m, l) { return l.data < m ? l.data : m; }, hoje());
}
function sinNorm(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}
function bateNaBusca(l, t) {
  if (sinNorm(l.nota + ' ' + categoriaDe(l)).includes(t)) return true;
  // 28/12: "1250", "1.250" e "50.50" acham o valor; o ponto de milhar não atrapalha.
  if (!/^[\d.,]+$/.test(t)) return false;
  const v = t.replace(/\.(?=\d{3}(\D|$))/g, '').replace('.', ',');
  return dinheiroReal(l.centavos).replace(/\./g, '').includes(v);
}

/** Dias corridos entre duas datas. Em UTC: o horário de verão não pode comer um dia. */
function diasEntre(a, b) {
  const x = a.split('-').map(Number), y = b.split('-').map(Number);
  return Math.round((Date.UTC(y[0], y[1] - 1, y[2]) - Date.UTC(x[0], x[1] - 1, x[2])) / 86400000);
}

/** ⭐ "Quantos dias durou o pneu?" responde-se aqui, sem IA: o app calcula. */
function tempoDasDatas(datas) {
  const d = Array.from(new Set(datas)).sort();
  if (!d.length) return null;
  const ultima = d[d.length - 1];
  return {
    ultima: ultima,
    haDias: diasEntre(ultima, hoje()),
    anterior: d.length > 1 ? d[d.length - 2] : null,
    entreUltimas: d.length > 1 ? diasEntre(d[d.length - 2], ultima) : null,
    media: d.length > 2 ? Math.round(diasEntre(d[0], ultima) / (d.length - 1)) : null
  };
}
function comAno(data) { return porExtensoData(data) + '/' + data.slice(0, 4); }
function quantosDias(n) { return n + (n === 1 ? ' dia' : ' dias'); }
function fraseDoTempo(t) {
  const quando = t.haDias === 0 ? 'hoje' : t.haDias === 1 ? 'ontem' : 'há ' + t.haDias + ' dias';
  let f = 'Última vez em ' + comAno(t.ultima) + ', ' + quando + '.';
  if (t.anterior) f += ' Antes disso, ' + comAno(t.anterior) + ': ' + quantosDias(t.entreUltimas) + ' entre uma e outra.';
  if (t.media !== null) f += ' Em média, a cada ' + quantosDias(t.media) + '.';
  return f;
}

function rotuloDoDia(data) {
  if (data === hoje()) return 'Hoje';
  if (data === dataMais(-1)) return 'Ontem';
  const outroAno = data.slice(0, 4) !== hoje().slice(0, 4);
  return ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][dataDe(data).getDay()] + ' ' + porExtensoData(data) +
    (outroAno ? '/' + data.slice(0, 4) : '');
}

/** v80: os LANÇAMENTOS do Painel (o extrato que vinha da tela Gastos), agrupados por dia.
    Tocar numa linha abre a mesma folha de lançar, preenchida: um gesto só para criar e corrigir.
    Filtros: a categoria (pnCat, tocada em "Para onde foi" ou escolhida na lista), Entrou/Saiu
    (pnTipo) e a busca. ⭐ A busca olha TODO o histórico, não o período aberto: "quando troquei o
    pneu?" é feita meses depois (pedido dele de 31/10). Mostra 20 por vez e "Ver mais": nunca
    numa caixa que rola por dentro (ordem dele de 02/12). */
let pnCat = '', pnTipo = 'todos', pnMostra = 20;
const PN_PASSO = 20, PN_PRIMEIRO = 6;   // v107: seis linhas ao abrir; "Ver mais" traz vinte
function categoriaDaLinha(l) { return categoriaDe(l) || 'Sem categoria'; }
/** Os lançamentos que a lista mostra, antes do filtro Entrou/Saiu (para as contagens). */
function lancamentosDoFiltro() {
  const t = sinNorm(buscaTexto.trim()), P = periodoPainel(pnPeriodo, pnDesloca), cat = pnCat.toLowerCase();
  return lancamentosVistos()
    .filter(function (l) { return t ? bateNaBusca(l, t) : l.data >= P.de && l.data <= P.ate; })
    .filter(function (l) { return !cat || categoriaDaLinha(l).toLowerCase() === cat; })
    .sort(function (a, b) { return a.data < b.data ? 1 : a.data > b.data ? -1 : (b.em || 0) - (a.em || 0); });
}
/** v80 (revisão de 04/12): o filtro que está valendo, escrito ("em Transporte", "que saíram").
    A soma da lista diz qual filtro vale: "em todo o histórico" só quando nenhum filtro esconde nada. */
function filtroEscrito(n) {
  const tipo = pnTipo === 'saiu' ? (n > 1 ? 'que saíram' : 'que saiu') : pnTipo === 'entrou' ? (n > 1 ? 'que entraram' : 'que entrou') : '';
  return [pnCat ? 'em ' + pnCat : '', tipo].filter(Boolean).join(' ');
}
function semQuebra(txt) { return '<span class="pv-nw">' + txt + '</span>'; }
function listaHtml() {
  const t = buscaTexto.trim(), P = periodoPainel(pnPeriodo, pnDesloca);
  const itens = lancamentosDoFiltro().filter(function (l) { return pnTipo === 'todos' || l.tipo === (pnTipo === 'entrou' ? 'entrada' : 'saida'); });
  const filtro = filtroEscrito(itens.length);
  /* Sem os filtros (categoria e Entrou/Saiu), quantos existem? Na busca, em todo o histórico; sem busca, no
     período. Quando o filtro esconde o que existe, a soma diz e um toque tira o filtro (antes dizia
     "0 lançamentos em todo o histórico" com 8 lá, escondidos pela categoria). */
  const tn = sinNorm(t), onde = t ? 'em todo o histórico' : 'neste período';
  const semFiltro = !filtro ? itens.length : lancamentosVistos().filter(function (l) { return t ? bateNaBusca(l, tn) : l.data >= P.de && l.data <= P.ate; }).length;
  const tirar = filtro && semFiltro > itens.length && (t || !itens.length)   // sem busca e com achados, o selo "Mercado ×" já tira
    ? '<button type="button" class="pv-tirar" data-acao="pn-sem-filtro" aria-label="Tirar o filtro e ver os ' + semFiltro + ' ' + onde + '">' + semFiltro + ' ' + onde + '</button>' : '';
  /* Num dia só, a conta fixa paga no dia não entra no Saiu do herói (a regra do resumoEntre). A lista
     mostra o lançamento; a soma diz que ele está ali, para não contradizer o herói em silêncio. */
  const fixa = !t && P.de === P.ate ? itens.reduce(function (s, l) { return s + (l.tipo === 'saida' && l.conta ? l.centavos : 0); }, 0) : 0;
  const notaFixa = fixa ? 'inclui ' + semQuebra(dinheiro(fixa)) + ' de conta fixa, que não entra no Saiu do dia' : '';
  let html = '';
  if (!itens.length && filtro) {
    return '<p class="soma-busca pv-nada">Nada ' + esc(filtro) + (t ? '' : ' ' + onde) +
      (tirar ? ' · ' + tirar : semFiltro ? '' : '. Sem o filtro, também não há nada' + (t ? ' com "' + esc(t) + '"' : '') + '.') + '</p>';
  }
  if ((itens.length || t) && (t || pnCat || notaFixa)) {   // sem filtro e sem achado: "0 lançamentos em todo o histórico" é verdade
    let saiu = 0, entrou = 0;
    for (const l of itens) { if (l.tipo === 'entrada') entrou += l.centavos; else saiu += l.centavos; }
    const partes = [];
    if (t || pnCat) {
      partes.push(itens.length + (itens.length === 1 ? ' lançamento ' : ' lançamentos ') + esc(filtro || 'em todo o histórico'));
      if (saiu) partes.push('saiu ' + semQuebra(dinheiro(saiu)));
      if (entrou) partes.push('entrou ' + semQuebra(dinheiro(entrou)));
    }
    if (notaFixa) partes.push(partes.length ? notaFixa : notaFixa.charAt(0).toUpperCase() + notaFixa.slice(1));
    if (tirar) partes.push(tirar);
    html += '<p class="soma-busca">' + partes.join(' · ') + '</p>';
    const tempo = t ? tempoDasDatas(itens.map(function (l) { return l.data; })) : null;
    if (tempo) html += '<p class="tempo-busca">' + fraseDoTempo(tempo) + '</p>';
  }
  if (!itens.length) {
    return html + '<p class="vazio">' + (t ? 'Nada com "' + esc(t) + '" em todo o histórico.'
      : 'Nenhum lançamento neste período. Toque no + para lançar.') + '</p>';
  }
  /* v87 (o Painel do rio): dia a dia, com o total de cada dia (o que entrou menos o que saiu, só do que a lista
     mostra). Sem filtro, a coluna somada é o "Sobrou" do herói, e o fecho diz isso por extenso. No PC é uma tabela
     (Dia · O que foi · Categoria · Entrou · Saiu · No dia); no celular, o total vai no cabeçalho de cada dia. */
  const doDia = {};
  itens.forEach(function (l) { const d = doDia[l.data] || (doDia[l.data] = 0); doDia[l.data] = d + (l.tipo === 'entrada' ? l.centavos : -l.centavos); });
  html += '<div class="ex" role="list"><div class="ex-th" aria-hidden="true"><span>Dia</span><span class="ex-th-mid"><span></span><span>O que foi, como você escreveu</span><span>Categoria</span>' +
    '<span class="ex-v">Entrou</span><span class="ex-v">Saiu</span><span></span></span><span class="ex-v">No dia</span></div>';
  let diaAtual = null;
  for (const l of itens.slice(0, pnMostra)) {
    if (l.data !== diaAtual) {
      if (diaAtual) html += '</div></div>';
      diaAtual = l.data;
      const v = doDia[l.data];
      html += '<div class="ex-dia" role="listitem"><div class="ex-cab"><h3 class="dia">' + esc(dataDoExtrato(l.data)) + '</h3>' +
        '<b class="ex-soma' + (v > 0 ? ' e' : '') + '" aria-label="No dia: ' + (v > 0 ? 'mais ' : v < 0 ? 'menos ' : '') + dinheiro(Math.abs(v)) + '">' + (v > 0 ? '+' : v < 0 ? '−' : '') + dinheiro(Math.abs(v)) + '</b></div><div class="ex-linhas">';
    }
    const cat = categoriaDaLinha(l), gosto = l.tipo === 'saida' && naturezaDe(l) === 'emocao';
    const nome = String(l.nota || '').trim() || cat;
    const dono = window.veroDono ? window.veroDono(l, contaVista()) : '';
    const sub = [cat !== nome ? cat : '', gosto ? 'gosto' : '', dono].filter(Boolean).join(' · ');
    html += '<button type="button" class="ex-lin" data-acao="editar" data-ref="' + esc(l.id) + '" aria-label="' + esc(nome + ', ' + (l.tipo === 'entrada' ? 'entrou ' : 'saiu ') + dinheiro(l.centavos) + '. Corrigir') + '">' +
      pnIcone(cat, l.tipo) + '<span class="ex-nome"><b>' + esc(nome) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>' +
      '<span class="ex-cat">' + esc(cat) + (gosto ? '<em>gosto</em>' : '') + (dono ? '<em>' + esc(dono) + '</em>' : '') + '</span>' +
      '<span class="ex-v ex-e">' + (l.tipo === 'entrada' ? '+' + dinheiro(l.centavos) : '') + '</span>' +
      '<span class="ex-v ex-s">' + (l.tipo === 'saida' ? '−' + dinheiro(l.centavos) : '') + '</span><span class="ex-seta" aria-hidden="true">›</span></button>';
  }
  if (diaAtual) html += '</div></div>';
  const faltam = itens.length - Math.min(pnMostra, itens.length);
  if (!faltam && !t && !pnCat && pnTipo === 'todos' && P.de !== P.ate && itens.length) {
    let e = 0, s = 0;
    itens.forEach(function (l) { if (l.tipo === 'entrada') e += l.centavos; else s += l.centavos; });
    const corre = P.ate >= hoje() && P.de <= hoje();
    html += '<div class="ex-tot"><span class="ex-tot-rot"><b>' + itens.length + (itens.length === 1 ? ' lançamento' : ' lançamentos') + '</b>' +
      (corre ? '<small> até ' + (pnPeriodo === 'mes' ? 'o dia ' + diaDe(hoje()) : 'hoje') + '</small>' : '') + '</span>' +
      '<span class="ex-tot-mid"><span class="ex-tot-e">entrou <b>+' + dinheiro(e) + '</b></span><span class="ex-tot-s">saiu <b>−' + dinheiro(s) + '</b></span></span>' +
      '<span class="ex-tot-sob" data-centavos="' + (e - s) + '">' + (e - s >= 0 ? 'sobrou <b>' + dinheiro(e - s) + '</b>' : 'saiu a mais <b>' + dinheiro(s - e) + '</b>') + '</span></div>';
  }
  html += '</div>';
  if (faltam > 0) {
    html += '<div class="pv-mais-nav"><button type="button" class="btn contorno pv-mais" data-acao="pn-mais">Ver mais <small>faltam ' + faltam + '</small></button></div>';
  }
  return html;
}

let rotaPintada = null;

/* Dia e noite (04/11; cores de 05/11). "auto" segue a hora: "claro" das 6h às 18h,
   "escuro" no resto — e o turno dele é das 00h às 03h, onde o escuro descansa a vista.
   Os nomes ficaram; as cores não: "claro" é o navy, "escuro" é o quase preto da logo
   (estilo.css, bloco DIA E NOITE). A escolha na mão fica guardada. Vale o que o <script> do index já pôs antes de pintar. */
/* v89 (18/12, ordem dele: "só claro e escuro, não tem intermediário"): o Automático sai. Quem estava nele
   fica no tema que via naquela hora, e só muda quando tocar: nada vira sozinho às 18h. */
function temaAgora() {
  const t = S.config.tema, h = new Date().getHours();
  if (t === 'claro' || t === 'escuro') return t;
  S.config.tema = h >= 6 && h < 18 ? 'claro' : 'escuro';
  return S.config.tema;
}
function aplicarTema() {
  const novo = temaAgora(), raiz = document.documentElement;
  if (!raiz || !raiz.dataset) return;   // nas provas não há <html>
  const mudou = raiz.dataset.tema !== novo;
  raiz.dataset.tema = novo;
  const meta = document.querySelector('meta[name="theme-color"]');
  // v56: o chão do v2 é um só (#0B0B0C) de dia e de noite; a noite só baixa o texto.
  // v60: dia creme, noite azul quase preto: a barra do celular acompanha o chão
  if (meta) meta.setAttribute('content', novo === 'claro' ? '#F6F7F8' : '#050506');
  const t = novo;
  const b = document.getElementById('botao-tema');
  if (b) {
    b.innerHTML = icone(t === 'claro' ? 'sol' : 'lua');
    b.setAttribute('aria-label', t === 'claro' ? 'Tema claro. Tocar troca para o escuro' : 'Tema escuro. Tocar troca para o claro');
    b.title = b.getAttribute('aria-label');
  }
  const o = document.getElementById('botao-olho');
  if (o) o.innerHTML = icone(S.config.oculto ? 'olho-fechado' : 'olho');
  // a rede neural lê a tinta do tema: redesenhá-la quando o tema vira
  if (mudou) window.dispatchEvent(new Event('resize'));
}
function trocarTema() {
  S.config.tema = temaAgora() === 'claro' ? 'escuro' : 'claro';   // v89: só dois
  guardar();
  desenhar();
  if (!ultimoDesfazer) oferecerDesfazer(S.config.tema === 'claro' ? 'Tema claro' : 'Tema escuro', null);   // 28/12: não apaga um Desfazer aberto
}

/** v79: a escolha direta de Ajustes (Automático · Dia · Noite). Mesmo campo do botão do PC. */
function escolherTema(t) {
  if (['claro', 'escuro'].indexOf(t) < 0 || temaAgora() === t) return;
  S.config.tema = t;
  guardar();
  desenhar();
}

function desenhar() {
  aplicarTema();
  postarParcelas();   // v82 (L2.4): a parcela do cartão do mês que chegou vira lançamento (uma vez só)
  /* v80: #/gastos vira #/painel TROCANDO a entrada do histórico (replaceState), não somando outra:
     assim o Voltar do celular sai do Painel para a tela de antes, e não cai de novo em #/gastos. */
  if (location.hash === '#/gastos' && typeof history !== 'undefined' && history.replaceState) history.replaceState(null, '', '#/painel');
  const n = calc();
  const r = rota();
  document.body.classList.toggle('oculto', !!S.config.oculto);
  document.querySelectorAll('[data-acao="ocultar"]').forEach(function (b) {
    b.setAttribute('aria-pressed', S.config.oculto ? 'true' : 'false');
    b.setAttribute('aria-label', S.config.oculto ? 'Mostrar os valores' : 'Esconder os valores');
  });
  // v56 (Início v2): "Boa tarde, SAS" e, por baixo, "terça, 17 de novembro".
  const quem = haContas() ? nomeDaVaga(minhaVaga()) : '';
  document.getElementById('topo-titulo').textContent = r === 'inicio' ? saudacao() + (quem && telaUnica && telaUnica.matches ? ', ' + quem : '') : r === 'ajustes' ? 'Configurações' : r === 'sabe' ? 'O que o Vero sabe' : r === 'pessoas' ? nomeDaAbaCasa() : r[0].toUpperCase() + r.slice(1);
  // v81 (L1.5): a aba se chama "Casa" para quem divide e "Pessoas" para quem usa só (resposta do primeiro uso)
  const abaCasa = document.querySelector('nav.barra a[data-rota="pessoas"]');
  if (abaCasa && abaCasa.lastChild && abaCasa.lastChild.nodeType === 3) abaCasa.lastChild.nodeValue = nomeDaAbaCasa();
  document.getElementById('topo-mes').textContent = r === 'inicio' ? (quem && !(telaUnica && telaUnica.matches) ? quem + ' · ' + dataCurta(hoje()) : dataDoTopo()) : 'Dia ' + (quem && !(telaUnica && telaUnica.matches) ? dataCurta(hoje()) : diaDe(hoje()) + ' de ' + MESES[Number(n.mes.slice(5, 7)) - 1]);
  document.body.classList.toggle('rota-inicio', r === 'inicio');
  // Configurações não mudam de uma conta para a outra: lá o botão só confundiria.
  document.getElementById('seletor-conta').hidden = !haContas() || r === 'ajustes' || r === 'sabe';
  document.getElementById('seletor-nome').textContent = nomeDaVista();
  document.querySelectorAll('nav.barra a').forEach(function (a) {
    a.classList.toggle('activo', a.dataset.rota === r);
  });
  const tela = document.getElementById('tela');
  const rolagem = tela.scrollTop;
  /* v80 (revisão de 04/12): entrar no Painel pela barra de baixo (ou por um link sem categoria) abre limpo:
     sem o filtro de categoria e no período corrente. O filtro só continua aceso quando a pessoa vem de um
     toque numa categoria do Início (rolarPara = 'pv-lanc'); o "Mais N destinos" traz o período do dia aberto. */
  if (r === 'painel' && rotaPintada !== 'painel') {
    if (rolarPara !== 'pv-lanc') pnCat = '';
    if (!rolarPara) pnDesloca = 0;
    pnMostra = PN_PRIMEIRO;
  }
  tela.innerHTML = r === 'painel' ? telaPainel(n)
    : r === 'contas' ? telaContas(n)
    : r === 'pessoas' ? telaPessoas(n)
    : r === 'ajustes' ? telaAjustes(n)
    : r === 'sabe' ? telaSabe()
    : telaInicio(n);
  // Só volta ao topo ao mudar de tela: corrigir um lançamento no meio da lista
  // não pode atirá-lo para o início.
  if (r !== rotaPintada) { window.scrollTo(0, 0); tela.scrollTop = 0; }
  else tela.scrollTop = rolagem;
  rotaPintada = r;
  arrumarRegua();   // v83: antes de paginar, porque os níveis de baixo mudam a altura do "Falta pagar" no PC
  caberSemRolar();
  aparaListas();
  aparaAtalhos();
  caberPainel();
  if (r === 'painel') { ligarPainel103(); ligarGraficoPainel(); }   // v87: o balão do gráfico mês a mês
  paginarTudo();
  olharRevisao();   // v106
  // v80: veio do Início tocando num destino: o Painel abre já nos lançamentos daquela categoria
  // (ou, pelo "Mais N destinos", em "Para onde foi").
  if (rolarPara === 'o-dia') {
    rolarPara = '';
    const d = r === 'inicio' && document.getElementById('dia-topo');
    if (d && d.scrollIntoView) d.scrollIntoView({ block: 'start' });
  }
  if (r === 'painel' && rolarPara) {
    const l = document.getElementById(rolarPara);
    rolarPara = '';
    if (l && l.scrollIntoView) l.scrollIntoView({ block: 'start' });
  }
}
/* v80 (revisão de 04/12): o id do bloco para onde rolar ao chegar do Início. Vazio = chegou pela barra. */
var rolarPara = '';
/** A deslocação (0, -1, -2…) do período do Painel que CONTÉM o dia. */
function deslocaAte(tipo, dia) {
  let d = 0;
  while (d > -1200 && periodoPainel(tipo, d).de > dia) d--;
  return d;
}

/* PÁGINAS em vez de rolar (07/11, escolha dele: "Páginas 1 2 3 ›"). No computador,
   Contas e Pessoas seguem a regra do Início: NADA rola. Uma caixa de lista
   (data-paginar) mostra só os itens que cabem inteiros; o resto vai para a página 2, 3…
   É o padrão das tabelas dos painéis profissionais. Um título de dia ("Hoje") nunca
   fica sozinho no fim de uma página: passa para a seguinte com os seus lançamentos.
   v80: a tela Gastos (e o "Ver todos" dela, da v79) fundiu no Painel, que mostra 20 por vez
   com "Ver mais" (listaHtml) e não usa páginas. */
const paginaDe = {};
let paginaAssin = '';
function paginarTudo() {
  if (!telaUnica || !telaUnica.matches) return;
  // Mudou de tela: todas as listas voltam à página 1.
  const assin = rota();
  if (assin !== paginaAssin) { paginaAssin = assin; Object.keys(paginaDe).forEach(function (k) { delete paginaDe[k]; }); }
  document.querySelectorAll('[data-paginar]').forEach(paginar);
}
function paginar(caixa) {
  const lista = caixa.querySelector(caixa.dataset.paginar);
  const velho = caixa.querySelector('.paginas');
  if (velho) velho.remove();
  if (!lista) return;
  const itens = [].slice.call(lista.children).filter(function (el) { return !el.matches('.soma-busca, .tempo-busca, .vazio:not(.c-metas-vazio)'); });
  itens.forEach(function (el) { el.style.display = ''; });
  lista.style.maxHeight = ''; lista.classList.remove('rola-dentro');
  const transborda = function () { return caixa.scrollHeight > caixa.clientHeight + 1; };
  if (!transborda() || itens.length < 2) return;
  const nav = document.createElement('nav');
  nav.className = 'paginas';
  nav.setAttribute('aria-label', 'Páginas');
  nav.innerHTML = '<button class="pag-seta">' + icone('voltar') + '</button><button class="pag-n">1</button>';
  caixa.appendChild(nav);
  itens.forEach(function (el) { el.style.display = 'none'; });
  const paginas = [];
  let i = 0;
  while (i < itens.length && paginas.length < 300) {
    const pag = [];
    while (i < itens.length) {
      itens[i].style.display = '';
      // v84: uma página nunca é só um título de grupo ("Já pagas", "De meses passados"): o primeiro item vem junto
      const soTitulo = pag.length && pag.every(function (el) { return el.matches('h3'); });
      if (pag.length && !soTitulo && transborda()) { itens[i].style.display = 'none'; break; }
      pag.push(itens[i]); i++;
    }
    while (pag.length > 1 && i < itens.length && pag[pag.length - 1].matches('h3.dia, h3.c-pagas-tit')) { pag.pop().style.display = 'none'; i--; }
    pag.forEach(function (el) { el.style.display = 'none'; });
    paginas.push(pag);
  }
  const chave = caixa.dataset.chave, total = paginas.length;
  const atual = Math.max(0, Math.min(paginaDe[chave] || 0, total - 1));
  paginaDe[chave] = atual;
  paginas[atual].forEach(function (el) { el.style.display = ''; });
  // Até 5 números; com mais páginas, a primeira, a última e as vizinhas da atual.
  const nums = [];
  for (let k = 0; k < total; k++) if (total <= 5 || k === 0 || k === total - 1 || Math.abs(k - atual) <= 1) nums.push(k);
  let html = '<button class="pag-seta" data-acao="pagina" data-ref="' + chave + '|' + (atual - 1) + '"' + (atual ? '' : ' disabled') + ' aria-label="Página anterior">' + icone('voltar') + '</button>';
  nums.forEach(function (k, j) {
    if (j && k - nums[j - 1] > 1) html += '<span class="pag-gap">…</span>';
    html += '<button class="pag-n' + (k === atual ? ' activo' : '') + '" data-acao="pagina" data-ref="' + chave + '|' + k + '"' + (k === atual ? ' aria-current="page"' : '') + '>' + (k + 1) + '</button>';
  });
  html += '<button class="pag-seta" data-acao="pagina" data-ref="' + chave + '|' + (atual + 1) + '"' + (atual < total - 1 ? '' : ' disabled') + ' aria-label="Próxima página">' + icone('avancar') + '</button>';
  nav.innerHTML = html;
}

/* TELA ÚNICA no computador, 3.ª versão (06/11): nenhuma caixa do Início rola por
   dentro. No Chrome dele a área útil é 1366x641 e cada caixa rolava ("ficou
   ridículo"). Aqui cada caixa perde, pela ordem, o que é extra (data-cede) e depois
   os últimos itens das listas, até caber inteira; no lugar fica um "+N" para a lista
   completa. Só corre quando o estilo da tela única está ligado (mesma media query). */
var telaUnica = window.matchMedia ? window.matchMedia('(min-width: 1180px) and (min-height: 600px)') : null;
function caberSemRolar() {
  const painel = document.querySelector('.painel.inicio');
  if (!painel || !telaUnica || !telaUnica.matches) return;
  [].forEach.call(painel.children, function (b) {
    if (!b.classList.contains('bloco')) return;
    const transborda = function () { return b.scrollHeight > b.clientHeight + 1; };
    if (!transborda()) return;
    const cede = [].slice.call(b.querySelectorAll('[data-cede]'))
      .sort(function (x, y) { return Number(x.dataset.cede) - Number(y.dataset.cede); });
    for (let i = 0; i < cede.length && transborda(); i++) cede[i].style.display = 'none';
    // As fichas de contas ficam lado a lado: tirar uma não baixa a caixa, por isso não entram.
    const itens = [].slice.call(b.querySelectorAll('.lista-itens > .item-linha, .destinos > .destino-c'));
    if (!transborda() || itens.length < 2) return;
    const mais = document.createElement('a');
    mais.className = 'mais-n';
    mais.href = '#/painel';
    // dentro da própria lista: fora dela, numa grade, caía numa fila nova e era cortado
    itens[0].parentNode.appendChild(mais);
    let fora = 0;
    while (itens.length > 1 && (fora === 0 || transborda())) {
      itens.pop().style.display = 'none'; fora++;
      mais.textContent = '+' + fora + ' · ver todos';
    }
  });
}
/* 17/11: as listas de dentro dos cartões (Antes, contas do mês, próximos 7 dias) também
   não rolam. Cada uma mostra só as linhas que cabem INTEIRAS. Nas contas do mês saem
   primeiro as já pagas (a cabeça já diz "5 de 6 pagas"): a que falta pagar é a que
   importa, e era justamente ela que ficava escondida no fundo da rolagem. */
function aparaListas() {
  if (!telaUnica || !telaUnica.matches) return;
  [].forEach.call(document.querySelectorAll('.painel.inicio .ud-lista, .painel.inicio .ps-lista, .painel.inicio .mc-lista'), function (l) {
    const linhas = [].slice.call(l.children);
    const bloco = l.closest('.ultimos-dias, .prox-semana, .mes-contas');
    if (bloco) bloco.style.display = '';
    linhas.forEach(function (x) { x.style.display = ''; });
    const fundo = function () { return l.getBoundingClientRect().bottom + 0.5; };
    const sobra = function () { return linhas.some(function (x) { return x.style.display !== 'none' && x.getBoundingClientRect().bottom > fundo(); }); };
    if (!sobra()) return;
    const ordem = l.classList.contains('mc-lista')
      ? linhas.filter(function (x) { return x.classList.contains('paga'); })
          .concat(linhas.filter(function (x) { return !x.classList.contains('paga'); }).reverse())
      : linhas.slice().reverse();
    for (let i = 0; i < ordem.length && sobra(); i++) ordem[i].style.display = 'none';
    // nem uma linha inteira coube: o título sozinho é ruído, sai o bloco todo. Nas contas
    // do mês fica a cabeça ("5 de 6 pagas") e a barra, que já dizem tudo sozinhas.
    if (bloco && !l.classList.contains('mc-lista') && !linhas.some(function (x) { return x.style.display !== 'none'; })) bloco.style.display = 'none';
  });
}
/* v57 · 17/11, queixa dele no PC: "no painel tá tendo rolagem lá no fundo... e aquele espaço em
   branco, um quadradão, isso é desperdício". O Painel não tinha a lei do Início (06/11: nada rola
   no computador): duas colunas soltas, a da esquerda comprida, e o cartão do ritmo esticava junto,
   vazio. Agora é uma grade fixa 4x2 que cabe na tela (estilo.css, "v57 · PAINEL SEM ROLAGEM"), e
   cada cartão que transborda perde, pela ordem: as frases de rodapé, depois os últimos itens da
   lista, com um "+N" no lugar. Linha inteira ou nada, como o aparaListas(). */
function caberPainel() {
  if (!telaUnica || !telaUnica.matches) return;
  const grade = document.querySelector('.pn .pn-grade');
  if (!grade) return;
  [].forEach.call(grade.querySelectorAll('section.bloco'), function (b) {
    const transborda = function () { return b.scrollHeight > b.clientHeight + 1; };
    [].forEach.call(b.querySelectorAll('.pn-mais'), function (x) { x.remove(); });
    if (!transborda()) return;
    // 1) o que é rodapé explicativo (frases, notas, subtítulos das metas)
    // (o aviso de "nada aqui ainda" nunca sai: sem ele o cartão fica vazio, que é o defeito de origem)
    const cede = [].slice.call(b.querySelectorAll('.pn-frase, .pn-nota, .pn-meta-sub, p:not(.pn-vazio)'));
    for (let i = cede.length - 1; i >= 0 && transborda(); i--) cede[i].style.display = 'none';
    // 2) os últimos itens das listas, com "+N" no lugar
    const itens = [].slice.call(b.querySelectorAll('.pn-linha, .pn-meta, .pn-oc'));
    if (!transborda() || itens.length < 2) return;
    // v68: "Para onde foi" e "Metas" mostram TODOS os itens. v79 (ordem dele: nenhum cartão rola por
    // dentro): o cartão cresce e a página rola; aqui não se corta nem se põe barra.
    if (b.classList.contains('pn-onde') || b.classList.contains('pn-metas')) return;
    const mais = document.createElement(b.classList.contains('pn-onde') ? 'a' : 'span');
    mais.className = 'pn-mais';
    if (mais.tagName === 'A') mais.href = '#/painel';
    // logo depois da última linha da lista (no fim do cartão caía por baixo do botão e era cortado);
    // nas metas vai para o título ("Metas · +2"), porque o botão "Guardei" precisa da linha de baixo
    const ultimo = itens[itens.length - 1], tit = b.classList.contains('pn-metas') && b.querySelector('.pn-titulo');
    if (tit) { mais.classList.add('no-titulo'); tit.appendChild(mais); }
    else ultimo.parentNode.insertBefore(mais, ultimo.nextSibling);
    let fora = 0;
    while (itens.length > 1 && (fora === 0 || transborda())) {
      itens.pop().style.display = 'none'; fora++;
      mais.textContent = (mais.classList.contains("no-titulo") ? " · +" : "+") + fora + (mais.tagName === "A" ? " · ver todos" : "");
    }
  });
}

/* v56 (achado do 2.º par de olhos, 17/11): no PC a fila "de novo num toque" mostrava o 3.º
   atalho cortado num "C" atrás do aviso. Atalho cortado é botão que mente: some inteiro. */
function aparaAtalhos() {
  if (!telaUnica || !telaUnica.matches) return;
  const fila = document.querySelector('.painel.inicio > .atalhos');
  if (!fila) return;
  const fim = fila.getBoundingClientRect().right + 0.5;
  [].forEach.call(fila.querySelectorAll('.atalho'), function (a) {
    a.style.display = '';
    if (a.getBoundingClientRect().right > fim) a.style.display = 'none';
  });
}
if (telaUnica) {
  let espera = 0;
  window.addEventListener('resize', function () { clearTimeout(espera); espera = setTimeout(function () { if (rotaPintada && (telaUnica.matches || document.querySelector('.mais-n, .paginas'))) desenhar(); }, 150); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (rotaPintada) desenhar(); });
}

function saudacao() {
  const h = new Date().getHours();
  return h >= 5 && h < 12 ? 'Bom dia' : h >= 12 && h < 18 ? 'Boa tarde' : 'Boa noite';
}
/** "terça, 17 de novembro": o dia da semana primeiro, porque quem ganha por diária conta os dias pelo nome. */
function dataDoTopo() {
  const x = dataDe(hoje());
  return SEMANA[x.getDay()].toLowerCase() + ', ' + x.getDate() + ' de ' + MESES[x.getMonth()];
}

function avisoMemoria() {
  if (!soMemoria) return '';
  return '<div class="aviso pesado"><span class="marca saiu"></span>' +
    'Este aparelho não está salvando nada. O que lançar agora desaparece ao fechar. ' +
    'Salve uma cópia antes de sair.</div>';
}

function avisoCopia() {
  const ult = S.config.copia;
  // Com a conta ligada, o servidor já guarda tudo: a cópia passa a ser opcional e não
  // pode dizer que o celular pode perder os dados.
  const ligado = window.veroLigado && window.veroLigado();
  const vencida = !ligado && (!ult || ult < dataMais(-7));
  const restaurar = '<button class="btn pequeno fraco" data-acao="restaurar">Restaurar cópia</button>';
  if (!S.lancamentos.length && !S.contas.length) {
    if (ligado) return '';
    return '<div class="aviso sem-caixa">Trocou de celular? Traga a cópia que você baixou.' + restaurar + '</div>';
  }
  // O Início só avisa quando há o que fazer: o caminho de sempre está em Configurações.
  // Sem conta, o aviso de criar a conta já resolve o mesmo medo: dois avisos viram ruído.
  if (!vencida || (window.veroAviso && window.veroAviso())) return '';
  return '<div class="aviso sem-caixa pesado">' +
    (ult ? 'Última cópia em ' + porExtensoData(ult) + '.' : 'Nenhuma cópia baixada ainda.') +
    '<span class="aviso-extra"> O celular pode perder isto; a cópia é a sua posse.</span>' +
    '<span class="botoes-aviso"><button class="btn pequeno" data-acao="copia">Baixar cópia</button>' + restaurar + '</span></div>';
}

// ── Início ───────────────────────────────────────────────────────────────────

/** ⭐ A ÚNICA função que desenha uma linha de lista — as quatro telas passam
    por aqui. Antes cada tela montava a sua, e foi assim que a mesma dívida
    apareceu com marcas diferentes no Início e em Pessoas, e que um conserto na
    coluna do dinheiro teve de ser repetido em quatro sítios (e falhou em dois).
    `o` = { marca, titulo, sub, botoes, centavos, classes }
    `marca: null` tira a coluna da marca. `centavos: null` deixa o valor vazio.
    `toque` = { acao, ref, rotulo } faz da linha inteira um botão. */
/* 04/11: nos lançamentos o quadradinho cheio/vazio lia-se como caixa de tarefa a marcar.
   Entrou e saiu passam a ser a seta num azulejo, a mesma dos cartões do Início; as contas
   e as pessoas continuam com as marcas delas. A saída leva o sinal de menos e a entrada o
   azul-gelo da marca: o sentido lê-se antes do número. */
const SETAS = { entrou: 'entrou', saiu: 'saiu', transfer: 'pessoa' };
function linhaHtml(o) {
  const seta = SETAS[o.marca];
  if (seta) {
    o = Object.assign({}, o, { icone: seta, marca: null, classes: (o.classes || '') + ' seta-' + o.marca });
  }
  const semMarca = o.marca === null || o.marca === undefined;
  const tag = o.toque ? 'button' : 'div';
  const toque = o.toque ? ' data-acao="' + o.toque.acao + '" data-ref="' + esc(o.toque.ref) + '"' : '';
  const linha = '<' + tag + toque + ' class="linha dupla' + (semMarca ? ' sem-marca' : '') + (o.icone ? ' com-icone' : '') +
      (o.toque ? ' tocavel' : '') + (o.classes ? ' ' + o.classes : '') + '">' +
    (o.icone ? '<span class="ico' + classeCor(o.cor) + '">' + icone(o.icone) + '</span>' : '') +
    (semMarca ? '' : '<span class="marca ' + o.marca + '"></span>') +
    '<span class="nome"><span class="titulo">' + o.titulo + '</span>' +
      '<span class="sub-linha"><span class="sub">' + (o.sub || '') + '</span>' +
      (o.botoes || '') + '</span>' +
      // `extra` ocupa uma linha SÓ dele, debaixo da data. Serve o que não cabe
      // ao lado dela: três botões juntos, ou a medida de proporção -- que
      // metida na linha da data encolhia de 170px para 22 e desaparecia.
      (o.extra ? '<span class="extra-linha">' + o.extra + '</span>' : '') +
    '</span>' +
    '<span class="valor">' + (o.centavos === null ? '' : (o.prefixo || '') + dinheiro(o.centavos)) +
      (o.acaoDireita ? '<span class="acao-direita">' + o.acaoDireita + '</span>' : '') + '</span>' +
  '</' + tag + '>';
  // A lixeira (04/11): botão não pode ir dentro de botão, por isso fica FORA da
  // linha tocável, num invólucro.
  // v60: onde a linha já corrige ao tocar, a lixeira solta sai (o Apagar fica na folha).
  if (!o.apagar || (o.toque && o.toque.acao === 'editar')) return linha;
  return '<div class="linha-com-apagar">' + linha +
    (o.toque && o.toque.acao === 'editar' ? '<button class="item-lapis" data-acao="editar" data-ref="' + esc(o.toque.ref) + '" aria-label="Corrigir">' + icone('lapis') + '</button>' : '') +
    '<button class="item-apagar" data-acao="apagar-direto" data-ref="' + esc(o.apagar) + '" aria-label="Apagar">' + icone('lixo') + '</button></div>';
}

function botao(acao, ref, texto, fraco) {
  return '<button class="btn pequeno' + (fraco ? ' fraco' : '') +
    '" data-acao="' + acao + '" data-ref="' + ref + '">' + texto + '</button>';
}

/* ⭐ O Início é um painel, por escolha dele a 31/10 (opção F): a receita das
   telas de finanças, com a paleta da marca. Até aqui respondia a uma pergunta só,
   e cortar secções foi o que lhe tirou o ar de extracto. Se voltar esse ar, a
   causa é a repetição entre telas: "Vence" mostra só os próximos 7 dias e a
   rosca só os 5 maiores destinos, e o resto continua em Contas e Gastos. */
/* ⭐ O topo mostra o BRUTO do período, pedido dele a 03/11: "se eu coloquei 90 e 90,
   deve aparecer 180". Hoje, o mês ou um dia escolhido. As contas a pagar saíram do
   número grande para uma faixa própria. Desenho a partir da referência que ele
   escolheu no Pinterest: um número sozinho, a resposta numa linha, uma barra fina. */
let inicioVista = 'hoje', inicioDia = null, inicioFiltro = 'todos';

function periodoInicio() {
  if (inicioVista === 'mes') {
    const mes = mesDe(hoje());
    if (cicloLigado()) { const ci = cicloDe(hoje()); return { de: ci.de, ate: ci.ate, quando: 'desde o salário (' + dataCurta(ci.de) + ')', curto: 'desde o salário' }; }
    return { de: mes + '-01', ate: mes + '-' + p2(diasNoMes(mes)), quando: 'em ' + MESES[Number(mes.slice(5, 7)) - 1], curto: 'este mês' };
  }
  const d = inicioVista === 'dia' && inicioDia ? inicioDia : hoje();
  const r = rotuloDoDia(d);
  return { de: d, ate: d, quando: r === 'Hoje' ? 'hoje' : r === 'Ontem' ? 'ontem' : 'em ' + porExtensoData(d), curto: r === 'Hoje' ? 'hoje' : r === 'Ontem' ? 'ontem' : 'neste dia' };
}

/* "Ainda pode gastar" divide o mês livre pelos dias que faltam. No primeiro dia, só com a
   entrada de hoje, isso dava "R$ 5" logo depois de "Entrou R$ 180": parecia que o app tinha
   comido o dinheiro. A frase espera haver contas ou gastos para ter do que falar. */
function jaTemSaidas() {
  return S.contas.length > 0 || S.lancamentos.some(function (l) { return l.tipo === 'saida'; });
}

/* ── Início v16 (04/11, noite): o herói da v14 volta, a casca da v15 fica ──────────
   Ele abriu a v15 no PC: "não estou gostando, antes estava mais interessante". Dois
   revisores (lente dos mestres + teste dos 5 segundos como ele e a Ana Clara) deram o
   mesmo diagnóstico: a v14 tinha UM ponto de luz e UM número rei; a v15 tinha três
   números iguais, um painel creme a roubar o olho e gráficos vazios no 2.º dia.
   Receita: o cartão-herói com o degradê e o "Entrou" em negrito manda; Saiu/Ficou e o
   mês servem por baixo, dentro dele; a rosca ao lado (pedido dele, Zarss); a conversa
   com o Vero em largura toda, com cara de conversa (antes parecia busca); depois a
   lista e as contas. Gráfico só aparece quando há o que mostrar. */
/* ── 17/11 · MODO RECUPERAÇÃO CONTEXTUAL (pedido dele) ────────────────────────────
   O dia bom não pode esconder o mês abaixo de zero (viés de otimismo). Três estados, só no "Hoje":
     folga       = sobrou hoje > 0 e o mês >= 0  → o herói de sempre;
     recuperacao = sobrou hoje > 0 e o mês < 0   → o número do dia fica (o reforço diário não morre),
                   e a linha de baixo vira o abatimento do déficit;
     contencao   = sobrou hoje <= 0 e o mês < 0  → quanto o dia passou e a meta por dia até o fim do mês.
   SEM COR NOVA E SEM VERMELHO (escolha dele, 17/11 15h02): o estado se lê pela FORMA (selo com
   contorno, bloco invertido) e pela palavra. Quem teme o número para de abrir o app (Olafsson &
   Pagel 2017; Epstein 2016): a fala orienta, nunca culpa. */
/* v81 (L1.6, plano profissional): a Contenção só vale quando JÁ ENTROU renda no ciclo, ou quando a pessoa
   disse que recebe por dia (`jaEntrou`). Antes disso, quem recebe no dia 5 via no dia 4 "Contenção" e
   "O mês está R$ 377,37 abaixo de zero": culpa antes de registrar o que ganha (o erro do "Herói sem
   entradas", 11/09). Agora o estado é neutro: 'esperando', com o que já saiu. Sem o 4.º argumento,
   tudo fica como era (as provas antigas e o resumo da noite de um dia com entrada). */
function estadoDoDia(sobrouHoje, saldoMes, diasRestantes, jaEntrou) {
  if (saldoMes >= 0) return sobrouHoje > 0 ? { estado: 'folga' } : null;
  if (jaEntrou === false && sobrouHoje <= 0) return { estado: 'esperando', saiu: -saldoMes };
  const deficit = -saldoMes, dias = Math.max(1, diasRestantes || 1);
  if (sobrouHoje > 0) return { estado: 'recuperacao', deficit: deficit, abateuPct: Math.max(1, Math.round(sobrouHoje / (deficit + sobrouHoje) * 100)) };
  return { estado: 'contencao', deficit: deficit, excessoDia: Math.max(0, -sobrouHoje), metaDia: Math.ceil(deficit / dias), dias: dias };
}
/* v81 (revisão de 05/12): o estado do dia segue o MESMO período do herói (cicloDe), em todo lugar. Antes a
   Contenção dividia o déficit do período pelos dias até o fim do MÊS do calendário ("até o dia 31"), e o
   resumo da noite olhava o mês do calendário: quem recebe por semana via "Esperando a entrada" no herói e
   "Para empatar o mês" na fala, na mesma tela. Ciclo desligado: o período é o mês, e nada muda. */
/** Dias até o fim do período que contém `data` (hoje, se faltar), contando o próprio dia. */
function diasAteFimDoPeriodo(data) { const d = data || hoje(); return Math.max(1, diasEntre(d, cicloDe(d).ate) + 1); }
/** "até o dia 31" (mês do calendário) ou "até 10 dez" (fim do ciclo). */
function ateOFimDoPeriodo(data) { const d = data || hoje(); return cicloLigado() ? 'até ' + dataCurta(cicloDe(d).ate) : 'até o dia ' + diasNoMes(mesDe(d)); }
/** "o mês" (calendário ou ciclo mensal) ou "o período" (semana e quinzena). */
function oPeriodo() { return cicloLigado() && !cicloMensal() ? 'o período' : 'o mês'; }
function OPeriodo() { const p = oPeriodo(); return p[0].toUpperCase() + p.slice(1); }
/** A linha do herói nos estados de atenção (no lugar do "No mês: entrou · saiu"). */
function linhaEstadoDoDia(e) {
  if (!e || e.estado === 'folga') return '';
  if (e.estado === 'esperando') return '<p class="heroi-mes heroi-estado esperando"><span class="selo-estado">' + NOME_ESTADO.esperando + '</span><span>' + fraseEsperando(e) + '</span></p>';
  if (e.estado === 'recuperacao') {
    return '<p class="heroi-mes heroi-estado recuperacao"><span class="selo-estado">' + icone('entrou') + 'Modo Recuperação</span>' +
      '<span>Abateu <b>' + e.abateuPct + '%</b> do déficit · faltam <b>' + dinheiro(e.deficit) + '</b> para zerar ' + oPeriodo() + '</span></p>';
  }
  return '<p class="heroi-mes heroi-estado contencao"><span class="selo-estado">Contenção</span>' +
    '<span>' + (e.excessoDia ? 'Hoje saiu <b>' + dinheiro(e.excessoDia) + '</b> além do que entrou · ' : '') +
    'para empatar ' + oPeriodo() + ': <b>' + dinheiro(e.metaDia) + '</b> por dia ' + ateOFimDoPeriodo() + '</span></p>';
}

/* v74 · FECHAR O DIA EM UM TOQUE (25/11). Pesquisa: BJ Fogg (Tiny Habits: um gesto pequeno,
   logo depois de algo que já acontece) e Thaler (contabilidade mental: o dia é uma caixinha
   que se fecha). Das 19h às 23h59 o cartão vale para hoje; de 0h a 4h59, para ontem, só para quem
   disse que o dia vira de madrugada (viraDeMadrugada). Tom calmo. */
function diaParaFechar(hora) {
  const h = typeof hora === 'number' ? hora : new Date().getHours();
  if (h >= 19 && h <= 23) return hoje();
  // v81 (revisão 2 de 05/12): "Seu dia de ontem" de madrugada só com o "Sim" (a data padrão é hoje para
  // todo mundo: quem não respondeu ou disse "Não" lança à 01h como hoje, e o cartão de ontem contradizia o herói).
  if (h >= 0 && h < 5) return viraDeMadrugada() ? dataMais(-1) : null;
  return null;
}
function cartaoSeuDia(hora) {
  const d = diaParaFechar(hora);
  if (!d || (S.config.diasFechados && S.config.diasFechados[d])) return '';
  const r = resumoEntre(d, d), ficou = r.resultado;
  /* v91 · O CÉREBRO DO VERO, fatia 1 (18/12, ordem dele: a faixa é o lugar onde o Vero pergunta).
     O trio Entrou/Saiu/Sobrou só aparece quando o herói NÃO está mostrando o mesmo dia (vista Mês ou outro
     dia, e "de ontem" na madrugada): na vista Hoje ele repetia os três números do "Sobrou hoje" (juiz de fora). */
  const repete = inicioVista === 'hoje' && d === hoje();
  const trio = repete ? '' : '<div class="seu-dia-trio">' +
      '<div><span>Entrou</span><b>' + dinheiro(r.entradas) + '</b></div>' +
      '<div><span>Saiu</span><b>' + dinheiro(r.saidas) + '</b></div>' +
      '<div><span>Sobrou</span><b' + (ficou < 0 ? ' class="neg"' : '') + '>' + comSinal(ficou) + '</b></div>' +
    '</div>';
  return '<section class="bloco seu-dia pergunta-do-dia" aria-label="Pergunta do dia">' +
    cabecaDaPergunta(d === hoje() ? 'Fechando o dia' : 'O dia de ontem', '1 toque') +
    '<p class="seu-dia-pergunta">' + (d === hoje() ? 'Seu dia de hoje está todo lançado?' : 'O dia de ontem ficou todo lançado?') + '</p>' +
    trio +
    '<div class="seu-dia-botoes">' +
      '<button class="btn contorno" data-acao="dia-certo" data-ref="' + d + '">Está certo</button>' +
      '<button class="btn contorno" data-acao="dia-faltou" data-ref="' + d + '">Faltou algo</button>' +
    '</div></section>';
}
/* v91 · AS PERGUNTAS DE APRENDER (fatia 1 do cérebro). Regra do plano (casa/_propostas/2026-12-18-cerebro-do-vero/PLANO.md):
   no máximo UMA por dia, só quando o app tem dúvida de verdade, e só se a resposta muda algo que a pessoa vê.
   "Agora não" adia aquela pergunta 3 dias e encerra as perguntas de hoje. A pergunta da madrugada continua na
   folha de lançar, de madrugada: ali é a hora em que ela importa (pergunta no momento, não depois). */
const PERGUNTA_ADIA_DIAS = 3;
function perguntaJaFeitaHoje() { return S.config.perguntouEm === hoje(); }
function perguntaAdiada(chave) { const a = (S.config.perguntaAdiada || {})[chave]; return !!a && a > hoje(); }
function marcarPerguntaRespondida() {
  S.config.perguntouEm = hoje(); S.config.respostasCerebro = (S.config.respostasCerebro || 0) + 1;
  // v97 (F5, placar): os dias em que a pessoa respondeu (os últimos 60)
  const d = S.config.diasComResposta || [];
  if (d.indexOf(hoje()) < 0) S.config.diasComResposta = d.concat([hoje()]).slice(-60);
}
/* ── v97 · F5 · O PLACAR DO PROVEITO (18/12). Pergunta que a pessoa deixa de lado 2 vezes se aposenta: não volta.
   "Deixar de lado" = tocar "Agora não", ou a pergunta aparecer num dia e o dia passar sem resposta. Dia em branco e
   gasto fora do normal se aposentam pelo TIPO (cada um tem uma chave por dia ou por gasto); os outros, um a um.
   A tela "O que o Vero sabe" mostra o placar e as aposentadas, com "Pode perguntar de novo". Só o aparelho. */
const IGNORADA_APOSENTA = 2;
function chaveDeAposentar(k) { return /^(fora|vazio):/.test(k) ? k.split(':')[0] : k; }
function aposentada(k) { return ((S.config.ignoradas || {})[chaveDeAposentar(k)] || {}).n >= IGNORADA_APOSENTA; }
function contarIgnorada(k, rotulo) {
  const a = chaveDeAposentar(k), ig = Object.assign({}, S.config.ignoradas || {});
  ig[a] = { n: ((ig[a] || {}).n || 0) + 1, rotulo: rotulo || (ig[a] || {}).rotulo || '' };
  S.config.ignoradas = ig;
}
/** A pergunta que apareceu num dia que já passou, sem resposta e sem "Agora não", conta como deixada de lado. */
function conferirIgnorada() {
  const t = S.config.perguntaNaTela;
  if (!t || t.dia >= hoje() || t.contada) return;
  // só conta se a pergunta ainda está de pé: quem lançou o dia em branco por outro caminho respondeu do seu jeito
  const viva = candidatasDeAprender().some(function (q) { return q.chave === t.chave; });
  if ((S.config.diasComResposta || []).indexOf(t.dia) < 0 && viva) contarIgnorada(t.chave, t.rotulo);
  S.config.perguntaNaTela = Object.assign({}, t, { contada: true });
}
function diasRespondidos(n) {
  const desde = somaDias(hoje(), -(n - 1));
  return (S.config.diasComResposta || []).filter(function (d) { return d >= desde && d <= hoje(); }).length;
}
/* v92 (18/12, ordem dele: "quem entra não sabe quem é o Vero... nos primeiros meses a mensagem deve nutrir a
   consciência de que, respondendo, o app aprende sobre ela; depois passa para o que faz sentido na situação").
   Fase de aprender: 14 dias desde que o cérebro chegou a este aparelho, ou 5 respostas, o que vier primeiro.
   Quem já usava o app começa a fase no dia da atualização: o cérebro é novo para ele também. */
const APRENDE_DIAS = 14, APRENDE_RESPOSTAS = 5;
function faseDeAprender() {
  if (!S.config.aprendeDesde) S.config.aprendeDesde = hoje();
  return somaDias(S.config.aprendeDesde, APRENDE_DIAS) > hoje() && (S.config.respostasCerebro || 0) < APRENDE_RESPOSTAS;
}
function cabecaDaPergunta(situacao, detalhe) {
  return faseDeAprender()
    ? '<div class="seu-dia-cab"><span class="rotulo">Aprendendo sua rotina</span><a class="seu-dia-sabe" href="#/sabe">cada resposta ajusta o Vero a você ›</a></div>'
    : '<div class="seu-dia-cab"><span class="rotulo">' + situacao + '</span><b>' + detalhe + '</b></div>';
}
/* ── v95 · F2 · O BANCO DE PERGUNTAS (18/12, plano do cérebro). Cada pergunta nasce de um SINAL no que a pessoa
   lançou, se responde com 1 toque e muda algo que se vê na hora, com Desfazer. Ordem: o que evita susto de dinheiro
   (conta que atrasa, dinheiro que chega, gasto fora do normal), depois o que completa o registro (dia em branco),
   depois o jeito (recebe por dia, gasto que se repete, custo do trabalho). O "O de sempre" já aprende sozinho:
   por isso a pergunta "pôr no O de sempre?" não entrou. As marcas ficam só no aparelho (S.config), menos quando a
   resposta cria uma conta ou entrada, que é o mesmo que a pessoa faria pelo formulário. */
const AVISO_ANTES_DIAS = 2;
/** Conta paga depois do vencimento 2 vezes nos últimos 4 meses, ainda sem aviso antes. */
function contaQueAtrasa() {
  const ja = S.config.avisoAntes || {}, nao = S.config.avisoAntesNao || [], desde = mesSomado(mesDe(hoje()), -4);
  return S.contas.filter(function (c) { return c.ativa !== false && !ehEntrada(c) && !c.cartao && !ja[c.id] && nao.indexOf(c.id) < 0; })
    .map(function (c) {
      let n = 0;
      Object.keys(c.pagos || {}).forEach(function (m) { const p = c.pagos[m]; if (m >= desde && p && p.data && p.data > vencimentoEm(c, m)) n++; });
      return { c: c, n: n };
    }).filter(function (x) { return x.n >= 2; }).sort(function (a, b) { return b.n - a.n; })[0] || null;
}
/** Entrada grande que caiu uma vez em cada um dos 2 últimos meses, em dia e valor parecidos, e não é entrada cadastrada. */
const ENTRADA_MINIMA = 30000;
function entradaQueSeRepete() {
  const nao = S.config.entradaNao || [], mesH = mesDe(hoje()), por = {};
  const meses = [mesSomado(mesH, -2), mesSomado(mesH, -1)];
  const nomes = S.contas.filter(ehEntrada).map(function (c) { return sinNorm(c.nome).trim(); });
  lancamentosVistos().forEach(function (l) {
    if (l.tipo !== 'entrada' || l.conta || l.emprestimo || l.origem || l.prog || l.data < meses[0] + '-01' || emprestimoDeOrigem(l)) return;
    const k = chaveDoGasto(l); if (!k) return;
    const m = mesDe(l.data); por[k] = por[k] || {}; (por[k][m] = por[k][m] || []).push(l);
  });
  const out = [];
  Object.keys(por).forEach(function (k) {
    if (nao.indexOf(k) >= 0) return;
    const pm = por[k];
    if (!meses.every(function (m) { return pm[m] && pm[m].length === 1; })) return;
    const ls = meses.map(function (m) { return pm[m][0]; });
    const v = mediana(ls.map(function (l) { return l.centavos; })), d = mediana(ls.map(function (l) { return diaDe(l.data); }));
    if (v < ENTRADA_MINIMA) return;
    if (!ls.every(function (l) { return Math.abs(l.centavos - v) <= v * REPETE_VALOR && Math.abs(diaDe(l.data) - d) <= REPETE_DIA; })) return;
    const ult = ls[1], nome = String(ult.nota || '').trim() || ult.categoria || 'Entrada';
    if (nomes.indexOf(sinNorm(nome.slice(0, 40)).trim()) >= 0) return;
    out.push({ chave: k, nome: nome.slice(0, 40), centavos: ult.centavos, dia: d, categoria: ult.categoria || '', jaEsteMes: !!(pm[mesH] && pm[mesH].length) });
  });
  return out.sort(function (a, b) { return b.centavos - a.centavos; })[0] || null;
}
/** Gasto dos últimos 3 dias 3 vezes acima do normal da categoria (com pelo menos 5 gastos dela em 90 dias). */
function gastoForaDoPadrao() {
  const visto = S.config.foraVisto || {}, h = hoje(), d3 = somaDias(h, -3), d90 = somaDias(h, -90);
  const ls = lancamentosVistos().filter(function (l) { return l.tipo === 'saida' && !l.conta && !l.emprestimo && !l.prog && !l.origem && categoriaDe(l); });
  const cand = ls.filter(function (l) { return l.data >= d3 && l.data <= h && !visto[l.id]; }).sort(function (a, b) { return b.centavos - a.centavos; });
  for (let i = 0; i < cand.length; i++) {
    const l = cand[i], cat = categoriaDe(l);
    const base = ls.filter(function (x) { return x.id !== l.id && categoriaDe(x) === cat && x.data >= d90; }).map(function (x) { return x.centavos; });
    if (base.length < 5) continue;
    if (l.centavos >= 3 * mediana(base) && l.centavos >= 10000) return { l: l, cat: cat };
  }
  return null;
}
/** O dia em branco mais recente entre anteontem e 7 dias atrás (ontem e hoje são do cartão "Seu dia"). */
function diaPassadoVazio() {
  const fech = S.config.diasFechados || {}, ls = lancamentosVistos(), tem = {};
  if (!ls.length) return '';
  let primeiro = ls[0].data;
  ls.forEach(function (l) { tem[l.data] = true; if (l.data < primeiro) primeiro = l.data; });
  for (let i = 2; i <= 7; i++) {
    const d = somaDias(hoje(), -i);
    if (d < primeiro) break;
    if (!tem[d] && !fech[d]) return d;
  }
  return '';
}
function candidatasDeAprender() {
  const out = [];
  const a = contaQueAtrasa();
  if (a) out.push({ chave: 'atrasa:' + a.c.id, rotulo: 'Conta que atrasa', texto: esc(a.c.nome) + ' foi paga depois do vencimento ' + a.n + ' vezes. Mostrar ela no Início ' + AVISO_ANTES_DIAS + ' dias antes de vencer?',
    sim: ['aviso-antes', a.c.id, 'Sim, avisar antes'], nao: ['aviso-antes-nao', a.c.id, 'Não'] });
  const e = entradaQueSeRepete();
  if (e) out.push({ chave: 'entra:' + e.chave, rotulo: 'Dinheiro que chega', texto: esc(e.nome) + ' entrou nos 2 últimos meses perto do dia ' + e.dia + ', por volta de ' + semQuebra(dinheiro(e.centavos)) + '. Marcar como entrada de todo mês?',
    sim: ['entrada-cai', e.chave, 'Sim, marcar'], nao: ['entrada-cai-nao', e.chave, 'Não'] });
  const f = gastoForaDoPadrao();
  if (f) out.push({ chave: 'fora:' + f.l.id, rotulo: 'Gasto fora do normal', texto: esc(String(f.l.nota || '').trim() || f.cat) + ', de ' + semQuebra(dinheiro(f.l.centavos)) + ', ficou bem acima do seu normal em ' + esc(f.cat) + '. Foi só desta vez?',
    sim: ['fora-uma', f.l.id, 'Só desta vez'], nao: ['fora-mes', f.l.id, 'Vai ser todo mês'] });
  const v = diaPassadoVazio();
  if (v) out.push({ chave: 'vazio:' + v, rotulo: 'Dia em branco', texto: rotuloDoDia(v) + ' ficou sem nada lançado. Não teve gasto, ou faltou lançar?',
    sim: ['vazio-fechar', v, 'Não teve gasto'], nao: ['vazio-lancar', v, 'Faltou lançar'] });
  if (!recebe() && !S.config.perguntouDiaria && padraoRendaDiaria().tem) out.push({ chave: 'diaria', rotulo: 'Como você recebe', texto: 'Seu dinheiro entra quase todo dia. Você recebe por dia trabalhado?',
    sim: ['recebe-diaria', 'sim', 'Sim, por dia'], nao: ['recebe-diaria', 'nao', 'Não'] });
  const s = sugestoesDeRepeticao()[0];
  if (s) out.push({ chave: 'rep:' + s.chave, rotulo: 'Gasto que se repete', texto: esc(s.nome) + ' aparece todo mês, perto do dia ' + s.dia + ', por volta de ' + semQuebra(dinheiro(s.centavos)) + '. Virar conta, para o Vero já contar com ele?',
    sim: ['repete-sim', s.chave, 'Sim, virar conta'], nao: ['repete-nao', s.chave, 'Não'] });
  if (!S.config.custoTrabalho && padraoCustoDeTrabalho().tem) out.push({ chave: 'custo-trabalho', rotulo: 'Custo do trabalho', texto: 'Seus gastos com transporte parecem custo do seu trabalho. Separar assim no Painel?',
    sim: ['custo-trabalho', 'sim', 'Sim, separar'], nao: ['custo-trabalho', 'nao', 'Não'] });
  return out.filter(function (q) { return !perguntaAdiada(q.chave) && !aposentada(q.chave); });
}
function perguntaDeAprender() {
  conferirIgnorada();
  if (perguntaJaFeitaHoje()) return '';
  const q = candidatasDeAprender()[0];
  if (!q) return '';
  const t = S.config.perguntaNaTela;
  if (!t || t.dia !== hoje() || t.chave !== q.chave) { S.config.perguntaNaTela = { chave: q.chave, rotulo: q.rotulo, dia: hoje() }; setTimeout(guardar, 0); }
  return '<section class="bloco seu-dia pergunta-do-dia aprender" aria-label="Pergunta do dia" data-pergunta="' + esc(q.chave) + '">' +
    cabecaDaPergunta(q.rotulo, '1 toque') +
    '<p class="seu-dia-pergunta">' + q.texto + '</p>' +
    '<div class="seu-dia-botoes tres">' +
      '<button class="btn contorno forte" data-acao="' + q.sim[0] + '" data-ref="' + esc(q.sim[1]) + '">' + q.sim[2] + '</button>' +
      '<button class="btn contorno" data-acao="' + q.nao[0] + '" data-ref="' + esc(q.nao[1]) + '">' + q.nao[2] + '</button>' +
      '<button class="btn texto" data-acao="pergunta-adiar" data-ref="' + esc(q.chave) + '">Agora não</button>' +
    '</div></section>';
}
function adiarPergunta(chave) {
  const antes = JSON.stringify({ a: S.config.perguntaAdiada || null, p: S.config.perguntouEm || null, i: S.config.ignoradas || null, t: S.config.perguntaNaTela || null });
  S.config.perguntaAdiada = Object.assign({}, S.config.perguntaAdiada || {});
  S.config.perguntaAdiada[chave] = somaDias(hoje(), PERGUNTA_ADIA_DIAS);
  const t = S.config.perguntaNaTela;
  contarIgnorada(chave, t && t.chave === chave ? t.rotulo : '');
  S.config.perguntaNaTela = { chave: chave, rotulo: t && t.chave === chave ? t.rotulo : '', dia: hoje(), contada: true };
  S.config.perguntouEm = hoje(); guardar(); desenhar();
  oferecerDesfazer(aposentada(chave) ? 'Certo, não pergunto mais isso' : 'Pergunto de novo daqui a ' + PERGUNTA_ADIA_DIAS + ' dias', function () {
    const a = JSON.parse(antes);
    if (a.a) S.config.perguntaAdiada = a.a; else delete S.config.perguntaAdiada;
    if (a.p) S.config.perguntouEm = a.p; else delete S.config.perguntouEm;
    if (a.i) S.config.ignoradas = a.i; else delete S.config.ignoradas;
    if (a.t) S.config.perguntaNaTela = a.t; else delete S.config.perguntaNaTela;
    guardar(); desenhar();
  });
}
/** O lugar da pergunta: um cartão por vez. O dia (de noite) primeiro; depois a revisão da semana ou do mês;
    depois a pergunta de aprender. Nada a perguntar: o lugar some. */
function lugarDaPergunta() { return cartaoSeuDia() || cartaoRevisao() || perguntaDeAprender(); }
/** Só o aparelho: S.config não sai para o banco. */
function fecharDia(d) {
  if (!S.config.diasFechados) S.config.diasFechados = {};
  S.config.diasFechados[d] = true;
  guardar();
  oferecerDesfazer('Dia fechado.', null);
  return desenhar();
}
/** A linha da reserva no herói: só aparece com a reserva ligada (acima de zero). */
function linhaReserva(n) {
  return n.reserva > 0 ? '<p class="reserva-linha">Separado neste período: <b>' + dinheiro(n.reserva) + '</b></p>' : '';
}

function telaInicio(n) {
  const p = periodoInicio(), r = resumoEntre(p.de, p.ate);
  const ficou = r.entradas - r.saidas;
  const pct = r.entradas > 0 ? Math.min(100, Math.round(r.saidas / r.entradas * 100)) : (r.saidas ? 100 : 0);
  const pctFicou = r.entradas > 0 ? Math.max(0, Math.round(ficou / r.entradas * 100)) : 0;
  const est = inicioVista === 'hoje' ? estadoDoDia(ficou, n.entradas - n.saidas, diasAteFimDoPeriodo(), rendaJaEntrou(n)) : null;
  const atencao = !!(est && est.estado !== 'folga');
  const classeEstado = (ficou > 0 && !atencao ? ' ganho' : '') + (est ? ' modo-' + est.estado : '');

  const abas = [['hoje', 'Hoje'], ['mes', 'Mês']].map(function (a) {
    return '<button class="aba' + (inicioVista === a[0] ? ' activo' : '') + '" data-acao="inicio-vista" data-ref="' + a[0] + '" aria-pressed="' + (inicioVista === a[0]) + '">' + a[1] + '</button>';
  }).join('') +
    '<label class="aba escolher' + (inicioVista === 'dia' ? ' activo' : '') + '">' + icone('agenda') +
      (inicioVista === 'dia' && inicioDia ? porExtensoData(inicioDia) : 'Outro dia') +
      '<input type="date" id="inicio-dia" max="' + hoje() + '" value="' + (inicioDia || hoje()) + '" aria-label="Escolher o dia"></label>';

  const sobra = Math.max(0, n.limite - n.gastoHoje);
  const podeGastar = inicioVista === 'hoje' && n.limite > 0 && n.livre > 0 && jaTemSaidas() && !contasLogoDepois(n);
  // Recompensa na hora (Hábitos Atômicos: o hábito pega quando o ganho é IMEDIATO): o
  // herói acende por um instante logo depois de um lançamento.
  const ultimo = S.lancamentos.reduce(function (m, l) { return Math.max(m, l.em || 0); }, 0);
  /* 07/11, pedido dele, no celular: "lá em cima vai ser o total de hoje... o saiu é o
     saiu e o entrou tem que estar do lado do saiu". O número grande passa a ser o
     resultado do dia (o Sobrou); Entrou e Saiu ficam lado a lado por baixo. Aprovado em
     imagem. No computador o herói continua o de antes. */
  const celular = !(telaUnica && telaUnica.matches);
  const pulso = Date.now() - ultimo < 5000;
  if (celular) return inicioV2(n, p, r, ficou, est, pulso);
  // v58: no computador, o Início do DNA v3 da marca (19/11). O código antigo abaixo fica de reserva.
  return inicioPC105(n, p, r, ficou, est, pulso);
  const textoPode = podeGastar ?'Pode gastar ' + dinheiro(sobra) + ' hoje' : r.entradas ? pctFicou + '% do que entrou' : '—';
  const heroiCel = '<section class="bloco he heroi heroi-cel' + (Date.now() - ultimo < 5000 ? ' pulso' : '') + classeEstado + '">' +
    '<span class="rotulo">Sobrou ' + p.quando + '</span>' +
    '<div class="numero-grande">' + (ficou < 0 ? '−' : '') + numeroGrande(Math.abs(ficou)) + '</div>' +
    '<small class="heroi-pode">' + textoPode + '</small>' +
    '<div class="heroi-dois">' +
      '<div><span>' + icone('entrou') + 'Entrou</span><b>' + dinheiro(r.entradas) + '</b><small>tudo o que entrou</small></div>' +
      '<div><span>' + icone('saiu') + 'Saiu</span><b>' + dinheiro(r.saidas) + '</b>' +
        '<div class="barra-fina" role="img" aria-label="Saiu ' + pct + '% do que entrou"><i style="width:' + pct + '%"></i></div>' +
        '<small>' + (r.entradas ? pct + '% do que entrou' : r.saidas ? 'Só saiu dinheiro' : 'Nada saiu') + '</small></div>' +
    '</div>' +
    (atencao ? linhaEstadoDoDia(est) : inicioVista !== 'mes' ? '<p class="heroi-mes" data-cede="2">' + rotuloDoMes() + ': entrou <b>' + dinheiro(n.entradas) + '</b> · saiu <b>' + dinheiro(n.saidas) + '</b></p>' : '') +
  '</section>';
  const heroi = celular ? heroiCel : '<section class="bloco he heroi' + (Date.now() - ultimo < 5000 ? ' pulso' : '') + classeEstado + '">' +
    '<span class="rotulo">Entrou ' + p.quando + '</span>' +
    '<div class="numero-grande">' + numeroGrande(r.entradas) + '</div>' +
    '<div class="heroi-dois">' +
      '<div><span>' + icone('saiu') + 'Saiu</span><b>' + dinheiro(r.saidas) + '</b>' +
        '<div class="barra-fina" role="img" aria-label="Saiu ' + pct + '% do que entrou"><i style="width:' + pct + '%"></i></div>' +
        '<small>' + (r.entradas ? pct + '% do que entrou' : r.saidas ? 'Só saiu dinheiro' : 'Nada saiu') + '</small></div>' +
      '<div class="sobrou"><span>Sobrou</span><b>' + (ficou < 0 ? '−' : '') + dinheiro(Math.abs(ficou)) + '</b><small>' +
        (podeGastar ? 'Pode gastar ' + dinheiro(sobra) + ' hoje' : r.entradas ? pctFicou + '% do que entrou' : '—') + '</small></div>' +
    '</div>' +
    (atencao ? linhaEstadoDoDia(est) : inicioVista !== 'mes' ? '<p class="heroi-mes" data-cede="2">' + rotuloDoMes() + ': entrou <b>' + dinheiro(n.entradas) + '</b> · saiu <b>' + dinheiro(n.saidas) + '</b></p>' : '') +
  '</section>';

  return '<div class="painel inicio">' +
    '<nav class="abas filtros" aria-label="Período">' + abas + '</nav>' +
    (celular ? avisoPagoPorOutro(true) : '') +
    atalhosHtml() +
    heroi +
    (celular ? faixaAgenda() : '') +
    secaoParaOndeTiles(p) +
    (celular ? '' : conversaCartao()) +
    listaInicio(p) +
    cartaoContas(n) +
    calendarioDoMes() +
    (inicioVista === 'mes' ? secaoPorDia(n) : '') +
    avisos() +
    (celular ? conversaCartao() : '') +
  '</div>';
}

/* ── v56 · INÍCIO v2 NO CELULAR (17/11, aprovado por ele às 15h58) ───────────────────────
   Board InicioV2 do canvas, levado ao código. A marca mudou por ordem dele (15h48): cor só
   com significado. Verde = entrou e saldo a favor; âmbar = Modo Recuperação; coral = só
   déficit (Contenção), nunca uma saída comum. A regra dos três estados continua a mesma
   (estadoDoDia, v54): o que mudou é a forma de dizer, agora com selo de cor + palavra.
   Ordem: carteira · período · herói · O de sempre (1 toque) · Lançamentos de hoje · o resto
   do Início por baixo. A linha da lista é o botão de editar: o lápis e a lixeira saíram
   (apagar vive dentro da folha, e o Desfazer salva o toque errado). */
const NOME_ESTADO = { folga: 'Folga Real', recuperacao: 'Modo Recuperação', contencao: 'Contenção', esperando: 'Esperando a entrada' };
/** v81 (L1.5): a ficha "O que significa" do herói. O "?" é pequeno no desenho; a área de toque tem 44px (CSS). */
function botaoSignifica() {
  return '<button type="button" class="sig-btn" data-acao="significa" aria-label="O que significa">?</button>';
}
function abrirSignifica() {
  const item = function (t, d) { return '<div class="sig-item"><b>' + t + '</b><p class="frase">' + d + '</p></div>'; };
  abrirForm('O que significa',
    item('Sobrou', 'O que entrou menos o que saiu no dia. Toque num dia do calendário para ver outro; o mês inteiro está no Painel. Conta fixa paga num dia não entra no Sobrou daquele dia: ela pertence ao mês.') +
    item('Somar dias', 'No calendário do Início, toque em "Somar dias" (ou segure o dedo num dia) e marque os dias: o Vero soma o que entrou e saiu neles.'),
    function () { fecharFolhas(); }, 'Entendi');
}
/** v81 (L1.6): o herói antes de a renda do ciclo entrar. Diz o que já saiu, sem "abaixo de zero". */
function fraseEsperando(e) {
  const quando = cicloLigado() ? 'neste período' : 'este mês';
  return 'Ainda não entrou dinheiro ' + quando + '. Até agora saiu <b>' + dinheiro(e.saiu) + '</b>. Quando a entrada cair, lance no + e o Vero refaz a conta.';
}
/** "+R$ 90,00" / "−R$ 22,50": o sinal fora do dinheiro, para o "esconder valores" valer. */
function comSinal(c) { return (c > 0 ? '+' : c < 0 ? '−' : '') + dinheiro(Math.abs(c)); }
/** Duas letras para o azulejo da linha: "Gás da moto" → "GA". */
function siglaDe(nome) { return semAcentoMin(nome).replace(/[^a-z0-9]/g, '').slice(0, 2).toUpperCase() || '•'; }

function seletorCarteiraV2() {
  // v60 (19/11, ele: "se eu tivesse 5 pessoas em casa, iam ficar 5 seletores lá em cima"): o Início do
  // celular usa o MESMO botão do topo das outras telas ("Total ▾" abre a lista). Esta fila de abas saiu.
  return '';
  const lista = carteiras();
  if (!haContas() || lista.length < 2) return '';
  const v = contaVista();
  const op = function (ref, nome) {
    const on = v === ref;
    return '<button type="button" class="v2-seg-op' + (on ? ' activo' : '') + '" data-acao="ver-conta" data-ref="' + esc(ref) + '" aria-pressed="' + on + '">' + esc(nome) + '</button>';
  };
  return '<div class="v2-seg" role="group" aria-label="Carteira" style="--n:' + (lista.length + 1) + '">' +
    op('todos', 'Total') + lista.map(function (c) { return op(c.id, c.nome); }).join('') + '</div>';
}

/** A frase de baixo do herói. Nos estados de atenção, orienta (nunca culpa); no resto, o mês. */
/** v65 (25/11): "pode gastar R$ 10 hoje" aparecia sem dizer de onde vinha (achado no vídeo dele).
    É o limite do dia menos o que já saiu hoje; com saída no dia, a conta fica à vista. */
/** v77: contas que vencem logo depois deste período (até 10 dias). O limite do dia só desconta as deste período:
    em 30/11 dizia "Pode gastar" sem contar as contas de 5/12. Com elas por perto, a frase mostra as contas. */
function contasLogoDepois(n) {
  const fim = n.ciclo.ate, ate = dataMais(10);
  if (ate <= fim) return null;
  let soma = 0, ultimo = '';
  [mesDe(fim), mesSeguinte(mesDe(fim))].forEach(function (m) {
    contasPorPagar(m).forEach(function (c) {
      const v = vencimentoEm(c, m);
      if (v > fim && v <= ate) { soma += faltaDaConta(c, m); if (v > ultimo) ultimo = v; }
    });
  });
  return soma ? { soma: soma, ate: ultimo } : null;
}
function contaDoPode(n) {
  return n && n.gastoHoje > 0 && n.limite > 0 ? ': o limite do dia é ' + dinheiro(n.limite) + ' e já saíram ' + dinheiro(n.gastoHoje) : '';
}
/** v89 (18/12): "O mês está R$ 481 abaixo de zero" ele leu como o dinheiro da carteira. É o resultado do
    período (entrou − saiu), sem o que sobrou do mês anterior: a frase agora diz isso com as palavras do dia a dia. */
function frasePassouDoQueEntrou(est) {
  return (oPeriodo() === 'o mês' ? 'Neste mês' : 'Neste período') + ' saiu <b>' + dinheiro(est.deficit) + '</b> a mais do que entrou.';
}
function linhaHeroiV2(n, r, est, pctFicou, pode) {
  if (est && est.estado === 'recuperacao') {
    return 'O dia abateu <b>' + est.abateuPct + '%</b> do déficit. Faltam <b>' + dinheiro(est.deficit) + '</b> para zerar ' + oPeriodo() + ': segure os extras até lá.';
  }
  if (est && est.estado === 'contencao') {
    return frasePassouDoQueEntrou(est) + ' Para empatar: <b>' + dinheiro(est.metaDia) + '</b> por dia ' + ateOFimDoPeriodo() + '.';
  }
  if (est && est.estado === 'esperando') return fraseEsperando(est);
  if (inicioVista !== 'hoje') return r.entradas ? '<b>' + pctFicou + '%</b> do que entrou ficou.' : '';
  let t = rotuloDoMes() + ': <b>' + comSinal(n.entradas - n.saidas) + '</b> até hoje.';
  const logo = contasLogoDepois(n);
  if (logo) return t + ' Até ' + dataCurta(logo.ate) + ' vencem mais <b>' + dinheiro(logo.soma) + '</b> em contas.';
  if (pode !== null) return t + ' Pode gastar <b>' + dinheiro(pode) + '</b> hoje' + contaDoPode(n) + '.';
  // A próxima conta da semana já cabe no livre de verdade (que já desconta as contas por pagar)?
  const prox = itensProximos().filter(function (it) { return it.tipo === 'conta' && it.data >= hoje(); })[0];
  if (prox && n.livre >= 0) {
    const quando = prox.data === hoje() ? 'hoje' : prox.data === dataMais(1) ? 'amanhã' : SEMANA[dataDe(prox.data).getDay()].toLowerCase();
    t += ' Já dá para pagar ' + esc(prox.nome) + ' de ' + quando + ' (' + dinheiro(prox.centavos) + ').';
  }
  return t;
}

function heroiV2(n, p, r, ficou, pctFicou, est, pode, pulso) {
  const e = est && est.estado;
  // Coral só no déficit (Contenção, ou o mês fechado abaixo de zero); verde só no a favor
  // sem mês negativo por trás; no Modo Recuperação o número fica neutro: o dia foi bom,
  // mas não é para festejar.
  // v81 (decisão do dono, 04/12 18h56): o vermelho SAI da Contenção. O déficit se lê pela forma (selo em
  // bloco invertido) e pelo sinal (−), nunca por uma cor de culpa. O verde do "a favor" fica.
  const cor = e === 'recuperacao' || e === 'contencao' || e === 'esperando' ? '' : ficou > 0 ? ' verde' : '';
  return '<section class="v2-heroi' + (e ? ' modo-' + e : '') + (e === 'folga' ? ' ganho' : '') + (pulso ? ' pulso' : '') + '" aria-label="Sobrou ' + esc(p.quando) + '">' +
    '<div class="v2-heroi-cabeca"><span class="v2-heroi-rotulo">Sobrou ' + p.quando + '</span>' +
      // v102 (20/12 14h20, ele: "essas contenção" sai): sem selo do dia; a frase embaixo já diz o que fazer
      botaoSignifica() + '</div>' +
    '<div class="v2-numero' + cor + '">' + (ficou > 0 ? '+' : ficou < 0 ? '−' : '') + numeroGrande(Math.abs(ficou)) + '</div>' +
    '<div class="v2-dois">' +
      '<div><span>Entrou</span><b class="' + (r.entradas ? 'v-verde' : '') + '">' + (r.entradas ? '+' : '') + dinheiro(r.entradas) + '</b></div>' +
      '<div><span>Saiu</span><b>' + (r.saidas ? '−' : '') + dinheiro(r.saidas) + '</b></div>' +
    '</div>' +
    // v104: sem a frase de baixo (ver heroiPCv3)
  '</section>';
}

function oDeSempreV2() {
  const lista = atalhosRepetidos();
  if (!lista.length) return '';
  return '<section class="v2-sempre" aria-label="O de sempre"><h2 class="v2-titulo">O de sempre <span>· 1 toque lança</span></h2>' +
    '<div class="v2-sempre-grade">' + lista.map(function (l) {
      const e = l.tipo === 'entrada', nome = String(l.nota).trim();
      return '<button type="button" class="v2-atalho" data-acao="repetir" data-ref="' + esc(l.id) + '" aria-label="Lançar de novo: ' + esc(nome) + ', ' + (e ? 'entrou ' : 'saiu ') + dinheiro(l.centavos) + '">' +
        '<span title="' + esc(nome) + '">' + esc(nome) + '</span><b' + (e ? ' class="v-verde"' : '') + '>' + (e ? '+' : '') + dinheiro(l.centavos) + '</b></button>';
    }).join('') + '</div></section>';
}

function listaV2(p) {
  const todos = lancamentosVistos().filter(function (l) { return l.data >= p.de && l.data <= p.ate; })
    .sort(function (a, b) { return a.data < b.data ? 1 : a.data > b.data ? -1 : (b.em || 0) - (a.em || 0); });
  const umDia = p.de === p.ate;
  const linhas = todos.map(function (l) {
    const cat = categoriaDe(l), e = l.tipo === 'entrada';
    const nome = String(l.nota || '').trim() || cat || 'Sem nome';
    // a hora só quando é um carimbo de verdade (dados antigos têm "em" pequeno, e davam 21:00)
    const hora = l.em > 1e12 ? new Date(l.em).toTimeString().slice(0, 5) : '';
    const umaVez = (S.config.foraVisto || {})[l.id] === 'uma' ? 'só desta vez' : '';   // v95: resposta da pergunta
    const sub = umDia ? [cat || (e ? 'Entrada' : 'Saída'), !e && naturezaDe(l) === 'emocao' ? 'gosto' : '', umaVez, hora]
                      : [rotuloDoDia(l.data), cat, umaVez];
    return '<button type="button" class="v2-linha" data-acao="editar" data-ref="' + esc(l.id) + '" aria-label="Editar ' + esc(nome) + '">' +
      '<span class="v2-sigla' + classeCor(familiaDoLancamento(l)) + '" aria-hidden="true">' + esc(siglaDe(nome)) + '</span>' +
      '<span class="v2-linha-nome"><b>' + esc(nome) + '</b><small>' + esc(sub.filter(Boolean).join(' · ')) + '</small></span>' +
      '<b class="v2-valor' + (e ? ' v-verde' : '') + '">' + (e ? '+' : '−') + dinheiro(l.centavos) + '</b></button>';
  }).join('');
  const titulo = 'Lançamentos ' + ({ hoje: 'de hoje', ontem: 'de ontem', 'este mês': 'deste mês' }[p.curto] || p.curto);
  return '<section class="v2-lista" aria-label="' + esc(titulo) + '">' +
    '<div class="v2-lista-cabeca"><h2 class="v2-titulo">' + titulo + '</h2>' + (linhas ? '<small>toque para editar</small>' : '') + '</div>' +
    (linhas || '<p class="v2-vazio">Nada lançado ' + p.curto + '. Toque no + para lançar.</p>') +
  '</section>';
}

function inicioV2(n, p, r, ficou, est, pulso) {
  return '<div class="painel inicio v2">' +
    seletorCarteiraV2() + avisoPagoPorOutro(true) +
    diaNoTopo(n, p, r, ficou, est, true, pulso) + avisoDaAgenda() + calendario105(n, true) +   // v107: o dia, o aviso da agenda e o calendário abrem o app
    oDeSempreV2() + botaoNotinha() +
    listaV2(p) +
    ondeFoiNoMes(n) + oQueVemNoMes(n) +   // v105: as mesmas duas listas do PC
    lugarDaPergunta() +   // v91: o lugar da pergunta (o dia, a revisão, ou uma pergunta de aprender)
    avisos() +
    conversaCartao() +
  '</div>';
}

/* ── v58 · INÍCIO NO COMPUTADOR, DNA v3 DA MARCA (19/11, ordem dele: "vamos construir...
   completamente funcional") ─────────────────────────────────────────────────────────────
   Fonte: boards M2_* aprovados em imagem e casa/_referencias/2026-11-18-analise-azul (o painel
   azul dele, medido). Persona: casa/ESTUDO - publico, ICP e persona do Vero. Três mudanças de
   fundo: (1) o número grande é o que AINDA PODE GASTAR HOJE (quem ganha por dia decide gasto a
   gasto); (2) toda tela traz uma "Leitura do Vero", uma frase calma que muda a cada abertura;
   (3) o mês vira um calendário grande, com o que saiu em cada dia e as contas no vencimento. */
function vazamentoDaSemana() {
  const ate = hoje(), de = iso(new Date(dataDe(ate).getTime() - 6 * 86400000)), g = {};
  lancamentosVistos().forEach(function (l) {
    if (l.tipo !== 'saida' || l.conta || l.emprestimo || l.data < de || l.data > ate || naturezaDe(l) !== 'emocao') return;
    const nome = String(l.nota || categoriaDe(l) || '').trim(), k = semAcentoMin(nome);
    if (!k) return;
    const x = g[k] || (g[k] = { nome: nome, vezes: 0, dias: {}, total: 0 });
    x.vezes++; x.dias[l.data] = true; x.total += l.centavos;
  });
  const top = Object.keys(g).map(function (k) { return g[k]; }).filter(function (x) { return x.vezes >= 3; })
    .sort(function (a, b) { return b.total - a.total; })[0];
  return top ? Object.assign(top, { nDias: Object.keys(top.dias).length }) : null;
}
/* v62 (20/11, pedido dele: "entrou, saiu e sobrou devem ser a informação principal"): o herói do
   PC fica igual ao do celular. O número grande é SEMPRE o "Sobrou", com Entrou e Saiu logo abaixo;
   o estado do dia (pode gastar, recuperação, empatar o mês) desce para a frase de orientação.
   Mesmo lugar todo dia = o olho acha sem procurar. Vermelho só na Contenção, no selo e no ponto: o número fica neutro (v60). */
function heroiPCv3(n, p, r, ficou, est, pode, pulso) {
  const e = est && est.estado;
  let sub;
  if (e === 'contencao') {
    sub = frasePassouDoQueEntrou(est) + ' Para empatar: <b>' + dinheiro(est.metaDia) + '</b> por dia ' + ateOFimDoPeriodo() + '.';
  } else if (e === 'recuperacao') {
    sub = 'O dia abateu <b>' + est.abateuPct + '%</b> do déficit. Faltam <b>' + dinheiro(est.deficit) + '</b> para zerar ' + oPeriodo() + '.';
  } else if (e === 'esperando') {
    sub = fraseEsperando(est);
  } else if (inicioVista === 'hoje' && contasLogoDepois(n)) {
    const logo = contasLogoDepois(n);
    sub = 'Até ' + dataCurta(logo.ate) + ' vencem mais <b>' + dinheiro(logo.soma) + '</b> em contas.';
  } else if (pode !== null) {
    sub = 'Ainda pode gastar <b>' + dinheiro(pode) + '</b> hoje' + contaDoPode(n) + '. As contas já estão de fora.';
  } else {
    sub = r.entradas ? Math.max(0, Math.round(ficou / r.entradas * 100)) + '% do que entrou ficou.' : 'Nada entrou ' + p.curto + '.';
  }
  return '<section class="bloco v3-heroi' + (pulso ? ' pulso' : '') + (e ? ' modo-' + e : '') + '">' +
    '<div class="v3-heroi-cabeca"><span class="v3-rot">Sobrou ' + p.quando + '</span>' + botaoSignifica() + '</div>' +
    '<div class="v3-numero">' + (ficou > 0 ? '+' : ficou < 0 ? '−' : '') + numeroGrande(Math.abs(ficou)) + '</div>' +
    '<div class="v3-dois">' +
      '<div><span>Entrou</span><b>' + (r.entradas ? '+' : '') + dinheiro(r.entradas) + '</b></div>' +
      '<div><span>Saiu</span><b>' + (r.saidas ? '−' : '') + dinheiro(r.saidas) + '</b></div>' +
    '</div>' +
    avisoHojeAmanha() +
    // v104 (20/12 18h27, ele: "muito excesso de informação"): sem a frase de baixo; o que fazer está no Painel
    linhaCarteiraHeroi() +   // v89
  '</section>';
}
function inicioPCv3(n, p, r, ficou, est, abas, pode, pulso) {
  return '<div class="painel inicio v3">' +
    '<div class="v3-faixa"><nav class="abas filtros" aria-label="Período">' + abas + '</nav></div>' +
    avisoPagoPorOutro(true) +
    '<div class="v3-esq">' + '<div class="v3-esq-topo">' + heroiPCv3(n, p, r, ficou, est, pode, pulso) + linhaReserva(n) + '</div>' +
      '<section class="bloco v3-hoje">' + oDeSempreV2() + listaV2(p) + '</section>' +
      cartaoContas(n) + '</div>' +
    '<div class="v3-dir">' + '<div class="v3-cal-pilha">' + lugarDaPergunta() + calendarioDoMes(true) + '</div>' + conversaCartao() + '</div>' +
  '</div>';
}

/** Os lançamentos que ele REPETE (mesmo nome, mesmo valor, mesmo tipo, 2+ vezes nos
    últimos 45 dias), os três mais frequentes. 04/11: a diária cai quase todo dia e ele
    digita por ditado — repetir tem de ser um toque, não uma folha inteira. */
function atalhosRepetidos() {
  const desde = iso(new Date(Date.now() - 45 * 86400000)), conta = {};
  lancamentosVistos().forEach(function (l) {
    if (l.data < desde || l.conta || l.emprestimo || !String(l.nota || '').trim()) return;
    const k = l.tipo + '|' + sinNorm(l.nota) + '|' + l.centavos;
    if (!conta[k]) conta[k] = { n: 0, l: l };
    conta[k].n++;
    if ((l.em || 0) > (conta[k].l.em || 0)) conta[k].l = l;
  });
  return Object.keys(conta).map(function (k) { return conta[k]; })
    .filter(function (x) { return x.n >= 2; })
    .sort(function (a, b) { return b.n - a.n; }).slice(0, 3).map(function (x) { return x.l; });
}

function atalhosHtml() {
  const lista = atalhosRepetidos();
  if (!lista.length) return '';
  return '<div class="atalhos" role="group" aria-label="Lançar de novo com um toque">' +
    '<span class="atalhos-rotulo">De novo, num toque</span>' +
    lista.map(function (l) {
      return '<button class="atalho ' + (l.tipo === 'entrada' ? 'e-entrada' : 'e-saida') + '" data-acao="repetir" data-ref="' + l.id + '">' +
        icone(l.tipo === 'entrada' ? 'entrou' : 'saiu') + esc(String(l.nota).trim()) + ' <b>' + dinheiro(l.centavos) + '</b></button>';
    }).join('') + '</div>';
}

/** v77: os atalhos podem trocar de lugar depois do 1º toque; um 2º toque em menos de 0,6 s é o mesmo gesto. */
let ultimoToqueRepetir = -1e9;
function tocarRepetir(ref) {
  const agora = Date.now(), cedo = Math.abs(agora - ultimoToqueRepetir) < 600;
  ultimoToqueRepetir = agora;
  return cedo ? undefined : repetirLancamento(ref);
}
let ultimaRepeticao = { chave: '', em: -1e9 };
function repetirLancamento(ref) {
  const o = S.lancamentos.find(function (x) { return x.id === ref; });
  if (!o) return;
  // v77: toque duplo no mesmo atalho lançava duas vezes. Duas diárias iguais de verdade têm mais de 1 segundo entre elas.
  // Compara o gasto, não o id: depois do 1º toque o atalho é redesenhado com o id do lançamento novo.
  const chave = [o.tipo, o.centavos, String(o.nota || '').trim().toLowerCase(), o.vaga || ''].join('|'), passou = Math.abs(Date.now() - ultimaRepeticao.em);
  if (ultimaRepeticao.chave === chave && passou < 1200) return;
  ultimaRepeticao = { chave: chave, em: Date.now() };
  // v66: a cópia leva a categoria (ou a que a descrição pede, se o original não tinha) e o
  // básico/gosto; antes ficava sem os dois e caía nas categorias picadas.
  const cat = o.categoria || (o.tipo === 'saida' ? categoriaParaNota(o.nota) : categoriaAprendida(o.nota)) || '';
  const l = { id: id(), tipo: o.tipo, centavos: o.centavos, data: hoje(), nota: o.nota, categoria: cat,
    conta: null, emprestimo: null, em: Date.now(), vaga: o.vaga };
  if (o.tipo === 'saida' && (o.natureza === 'emocao' || o.natureza === 'necessario')) l.natureza = o.natureza;
  S.lancamentos.push(l);
  guardar();
  desenhar();
  oferecerDesfazer((l.tipo === 'saida' ? 'Saiu ' : 'Entrou ') + dinheiro(l.centavos) + ' · ' + String(l.nota).trim(), function () {
    S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== l.id; });
    guardar(); desenhar();
  });
}

/** Porcentagens inteiras que somam 100 (maior resto). 04/11: 60+18+13+10 dava 101%,
    porque 17,5 e 12,5 arredondavam os dois para cima. */
function partesDe100(valores) {
  const total = valores.reduce(function (a, v) { return a + v; }, 0);
  if (!total) return valores.map(function () { return 0; });
  const brutos = valores.map(function (v) { return v / total * 100; });
  const inteiros = brutos.map(Math.floor);
  let falta = 100 - inteiros.reduce(function (a, v) { return a + v; }, 0);
  brutos.map(function (b, i) { return { i: i, resto: b - inteiros[i] }; })
    .sort(function (a, b) { return b.resto - a.resto; })
    .forEach(function (x) { if (falta > 0) { inteiros[x.i]++; falta--; } });
  return inteiros;
}

/** O que falta pagar no mês, com as próximas em fichas e a primeira acesa. */
/* 16/11 (o mesmo print): o espaço entre as fichas e o "Paguei" passa a mostrar o mês das
   contas inteiro, paga ou não. As fichas dizem o que vem; isto diz onde o mês está. */
function mesDasContas() {
  if (!(telaUnica && telaUnica.matches)) return '';
  const mes = cicloDe(hoje()).mes, h = hoje();
  const lista = contasVistas().filter(function (c) {
    return contaValeNoMes(c, mes);
  }).map(function (c) { return { c: c, venc: vencimentoEm(c, mes), falta: faltaDaConta(c, mes), valor: valorNaVista(c) }; })
    .sort(function (a, b) { return a.venc < b.venc ? -1 : a.venc > b.venc ? 1 : 0; });
  if (!lista.length) return '';
  const pagas = lista.filter(function (x) { return x.falta === 0; }).length;
  const pago = lista.reduce(function (a, x) { return a + x.valor - x.falta; }, 0);
  const total = lista.reduce(function (a, x) { return a + x.valor; }, 0);
  return '<div class="mes-contas"><div class="mc-cabeca"><span>' + nomeDoMes(mes).charAt(0).toUpperCase() + nomeDoMes(mes).slice(1) + '</span>' +
      '<span>' + pagas + ' de ' + lista.length + ' pagas · ' + dinheiro(pago) + ' de ' + dinheiro(total) + '</span></div>' +
    '<div class="barra-fina mc-barra" role="img" aria-label="' + pagas + ' de ' + lista.length + ' contas pagas"><i style="width:' + (total ? Math.round(pago / total * 100) : 0) + '%"></i></div>' +
    '<div class="mc-lista">' + lista.map(function (x) {
      const paga = x.falta === 0, venceu = !paga && x.venc < h;
      return '<div class="mc-linha' + (paga ? ' paga' : '') + (venceu ? ' venceu' : '') + '">' +
        '<span class="mc-dia">dia ' + diaDe(x.venc) + '</span><span class="mc-nome">' + esc(x.c.nome) + '</span>' +
        '<span class="mc-estado">' + (paga ? icone('certo') + 'paga' : venceu ? 'venceu' : 'falta') + '</span>' +
        '<b>' + dinheiro(paga ? x.valor : x.falta) + '</b></div>';
    }).join('') + '</div></div>';
}

function cartaoContas(n) {
  // O que tem data vem primeiro: a ficha acesa é a que vence mais cedo, não a "sem data".
  const itens = itensProximos().sort(function (a, b) { return (a.semData ? 1 : 0) - (b.semData ? 1 : 0); }), h = hoje();
  if (!n.contasFalta && !n.euDevo && !itens.length) return '';
  const fichas = itens.slice(0, 2).map(function (it, i) {
    const dd = it.semData ? null : diasEntre(h, it.data);
    const prazo = dd === null ? 'Sem data' : dd < 0 ? 'Venceu' : dd === 0 ? 'Hoje' : dd === 1 ? 'Amanhã' : 'Em ' + quantosDias(dd);
    return '<div class="conta-ficha' + (i === 0 ? ' acesa' : '') + '"><small>' + prazo + '</small><b>' + esc(it.nome) + '</b><span>' + dinheiro(it.centavos) + '</span></div>';
  }).join('');
  const primeira = itens[0];
  // "Com o que sobrou, a Luz de R$ 180 em 4 dias está coberta?" — a pergunta que o
  // número solto de 1.280 não respondia. Ganho primeiro: quanto JÁ está coberto.
  const rh = resumoEntre(h, h), sobrouHoje = Math.max(0, rh.entradas - rh.saidas);
  let cobre = '';
  if (primeira && primeira.tipo === 'conta' && sobrouHoje > 0) {
    const pc = Math.min(100, Math.floor(sobrouHoje / primeira.centavos * 100));
    cobre = '<div class="cobre" data-cede="1"><span>' + (pc >= 100 ? 'O que sobrou hoje já paga a ' + esc(primeira.nome) + ' inteira.'
      : 'O que sobrou hoje já cobre <b>' + pc + '%</b> da ' + esc(primeira.nome) + ' · faltam ' + dinheiro(primeira.centavos - sobrouHoje)) + '</span>' +
      '<div class="barra-cobre"><i style="width:' + pc + '%"></i></div></div>';
  }
  return '<section class="bloco contas-cartao">' +
    '<div class="cabeca-linha"><span class="rotulo">Falta pagar</span><a class="ver-todos" href="#/contas">Contas</a></div>' +
    '<div class="numero-grande valor-medio" data-falta-pagar="' + n.contasFalta + '">' + numeroGrande(n.contasFalta) + '</div>' +
    linhaDividas(n) +
    (n.aReceber ? '<small class="nota" data-cede="2">A receber ' + dinheiro(n.aReceber) + '</small>' : '') +
    (fichas ? '<div class="contas-fichas">' + fichas + '</div>' : '<p class="nota">Nada vence nos próximos 7 dias.</p>') +
    cobre + mesDasContas() +
    (primeira ? '<button class="btn contorno" data-acao="' + (primeira.acao || (primeira.tipo === 'conta' ? 'pagar' : 'devolvi')) + '" data-ref="' + esc(primeira.ref) + '">' +
      (primeira.tipo === 'conta' ? 'Paguei ' + esc(primeira.nome) : esc(primeira.nome.replace(/^Devolver/, 'Já devolvi'))) + '</button>' : '') +
  '</section>';
}

/** Os lançamentos do período, em navy, com os filtros em pílula. Tocar abre a folha. */
function listaInicio(p) {
  const todos = lancamentosVistos().filter(function (l) { return l.data >= p.de && l.data <= p.ate; })
    .sort(function (a, b) { return a.data < b.data ? 1 : a.data > b.data ? -1 : (b.em || 0) - (a.em || 0); });
  const ent = todos.filter(function (l) { return l.tipo === 'entrada'; }).length;
  const filtros = [['todos', 'Todos', todos.length], ['entrada', 'Entrou', ent], ['saida', 'Saiu', todos.length - ent]];
  const lista = inicioFiltro === 'todos' ? todos : todos.filter(function (l) { return l.tipo === inicioFiltro; });
  const pilulas = todos.length ? '<div class="pilulas" role="group" aria-label="Mostrar">' + filtros.map(function (f) {
    return '<button class="pilula' + (inicioFiltro === f[0] ? ' activo' : '') + '" data-acao="inicio-filtro" data-ref="' + f[0] + '">' + f[1] + ' <span>' + f[2] + '</span></button>';
  }).join('') + '</div>' : '';
  const linhas = lista.map(function (l) {
    const cat = categoriaDe(l), e = l.tipo === 'entrada';
    // A hora em cada linha (04/11): com o "de novo num toque", duas diárias iguais
    // pareciam um engano; com a hora, vê-se que são duas.
    const hora = l.em ? ' · ' + new Date(l.em).toTimeString().slice(0, 5) : '';
    const sub = p.de === p.ate ? (cat || (e ? 'Entrada' : 'Saída')) + hora : rotuloDoDia(l.data) + (cat ? ' · ' + cat : '');
    const nome = esc(String(l.nota || '').trim() || cat || 'Sem nome');
    // 04/11, pedido dele: "tem que ter a opção de apagar, caso eu lance errado". O
    // apagar já existia, mas escondido dentro da folha de corrigir. Agora fica na linha,
    // e o "Desfazer" que aparece em baixo salva o toque errado.
    return '<div class="item-linha">' +
      '<button class="item ' + (e ? 'e-entrada' : 'e-saida') + '" data-acao="editar" data-ref="' + l.id + '" aria-label="Corrigir ' + nome + '">' +
      '<span class="item-ico' + classeCor(familiaDoLancamento(l)) + '">' + icone(l.emprestimo || emprestimoDeOrigem(l) ? 'pessoa' : e ? 'entrou' : 'saiu') + '</span>' +
      '<span class="item-nome"><span class="item-titulo">' + nome + '</span><small>' + esc(sub) + '</small></span>' +
      '<b class="item-valor">' + (e ? '+' : '−') + dinheiro(l.centavos) + '</b></button></div>';
      // v60: lápis e lixeira saíram da linha (um gesto só em todas as telas: tocar corrige).
      // O "Apagar este lançamento" é o último botão da folha que abre, com Desfazer depois.
  }).join('');
  return '<section class="bloco lista-inicio">' +
    '<div class="cabeca-linha"><h2 class="titulo-cartao">Lançamentos<span class="titulo-periodo"> ' + p.curto + '</span></h2>' + pilulas + '</div>' +
    (linhas ? '<div class="lista-itens">' + linhas + '</div>' : '<p class="vazio">Nada lançado ' + p.curto + '. Toque em + Novo lançamento.</p>') +
    (p.de === p.ate && p.de === hoje() ? ultimosDias() : '') +
  '</section>';
}

/* 16/11, pedido dele (print com o espaço riscado): "não tô gostando desses espaços". No
   computador, por baixo do dia de hoje, os dias anteriores: entrou, saiu, sobrou, como ele
   já lê o dia. Quem ganha por dia compara o dia com os dias (é o número dele). As contas
   fixas ficam fora, a mesma regra do "Sobrou hoje". Um toque abre o dia. */
function ultimosDias() {
  if (!(telaUnica && telaUnica.matches)) return '';
  const linhas = [];
  for (let k = 1; k <= 14 && linhas.length < 6; k++) {
    const d = dataMais(-k), r = resumoEntre(d, d);
    if (!r.entradas && !r.saidas) continue;
    const ficou = r.entradas - r.saidas;
    linhas.push('<button class="ud-linha" data-acao="dia-ver" data-ref="' + d + '">' +
      '<span class="ud-dia">' + (k === 1 ? 'Ontem' : SEM_CURTA[dataDe(d).getDay()] + ', ' + diaDe(d)) + '</span>' +
      '<span class="ud-num">' + dinheiro(r.entradas) + '</span><span class="ud-num">' + dinheiro(r.saidas) + '</span>' +
      '<b class="ud-num' + (ficou < 0 ? ' neg' : '') + '">' + (ficou < 0 ? '−' : '') + dinheiro(Math.abs(ficou)) + '</b></button>');
  }
  if (!linhas.length) return '';
  return '<div class="ultimos-dias"><div class="ud-cabeca"><span>Antes</span><span>Entrou</span><span>Saiu</span><span>Sobrou</span></div>' +
    '<div class="ud-lista">' + linhas.join('') + '</div></div>';
}

/** "Para onde foi" na linguagem da faixa de cima (v15, revisão de 04/11): cada destino
    com o valor fino e grande e a barra gelo da sua parte. As fichas antigas, quadradas e
    em negrito, eram o primeiro sítio onde se via que "não mudou nada". */
function secaoParaOndeTiles(p) {
  if (telaUnica && telaUnica.matches) { const roda = secaoRoda(); if (roda) return roda; }
  // v65 (25/11): no "Hoje" a rosca repetia os 2 ou 3 gastos que a lista do dia já mostra. Fica
  // para o mês e o outro dia, onde ainda responde o pedido dele de 04/11 ("para onde vai MAIS").
  if (p.de === p.ate && p.de === hoje()) return '';
  const g = paraOndeEntre(p.de, p.ate);
  // Com um destino só, a rosca é um anel inteiro que não diz nada: espera haver dois.
  if (!g.total || g.lista.length < 2) return '';
  if (telaUnica && telaUnica.matches) return paraOndeA(p, g);
  // 04/11, pedido dele: "falta um gráfico de pizza para ver para onde vai MAIS o dinheiro".
  const fatias = g.lista.slice(0, 5);
  const resto = g.lista.slice(5).reduce(function (a, it) { return a + it.centavos; }, 0);
  if (resto) fatias.push({ nome: 'Outras ' + (g.lista.length - 5), centavos: resto, resto: true });
  const pcts = partesDe100(fatias.map(function (x) { return x.centavos; }));
  const cartoes = fatias.map(function (it, i) {
    const pct = pcts[i], tom = ['um', 'dois'][i] || 'resto';
    return '<button class="destino-c ' + tom + '" data-acao="ver-destino" data-ref="' + esc(it.nome) + '">' +
      '<span class="destino-c-topo"><span class="item-ico' + (it.resto ? '' : classeCor(familiaDe(it.nome))) + '">' + icone(it.resto ? 'outros' : iconeDoGasto(it.nome)) + '</span><span class="destino-c-nome"><i class="ponto ' + tom + '"></i>' + esc(it.nome) + '</span><small>' + pct + '%</small></span>' +
      '<span class="kpi-valor">' + dinheiro(it.centavos) + '</span>' +
      '<span class="kpi-barra"><i style="width:' + pct + '%"></i></span>' +
      '<small class="kpi-nota">' + (it.vezes ? it.vezes + (it.vezes === 1 ? ' vez' : ' vezes') : 'Somadas') + '</small></button>';
  }).join('');
  return '<section class="bloco para-onde"><h2 class="titulo-cartao">Para onde foi ' + p.curto + '</h2><div class="rosca-destinos">' + roscaHtml(fatias, g.total, 'Para onde foi o dinheiro. Os valores estão nos cartões ao lado.') +
    '<div class="destinos">' + cartoes + '</div></div></section>';
}

/* ── O AVISO QUE RODA (07/11, pedido dele) ─────────────────────────────────────────
   No computador, a caixa da rosca passa a mostrar, um de cada vez, o que pede atenção:
   conta que falta pagar, quem te deve e quem você deve. Troca sozinho a cada 6 s e
   PARA com o mouse em cima. O que vence mais perto aparece MAIS VEZES (peso pela
   proximidade), sem repetir o mesmo duas vezes seguidas quando há outro.
   Lentes: a curva de "saliência" dos avisos (urgência sobe com a proximidade do prazo)
   e o aviso do Nielsen Norman Group sobre carrosséis: rodam devagar, param com o mouse,
   e mostram que há mais ("2 de 5"). O relógio é a própria barrinha: quando ela acaba
   de encher, troca; com o mouse em cima, a barra pára e o aviso também.
   Sem nada a avisar, volta a rosca de sempre. */
function itensRoda() {
  const h = hoje(), mes = mesDe(h), itens = [];
  const prazo = function (data, venceu, hojeT, amanha, emN) {
    if (!data) return null;
    const dd = diasEntre(h, data);
    return { dd: dd, txt: dd < 0 ? venceu + ' há ' + quantosDias(-dd) : dd === 0 ? hojeT : dd === 1 ? amanha : emN + ' ' + quantosDias(dd) };
  };
  contasAtrasadas().forEach(function (x) {
    const pz = prazo(x.venc, 'Venceu', '', '', '');
    itens.push({ k: 'c' + x.conta.id + x.mes, tipo: 'conta', rotulo: 'Falta pagar', nome: x.conta.nome, centavos: x.centavos, dd: pz.dd, sub: pz.txt, ir: '#/contas' });
  });
  contasDoCiclo().forEach(function (x) {
    const c = x.c, venc = x.venc, pz = prazo(venc, 'Venceu', 'Vence hoje', 'Vence amanhã', 'Vence em');
    itens.push({ k: 'c' + c.id + (x.mes === mes ? '' : x.mes), tipo: 'conta', rotulo: 'Falta pagar', nome: c.nome, centavos: x.centavos, dd: pz.dd, sub: pz.txt + ' · dia ' + diaDe(venc), ir: '#/contas' });
  });
  abertos('emprestei').forEach(function (e) {
    const pz = prazo(e.prometida, 'Prometeu e passou', 'Prometeu para hoje', 'Prometeu para amanhã', 'Prometeu para daqui a');
    itens.push({ k: 'e' + e.id, tipo: 'recebe', rotulo: 'Te deve', nome: e.pessoa, centavos: falta(e), dd: pz ? pz.dd : null, sub: pz ? pz.txt : 'Sem data para devolver', ir: '#/pessoas' });
  });
  abertos('peguei').forEach(function (e) {
    const pz = prazo(e.prometida, 'Passou do combinado', 'Combinou devolver hoje', 'Combinou devolver amanhã', 'Combinou devolver em');
    itens.push({ k: 'e' + e.id, tipo: 'deve', rotulo: 'Você deve', nome: e.pessoa, centavos: falta(e), dd: pz ? pz.dd : null, sub: pz ? pz.txt : 'Sem data combinada', ir: '#/pessoas' });
  });
  // Peso pela proximidade: vencido e hoje 6, amanhã 5, até 3 dias 4, semana 3, quinzena 2, resto 1.
  itens.forEach(function (it) {
    const d = it.dd;
    it.peso = d === null ? 1 : d <= 0 ? 6 : d === 1 ? 5 : d <= 3 ? 4 : d <= 7 ? 3 : d <= 15 ? 2 : 1;
  });
  // A ordem do "2 de 5": o mais urgente primeiro.
  return itens.sort(function (a, b) { return (a.dd === null ? 999 : a.dd) - (b.dd === null ? 999 : b.dd); });
}
let rodaAtual = null;
const rodaCredito = {};
/* Rodízio com peso, "liso": cada volta todos ganham o seu peso, sai o que tem mais, e
   paga o total. O de peso 6 sai 6 vezes em cada ciclo, espalhadas, nunca em bloco. */
function proximoRoda(itens) {
  let tot = 0, melhor = null;
  itens.forEach(function (it) {
    rodaCredito[it.k] = (rodaCredito[it.k] || 0) + it.peso;
    tot += it.peso;
    if (!melhor || rodaCredito[it.k] > rodaCredito[melhor.k]) melhor = it;
  });
  if (itens.length > 1 && melhor.k === rodaAtual) {
    const outro = itens.filter(function (it) { return it.k !== rodaAtual; }).sort(function (a, b) { return rodaCredito[b.k] - rodaCredito[a.k]; })[0];
    melhor = outro;
  }
  rodaCredito[melhor.k] -= tot;
  return melhor;
}
function corpoRoda(itens, it) {
  const pos = itens.indexOf(it) + 1;
  return '<div class="roda-corpo">' +
    '<div class="roda-topo"><span class="roda-rotulo ' + it.tipo + '">' + it.rotulo + '</span>' +
      (itens.length > 1 ? '<span class="roda-conta">' + pos + ' de ' + itens.length + '</span>' +
        '<button class="roda-prox" data-acao="roda-proximo" aria-label="Próximo aviso">' + icone('avancar') + '</button>' : '') + '</div>' +
    '<a class="roda-meio" href="' + it.ir + '"><b class="roda-nome">' + esc(it.nome) + '</b><b class="roda-valor">' + dinheiro(it.centavos) + '</b></a>' +
    '<span class="roda-sub' + (it.dd !== null && it.dd <= 1 ? ' perto' : '') + '">' + esc(it.sub) + '</span>' +
    (itens.length > 1 ? '<span class="roda-tempo"><i></i></span>' : '') +
  '</div>';
}
function secaoRoda() {
  const itens = itensRoda();
  if (!itens.length) return '';
  let it = itens.filter(function (x) { return x.k === rodaAtual; })[0];
  if (!it) { it = proximoRoda(itens); rodaAtual = it.k; }
  return '<section class="bloco para-onde roda" aria-live="polite" aria-label="Avisos">' + corpoRoda(itens, it) + '</section>';
}
function avancarRoda() {
  const caixa = document.querySelector('.roda');
  if (!caixa) return;
  const itens = itensRoda();
  if (!itens.length) return desenhar();
  const it = proximoRoda(itens);
  rodaAtual = it.k;
  const velho = caixa.querySelector('.roda-corpo');
  const trocar = function () {
    caixa.innerHTML = corpoRoda(itens, it);
    const novo = caixa.querySelector('.roda-corpo');
    if (novo.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      novo.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
  };
  if (velho && velho.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    velho.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-8px)' }], { duration: 200, easing: 'ease-in', fill: 'forwards' }).onfinish = trocar;
  else trocar();
}
// O relógio é a barrinha: acabou de encher, troca. Com o mouse em cima ela pára.
document.addEventListener('animationend', function (ev) {
  if (ev.target.matches && ev.target.matches('.roda-tempo i')) avancarRoda();
});

/* "PARA ONDE FOI", forma A (07/11, escolhida por ele entre quatro, em imagem).
   O diagnóstico dos três agentes: a caixa parecia de outra marca porque o dinheiro não
   tinha a ASSINATURA do herói (R$ e centavos pequenos, inteiro grande), não havia um
   número rei (56% e R$ 500 quase do mesmo tamanho), o anel de pontas redondas parecia
   um "carregando", e era caixa dentro de caixa. A forma A: o anel diz só "o maior
   contra o resto" (dois arcos, pontas retas), o % no centro, e o valor do maior com a
   assinatura do herói ao lado. Vem das escolhas dele no Pinterest (sas-05, sas-06).
   Só no computador; no celular a caixa continua a de antes. */
function paraOndeA(p, g) {
  const L = g.lista, T = g.total, maior = L[0], resto = T - maior.centavos;
  const pct = partesDe100(L.map(function (x) { return x.centavos; }))[0];
  const r = 48, C = 2 * Math.PI * r, vao = 2;
  const arco = function (v, ini, cls) {
    const tr = Math.max(0.01, v / T * C - vao);
    return '<circle class="pa-arco ' + cls + '" cx="52" cy="52" r="' + r + '" stroke-dasharray="' + tr.toFixed(2) + ' ' + C.toFixed(2) +
      '" stroke-dashoffset="' + (-(ini * C + vao / 2)).toFixed(2) + '" transform="rotate(-90 52 52)"/>';
  };
  const outros = L.length - 1;
  return '<section class="bloco para-onde pa">' +
    '<div class="pa-anel"><svg viewBox="0 0 104 104" role="img" aria-label="' + esc(maior.nome) + ': ' + pct + '% do que saiu">' +
      arco(maior.centavos, 0, 'um') + (resto ? arco(resto, maior.centavos / T, 'resto') : '') + '</svg>' +
      '<div class="pa-centro"><span>' + esc(maior.nome) + '</span><b>' + pct + '<small>%</small></b></div></div>' +
    '<div class="pa-texto"><span class="pa-tit">Para onde foi ' + p.curto + '</span>' +
      '<button class="numero-grande pa-valor" data-acao="ver-destino" data-ref="' + esc(maior.nome) + '" aria-label="Ver os gastos de ' + esc(maior.nome) + '">' + numeroGrande(maior.centavos) + '</button>' +
      '<span class="pa-sub">' + esc(maior.nome) + ' · de ' + dinheiro(T) + ' que saiu</span>' +
      '<a class="pa-mais" href="#/painel" data-acao="ver-destinos">Mais ' + outros + (outros === 1 ? ' destino' : ' destinos') + ' <span>→</span></a></div>' +
  '</section>';
}

/** A rosca responde "para onde foi": no centro vai o maior destino, não o total.
    ⚠️ Seis tons de azul não se distinguem (medido a 31/10: diferença 5,5, o
    mínimo é 15). Só os dois maiores têm tom próprio; os outros ficam com o mesmo
    azul, separados pelo vão, e a lista ao lado diz quanto é cada um. */

/** A rosca em si: os dois maiores com tom próprio, o resto num azul só (ver acima).
    No centro, o maior destino e a parte dele. */
function roscaHtml(fatias, total, aria) {
  const r = 42, volta = 2 * Math.PI * r, vao = fatias.length > 1 ? 13.5 : 0;
  let andado = 0, arcos = '';
  fatias.forEach(function (it, i) {
    const f = it.centavos / total, tom = ['um', 'dois'][i] || 'resto';
    const traco = Math.max(0.01, f * volta - vao);
    arcos += '<circle class="arco ' + tom + '" cx="50" cy="50" r="' + r + '" stroke-dasharray="' + traco.toFixed(2) + ' ' + volta.toFixed(2) +
      '" stroke-dashoffset="' + (-(andado * volta + vao / 2)).toFixed(2) + '" transform="rotate(-90 50 50)"><title>' + esc(it.nome) + ': ' + dinheiro(it.centavos) + '</title></circle>';
    andado += f;
  });
  const maior = fatias[0];
  return '<div class="rosca"><svg viewBox="0 0 100 100" role="img" aria-label="' + aria + '">' + arcos + '</svg>' +
    '<div class="rosca-centro"><span>' + esc(maior.nome) + '</span><b>' + partesDe100(fatias.map(function (x) { return x.centavos; }))[0] + '%</b></div></div>';
}

/** O X do mês (05/11, fase 1 do plano): os dias em que ele lançou ficam acesos.
    Conta-se o TOTAL de dias, nunca a sequência: quem quebra uma corrente tende a
    largar tudo (o efeito "dane-se" da psicologia do hábito). Dia vazio fica neutro,
    sem vermelho. Tocar num dia aceso abre esse dia no topo. */
/* ⭐ O CALENDÁRIO COM AGENDA (10/11, pedido dele: "posso clicar num dia e agendar: no dia 13
   tem cabeleireiro tal horário, no dia 25 de dezembro tem Natal. Todo dia eu entro no app e
   vejo ali"). O app que ele abre todo dia passa a lembrar também o que não é dinheiro.
     · Todo dia é tocável. A folha do dia junta o feriado, o que ele marcou, as contas que
       vencem nesse dia e, se houve, o atalho para os lançamentos.
     · Cada marca é uma FORMA, não uma cor (DESIGN.md): dia com lançamento = cheio, como já
       era; com compromisso = um ponto; feriado = anel tracejado.
     · Os feriados nacionais são CALCULADOS (a Páscoa decide Carnaval, Sexta-feira Santa e
       Corpus Christi): nunca ficam desactualizados e não pesam no banco.
     · O compromisso de hoje e o de amanhã sobem para a frase do calendário e, no celular,
       para uma faixa logo abaixo do número principal. */
let calMes = null;

/* v63 (25/11, pedido dele olhando o PC): "apertar control, selecionar os dias que eu quero
   somar"; no celular, "uma opção". PC: Ctrl+clique (ou ⌘). Celular: o botão "Somar dias"
   (visível, porque gesto escondido ninguém descobre) ou segurar o dedo num dia.
   A soma é a dos números que cada dia mostra (resumoEntre de um dia: a conta fixa fica de
   fora, como no "Sobrou hoje"). Assim, somar com o olho os números do calendário dá a faixa. */
let selDias = [], selModo = false;
function alternarSelDia(data) {
  const i = selDias.indexOf(data);
  if (i >= 0) selDias.splice(i, 1); else selDias.push(data);
  selDias.sort();
  if (!selDias.length) selModo = false;
}
function somaDosDias(dias) {
  let entradas = 0, saidas = 0;
  dias.forEach(function (d) { const r = resumoEntre(d, d); entradas += r.entradas; saidas += r.saidas; });
  return { entradas: entradas, saidas: saidas, resultado: entradas - saidas };
}
function faixaSomaDias() {
  if (!selDias.length) return '';
  const s = somaDosDias(selDias), n = selDias.length;
  const quais = n <= 3 ? selDias.map(dataCurta).join(', ') : dataCurta(selDias[0]) + ' a ' + dataCurta(selDias[n - 1]);
  return '<div class="cal-soma" role="status" aria-live="polite">' +
    '<div class="cal-soma-topo"><b>' + n + (n === 1 ? ' dia' : ' dias') + '</b><span>' + esc(quais) + '</span>' +
    '<button type="button" class="cal-soma-limpar" data-acao="cal-limpar">Limpar</button></div>' +
    '<div class="cal-soma-nums">' +
      '<div><span>Entrou</span><b>+' + dinheiro(s.entradas) + '</b></div>' +
      '<div><span>Saiu</span><b>−' + dinheiro(s.saidas) + '</b></div>' +
      '<div class="cal-soma-sobrou"><span>Sobrou</span><b>' + (s.resultado > 0 ? '+' : s.resultado < 0 ? '−' : '') + dinheiro(Math.abs(s.resultado)) + '</b></div>' +
    '</div></div>';
}

function pascoa(ano) {
  // Algoritmo anónimo gregoriano (Meeus/Jones/Butcher).
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(ano, mes - 1, dia);
}
const FERIADOS_CACHE = {};
/** Feriados nacionais (Lei 662/1949 e Lei 14.759/2023, que fez nacional o 20 de novembro),
    mais Carnaval e Corpus Christi, que são ponto facultativo. Os estaduais e municipais ele
    marca como compromisso que se repete todo ano. */
function feriadosDoAno(ano) {
  if (FERIADOS_CACHE[ano]) return FERIADOS_CACHE[ano];
  const f = {};
  [['01-01', 'Confraternização Universal'], ['04-21', 'Tiradentes'], ['05-01', 'Dia do Trabalho'],
   ['09-07', 'Independência do Brasil'], ['10-12', 'Nossa Senhora Aparecida'], ['11-02', 'Finados'],
   ['11-15', 'Proclamação da República'], ['12-25', 'Natal']].forEach(function (x) { f[ano + '-' + x[0]] = x[1]; });
  if (ano >= 2024) f[ano + '-11-20'] = 'Dia da Consciência Negra';
  const p = pascoa(ano), mais = function (n) { return iso(new Date(p.getFullYear(), p.getMonth(), p.getDate() + n)); };
  f[mais(-48)] = 'Carnaval (ponto facultativo)';
  f[mais(-47)] = 'Carnaval (ponto facultativo)';
  f[mais(-2)] = 'Sexta-feira Santa';
  f[mais(60)] = 'Corpus Christi (ponto facultativo)';
  return (FERIADOS_CACHE[ano] = f);
}
function feriadoEm(data) { return feriadosDoAno(Number(data.slice(0, 4)))[data] || ''; }

/** O que ele marcou para um dia, já com os que se repetem, pela hora. */
function agendaDoDia(data) {
  const mes = data.slice(0, 7), dia = diaDe(data), md = data.slice(5);
  return (S.agenda || []).filter(daVista).filter(function (a) {
    if (!a || !a.data || a.data > data) return false;
    if (a.data === data) return true;
    if (a.repete === 'ano') {
      const alvo = a.data.slice(5);
      // 29 de fevereiro cai no 28 nos anos que não o têm.
      return alvo === md || (alvo === '02-29' && md === '02-28' && diasNoMes(mes) === 28);
    }
    if (a.repete === 'mes') return Math.min(diaDe(a.data), diasNoMes(mes)) === dia;
    return false;
  }).sort(function (x, y) { return (x.hora || '99') < (y.hora || '99') ? -1 : 1; });
}
function textoCompromisso(a) { return (a.hora ? a.hora.replace(':00', 'h').replace(':', 'h') + ' · ' : '') + a.titulo; }

/** Hoje e amanhã, numa frase: o feriado primeiro, depois o que ele marcou. */
function lembretesProximos() {
  const h = hoje(), am = dataMais(1), itens = [];
  [[h, 'Hoje'], [am, 'Amanhã']].forEach(function (d) {
    const fer = feriadoEm(d[0]);
    if (fer) itens.push({ data: d[0], quando: d[1], texto: 'Feriado · ' + fer });
    agendaDoDia(d[0]).forEach(function (a) { itens.push({ data: d[0], quando: d[1], texto: textoCompromisso(a) }); });
  });
  return itens;
}

/** v79 (02/12, decisão dele): o que vence ou acontece HOJE e AMANHÃ, dentro do herói do Início,
    logo abaixo de Entrou/Saiu. Contas: as mesmas de contasDoCiclo() (a lista que o calc() soma);
    se amanhã já é o mês seguinte do ciclo, as de contasPorPagar() desse mês. Agenda e feriados:
    lembretesProximos(). Uma ou duas linhas e "+N"; sem nada, a faixa não existe.
    Nada novo é guardado: só lê o que já existe. */
function itensHojeAmanha() {
  const h = hoje(), am = dataMais(1), itens = [], visto = {};
  const conta = function (c, mes, venc, centavos) {
    const k = c.id + '|' + mes, antes = (S.config.avisoAntes || {})[c.id] || 0;   // v95: "avisar antes", resposta da pergunta
    if (visto[k] || !(venc === h || venc === am || (antes && venc > h && venc <= dataMais(antes)))) return;
    visto[k] = true;
    itens.push({ data: venc, quando: venc === h ? 'Hoje' : venc === am ? 'Amanhã' : 'Dia ' + diaDe(venc), ordem: 0, conta: true,
      texto: 'Vence ' + c.nome, valor: dinheiro(centavos) });
  };
  contasDoCiclo().forEach(function (x) { conta(x.c, x.mes, x.venc, x.centavos); });
  const mesAm = mesDe(am);
  contasPorPagar(mesAm).forEach(function (c) { conta(c, mesAm, vencimentoEm(c, mesAm), faltaDaConta(c, mesAm)); });
  const mesLonge = mesDe(dataMais(AVISO_ANTES_DIAS));
  if (mesLonge !== mesAm) contasPorPagar(mesLonge).forEach(function (c) { conta(c, mesLonge, vencimentoEm(c, mesLonge), faltaDaConta(c, mesLonge)); });
  lembretesProximos().forEach(function (it) { itens.push({ data: it.data, quando: it.quando, ordem: 1, texto: it.texto }); });
  return itens.sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : a.ordem - b.ordem; });
}
function avisoHojeAmanha(onde) {
  const itens = itensHojeAmanha();
  if (!itens.length) return '';
  const mostra = itens.slice(0, 2), resto = itens.length - mostra.length;
  return '<div class="aviso-amanha' + (onde === 'fora' ? ' aviso-fora' : '') + '" role="group" aria-label="Hoje e amanhã">' + mostra.map(function (it, i) {
    // o "+N" vai na última linha, à direita: não gasta uma terceira linha no herói
    const n = resto > 0 && i === mostra.length - 1 ? '<small class="aa-n" aria-label="e mais ' + resto + '">+' + resto + '</small>' : '';
    // v79 (revisão): o NOME encurta com "…"; o quando, o valor e o "+N" ficam sempre inteiros
    const corpo = icone(it.conta ? 'recibo' : 'agenda') + '<span class="aa-texto"><span class="aa-quando"><b>' + it.quando + '</b> ·</span> ' +
      '<span class="aa-nome">' + esc(it.texto) + '</span>' + (it.valor ? ' <span class="aa-valor">· ' + it.valor + '</span>' : '') + '</span>' + n;
    return it.conta ? '<a class="aa-linha" href="#/contas">' + corpo + '</a>'
      : '<button type="button" class="aa-linha" data-acao="dia-abrir" data-ref="' + it.data + '">' + corpo + '</button>';
  }).join('') + '</div>';
}

/** No celular o calendário fica longe do topo: o que é de hoje e de amanhã sobe numa faixa.
    v79: não é mais chamada (a faixa subiu para o herói, avisoHojeAmanha); fica para voltar fácil. */
function faixaAgenda() {
  const itens = lembretesProximos();
  if (!itens.length) return '';
  return '<section class="bloco agenda-faixa" aria-label="Agenda de hoje e amanhã">' + itens.slice(0, 3).map(function (it) {
    return '<button class="agenda-item" data-acao="dia-abrir" data-ref="' + it.data + '">' + icone('agenda') +
      '<span><b>' + it.quando + '</b> ' + esc(it.texto) + '</span></button>';
  }).join('') + (itens.length > 3 ? '<small class="agenda-mais">+' + (itens.length - 3) + ' na agenda</small>' : '') + '</section>';
}

/** heroiMostraHojeAmanha: o herói do Início já traz o aviso de hoje e amanhã (avisoHojeAmanha);
    então a frase do mês e os "Próximos 7 dias" não repetem esses dois dias (v79, revisão). */
function calendarioDoMes(heroiMostraHojeAmanha) {
  const h = hoje(), base = (inicioVista === 'dia' && inicioDia ? inicioDia : h).slice(0, 7);
  const mes = calMes || base;
  const total = diasNoMes(mes), atual = mes === h.slice(0, 7);
  const ate = mes < h.slice(0, 7) ? total : atual ? diaDe(h) : 0;
  const lancou = {};
  lancamentosVistos().forEach(function (l) { if (l.data.slice(0, 7) === mes) lancou[diaDe(l.data)] = true; });
  const acesos = Object.keys(lancou).filter(function (d) { return d <= ate; }).length;
  const p = mes.split('-').map(Number), vazio = new Date(p[0], p[1] - 1, 1).getDay();
  let celulas = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map(function (s) { return '<span class="sem" aria-hidden="true">' + s + '</span>'; }).join('');
  for (let i = 0; i < vazio; i++) celulas += '<span></span>';
  // v58: no computador cada dia mostra o que saiu, a conta que vence e o ponto do vazamento.
  // v63 (25/11, escolha dele): o número do dia passa a ser o que SOBROU (entrou − saiu), com
  // sinal e sem vermelho, pela mesma conta do "Sobrou hoje" (resumoEntre de um dia só).
  const grande = !!(telaUnica && telaUnica.matches);
  const contaNoDia = {}, vazou = {};
  if (grande) {
    contasVistas().filter(function (c) { return contaValeNoMes(c, mes); }).forEach(function (c) { const dd = Math.min(c.dia, total); (contaNoDia[dd] = contaNoDia[dd] || []).push({ nome: c.nome, paga: donoPagou(c, mes) }); });
    const v = atual ? vazamentoDaSemana() : null;
    if (v) Object.keys(v.dias).forEach(function (x) { vazou[x] = true; });
  }
  for (let d = 1; d <= total; d++) {
    const data = mes + '-' + p2(d), fer = feriadoEm(data), ag = agendaDoDia(data);
    const marcado = selDias.indexOf(data) >= 0;
    const classe = 'd' + (lancou[d] ? ' lancou' : '') + (data > h ? ' futuro' : '') + (data === h ? ' hoje' : '') +
      (fer ? ' feriado' : '') + (ag.length ? ' tem-agenda' : '') + (marcado ? ' sel' : '');
    const sob = lancou[d] && data <= h ? resumoEntre(data, data).resultado : null;
    const sobTxt = sob === null ? '' : (sob > 0 ? '+' : sob < 0 ? '−' : '') + dinheiro(Math.abs(sob));
    const diz = 'Dia ' + d + (lancou[d] ? ', com lançamento' : '') + (sobTxt ? ', sobrou ' + sobTxt : '') + (fer ? ', feriado: ' + fer : '') +
      (ag.length ? ', ' + ag.map(function (a) { return a.titulo; }).join(', ') : '') + (marcado ? ', marcado para somar' : '');
    const ct = contaNoDia[d], extra = !grande ? '' :
      // v68: a etiqueta da conta já não esconde o que sobrou no dia: os dois aparecem.
      (ct ? '<small class="cal-conta' + (ct[0].paga ? ' paga' : '') + '">' + esc(ct[0].nome) + (ct.length > 1 ? ' +' + (ct.length - 1) : '') + '</small>' : '') +
      (sobTxt ? '<small class="cal-v' + (sob < 0 ? ' neg' : '') + (ct ? ' com-conta' : '') + (sobTxt.length > 11 ? ' longo' : '') + '">' + sobTxt + '</small>' : '') +
      (vazou[data] ? '<i class="cal-vz" aria-hidden="true"></i>' : '');
    celulas += '<button class="' + classe + '" data-acao="dia-abrir" data-ref="' + data + '" aria-pressed="' + marcado + '" aria-label="' + esc(diz) + '">' +
      (grande ? '<span class="cal-n">' + d + '</span>' + extra : d) + '</button>';
  }
  const prox = atual && !heroiMostraHojeAmanha ? lembretesProximos() : [];
  const frase = selModo && !selDias.length ? (grande ? 'Clique nos dias que quer somar. Ctrl+clique também marca.' : 'Toque nos dias que quer somar.')
    : prox.length ? '<b>' + prox[0].quando + ':</b> ' + esc(prox[0].texto) + (prox.length > 1 ? ' <span class="mais">+' + (prox.length - 1) + '</span>' : '')
    : !atual ? 'Toque num dia para marcar um compromisso.'
    : !acesos ? 'Toque num dia para marcar um compromisso.'
    : acesos === ate ? 'Todos os dias até hoje têm lançamento.'
    : quantosDias(acesos) + ' com lançamento até hoje.';
  const nome = MESES[p[1] - 1], titulo = nome.charAt(0).toUpperCase() + nome.slice(1) + (p[0] !== Number(h.slice(0, 4)) ? ' ' + p[0] : '');
  return '<section class="bloco mes-cal"><div class="cal-cabeca"><h2 class="titulo-cartao">' + titulo + '</h2>' +
      '<span class="cal-setas"><button class="cal-seta" data-acao="cal-mes" data-ref="-1" aria-label="Mês anterior">‹</button>' +
      (calMes && calMes !== base ? '<button class="cal-volta" data-acao="cal-mes" data-ref="0">Hoje</button>' : '') +
      '<button class="cal-seta" data-acao="cal-mes" data-ref="1" aria-label="Próximo mês">›</button>' +
      '<button type="button" class="cal-somar' + (selModo ? ' activo' : '') + '" data-acao="cal-somar" aria-pressed="' + selModo + '"' +
        (grande ? ' title="Ctrl+clique num dia também marca"' : '') + '>' + (selModo ? 'Pronto' : 'Somar dias') + '</button></span></div>' +
    '<p class="frase" data-cede="1">' + frase + '</p>' +
    '<div class="cal' + (selModo ? ' a-somar' : '') + '" role="group" aria-label="Dias de ' + nome + '">' + celulas + '</div>' +
    faixaSomaDias() +
    (atual && !selDias.length ? proximaSemana(heroiMostraHojeAmanha) : '') + '</section>';
}

/* 16/11, pedido dele: "no calendário, no PC, tá um espação embaixo... esses espaços devem
   ser preenchidos ou calculados estrategicamente". Lente: Stephen Few e Edward Tufte (espaço
   sem dado é defeito; enche-se com dado útil, não com enfeite). O que cabe por baixo do mês é
   o que vem a seguir: o que vence, o que devolver, compromissos e feriados dos próximos 7 dias.
   Só no computador: no celular o calendário é curto e o de hoje e amanhã já sobe na faixa. */
const SEM_CURTA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
function quandoCurto(data) {
  const h = hoje();
  if (data < h) return 'Venceu ' + diaDe(data) + '/' + data.slice(5, 7);
  if (data === h) return 'Hoje';
  if (data === dataMais(1)) return 'Amanhã';
  return SEM_CURTA[dataDe(data).getDay()] + ', ' + diaDe(data);
}
function proximaSemana(semHojeAmanha) {
  if (!(telaUnica && telaUnica.matches)) return '';
  let itens = []; const h = hoje(), am = dataMais(1);
  itensProximos().forEach(function (it) {
    itens.push({ data: it.data, texto: it.nome, valor: it.centavos, atrasada: it.data < hoje() && it.tipo === 'conta' });
  });
  for (let k = 0; k < 7; k++) {
    const d = dataMais(k), fer = feriadoEm(d);
    if (fer) itens.push({ data: d, texto: 'Feriado · ' + fer });
    agendaDoDia(d).forEach(function (a) { itens.push({ data: d, texto: textoCompromisso(a) }); });
  }
  itens.sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; });
  if (semHojeAmanha) itens = itens.filter(function (it) { return it.data !== h && it.data !== am; });
  const corpo = itens.length ? itens.map(function (it) {
    return '<button class="ps-linha' + (it.atrasada ? ' atrasada' : '') + '" data-acao="dia-abrir" data-ref="' + it.data + '">' +
      '<span class="ps-quando">' + quandoCurto(it.data) + '</span>' +
      '<span class="ps-texto">' + esc(it.texto) + '</span>' +
      (it.valor ? '<b>' + dinheiro(it.valor) + '</b>' : '<b></b>') + '</button>';
  }).join('') : '<p class="ps-vazio">' + (semHojeAmanha ? 'Depois de amanhã, nada vence nem está marcado nesta semana.' : 'Nada vence nem está marcado nos próximos 7 dias.') + ' Toque num dia para marcar.</p>';
  return '<div class="prox-semana"><h3 class="ps-titulo">Próximos 7 dias</h3><div class="ps-lista">' + corpo + '</div></div>';
}

function mudarMesCal(passo) {
  const h = hoje().slice(0, 7);
  if (Number(passo) === 0) calMes = (inicioVista === 'dia' && inicioDia ? inicioDia : h).slice(0, 7) === h ? null : h;   // 28/12: "Hoje" é o mês de hoje
  else {
    const atual = calMes || (inicioVista === 'dia' && inicioDia ? inicioDia : hoje()).slice(0, 7);
    // Dois anos para cada lado chegam para um calendário de casa.
    const novo = mesSomado(atual, Number(passo));
    if (novo >= mesSomado(h, -24) && novo <= mesSomado(h, 24)) calMes = novo;
  }
  desenhar();
}

const SEMANA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
function tituloDoDia(data) {
  const x = dataDe(data);
  return SEMANA[x.getDay()] + ', ' + x.getDate() + ' de ' + MESES[x.getMonth()] + (data.slice(0, 4) !== hoje().slice(0, 4) ? ' de ' + x.getFullYear() : '');
}

/** A folha do dia: o que há nele e, por baixo, marcar um compromisso novo. */
function abrirDia(data) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return;
  const fer = feriadoEm(data), ag = agendaDoDia(data), mes = data.slice(0, 7);
  const vence = contasVistas().filter(function (c) {
    return c.ativa !== false && vencimentoEm(c, mes) === data && !(/^\d{4}-\d{2}$/.test(c.desde || '') && c.desde > mes) && caiNoMes(c, mes);
  });
  const teveLanc = data <= hoje() && lancamentosVistos().some(function (l) { return l.data === data; });
  let html = '';
  if (fer) html += '<p class="dia-feriado"><span class="marca-feriado" aria-hidden="true"></span>Feriado · ' + esc(fer) + '</p>';
  if (ag.length) {
    html += '<div class="dia-lista">' + ag.map(function (a) {
      const rep = a.repete === 'ano' ? 'todo ano' : a.repete === 'mes' ? 'todo mês' : '';
      return '<div class="dia-item"><span class="ponto-agenda" aria-hidden="true"></span><span class="dia-item-txt"><b>' + esc(a.titulo) + '</b>' +
        '<small>' + [a.hora ? 'às ' + a.hora : 'sem hora', rep,
          a.aviso ? 'aviso ' + (a.aviso === 1440 ? '1 dia' : a.aviso === 60 ? '1 hora' : a.aviso + ' min') + ' antes' : ''].filter(Boolean).join(' · ') + '</small></span>' +
        '<button class="btn pequeno fraco" data-acao="apagar-lembrete" data-ref="' + esc(a.id + '|' + data) + '">Apagar</button></div>';
    }).join('') + '</div>';
  }
  /* v89 (18/12, ele: "paguei a pensão dia 17 e ainda aparece como pendente"): a conta paga dizia só ", paga",
     miúdo, igual à que falta. Agora cada conta é uma linha: a paga ganha o selo verde-musgo e o dia em que saiu
     ("paga antes, dia 17"); a que falta diz que falta. E o dia em que a conta foi paga mostra o pagamento. */
  if (vence.length) {
    html += '<div class="dia-contas-v89"><span class="rotulo">Vence neste dia</span>' + vence.map(function (c) {
      const paga = faltaDaConta(c, mes) === 0, pg = c.pagos && c.pagos[mes];
      const quando = paga && pg && pg.data ? (pg.data < data ? 'paga antes, dia ' + diaDe(pg.data) : 'paga dia ' + diaDe(pg.data)) : paga ? 'paga' : 'falta pagar';
      return '<div class="dia-conta' + (paga ? ' paga' : '') + '">' + (paga ? icone('certo') : '') + '<b>' + esc(c.nome) + '</b>' +
        '<span>' + dinheiro(valorNaVista(c)) + '</span><small>' + quando + '</small></div>';
    }).join('') + '</div>';
  }
  const pagouAqui = lancamentosVistos().filter(function (l) { return l.data === data && l.tipo === 'saida' && l.conta; });
  if (pagouAqui.length) {
    html += '<div class="dia-contas-v89"><span class="rotulo">Contas pagas neste dia</span>' + pagouAqui.map(function (l) {
      return '<div class="dia-conta paga">' + icone('certo') + '<b>' + esc(String(l.nota || '').trim() || 'Conta') + '</b><span>' + dinheiro(l.centavos) + '</span>' +
        '<small>conta do mês: sai do mês, não do resultado do dia</small></div>';
    }).join('') + '</div>';
  }
  if (teveLanc) html += '<button class="btn contorno dia-ver" data-acao="dia-ver" data-ref="' + data + '">Ver os lançamentos deste dia</button>';
  html += '<h3 class="dia-novo">Marcar neste dia</h3>' +
    campoTexto('ag-titulo', 'O que tem', 'maxlength="60" placeholder="cabeleireiro, aniversário, médico"') +
    '<label class="campo"><span class="rotulo">Hora (se tiver)</span><input type="time" id="ag-hora"></label>' +
    '<label class="campo"><span class="rotulo">Repetir</span><select id="ag-repete">' +
      '<option value="">Só neste dia</option><option value="mes">Todo mês, dia ' + diaDe(data) + '</option>' +
      '<option value="ano">Todo ano, ' + diaDe(data) + ' de ' + MESES[Number(data.slice(5, 7)) - 1] + '</option></select></label>' +
    '<label class="campo"><span class="rotulo">Avisar antes</span><select id="ag-aviso">' +
      AVISOS_OPCOES.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('') +
    '</select></label>' +
    (window.veroConta && window.veroConta().entrou ? '' : '<p class="frase">Para receber o aviso, entre na sua conta (Configurações).</p>');
  abrirForm(tituloDoDia(data), html, function () {
    const titulo = document.getElementById('ag-titulo').value.trim().slice(0, 60);
    if (!titulo) return oferecerDesfazer('Escreva o que tem neste dia.', null);   // v77: fechava como se tivesse salvado
    const hora = document.getElementById('ag-hora').value;
    const antes = JSON.stringify(S);
    S.agenda.push({ id: id(), data: data, hora: /^\d{2}:\d{2}$/.test(hora) ? hora : '', titulo: titulo,
      repete: document.getElementById('ag-repete').value, vaga: donoPadrao(),
      aviso: Number(document.getElementById('ag-aviso').value) || null });
    guardar(); fecharFolhas(); desenhar();
    oferecerDesfazer('Marcado: ' + titulo + ' em ' + porExtensoData(data), reporDe(antes));
  }, 'Marcar');
}

function apagarLembrete(ref) {
  const p = String(ref).split('|'), antes = JSON.stringify(S);
  const a = S.agenda.find(function (x) { return x.id === p[0]; });
  if (!a) return;
  S.agenda = S.agenda.filter(function (x) { return x.id !== p[0]; });
  guardar(); desenhar();
  abrirDia(p[1] || a.data);
  oferecerDesfazer('Apagado: ' + a.titulo + (a.repete ? ' (todas as vezes)' : ''), reporDe(antes));
}

function secaoPorDia(n) {
  const ci = n.ciclo || cicloDe(hoje()), h = hoje();
  const lista = gastoPorDiaEntre(ci.de, ci.ate), dias = lista.map(function (x) { return x.v; });
  const maior = Math.max.apply(null, dias);
  if (!maior) return '';
  const iMaior = dias.indexOf(maior);
  // v81 (L1.1): o dia de hoje dentro do ciclo, contando de 1. Faltava esta linha desde a v76: o "Mês"
  // do Início lançava ReferenceError e travava a tela no celular (e em janela menor que 1180x600).
  const d = lista.filter(function (x) { return x.data <= h; }).length;
  let barras = '';
  lista.forEach(function (x, i) {
    const v = x.v, futuro = x.data > h;
    const altura = futuro ? 0 : v ? Math.max(3, Math.round(v / maior * 100)) : 2;
    barras += '<i class="' + (i === iMaior ? 'maior' : '') + '" style="height:' + altura + '%"' +
      (futuro ? '' : ' title="Dia ' + diaDe(x.data) + ': ' + dinheiro(v) + '"') + '></i>';
  });
  // O balão fica sempre em cima da barra. Nas pontas do mês muda de âncora em vez de
  // escorregar: escorregado, apontava para o vazio ao lado (olho-da-pagina, 03/11).
  const x = (iMaior + 0.5) / dias.length * 100;
  const ponta = x < 15 ? ' na-ponta-esq' : x > 85 ? ' na-ponta-dir' : '';
  return '<section class="bloco por-dia"><h2 class="titulo-cartao">Gasto por dia</h2>' +
    '<p class="frase">O dia aceso foi o maior do mês</p>' +
    '<div class="barras">' + barras + '<span class="balao' + ponta + '" style="left:' + x.toFixed(1) + '%">Dia ' + diaDe(lista[iMaior].data) + ': ' + dinheiro(maior) + '</span></div>' +
    // Nas pontas do mês o "Hoje" ocupa o lugar do dia 1 ou do último dia.
    '<div class="eixo"><span>' + (d > 3 ? 'Dia 1' : '') + '</span><span class="eixo-hoje" style="left:' + Math.min(95, Math.max(5, (d - 0.5) / dias.length * 100)).toFixed(1) + '%">Hoje</span><span>' + (d < dias.length - 2 ? dias.length : '') + '</span></div></section>';
}


/* 16/11, pedido dele: quando ele paga a conta e marca a parte da Ana, "o próprio aplicativo
   já iria avisar ela que já foi debitado". Aviso = a saída que caiu na MINHA carteira, ligada
   a uma conta, lançada por OUTRA pessoa da casa (o `autor` vem do banco). Some com o "Ok",
   e o "Ok" fica guardado neste aparelho. Duas semanas de janela: depois disso já é passado. */
const AVISOS_VISTOS = 'vero.avisosVistos';
function avisosVistos() { try { return JSON.parse(localStorage.getItem(AVISOS_VISTOS) || '[]'); } catch (e) { return []; } }
function marcarAvisoVisto(ref) {
  try { localStorage.setItem(AVISOS_VISTOS, JSON.stringify(avisosVistos().concat([ref]).slice(-200))); } catch (e) {}
  desenhar();
}
function pagosPorOutro() {
  const eu = window.veroMeuUid ? window.veroMeuUid() : null;
  if (!eu) return [];
  const minha = minhaVaga(), desde = dataMais(-14), vistos = avisosVistos();
  return S.lancamentos.filter(function (l) {
    return l.tipo === 'saida' && l.conta && l.vaga === minha && l.autor && l.autor !== eu &&
      l.data >= desde && vistos.indexOf(l.id) < 0;
  });
}
/** No celular, um bloco no topo; no computador, dentro dos avisos (o canto de cima da tela
    única), porque a grelha do Início não tem casa para um bloco a mais. */
function avisoPagoPorOutro(bloco) {
  const lista = pagosPorOutro();
  if (!lista.length) return '';
  return (bloco ? '<section class="bloco pago-por-outro" aria-label="Pago em seu nome">' : '') + lista.map(function (l) {
    const quem = (window.veroNomeDe && window.veroNomeDe(l.autor)) || 'Alguém da casa';
    return '<div class="ppo-linha">' + icone('certo') +
      '<p><b>' + esc(quem) + ' pagou ' + esc(l.nota || 'uma conta') + '</b> e marcou a sua parte: ' +
      '<b>' + dinheiro(l.centavos) + '</b> saiu da sua carteira em ' + porExtensoData(l.data) + '. ' +
      '<small>Você não precisa lançar. Se não foi assim, desfaça em Contas.</small></p>' +
      '<button class="btn pequeno" data-acao="aviso-ok" data-ref="' + esc(l.id) + '">Ok</button></div>';
  }).join('') + (bloco ? '</section>' : '');
}

function avisos() {
  const html = (telaUnica && telaUnica.matches ? avisoPagoPorOutro(false) : '') + avisoMemoria() + (window.veroAviso ? window.veroAviso() : '') + avisoCopia();
  return html ? '<section class="bloco avisos">' + html + '</section>' : '';
}

/** Próximos 7 dias: o que vence e o que me devem, por data, atrasado no topo.
    Resolve o bug dele de 11/09 -- as contas fixas saiam do limite mas nao
    apareciam, e o numero mudava sem mostrar porque. */
function itensProximos() {
  const h = hoje(), limite = dataMais(7), mes = mesDe(h);
  const itens = [];

  contasAtrasadas().forEach(function (x) {
    itens.push({
      data: x.venc, nome: x.conta.nome, centavos: x.centavos, tipo: 'conta',
      ref: x.conta.id + '|' + x.mes, marca: 'vencida', acao: acaoDePagar(x.conta, x.mes)
    });
  });

  contasDoCiclo().forEach(function (x) {
    const c = x.c, venc = x.venc, mesC = x.mes;
    if (venc > limite) return;
    itens.push({
      data: venc, nome: c.nome, centavos: x.centavos, tipo: 'conta',
      ref: refDePagar(c, mesC), acao: acaoDePagar(c, mesC),
      marca: venc < h ? 'vencida' : ''
    });
  });

  abertos('peguei').forEach(function (e) {
    if (e.prometida && e.prometida > limite) return;
    itens.push({
      data: e.prometida || h, nome: 'Devolver a ' + e.pessoa,
      centavos: falta(e), tipo: 'devolver', ref: e.id, semData: !e.prometida,
      // ⚠️ um emprestimo e SEMPRE meia-marca, atrasado ou nao. Antes esta linha
      // levava a marca de conta atrasada no Inicio e a de emprestimo em
      // Pessoas: a mesma divida mudava de simbolo de uma tela para a outra.
      marca: 'transfer'
    });
  });

  // atrasado primeiro, e dentro disso pela data
  itens.sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; });
  return itens;
}

// ── Painel (v46) ─────────────────────────────────────────────────────────────

/* O PAINEL (14/11, pedido dele: "quero ter clareza para onde meu dinheiro tá indo... quanto
   gastei na semana com comida"). Lente: Stephen Few, Information Dashboard Design (2006):
   o mais importante numa tela só, lido de relance; um número manda; barras ordenadas em vez
   de rosca; e todo número COMPARADO com o período anterior, senão não diz se é muito.
   Quatro blocos: quanto saiu (o herói), necessário × emoção, para onde foi, ocasiões.
   Tudo deduz-se dos lançamentos que já existem: o painel não guarda nada seu.
   v80 (02/12, decisão dele: "Gastos funde no Painel"): abre no MÊS (era a semana; o mês é a unidade
   da casa e era o que a tela Gastos abria) e ganha o Ano, que só a tela Gastos tinha. Com o ciclo do
   salário ligado, abre no CICLO, como a tela Gastos abria: é o período do calc() e do Início. */
let pnPeriodo = '', pnDesloca = 0;
function periodoPadraoPainel() { return cicloLigado() ? 'ciclo' : 'mes'; }
/** v63: a data de onde o Painel começa a somar no "Desde…". Fica no aparelho; nunca no futuro. */
function desdePainel() {
  const h = hoje(), d = S.config.pnDesde;
  return /^\d{4}-\d{2}-\d{2}$/.test(d || '') && d <= h ? d : h.slice(0, 7) + '-01';
}
/** v63: o dia da última entrada até hoje ("o cara pagou na quarta": somar dali). */
function ultimaEntrada() {
  const h = hoje();
  let u = null;
  lancamentosVistos().forEach(function (l) { if (l.tipo === 'entrada' && l.data <= h && (!u || l.data > u)) u = l.data; });
  return u;
}
/** v63: "1 a 25 de novembro" — a janela que o número está somando, escrita por extenso. */
function janelaEscrita(de, ate) {
  const h = hoje(), fim = ate > h ? h : ate;
  if (de === fim) return 'só ' + dataCurta(de);
  return mesDe(de) === mesDe(fim) ? diaDe(de) + ' a ' + diaDe(fim) + ' de ' + MESES[Number(fim.slice(5, 7)) - 1]
    : dataCurta(de) + ' a ' + dataCurta(fim);
}
function somaDias(data, k) { const x = dataDe(data); return iso(new Date(x.getFullYear(), x.getMonth(), x.getDate() + k)); }
function periodoPainel(tipo, desloca) {
  const h = hoje();
  if (tipo === 'semana') {
    // Domingo a sábado, como o calendário do Início (D S T Q Q S S).
    const w = semanaDe(somaDias(h, 7 * desloca)), de = w.de, ate = w.ate;   // v69: a semana única do app
    const nome = mesDe(de) === mesDe(ate)
      ? diaDe(de) + ' a ' + diaDe(ate) + ' de ' + MESES[Number(ate.slice(5, 7)) - 1]
      : dataCurta(de) + ' a ' + dataCurta(ate);
    return { de: de, ate: ate, nome: nome, este: 'esta semana', esse: 'na semana', passado: 'a semana passada', naPassado: 'Na semana passada' };
  }
  if (tipo === 'ciclo' && cicloLigado()) {
    let c = cicloDe(h);
    for (let i = 0; i < -desloca; i++) c = cicloDe(somaDias(c.de, -1));
    return { de: c.de, ate: c.ate, nome: c.nome, este: 'desde o salário', esse: 'no ciclo', passado: 'o ciclo passado', naPassado: 'No ciclo passado' };
  }
  if (tipo === 'livre') {
    /* v63 (25/11, pedido dele): "esses 940 entraram desde que dia?" e "o cara falou que ia me
       pagar no sábado, eu recebendo na quarta". A renda por diária não respeita o mês: ele
       escolhe de onde começar a somar, até hoje. A setinha anda janelas do MESMO tamanho. */
    const desde = desdePainel(), tam = Math.round((dataDe(h) - dataDe(desde)) / 86400000) + 1;
    const de = somaDias(desde, tam * desloca), ate = somaDias(h, tam * desloca);
    const nome = desloca === 0 ? (de === h ? 'Só hoje' : 'De ' + dataCurta(de) + ' até hoje') : 'De ' + dataCurta(de) + ' a ' + dataCurta(ate);
    return { de: de, ate: ate, nome: nome, este: 'desde ' + dataCurta(de), esse: 'no período', passado: 'o período anterior',
      naPassado: 'No período anterior, do mesmo tamanho' };
  }
  if (tipo === 'ano') {   // v80: o Ano vinha da tela Gastos
    const a = String(Number(h.slice(0, 4)) + desloca);
    return { de: a + '-01-01', ate: a + '-12-31', nome: a, este: 'este ano', esse: 'no ano', passado: 'o ano passado', naPassado: 'No ano passado' };
  }
  const m = mesSomado(mesDe(h), desloca);
  return { de: m + '-01', ate: m + '-' + p2(diasNoMes(m)), nome: MESES[Number(m.slice(5, 7)) - 1] + ' de ' + m.slice(0, 4),
    este: 'este mês', esse: 'no mês', passado: 'o mês passado', naPassado: 'No mês passado' };
}
/** As saídas de um período, por categoria, com a parte da emoção dentro de cada uma. */
/** v58 (persona: quem trabalha de moto ou carro). O que foi para Transporte é, para quem ganha
    por corrida, custo de trabalho. Aqui só se MOSTRA à parte; a conta do Sobrou não muda
    (tirar do "saiu" é decisão de matemática, ainda não tomada). */
/* v80 (04/12, lei do dono: "o app deve ter um comportamento geral, qualquer pessoa pode usar o app,
   mas o app vai se adaptar ao estilo que a pessoa usa"). A caixa NÃO aparece por padrão: era a vida
   de um entregador fixa no app. Ela só é oferecida quando os dados da própria pessoa mostram o
   padrão, e só aparece depois que a pessoa diz "Sim, separar". A resposta mora em
   S.config.custoTrabalho ('sim' | 'nao'), que é só deste aparelho: S.config vai inteiro no JSON do
   localStorage e o sync.js nunca o envia (linhasDe só monta lancamentos, fixas, emprestimos,
   categorias e agenda). Nenhuma coluna no banco. Nada disto muda calc(), totais ou categorias. */
const CUSTO_TRABALHO_JANELA = 30;      // olha os últimos 30 dias (hoje incluído)
const CUSTO_TRABALHO_DIAS_MIN = 6;     // em pelo menos 6 deles
const CUSTO_TRABALHO_NOMES = /combust|gasolina|manutenc/;   // sobre semAcentoMin(nota)
/** A regra, numa função só: em quantos dos últimos 30 dias houve saída de Transporte (ou de nome com
    combustível, gasolina ou manutenção) NO MESMO DIA em que entrou dinheiro. `tem` = 6 dias ou mais. */
function padraoCustoDeTrabalho(ate) {
  ate = ate || hoje();
  const de = somaDias(ate, -(CUSTO_TRABALHO_JANELA - 1)), entrou = {}, transporte = {};
  for (const l of lancamentosVistos()) {
    if (l.data < de || l.data > ate) continue;
    if (l.tipo === 'entrada') entrou[l.data] = true;
    else if (l.tipo === 'saida' && (String(categoriaDe(l) || '').toLowerCase() === 'transporte' || CUSTO_TRABALHO_NOMES.test(semAcentoMin(l.nota)))) transporte[l.data] = true;
  }
  const dias = Object.keys(transporte).filter(function (d) { return entrou[d]; }).length;
  return { dias: dias, tem: dias >= CUSTO_TRABALHO_DIAS_MIN };
}
function custoDeTrabalhoPainel(g) {
  const t = g.por['transporte'];
  if (!t || !t.centavos || !g.total) return '';
  const resp = S.config.custoTrabalho;
  if (resp === 'nao') return '';
  // v91: a pergunta mudou para o lugar da pergunta, no Início (uma por dia). Aqui fica só a caixa, depois do Sim.
  if (resp !== 'sim') return '';
  return '<p class="pn-trabalho"><span>Custo de trabalho <small>· transporte, gasolina e manutenção</small></span><b>' + dinheiro(t.centavos) +
    '</b><small>' + Math.round(t.centavos * 100 / g.total) + '% do que saiu</small></p>';
}
/** v80: o nome antigo do Painel; é a MESMA função (um número, uma fonte). */
function gastosDoPeriodo(de, ate) { return paraOndeEntre(de, ate); }
/** As ocasiões marcadas entre duas datas, cada uma com o que custou e onde. */
function ocasioesEntre(de, ate) {
  const g = {};
  for (const l of lancamentosVistos()) {
    const o = String(l.ocasiao || '').trim();
    if (!o || l.tipo !== 'saida' || l.data < de || l.data > ate) continue;
    const k = semAcentoMin(o), x = g[k] || (g[k] = { nome: o, centavos: 0, de: l.data, ate: l.data, cats: {}, emo: {} });
    x.centavos += l.centavos;
    if (l.data < x.de) x.de = l.data;
    if (l.data > x.ate) x.ate = l.data;
    const c = categoriaDe(l) || 'Sem categoria';   // v67: a descrição nunca vira categoria
    x.cats[c] = (x.cats[c] || 0) + l.centavos;
    if (naturezaDe(l) === 'emocao') x.emo[c] = (x.emo[c] || 0) + l.centavos;
  }
  return Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return b.centavos - a.centavos; });
}
function corDaCategoria(nome) {
  const f = familiaDe(nome, 'saida');
  return f ? 'var(--cat-' + f + ')' : 'rgba(var(--tinta-rgb), 0.42)';
}
/** v58: a régua do mês das contas (no computador). Um traço por dia, hoje em gelo, cada conta
    pendurada no dia em que vence; as pagas apagadas. Duas contas a menos de 4 dias descem uma linha. */
function reguaDasContas(mes) {
  const total = diasNoMes(mes), h = hoje(), hojeNoMes = h.slice(0, 7) === mes ? diaDe(h) : 0;
  const x = function (d) { return ((d - 1) / (total - 1) * 100).toFixed(2) + '%'; };
  let t = '';
  for (let d = 1; d <= total; d++) {
    const marca = d === 1 || d % 5 === 0;
    t += '<i class="rg-t' + (marca ? ' longo' : '') + (d === hojeNoMes ? ' hoje' : d < hojeNoMes ? ' foi' : '') + '" style="left:' + x(d) + '"></i>' +
      (marca ? '<small class="rg-n" style="left:' + x(d) + '">' + d + '</small>' : '');
  }
  if (hojeNoMes) t += '<small class="rg-hoje" style="left:' + x(hojeNoMes) + '">HOJE</small>';
  // v83: o nível de cada etiqueta (a linha de cima ou as de baixo) sai da LARGURA medida, em arrumarRegua(), e não
  // mais da distância em dias (com 4 ou 5 dias entre elas, "Aluguel +1" e "Energia +3" encostavam ou se cobriam).
  // v68: várias contas no mesmo dia (4 vencem no dia 10) ficavam uma por cima da outra.
  // Agora o dia vira uma marca só: "Energia +3", com a soma; os nomes ficam no rótulo.
  const porDia = {};
  contasVistas().filter(function (c) { return contaValeNoMes(c, mes); }).forEach(function (c) {
    const d = Math.min(c.dia, total); (porDia[d] = porDia[d] || []).push(c);
  });
  Object.keys(porDia).map(Number).sort(function (a, b) { return a - b; }).forEach(function (d) {
    const grupo = porDia[d];
    if (grupo.length > 1) {
      const pagas = grupo.every(function (c) { return faltaDaConta(c, mes) === 0; });
      const soma = grupo.reduce(function (a, c) { return a + valorNaVista(c); }, 0);
      const nomes = grupo.map(function (c) { return c.nome; }).join(', ');
      t += '<span class="rg-c grupo' + (pagas ? ' paga' : '') + '" style="left:' + x(d) + '" role="note" title="' + esc(nomes) + '" aria-label="Dia ' + d + ': ' + esc(nomes) + ', ' + dinheiro(soma) + (pagas ? ', pagas' : '') + '">' +
        '<b>' + esc(grupo[0].nome) + ' +' + (grupo.length - 1) + '</b><span>' + dinheiro(soma) + '</span></span>';
      return;
    }
    const c = grupo[0], paga = faltaDaConta(c, mes) === 0;
    t += '<button class="rg-c' + (paga ? ' paga' : '') + '" style="left:' + x(d) + '" data-acao="editar-conta" data-ref="' + esc(c.id) + '" aria-label="' + esc(c.nome) + ', dia ' + c.dia + (paga ? ', paga' : '') + '">' +
      '<b>' + esc(c.nome) + '</b><span>' + dinheiro(valorNaVista(c)) + '</span></button>';
  });
  return '<div class="v3-regua so-pc" role="img" aria-label="As contas no mês">' + t + '</div>';
}
/** v83 (pedido do dono, 06/12): nenhuma etiqueta da régua cobre outra. Depois de desenhar, mede cada etiqueta (a
    largura de verdade, com a fonte que carregou) e, em ordem de dia, a põe no primeiro nível onde fica a pelo menos
    8 px da vizinha (R8 da régua): primeiro DESLOCANDO para a direita, se basta pouco (a seta anda junto e continua no
    dia, dentro da etiqueta); se não basta, ela DESCE um nível. Os níveis ficam a 8 px um do outro e a régua reserva a
    altura deles (era o "com-baixo" da v79, que só conhecia um nível). Deslocar primeiro mantém o "Falta pagar" na
    altura de sempre no caso comum (contas a 4 ou 5 dias umas das outras). A seta de uma etiqueta que desceu só
    aparece se passa por um vão: em cima de outra etiqueta ela a cobriria. No celular a régua não aparece. */
function arrumarRegua() {
  [].forEach.call(document.querySelectorAll('.v3-regua'), function (rg) {
    const cs = [].slice.call(rg.querySelectorAll('.rg-c'));
    cs.forEach(function (c) { c.classList.remove('baixo', 'sem-seta'); c.style.bottom = ''; c.style.marginLeft = ''; c.style.removeProperty('--seta-dx'); });
    rg.classList.remove('com-baixo'); rg.style.marginBottom = '';
    if (!rg.offsetWidth || !cs.length) return;
    const cartao = rg.closest('.bloco'), limite = (cartao ? cartao.getBoundingClientRect().right : rg.getBoundingClientRect().right + 30) - 8;
    const fins = [], postas = [];
    let alto = 0;
    cs.forEach(function (c) {
      const b = c.getBoundingClientRect(), folga = b.width / 2 - 10;   // quanto a seta pode andar sem sair da etiqueta
      let n = 0, anda = 0;
      for (;; n++) {
        // pixel inteiro, para cima: uma margem quebrada o navegador arredonda para baixo (1/64 px) e o vão sairia 7,99
        anda = fins[n] === undefined ? 0 : Math.max(0, Math.ceil(fins[n] + 8 - b.left));
        if (anda === 0 || (anda <= folga && b.right + anda <= limite)) break;
      }
      fins[n] = b.right + anda; alto = Math.max(alto, b.height);
      postas.push({ c: c, n: n, anda: anda, l: b.left + anda, r: b.right + anda, dia: (b.left + b.right) / 2 });
    });
    postas.forEach(function (p) {
      if (p.anda) { p.c.style.marginLeft = p.anda + 'px'; p.c.style.setProperty('--seta-dx', p.anda + 'px'); }
    });
    if (fins.length < 2) return;
    const base = parseFloat(getComputedStyle(cs[0]).bottom) || 0, passo = Math.ceil(alto) + 8;
    postas.forEach(function (p) {
      if (!p.n) return;
      p.c.classList.add('baixo');
      p.c.style.bottom = (base - passo * p.n) + 'px';
      if (postas.some(function (q) { return q.n < p.n && p.dia + 4 > q.l && p.dia - 4 < q.r; })) p.c.classList.add('sem-seta');
    });
    const fundo = rg.getBoundingClientRect().bottom;
    const sobra = Math.max.apply(null, cs.map(function (c) { return c.getBoundingClientRect().bottom - fundo; }));
    if (sobra > 0) rg.style.marginBottom = Math.ceil(sobra + 6) + 'px';
  });
}

/* v80 · O PAINEL É A CENTRAL (02/12, decisão dele por botão: "Gastos funde no Painel").
   Responde "o que aconteceu com o dinheiro" em três níveis, uma coluna no celular (regra 1-2-3):
   1. o resultado: "Sobrou" do período, com Entrou e Saiu dentro, e a comparação EM REAIS;
   2. para onde foi: TODAS as categorias (sem "+N outras"), básico × gosto, a diferença em reais;
      tocar numa categoria filtra o nível 3;
   3. os lançamentos (o extrato da antiga tela Gastos): busca, categoria, Entrou/Saiu, por dia,
      20 por vez e "Ver mais".
   No fim, por enquanto, Metas e Ocasiões (vão para Contas na v81). O anel "Contas do mês" saiu
   (já está em Contas e no Início). Um número, uma fonte: o Saiu do herói, a soma das categorias e
   o calc() saem da mesma função (paraOndeEntre). */
const PN_DIAS_PCT = 7;   // com menos dias de dado, a porcentagem engana (▲130% de um dia contra outro)
/** O período anterior para comparar. No período em curso, só ATÉ O MESMO PONTO (v49: metade de
    novembro contra outubro inteiro dizia "entrou 47% a menos" a meio do mês: falso alarme). */
function anteriorPainel(P) {
  const Ainteiro = periodoPainel(pnPeriodo, pnDesloca - 1);
  let A = Ainteiro;
  if (pnDesloca === 0 && pnPeriodo !== 'livre') {   // v63: no "Desde…" a janela anterior já tem o mesmo tamanho
    const k = Math.round((dataDe(hoje()) - dataDe(P.de)) / 86400000), ateA = somaDias(Ainteiro.de, k);
    if (ateA < Ainteiro.ate) A = Object.assign({}, Ainteiro, { ate: ateA,
      comp: pnPeriodo === 'semana' ? 'o mesmo dia da semana passada' : pnPeriodo === 'mes' ? 'o mês passado até o dia ' + diaDe(ateA)
        : pnPeriodo === 'ano' ? 'o ano passado até ' + dataCurta(ateA) : 'o ciclo passado no mesmo ponto',
      noComp: pnPeriodo === 'semana' ? 'na semana passada até este dia' : pnPeriodo === 'mes' ? 'no mês passado até o dia ' + diaDe(ateA)
        : pnPeriodo === 'ano' ? 'no ano passado até ' + dataCurta(ateA) : 'no ciclo passado até este ponto' });
  }
  return { A: A, Ainteiro: Ainteiro };
}
/** v80: os números do período e do anterior, todos da mesma função. `null` no anterior quando o
    histórico não cobre o período anterior (a comparação enganaria). */
function comparaPainel(P, A) {
  const g = paraOndeEntre(P.de, P.ate), entrou = resumoEntre(P.de, P.ate).entradas;
  const fim = P.ate > hoje() ? hoje() : P.ate, dias = {};
  lancamentosVistos().forEach(function (l) { if (l.data >= P.de && l.data <= fim) dias[l.data] = 1; });
  const r = { g: g, entrou: entrou, saiu: g.total, sobrou: entrou - g.total, diasDeDado: Object.keys(dias).length, antes: null };
  if (A.de >= primeiroDia()) {
    const ga = paraOndeEntre(A.de, A.ate), ea = resumoEntre(A.de, A.ate).entradas;
    r.antes = { g: ga, entrou: ea, saiu: ga.total, sobrou: ea - ga.total };
  }
  return r;
}
/** "Sobrou R$ 120,00 a mais que no mês passado até o dia 2." O número que manda é o real. A porcentagem
    só aparece quando ela diz a verdade: com 7 dias de dado ou mais, os dois valores positivos (de um
    saldo negativo para outro, "−1373%" não quer dizer nada) e no máximo 300% (base pequena demais). */
const PN_PCT_MAX = 300;
function fraseEmReais(rotulo, agora, antes, A, diasDeDado) {
  const quando = A.noComp || A.naPassado.charAt(0).toLowerCase() + A.naPassado.slice(1);
  const d = agora - antes;
  if (!d) return rotulo + ' o mesmo que ' + esc(quando) + '.';
  const p = antes > 0 && agora >= 0 ? Math.round(Math.abs(d) * 100 / antes) : Infinity;
  const pct = diasDeDado >= PN_DIAS_PCT && p <= PN_PCT_MAX ? ' (' + (d > 0 ? '+' : '−') + p + '%)' : '';
  return rotulo + ' <b>' + dinheiro(Math.abs(d)) + (d > 0 ? ' a mais' : ' a menos') + '</b>' + pct + ' que ' + esc(quando) + '.';
}
/** A diferença de uma categoria contra o período anterior, em reais. Sem cor: a forma diz (seta). */
function difCategoria(agora, antes) {
  const d = agora - antes;
  if (!d) return '<small class="pv-dif">igual</small>';
  if (!antes) return '<small class="pv-dif">novo</small>';
  return '<small class="pv-dif" aria-label="' + dinheiro(Math.abs(d)) + (d > 0 ? ' a mais' : ' a menos') + ' que no período anterior">' +
    (d > 0 ? '↑ ' : '↓ ') + dinheiro(Math.abs(d)) + '</small>';
}
function podeVoltarPainel() { return periodoPainel(pnPeriodo, pnDesloca - 1).ate >= primeiroDia(); }

/** v80 (revisão de 04/12): "Mês a mês" no Ano e "Dia a dia" na Semana (vinham da tela Gastos, v79),
    compactos, entre "Para onde foi" e "Lançamentos". Tocar num mês desce ao mês no Painel; tocar num dia
    abre o dia no Início. Cada linha soma TUDO o que saiu nela, contas fixas inclusive: a soma das linhas é
    o Saiu do herói. Num dia com conta fixa paga, a linha diz quanto dela é conta fixa (o Início, num dia só,
    deixa a conta fixa fora do Saiu). */
function passosPainel(P) {
  if (pnPeriodo !== 'ano' && pnPeriodo !== 'semana') return '';
  const ano = pnPeriodo === 'ano', h = hoje(), passos = [];
  if (ano) {
    for (let m = 12; m >= 1; m--) { const mes = P.de.slice(0, 5) + p2(m); passos.push({ de: mes + '-01', ate: mes + '-' + p2(diasNoMes(mes)), nome: MESES[m - 1].charAt(0).toUpperCase() + MESES[m - 1].slice(1) }); }
  } else {
    for (let i = 6; i >= 0; i--) { const d = somaDias(P.de, i); passos.push({ de: d, ate: d, nome: rotuloDoDia(d) }); }
  }
  const vistos = lancamentosVistos();
  let linhas = '';
  for (const p of passos) {
    if (p.de > h) continue;
    let saiu = 0, entrou = 0, fixa = 0;
    vistos.forEach(function (l) {
      if (l.data < p.de || l.data > p.ate) return;
      if (l.tipo === 'entrada') entrou += l.centavos; else { saiu += l.centavos; if (l.conta) fixa += l.centavos; }
    });
    if (!saiu && !entrou) continue;
    const sub = [entrou ? 'entrou ' + semQuebra(dinheiro(entrou)) : '', !ano && fixa ? 'inclui conta fixa ' + semQuebra(dinheiro(fixa)) : ''].filter(Boolean).join(' · ');
    linhas += '<button type="button" class="pv-passo" data-acao="' + (ano ? 'pn-descer-mes' : 'pn-descer-dia') + '" data-ref="' + p.de + '" data-centavos="' + saiu + '"' +
      ' aria-label="' + esc(p.nome) + ': saiu ' + dinheiro(saiu) + '. Abrir ' + (ano ? 'o mês' : 'o dia') + '">' +
      '<span class="pv-passo-nome"><b>' + esc(p.nome) + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span>' +
      '<b class="pv-passo-valor">' + (saiu ? '−' : '') + dinheiro(saiu) + '</b></button>';
  }
  if (!linhas) return '';
  return '<section class="bloco pv-passos" aria-label="' + (ano ? 'Mês a mês' : 'Dia a dia') + '"><div class="pn-cab"><h2 class="pn-titulo">' + (ano ? 'Mês a mês' : 'Dia a dia') + '</h2>' +
    '<small class="pv-passos-dica">toque para abrir ' + (ano ? 'o mês' : 'o dia') + '</small></div><div class="pv-passos-lista">' + linhas + '</div></section>';
}

/** O corpo do nível 3 (filtros + lista). Redesenha sozinho na busca, no Entrou/Saiu e no "Ver mais",
    sem tirar o foco do campo de busca. */
function corpoLancamentos() {
  const base = lancamentosDoFiltro();
  const nS = base.filter(function (l) { return l.tipo === 'saida'; }).length, nE = base.length - nS;
  const pil = [['todos', 'Tudo', base.length], ['saiu', 'Saiu', nS], ['entrou', 'Entrou', nE]].map(function (o) {
    const on = pnTipo === o[0];
    return '<button type="button" class="' + (on ? 'activo' : '') + '" aria-pressed="' + on + '" data-acao="pn-tipo" data-ref="' + o[0] + '">' + o[1] + ' <small>' + o[2] + '</small></button>';
  }).join('');
  // v107: sem busca nem categoria, Saiu abre por categoria e Entrou por origem; tocar numa delas mostra as linhas. Um cartão faz o que eram quatro.
  const P = periodoPainel(pnPeriodo, pnDesloca), junto = !buscaTexto.trim() && !pnCat;
  const lista = junto && pnTipo === 'saiu' ? categoriasDoPainel(P) : junto && pnTipo === 'entrou' ? entradasDoPainel(P, pnDesloca === 0 && pnPeriodo === periodoPadraoPainel()) : listaHtml();
  return '<div class="pv-filtros"><div class="pn-pilulas pv-tipo" role="group" aria-label="Entrou ou saiu">' + pil + '</div></div>' +
    (pnCat ? '<button type="button" class="pv-chip" data-acao="pn-sem-cat" aria-label="Tirar o filtro ' + esc(pnCat) + '">' + esc(pnCat) + ' <span aria-hidden="true">×</span></button>' : '') +
    '<div id="lista-lanc">' + lista + '</div>';
}
function pintarLancamentos() {
  const c = document.getElementById('pv-lanc-corpo');
  if (c) c.innerHTML = corpoLancamentos();
}

/* ── v87 · O PAINEL DO RIO (14/12, aprovado por ele: "Levar para o app") ──────────────────────────────────────────
   O desenho: _propostas/2026-12-13-rio-do-painel/0-painel.html (PC) e 0-painel-celular.html (celular).
   Uma página que rola. Em cima, a olhada: o que sobrou, o que ainda vai sair e o que sobrou mês a mês. No meio,
   "Para onde foi" e "Entrou, e o que ainda vem". Embaixo, TUDO do período, dia a dia, com o total de cada dia: a
   coluna inteira somada é o "Sobrou" do herói.
   ⭐ UMA FONTE: comparaPainel (herói), resumoDoMes (gráfico), paraOndeEntre (categorias), calc() com contasDoCiclo,
   contasAtrasadas, abertos e falta (o que ainda vem) e lancamentosDoFiltro (a lista). O Painel só agrupa para desenhar.
   Ícones: um desenho por categoria, todos na cor de ação. A forma distingue, a cor não (regra da marca).
   Nada da vida de teste fica fixo: nomes vêm dos lançamentos de quem usa. */
const SEMANA_LONGA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
function pnIcone(nome, tipo) {
  return '<span class="pv-ic" aria-hidden="true">' + icone(tipo === 'entrada' ? 'entrou' : iconeDoGasto(nome)) + '</span>';
}
function pnIniciais(nome) {
  const p = String(nome || '?').trim().split(/\s+/);
  return '<span class="pv-ic pv-ini" aria-hidden="true">' + esc((p[0] || '?').charAt(0).toUpperCase()) + '</span>';
}
/** "sábado, 12/12" (com o ano quando não é deste ano). Hoje e ontem dizem o nome. */
function dataDoExtrato(d) {
  const outroAno = d.slice(0, 4) !== hoje().slice(0, 4);
  const pre = d === hoje() ? 'Hoje, ' : d === dataMais(-1) ? 'Ontem, ' : '';
  const sem = SEMANA_LONGA[dataDe(d).getDay()];
  return (pre ? pre + sem : sem.charAt(0).toUpperCase() + sem.slice(1)) + ', ' + porExtensoData(d) + (outroAno ? '/' + d.slice(0, 4) : '');
}
function nomeDoMesComAno(m) {
  const nome = MESES[Number(m.slice(5, 7)) - 1];
  return nome + (m.slice(0, 4) !== hoje().slice(0, 4) ? ' de ' + m.slice(0, 4) : '');
}

/** O rótulo do herói: "Sobrou em dezembro, até hoje (dia 12)". */
function rotuloDoHeroi(P, atual) {
  const h = hoje(), corre = atual && P.ate >= h;
  if (pnPeriodo === 'mes') return 'Sobrou em ' + nomeDoMesComAno(mesDe(P.de)) + (corre ? ', até hoje (dia ' + diaDe(h) + ')' : '');
  if (pnPeriodo === 'ano') return 'Sobrou em ' + P.nome + (corre ? ', até hoje' : '');
  if (pnPeriodo === 'semana') return (atual ? 'Sobrou nesta semana' : 'Sobrou de ' + P.nome) + (corre ? ', até hoje' : '');
  if (pnPeriodo === 'ciclo') return atual ? 'Sobrou desde o salário, até hoje' : 'Sobrou de ' + P.nome;
  return 'Sobrou ' + P.nome.charAt(0).toLowerCase() + P.nome.slice(1);
}

/* ── o gráfico: o que sobrou mês a mês (ou entrou e saiu), de resumoDoMes ── */
function mesesDoGrafico(P, n) {
  const h = hoje(), fim = mesDe(P.ate > h ? h : P.ate), ini = mesDe(primeiroDia()), lista = [];
  for (let k = n - 1; k >= 0; k--) { const m = mesSomado(fim, -k); if (m >= ini) lista.push(m); }
  return lista;
}
/* ── v105 · UMA LINHA DE CONSTRUÇÃO (22/12) ───────────────────────────────────────────────────────────────────────────
   Pedido dele (17h54): "olhar com clareza e saber o que eu gastei, quanto foi, o que sobrou na carteira, o que entrou no
   mês, o que saiu". Correção dele (18h14, vendo a 1.ª montagem): o CALENDÁRIO não sai da primeira tela, e o Painel traz
   "o mesmo branding, a mesma linha de construção".
   O esqueleto é o do Painel que ele aprovou em 20/12: cartão grande com UM número que manda, um cartão ao lado, a segunda
   fileira embaixo. Início e Painel usam a MESMA cabeça de números (cabecaDeNumeros) e as mesmas colunas.
   ⭐ UMA FONTE: os números saem de calc() e de saldoDaCarteira(). Aqui só se soma quanto do que saiu foi conta (l.conta). */
/** O sinal acompanha o "R$", não o número: no tamanho do número, o menos virava um traço enorme. */
function menos105(c) { return c < 0 ? '<span class="sn5">−</span>' : ''; }
function cabecaDeNumeros(rot, c, figs, classe, sinal, aoLado) {
  const s = sinal === undefined || sinal ? menos105(c) : '', longo = Math.abs(c) >= 100000000 ? ' longo' : '';
  return '<div class="n5"><div class="n5-m"><span class="rotulo">' + esc(rot) + '</span>' + (aoLado || '') + '<div class="numero-grande n5-v ' + (classe || '') + longo + '" data-centavos="' + c + '">' + s + numeroGrande(Math.abs(c)) + '</div></div>' +
    '<div class="n5-fs' + longo + '">' + figs.map(function (f) { return '<div class="n5-f ' + (f[2] || '') + '"><span>' + f[0] + '</span><b data-centavos="' + f[1] + '">' + dinheiro(Math.abs(f[1])) + '</b></div>'; }).join('') + '</div></div>';
}
function saiuEmContas(de, ate) {
  return lancamentosVistos().reduce(function (a, l) { return l.tipo === 'saida' && l.conta && l.data >= de && l.data <= ate ? a + l.centavos : a; }, 0);
}
/* ── v107 · O DIA VOLTA PARA O TOPO (31/12, pedido dele: entrou no dia, saiu no dia, sobrou hoje) ──────────────────────
   A v105 pôs o período no lugar do dia. Ele abre o app para saber do DIA; o período fica ao pé do mesmo cartão, com o
   sinal, para um dia bom não esconder um mês ruim. Cada total aparece uma vez no Início: o Entrou e o Saiu do período
   moram em "para onde foi". O calendário escolhe o dia (as abas Hoje, Mês e Outro dia saíram); o mês inteiro é o Painel. */
function rotuloPeriodoInicio(n) { return cicloLigado() ? 'desde ' + dataCurta(n.ciclo.de) : 'em ' + nomeDoMes(n.mes); }
function diaNoTopo(n, p, r, ficou, est, cel, pulso) {
  const sobrou = n.entradas - n.saidas, contas = p.de === p.ate ? saiuEmContas(p.de, p.ate) : 0, sinal = function (c) { return (c < 0 ? '−' : '') + dinheiro(Math.abs(c)); };
  const periodo = '<a class="i5-per" href="#/painel"><span>Sobrou ' + rotuloPeriodoInicio(n) + '</span><b data-centavos="' + sobrou + '">' + sinal(sobrou) + '</b></a>';
  const k = cel ? principalAqui() : null, saldo = k ? saldoDaCarteira(k) : 0;
  return '<section class="bloco he i5-mes i5-hj' + (est && est.estado ? ' modo-' + est.estado : '') + (pulso ? ' pulso' : '') + (Math.max(r.entradas, r.saidas) >= 1e7 ? ' cheio' : '') + '" id="dia-topo" aria-label="Sobrou ' + esc(p.quando) + '">' +
    (inicioVista === 'hoje' ? '' : '<button type="button" class="i5-volta" data-acao="inicio-vista" data-ref="hoje">Voltar a hoje</button>') +
    cabecaDeNumeros('Sobrou ' + p.quando, ficou, [['Entrou', r.entradas, 'e'], ['Saiu', r.saidas, 's']], 'i5-sobrou', true, botaoSignifica()) +
    (contas ? '<p class="i5-fora">Fora do dia: <b>' + dinheiro(contas) + '</b> em contas pagas.</p>' : '') + linhaReserva(n) +
    '<div class="i5-pes">' + periodo + (cel
      ? '<button type="button" data-acao="conferir-carteira"><span>Na carteira</span>' + (k ? '<b data-centavos="' + saldo + '">' + sinal(saldo) + '</b>' : '<b class="i5-diz">Dizer quanto tenho</b>') + '</button>'
      : '<a class="i5-ir" href="#/painel">Ver no Painel</a>') + '</div></section>';
}
/** A barra do período: contas, dia a dia e o que sobrou. */
function barraDoPeriodo(n) {
  // v107: sem conta paga no período a barra era uma faixa cinza com um risco verde que ninguém explicava; Entrou e Saiu já dizem
  if (!saiuEmContas(n.ciclo.de, n.ciclo.ate)) return '';
  const sobrou = n.entradas - n.saidas, contas = saiuEmContas(n.ciclo.de, n.ciclo.ate), dia = n.saidas - contas;
  const topo = Math.max(n.entradas, n.saidas, 1), pct = function (v) { return (Math.max(0, v) * 100 / topo).toFixed(2) + '%'; };
  return '<div class="i5-barra" role="img" aria-label="' + (n.entradas ? 'De cada R$ 100 que entraram, saíram R$ ' + Math.round(n.saidas * 100 / n.entradas) : 'Nada entrou ainda') + '">' +
      (contas ? '<i class="c" style="width:' + pct(contas) + '"></i>' : '') + (dia ? '<i class="d" style="width:' + pct(dia) + '"></i>' : '') + (sobrou > 0 ? '<i class="s" style="width:' + pct(sobrou) + '"></i>' : '') +
      (sobrou < 0 && n.entradas ? '<em style="left:' + pct(n.entradas) + '"></em>' : '') + '</div>' +
    (contas ? '<p class="i5-pe"><span>' + (contas ? '<span class="sem-quebra"><i class="m5-l c"></i>Contas ' + semCentavos(contas) + '</span>' : '') + (dia ? '<span class="sem-quebra"><i class="m5-l d"></i>Dia a dia ' + semCentavos(dia) + '</span>' : '') + '</span></p>' : '');
}
/* ── o aviso da agenda (22/12 19h20, ele: "um aviso, pô, tal dia vai ser tal coisa que você marcou"). Fala com a pessoa pelo
   nome da conta dela; sem conta, só a data. O que ela marcou vem antes da conta que vence no mesmo dia. ── */
const AVISO_AGENDA_DIAS = 14;
function avisosProximos() {
  const x = [], eu = haContas() ? minhaVaga() : '';
  for (let k = 0; k < AVISO_AGENDA_DIAS; k++) { const d = dataMais(k);
    agendaDoDia(d).forEach(function (a) { x.push({ d: d, o: 0, verbo: eu && a.vaga && a.vaga !== eu ? 'tem' : 'você marcou', t: a.titulo, fim: a.hora ? a.hora.replace(':00', 'h').replace(':', 'h') : '' }); });
    if (k < 2 && feriadoEm(d)) x.push({ d: d, o: 2, verbo: 'é feriado', t: feriadoEm(d), fim: '' }); }
  itensHojeAmanha().forEach(function (i) { if (i.conta) x.push({ d: i.data, o: 1, verbo: 'vence', t: i.texto.replace(/^Vence /, ''), fim: i.valor }); });
  /* v106: o aviso só olhava de hoje para a frente, e a conta que passou do dia sumia da primeira tela. Vem primeiro, numa linha só. */
  const passou = contasAtrasadas().map(function (a) { return { t: a.conta.nome, d: a.venc, c: a.centavos }; })
    .concat(contasDoCiclo().filter(function (c) { return c.venc < hoje(); }).map(function (c) { return { t: c.c.nome, d: c.venc, c: c.centavos }; }));
  if (passou.length) x.push({ d: '', o: 0, passou: passou, t: passou.length === 1 ? passou[0].t : passou.length + ' contas', fim: dinheiro(passou.reduce(function (s, p) { return s + p.c; }, 0)) });
  return x.sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : a.o - b.o; });
}
function fraseDoAviso(i) {
  if (i.passou) return i.passou.length > 1 ? 'Passaram do dia' : 'Passou do dia, era ' + dataCurta(i.passou[0].d);
  const quem = haContas() ? nomeDaVaga(minhaVaga()) : '', dias = Math.round((dataDe(i.d) - dataDe(hoje())) / 86400000), sem = DIAS_SEMANA[dataDe(i.d).getDay()];
  const quando = dias === 0 ? 'hoje ' : dias === 1 ? 'amanhã ' : sem + ', dia ' + diaDe(i.d) + (i.d.slice(0, 7) === hoje().slice(0, 7) ? '' : ' de ' + MESES[Number(i.d.slice(5, 7)) - 1]) + ', ', s = (quem ? quem + ', ' : '') + quando + i.verbo;
  return s.charAt(0).toUpperCase() + s.slice(1);
}
/** v106: a conta que passou do dia não pode esconder o compromisso de amanhã. Havendo os dois, são duas linhas no mesmo cartão. */
function avisoDaAgenda() {
  const x = avisosProximos(), junta = x.length > 1 && x[0].passou, mostra = x.slice(0, junta ? 2 : 1), resto = x.length - mostra.length;
  if (!x.length) return '';
  const linhas = mostra.map(function (i, k) {
    const cl = (junta ? '' : 'bloco ') + 'i5-av';
    return (i.passou ? '<a class="' + cl + '" href="#/contas">' : '<button type="button" class="' + cl + '" data-acao="dia-abrir" data-ref="' + i.d + '">') + icone(i.o === 1 || i.passou ? 'recibo' : 'agenda') +
      '<span class="i5-av-t"><small>' + esc(fraseDoAviso(i)) + '</small><span class="i5-av-l"><b>' + esc(i.t) + '</b>' + (i.fim ? '<em>· ' + esc(i.fim) + '</em>' : '') + '</span></span>' +
      (resto && k === mostra.length - 1 ? '<span class="i5-av-n" aria-label="e mais ' + resto + '">+' + resto + '</span>' : '') + (i.passou ? '</a>' : '</button>');
  }).join('');
  return junta ? '<div class="bloco i5-avs">' + linhas + '</div>' : linhas;
}
/** Na célula do celular cabem uns seis algarismos: sem centavos e, de 10 mil para cima, em mil. O valor inteiro abre no toque. */
function curto105(c) {
  if (S.config.oculto) return '•••';
  const r = Math.round(Math.abs(c) / 100);
  return r >= 1e6 ? (r / 1e6).toFixed(1).replace('.', ',') + '\u202fmi' : r >= 1e4 ? Math.round(r / 1000) + '\u202fmil' : r.toLocaleString('pt-BR');
}
function carteiraDoInicio() {
  const k = principalAqui(), saldo = k ? saldoDaCarteira(k) : 0;
  const quando = !k ? '' : !k.em ? 'Toque para conferir' : k.desde === hoje() ? 'Conferida hoje' : 'Conferida em ' + dataCurta(k.desde);
  return '<button type="button" class="bloco i5-cart" data-acao="conferir-carteira"><span class="rotulo">' + (k ? 'Na carteira agora' : 'Na carteira') + '</span>' +
    (k ? '<b class="numero-grande i5-saldo' + (Math.abs(saldo) >= 100000000 ? ' longo' : '') + '" data-centavos="' + saldo + '">' + menos105(saldo) + numeroGrande(Math.abs(saldo)) + '</b><small>' + quando + '</small>'
      : '<b class="i5-dizer">Quanto você tem agora?</b><small>Diga uma vez; o Vero acompanha daí em diante.</small>') + '</button>';
}
/* ── o calendário do Início no computador: o mês inteiro na primeira tela, sem caixa em volta de cada dia. Cada dia diz o
   que sobrou nele (a conta do "Sobrou hoje"); a conta que ainda vem mostra nome e valor no dia dela. O "R$" se repetia 30
   vezes: sai do quadro e fica dito uma vez embaixo do nome do mês. ── */
function calendario105(n, cel1) {
  const h = hoje(), base = (inicioVista === 'dia' && inicioDia ? inicioDia : h).slice(0, 7), mes = calMes || base, total = diasNoMes(mes), atual = mes === h.slice(0, 7);
  const p = mes.split('-').map(Number), vazio = new Date(p[0], p[1] - 1, 1).getDay(), lancou = {}, contas = {};
  const seco = cel1 ? curto105 : function (c) { return S.config.oculto ? '••••' : dinheiro(Math.abs(c)).replace(/^R\$\s*/, ''); };
  lancamentosVistos().forEach(function (l) { if (l.data.slice(0, 7) === mes) lancou[diaDe(l.data)] = 1; });
  contasVistas().filter(function (c) { return contaValeNoMes(c, mes) && !ehEntrada(c); }).forEach(function (c) {
    // 28/12: "paga" é não faltar nada nesta vista (na conta dividida, um pode ter pago e o outro não). E conta sem mês de início não cobra mês que já passou.
    const d = Math.min(c.dia, total), v = faltaDaConta(c, mes), semInicio = mes < cicloDe(h).de.slice(0, 7) && !/^\d{4}-\d{2}$/.test(c.desde || '');
    (contas[d] = contas[d] || []).push({ nome: c.nome, paga: !v && (donoPagou(c, mes) || centavosDe(c) > 0 || parteDoOutro(c) > 0), v: semInicio ? 0 : v });
  });
  let cel = '';
  for (let i = 0; i < vazio; i++) cel += '<span class="k5-x"></span>';
  for (let d = 1; d <= total; d++) {
    const data = mes + '-' + p2(d), fer = feriadoEm(data), ag = agendaDoDia(data), ct = contas[d] || [], abertas = ct.filter(function (c) { return !c.paga; }), marcado = selDias.indexOf(data) >= 0;
    const sob = lancou[d] && data <= h ? resumoEntre(data, data).resultado : null, vem = abertas.reduce(function (a, c) { return a + (c.v || 0); }, 0);
    const nota = abertas.length ? abertas[0].nome + (abertas.length > 1 ? ' +' + (abertas.length - 1) : '') : ag.length ? textoCompromisso(ag[0]) + (ag.length > 1 ? ' +' + (ag.length - 1) : '') : fer ? fer : ct.length ? ct[0].nome + (ct.length > 1 ? ' +' + (ct.length - 1) : '') : '';
    const valor = sob !== null && sob !== 0 ? '<b class="k5-v' + (sob > 0 ? ' mais' : '') + (cel1 && Math.abs(sob) >= 1e7 ? ' longo' : '') + '">' + (sob > 0 ? '+' : '−') + seco(sob) + '</b>' : vem ? '<b class="k5-v vem">−' + seco(vem) + '</b>' : '';
    // v107: com o dia de hoje no topo, a célula dele diz "hoje" em vez de repetir o número grande (somando dias, o valor volta)
    const noTopo = data === h && inicioVista === 'hoje' && !selModo && (sob !== null || !vem);
    const diz = 'Dia ' + d + (sob !== null ? ', sobrou ' + (sob < 0 ? 'menos ' : '') + dinheiro(Math.abs(sob)) : '') + ct.map(function (c) { return ', ' + c.nome + (c.paga ? ' paga' : ' vence' + (c.v ? ', ' + dinheiro(c.v) : '')); }).join('') + ag.map(function (a) { return ', ' + a.titulo; }).join('') + (fer ? ', feriado: ' + fer : '') + (marcado ? ', marcado para somar' : '');
    cel += '<button type="button" class="k5-d' + (data === h ? ' hoje' : '') + (data > h ? ' futuro' : '') + (marcado ? ' sel' : '') + (inicioVista === 'dia' && data === inicioDia ? ' aberto' : '') + '" data-acao="dia-abrir" data-ref="' + data + '" aria-pressed="' + marcado + '" aria-label="' + esc(diz) + '" title="' + esc(diz) + '">' +
      '<span class="k5-c"><span class="k5-n">' + d + '</span>' + (cel1 ? (abertas.length || ag.length || fer ? '<i class="k5-p"></i>' : '') : nota ? '<small class="k5-o' + (abertas.length ? ' vence' : ag.length ? ' ag' : '') + '">' + esc(nota) + '</small>' : '') + '</span>' + (noTopo ? '<b class="k5-v topo">hoje</b>' : valor) + '</button>';
  }
  for (let i = (vazio + total) % 7; i && i < 7; i++) cel += '<span class="k5-x"></span>';
  const prox = atual && !cel1 ? avisosProximos() : [], nome = MESES[p[1] - 1];
  const sub = selModo && !selDias.length ? (cel1 ? 'Toque nos dias que quer somar.' : 'Clique nos dias que quer somar. Ctrl+clique também marca.')
    : prox.length ? '<span class="q">' + esc(fraseDoAviso(prox[0])) + ':</span> <b class="' + (prox[0].passou && prox[0].passou.length > 1 ? 'q' : 't') + '">' + esc(prox[0].t) + '</b>' + (prox[0].fim ? ' <b class="q">· ' + esc(prox[0].fim) + '</b>' : '') +
      (prox[0].passou && prox[1] ? ' <span class="t">· ' + esc(fraseDoAviso(prox[1])) + ': <b>' + esc(prox[1].t) + '</b></span>' : '') + (prox.length > (prox[0].passou ? 2 : 1) ? ' <i class="q">+' + (prox.length - (prox[0].passou ? 2 : 1)) + '</i>' : '')
    : cel1 ? 'Sobra do dia, em reais. Toque para ver ou marcar.' : 'Em reais, o que sobrou em cada dia';
  return '<section class="bloco i5-cal' + (cel1 ? ' cel' : '') + '" aria-label="Calendário"><div class="i5-cal-cab"><div><h2>' + nome.charAt(0).toUpperCase() + nome.slice(1) + (p[0] !== Number(h.slice(0, 4)) ? ' ' + p[0] : '') + '</h2><p>' + sub + '</p></div>' +
      '<span class="i5-setas">' + (!atual ? '<button type="button" class="i5-b txt" data-acao="cal-mes" data-ref="0">Hoje</button>' : '') +
      '<button type="button" class="i5-b" data-acao="cal-mes" data-ref="-1" aria-label="Mês anterior">' + icone('voltar') + '</button><button type="button" class="i5-b" data-acao="cal-mes" data-ref="1" aria-label="Próximo mês">' + icone('avancar') + '</button>' +
      '<button type="button" class="i5-b txt' + (selModo ? ' activo' : '') + '" data-acao="cal-somar" aria-pressed="' + selModo + '" title="Ctrl+clique num dia também marca">' + (selModo ? 'Pronto' : 'Somar dias') + '</button></span></div>' +
    '<div class="k5" role="group" aria-label="Dias de ' + nome + '" style="--sem:' + Math.ceil((vazio + total) / 7) + '">' + ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'].map(function (s) { return '<span class="k5-s" aria-hidden="true">' + s + '</span>'; }).join('') + cel + '</div>' + faixaSomaDias() + '</section>';
}
/** No computador, ao lado do calendário: o de sempre, os lançamentos do dia e a notinha. O número do dia está no topo. */
function diaDoInicio(p) {
  return '<section class="bloco i5-dia" aria-label="O dia"><div class="i5-rola">' + oDeSempreV2() + listaV2(p) + '</div>' + botaoNotinha() + '</section>';
}
/* 28/12: a função que lê a foto (vero-cupom) ainda não está no servidor. Enquanto não estiver, nada na tela promete foto: colar e escrever
   funcionam. No dia em que ela subir, trocar por true. */
var LER_FOTO = false;
function rotuloNotinha() { return LER_FOTO ? icone('camera') + 'Foto da notinha' : icone('mercado') + 'Notinha do mercado'; }
function botaoNotinha() { return '<button type="button" class="btn contorno i5-foto" data-acao="nt-abrir">' + rotuloNotinha() + '</button>'; }
/** O que saiu no mês, em ordem. A parte clara da barra é gosto (a mesma marca do Painel). */
function ondeFoiNoMes(n) {
  const g = paraOndeEntre(n.ciclo.de, n.ciclo.ate), topo = g.lista.slice(0, 5), max = topo.length ? topo[0].centavos : 1, resto = g.lista.length - topo.length;
  const dica = fraseDosItens(n.ciclo.de, n.ciclo.ate);
  return '<section class="bloco m5-cx m5-onde" aria-label="O que você gastou no mês"><div class="m5-cx-cab"><h2>Para onde foi, ' + rotuloPeriodoInicio(n) + '</h2></div>' +
    '<div class="i5-es2"><p><span>Entrou</span><b class="e" data-centavos="' + n.entradas + '">' + dinheiro(n.entradas) + '</b></p><p><span>Saiu</span><b data-centavos="' + n.saidas + '">' + dinheiro(n.saidas) + '</b></p></div>' + barraDoPeriodo(n) +
    (topo.length ? '<div class="m5-lista">' + topo.map(function (c) {
      return '<button type="button" class="m5-cat" data-acao="ver-destino-mes" data-ref="' + esc(c.nome) + '" aria-label="' + esc(c.nome) + ': ' + dinheiro(c.centavos) + '. Ver os lançamentos"><span>' + esc(c.nome) + '</span><b>' + dinheiro(c.centavos) + '</b>' +
        '<span class="m5-tr" aria-hidden="true"><i style="width:' + ((c.centavos - c.emocao) * 100 / max).toFixed(1) + '%"></i><i class="g" style="width:' + (c.emocao * 100 / max).toFixed(1) + '%"></i></span></button>';
    }).join('') + '</div><p class="m5-pe">' + (dica || (g.emocao ? '<span><i class="m5-l g"></i>Por gosto: <b>' + dinheiro(g.emocao) + '</b></span>' : '<span>Tudo o que saiu foi básico.</span>') + (resto > 0 ? '<a href="#/painel">mais ' + resto + ' no Painel</a>' : '')) + '</p>'
      : '<p class="m5-vazio">Quando lançar um gasto, ele aparece aqui, do maior para o menor.</p>') + '</section>';
}
/** O que vem: as contas do período, o que está marcado para entrar e a agenda da semana, numa lista só, por data. */
function oQueVemNoMes(n) {
  const h = hoje(), x = [], ate = n.ciclo.ate;
  contasAtrasadas().forEach(function (a) { x.push({ d: a.venc, t: a.conta.nome, v: -a.centavos, venceu: 1 }); });
  contasDoCiclo().forEach(function (c) { x.push({ d: c.venc, t: c.c.nome, v: -c.centavos, venceu: c.venc < h }); });
  abertos('peguei').forEach(function (e) { if (!e.prometida || e.prometida <= ate) x.push({ d: e.prometida || ate, t: 'Devolver a ' + e.pessoa, v: -falta(e), semData: !e.prometida }); });
  aReceberProgramado().forEach(function (e) { if (e.data <= ate) x.push({ d: e.data, t: e.c.nome, v: e.centavos }); });
  for (let k = 0; k < 7; k++) { const d = dataMais(k); agendaDoDia(d).forEach(function (a) { x.push({ d: d, t: textoCompromisso(a), v: 0 }); }); }
  x.sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
  const mostra = x.slice(0, 5), resto = x.slice(5).filter(function (i) { return i.v; }).length, prim = itensProximos().filter(function (i) { return i.tipo === 'conta'; })[0];
  const tit = n.contasFalta ? 'Falta pagar' : 'O que vem';   // v107: o número é o "Falta pagar" de Contas, com as que já venceram; "o que vem" soava só futuro
  return '<section class="bloco m5-cx m5-vem" aria-label="' + tit + '"><div class="m5-cx-cab"><h2>' + tit + '</h2>' + '<b data-falta-pagar="' + n.contasFalta + '">' + dinheiro(n.contasFalta) + '</b></div>' + linhaDividas(n) +
    (n.faltaPagar && n.entradas - n.saidas >= n.faltaPagar ? '<p class="m5-cobre">O que sobrou já cobre ' + (n.euDevo ? 'isso' : 'essas contas') + '.</p>' : '') +
    (mostra.length ? '<div class="m5-lista">' + mostra.map(function (i) {
      return '<button type="button" class="m5-lin" data-acao="dia-abrir" data-ref="' + i.d + '"><small' + (i.venceu ? ' class="venceu"' : '') + '>' + (i.semData ? 'sem data' : i.d === h ? 'hoje' : i.d === dataMais(1) ? 'amanhã' : (i.venceu ? 'era ' : '') + dataCurta(i.d)) + '</small><span>' + esc(i.t) + '</span>' +
        '<b' + (i.v > 0 ? ' class="v-verde"' : '') + '>' + (i.v ? (i.v > 0 ? '+' : '') + dinheiro(Math.abs(i.v)) : '') + '</b></button>';
    }).join('') + '</div>' : '<p class="m5-vazio">Nada vence nem está marcado ' + ateOFimDoPeriodo() + '.</p>') +
    '<p class="m5-pe">' + (prim ? '<button type="button" class="btn contorno m5-paguei" data-acao="' + prim.acao + '" data-ref="' + esc(prim.ref) + '" aria-label="Paguei ' + esc(prim.nome) + '"><span>Paguei ' + esc(prim.nome) + '</span></button>' : '<span></span>') +
      '<a href="#/contas">' + (resto > 0 ? 'mais ' + resto + ' em Contas' : 'ver Contas') + '</a></p></section>';
}
function inicioPC105(n, p, r, ficou, est, pulso) {
  const perg = lugarDaPergunta();
  return '<div class="painel inicio v3 i5">' + avisoPagoPorOutro(true) +
    '<div class="i5-g">' + diaNoTopo(n, p, r, ficou, est, false, pulso) + carteiraDoInicio() + calendario105(n) + diaDoInicio(p) + '</div>' +
    '<div class="i5-tres' + (perg ? '' : ' dois') + '">' + ondeFoiNoMes(n) + oQueVemNoMes(n) + (perg ? '<div class="i5-perg">' + perg + '</div>' : '') + '</div>' + conversaCartao() + '</div>';
}
/** O Painel usa a mesma cabeça: o livre manda, e ao lado a conta que leva até ele. */
function contaDoPainel(C, n, doCalc, vai, rot, num, menos) {
  return cabecaDeNumeros(rot, num, [['Entrou', C.entrou, 'e'], ['Saiu', C.saiu, 's']].concat(doCalc && vai ? [[!n.euDevo ? 'Contas que faltam' : n.contasFalta ? 'Contas e dívidas' : 'Dívidas', vai, 's']] : []).concat(doCalc && n.reserva ? [['Separado', n.reserva, 's']] : []), 'pd-num', menos);
}

/* ── v105 · A NOTINHA DO MERCADO (22/12, pedido dele, pela 3.ª vez: 05/11, 10/11 e hoje) ──────────────────────────────
   "Eu tiro a foto, ele mapeia as coisas necessárias e desnecessárias... esse mês você comprou duas caixas de chocolate,
   deu isso." Pesquisa: casa/PESQUISA - cupom item a item (17/11). O que ela decidiu e vale aqui:
     · necessário e desnecessário se chamam BÁSICO e GOSTO: o app conta, não acusa;
     · tudo chega marcado; a pessoa só toca no que discordar, e a escolha fica para as próximas;
     · a soma dos itens é conferida com o total impresso; a diferença aparece escrita, não trava;
     · conta-se por TIPO de item ("2 chocolates"), não por categoria larga.
   Um mercado é UM lançamento (o Sobrou não muda de regra). Os itens moram em S.config.notas, ligados ao lançamento, só
   neste aparelho, até a etapa do banco. Nota de lançamento apagado não conta. */
// [nome, plural, grupo, papel, pista]. A ordem manda: o mais específico vem antes. A pista lê o nome ABREVIADO da nota.
const TIPOS_ITEM = [
  ['Achocolatado', 'achocolatados', 'Base da comida', 'basico', /achoc|nescau|toddy/],
  ['Leite condensado', 'leites condensados', 'Doces', 'gosto', /leite cond|lte cond|\bcondens|\bmoca\b/],
  ['Creme de leite', 'cremes de leite', 'Base da comida', 'basico', /creme (de )?(leite|lte)|cr leite/],
  ['Leite de coco', 'leites de coco', 'Base da comida', 'basico', /leite (de )?coco/],
  ['Leite em pó', 'leites em pó', 'Base da comida', 'basico', /leite (em )?po\b|\bninho\b/],
  ['Chocolate', 'chocolates', 'Doces', 'gosto', /\bchoc|bombom|bis\b|kit ?kat|lacta|garoto|ferrero|trufa|snickers|barra ao leite/],
  ['Sorvete', 'sorvetes', 'Doces', 'gosto', /sorvet|picole|acai/],
  ['Biscoito', 'biscoitos', 'Doces', 'gosto', /bisc|bolach|wafer|cookie|recheado|\bcream crac/],
  ['Bala e chiclete', 'balas e chicletes', 'Doces', 'gosto', /\bbala\b|\bbalas\b|chicl|pirulit|pacoc|halls|trident/],
  ['Bolo', 'bolos', 'Doces', 'gosto', /\bbolo\b|panetone|chocotone|sobremesa|pudim|gelatina|doce de|goiabada/],
  ['Salgadinho', 'salgadinhos', 'Petiscos', 'gosto', /salgad|chips|batata palha|doritos|cheetos|ruffles|pipoca|amendoim|elma/],
  ['Refrigerante', 'refrigerantes', 'Bebidas', 'gosto', /refri|\brefr\b|coca ?cola|\bcoca\b|guarana|fanta|sprite|pepsi|\btubaina/],
  ['Cerveja', 'cervejas', 'Bebidas', 'gosto', /cerv|\bbrahma|skol|heineken|antarctica|itaipava|\bcrystal\b/],
  ['Vinho e destilado', 'vinhos e destilados', 'Bebidas', 'gosto', /vinho|vodka|whisk|cachac|\bgin\b|licor/],
  ['Energético', 'energéticos', 'Bebidas', 'gosto', /energet|red ?bull|monster/],
  ['Suco', 'sucos', 'Bebidas', 'gosto', /\bsuco|\bnectar|del ?valle|\btang\b|refresco/],
  ['Água', 'águas', 'Bebidas', 'basico', /\bagua (min|sem|com|s\/|c\/)|agua mineral/],
  ['Água sanitária', 'águas sanitárias', 'Limpeza', 'basico', /agua sanit|\bcandida\b|\bqboa/],
  ['Pizza e congelado', 'pizzas e congelados', 'Petiscos', 'gosto', /pizza|lasanha|hamburg|nugget|empanad|congelad|\bhot pocket/],
  ['Arroz', 'arroz', 'Base da comida', 'basico', /\barroz|\barr\b/],
  ['Feijão', 'feijões', 'Base da comida', 'basico', /feij/],
  ['Macarrão', 'macarrões', 'Base da comida', 'basico', /macar|espag|\bmassa\b|miojo|\bnissin|lamen|parafuso|penne/],
  ['Farinha', 'farinhas', 'Base da comida', 'basico', /farinh|\bfar\b|fuba|tapioca|polvilho|amido|maizena|aveia|cuscuz|flocao/],
  ['Açúcar', 'açúcares', 'Base da comida', 'basico', /acucar|\bacuc/],
  ['Sal', 'sal', 'Base da comida', 'basico', /\bsal\b(?!.*(mic|torr))/],
  ['Óleo e azeite', 'óleos e azeites', 'Base da comida', 'basico', /\boleo\b|azeite|vinagre/],
  ['Molho e tempero', 'molhos e temperos', 'Base da comida', 'basico', /molho|\bext(rato)? (de )?tom|tempero|catchup|ketchup|maion|mostarda|caldo|oregano|colorau|\bpimenta do/],
  ['Café', 'cafés', 'Base da comida', 'basico', /\bcafe\b|cappuc|filtro de papel/],
  ['Ovos', 'ovos', 'Carnes e ovos', 'basico', /\bovos?\b/],
  ['Frango', 'frangos', 'Carnes e ovos', 'basico', /frang|coxa|sobrecoxa|\bpeito\b|\basa\b/],
  ['Linguiça e salsicha', 'linguiças e salsichas', 'Carnes e ovos', 'basico', /lingui|salsic|calabres/],
  ['Peixe', 'peixes', 'Carnes e ovos', 'basico', /peixe|tilap|sardin|atum|merluz|camarao|bacalh/],
  ['Carne', 'carnes', 'Carnes e ovos', 'basico', /carne|patinho|acem|alcatra|picanh|costel|\bbov|suin|bisteca|musculo|contra ?file|coxao|moida|maminha|lombo|bacon/],
  ['Frios', 'frios', 'Laticínios', 'basico', /presunt|mussar|mucar|queijo|\bqjo|mortad|salame|peito de peru|requeij|\breq\b/],
  ['Iogurte', 'iogurtes', 'Laticínios', 'basico', /iog|danone|activia|yakult|petit|bebida lact/],
  ['Manteiga e margarina', 'manteigas e margarinas', 'Laticínios', 'basico', /manteig|margar|\bqualy/],
  ['Leite', 'leites', 'Laticínios', 'basico', /\bleite\b|\blte\b/],
  ['Pão', 'pães', 'Padaria', 'basico', /\bpao\b|\bpaes\b|bisnag|torrada|pao de/],
  ['Banana', 'bananas', 'Hortifrúti', 'basico', /banana/],
  ['Fruta', 'frutas', 'Hortifrúti', 'basico', /\bmaca\b|laranj|mamao|melanc|melao|\buva|abacax|manga\b|limao|morango|\bpera\b|tangerin|abacate|kiwi|maracuj/],
  ['Verdura e legume', 'verduras e legumes', 'Hortifrúti', 'basico', /batata|cebola|\balho|tomate|cenour|alfac|couve|repolho|beterr|abobr|abobora|chuchu|pepino|pimentao|mandioca|brocol|cheiro ?verde|coentro|milho|ervilha|berinjela|inhame|quiabo/],
  ['Papel higiênico', 'papéis higiênicos', 'Higiene', 'basico', /papel hig|\bpap hig|\bp hig/],
  ['Papel toalha', 'papéis toalha', 'Limpeza', 'basico', /papel toa|toalha de papel|guardanap/],
  ['Fralda', 'fraldas', 'Crianças', 'basico', /frald|lenco umed|pampers|huggies/],
  ['Sabão e detergente', 'sabões e detergentes', 'Limpeza', 'basico', /sabao|\bsab\b (po|liq)|deterg|\bdet\b|amaciant|\bomo\b|desinf|limpador|alvej|esponja|multiuso|veja\b|saco (de )?lixo|inseticida|alcool|palha de aco|bombril|vassoura|\brodo\b/],
  ['Higiene', 'itens de higiene', 'Higiene', 'basico', /sabonet|shamp|\bsh\b|condicion|creme dent|\bcr dent|pasta de dente|colgate|escova|desod|absorv|barbea|algodao|cotonete|fio dental|\bhidrat/],
  ['Ração', 'rações', 'Bichos', 'basico', /racao|\bpet\b|areia (hig|gato)|petisco (cao|gato)/]
];
function limparNomeItem(nome) {
  return semAcentoMin(nome).replace(/^\d{1,3}\s+(?=\d{6,})/, '').replace(/^\d{6,14}\s+/, '').replace(/[^a-z0-9%/ ]+/g, ' ').replace(/\s+/g, ' ').trim();
}
/** A chave da escolha da pessoa: o nome sem peso nem medida ("choc lacta 90g" e "choc lacta 165g" são o mesmo gosto). */
function chaveDoItem(nome) { return limparNomeItem(nome).replace(/\b\d+[.,]?\d*\s?(kg|g|gr|ml|l|lt|un|und|m|cm|x\d+)?\b/g, '').replace(/\s+/g, ' ').trim(); }
function classificarItem(nome) {
  const t = limparNomeItem(nome), achou = TIPOS_ITEM.find(function (x) { return x[4].test(t); });
  const minha = (S.config.notaEscolhas || {})[chaveDoItem(nome)] || (achou && (S.config.notaEscolhas || {})['tipo:' + achou[0]]);
  return { tipo: achou ? achou[0] : '', grupo: achou ? achou[2] : 'Outros', papel: minha || (achou ? achou[3] : 'basico'), sei: !!achou || !!minha };
}
function tipoPorNome(t) { return TIPOS_ITEM.find(function (x) { return x[0] === t; }); }

/* ── ler o texto da notinha (colado, digitado ou devolvido pela leitura da foto) ── */
function centavosDoTexto(s) {
  s = String(s || '').replace(/[^\d.,]/g, ''); if (!s) return 0;
  const v = s.lastIndexOf(','), p = s.lastIndexOf('.'), dec = Math.max(v, p);
  if (dec < 0 || s.length - dec - 1 !== 2) return Math.round(Number(s.replace(/[.,]/g, '')) * 100) || 0;
  return Number(s.slice(0, dec).replace(/[.,]/g, '') + s.slice(dec + 1)) || 0;
}
function lerTextoDaNota(texto) {
  const r = { loja: '', data: '', total: 0, desconto: 0, itens: [], fora: [], secos: [] };
  // 28/12: "Carne 30" pode ser R$ 30, e "Supermercado 2000", "Caixa 12" e "Arroz tipo 1" não são preço. Adivinhar erra dinheiro: número sem
  // centavos não entra na conta, vai para r.secos, e a tela pede os centavos. Em cupom de verdade (CNPJ, código de barras) nem avisa.
  const aMao = !/cnpj|cpf|danfe|cupom|extrato (n|\d)|consumidor|\d{7,}/.test(semAcentoMin(texto)), SECO = /[a-zà-ú].*(?:\s|\d[x×*])(?:r\$\s*)?\d{1,4}(?:[.,]\d)?\s*(?:reais)?$/i;
  const LUGAR = /^(r\.|al\.|av\.|rod\.|(rua|av|avenida|alameda|travessa|rodovia|estrada|praca|bairro|cep|tel|telefone|fone|zap|whatsapp|loja|filial|volumes|pontos|pedido|data|dia|hora)\b|(nota|caixa)\s*:?\s*\d)/;
  const linhas = String(texto || '').split(/\r?\n/).map(function (l) { return l.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
  const DIN = '(\\d{1,3}(?:\\.\\d{3})+,\\d{2}|\\d+[.,]\\d{2})';
  const QTD = new RegExp('(\\d+(?:[.,]\\d{1,3})?)\\s*(un|und|unid|kg|pct|pc|cx|lt|bd|fr|gf|dz|l|g)?\\s*[x×*]\\s*(?:r\\$\\s*)?' + DIN + '(?:.*?' + DIN + ')?', 'i');
  const FIM = new RegExp('(?:r\\$\\s*)?' + DIN + '\\s*[a-z*]{0,2}\\s*$', 'i');
  // 28/12: cupom numera os itens (1, 2, 3... ou 01, 02). Esse número é a ordem, não a quantidade.
  const ordem = linhas.filter(function (l) { return FIM.test(l); }).map(function (l) { const x = /^(\d{1,3})\s+[a-zà-ú]/i.exec(l); return x ? Number(x[1]) : 0; }).filter(Boolean);
  const numerado = ordem.length > 2 && ordem.every(function (x, k) { return x === ordem[0] + k; });
  let pendente = '', deCima = '';
  linhas.forEach(function (l, i) {
    const b = semAcentoMin(l);
    if (!r.data) { const d = /(\d{2})[\/.-](\d{2})[\/.-](\d{4}|\d{2})\b/.exec(l); if (d && Number(d[2]) <= 12) { const a = d[3].length === 2 ? '20' + d[3] : d[3], q = a + '-' + d[2] + '-' + d[1]; if (q <= hoje() && iso(dataDe(q)) === q) r.data = q; } }
    if (/cnpj|cpf|consumidor|danfe|chave de acesso|protocolo|\btroco\b|cartao|\bpix\b|dinheiro|tribut|forma (de )?pag|qtd\.? ?(total|de) ?(de )?itens|www\.|http|documento auxiliar|codigo descricao|\bcaixa:|operador/.test(b)) return;
    if (/desconto/.test(b)) { const d = FIM.exec(l); if (d) r.desconto += centavosDoTexto(d[1]); else if (aMao && SECO.test(l)) r.secos.push(l); return; }
    if (/sub ?total/.test(b)) return;
    // 28/12: como pagou não é o que comprou. "Total pago" só vale como total quando é o total menos o desconto. "Crédito celular" é compra.
    if (/^[^a-z]*(valor |total )?(pago|recebido)\b/.test(b)) { const t = FIM.exec(l), v = t ? centavosDoTexto(t[1]) : 0; if (v && r.desconto && v === r.total - r.desconto) r.total = v; return; }
    if (/economiz|^[^a-z]*(visa |master\w* |elo |hiper\w* |amex )?(credito|debito|voucher|vale (alimentacao|refeicao))\b(?!.*\b(celular|recarga|tim|vivo|claro|oi)\b)/.test(b)) return;
    // 28/12: "Qtde.:2 Vl. Unit. ... Vl. Total" é item, não o total da nota; e "COLGATE TOTAL 12" é produto.
    if (/^vl\.? ?total/.test(b)) return;
    if (/^[^a-z]*(valor )?(total|a pagar)\b/.test(b) && !QTD.test(l)) { const t = FIM.exec(l); if (t) r.total = centavosDoTexto(t[1]); return; }
    let m = QTD.exec(l) || /qtde?\.?:?\s*(\d+(?:[.,]\d{1,3})?)\s*(?:un:?\s*)?(un|kg|pct|pc|cx|lt|l|g)?.*?unit\.?:?\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+[.,]\d{2}).*?(\d{1,3}(?:\.\d{3})+,\d{2}|\d+[.,]\d{2})?\s*$/i.exec(l);
    if (m) {
      const nome = (l.slice(0, m.index).replace(/\(?c[oó]d(igo)?:?\s*\d*\)?/i, '').replace(/^\d{1,3}\s+(?=\S)/, '').trim() || pendente).trim(), q = Number(String(m[1]).replace(',', '.')) || 1, un = centavosDoTexto(m[3]);
      const c = m[4] ? centavosDoTexto(m[4]) : Math.round(q * un);
      if (pendente && nome === pendente) ['fora', 'secos'].forEach(function (k) { r[k] = r[k].filter(function (x) { return x !== deCima; }); });
      if (/[a-z]{2}/i.test(nome) && c) r.itens.push({ nome: nome.replace(/^\d{6,14}\s+/, ''), qtd: q, un: (m[2] || 'un').toLowerCase().replace(/^und?$|^unid$/, 'un'), centavos: c });
      pendente = ''; return;
    }
    m = FIM.exec(l);
    if (m && /[a-z]{2}/.test(semAcentoMin(l.slice(0, m.index)))) {
      let nome = l.slice(0, m.index).replace(/r\$\s*$/i, '').trim(), q = 1;
      const f = /^(\d{1,2})\s*x?\s+(?=[a-zà-ú])/i.exec(nome), g = /\s(\d{1,2})$/.exec(nome);
      if (f) { q = numerado || f[1][0] === '0' ? 1 : Number(f[1]); nome = nome.slice(f[0].length); } else if (g) { q = Number(g[1]); nome = nome.slice(0, g.index); }
      r.itens.push({ nome: nome, qtd: q || 1, un: 'un', centavos: centavosDoTexto(m[1]) }); pendente = ''; return;
    }
    if (/[a-z]{3}/i.test(l)) { const seco = aMao && !LUGAR.test(b) && SECO.test(l) && !/\s20\d\d$/.test(l); if (seco) r.secos.push(l); else if (!r.loja && i < 3 && !/^\d/.test(l) && !LUGAR.test(b)) r.loja = l; else if (aMao && !LUGAR.test(b)) r.fora.push(l); deCima = l; pendente = l.replace(/\(?c[oó]d(igo)?:?\s*\d*\)?/i, '').trim(); }
  });
  return r;
}

/* ── o que os itens dizem do mês ── */
function notasValidas() {
  const vivos = {}; lancamentosVistos().forEach(function (l) { vivos[l.id] = l; });
  return (Array.isArray(S.config.notas) ? S.config.notas : []).filter(function (x) { return vivos[x.lanc]; }).map(function (x) { return Object.assign({}, x, { data: vivos[x.lanc].data }); });
}
function itensEntre(de, ate) {
  const r = { notas: 0, total: 0, basico: 0, gosto: 0, tipos: [] }, g = {};
  notasValidas().forEach(function (x) {
    if (x.data < de || x.data > ate) return;
    r.notas++;
    x.itens.forEach(function (i) {
      const t = tipoPorNome(i.tipo), k = (i.tipo || chaveDoItem(i.nome)) + '|' + i.papel;
      const y = g[k] || (g[k] = { nome: i.tipo || nomeBonito(i.nome), plural: t ? t[1] : '', papel: i.papel, qtd: 0, kg: 0, centavos: 0 });
      if (i.un === 'kg') y.kg += i.qtd; else y.qtd += i.qtd;
      y.centavos += i.centavos; r.total += i.centavos; r[i.papel] += i.centavos;
    });
  });
  r.tipos = Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return b.centavos - a.centavos; });
  return r;
}
/** "001 7891234567890 ARROZ TP1" vira "ARROZ TP1": número de ordem e código de barras não são nome. */
function semCodigo(s) { return String(s || '').replace(/^\s*(\d{1,3}\s+)?\d{5,14}\s+/, '').replace(/^\d{1,3}\s+(?=[^\d\s])/, '').trim(); }
function lojaBonita(s) { return String(s || '').replace(/\b(ltda|eireli|epp|me|s\/?a|cia)\b\.?/gi, '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/(^|\s)(?!d[aeo]s?\s|e\s)\S/g, function (x) { return x.toUpperCase(); }).slice(0, 40); }
function nomeBonito(n) { const t = String(n || '').trim().toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); }
/** "2 chocolates", "1,2 kg de banana", "1 arroz". */
function quantosDe(y) {
  const n = y.nome.toLowerCase();
  if (y.kg) return y.kg.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' kg' + (y.qtd ? ' e ' + y.qtd.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' un.' : '') + ' de ' + n;
  return y.qtd.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' ' + (y.qtd > 1 && y.plural ? y.plural : n);
}
/** A frase dele: "Em dezembro, 2 chocolates: R$ 31,80". O gosto que mais pesou no mês. */
function fraseDosItens(de, ate) {
  const y = itensEntre(de, ate).tipos.filter(function (t) { return t.papel === 'gosto'; })[0];
  return y ? '<span><i class="m5-l g"></i>Nas notinhas: ' + esc(quantosDe(y)) + ', <b>' + dinheiro(y.centavos) + '</b></span><a href="#/painel" data-acao="nt-ver">ver os itens</a>' : '';
}
function cartaoMercado(P) {
  const m = itensEntre(P.de, P.ate), b = '<button type="button" class="btn contorno m5-foto2" data-acao="nt-abrir">' + rotuloNotinha() + '</button>';
  const cab = function (dir) { return '<div class="pd-cab"><h2>Mercado, item por item</h2>' + dir + '</div>'; };
  if (!m.notas) return '<button type="button" class="bloco m5-linha" id="m5-merc" data-acao="nt-abrir">' + icone('mercado') + '<span><b>Notinha do mercado</b><small>Veja o que foi básico e o que foi gosto</small></span>' + icone('avancar') + '</button>';
  const col = function (papel, tit) {
    const l = m.tipos.filter(function (t) { return t.papel === papel; }), max = m.tipos[0].centavos;
    return '<div class="m5-mc ' + papel + '"><p class="m5-mt"><span><i class="m5-l ' + (papel === 'gosto' ? 'g' : 'c') + '"></i>' + tit + '</span><b>' + dinheiro(m[papel]) + '</b></p>' +
      (l.length ? l.slice(0, 6).map(function (t) { return '<p class="m5-mi"><span>' + esc(quantosDe(t)) + '</span><b>' + dinheiro(t.centavos) + '</b><i style="width:' + Math.max(1, t.centavos * 100 / max).toFixed(1) + '%"></i></p>'; }).join('') +
        (l.length > 6 ? '<p class="pd-sub">e mais ' + (l.length - 6) + '</p>' : '') : '<p class="pd-sub">Nada marcado assim.</p>') + '</div>';
  };
  return '<section class="bloco m5-merc" id="m5-merc" aria-label="Mercado, item por item">' + cab('<small>' + m.notas + (m.notas === 1 ? ' notinha' : ' notinhas') + ' · ' + dinheiro(m.total) + '</small>') +
    '<div class="m5-mcs">' + col('gosto', 'Gosto') + col('basico', 'Básico') + '</div>' + b + '</section>';
}

/* ── a folha ── */
let nt = null;
function abrirNotinha() {
  nt = null;
  abrirForm('Notinha do mercado',
    '<div class="nt">' + (!LER_FOTO ? '' : '<label class="btn primario nt-foto">' + icone('camera') + 'Tirar foto ou escolher<input type="file" id="nt-arquivo" accept="image/*"></label>' +
    '<p class="frase" id="nt-aviso" role="status">A foto vai para a leitura e não fica guardada. Se tiver CPF na nota, dobre essa parte.</p>') +
    '<label class="campo"><span class="rotulo">' + (LER_FOTO ? 'Ou cole' : 'Cole') + ' o texto da notinha, ou escreva os itens</span>' +
    '<textarea id="nt-texto" rows="7" placeholder="Arroz 5kg 27,90&#10;2 chocolate 31,80&#10;Detergente 2,49" autocomplete="off"></textarea></label><p class="frase nt-seco" id="nt-seco" role="status" hidden></p>' +
    '<p class="frase">No iPhone: abra a foto, segure o dedo em cima do texto, toque em Copiar e cole aqui.</p></div>',
    function () {
      const texto = document.getElementById('nt-texto').value, r = lerTextoDaNota(texto), av = document.getElementById('nt-seco');
      // 28/12: avisa uma vez, com o texto ainda na tela. Tocar de novo sem mudar nada segue assim mesmo.
      if (r.secos.length && av.dataset.visto !== texto) {
        av.dataset.visto = texto; av.hidden = false;
        av.textContent = 'Sem centavos, não entra na conta: ' + r.secos.slice(0, 3).map(function (x) { return x.slice(0, 30); }).join(', ') + (r.secos.length > 3 ? ' e mais ' + (r.secos.length - 3) : '') + '. Se for preço, escreva 30,00. Se não for, toque de novo em Ver os itens.';
        av.scrollIntoView({ block: 'nearest' }); return;
      }
      if (!r.itens.length) return oferecerDesfazer('Não achei itens com preço. Um por linha: nome e valor, como 30,00.', null);
      conferirNotinha(r);
    }, 'Ver os itens');
  if (LER_FOTO) document.getElementById('nt-arquivo').addEventListener('change', function () { if (this.files && this.files[0]) lerFotoDaNota(this.files[0]); });
}
async function lerFotoDaNota(arquivo) {
  const av = document.getElementById('nt-aviso'), diz = function (t) { if (av && av.isConnected) av.textContent = t; };
  if (!window.veroLerNotinha) return diz('Para ler a foto, entre na sua conta. Sem ela, cole o texto ou escreva os itens aqui embaixo.');
  diz('Lendo a notinha…');
  try {
    const img = await createImageBitmap(arquivo), k = Math.min(1, 1800 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const r = await window.veroLerNotinha(c.toDataURL('image/jpeg', 0.82).split(',')[1]);
    if (!av.isConnected) return;   // a pessoa fechou a folha enquanto lia
    if (r && Array.isArray(r.itens) && r.itens.length) return conferirNotinha(r);
    diz({ cota: 'O limite de leituras de hoje acabou. Cole o texto ou escreva os itens aqui embaixo.', ilegivel: 'Não consegui ler esta foto. Tente com mais luz e a nota esticada, ou cole o texto aqui embaixo.' }[r && r.erro] || 'A leitura da foto ainda não está ligada. Cole o texto ou escreva os itens aqui embaixo.');
  } catch (e) { diz('Não consegui abrir esta foto. Cole o texto ou escreva os itens aqui embaixo.'); }
}
function conferirNotinha(r) {
  const limpos = r.itens.slice(0, 200).map(function (i) {
    const q = Number(i.qtd), c = Math.round(Number(i.centavos)), nome = semCodigo(i.nome).slice(0, 80), k = classificarItem(nome);
    return { nome: nome, qtd: q > 0 && q < 1000 ? q : 1, un: i.un === 'kg' ? 'kg' : 'un', centavos: c, tipo: k.tipo, grupo: k.grupo, papel: k.papel, sei: k.sei };
  }).filter(function (i) { return i.nome && i.centavos > 0 && i.centavos < 10000000; });
  if (!limpos.length) return oferecerDesfazer('Não achei itens com preço. Um por linha: nome e valor.', null);
  const soma = limpos.reduce(function (a, i) { return a + i.centavos; }, 0), desc = Math.min(soma, Math.max(0, Math.round(Number(r.desconto)) || 0));
  nt = { loja: lojaBonita(r.loja), data: /^\d{4}-\d{2}-\d{2}$/.test(r.data || '') && iso(dataDe(r.data)) === r.data && r.data <= hoje() ? r.data : hoje(), fora: (r.secos || []).concat(Array.isArray(r.fora) ? r.fora : []).slice(0, 3), itens: limpos, desconto: desc, impresso: Math.max(0, Math.round(Number(r.total)) || 0), tocou: {} };
  abrirForm('Confira a notinha', '<div class="nt" id="nt-corpo"></div>', guardarNotinha, 'Guardar');
  pintarNotinha();
}
function totalDaNota() { return nt.impresso || nt.itens.reduce(function (a, i) { return a + i.centavos; }, 0) - nt.desconto; }
/** O mesmo mercado já lançado à mão (mesmo dia e valor, sem notinha): os itens se juntam a ele, sem contar duas vezes. */
function lancamentoDaNota() {
  const t = totalDaNota(), com = {}; (S.config.notas || []).forEach(function (x) { com[x.lanc] = 1; });
  // 28/12: a farmácia de R$ 50 do mesmo dia não é o mercado de R$ 50 (os itens entravam nela e o mercado sumia).
  const loja = sinNorm(nt.loja).trim(), serve = function (l) {
    const nota = sinNorm(l.nota).trim();
    return ['Mercado', 'Alimentação', 'Outros', 'Sem categoria'].indexOf(categoriaDaLinha(l)) >= 0 || /mercad|compra|feira/.test(nota) || (!!loja && !!nota && (loja.includes(nota) || nota.includes(loja)));
  };
  return S.lancamentos.find(function (l) { return l.tipo === 'saida' && l.data === nt.data && l.centavos === t && !l.conta && !l.emprestimo && !com[l.id] && daVista(l) && serve(l); });
}
function pintarNotinha() {
  const cx = document.getElementById('nt-corpo'); if (!cx || !nt) return;
  const s = { basico: 0, gosto: 0 }; nt.itens.forEach(function (i) { s[i.papel] += i.centavos; });
  const soma = s.basico + s.gosto, t = totalDaNota(), dif = nt.impresso ? nt.impresso - (soma - nt.desconto) : 0, ja = lancamentoDaNota();
  cx.innerHTML = '<p class="nt-loja"><b>' + esc(nt.loja || 'Mercado') + '</b><span>' + esc(rotuloDoDia(nt.data)) + ' · ' + nt.itens.length + (nt.itens.length === 1 ? ' item' : ' itens') + '</span></p>' +
    '<div class="nt-dois"><div><span><i class="m5-l c"></i>Básico</span><b>' + dinheiro(s.basico) + '</b></div><div><span><i class="m5-l g"></i>Gosto</span><b>' + dinheiro(s.gosto) + '</b></div></div>' +
    '<div class="nt-barra" aria-hidden="true"><i style="width:' + (soma ? s.basico * 100 / soma : 0).toFixed(1) + '%"></i><i class="g" style="width:' + (soma ? s.gosto * 100 / soma : 0).toFixed(1) + '%"></i></div>' +
    '<p class="frase nt-bate">' + (nt.desconto ? 'Desconto de ' + dinheiro(nt.desconto) + '. ' : '') + (!nt.impresso ? 'Sem o total impresso para conferir: vale a soma dos itens.' : Math.abs(dif) <= 2 ? 'A soma bate com o total da nota.' : 'A nota diz ' + dinheiro(nt.impresso) + ': ' + (dif > 0 ? 'faltam ' : 'sobram ') + dinheiro(Math.abs(dif)) + ' nos itens. Vale o total da nota.') +
      (ja ? ' Você já lançou este mercado: os itens entram nele.' : '') + (nt.fora && nt.fora.length ? ' Sem preço, ficou de fora: ' + esc(nt.fora.join(', ').slice(0, 90)) + '.' : '') + '</p>' +
    '<div class="nt-lista">' + nt.itens.map(function (i, k) {
      const bt = function (p, r) { return '<button type="button" data-acao="nt-papel" data-ref="' + k + '|' + p + '" aria-pressed="' + (i.papel === p) + '">' + r + '</button>'; };
      return '<div class="nt-i"><span class="nt-n"><b>' + esc(i.tipo || nomeBonito(i.nome)) + '</b><small>' + (i.qtd !== 1 || i.un === 'kg' ? i.qtd.toLocaleString('pt-BR') + ' ' + i.un + ' · ' : '') + esc(i.tipo ? i.nome.toLowerCase() : 'não conheço, confira') + '</small></span><b class="nt-v">' + dinheiro(i.centavos) + '</b>' +
        '<span class="nt-seg" role="group" aria-label="' + esc(i.nome) + '">' + bt('basico', 'Básico') + bt('gosto', 'Gosto') + '</span></div>';
    }).join('') + '</div>' + avisoAparelho('os itens da notinha ficam neste aparelho; o valor do mercado vai para a casa');
  document.getElementById('form-ok').textContent = 'Guardar ' + dinheiro(t);
}
function mudarPapel(ref) {
  const p = String(ref).split('|'), i = nt && nt.itens[Number(p[0])]; if (!i) return;
  const era = i.papel; if (era === p[1]) return;
  // a mesma coisa, duas vezes na nota, muda junto
  const k = chaveDoItem(i.nome); nt.itens.forEach(function (x) { if (chaveDoItem(x.nome) === k) x.papel = p[1]; });
  nt.tocou[k] = p[1]; pintarNotinha();
}
function guardarNotinha() {
  if (!nt || !nt.itens.length) return;
  const t = totalDaNota(); if (!(t > 0)) return;
  const antes = JSON.stringify({ n: S.config.notas || [], e: S.config.notaEscolhas || {} }), gosto = nt.itens.reduce(function (a, i) { return a + (i.papel === 'gosto' ? i.centavos : 0); }, 0), soma = nt.itens.reduce(function (a, i) { return a + i.centavos; }, 0);
  const ja = lancamentoDaNota(); let l = ja;
  if (!ja) {
    l = { id: id(), tipo: 'saida', centavos: t, data: nt.data, nota: nt.loja || 'Mercado', categoria: 'Mercado', natureza: gosto * 2 > soma ? 'emocao' : 'necessario', ocasiao: '', conta: null, emprestimo: null, em: Date.now(), vaga: minhaVaga() };
    S.lancamentos.push(l); lancouAgora = l.id;
  }
  S.config.notas = (S.config.notas || []).concat({ id: id(), lanc: l.id, loja: nt.loja, total: t, itens: nt.itens.map(function (i) { return { nome: i.nome, qtd: i.qtd, un: i.un, centavos: i.centavos, tipo: i.tipo, papel: i.papel }; }) });
  S.config.notaEscolhas = Object.assign({}, S.config.notaEscolhas, nt.tocou);
  nt = null; guardar(); fecharFolhas(); desenhar();
  oferecerDesfazer(ja ? 'Itens guardados no mercado de ' + dinheiro(t) : 'Mercado de ' + dinheiro(t) + ' guardado', function () {
    const a = JSON.parse(antes); S.config.notas = a.n; S.config.notaEscolhas = a.e;
    if (!ja) S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== l.id; });
    guardar(); desenhar();
  });
}

/* ── v103 · O PAINEL COMPLETO (20/12 17h04, escolha dele entre três: "2") ─────────────────────────────────────────
   O desenho aprovado: casa/_referencias/aprovadas/2026-12-20-painel-2. Cinco blocos numa tela do PC: o livre com a linha
   do mês; quanto pode gastar por dia; as contas que vêm; para onde foi; quanto sobrou mês a mês. Embaixo continua o que
   o Painel já tinha (entrou e saiu, todas as categorias, o que ainda vem, tudo linha a linha).
   ⭐ UMA FONTE: o livre, o limite e o que falta pagar saem de calc(); o resto, das funções de sempre. A única conta nova
   é previsaoDoPeriodo, e só ela diz como o mês fecha: a frase, a linha tracejada e a barra do mês leem daqui. */
const PD_DIAS_MIN = 7;   // com menos de uma semana de registro, ritmo é chute: não se promete nada
/** Gasto do dia a dia (a regra do gastoDeHoje: sem conta fixa e sem empréstimo), por data. */
function gastoLivrePorDia(de, ate) {
  const por = {};
  lancamentosVistos().forEach(function (l) {
    if (l.tipo !== 'saida' || l.data < de || l.data > ate || l.conta || l.emprestimo || emprestimoDeOrigem(l)) return;
    por[l.data] = (por[l.data] || 0) + l.centavos;
  });
  return por;
}
function somaDe(o) { return Object.keys(o).reduce(function (a, k) { return a + o[k]; }, 0); }
/** Como o período fecha. `pior` = só com o que já entrou; `fecha` = contando o que costuma entrar (quem recebe por dia)
    ou o que está marcado para entrar. É estimativa: nunca entra no livre nem no limite do dia. */
function previsaoDoPeriodo(n) {
  const h = hoje(), fim = n.ciclo.ate, resto = Math.max(0, diasEntre(h, fim));
  const trinta = somaDias(h, -29), prim = primeiroDia(), ini = prim > trinta ? prim : trinta, dias = diasEntre(ini, h) + 1;
  const p = { resto: resto, tem: resto > 0 && dias >= PD_DIAS_MIN, ritmo: 0, entraDia: 0, marcadas: [], modo: '', dias: dias, fecha: n.livre, pior: n.livre };
  if (!p.tem) return p;
  p.ritmo = somaDe(gastoLivrePorDia(ini, h)) / dias;
  const porDia = recebe() === 'dia' || (!recebe() && padraoRendaDiaria().tem);
  const entrou = lancamentosVistos().reduce(function (a, l) {
    return l.tipo === 'entrada' && l.data >= ini && l.data <= h && !l.emprestimo && !emprestimoDeOrigem(l) ? a + l.centavos : a;
  }, 0);
  const marcadas = aReceberProgramado().filter(function (x) { return x.data >= h && x.data <= fim; });
  const somaMarcadas = marcadas.reduce(function (a, x) { return a + x.centavos; }, 0), media = porDia ? entrou / dias : 0;
  let entra = 0;
  if (media * resto > somaMarcadas) { p.modo = 'dia'; p.entraDia = media; entra = media * resto; }   // nunca os dois: o marcado já está na média
  else if (somaMarcadas) { p.modo = 'marcado'; p.marcadas = marcadas; entra = somaMarcadas; }
  p.pior = Math.round(n.livre - p.ritmo * resto);
  p.fecha = Math.round(n.livre - p.ritmo * resto + entra * (100 - reservaPct()) / 100);
  return p;
}
/** "uns R$ 270": estimativa não tem centavo. */
function unsReais(c) { const a = Math.abs(c); return a < 10000 ? Math.round(a / 100) * 100 : Math.round(a / 1000) * 1000; }
function semCentavos(c) { return S.config.oculto ? 'R$ ••••' : (c < 0 ? '−' : '') + 'R$ ' + Math.round(Math.abs(c) / 100).toLocaleString('pt-BR'); }
function nomeDoPeriodoCurto(n) { return cicloLigado() ? oPeriodo() : nomeDoMes(n.mes); }
function frasePrevisao(n, p) {
  const q = nomeDoPeriodoCurto(n), b = function (c) { return '<b class="sem-quebra">' + semCentavos(c) + '</b>'; };
  if (!p.resto) return 'Hoje fecha ' + q + '.';
  if (!p.tem) return 'Com uma semana de registros, aparece aqui como ' + q + ' fecha.';
  const abre = p.modo === 'dia' ? 'No ritmo em que entra e sai' : p.modo === 'marcado' ? 'Com o que está marcado para entrar' : p.dias >= 30 ? 'No seu ritmo dos últimos 30 dias' : 'No seu ritmo';   // v107: a média ao lado é de 14 dias; sem dizer, os dois números pareciam brigar
  const v = unsReais(p.fecha), pior = unsReais(p.pior);
  if (!v) return abre + ', ' + q + ' fecha no zero a zero.';
  if (p.fecha > 0) return abre + ', ' + q + ' fecha com uns ' + b(v) + ' de sobra.' + (p.modo && p.pior < 0 && pior ? ' Sem entrar mais nada, faltam uns ' + b(pior) + '.' : '');
  return abre + ', ' + q + ' fecha com uns ' + b(v) + ' faltando.' + (!p.modo && n.limite > 0 ? ' Com ' + b(n.limite) + ' por dia, fecha certo.' : '');
}

/* ── a linha do período: entrou − saiu, somado dia a dia; depois de hoje, a previsão com as contas no dia delas ── */
function serieDoPainel(P, doCalc, n, p) {
  const h = hoje(), ds = [], por = {}, v = [], contas = [];
  for (let d = P.de; d <= P.ate; d = diaSeguinte(d)) ds.push(d);
  lancamentosVistos().forEach(function (l) {
    if (l.data < P.de || l.data > P.ate) return;
    const x = por[l.data] || (por[l.data] = { e: 0, s: 0 });
    if (l.tipo === 'entrada') x.e += l.centavos; else x.s += l.centavos;
  });
  let e = 0, s = 0, iHoje = -1;
  ds.forEach(function (d, i) {
    if (d > h) return;
    if (por[d]) { e += por[d].e; s += por[d].s; }
    v[i] = e - s - (doCalc ? reservaSobre(e) : 0); iHoje = i;
  });
  const serie = { ds: ds, v: v, iHoje: iHoje, vem: doCalc && iHoje >= 0 && iHoje < ds.length - 1, contas: contas, por: por, entram: {} };
  if (!serie.vem) return serie;
  // o que sai depois de hoje, no dia em que sai; o vencido e o que vence hoje pesam amanhã
  const ult = ds.length - 1, tira = {}, poe = {}, i0 = iHoje + 1;
  const onde = function (d) { return Math.min(ult, Math.max(i0, ds.indexOf(d) < 0 ? (d > ds[ult] ? ult : i0) : ds.indexOf(d))); };
  const conta = function (d, nome, c) { const i = onde(d); tira[i] = (tira[i] || 0) + c; const g = contas.find(function (x) { return x.i === i; }); if (g) { g.n++; g.c += c; } else contas.push({ i: i, nome: nome, c: c, n: 1 }); };
  contasAtrasadas().forEach(function (x) { conta(x.venc, x.conta.nome, x.centavos); });
  contasDoCiclo().forEach(function (x) { conta(x.venc, x.c.nome, x.centavos); });
  abertos('peguei').forEach(function (x) { if (!x.prometida || x.prometida <= n.ciclo.ate) conta(x.prometida || ds[ult], x.pessoa, falta(x)); });
  p.marcadas.forEach(function (x) { const i = onde(x.data); poe[i] = (poe[i] || 0) + x.centavos; serie.entram[i] = (serie.entram[i] || []).concat(x); });
  const fica = (100 - reservaPct()) / 100;
  let a = v[iHoje];
  for (let i = i0; i <= ult; i++) { a += (p.entraDia + (poe[i] || 0)) * fica - p.ritmo - (tira[i] || 0); v[i] = a; }
  contas.sort(function (x, y) { return x.i - y.i; });
  return serie;
}
/** Quanto uma categoria passou do normal: a média dos 3 períodos anteriores, até este mesmo ponto, sem as contas
    fixas (o aluguel pago noutro dia não é "gastar a mais"). Precisa de pelo menos 2 períodos inteiros de registro. */
function acimaDoNormal(P) {
  if (['mes', 'ciclo', 'semana'].indexOf(pnPeriodo) < 0) return null;
  const h = hoje(), fim = P.ate > h ? h : P.ate, andou = diasEntre(P.de, fim), prim = primeiroDia();
  const soma = function (de, ate) {
    const r = {};
    lancamentosVistos().forEach(function (l) {
      if (l.tipo !== 'saida' || l.conta || l.emprestimo || emprestimoDeOrigem(l) || l.data < de || l.data > ate) return;
      const k = (categoriaDe(l) || 'Sem categoria').toLowerCase(); r[k] = (r[k] || 0) + l.centavos;
    });
    return r;
  };
  const antes = [];
  for (let k = 1; k <= 3; k++) {
    const A = periodoPainel(pnPeriodo, pnDesloca - k); if (A.de < prim) break;
    const ate = somaDias(A.de, andou); antes.push(soma(A.de, P.ate > h && ate < A.ate ? ate : A.ate));
  }
  if (antes.length < 2) return null;
  const agora = soma(P.de, fim); let maior = null;
  Object.keys(agora).forEach(function (k) {
    const normal = antes.reduce(function (a, x) { return a + (x[k] || 0); }, 0) / antes.length, mais = agora[k] - normal;
    if (normal > 0 && mais >= 2000 && mais >= normal * 0.25 && (!maior || mais > maior.mais)) maior = { nome: k, mais: Math.round(mais) };
  });
  return maior;
}

/* ── os três cartões de baixo ── */
function pdLinha(nome, sub, c, classe) {
  return '<div class="pd-lin"><span class="pd-nome"><b>' + esc(nome) + '</b>' + (sub ? ' <small' + (classe ? ' class="' + classe + '"' : '') + '>' + esc(sub) + '</small>' : '') + '</span><b class="pd-v">' + dinheiro(c) + '</b></div>';
}
function pdCartao(tit, dir, corpo, classe) {
  return '<section class="bloco pd-cx ' + classe + '" aria-label="' + esc(tit) + '"><div class="pd-cab"><h2>' + esc(tit) + '</h2>' + dir + '</div>' + corpo + '</section>';
}
function pdLista(linhas, resto) { return '<div class="pd-lista' + (resto ? ' tem-mais' : '') + '">' + linhas.join('') + (resto || '') + '</div>'; }
function pdContas(n) {
  const h = hoje(), x = [];
  contasAtrasadas().forEach(function (a) { x.push([a.conta.nome, a.venc.slice(0, 7) === h.slice(0, 7) ? 'venceu dia ' + diaDe(a.venc) : 'venceu ' + porExtensoData(a.venc), a.centavos, 'pd-venceu']); });
  contasDoCiclo().forEach(function (c) { x.push([c.c.nome, c.venc === h ? 'hoje' : c.venc < h ? 'venceu dia ' + diaDe(c.venc) : c.venc === dataMais(1) ? 'amanhã' : 'dia ' + diaDe(c.venc), c.centavos, c.venc < h ? 'pd-venceu' : '']); });
  abertos('peguei').forEach(function (e) { if (!e.prometida || e.prometida <= n.ciclo.ate) x.push(['Devolver a ' + e.pessoa, !e.prometida ? '' : e.prometida < h ? 'venceu ' + (e.prometida.slice(0, 7) === h.slice(0, 7) ? 'dia ' + diaDe(e.prometida) : porExtensoData(e.prometida)) : e.prometida === h ? 'hoje' : 'dia ' + diaDe(e.prometida), falta(e), e.prometida && e.prometida < h ? 'pd-venceu' : '']); });
  const total = n.contasFalta + n.euDevo;
  const corpo = x.length ? pdLista(x.slice(0, 3).map(function (l) { return pdLinha(l[0], l[1], l[2], l[3]); }), x.length > 3 ? '<a class="pd-mais" href="#/contas">e mais ' + (x.length - 3) + ' em Contas</a>' : '')
    : '<p class="pd-vazio">Nenhuma conta a pagar ' + ateOFimDoPeriodo() + '.</p>';
  return pdCartao('Contas que vêm', '<b class="pd-v">' + dinheiro(total) + '</b>', corpo, 'pd-contas');
}
function pdEntradas(P, entrou) {
  const g = {};
  lancamentosVistos().forEach(function (l) {
    if (l.tipo !== 'entrada' || l.data < P.de || l.data > P.ate) return;
    const c = categoriaDaLinha(l), k = c.toLowerCase(), x = g[k] || (g[k] = { nome: c, c: 0, n: 0 }); x.c += l.centavos; x.n++;
  });
  const l = Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return b.c - a.c; });
  return pdCartao('O que entrou', '<b class="pd-v">' + dinheiro(entrou) + '</b>', l.length ? pdLista(l.slice(0, 3).map(function (x) { return pdLinha(x.nome, x.n > 1 ? x.n + ' vezes' : '', x.c); }), l.length > 3 ? '<span class="pd-mais">e mais ' + (l.length - 3) + ', logo abaixo</span>' : '')
    : '<p class="pd-vazio">Nada entrou ' + esc(P.esse) + '.</p>', 'pd-contas');
}
function pdOnde(P, g) {
  const alto = acimaDoNormal(P), topo = g.lista.slice(0, 4), max = topo.length ? topo[0].centavos : 1;
  const corpo = topo.length ? '<div class="pd-cats">' + topo.map(function (c) {
    const on = !!pnCat && pnCat.toLowerCase() === c.nome.toLowerCase(), mais = alto && alto.nome === c.nome.toLowerCase() ? alto.mais : 0;
    return '<button type="button" class="pd-cat' + (on ? ' activo' : '') + (mais ? ' alto' : '') + '" data-acao="pn-cat" data-ref="' + esc(c.nome) + '" aria-pressed="' + on + '" aria-label="' + esc(c.nome) + ': ' + dinheiro(c.centavos) + '. Ver os lançamentos">' +
      '<span class="pd-nome"><b>' + esc(c.nome) + '</b>' + (mais ? ' <small>' + semCentavos(mais) + ' a mais que o normal</small>' : '') + '</span><b class="pd-v">' + dinheiro(c.centavos) + '</b>' +
      '<span class="pn-trilho pd-tri" aria-hidden="true"><span style="width:' + Math.max(1, c.centavos * 100 / max).toFixed(1) + '%"></span></span></button>';
  }).join('') + '</div>' : '<p class="pd-vazio">Quando lançar um gasto, ele aparece aqui, separado por categoria.</p>';
  return pdCartao('Para onde foi', '<b class="pd-v">' + dinheiro(g.total) + '</b>', corpo, 'pd-onde');
}
function pdMeses(P, doCalc, p) {
  const h = hoje(), mesHoje = mesDe(h), meses = mesesDoGrafico(P, pnPeriodo === 'ano' ? 12 : 6);
  if (meses.length < 2) return pdCartao('Quanto sobrou', '', '<p class="pd-vazio pv-graf-vazio">Quando houver mais de um mês de registros, cada mês aparece aqui, lado a lado.</p>', 'pd-meses');
  const dados = meses.map(function (m) { const r = resumoDoMes(m); return [m, r.entradas, r.saidas]; });
  const prev = doCalc && p.tem && !cicloLigado() && meses[meses.length - 1] === mesHoje ? p.fecha : null;
  const nota = prev !== null ? nomeDoMes(mesHoje) + ' é previsão' : meses[meses.length - 1] === mesHoje ? nomeDoMes(mesHoje) + ' até hoje' : '';
  const resumo = dados.map(function (x) { return nomeDoMesComAno(x[0]) + ': ' + dinheiro(x[1] - x[2]); }).join('; ');
  return pdCartao('Quanto sobrou', nota ? '<small>' + nota + '</small>' : '', '<div class="pv-graf pd-graf" id="pd-g3" role="img" aria-label="' + esc('Quanto sobrou, mês a mês. ' + resumo) + '" data-de="' + mesDe(P.de) + '" data-ate="' + mesDe(P.ate) + '"' +
    (prev !== null ? ' data-prev="' + prev + '"' : '') + ' data-meses=\'' + esc(JSON.stringify(dados)) + '\'><div class="pd-svg"></div><div class="pv-dica" role="status" aria-live="polite"></div></div>', 'pd-meses');
}
/** O cartão ao lado da linha. Com dinheiro livre, o limite do dia (o mesmo do Início). Sem ele, ou noutro período, a
    média do gasto do dia a dia: um "pode gastar R$ 0" não ajuda ninguém. */
function pdPorDia(P, doCalc, n) {
  const h = hoje(), comLimite = doCalc && n.limite > 0, ano = pnPeriodo === 'ano' && !doCalc;
  const fim = P.ate > h ? h : P.ate, de = doCalc ? dataMais(-13) : diasEntre(P.de, fim) > 30 && !ano ? somaDias(fim, -30) : P.de;
  const por = gastoLivrePorDia(de, fim), barras = [];
  if (ano) for (let m = mesDe(de); m <= mesDe(fim); m = mesSeguinte(m)) barras.push({ r: MESES_CURTOS[Number(m.slice(5, 7)) - 1], q: nomeDoMesComAno(m), v: 0, m: m });
  else for (let d = de; d <= fim; d = diaSeguinte(d)) barras.push({ r: d === h ? 'hoje' : String(diaDe(d)), q: dataDoExtrato(d), v: por[d] || 0, h: d === h ? 1 : 0 });
  if (ano) Object.keys(por).forEach(function (d) { barras.find(function (b) { return b.m === mesDe(d); }).v += por[d]; });
  const prim = primeiroDia(), conta = ano ? barras.filter(function (b) { return b.m >= mesDe(prim); }).length : Math.max(1, diasEntre(prim > de ? prim : de, fim) + 1);
  const media = Math.round(somaDe(por) / Math.max(1, conta)), quantos = diasEntre(de, fim) + 1;
  const tit = comLimite ? 'Pode gastar por dia' : ano ? 'Gasto por mês, em média' : 'Gasto por dia, em média';
  const sub = comLimite ? (n.gastoHoje ? 'Hoje já saíram ' + dinheiro(n.gastoHoje) : 'Hoje ainda não saiu nada') : 'Sem contar as contas fixas';
  const pe = comLimite ? 'A linha é ' + semCentavos(n.limite) + '. Últimos 14 dias' : ano ? 'Mês a mês' : doCalc ? 'Últimos 14 dias' : quantos === 1 ? 'Só um dia' : quantos + ' dias';
  const val = comLimite ? n.limite : media, inteiro = S.config.oculto ? '••••' : Math.round(val / 100).toLocaleString('pt-BR');
  return '<section class="bloco pd-dia" aria-label="' + tit + '"><span class="rotulo">' + tit + '</span><div class="numero-grande pd-num2" data-centavos="' + val + '"><span class="moeda">R$</span>' + inteiro + '</div><p class="pd-sub">' + sub + '</p>' +
    '<div class="pv-graf pd-graf" id="pd-g2" role="img" aria-label="' + tit + '" data-linha="' + (comLimite ? n.limite : 0) + '" data-barras=\'' + esc(JSON.stringify(barras)) + '\'><div class="pd-svg"></div><div class="pv-dica" role="status" aria-live="polite"></div></div><p class="pd-sub">' + pe + '</p></section>';
}

/* ── os desenhos, na medida real de cada cartão (nada de escalar a letra) ── */
let pdSerie = null;
function pdCurto(c) {
  const r = Math.abs(c) / 100, s = c < 0 ? '−' : '', f = function (x) { return x.toLocaleString('pt-BR', { maximumFractionDigits: x < 10 ? 1 : 0 }); };
  return s + (r >= 1e6 ? f(r / 1e6) + ' mi' : r >= 1000 ? f(r / 1000) + ' mil' : f(Math.round(r)));
}
function pdNumeroDaBarra(c) { return Math.abs(c) >= 10000000 ? pdCurto(c) : (c < 0 ? '−' : '') + Math.round(Math.abs(c) / 100).toLocaleString('pt-BR'); }
let pdRegua = null;
function pdLargura(t, forte) {
  if (!pdRegua) pdRegua = document.createElement('canvas').getContext('2d');
  pdRegua.font = (forte ? '650' : '500') + ' 12px Inter, sans-serif'; return pdRegua.measureText(t).width;
}
function pdNomeCurto(t) {
  const ps = String(t).trim().split(/\s+/); let o = ps[0];
  for (let i = 1; i < ps.length && (o + ' ' + ps[i]).length <= 16; i++) o += ' ' + ps[i];
  o = o.replace(/(\s+(de|do|da|dos|das|e|em|no|na|com|para))+$/i, '');
  return o.length > 16 ? o.slice(0, 15) + '…' : o;
}
function pdTexto(x, y, t, ancora, classe) { return '<text x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" text-anchor="' + (ancora || 'middle') + '"' + (classe ? ' class="' + classe + '"' : '') + '>' + esc(t) + '</text>'; }
/** As marcas do eixo: as que cabem, sem encostar em "hoje" nem uma na outra. */
function pdEixo(s, X, cel) {
  const n = s.ds.length, fixas = [], lista = [];
  const rot = function (i) { const d = s.ds[i]; return pnPeriodo === 'semana' ? SEM_CURTA[dataDe(d).getDay()] : n > 62 ? MESES_CURTOS[Number(d.slice(5, 7)) - 1] : pnPeriodo === 'livre' ? porExtensoData(d) : String(diaDe(d)); };
  if (s.hoje) fixas.push({ i: s.iHoje, t: 'hoje', h: 1 });
  const cand = [0, n - 1];
  for (let i = 1; i < n - 1; i++) { const d = diaDe(s.ds[i]); if (n <= 8 || (n > 62 ? d === 1 : cel ? d % 10 === 0 : d % 5 === 0)) cand.push(i); }
  cand.forEach(function (i) { fixas.push({ i: i, t: rot(i) }); });
  fixas.forEach(function (m) {
    const w = pdLargura(m.t, m.h), x = X(m.i), a = m.h ? 'middle' : m.i === 0 ? 'start' : m.i === n - 1 ? 'end' : 'middle', e = a === 'start' ? x - 2 : a === 'end' ? x - w + 2 : x - w / 2;
    if (!lista.some(function (o) { return e < o.d + 10 && e + w > o.e - 10; })) lista.push({ e: e, d: e + w, x: x, t: m.t, a: a, h: m.h });
  });
  return lista;
}
function pdLinhaDoMes() {
  const cx = document.getElementById('pd-g1'), s = pdSerie; if (!cx || !s || s.iHoje < 0) return;
  const alvo = cx.querySelector('.pd-svg'), w = cx.clientWidth, h = cx.clientHeight, cel = window.innerWidth < 768, n = s.ds.length; if (!w || !h) return;
  const at = s.vem ? n - 1 : s.iHoje, vs = s.v.slice(0, at + 1), max = Math.max.apply(null, vs.concat([1])), min = Math.min.apply(null, vs.concat([0]));
  let passo = 1; const alto = (max - min) / 100;
  for (let k = 1; k <= 1e9; k *= 10) { [1, 2, 5].forEach(function (m) { if (alto / (m * k) >= 2) passo = m * k; }); }
  const ticks = []; if (!cel && !S.config.oculto) for (let k = Math.ceil(min / 100 / passo); k <= max / 100 / passo; k++) if (k) ticks.push(k * passo * 100);
  const e = ticks.length ? Math.ceil(Math.max.apply(null, ticks.map(function (t) { return pdLargura(pdCurto(t)); }))) + 12 : 3, d = 8, t = 16, b = 28;
  const X = function (i) { return n > 1 ? e + i / (n - 1) * (w - e - d) : w / 2; }, Y = function (v) { return t + (max - v) / (max - min) * (h - t - b); };
  const cam = function (de, ate) { let o = ''; for (let i = de; i <= ate; i++) o += (i === de ? 'M' : ' L') + X(i).toFixed(1) + ' ' + Y(s.v[i]).toFixed(1); return o; };
  let o = '<svg width="' + w + '" height="' + h + '" aria-hidden="true"><defs><linearGradient id="pd-dg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="pd-d0"></stop><stop offset="1" class="pd-d1"></stop></linearGradient></defs>';
  ticks.forEach(function (v) { if (Y(v) < h - b - 4) o += '<line class="pd-grade" x1="' + e + '" x2="' + (w - d) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '"></line>' + pdTexto(0, Y(v) + 4, pdCurto(v), 'start'); });
  o += '<line class="pd-zero" x1="' + e + '" x2="' + (w - d) + '" y1="' + Y(0).toFixed(1) + '" y2="' + Y(0).toFixed(1) + '"></line>';
  if (s.iHoje > 0) o += '<path d="' + cam(0, s.iHoje) + ' L' + X(s.iHoje).toFixed(1) + ' ' + Y(0).toFixed(1) + ' L' + X(0).toFixed(1) + ' ' + Y(0).toFixed(1) + 'Z" fill="url(#pd-dg)"></path><path class="pd-linha" d="' + cam(0, s.iHoje) + '"></path>';
  if (s.vem) o += '<path class="pd-prev" d="' + cam(s.iHoje, n - 1) + '"></path>';
  const xh = X(s.iHoje), yh = Y(s.v[s.iHoje]);
  if (s.hoje) o += '<line class="pd-guia" x1="' + xh.toFixed(1) + '" x2="' + xh.toFixed(1) + '" y1="' + (yh + 8).toFixed(1) + '" y2="' + Math.max(yh + 8, Y(0), h - b).toFixed(1) + '"></line>';
  // as etiquetas: primeiro a do fim, depois as contas; a que não acha lugar fica só no cartão "Contas que vêm"
  const caixas = [{ e: xh - 14, d: xh + 14, c: yh - 14, b: yh + 14 }];
  const livreDe = function (q) {
    if (q.c < 0 || q.e < e || q.d > w + 1) return false;
    if (caixas.some(function (k) { return q.e < k.d + 8 && q.d > k.e - 8 && q.c < k.b + 4 && q.b > k.c - 4; })) return false;
    for (let x = Math.max(q.e - 4, e); x <= Math.min(q.d + 4, X(at)); x += 3) {
      const f = (x - e) / (w - e - d) * (n - 1), i = Math.min(at - 1, Math.max(0, Math.floor(f))), y = Y(s.v[i] + (s.v[Math.min(at, i + 1)] - s.v[i]) * (f - i));
      if (y > q.c - 4 && y < q.b + 4) return false;
    }
    return true;
  };
  if (s.vem && s.fim) {
    const lw = pdLargura(s.fim, 1), xf = X(n - 1) + 3; let perto = 1e9;
    for (let i = s.iHoje; i < n; i++) if (X(i) > xf - lw - 10) perto = Math.min(perto, Y(s.v[i]));
    let y = Math.max(12, perto - 14); const q = function (yy) { return { e: xf - lw, d: xf, c: yy - 11, b: yy + 3 }; };
    if (!livreDe(q(y))) { let k = 0; for (let i = s.iHoje; i < n; i++) if (X(i) > xf - lw - 10) k = Math.max(k, Y(s.v[i])); if (k + 22 < h - b) y = k + 20; }
    o += pdTexto(xf, y, s.fim, 'end', 'pd-f'); caixas.push(q(y));
  }
  s.contas.forEach(function (c) {
    const x = X(c.i), y = Y(s.v[c.i]);
    if (!cel) {
      const nome = pdNomeCurto(c.nome) + (c.n > 1 ? ' +' + (c.n - 1) : ''), val = semCentavos(c.c), lw = Math.max(pdLargura(nome, 1), pdLargura(val));
      const a = x + lw / 2 > w ? 'end' : 'middle', esq = a === 'end' ? x + 6 - lw : x - lw / 2;
      for (let k = 0; k < 8; k++) {
        const base = y - 22 - k * 14, q = { e: esq, d: esq + lw, c: base - 26, b: base + 3 };
        if (q.c < 0) break; if (!livreDe(q)) continue;
        o += '<line class="pd-haste" x1="' + x.toFixed(1) + '" x2="' + x.toFixed(1) + '" y1="' + (base + 5).toFixed(1) + '" y2="' + (y - 7).toFixed(1) + '"></line>' + pdTexto(a === 'end' ? x + 6 : x, base - 15, nome, a, 'pd-f') + pdTexto(a === 'end' ? x + 6 : x, base, val, a);
        caixas.push(q); break;
      }
    }
    o += '<circle class="pd-conta" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="4.5"></circle>';
  });
  if (s.vem) o += '<circle class="pd-fim" cx="' + X(n - 1).toFixed(1) + '" cy="' + Y(s.v[n - 1]).toFixed(1) + '" r="4"></circle>';
  o += '<circle class="pd-halo" cx="' + xh.toFixed(1) + '" cy="' + yh.toFixed(1) + '" r="11"></circle><circle class="pd-ponto" cx="' + xh.toFixed(1) + '" cy="' + yh.toFixed(1) + '" r="5.5"></circle>';
  pdEixo(s, X, cel).forEach(function (m) { o += pdTexto(m.x, h - 6, m.t, m.a, m.h ? 'pd-hoje' : ''); });
  o += '<line class="pd-mira" x1="0" x2="0" y1="' + t + '" y2="' + (h - b) + '" opacity="0"></line></svg>';
  alvo.innerHTML = o; cx._ponto = function (px) { const i = Math.max(0, Math.min(at, Math.round((px - e) / Math.max(1, w - e - d) * (n - 1)))); return { i: i, x: X(i), y: Y(s.v[i]) }; };
}
function pdBarrasDoDia() {
  const cx = document.getElementById('pd-g2'); if (!cx) return;
  const bs = JSON.parse(cx.dataset.barras), linha = Number(cx.dataset.linha), w = cx.clientWidth, h = cx.clientHeight; if (!w || !h || !bs.length) return;
  // um dia fora da curva (a compra grande) não pode achatar os outros: a barra dele vai até o topo, cortada, com o valor escrito
  const vs = bs.map(function (b) { return b.v; }).sort(function (a, b) { return b - a; }), base = Math.max(linha * 1.25, vs[1] || 0, 1), corta = vs[0] > base * 2.2 && bs.length > 2 && (linha > 0 || vs[1] > 0);
  const max = corta ? base * 1.45 : Math.max(linha * 1.25, vs[0], 1), p = w / bs.length, lb = Math.min(16, Math.max(3, p - (bs.length > 20 ? 4 : 5))), t = corta ? 16 : 3, y = function (v) { return t + (h - 20 - t) * (1 - Math.min(v, max) / max); };
  const acima = linha || (vs.reduce(function (a, b) { return a + b; }, 0) / bs.length);
  let o = '<svg width="' + w + '" height="' + h + '" aria-hidden="true">'; const marcas = [];
  bs.forEach(function (b, i) {
    const x = i * p + (p - lb) / 2;
    if (b.v) o += '<rect class="pd-b' + (b.h ? ' hoje' : b.v > acima ? ' alto' : '') + '" x="' + x.toFixed(1) + '" y="' + y(b.v).toFixed(1) + '" width="' + lb.toFixed(1) + '" height="' + Math.max(2, h - 20 - y(b.v)).toFixed(1) + '" rx="' + Math.min(3, lb / 2) + '"></rect>';
    if (b.v > max) { o += '<rect class="pd-corte" x="' + (x - 1).toFixed(1) + '" y="' + (t + 10) + '" width="' + (lb + 2).toFixed(1) + '" height="3" transform="rotate(-14 ' + (x + lb / 2).toFixed(1) + ' ' + (t + 11.5) + ')"></rect>';
      if (!S.config.oculto) { const tx = pdNumeroDaBarra(b.v), m = pdLargura(tx) / 2; o += pdTexto(Math.min(w - m, Math.max(m, x + lb / 2)), 10, tx); } }
  });
  const ordem = bs.map(function (b, i) { return i; }).sort(function (a, b) { return (bs[b].h || 0) - (bs[a].h || 0) || (a === 0 ? -1 : b === 0 ? 1 : 0) || (a === bs.length - 1 ? -1 : b === bs.length - 1 ? 1 : a - b); });
  const cada = bs.length <= 8 ? 1 : bs.length <= 12 ? 1 : Math.ceil(bs.length / 4);
  ordem.forEach(function (i) {
    const b = bs[i]; if (!(b.h || i === bs.length - 1 || i % cada === 0)) return;
    const m = pdLargura(b.r, b.h), x = Math.min(w - m / 2, Math.max(m / 2, i * p + p / 2)); if (marcas.some(function (k) { return Math.abs(k.x - x) < (k.m + m) / 2 + 8; })) return;
    marcas.push({ x: x, m: m }); o += pdTexto(x, h - 3, b.r, 'middle', b.h ? 'pd-hoje' : '');
  });
  if (linha) o += '<line class="pd-limite" x1="0" x2="' + w + '" y1="' + y(linha).toFixed(1) + '" y2="' + y(linha).toFixed(1) + '"></line>';
  cx.querySelector('.pd-svg').innerHTML = o + '</svg>';
  cx._ponto = function (px) { const i = Math.max(0, Math.min(bs.length - 1, Math.floor(px / p))); return { i: i, x: i * p + p / 2, y: y(bs[i].v) }; };
}
function pdBarrasDoMes() {
  const cx = document.getElementById('pd-g3'); if (!cx) return;
  const mesHoje = mesDe(hoje()), prev = cx.dataset.prev === undefined ? null : Number(cx.dataset.prev);
  const ms = JSON.parse(cx.dataset.meses).map(function (x) { const q = prev !== null && x[0] === mesHoje; return { m: x[0], v: q ? prev : x[1] - x[2], p: q, on: x[0] >= cx.dataset.de && x[0] <= cx.dataset.ate }; });
  const w = cx.clientWidth, h = cx.clientHeight; if (!w || !h) return; cx.dataset.w = w;
  const max = Math.max.apply(null, ms.map(function (m) { return m.v; }).concat([1])), min = Math.min.apply(null, ms.map(function (m) { return m.v; }).concat([0]));
  const temNeg = min < 0, cab = 18, pe = 18 + (temNeg ? 18 : 6), k = (h - cab - pe) / (max - min), z = cab + max * k, p = w / ms.length, lb = Math.min(26, p * 0.56);
  const cabe = !S.config.oculto && ms.every(function (m) { return pdLargura(pdNumeroDaBarra(m.p ? (m.v < 0 ? -1 : 1) * unsReais(m.v) : m.v), m.on) < p - 4; });
  let o = '<svg width="' + w + '" height="' + h + '" aria-hidden="true"><rect class="pg-realce" x="0" y="0" width="' + p.toFixed(1) + '" height="' + (h - 18) + '" rx="8" opacity="0"></rect><line class="pd-zero" x1="0" x2="' + w + '" y1="' + z.toFixed(1) + '" y2="' + z.toFixed(1) + '"></line>';
  ms.forEach(function (m, i) {
    const c = i * p + p / 2, a = Math.max(2, Math.abs(m.v) * k), y = m.v >= 0 ? z - a : z;
    o += '<rect class="pd-b mes' + (m.p ? ' prev' : m.on ? ' hoje' : '') + (m.v < 0 ? ' neg' : '') + '" x="' + (c - lb / 2).toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + lb.toFixed(1) + '" height="' + a.toFixed(1) + '" rx="' + Math.min(5, a / 2).toFixed(1) + '"></rect>';
    if (cabe || (m.on && !S.config.oculto && pnPeriodo !== 'ano')) o += pdTexto(c, m.v >= 0 ? y - 6 : y + a + 13, pdNumeroDaBarra(m.p ? (m.v < 0 ? -1 : 1) * unsReais(m.v) : m.v), 'middle', m.on ? 'pd-f' : '');
    o += pdTexto(c, h - 3, MESES_CURTOS[Number(m.m.slice(5, 7)) - 1], 'middle', m.on ? 'pd-f' : '') + '<rect class="pg-alvo" data-i="' + i + '" x="' + (i * p).toFixed(1) + '" y="0" width="' + p.toFixed(1) + '" height="' + h + '"></rect>';
  });
  cx.querySelector('.pd-svg').innerHTML = o + '</svg>';
}
function desenharGraficosDoPainel() { pdLinhaDoMes(); pdBarrasDoDia(); pdBarrasDoMes(); }
/** O balão da linha e das barras: o mouse passando no PC, um toque no celular. */
function pdBalao(cx, texto) {
  const dica = cx.querySelector('.pv-dica');
  const mostra = function (ev) {
    if (!cx._ponto) return; const r = cx.getBoundingClientRect(), q = cx._ponto(ev.clientX - r.left), mira = cx.querySelector('.pd-mira');
    dica.innerHTML = texto(q.i); dica.classList.add('on'); cx._aberto = q.i;
    if (mira) { mira.setAttribute('x1', q.x); mira.setAttribute('x2', q.x); mira.setAttribute('opacity', '1'); }
    const l = dica.offsetWidth, meio = q.x > r.width / 2;
    dica.style.right = 'auto'; dica.style.left = Math.max(0, Math.min(r.width - l, meio ? q.x - l - 14 : q.x + 14)) + 'px'; dica.style.top = '0px';
  };
  const some = function () { dica.classList.remove('on'); const m = cx.querySelector('.pd-mira'); if (m) m.setAttribute('opacity', '0'); };
  cx.addEventListener('pointermove', function (ev) { if (ev.pointerType === 'mouse') mostra(ev); });
  cx.addEventListener('pointerleave', function (ev) { if (ev.pointerType === 'mouse') some(); });
  cx.addEventListener('click', function (ev) { if (ev.pointerType === 'mouse') return; const q = cx._ponto && cx._ponto(ev.clientX - cx.getBoundingClientRect().left); if (dica.classList.contains('on') && q && q.i === cx._aberto) some(); else mostra(ev); });
}
function ligarPainel103() {
  desenharGraficosDoPainel();
  const g1 = document.getElementById('pd-g1'), g2 = document.getElementById('pd-g2');
  if (g1 && pdSerie && pdSerie.iHoje >= 0) pdBalao(g1, function (i) {
    const s = pdSerie, d = s.ds[i], x = s.por[d] || { e: 0, s: 0 }, v = s.v[i], vem = i > s.iHoje, c = vem && s.contas.find(function (k) { return k.i === i; });
    const val = vem ? semCentavos((v < 0 ? -1 : 1) * unsReais(v)) : dinheiro(Math.round(v));
    return '<b>' + dataDoExtrato(d) + '</b><span class="pv-dica-sob">' + (vem ? 'previsão: ' : 'entrou menos saiu: ') + val + '</span>' +
      (vem ? (s.entram[i] || []).map(function (x) { return '<span>' + esc(x.c.nome) + ' +' + dinheiro(x.centavos) + '</span>'; }).join('') + (c ? '<span>' + esc(c.nome) + (c.n > 1 ? ' +' + (c.n - 1) : '') + ' −' + dinheiro(c.c) + '</span>' : '') : (x.e ? '<span>entrou +' + dinheiro(x.e) + '</span>' : '') + (x.s ? '<span>saiu −' + dinheiro(x.s) + '</span>' : ''));
  });
  if (g2) { const bs = JSON.parse(g2.dataset.barras); if (bs.length) pdBalao(g2, function (i) { return '<b>' + esc(bs[i].q) + '</b><span class="pv-dica-sob">' + (bs[i].v ? 'saiu ' + dinheiro(bs[i].v) : 'não saiu nada') + '</span>'; }); }
}
if (typeof window !== 'undefined' && window.addEventListener) {
  let pdEspera = 0;
  window.addEventListener('resize', function () { if (rotaPintada !== 'painel') return; clearTimeout(pdEspera); pdEspera = setTimeout(desenharGraficosDoPainel, 80); });
}
/** O balão do gráfico: mouse por cima no PC, um toque no celular (o segundo toque no mesmo mês abre o mês). */
let pnDicaI = -1, pnPonteiro = 'mouse';
function mostrarDicaPainel(g, i) {
  const svg = g.querySelector('svg'), dica = g.querySelector('.pv-dica'), meses = JSON.parse(g.dataset.meses), W = Number(g.dataset.w);
  if (!svg || !dica || !meses[i]) return;
  const m = meses[i][0], e = meses[i][1], s = meses[i][2], sob = e - s, slot = W / meses.length, largo = window.innerWidth >= 700;
  const realce = svg.querySelector('.pg-realce');
  if (realce) { realce.setAttribute('x', (i * slot).toFixed(1)); realce.setAttribute('opacity', '1'); }
  dica.innerHTML = '<b>' + MESES[Number(m.slice(5, 7)) - 1] + ' de ' + m.slice(0, 4) + (m === mesDe(hoje()) ? ', até o dia ' + diaDe(hoje()) : '') + '</b>' +
    '<span class="pv-dica-sob">' + (sob >= 0 ? 'sobrou ' + dinheiro(sob) : 'saiu ' + dinheiro(-sob) + ' a mais do que entrou') + '</span>' +
    '<span>entrou +' + dinheiro(e) + '</span><span>saiu −' + dinheiro(s) + '</span>' +
    (m === mesDe(hoje()) && g.dataset.prev !== undefined ? '<span>previsão: ' + semCentavos((Number(g.dataset.prev) < 0 ? -1 : 1) * unsReais(Number(g.dataset.prev))) + '</span>' : '') +
    '<small>' + (largo ? 'clique para abrir o mês' : 'toque de novo para abrir o mês') + '</small>';
  dica.classList.add('on');
  const gr = svg.getBoundingClientRect(), pr = g.getBoundingClientRect(), k = gr.width / W, cx = (gr.left - pr.left) + (i * slot + slot / 2) * k;
  dica.style.top = (gr.top - pr.top + 4) + 'px';
  if (largo) {
    dica.style.right = 'auto';
    dica.style.left = Math.max(0, Math.min(cx - dica.offsetWidth / 2, pr.width - dica.offsetWidth)) + 'px';
  } else if (cx < pr.width / 2) { dica.style.left = 'auto'; dica.style.right = '0px'; }   // o balão fica do lado oposto ao dedo
  else { dica.style.right = 'auto'; dica.style.left = '0px'; }
  pnDicaI = i;
}
function esconderDicaPainel(g) {
  const d = g.querySelector('.pv-dica'), r = g.querySelector('.pg-realce');
  if (d) d.classList.remove('on');
  if (r) r.setAttribute('opacity', '0');
  pnDicaI = -1;
}
function abrirMesDoGrafico(g, i) {
  const meses = JSON.parse(g.dataset.meses);
  if (!meses[i]) return;
  const ref = meses[i][0] + '-01';
  pnPeriodo = 'mes'; pnDesloca = deslocaAte('mes', ref); pnMostra = PN_PRIMEIRO; pnDicaI = -1;
  desenhar();
}
function ligarGraficoPainel() {
  const g = document.querySelector('.pv-graf[data-meses]');
  if (!g) return;
  pnDicaI = -1;
  g.addEventListener('pointerdown', function (ev) { pnPonteiro = ev.pointerType || 'mouse'; });
  g.addEventListener('mouseover', function (ev) {
    const a = ev.target.closest && ev.target.closest('.pg-alvo');
    if (a && pnPonteiro === 'mouse') mostrarDicaPainel(g, Number(a.dataset.i));
  });
  g.addEventListener('mouseleave', function () { if (pnPonteiro === 'mouse') esconderDicaPainel(g); });
  g.addEventListener('click', function (ev) {
    const a = ev.target.closest && ev.target.closest('.pg-alvo');
    if (!a) return;
    const i = Number(a.dataset.i);
    if (pnPonteiro === 'mouse' || pnDicaI === i) return abrirMesDoGrafico(g, i);
    mostrarDicaPainel(g, i);
  });
}
/* ── "Entrou, e o que ainda vem" ── */
function entradasDoPainel(P, vem) {
  const grupos = {}, ordem = [];
  lancamentosVistos().forEach(function (l) {
    if (l.tipo !== 'entrada' || l.data < P.de || l.data > P.ate) return;
    const c = categoriaDaLinha(l), k = c.toLowerCase();
    if (!grupos[k]) { grupos[k] = { nome: c, centavos: 0, vezes: 0, notas: [], ultima: l.data }; ordem.push(k); }
    const g = grupos[k], nt = String(l.nota || '').trim();
    g.centavos += l.centavos; g.vezes++; if (l.data > g.ultima) g.ultima = l.data;
    if (nt && sinNorm(nt) !== sinNorm(c) && g.notas.indexOf(nt) < 0) g.notas.push(nt);
  });
  const lin = function (ic, nome, sub, valor, classe, cat) {   // v107: a entrada também abre as linhas dela, como a categoria de gasto
    return '<' + (cat ? 'button type="button" data-acao="pn-cat" data-ref="' + esc(cat) + '" aria-label="' + esc(nome) + ': ' + valor + '. Ver os lançamentos"' : 'div') + ' class="pv-el' + (classe ? ' ' + classe : '') + '">' + ic + '<span class="pv-el-nome"><b>' + esc(nome) + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span>' +
      '<b class="pv-el-v">' + valor + '</b></' + (cat ? 'button' : 'div') + '>';
  };
  let html = '', vemHtml = '';
  const lista = ordem.map(function (k) { return grupos[k]; }).sort(function (a, b) { return b.centavos - a.centavos; });
  html += lista.length ? lista.map(function (g) {
    const sub = g.vezes === 1 ? porExtensoData(g.ultima) + (g.notas.length ? ' · ' + esc(g.notas[0]) : '')
      : g.vezes + ' vezes' + (g.notas.length ? ' · ' + esc(g.notas.slice(0, 2).join(', ')) + (g.notas.length > 2 ? '…' : '') : '');
    return lin(pnIcone(g.nome, 'entrada'), g.nome, sub, '+' + dinheiro(g.centavos), 'e', g.nome);
  }).join('') : '<p class="pv-el-vazio">Nada entrou ' + esc(P.esse) + '.</p>';
  if (vem) {
    const rec = abertos('emprestei');
    if (rec.length) {
      vemHtml += '<div class="pv-el-sub">A receber <em>fora do que sobrou</em></div>' + rec.map(function (e) {
        return lin(pnIniciais(e.pessoa), e.pessoa, esc('emprestado ' + porExtensoData(e.data) + (e.prometida ? ' · prometeu ' + porExtensoData(e.prometida) : '')), dinheiro(falta(e)), 'e');
      }).join('');
    }
  }
  return '<div class="pv-el-lista">' + html + vemHtml + '</div>';
}

/** v107 · A aba Saiu: as categorias do paraOndeEntre, da maior para a menor, com o tracinho do período anterior. Tocar filtra a lista. */
function categoriasDoPainel(P) {
  const ant = anteriorPainel(P), A = ant.A, C = comparaPainel(P, A), g = C.g, ga = C.antes ? C.antes.g : { total: 0, emocao: 0, lista: [], por: {} };
  const max = Math.max(g.lista.length ? g.lista[0].centavos : 1, 1);
  const linhas = g.lista.map(function (c) {
    const on = !!pnCat && pnCat.toLowerCase() === c.nome.toLowerCase();
    const antes = C.antes ? (ga.por[c.nome.toLowerCase()] || { centavos: 0 }).centavos : null;
    const sub = c.emocao === c.centavos ? 'gosto' : c.emocao ? 'gosto ' + dinheiro(c.emocao) : '';
    return '<button type="button" class="pv-cat' + (on ? ' activo' : '') + '" data-acao="pn-cat" data-ref="' + esc(c.nome) + '" aria-pressed="' + on + '" data-centavos="' + c.centavos + '"' +
      ' aria-label="' + esc(c.nome + ': ' + dinheiro(c.centavos) + (antes !== null ? '; ' + (A.comp || A.passado) + ', ' + dinheiro(antes) : '') + '. Ver os lançamentos') + '">' +
      pnIcone(c.nome) +
      '<span class="pv-cat-nome"><b>' + esc(c.nome) + '</b><small>' + c.vezes + (c.vezes === 1 ? ' vez' : ' vezes') + (sub ? ' · ' + sub : '') + '</small></span>' +
      '<span class="pv-cat-valor"><b>' + dinheiro(c.centavos) + '</b></span>' +
      '<span class="pn-trilho pv-trilho" aria-hidden="true"><span class="pn-b-nec" style="width:' + ((c.centavos - c.emocao) * 100 / max).toFixed(1) + '%"></span>' +
        '<span class="pn-b-emo" style="width:' + (c.emocao * 100 / max).toFixed(1) + '%"></span>' +
        (antes ? '<i class="pv-tique" style="left:' + Math.min(100, antes * 100 / max).toFixed(1) + '%"></i>' : '') + '</span>' +
    '</button>';
  }).join('');
  const sumiram = C.antes ? ga.lista.filter(function (c) { return !g.por[c.nome.toLowerCase()]; }) : [];
  const legenda = g.total ? '<div class="pn-legenda pv-leg-onde">' + (C.antes ? '<span><i class="l-tique"></i>' + esc(A.comp || A.passado) + '</span>' : '') +
    '<span><i class="l-emo"></i><span>Por gosto</span>&nbsp;' + dinheiro(g.emocao) + ' (' + Math.round(g.emocao * 100 / g.total) + '%)</span></div>' : '';
  return custoDeTrabalhoPainel(g) + (linhas ? '<div class="pv-cats">' + linhas + '</div>' + legenda +
      (sumiram.length ? '<p class="pn-sumiu">' + esc(A.naPassado) + ' também teve, e agora não: ' +
        sumiram.map(function (c) { return '<span class="pv-nw">' + esc(c.nome) + ' ' + dinheiro(c.centavos) + '</span>'; }).join(' · ') + '</p>' : '')
    : '<p class="pn-vazio">Nenhum gasto ' + (pnDesloca === 0 ? P.este : P.esse) + '. Quando lançar, ele aparece aqui, separado por categoria.</p>');
}
function telaPainel(n) {
  n = n || calc();
  if (pnPeriodo === 'ciclo' && !cicloLigado()) pnPeriodo = 'mes';
  if (['semana', 'mes', 'ano', 'ciclo', 'livre'].indexOf(pnPeriodo) < 0) pnPeriodo = periodoPadraoPainel();
  const P = periodoPainel(pnPeriodo, pnDesloca), atual = pnDesloca === 0;
  const ant = anteriorPainel(P), A = ant.A;
  const C = comparaPainel(P, A), g = C.g, ga = C.antes ? C.antes.g : { total: 0, emocao: 0, lista: [], por: {} };

  // ── topo: um seletor de período só (Semana · Mês · Ano; o ciclo do salário e o "Desde o dia" quando existem) ──
  const pilulas = [['semana', 'Semana', 'Semana'], ['mes', 'Mês', 'Mês'], ['ano', 'Ano', 'Ano']]
    .concat(cicloLigado() ? [['ciclo', 'Salário', 'Ciclo do salário']] : []).concat([['livre', 'Desde o dia', 'Desde o dia']])
    .map(function (o) {
      const on = o[0] === pnPeriodo;
      return '<button type="button" class="' + (on ? 'activo' : '') + '" aria-pressed="' + on + '" data-acao="pn-periodo" data-ref="' + o[0] + '"' +
        (o[2] !== o[1] ? ' aria-label="' + o[2] + '" title="' + o[2] + '"' : '') + '>' + o[1] + '</button>';
    }).join('');
  const topo = '<div class="pd-periodo"><div class="pn-datas pv-datas"><button class="pn-seta" data-acao="pn-volta" aria-label="Período anterior"' + (podeVoltarPainel() ? '' : ' disabled') + '>' + icone('voltar') + '</button>' +
    '<span>' + esc(P.nome.charAt(0).toUpperCase() + P.nome.slice(1)) + '</span>' +
    '<button class="pn-seta" data-acao="pn-avanca" aria-label="Próximo período"' + (atual ? ' disabled' : '') + '>' + icone('avancar') + '</button></div>' +
    '<div class="pn-pilulas pv-pilulas" role="group" aria-label="Período">' + pilulas + '</div>' +
    (pnPeriodo === 'livre' ? (function () {
      const u = ultimaEntrada();
      return '<div class="pn-desde"><label>Começar a somar em <input type="date" id="pn-desde" value="' + desdePainel() + '" max="' + hoje() + '"></label>' +
        (u ? '<button type="button" class="pn-ultima" data-acao="pn-ultima" data-ref="' + u + '">Desde a última entrada <small>' + esc(dataCurta(u)) + '</small></button>' : '') + '</div>';
    })() : '') + '</div>';

  // ── 1. o herói: o que sobrou, o que ainda vai sair e o que fica livre (só no período do calc(), que é o do Início) ──
  const inicio = primeiroDia();
  const comp = C.antes ? fraseEmReais('Sobrou', C.sobrou, C.antes.sobrou, A, C.diasDeDado)
    : !(C.saiu || C.entrou) ? ''
    : inicio > A.ate ? 'Ainda não há registro ' + esc(A.noComp || A.naPassado.toLowerCase()) + ' para comparar.'
    : 'Os registros começam em ' + esc(dataCurta(inicio)) + ': ' + esc(A.passado) + ' ficou incompleto, então ainda não dá para comparar.';
  const doCalc = atual && pnPeriodo === periodoPadraoPainel();
  const vai = doCalc ? n.contasFalta + n.euDevo : 0;
  const p = doCalc ? previsaoDoPeriodo(n) : { tem: false, ritmo: 0, entraDia: 0, marcadas: [], resto: 0 };
  pdSerie = serieDoPainel(P, doCalc, n, p);
  pdSerie.hoje = pdSerie.iHoje >= 0 && pdSerie.ds[pdSerie.iHoje] === hoje();
  pdSerie.fim = p.tem && unsReais(p.fecha) ? (p.fecha > 0 ? 'sobra ' : 'falta ') + semCentavos(unsReais(p.fecha)) : '';
  const num = doCalc ? n.livre : C.sobrou, rot = !doCalc ? rotuloDoHeroi(P, atual) : n.livre >= 0 ? 'Livre ' + ateOFimDoPeriodo() : 'Falta para empatar ' + oPeriodo();
  const menos = !doCalc && num < 0 ? '−' : '';
  const heroi = '<div class="pd-cima"><section class="bloco he pd-he" aria-label="' + esc(rot) + '">' + contaDoPainel(C, n, doCalc, vai, rot, num, menos) +
      '<p class="pd-frase">' + (doCalc ? frasePrevisao(n, p) : comp) + '</p>' +
      '<div class="pd-graf" id="pd-g1" role="img" aria-label="' + (doCalc ? 'O dinheiro do período, dia a dia, e a previsão até o fim' : 'Entrou menos saiu, somado dia a dia') + '"><div class="pd-svg"></div><div class="pv-dica" role="status" aria-live="polite"></div></div></section>' +
      pdPorDia(P, doCalc, n) + '</div>' +
    '<div class="pd-tres">' + (doCalc ? pdContas(n) : pdEntradas(P, C.entrou)) + pdOnde(P, g) + pdMeses(P, doCalc, p) + '</div>';
  // ── 2. tudo do período, num cartão só (v107) ──
  const ano = P.ate.slice(0, 4), semCat = lancamentosVistos().filter(function (l) {
    return l.tipo === 'saida' && (l.data.slice(0, 4) === ano || (l.data >= P.de && l.data <= P.ate)) && categoriaDaLinha(l) === 'Sem categoria';
  }).sort(function (a, b) { return a.data < b.data ? 1 : -1; }), quando = semCat.some(function (l) { return l.data.slice(0, 4) !== ano; }) ? 'Neste período' : 'Em ' + ano;
  const aviso = semCat.length && !buscaTexto.trim() ? '<button type="button" class="pv-aviso-cat" data-acao="editar" data-ref="' + esc(semCat[0].id) + '">' +
    '<span>' + (semCat.length === 1 ? quando + ' falta categoria em 1 lançamento: ' : quando + ' faltam categorias em ' + semCat.length + ' lançamentos. O mais novo: ') +
    '<b>"' + esc(String(semCat[0].nota || 'sem nome').trim()) + '", ' + porExtensoData(semCat[0].data) + ', ' + semQuebra(dinheiro(semCat[0].centavos)) + '</b></span><span class="pv-aviso-ir">Pôr categoria ›</span></button>' : '';
  const titLanc = 'Tudo ' + (pnPeriodo === 'mes' ? 'de ' + nomeDoMesComAno(mesDe(P.de)) : pnPeriodo === 'ano' ? 'de ' + P.nome
    : pnPeriodo === 'ciclo' ? (atual ? 'desde o salário' : 'de ' + P.nome) : pnPeriodo === 'semana' ? (atual ? 'desta semana' : 'de ' + P.nome) : P.nome.charAt(0).toLowerCase() + P.nome.slice(1));
  const lanc = '<section class="bloco pv-lanc" id="pv-lanc" aria-label="Lançamentos"><div class="pn-cab"><h2 class="pn-titulo">' + esc(titLanc) + '</h2></div>' +
    '<input type="search" id="busca" class="busca" value="' + esc(buscaTexto) + '" placeholder="Buscar em todo o histórico" autocomplete="off" aria-label="Buscar lançamentos por nome ou valor">' +
    aviso + '<div id="pv-lanc-corpo">' + corpoLancamentos() + '</div>' + (doCalc && comp ? '<p class="pv-comp">' + comp + '</p>' : '') + '</section>';

  return '<div class="pn pv pv87 pd"><div class="pd-olhada">' + topo + heroi + '</div>' + passosPainel(P) + lanc + cartaoMercado(P) + '</div>';
}

/* v52, 16/11: as METAS (lente Richard Thaler, contabilidade mental: cada caixinha com o seu teto).
   Passar do teto não fica vermelho: culpa faz abandonar. */
/* ── v81 (L1.3, plano profissional): METAS DA PESSOA, não do dono ─────────────────────────────
   Acabou o METAS_PADRAO (gostos R$ 150, "Moto" R$ 25 por dia, colchão R$ 500): quem não tem moto via
   "Moto por dia de trabalho", e quem recebe por diária aparecia "163% acima" de um teto que nunca
   escolheu. Agora a lista começa VAZIA, com "Nova meta": Juntar ou Gastar no máximo, nome, valor,
   categoria opcional e período (semana, mês ou, só para quem disse que recebe por dia, por dia
   trabalhado). As metas moram em Contas (com as Ocasiões), como o LEIA-ME da v80 já tinha decidido.
   Dados: S.config.metasLista, só neste aparelho (S.config não vai ao banco). Quem já tinha ajustado as
   metas na v80 (S.config.metas = { gostos, moto, colchao, guardado }) vê as MESMAS três, com o mesmo
   nome e valor: elas viram metas dele, lidas daquele objeto sem apagar nada. */
const META_PERIODOS = { semana: 'por semana', mes: 'por mês', dia: 'por dia trabalhado' };
function metasDaPessoa() {
  if (Array.isArray(S.config.metasLista)) return S.config.metasLista;
  const m = S.config.metas;
  if (!m || typeof m !== 'object') return [];
  const v = function (k) { const x = Math.round(Number(m[k])); return x > 0 ? x : 0; };
  return [
    v('gostos') ? { id: 'm-gostos', tipo: 'gastar', nome: 'Meus gostos', centavos: v('gostos'), categoria: '__gosto', periodo: 'mes' } : null,
    v('moto') ? { id: 'm-moto', tipo: 'gastar', nome: 'Moto por dia de trabalho', centavos: v('moto'), categoria: 'Transporte', periodo: 'dia' } : null,
    v('colchao') ? { id: 'm-colchao', tipo: 'juntar', nome: 'Colchão guardado', centavos: v('colchao'), guardado: v('guardado') } : null
  ].filter(Boolean);
}
/** Grava a lista nova (a partir daqui a lista é a da v81) com Desfazer: comDesfazer não repõe S.config. */
function mudarMetas(texto, fazer) {
  const antes = S.config.metasLista === undefined ? undefined : JSON.stringify(S.config.metasLista);
  const lista = JSON.parse(JSON.stringify(metasDaPessoa()));
  fazer(lista);
  S.config.metasLista = lista;
  guardar(); fecharFolhas(); desenhar();
  oferecerDesfazer(texto, function () {
    if (antes === undefined) delete S.config.metasLista; else S.config.metasLista = JSON.parse(antes);
    guardar(); desenhar();
  });
}
/** A meta "por dia trabalhado" só existe para quem disse que recebe por dia (no primeiro uso, em
    Ajustes ou no "Sim" da pergunta abaixo). Igual ao custo de trabalho da v80: o padrão nos dados
    faz a pergunta, a pessoa decide. */
function podeMetaPorDia() { return recebe() === 'dia'; }
const DIARIA_JANELA = 30, DIARIA_DIAS_MIN = 12;
/** Entrou dinheiro (sem empréstimo) em 12 ou mais dos últimos 30 dias? É o padrão de quem recebe por dia. */
function padraoRendaDiaria() {
  const ate = hoje(), de = iso(new Date(dataDe(ate).getTime() - (DIARIA_JANELA - 1) * 86400000)), dias = {};
  lancamentosVistos().forEach(function (l) {
    if (l.tipo === 'entrada' && !l.emprestimo && l.data >= de && l.data <= ate) dias[l.data] = true;
  });
  const n = Object.keys(dias).length;
  return { dias: n, tem: n >= DIARIA_DIAS_MIN };
}
function perguntaDiaria() {
  if (recebe() || S.config.perguntouDiaria || !padraoRendaDiaria().tem) return '';
  return '<div class="pergunta-vero"><p>Seu dinheiro entra quase todo dia. Você recebe por dia trabalhado?</p>' +
    '<div class="pergunta-botoes"><button class="btn primario" data-acao="recebe-diaria" data-ref="sim">Sim, por dia</button>' +
    '<button class="btn contorno" data-acao="recebe-diaria" data-ref="nao">Não</button></div></div>';
}
/** O andamento de uma meta, em números da própria função central (paraOndeEntre / lancamentosVistos). */
function andamentoMeta(m) {
  const h = hoje();
  // v81 (revisão de 05/12): o valor não quebra entre "R$" e o número (em 375 a linha caía em "restam R$ | 204,10")
  const valor = function (c) { return '<span class="sem-quebra">' + dinheiro(c) + '</span>'; };
  if (m.tipo === 'juntar') {
    const g = Math.max(0, Math.round(Number(m.guardado) || 0));
    return { valor: g, alvo: m.centavos, frase: g >= m.centavos ? 'meta cumprida' : 'faltam ' + valor(m.centavos - g), passou: false };
  }
  const per = m.periodo === 'semana' ? semanaDe(h) : { de: mesDe(h) + '-01', ate: mesDe(h) + '-' + p2(diasNoMes(mesDe(h))) };
  const conta = function (l) {
    if (l.tipo !== 'saida' || l.conta || l.emprestimo || emprestimoDeOrigem(l) || l.data < per.de || l.data > h) return false;
    if (m.categoria === '__gosto') return naturezaDe(l) === 'emocao';
    return !m.categoria || String(categoriaDe(l) || '').toLowerCase() === String(m.categoria).toLowerCase();
  };
  let soma = 0; const trabalhou = {};
  lancamentosVistos().forEach(function (l) {
    if (l.tipo === 'entrada' && !l.emprestimo && l.data >= per.de && l.data <= h) trabalhou[l.data] = true;
    if (conta(l)) soma += l.centavos;
  });
  if (m.periodo === 'dia') {
    const dias = Object.keys(trabalhou).length, porDia = dias ? Math.round(soma / dias) : 0;
    const em = dias === 1 ? '1 dia trabalhado' : dias + ' dias trabalhados';
    return { valor: porDia, alvo: m.centavos, passou: porDia > m.centavos,
      frase: !dias ? 'nenhum dia com entrada este mês' : porDia > m.centavos ? 'média de ' + valor(porDia) + ' em ' + em + ': passou ' + valor(porDia - m.centavos) + ' por dia do que você se deu'
        : 'média de ' + valor(porDia) + ' em ' + em + ': no ritmo' };
  }
  if (soma > m.centavos) return { valor: soma, alvo: m.centavos, passou: true, frase: 'passou ' + valor(soma - m.centavos) + ' do que você se deu' };
  // "no ritmo" = o que já saiu não passa da parte do período que já andou (com 10% de folga)
  const total = diasEntre(per.de, per.ate) + 1, andou = diasEntre(per.de, h) + 1;
  const ritmo = soma <= m.centavos * Math.min(1, andou / total + 0.1);
  return { valor: soma, alvo: m.centavos, passou: false, frase: (ritmo ? 'no ritmo' : 'acima do ritmo') + ' · restam ' + valor(m.centavos - soma) };
}
function metasHtml() {
  const lista = metasDaPessoa(), reserva = calc().reserva;
  const linhas = lista.map(function (m) {
    const a = andamentoMeta(m), pct = a.alvo ? Math.round(a.valor * 100 / a.alvo) : 0;
    const sub = m.tipo === 'juntar' ? 'Juntar' : 'No máximo ' + (META_PERIODOS[m.periodo] || 'por mês') + (m.categoria === '__gosto' ? ' · gosto' : m.categoria ? ' · ' + esc(m.categoria) : '');
    return '<div class="pn-meta meta-linha"><div class="pn-meta-topo">' + tituloEditavel('meta-editar', esc(m.id), '<b>' + esc(m.nome) + '</b>') +
        '<span class="sem-quebra">' + dinheiro(a.valor) + ' <small>de ' + dinheiro(a.alvo) + '</small></span></div>' +
      '<div class="pn-meta-barra' + (a.passou ? ' passou' : '') + '" role="img" aria-label="' + pct + '% de ' + esc(m.nome) + '"><i style="width:' + Math.min(100, pct) + '%"></i></div>' +
      '<small class="pn-meta-sub">' + sub + ' · ' + a.frase + '</small>' +
      (m.tipo === 'juntar' ? '<button class="btn pequeno contorno meta-guardei" data-acao="meta-guardei" data-ref="' + esc(m.id) + '">Guardei</button>' : '') +
    '</div>';
  }).join('');
  return '<section class="bloco c-metas" data-paginar=".lista-pag" data-chave="metas"><h2 class="secao"><span class="rotulo">Metas</span>' +
      '<button class="btn pequeno" data-acao="meta-nova">Nova meta</button></h2>' +
    '<div class="lista-pag">' +
    // a reserva de Ajustes aparecia na meta do colchão do dono; agora numa linha só dela, sem o nome dele
    (reserva > 0 ? '<p class="frase c-metas-reserva">Separado neste período: <b>' + dinheiro(reserva) + '</b></p>' : '') +
    (linhas || '<p class="vazio c-metas-vazio">Nenhuma meta ainda. Crie uma para juntar dinheiro ou para dar um teto a um gasto.</p>') +
    ocasioesLinhas() + '</div></section>';
}
/** v81: as Ocasiões vieram do Painel para Contas, no período de hoje (o ciclo, ou o mês). */
function ocasioesLinhas() {
  const ci = cicloDe(hoje()), ocas = ocasioesEntre(ci.de, ci.ate);
  return '<h3 class="dia c-oc-tit">Ocasiões ' + (cicloLigado() ? 'deste período' : 'de ' + nomeDoMes(ci.mes)) + '</h3>' +
    (ocas.length ? ocas.slice(0, 6).map(function (o) {
      const partes = Object.keys(o.cats).sort(function (a, b) { return o.cats[b] - o.cats[a]; });
      return '<div class="pn-oc"><div class="pn-oc-topo"><b>' + esc(o.nome) + '</b><strong>' + dinheiro(o.centavos) + '</strong></div>' +
        '<small>' + (o.de === o.ate ? 'dia ' + diaDe(o.de) + ' de ' + MESES[Number(o.de.slice(5, 7)) - 1] : dataCurta(o.de) + ' a ' + dataCurta(o.ate)) + '</small>' +
        '<div class="pn-pedacos">' + partes.map(function (c) {
          const e = o.emo[c] || 0, cor = corDaCategoria(c);
          return (o.cats[c] - e ? '<span style="flex:' + (o.cats[c] - e) + ';background:' + cor + '"></span>' : '') +
            (e ? '<span class="pn-p-emo" style="flex:' + e + ';--c:' + cor + '"></span>' : '');
        }).join('') + '</div>' +
        '<p>' + partes.slice(0, 3).map(function (c) { return esc(c.toLowerCase()) + ' ' + dinheiro(o.cats[c]); }).join(' · ') + '</p></div>';
    }).join('') : '<p class="pn-vazio pn-oc-curto">Nenhuma ocasião ainda. Ao lançar, escreva a ocasião (uma festa, uma viagem) e ela aparece aqui somada.</p>');
}
function opcoesMetaCategoria(atual) {
  const cats = ['', '__gosto'].concat(CAT_SAIDA, S.categorias.filter(function (c) { return CAT_ENTRADA.indexOf(c) < 0; }));
  return cats.filter(function (c, i) { return cats.indexOf(c) === i; }).map(function (c) {
    return '<option value="' + esc(c) + '"' + (c === (atual || '') ? ' selected' : '') + '>' + (c === '' ? 'Todos os gastos' : c === '__gosto' ? 'O que marquei como gosto' : esc(c)) + '</option>';
  }).join('');
}
function abrirMeta(ref) {
  const m = ref ? metasDaPessoa().find(function (x) { return x.id === ref; }) : null;
  if (ref && !m) return;
  const tipo = m ? m.tipo : 'juntar', per = m && m.periodo ? m.periodo : 'mes';
  const periodos = ['semana', 'mes'].concat(podeMetaPorDia() || per === 'dia' ? ['dia'] : []);
  abrirForm(m ? 'Editar meta' : 'Nova meta',
    '<label class="campo"><span class="rotulo">Tipo</span><select id="mt-tipo">' +
      '<option value="juntar"' + (tipo === 'juntar' ? ' selected' : '') + '>Juntar dinheiro</option>' +
      '<option value="gastar"' + (tipo === 'gastar' ? ' selected' : '') + '>Gastar no máximo</option></select></label>' +
    campoTexto('mt-nome', 'Nome', 'maxlength="40" placeholder="Ex.: Reserva, Lazer do mês"') +
    campoValor('mt-valor', 'Valor') +
    '<div id="mt-so-gastar"' + (tipo === 'gastar' ? '' : ' hidden') + '>' +
      '<label class="campo"><span class="rotulo">Em quê (se quiser)</span><select id="mt-cat">' + opcoesMetaCategoria(m && m.categoria) + '</select></label>' +
      '<label class="campo"><span class="rotulo">Período</span><select id="mt-periodo">' + periodos.map(function (p) {
        return '<option value="' + p + '"' + (p === per ? ' selected' : '') + '>' + META_PERIODOS[p][0].toUpperCase() + META_PERIODOS[p].slice(1) + '</option>';
      }).join('') + '</select></label></div>' +
    '<div id="mt-so-juntar"' + (tipo === 'juntar' ? '' : ' hidden') + '>' + campoValor('mt-guardado', 'Já guardado (se tiver)') + '</div>' +
    '<p class="frase">As metas ficam neste aparelho. Passar do valor não bloqueia nada: é só para você ver.</p>' +
    (m ? botaoApagar('meta-apagar', m.id, 'Apagar esta meta') : ''),
    function () {
      const t = document.getElementById('mt-tipo').value === 'gastar' ? 'gastar' : 'juntar';
      const nome = document.getElementById('mt-nome').value.trim(), valor = lerValor('mt-valor');
      if (!nome) return oferecerDesfazer('Falta o nome da meta.', null);
      if (!valor) return oferecerDesfazer('A meta precisa de um valor maior que zero.', null);
      const nova = { id: m ? m.id : 'm' + id(), tipo: t, nome: nome, centavos: valor };
      if (t === 'gastar') { nova.categoria = document.getElementById('mt-cat').value; nova.periodo = META_PERIODOS[document.getElementById('mt-periodo').value] ? document.getElementById('mt-periodo').value : 'mes'; }
      else nova.guardado = document.getElementById('mt-guardado').value.trim() === '' ? (m && m.guardado) || 0 : lerValor('mt-guardado');
      mudarMetas(m ? 'Meta salva' : 'Meta criada', function (lista) {
        const i = lista.findIndex(function (x) { return x.id === nova.id; });
        if (i >= 0) lista[i] = nova; else lista.push(nova);
      });
    }, m ? 'Salvar' : 'Criar meta');
  if (m) {
    document.getElementById('mt-nome').value = m.nome;
    document.getElementById('mt-valor').value = (m.centavos / 100).toFixed(2).replace('.', ',');
    if (m.tipo === 'juntar' && m.guardado) document.getElementById('mt-guardado').value = (m.guardado / 100).toFixed(2).replace('.', ',');
  }
}
function guardeiNaMeta(id) {
  const m = metasDaPessoa().find(function (x) { return x.id === id; });
  if (!m) return;
  abrirForm('Guardei em ' + m.nome, campoValor('mt-mais', 'Quanto guardou agora') +
    '<p class="frase">Soma ao que já está guardado. Não sai do Sobrou: é dinheiro que continua seu, só separado.</p>',
    function () {
      const v = lerValor('mt-mais');
      if (!v) { fecharFolhas(); return; }
      mudarMetas('Guardou ' + dinheiro(v) + ' em ' + m.nome, function (lista) {
        const x = lista.find(function (y) { return y.id === id; });
        if (x) x.guardado = (Math.round(Number(x.guardado) || 0)) + v;
      });
    }, 'Guardar');
}

/* v80: kpiPainel (os 4 números do topo) e contasPainel (o anel "Contas do mês") saíram com o Painel novo:
   o "Por gosto" virou o resumo de "Para onde foi", e as contas ficam em Contas e no Início. */


/** Quanto já tinha saído até cada dia do período (a soma corre). */
function acumuladoEntre(de, ate, parar) {
  const dias = [];
  for (let d = de; d <= ate; d = diaSeguinte(d)) dias.push(d);
  const por = {}, umDia = de === ate;   // v67: o ritmo de um dia só bate com o "Sobrou hoje"
  lancamentosVistos().forEach(function (l) { if (l.tipo === 'saida' && l.data >= de && l.data <= ate && !(umDia && l.conta)) por[l.data] = (por[l.data] || 0) + l.centavos; });
  let soma = 0;
  return dias.map(function (d) { soma += por[d] || 0; return { data: d, v: soma, futuro: !!(parar && d > parar) }; });
}

/* O ritmo: a soma do que saiu dia a dia neste período e no anterior, no mesmo gráfico. Linhas
   retas entre os dias: a curva arredondada do modelo azul inventa picos que não houve. */
function ritmoPainel(P, A, atual, dentro, semAntes) {
  const h = hoje();
  const ag = acumuladoEntre(P.de, P.ate, atual ? h : null), an = acumuladoEntre(A.de, A.ate);
  const n = Math.max(ag.length, an.length);
  const temAntes = !semAntes && an.length > 0 && an[an.length - 1].v > 0;   // v80: a mesma regra do herói
  const maior = Math.max(1, ag[ag.length - 1].v, temAntes ? an[an.length - 1].v : 0);
  // v57: no PC o ritmo mora num cartão de meia largura e altura fixa (grade sem rolagem): o
  // desenho passa a ter a proporção do cartão (~5,8:1), senão encolhia para caber e ficava miúdo.
  const largo = !!(telaUnica && telaUnica.matches) || !!dentro, baixa = !dentro && largo && window.innerHeight < 760;
  // v80: dentro do herói (PC) o desenho tem a proporção da metade direita do herói
  const W = dentro ? 560 : baixa ? 560 : largo ? 820 : 380, H = dentro ? 150 : baixa ? 74 : largo ? 100 : 210, d = 14,
    // v80: a margem do eixo cresce com o maior rótulo ("R$ 6.189" não cabia em 46px e era cortado)
    e = Math.max(largo ? 54 : 58, 16 + 7 * dinheiro(Math.round(maior / 100) * 100).replace(',00', '').length), t = largo ? 10 : 16, b = largo ? 22 : 30;
  const X = function (i) { return e + (n > 1 ? i * (W - e - d) / (n - 1) : 0); };
  const Y = function (v) { return t + (H - t - b) * (1 - v / maior); };
  const linha = function (pts) { return pts.map(function (p, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p.v).toFixed(1); }).join(' '); };
  const vistos = ag.filter(function (p) { return !p.futuro; });
  let grade = '';
  [0, 0.5, 1].forEach(function (f) {
    const y = Y(maior * f).toFixed(1);
    grade += '<line x1="' + e + '" x2="' + (W - d) + '" y1="' + y + '" y2="' + y + '" class="pn-r-grade"></line>' +
      '<text x="' + (e - 8) + '" y="' + (Number(y) + 4) + '" text-anchor="end" class="pn-r-eixo">' + dinheiro(Math.round(maior * f / 100) * 100).replace(',00', '') + '</text>';
  });
  const rotX = function (i) {
    // O eixo conta os dias do período (1, 2, 3...): o anterior pode ter um dia a mais.
    const dt = (ag[i] || an[i] || {}).data;
    if (!dt) return '';
    return pnPeriodo === 'semana' ? SEM_CURTA[dataDe(dt).getDay()] : pnPeriodo === 'mes' ? String(i + 1) : pnPeriodo === 'ano' ? dataCurta(dt) : String(diaDe(dt));
  };
  let eixo = '';
  const marcas = pnPeriodo === 'semana' ? ag.map(function (_, i) { return i; }) : [0, Math.floor((n - 1) / 2), n - 1];
  marcas.forEach(function (i) { eixo += '<text x="' + X(i).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" class="pn-r-eixo">' + rotX(i) + '</text>'; });
  const ult = vistos.length - 1;
  let balao = '', frase = '';
  if (ult >= 0) {
    const pa = an[Math.min(ult, an.length - 1)], va = pa ? pa.v : 0, vh = vistos[ult].v;
    balao = '<line x1="' + X(ult).toFixed(1) + '" x2="' + X(ult).toFixed(1) + '" y1="' + Y(vh).toFixed(1) + '" y2="' + (H - b) + '" class="pn-r-guia"></line>' +
      '<circle cx="' + X(ult).toFixed(1) + '" cy="' + Y(vh).toFixed(1) + '" r="5" class="pn-r-ponto"></circle>';
    frase = (atual ? 'Até hoje' : 'No período') + ' saiu <b>' + dinheiro(vh) + '</b>' + (temAntes && va
      ? '; ' + esc(A.passado) + ', até o mesmo ponto, <b>' + dinheiro(va) + '</b>.'
      : temAntes ? '. ' + esc(A.naPassado) + ' ainda não havia registro até esse ponto.'
      : semAntes ? '.'   // v80: o herói, logo ao lado, já diz por que não compara
      : '. ' + esc(A.passado.charAt(0).toUpperCase() + A.passado.slice(1)) + ' ainda não tem registro para comparar.');
  }
  return (dentro ? '<div class="pv-ritmo pn-ritmo"><div class="pn-cab"><h3 class="pv-ritmo-tit">O ritmo do que saiu</h3>' : '<section class="bloco pn-ritmo"><div class="pn-cab"><h2 class="pn-titulo">O ritmo do que saiu</h2>') +
    '<div class="pn-legenda"><span><i class="l-agora"></i>' + esc(P.este) + '</span>' + (temAntes ? '<span><i class="l-antes"></i>' + esc(A.passado.replace(/^o |^a /, '')) + '</span>' : '') + '</div></div>' +
    '<svg class="pn-r-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Soma do que saiu dia a dia, comparada com o período anterior">' + grade +
      (temAntes ? '<path d="' + linha(an) + '" class="pn-r-antes"></path>' : '') +
      (vistos.length ? '<path d="' + linha(vistos) + '" class="pn-r-agora"></path>' : '') + balao + eixo + '</svg>' +
    (frase ? '<p class="pn-frase">' + frase + '</p>' : '') + (dentro ? '</div>' : '</section>');
}

// ── Contas ───────────────────────────────────────────────────────────────────

function telaContas(n) {
  const mes = n.mes, h = hoje();
  /* v107: a lista é feita de VENCIMENTOS dentro do período, como o "Falta pagar" (contasDoCiclo), e não de uma linha por conta.
     Num período que pega dois dias 5, a conta paga escondia a seguinte ("falta 900" com "Tudo pago" embaixo); no semanal, a mesma
     conta saía em dois grupos. A que só vence depois vai para o grupo dela, para continuar editável. */
  const ci = cicloDe(h), atrasadas = contasAtrasadas(), ocorre = [], depois = [];
  contasVistas().forEach(function (c) {
    if (!cicloLigado()) { if (contaValeNoMes(c, mesDe(h))) ocorre.push({ c: c, mes: mesDe(h) }); return; }
    const ms = mesDe(ci.de) === mesDe(ci.ate) ? [mesDe(ci.de)] : [mesDe(ci.de), mesDe(ci.ate)];
    const no = ms.filter(function (m) { const v = vencimentoEm(c, m); return contaValeNoMes(c, m) && v >= ci.de && v <= ci.ate; });
    no.forEach(function (m) { ocorre.push({ c: c, mes: m }); });
    if (no.length || atrasadas.some(function (x) { return x.conta.id === c.id; })) return;
    const m = vencimentoEm(c, mesDe(ci.ate)) > ci.ate ? mesDe(ci.ate) : mesSeguinte(mesDe(ci.ate));
    if (contaValeNoMes(c, m)) depois.push({ c: c, mes: m, depois: true });
  });
  // v65 (25/11, a análise do vídeo dele): o que falta pagar vem primeiro; as pagas descem e recolhem.
  const quitadaJa = function (x) { return faltaDaConta(x.c, x.mes) === 0 ? 1 : 0; };
  const ordenadas = ocorre.concat(depois).sort(function (a, b) {
    if (quitadaJa(a) !== quitadaJa(b)) return quitadaJa(a) - quitadaJa(b);
    const va = vencimentoEm(a.c, a.mes), vb = vencimentoEm(b.c, b.mes);
    return cicloLigado() ? (va < vb ? -1 : va > vb ? 1 : 0) : a.c.dia - b.c.dia; });
  let linhas = '', linhasPagas = '', linhasDepois = '';
  /* 04/11: cada conta com o ícone dela, o prazo dito como prazo ("em 4 dias") e o
     "Paguei" debaixo do valor, à direita. Antes o botão flutuava no meio da linha e o
     quadradinho parecia uma caixa a marcar. Paga, o ícone vira o visto. */
  for (const x of ordenadas) {
    const c = x.c;
    // Na vista do dono, igual à v35. No Total e na vista de quem paga o resto, "paga" é
    // faltaDaConta = 0: a conta só fecha quando as duas partes estão pagas.
    const mes = x.mes;
    const papel = papelNaVista(c), pago = c.pagos && c.pagos[mes];
    const quitada = faltaDaConta(c, mes) === 0;
    const venc = mes + '-' + p2(Math.min(c.dia, diasNoMes(mes)));
    const atrasada = !quitada && venc < h;
    const valor = papel === 'dono' ? (pago ? pago.centavos : centavosDe(c)) : valorNaVista(c);
    const faltam = diasEntre(h, venc);
    const html = linhaHtml({
      icone: quitada ? 'certo' : iconeDoGasto(c.nome),
      cor: familiaDe(c.nome) || 'casa',
      titulo: tituloEditavel('editar-conta', c.id, esc(c.nome)),
      sub: quitada ? (pago && papel !== 'outro' ? 'Pago em ' + porExtensoData(pago.data) : 'Pago')
        : prefixoDoRepete(c, mes) + (papel === 'tudo' && pago ? 'Falta a parte de ' + nomeOutro(c)
        : atrasada ? 'Venceu dia ' + Number(venc.slice(8))
        : faltam === 0 ? 'Vence hoje' : faltam === 1 ? 'Vence amanhã' : 'Vence dia ' + Number(venc.slice(8)) + ' · em ' + faltam + ' dias'),
      extra: (quitada ? '' : linhaDivisao(c, mes)) + marcaAparelho(c),
      acaoDireita: papel === 'outro' ? botao('outro-pagou', c.id + '|' + mes, quitada ? 'Desfazer' : 'Paguei', quitada)
        : papel === 'tudo' && pago && !quitada && vagaDoOutro(c) ? botao('outro-pagou', c.id + '|' + mes, 'Paguei')
        : pago ? botao('despagar', refDePagar(c, mes), 'Desfazer', true) : botao(acaoDePagar(c, mes), refDePagar(c, mes), 'Paguei'),
      centavos: valor,
      classes: 'conta-linha ' + (atrasada ? 'atrasada ' : '') + (quitada ? 'fraca recolhida' : '')
    });
    if (quitada) linhasPagas += html; else if (x.depois) linhasDepois += html; else linhas += html;
  }

  const jaTemBotao = {};
  // Só a mais antiga de cada conta pode ser dispensada: dispensar move o `desde`, e numa
  // mais nova levaria junto as anteriores sem ninguém ter pedido.
  const linhasAtrasadas = atrasadas.map(function (x) {
    const primeira = !jaTemBotao[x.conta.id];
    jaTemBotao[x.conta.id] = true;
    return linhaHtml({
      icone: iconeDoGasto(x.conta.nome),
      cor: familiaDe(x.conta.nome) || 'casa',
      titulo: tituloEditavel('editar-conta', x.conta.id, esc(x.conta.nome)),
      extra: linhaDivisao(x.conta, x.mes),
      sub: 'De ' + nomeDoMes(x.mes) + ' · venceu ' + porExtensoData(x.venc),
      acaoDireita: botao(acaoDePagar(x.conta, x.mes), x.conta.id + '|' + x.mes, 'Paguei') +
        (primeira && papelNaVista(x.conta) !== 'outro' ? botao('dispensar-conta', x.conta.id + '|' + x.mes, 'Não devo', true) : ''),
      centavos: x.centavos,
      classes: 'conta-linha atrasada '
    });
  }).join('');

  // 07/11: no computador, a próxima conta ao lado da faixa azul, como no Início.
  // v107: a que venceu há mais tempo vem primeiro, também a de antes do salário (o cartão dizia Energia com o Aluguel mais atrasado)
  const doCiclo = contasDoCiclo(), velha = atrasadas[0], prox = velha ? { c: velha.conta, mes: velha.mes, venc: velha.venc, centavos: velha.centavos } : doCiclo[0];
  let proxHtml = '';
  if (prox) {
    const dd = diasEntre(h, prox.venc);
    proxHtml = '<section class="bloco c-prox so-pc"><span class="rotulo">' + (dd < 0 ? 'Passou do dia' : 'Próxima a vencer') + '</span>' +
      '<div class="c-prox-linha"><b>' + esc(prox.c.nome) + '</b><b>' + dinheiro(prox.centavos) + '</b></div>' +
      '<small>' + (dd < 0 ? 'Era ' + dataCurta(prox.venc) + ' · há ' + quantosDias(-dd) : dd === 0 ? 'Vence hoje' : dd === 1 ? 'Vence amanhã' : 'Vence em ' + quantosDias(dd) + ' · dia ' + Number(prox.venc.slice(8))) + '</small>' +
      '<button class="btn contorno" data-acao="' + acaoDePagar(prox.c, prox.mes) + '" data-ref="' + esc(refDePagar(prox.c, prox.mes)) + '">Paguei ' + esc(prox.c.nome) + '</button></section>';
  }
  // v81 (L1.7): "Falta pagar" é o MESMO número no Início e aqui (n.contasFalta, do calc). O que a pessoa
  // deve ("peguei") vem numa linha própria, "Dívidas", também nas duas telas.
  return '<div class="tela-grade contas"><section class="bloco he">' +
      '<span class="rotulo">Falta pagar</span>' +
      '<div class="numero-grande" data-falta-pagar="' + n.contasFalta + '">' + numeroGrande(n.contasFalta) + '</div>' +
      linhaDividas(n) +
      '<p class="frase">' + (ocorre.length ? doCiclo.length + ' de ' + ocorre.length + ' contas' : 'Nenhuma conta') + ' por pagar ' + (cicloLigado() ? 'até ' + dataCurta(n.ciclo.ate) : 'este mês') + '.' +
        (atrasadas.length === 1 ? (cicloLigado() ? ' Mais 1 vencida antes.' : ' Mais 1 de mês passado.') : atrasadas.length ? ' Mais ' + atrasadas.length + (cicloLigado() ? ' vencidas antes.' : ' de meses passados.') : '') + '</p>' +
      reguaDasContas(mes) +
    '</section>' +
    cartaoSugestao() +   // v82 (L2.2)
    proxHtml +
    '<section class="bloco c-todas" data-paginar=".lista-pag" data-chave="contas"><h2 class="secao"><span class="rotulo">Todas as contas</span>' +
      '<button class="btn pequeno" data-acao="nova-conta">Nova conta</button></h2>' +
      // v84 (12/12, achado do teste de uso, o "passo pro segundo, fica bugado" do dono): UMA lista paginada, em grupos.
      //  - "Já pagas" ficava fora da lista mas dentro da caixa: a paginação media a caixa inteira, nunca cabia nada
      //    (1 conta por página) e os números 1 2 3 iam parar debaixo das pagas, fora da tela.
      //  - "De meses passados" era uma caixa à parte que roubava uma coluna: "Todas as contas" ficava estreita, com
      //    3 cartões de ~115 px e o nome caindo letra por letra.
      // Agora as vencidas antes, as do mês e as pagas são grupos da mesma lista, cada um com o seu título (que nunca
      // fica sozinho no fim de uma página, a mesma regra do título de dia).
      (linhas || linhasPagas || linhasAtrasadas || linhasDepois ? (linhas || linhasAtrasadas || !linhasPagas ? '' : '<p class="vazio">Tudo pago ' + (cicloLigado() ? 'neste período' : 'este mês') + '.</p>') +
        '<div class="lista-pag grade-cartoes">' +
        (linhasAtrasadas ? '<h3 class="c-pagas-tit c-atras-tit">' + (cicloLigado() ? 'Venceram antes do ' + nomeDoPagamento() : 'De meses passados') + '</h3>' + linhasAtrasadas +
          (linhas ? '<h3 class="c-pagas-tit">' + (cicloLigado() ? 'Deste período' : 'Deste mês') + '</h3>' : '') : '') +
        linhas +
        (linhasDepois ? '<h3 class="c-pagas-tit">Depois deste período</h3>' + linhasDepois : '') +
        (linhasPagas ? '<h3 class="c-pagas-tit">Já pagas</h3>' + linhasPagas : '') + '</div>'
        : '<p class="vazio">Nenhuma conta fixa cadastrada. Comece pelas que se repetem todo mês: aluguel, luz, água, internet.</p>') +
    '</section>' + ladoDeContas() + '</div>';   // v82: L2.1 e L2.4 (Vai entrar, Cartões, Mais adiante e Metas)
}
/** v81 (L1.7): a dívida ("peguei", em aberto, a devolver no ciclo) numa linha própria, igual no Início e em Contas. */
function linhaDividas(n) {
  return n.euDevo ? '<p class="linha-dividas" data-dividas="' + n.euDevo + '">Dívidas <b>' + dinheiro(n.euDevo) + '</b></p>' : '';
}

// ── Pessoas ──────────────────────────────────────────────────────────────────

function telaPessoas(n) {
  const porPessoa = {};
  for (const e of emprestimosVistos()) {
    (porPessoa[e.pessoa] = porPessoa[e.pessoa] || []).push(e);
  }
  const nomes = Object.keys(porPessoa).sort();

  let corpo = '';
  for (const nome of nomes) {
    let linhas = '';
    for (const e of porPessoa[nome]) {
      const f = falta(e);
      const quitado = e.estado !== 'aberto' || f === 0;
      const atrasado = !quitado && e.prometida && e.prometida < hoje();
      const rotulo = e.direcao === 'emprestei' ? 'Emprestei' : 'Peguei';
      const sub = quitado
        ? (e.estado === 'perdoado' ? 'deixou pra lá' : 'quitado')
        // "venceu", a mesma palavra das Contas: duas palavras para o mesmo
        // estado obrigam-no a aprender duas vezes.
        : (e.prometida ? (atrasado ? 'venceu ' + porExtensoData(e.prometida) : 'para ' + porExtensoData(e.prometida)) : 'sem data marcada');
      // ⚠️ Os tres botoes de um emprestimo meu nao cabem ao lado da data: o
      // "Recebi" ficava sozinho e os outros dois caiam para uma terceira linha,
      // partidos e desiguais -- e e esta a linha que ele mais usa para cobrar.
      // Juntos numa linha propria cabem os tres (66+73+95 = 234 de ~262).
      const meu = e.direcao === 'emprestei';
      const umBotao = quitado ? '' : botao('devolvi', e.id, meu ? 'Recebi' : 'Paguei');
      const tresJuntos = (quitado || !meu) ? '' :
        umBotao + botao('lembrar', e.id, 'Lembrar') + botao('perdoar', e.id, 'Deixa pra lá', true);
      const editar = e.estado === 'perdoado' ? botao('reabrir', e.id, 'Reabrir', true) : '';
      linhas += linhaHtml({
        marca: 'transfer' + (quitado ? ' fraca' : ''),
        titulo: tituloEditavel('editar-emprestimo', e.id, rotulo + ' ' + dinheiro(e.centavos)),
        sub: sub,
        botoes: meu ? '' : umBotao,
        extra: tresJuntos + editar,
        centavos: quitado ? null : f,
        classes: (atrasado ? 'atrasada ' : '') + (quitado ? 'fraca' : '')
      });
    }
    corpo += '<div class="pessoa-cartao"><h2 class="secao"><span class="nome-pessoa">' + esc(nome) + '</span></h2>' + linhas + '</div>';
  }

  return telaCasa(n, corpo);
}

/* ── A ABA CASA (v69, 25/11; peça do estrategista dele, auditada) ─────────────────────────
   Pessoas virou Casa. A ordem é a do que a casa precisa saber: (a) como a CASA anda no mês,
   (b) o acerto das contas divididas, (c) quem é da casa, (d) empréstimos numa gaveta. O tutorial
   "Como o Vero trata empréstimo" saiu. Nenhum total é somado aqui: tudo vem do resumoEntre,
   do valorNaVista/faltaDaConta e das marcas de pagamento, como o resto do app. */
function naVista(v, fn) {
  const antes = verConta;
  verConta = v;
  try { return fn(); } finally { verConta = antes; }
}
/** O acerto do casal no mês: quanto cada um devia das contas divididas e quanto pagou. */
function acertoDoCasal(mes) {
  const pessoas = {}, ordem = [], pares = {};
  const p = function (k, nome) { if (!pessoas[k]) { pessoas[k] = { nome: nome, parte: 0, pagou: 0 }; ordem.push(k); } return pessoas[k]; };
  let n = 0, total = 0;
  S.contas.forEach(function (c) {
    if (!eDividida(c) || !contaValeNoMes(c, mes)) return;
    n++; total += c.total;
    const kd = c.vaga || minhaVaga(), ko = vagaDoOutro(c) || 'nome:' + semAcentoMin(nomeOutro(c));
    const d = p(kd, nomeDaVaga(kd) || 'Você'), o = p(ko, vagaDoOutro(c) ? (nomeDaVaga(ko) || nomeOutro(c)) : nomeOutro(c));
    d.parte += c.centavos; o.parte += c.total - c.centavos;
    if (c.pagos && c.pagos[mes]) d.pagou += c.pagos[mes].centavos;
    if (outroJaPagou(c, mes)) o.pagou += c.total - c.centavos;
    // 28/12: o acerto é entre as duas pessoas que dividem a conta; com três na casa, ele apontava a pessoa errada.
    const par = pares[[kd, ko].sort().join('|')] = pares[[kd, ko].sort().join('|')] || {};
    [[kd, d.nome, c.centavos, c.pagos && c.pagos[mes] ? c.pagos[mes].centavos : 0], [ko, o.nome, c.total - c.centavos, outroJaPagou(c, mes) ? c.total - c.centavos : 0]].forEach(function (x) {
      const q = par[x[0]] = par[x[0]] || { nome: x[1], parte: 0, pagou: 0 };
      q.parte += x[2]; q.pagou += x[3];
    });
  });
  const lista = ordem.map(function (k) { return pessoas[k]; });
  // Quem pagou além da sua parte tem a receber; a diferença é o acerto.
  const acertos = Object.keys(pares).map(function (k) {
    const dois = Object.keys(pares[k]).map(function (j) { return pares[k][j]; });
    const credor = dois.find(function (x) { return x.pagou > x.parte; }), devedor = credor ? dois.find(function (x) { return x !== credor; }) : null;
    return { credor: credor ? credor.nome : '', devedor: devedor ? devedor.nome : '', acerto: credor && devedor ? Math.min(credor.pagou - credor.parte, Math.max(0, devedor.parte - devedor.pagou)) : 0 };
  }).filter(function (x) { return x.acerto > 0; }).sort(function (a, b) { return b.acerto - a.acerto; });
  const maior = acertos[0] || { credor: '', devedor: '', acerto: 0 };
  const falta = lista.reduce(function (a, x) { return a + Math.max(0, x.parte - x.pagou); }, 0);
  return { contas: n, total: total, pessoas: lista, acertos: acertos, acerto: maior.acerto, credor: maior.credor, devedor: maior.devedor, falta: falta };
}
function telaCasa(n, corpo) {
  const mes = mesDe(hoje()), de = mes + '-01', h = hoje();
  // (a) a casa no mês: a vista Total, lida do resumoEntre
  // v107: no dia 1, "de 1 até hoje" virava a conta de UM dia, que deixa a conta fixa de fora, e a Casa discordava do Início
  const r = naVista('todos', function () { return resumoEntre(de, h === de ? somaDias(h, 1) : h); }), sob = r.entradas - r.saidas;
  const topo = '<section class="bloco he casa-topo">' +
    '<span class="rotulo">A casa em ' + nomeDoMes(mes) + '</span>' +
    '<div class="numero-grande">' + (sob < 0 ? '−' : sob > 0 ? '+' : '') + numeroGrande(Math.abs(sob)) + '</div>' +
    '<div class="v3-dois"><div><span>Entrou</span><b>+' + dinheiro(r.entradas) + '</b></div><div><span>Saiu</span><b>−' + dinheiro(r.saidas) + '</b></div></div>' +
    '<p class="frase">O que sobrou na casa, somando todo mundo, do dia 1 até hoje.</p></section>';
  // (b) o acerto das contas divididas
  const a = acertoDoCasal(mes);
  const acerto = '<section class="bloco casa-acerto"><h2 class="titulo-cartao">Contas divididas <small>· ' + nomeDoMes(mes) + '</small></h2>' +
    (a.contas ? a.pessoas.map(function (x) {
        return '<div class="ca-pessoa"><span class="pv-sigla">' + esc(siglaDe(x.nome)) + '</span><span class="ca-nome"><b>' + esc(x.nome) + '</b><small>parte ' + dinheiro(x.parte) + '</small></span>' +
          '<span class="pv-num"><small>Pagou</small><b>' + dinheiro(x.pagou) + '</b></span></div>';
      }).join('') +
      '<p class="ca-acerto">' + (a.acerto ? a.acertos.map(function (x) { return '<b>' + esc(x.devedor) + '</b> acerta <b>' + dinheiro(x.acerto) + '</b> com <b>' + esc(x.credor) + '</b>.'; }).join('<br>')
        : a.falta ? 'Ninguém deve ao outro. Ainda falta pagar <b>' + dinheiro(a.falta) + '</b> das contas divididas.' : 'Contas divididas em dia. Ninguém deve ao outro.') + '</p>'
      : '<p class="frase">Nenhuma conta dividida este mês. Ao cadastrar uma conta, marque "dividir" para ela aparecer aqui.</p>') + '</section>';
  // (c) quem é da casa: cada carteira, com o resumoEntre da vista dela
  const lista = carteiras();
  const quem = '<section class="bloco casa-quem"><h2 class="titulo-cartao">Quem é da casa</h2>' +
    (haContas() && lista.length ? lista.map(function (c) {
        const rc = naVista(c.id, function () { return resumoEntre(de, h === de ? somaDias(h, 1) : h); });
        return '<div class="pv-pessoa"><span class="pv-sigla">' + esc(siglaDe(c.nome)) + '</span>' +
          '<span class="pv-nome"><b>' + esc(c.nome) + '</b><small>' + (c.id === minhaVaga() ? 'você' : c.privada ? 'só a dona vê' : 'da casa') + '</small></span>' +
          '<span class="pv-num"><small>Entrou</small><b>' + dinheiro(rc.entradas) + '</b></span><span class="pv-num"><small>Saiu</small><b>' + dinheiro(rc.saidas) + '</b></span></div>';
      }).join('') + '<button class="btn pequeno fraco pv-convite" data-acao="convidar">Convidar alguém da casa</button>'
      : '<p class="frase">O Vero está só neste aparelho. Com uma conta, quem mora com você lança junto, cada um do seu celular.</p><a class="btn pequeno fraco pv-convite" href="#/ajustes">Criar conta</a>') + '</section>';
  // (d) empréstimos: uma gaveta; fechada quando está tudo zerado, com o total na linha quando não
  const aberto = n.aReceber > 0 || n.euDevo > 0;
  const fechados = S.emprestimos.filter(function (e) { return e.estado !== 'aberto' || falta(e) === 0; });
  const voltou = fechados.filter(function (e) { return e.direcao === 'emprestei' && e.estado !== 'perdoado'; }).reduce(function (x, e) { return x + (e.centavos || 0); }, 0);
  const gaveta = '<details class="bloco casa-gaveta"' + (aberto ? ' open' : '') + '><summary><span>Empréstimos</span><small>' +
      (aberto ? (n.aReceber ? 'a receber ' + dinheiro(n.aReceber) : '') + (n.aReceber && n.euDevo ? ' · ' : '') + (n.euDevo ? 'você deve ' + dinheiro(n.euDevo) : '') : 'nada em aberto') + '</small></summary>' +
    '<div class="cg-corpo">' +
      '<div class="cg-nums"><div><span>Têm a devolver a você</span><b>' + dinheiro(n.aReceber) + '</b></div><div><span>Você deve</span><b>' + dinheiro(n.euDevo) + '</b></div></div>' +
      '<p class="frase">O que emprestou não entra no que sobrou até voltar; o que você deve já sai do que está livre.</p>' +
      '<div class="cg-botoes"><button class="btn" data-acao="novo-emprestimo" data-ref="emprestei">Emprestei a alguém</button>' +
        '<button class="btn" data-acao="novo-emprestimo" data-ref="peguei">Peguei com alguém</button></div>' +
      (corpo ? '<div class="grade-cartoes cg-pessoas">' + corpo + '</div>' : '') +
      (fechados.length ? '<p class="frase">' + fechados.length + ' ' + (fechados.length === 1 ? 'empréstimo fechado' : 'empréstimos fechados') + (voltou ? ', ' + dinheiro(voltou) + ' voltaram.' : '.') + '</p>' : '') +
    '</div></details>';
  return '<div class="tela-grade casa">' + topo + acerto + quem + gaveta + '</div>';
}

/* v59 (19/11, pedido dele: "arrume esse vazio com a máxima inteligência"). Lente: Stephen Few e
   Edward Tufte (espaço sem dado é defeito; enche-se com dado útil, não com enfeite) + o estudo de
   persona de 19/11 (a casa é de várias pessoas; o produto vai abrir para outras casas). Sem
   empréstimo, a tela responde três perguntas reais: QUEM é da casa (e como cada um anda no mês),
   COMO o Vero trata empréstimo (as regras que mexem no Sobrou, ditas sem jargão) e O QUE JÁ VOLTOU. */
function pessoasVazio() {
  const mes = mesDe(hoje()), de = mes + '-01', ate = hoje();
  const lista = carteiras();
  let casa;
  if (haContas() && lista.length) {
    casa = lista.map(function (c) {
      let e = 0, s = 0;
      S.lancamentos.forEach(function (l) {
        if ((l.vaga || minhaVaga()) !== c.id || l.data < de || l.data > ate) return;
        if (l.tipo === 'entrada') e += l.centavos; else s += l.centavos;
      });
      return '<div class="pv-pessoa"><span class="pv-sigla">' + esc(siglaDe(c.nome)) + '</span>' +
        '<span class="pv-nome"><b>' + esc(c.nome) + '</b><small>' + (c.id === minhaVaga() ? 'você' : c.privada ? 'só a dona vê' : 'da casa') + '</small></span>' +
        '<span class="pv-num"><small>Entrou</small><b>' + dinheiro(e) + '</b></span><span class="pv-num"><small>Saiu</small><b>' + dinheiro(s) + '</b></span></div>';
    }).join('') + '<button class="btn contorno pv-convite" data-acao="convidar">Convidar alguém da casa</button>';
  } else {
    casa = '<p class="pv-texto">O Vero está guardado só neste aparelho. Com uma conta, quem mora com você lança junto, cada um do seu celular.</p>' +
      '<a class="btn contorno pv-convite" href="#/ajustes">Criar conta</a>';
  }
  const regras = [
    ['Emprestei', 'O dinheiro saiu, mas <b>não entra no que sobrou</b> até voltar. Enquanto não volta, não é seu para gastar.'],
    ['Peguei', 'O que você deve <b>já sai do que está livre</b> no mês, para ninguém gastar o mesmo dinheiro duas vezes.'],
    ['Lembrar', 'Abre o WhatsApp com uma mensagem neutra. <b>Quem cobra é você</b>, nunca o app.'],
    ['Deixa pra lá', 'Para de esperar a volta, <b>sem culpa</b>. A saída fica registrada e dá para reabrir depois.']
  ].map(function (r, i) { return '<div class="pv-regra"><span class="pv-i">' + (i + 1) + '</span><span><b>' + r[0] + '</b><small>' + r[1] + '</small></span></div>'; }).join('');
  const fechados = S.emprestimos.filter(function (e) { return e.estado !== 'aberto' || falta(e) === 0; });
  // "Deixa pra lá" (perdoado) não voltou: não conta como dinheiro devolvido.
  const voltou = fechados.filter(function (e) { return e.direcao === 'emprestei' && e.estado !== 'perdoado'; }).reduce(function (a, e) { return a + (e.centavos || 0); }, 0);
  const historia = fechados.length
    ? '<p class="pv-texto"><b>' + fechados.length + '</b> ' + (fechados.length === 1 ? 'empréstimo fechado' : 'empréstimos fechados') + (voltou ? ', <b>' + dinheiro(voltou) + '</b> voltaram para vocês.' : '.') + '</p>'
    : '<p class="pv-texto">Nenhum empréstimo fechado ainda. Quando alguém devolver, a história fica aqui: quanto voltou e em quantos dias.</p>';
  return '<section class="bloco p-todas p-vazio">' +
    '<div class="pv-col"><h2 class="pv-tit">Quem é da casa <small>· ' + nomeDoMes(mes) + '</small></h2>' + casa + '</div>' +
    '<div class="pv-col"><h2 class="pv-tit">Como o Vero trata empréstimo</h2>' + regras + '</div>' +
    '<div class="pv-col"><h2 class="pv-tit">O que já voltou</h2>' + historia +
      '<p class="pv-dica">Nenhum empréstimo em aberto. Use os botões acima quando emprestar ou pegar dinheiro.</p></div>' +
  '</section>';
}

// ── Configurações ────────────────────────────────────────────────────────────

function linhaAjuste(titulo, sub, botoes) {
  return '<div class="ajuste"><div class="ajuste-texto">' + titulo + (sub ? '<small>' + sub + '</small>' : '') + '</div>' +
    (botoes ? '<div class="ajuste-botoes">' + botoes + '</div>' : '') + '</div>';
}
function blocoAjuste(titulo, html) {
  return '<section class="bloco"><h2 class="titulo-cartao">' + titulo + '</h2>' + html + '</section>';
}

function ajustesConta(c) {
  if (!c.disponivel) return blocoAjuste('Conta', '<p class="frase">Sem ligação com o servidor agora. Tudo o que lançar fica guardado neste aparelho.</p>');
  if (!c.entrou) {
    return blocoAjuste('Conta', linhaAjuste('Você está sem conta', 'Os dados ficam só neste aparelho. Com a conta, os lançamentos e as contas do mês aparecem em todos. Parcelas, metas e ajustes ficam em cada aparelho.', botao('conta', '', 'Entrar')));
  }
  if (!c.ligado) {
    return blocoAjuste('Conta', linhaAjuste('Falta a sua casa', esc(c.email || ''), botao('conta', '', 'Continuar')) +
      '<button class="btn fraco sair" data-acao="sair">Sair da conta</button>');
  }
  return blocoAjuste('Conta',
    linhaAjuste('E-mail', esc(c.email || 'Não informado')) +
    linhaAjuste('Seu nome', esc(c.nome), botao('alterar-nome', '', 'Alterar')) +
    linhaAjuste('Senha', 'Não precisa da senha antiga enquanto estiver conectado aqui.', botao('trocar-senha', '', 'Trocar')) +
    linhaAjuste('Sincronização', esc(c.estado), botao('sincronizar', '', 'Sincronizar')) +
    (c.naoAceitos ? linhaAjuste('Não foram aceitos', c.naoAceitos + (c.naoAceitos === 1 ? ' registro guardado' : ' registros guardados') + ' para você tentar de novo.', botao('recusados', '', 'Ver')) : '') +
    '<button class="btn fraco sair" data-acao="sair">Sair da conta neste aparelho</button>' +
    // Direito do titular (LGPD): apagar está à vista, mas com o peso visual mais baixo.
    '<button class="apagar-conta" data-acao="apagar-conta">Apagar minha conta</button>');
}

/* ⭐ Casa e carteiras (03/11): pessoas entram por convite, quantas forem; o dinheiro
   separa-se em carteiras. O convite vem DEPOIS de a pessoa já usar o app sozinha —
   é o momento em que já há valor a dividir (YNAB e Monarch fazem o mesmo). */
function ajustesCasa(c) {
  if (!c.ligado) return '';
  const pessoas = c.pessoas.map(function (p) {
    return linhaAjuste(esc(p.nome), [p.vaga === c.vaga ? 'Você' : 'Participa da casa', p.dono ? 'criou a casa' : ''].filter(Boolean).join(' · '));
  }).join('');
  // A carteira de cada pessoa diz de quem é: "Da casa" com nome de gente confundia (olho, 03/11).
  const donoDe = function (k) {
    const p = c.pessoas.find(function (x) { return x.vaga === k.id; });
    return p ? 'De ' + p.nome : '';
  };
  const carts = c.carteiras.map(function (k) {
    return linhaAjuste(esc(k.nome), k.id === c.vaga ? 'Sua carteira' : k.privada ? 'Só você vê' : esc(donoDe(k)) || 'Todos da casa veem',
      botao('carteira', k.id, 'Editar'));
  }).join('');
  return blocoAjuste('Sua casa',
    '<p class="frase">Quem você convidar vê e lança junto com você. Carteiras marcadas "Só você vê" ficam fora da vista dos outros.</p>' +
    pessoas +
    (c.codigo ? '<div class="ajuste"><div class="ajuste-texto">Convidar alguém<small>Manda um link pelo WhatsApp.</small>' +
      '<small class="sem-quebra">Código: <b class="codigo-casa-mini">' + esc(c.codigo) + '</b></small></div>' +
      '<div class="ajuste-botoes">' + botao('convidar', '', 'Convidar') + botao('copiar-convite', '', 'Copiar link') + '</div></div>' : '') +
    (c.souDono ? linhaAjuste('Código vazou?', 'Troque, e o link antigo deixa de abrir a casa.', botao('novo-codigo', '', 'Trocar código')) : '')) +
    blocoAjuste('Carteiras',
      '<p class="frase">Separe o dinheiro como fizer sentido para você: por pessoa ou pelo uso que ele tem.</p>' +
      carts +
      '<button class="btn fraco nova-carteira" data-acao="nova-carteira">+ Nova carteira</button>' +
      linhaAjuste('Mostrar no Início', contaVista() === 'todos' ? 'Tudo junto, de todas as carteiras' : 'Só a carteira ' + esc(nomeDaVista()),
        botao('escolher-conta', '', 'Mudar')));
}

function ajustesLimite(n) {
  const botoes = [0, 5, 10, 15, 20].map(function (p) {
    const ativo = Math.round(S.config.folga * 100) === p;
    return '<button class="periodo' + (ativo ? ' activo' : '') + '" data-acao="folga" data-ref="' + p + '" aria-pressed="' + ativo + '">' + p + '%</button>';
  }).join('');
  return blocoAjuste('Limite do dia',
    '<p class="frase">Antes de dividir o que sobrou pelos dias que faltam, o Vero guarda esta parte como folga. Vale neste aparelho.</p>' +
    '<div class="periodos cinco">' + botoes + '</div>' +
    '<p class="frase" style="margin-top:10px">Com esta folga, o limite de hoje é ' + dinheiro(n.limite) + '.</p>');
}

/* v74 · RESERVA: a gaveta automática. 0% é o padrão e não muda nada. v81 (revisão 2 de 05/12): saiu "colchão"
   (a meta do dono), saiu a fórmula ("entradas − saídas − contas − o que devo − reserva") e "ciclo" virou "período". */
function ajustesReserva(n) {
  const botoes = [0, 5, 10, 15, 20].map(function (p) {
    const ativo = reservaPct() === p;
    return '<button class="periodo' + (ativo ? ' activo' : '') + '" data-acao="reserva" data-ref="' + p + '" aria-pressed="' + ativo + '">' + p + '%</button>';
  }).join('');
  return blocoAjuste('Separar uma parte do que entra',
    '<p class="frase">O Vero separa esta parte de tudo o que entra no período e não a conta como dinheiro para gastar. As contas fixas já ficam de lado por conta própria. Com 0%, nada muda. Vale neste aparelho.</p>' +
    '<div class="periodos cinco">' + botoes + '</div>' +
    '<p class="frase" style="margin-top:10px">Separado neste período: ' + dinheiro(n.reserva) + '.</p>');
}
/** A reserva muda o livre: o limite congelado do dia foi feito com a conta antiga. */
function definirReserva(p) {
  S.config.reserva = Math.min(20, Math.max(0, Math.round(Number(p) || 0)));
  Object.keys(S.config).forEach(function (k) { if (k === 'limite' || k.indexOf('limite_') === 0) S.config[k] = null; });
  guardar();
}

/* ── v81 (L1.5/L1.6): "COMO VOCÊ RECEBE" no lugar do "Começo do mês" ──────────────────────────
   As mesmas escolhas do primeiro uso, numa folha própria (a caixa de pergunta do navegador saiu). Quem já tinha o
   ciclo ligado vê "Uma vez por mês, no 5º dia útil", que é o que o ciclo dele já fazia. */
const SEMANA_DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
function textoDoRecebe() {
  const r = recebe(), c = S.config.ciclo || {};
  if (r === 'dia') return 'Todo dia (por dia trabalhado)';
  if (r === 'varia') return 'Varia, sem dia certo';
  if (!cicloLigado()) return r === 'mes' ? 'Uma vez por mês · o Vero conta do dia 1 ao último' : r === 'semana' ? 'Toda semana · o Vero conta do dia 1 ao último' : 'Ainda não disse · o Vero conta do dia 1 ao último';
  const t = tipoDoCiclo();
  if (t === 'semanal') return 'Toda semana, ' + (SEMANA_DIAS[Number(c.semana) || 0] === 'sábado' || SEMANA_DIAS[Number(c.semana) || 0] === 'domingo' ? 'no ' : 'na ') + SEMANA_DIAS[Number(c.semana) || 0];
  if (t === 'quinzenal') { const d = (c.dias || [5, 20]); return 'Duas vezes por mês, dias ' + d[0] + ' e ' + d[1]; }
  return 'Uma vez por mês, ' + (t === 'dia' ? 'no dia ' + diaDe(diaCerto(mesDe(hoje()), c.dia)) : t === 'ultimo-util' ? 'no último dia útil' : 'no 5º dia útil');
}
const MODOS = { 'so-eu': 'Só eu', casa: 'A casa', trabalho: 'Eu e meu trabalho' };
/** A aba de baixo: "Casa" para quem divide (e para quem não disse, como sempre foi), "Pessoas" para quem usa só. */
function nomeDaAbaCasa() { return S.config.modo === 'so-eu' || S.config.modo === 'trabalho' ? 'Pessoas' : 'Casa'; }
function ajustesCiclo() {
  const lig = cicloLigado(), ci = cicloDe(hoje()), mensal = lig && cicloMensal(), prox = mesSeguinte(ci.mes);
  const nomeTipo = { 'quinto-util': '5º dia útil', dia: 'dia certo', 'ultimo-util': 'último dia útil' }[tipoDoCiclo()];
  const salario = function (mes) { return dataCurta(diaDoSalario(mes)) + (salarioCorrigido(mes) ? ' (corrigido à mão)' : ' (' + nomeTipo + ')'); };
  // 10 = o exemplo dele ("sentar com a minha mulher, dia 10"); muda-se na própria agenda.
  const diaContas = Math.min(28, Number((S.config.ciclo && S.config.ciclo.diaContas) || 10));
  const primeira = (mesDe(hoje()) + '-' + p2(diaContas)) >= hoje() ? mesDe(hoje()) + '-' + p2(diaContas) : mesSomado(mesDe(hoje()), 1) + '-' + p2(diaContas);
  return blocoAjuste('Como você recebe',
    '<p class="frase">O período do Vero acompanha o dia em que o seu dinheiro cai. Vale neste aparelho.</p>' +
    linhaAjuste('Como você recebe', textoDoRecebe() + (lig ? '. Este período: ' + ci.nome : ''), botao('recebe-mudar', '', 'Mudar')) +
    (mensal ? linhaAjuste('Pagamento deste mês', salario(ci.mes), botao('corrigir-salario', ci.mes, 'Corrigir', true)) +
      linhaAjuste('Próximo pagamento', salario(prox), botao('corrigir-salario', prox, 'Corrigir', true)) : '') +
    linhaAjuste('Quem usa', MODOS[S.config.modo] || 'Ainda não disse', botao('quem-usa-mudar', '', 'Mudar')) +
    (lig ? linhaAjuste('Dia de sentar e pagar as contas', 'Dia ' + diaContas + ', todo mês, na sua agenda', botaoAgenda(linkAgenda('Sentar e pagar as contas', primeira, 'RRULE:FREQ=MONTHLY;BYMONTHDAY=' + diaContas))) : ''));
}
/** A escolha de "Como você recebe" em uma palavra (o valor do select). */
function escolhaDoRecebe() {
  const r = recebe();
  if (r === 'dia' || r === 'varia') return r;
  if (!cicloLigado()) return r === 'semana' ? 'semana' : r === 'mes' ? 'mes-1' : '';
  return { semanal: 'semana', quinzenal: 'quinzena', dia: 'mes-dia', 'ultimo-util': 'mes-ultimo', 'quinto-util': 'mes-quinto' }[tipoDoCiclo()];
}
function abrirRecebe() {
  const c = S.config.ciclo || {}, atual = escolhaDoRecebe() || 'mes-dia';
  const op = function (v, t) { return '<option value="' + v + '"' + (v === atual ? ' selected' : '') + '>' + t + '</option>'; };
  const dias = Array.isArray(c.dias) ? c.dias : [5, 20];
  abrirForm('Como você recebe',
    '<label class="campo"><span class="rotulo">O dinheiro cai</span><select id="rc-tipo">' +
      op('dia', 'Todo dia (por dia trabalhado)') + op('semana', 'Toda semana') + op('quinzena', 'Duas vezes por mês') +
      op('mes-dia', 'Uma vez por mês, num dia certo') + op('mes-quinto', 'Uma vez por mês, no 5º dia útil') + op('mes-ultimo', 'Uma vez por mês, no último dia útil') +
      op('mes-1', 'Uma vez por mês, mas contar do dia 1 ao último') + op('varia', 'Varia, não tem dia certo') + '</select></label>' +
    '<label class="campo" id="rc-campo-semana"><span class="rotulo">Em que dia da semana</span><select id="rc-semana">' +
      SEMANA_DIAS.map(function (d, i) { return '<option value="' + i + '"' + (i === (c.semana === undefined || c.semana === null || c.semana === '' ? 5 : Number(c.semana)) ? ' selected' : '') + '>' + d[0].toUpperCase() + d.slice(1) + '</option>'; }).join('') + '</select></label>' +
    '<label class="campo" id="rc-campo-dia"><span class="rotulo">Em que dia do mês</span><input type="number" id="rc-dia" inputmode="numeric" min="1" max="31" value="' + (Number(c.dia) || 5) + '"></label>' +
    '<label class="campo" id="rc-campo-dia2"><span class="rotulo">E o segundo dia</span><input type="number" id="rc-dia2" inputmode="numeric" min="1" max="31" value="' + (Number(dias[1]) || 20) + '"></label>' +
    '<p class="frase" id="rc-explica"></p>',
    function () {
      const t = document.getElementById('rc-tipo').value, n = function (i) { return Math.min(31, Math.max(1, Math.round(Number(document.getElementById(i).value) || 0))); };
      const antes = { recebe: S.config.recebe, ciclo: S.config.ciclo };
      definirRecebe(t, { semana: Number(document.getElementById('rc-semana').value) || 0, dia: n('rc-dia'), dia2: n('rc-dia2') });
      fecharFolhas(); desenhar();
      oferecerDesfazer('Pronto: ' + textoDoRecebe().toLowerCase(), function () {
        if (antes.recebe === undefined) delete S.config.recebe; else S.config.recebe = antes.recebe;
        if (antes.ciclo === undefined) delete S.config.ciclo; else S.config.ciclo = antes.ciclo;
        zerarLimites(); guardar(); desenhar();
      });
    });
  if (dias[0]) document.getElementById('rc-dia').value = atual === 'quinzena' ? dias[0] : (Number(c.dia) || 5);
  pintarCamposRecebe();
}
function pintarCamposRecebe() {
  const t = (document.getElementById('rc-tipo') || {}).value;
  if (!t) return;
  document.getElementById('rc-campo-semana').hidden = t !== 'semana';
  document.getElementById('rc-campo-dia').hidden = t !== 'mes-dia' && t !== 'quinzena';
  document.getElementById('rc-campo-dia2').hidden = t !== 'quinzena';
  document.querySelector('#rc-campo-dia .rotulo').textContent = t === 'quinzena' ? 'O primeiro dia' : 'Em que dia do mês';
  document.getElementById('rc-explica').textContent = {
    dia: 'O Vero conta do dia 1 ao último do mês e mostra o que sobra a cada dia.',
    semana: 'Cada período vai deste dia da semana até a véspera do próximo.',
    quinzena: 'Cada período vai de um pagamento até a véspera do outro.',
    'mes-dia': 'O mês do Vero começa no dia em que o dinheiro cai. Se cair num fim de semana, dá para corrigir o mês.',
    'mes-quinto': 'O Vero calcula o 5º dia útil (segunda a sexta, sem feriados nacionais).',
    'mes-ultimo': 'O Vero calcula o último dia útil do mês.',
    'mes-1': 'O mês do Vero vai do dia 1 ao último, como o calendário.',
    varia: 'O Vero conta do dia 1 ao último do mês. Sem dia certo, ele espera a entrada para fazer a conta.'
  }[t] || '';
}
function zerarLimites() { Object.keys(S.config).forEach(function (k) { if (k === 'limite' || k.indexOf('limite_') === 0) S.config[k] = null; }); }
/** Grava a resposta de "Como você recebe" (do primeiro uso ou de Ajustes). Muda o ciclo, então refaz o limite. */
function definirRecebe(t, x) {
  x = x || {};
  const antes = S.config.ciclo || {}, base = { corrigido: antes.corrigido || {}, diaContas: antes.diaContas || 10 };
  const ciclo = function (o) { S.config.ciclo = Object.assign({}, base, o); };
  if (t === 'dia') { S.config.recebe = 'dia'; ciclo({ ligado: false }); }
  else if (t === 'semana') { S.config.recebe = 'semana'; ciclo({ ligado: true, tipo: 'semanal', semana: Math.min(6, Math.max(0, Number(x.semana) || 0)) }); }
  else if (t === 'quinzena') {
    const a = Math.min(31, x.dia || 5), b = Math.min(31, x.dia2 || 20);   // 28/12: 30 e 31 valem (cicloDe já encurta no mês curto)
    S.config.recebe = 'quinzena'; ciclo({ ligado: true, tipo: 'quinzenal', dias: a === b ? (a > 15 ? [a - 15, a] : [a, a + 15]) : [Math.min(a, b), Math.max(a, b)] });
  }
  else if (t === 'mes-dia') { S.config.recebe = 'mes'; ciclo({ ligado: true, tipo: 'dia', dia: Math.min(31, Math.max(1, x.dia || 5)) }); }
  else if (t === 'mes-quinto') { S.config.recebe = 'mes'; ciclo({ ligado: true, tipo: 'quinto-util' }); }
  else if (t === 'mes-ultimo') { S.config.recebe = 'mes'; ciclo({ ligado: true, tipo: 'ultimo-util' }); }
  else if (t === 'mes-1') { S.config.recebe = 'mes'; ciclo({ ligado: false }); }
  else if (t === 'varia') { S.config.recebe = 'varia'; ciclo({ ligado: false }); }
  else return;
  zerarLimites();
  guardar();
}
function abrirQuemUsa() {
  const atual = S.config.modo || '';
  abrirForm('Quem usa o Vero',
    '<div class="escolhas">' + Object.keys(MODOS).map(function (k) {
      return '<button type="button" class="btn escolha' + (k === atual ? ' activo' : '') + '" data-acao="quem-usa" data-ref="' + k + '" aria-pressed="' + (k === atual) + '">' + MODOS[k] + '</button>';
    }).join('') + '</div>' +
    '<p class="frase">Muda o nome da aba de baixo: "Casa" para quem divide, "Pessoas" para quem usa só. "Eu e meu trabalho" fica guardado para separar o trabalho da casa numa versão próxima.</p>', null);
}
function definirModo(m) { if (MODOS[m]) { S.config.modo = m; guardar(); } }
/** Ligar ou desligar refaz o limite do dia: o congelado foi feito com o outro mês. */
function definirCiclo(ligar) {
  const antes = S.config.ciclo || {};
  S.config.ciclo = { ligado: !!ligar, corrigido: antes.corrigido || {}, diaContas: antes.diaContas || 10 };
  Object.keys(S.config).forEach(function (k) { if (k === 'limite' || k.indexOf('limite_') === 0) S.config[k] = null; });
  guardar();
}
/* v81 (L1.6): corrigir o dia do pagamento de um mês numa folha (era a caixa de pergunta do navegador, que o
   iPhone instalado mostra como janela solta e que nenhuma prova conseguia tocar). */
function corrigirSalario(mes) {
  const nome = MESES[Number(mes.slice(5, 7)) - 1];
  abrirForm('Pagamento de ' + nome,
    campoData('cs-data', 'Em que dia caiu (ou vai cair)', diaDoSalario(mes)) +
    '<p class="frase">Vale só para ' + nome + '. Nos outros meses o Vero continua calculando sozinho.</p>' +
    (salarioCorrigido(mes) ? '<button class="btn fraco" data-acao="salario-automatico" data-ref="' + mes + '">Voltar ao cálculo automático</button>' : ''),
    function () {
      const v = document.getElementById('cs-data').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || mesDe(v) !== mes) return oferecerDesfazer('Escolha um dia de ' + nome + '.', null);
      definirSalarioDoMes(mes, v);
      fecharFolhas(); desenhar();
    });
  const campo = document.getElementById('cs-data');
  campo.min = mes + '-01'; campo.max = mes + '-' + p2(diasNoMes(mes));
}
function definirSalarioDoMes(mes, data) {
  const c = S.config.ciclo || (S.config.ciclo = { ligado: true, corrigido: {} });
  c.corrigido = c.corrigido || {};
  if (!data) delete c.corrigido[mes]; else c.corrigido[mes] = data;
  zerarLimites();
  guardar();
}

function ajustesCategorias() {
  const linhas = S.categorias.slice().sort().map(function (c) {
    return linhaAjuste(esc(c), '', botao('editar-categoria', esc(c), 'Editar'));
  }).join('');
  // v99: gasto não tem cor por família; a legenda ensina as três cores que valem no app inteiro.
  const legenda = '<p class="frase" style="margin-top:4px">O desenho mostra a categoria. A cor mostra outra coisa:</p>' +
    '<div class="legenda-cor">' + [['entrou', 'Entrou'], ['gasto', 'Gasto'], ['alerta', 'Pede atenção']].map(function (f) { return '<span><svg class="lc-' + f[0] + '" aria-hidden="true"></svg>' + f[1] + '</span>'; }).join('') + '</div>';
  return blocoAjuste('Suas categorias', legenda +
    (linhas || '<p class="frase">Nenhuma ainda. As categorias padrão, como Mercado e Moradia, estão sempre disponíveis.</p>') +
    '<div style="margin-top:10px">' + botao('nova-categoria', '', 'Nova categoria') + '</div>');
}

function ajustesDados() {
  const ult = S.config.copia, semConta = !(window.veroLigado && window.veroLigado());
  return blocoAjuste('Seus dados',
    linhaAjuste('Baixar uma cópia', (ult ? 'Última em ' + comAno(ult) + '. ' : 'Nenhuma ainda. ') + 'Um arquivo para restaurar e as planilhas dos lançamentos e das contas fixas.', botao('copia', '', 'Baixar')) +
    linhaAjuste('Restaurar uma cópia', 'Só acrescenta o que falta. Nada é apagado nem trocado.', botao('restaurar', '', 'Restaurar')) +
    // v81 (L1.9): quem usa sem conta pode apagar o que está neste aparelho (com a cópia oferecida antes)
    (semConta ? linhaAjuste('Apagar os dados deste aparelho', 'Tira daqui tudo o que você lançou. Não volta: baixe uma cópia antes.', botao('apagar-aparelho', '', 'Apagar', true)) : ''));
}
function abrirApagarAparelho() {
  const n = S.lancamentos.length + S.contas.length + S.emprestimos.length + S.agenda.length;
  abrirForm('Apagar os dados deste aparelho',
    '<p class="frase">Isto apaga deste aparelho ' + (n === 1 ? '1 registro' : n + ' registros') + ' (lançamentos, contas, empréstimos e compromissos), as metas e os ajustes. <b>Não dá para desfazer.</b></p>' +
    '<p class="frase">Antes, baixe uma cópia: com ela você restaura tudo depois, aqui ou noutro aparelho.</p>' +
    '<button class="btn contorno" data-acao="copia" style="width:100%;margin-top:6px">Baixar uma cópia</button>' +
    '<button class="btn fraco apagar" data-acao="apagar-aparelho-ja" style="width:100%;margin-top:14px">Apagar tudo deste aparelho</button>', null);
}
/** Só para quem usa sem conta: com conta, os dados vivem no banco e "Sair" é o caminho. A aparência fica. */
function apagarAparelho() {
  if (window.veroLigado && window.veroLigado()) return;
  const tema = S.config.tema;
  S = estrutura({ config: { tema: tema } });
  try {
    localStorage.setItem(CHAVE, JSON.stringify(S));
    ['vero.semConta', 'vero.chat', 'vero.vista', 'vero.avisosVistos'].forEach(function (k) { localStorage.removeItem(k); });
  } catch (e) { /* segue em memória */ }
  fecharFolhas();
  location.hash = '#/inicio';
  if (typeof location.reload === 'function') location.reload(); else desenhar();
}

let pedidoInstalar = null;
function jaInstalado() {
  return !!((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone);
}
function ajustesAparelho() {
  const iphone = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
  const instalar = jaInstalado() ? linhaAjuste('Instalado neste aparelho', 'Abrindo pelo ícone, sem a barra do navegador.')
    : pedidoInstalar ? linhaAjuste('Instalar o Vero', 'Abre pelo ícone, como um aplicativo.', botao('instalar', '', 'Instalar'))
    : iphone ? linhaAjuste('Instalar o Vero', 'No Safari, toque em Compartilhar e depois em "Adicionar à Tela de Início".')
    : linhaAjuste('Instalar o Vero', 'No menu do navegador, procure "Instalar" ou "Adicionar à tela inicial".');
  // v79 (02/12, pedido dele: "no celular o modo de dia não está aparecendo"): o botão sol/lua só
  // existe no PC. Aqui a mesma escolha (S.config.tema, que já existia e não sai do aparelho), em
  // qualquer largura. O Automático continua a regra de sempre, pela hora: não muda o que ele vê.
  const tema = temaAgora();   // v89: só claro e escuro
  const aparencia = '<div class="aparencia" role="group" aria-label="Aparência">' + [['claro', 'Claro'], ['escuro', 'Escuro']].map(function (o) {
    return '<button type="button" class="aparencia-op' + (tema === o[0] ? ' activo' : '') + '" data-acao="tema-escolher" data-ref="' + o[0] + '" aria-pressed="' + (tema === o[0]) + '">' + o[1] + '</button>';
  }).join('') + '</div>';
  return blocoAjuste('Este aparelho',
    '<div class="ajuste ajuste-aparencia"><div class="ajuste-texto">Aparência<small>' + (tema === 'claro' ? 'Claro, a qualquer hora.' : 'Escuro, a qualquer hora.') + '</small></div>' + aparencia + '</div>' +
    linhaAjuste('Esconder os valores', 'Para abrir o app na rua. Tocar no olho, no alto da tela, faz o mesmo.', botao('ocultar', '', S.config.oculto ? 'Mostrar' : 'Esconder')) +
    // v81 (revisão de 05/12): a madrugada é escolha da pessoa e pode ser mudada aqui, não só na pergunta única.
    linhaAjuste('Lançar como ontem até as 5h', S.config.madrugada === 'sim' ? 'Ligado: das 0h às 5h o lançamento vai com a data de ontem.' : 'Desligado: a data é sempre a de hoje.',
      botao('madrugada-mudar', '', S.config.madrugada === 'sim' ? 'Desligar' : 'Ligar', S.config.madrugada !== 'sim')) +
    // v81 (L1.4): o microfone não liga sozinho. Quem quiser, liga aqui (desligado de fábrica).
    (reconhecedor() ? linhaAjuste('Começar a ouvir sozinho', S.config.ouvirAoAbrir ? 'Ligado: ao tocar no +, o microfone já começa a ouvir.' : 'Desligado: o microfone só ouve quando você toca nele.',
      botao('ouvir-ao-abrir', '', S.config.ouvirAoAbrir ? 'Desligar' : 'Ligar', !S.config.ouvirAoAbrir)) : '') +
    instalar +
    linhaAjuste('Versão ' + VERSAO, 'A versão nova costuma chegar sozinha.', botao('atualizar', '', 'Atualizar')));
}

/* ── v96 · F3 · "O QUE O VERO SABE DE VOCÊ" (18/12, RASCUNHO para ele decidir: tela nova é estrutura).
   Três camadas, como no manual da marca: FATOS (o que você disse), HÁBITOS (o que ele viu no uso) e JEITO NO MÊS
   APERTADO (só com prova: pelo menos 2 meses completos de uso). Cada item diz de onde veio. O que foi resposta
   tem "Esquecer" (com Desfazer), e a pergunta pode voltar. O que ele aprende sozinho diz isso e não tem botão.
   Lê só o que já existe; o que guarda (S.config) fica no aparelho. */
const NOME_RECEBE = { dia: 'Você recebe por dia trabalhado', semana: 'Você recebe toda semana', quinzena: 'Você recebe de 15 em 15 dias', mes: 'Você recebe uma vez por mês', varia: 'O dia em que você recebe varia' };
function nomeDaChave(k) { return String(k || '').replace(/^[nc]:/, '').replace(/^\w/, function (x) { return x.toUpperCase(); }); }
function horaDeLancar() {
  const d30 = somaDias(hoje(), -30), por = {};
  let n = 0;
  S.lancamentos.forEach(function (l) { if (l.em > 1e12 && l.data >= d30) { const h = new Date(l.em).getHours(); por[h] = (por[h] || 0) + 1; n++; } });
  if (n < 10) return null;
  const h = Object.keys(por).sort(function (a, b) { return por[b] - por[a]; })[0];
  return por[h] / n >= 0.25 ? Number(h) : null;
}
function mesesApertados() {
  const ls = lancamentosVistos(); if (!ls.length) return null;
  let primeiro = ls[0].data; ls.forEach(function (l) { if (l.data < primeiro) primeiro = l.data; });
  const meses = []; let m = mesSeguinte(mesDe(primeiro));
  while (m < mesDe(hoje()) && meses.length < 12) { meses.push(m); m = mesSeguinte(m); }
  if (meses.length < 2) return { completos: meses.length };
  const r = meses.map(function (mm) { const x = resumoEntre(mm + '-01', mm + '-' + p2(diasNoMes(mm))); return { mes: mm, aperto: x.saidas > x.entradas }; });
  const ap = r.filter(function (x) { return x.aperto; }).map(function (x) { return x.mes; });
  let fim = null;
  if (ap.length) {
    let a = 0, b = 0;
    ap.forEach(function (mm) {
      lancamentosVistos().forEach(function (l) { if (l.tipo === 'saida' && !l.conta && !l.prog && !l.emprestimo && mesDe(l.data) === mm) { if (diaDe(l.data) <= 15) a += l.centavos; else b += l.centavos; } });
    });
    const dia1 = a / 15, dia2 = b / Math.max(1, ap.reduce(function (t, mm) { return t + diasNoMes(mm) - 15; }, 0) / ap.length);
    if (dia1 > 0) fim = Math.round((dia2 - dia1) / dia1 * 100);
  }
  return { completos: meses.length, apertados: ap.length, fim: fim };
}
function oQueSabe() {
  const c = S.config, fatos = [], habitos = [], aperto = [];
  const item = function (texto, origem, esquecer, extra, rotuloBotao) { return { texto: texto, origem: origem, esquecer: esquecer || '', extra: extra || '', botao: rotuloBotao || 'Esquecer' }; };
  if (recebe()) fatos.push(item(NOME_RECEBE[recebe()], 'Você respondeu', 'recebe'));
  S.contas.filter(function (x) { return ehEntrada(x) && x.ativa !== false; }).slice(0, 3).forEach(function (x) {
    fatos.push(item(esc(x.nome) + ' cai perto do dia ' + x.dia + ', por volta de ' + semQuebra(dinheiro(x.centavos)), 'Está em "Vai entrar"', '', '<a class="btn pequeno fraco" href="#/contas">Ver</a>'));
  });
  if (c.madrugada === 'sim') fatos.push(item('Seu dia vira de madrugada: até as 5h, o lançamento vai como ontem', 'Você respondeu', 'madrugada'));
  if (c.custoTrabalho === 'sim') fatos.push(item('O transporte é custo do seu trabalho, e o Painel separa', 'Você respondeu', 'custo'));
  Object.keys(c.avisoAntes || {}).forEach(function (id) {
    const ct = S.contas.find(function (x) { return x.id === id; });
    if (ct) habitos.push(item(esc(ct.nome) + ' aparece no Início ' + c.avisoAntes[id] + ' dias antes de vencer', 'Você pediu', 'aviso:' + id));
  });
  const at = atalhosRepetidos().map(function (l) { return esc(String(l.nota).trim()); }).filter(Boolean).slice(0, 4);
  if (at.length) habitos.push(item('O de sempre: ' + at.join(', '), 'Vi nos seus lançamentos · aprende sozinho'));
  const h = horaDeLancar();
  if (h !== null) habitos.push(item('Você costuma lançar perto das ' + h + 'h', 'Vi nos seus lançamentos · aprende sozinho'));
  const fech = Object.keys(c.diasFechados || {}).length;
  if (fech) habitos.push(item(fech === 1 ? '1 dia confirmado sem gasto' : fech + ' dias confirmados sem gasto', 'Você respondeu', 'fechados'));
  const uma = Object.keys(c.foraVisto || {}).filter(function (k) { return c.foraVisto[k] === 'uma'; }).length;
  if (uma) habitos.push(item(uma === 1 ? '1 gasto fora do normal foi só daquela vez' : uma + ' gastos fora do normal foram só daquela vez', 'Você respondeu', 'umaVez'));
  (c.repeteNao || []).forEach(function (k) { habitos.push(item(esc(nomeDaChave(k)) + ' não é conta de todo mês', 'Você respondeu', 'repeteNao:' + k)); });
  (c.entradaNao || []).forEach(function (k) { habitos.push(item(esc(nomeDaChave(k)) + ' não é entrada de todo mês', 'Você respondeu', 'entradaNao:' + k)); });
  Object.keys(c.ignoradas || {}).forEach(function (k) {
    if (c.ignoradas[k].n >= IGNORADA_APOSENTA) habitos.push(item('Não pergunto mais: ' + esc(c.ignoradas[k].rotulo || 'uma pergunta'), 'Você deixou de lado ' + c.ignoradas[k].n + ' vezes', 'aposentada:' + k, '', 'Pode perguntar'));
  });
  const m = mesesApertados();
  if (!m || m.completos < 2) aperto.push(item('Ainda aprendendo', 'Preciso de pelo menos 2 meses completos de uso' + (m && m.completos ? ' (tenho ' + m.completos + ')' : '') + '. Aqui só entra o que tiver prova.'));
  else {
    aperto.push(item(m.apertados ? 'Em ' + m.apertados + ' de ' + m.completos + ' meses saiu mais do que entrou' : 'Nos ' + m.completos + ' meses completos, entrou mais do que saiu', 'Vi nos seus lançamentos'));
    if (m.apertados && m.fim !== null) aperto.push(item(m.fim <= -15 ? 'Nesses meses, o gasto por dia cai ' + Math.abs(m.fim) + '% na segunda metade' : m.fim >= 15 ? 'Nesses meses, o gasto por dia sobe ' + m.fim + '% na segunda metade' : 'Nesses meses, o gasto por dia fica parecido nas duas metades', 'Vi nos seus lançamentos (sem contas fixas)'));
  }
  aperto.push(item('Folga do limite por dia: ' + Math.round((typeof c.folga === 'number' ? c.folga : 0.1) * 100) + '%', 'Você pode mudar', '', '<a class="btn pequeno fraco" href="#/ajustes">Mudar</a>'));
  return { fatos: fatos, habitos: habitos, aperto: aperto };
}
function linhaSabe(it) {
  return linhaAjuste(it.texto, it.origem, it.esquecer ? botao('sabe-esquecer', it.esquecer, it.botao || 'Esquecer', true) : it.extra);
}
function telaSabe() {
  const s = oQueSabe(), vazio = '<p class="frase">Nada ainda. Cada pergunta que você responde aparece aqui.</p>';
  const n = s.fatos.length + s.habitos.length;
  return '<div class="sabe-tela"><p class="sabe-volta"><a href="#/ajustes">‹ Configurações</a></p>' +
    '<div class="aju-grade">' +
    blocoAjuste('O que o Vero sabe de você', '<p class="frase">' + (n ? 'Ele aprendeu ' + n + (n === 1 ? ' coisa' : ' coisas') + ' com o seu uso e com as suas respostas.' : 'Ele ainda está aprendendo.') +
      ' Nada disto vem de questionário. Fica só neste aparelho. "Esquecer" apaga, e a pergunta pode voltar.</p>' +
      (S.config.diasComResposta && S.config.diasComResposta.length ? '<p class="sabe-placar">Você respondeu em <b>' + diasRespondidos(14) + ' dos últimos 14 dias</b>. Uma pergunta deixada de lado 2 vezes não volta.</p>' : '')) +
    blocoAjuste('Fatos <small class="sabe-sub">o que você disse</small>', s.fatos.length ? s.fatos.map(linhaSabe).join('') : vazio) +
    blocoAjuste('Hábitos <small class="sabe-sub">o que ele viu no uso</small>', s.habitos.length ? s.habitos.map(linhaSabe).join('') : vazio) +
    blocoAjuste('Jeito no mês apertado <small class="sabe-sub">só com prova</small>', s.aperto.map(linhaSabe).join('')) +
    '</div></div>';
}
function esquecerSabe(ref) {
  const c = S.config, k = ref.split(':')[0], v = ref.slice(k.length + 1);
  comDesfazerCerebro('Esquecido. A pergunta pode voltar', function () {
    if (k === 'recebe') { delete c.recebe; delete c.perguntouDiaria; }
    else if (k === 'madrugada') delete c.madrugada;
    else if (k === 'custo') delete c.custoTrabalho;
    else if (k === 'aviso') { c.avisoAntes = Object.assign({}, c.avisoAntes); delete c.avisoAntes[v]; }
    else if (k === 'fechados') delete c.diasFechados;
    else if (k === 'umaVez') Object.keys(c.foraVisto || {}).forEach(function (id) { if (c.foraVisto[id] === 'uma') delete c.foraVisto[id]; });
    else if (k === 'repeteNao') c.repeteNao = (c.repeteNao || []).filter(function (x) { return x !== v; });
    else if (k === 'entradaNao') c.entradaNao = (c.entradaNao || []).filter(function (x) { return x !== v; });
    else if (k === 'aposentada') { c.ignoradas = Object.assign({}, c.ignoradas); delete c.ignoradas[v]; }
    guardar();
  });
}
function telaAjustes(n) {
  const c = window.veroConta ? window.veroConta() : { disponivel: false };
  // v83: o invólucro .aju-grade põe os cartões em duas colunas no PC (estilo.css, bloco v83); fora do PC é um bloco comum
  return '<div class="aju-grade">' + blocoAjuste('O que o Vero sabe de você', linhaAjuste('O que ele aprendeu com o seu uso e com as suas respostas',
      'Você vê, corrige e apaga. Fica só neste aparelho.', '<a class="btn pequeno fraco" href="#/sabe">Ver</a>')) + ajustesConta(c) + ajustesCasa(c) + ajustesCarteirasAqui() + ajustesCiclo() + ajustesAvisos() + ajustesLimite(n) + ajustesReserva(n) + ajustesCategorias() + ajustesDados() +
    (c.ligado && c.conversa ? blocoAjuste('Conversa com a IA', linhaAjuste('Mensagens guardadas neste aparelho', String(c.conversa), botao('apagar-conversa', '', 'Apagar'))) : '') +
    ajustesAparelho() +
    '<section class="bloco"><div class="sobre-vero">Vero</div><p class="frase">Feito pela SAS. O app calcula e os números são seus.</p></section></div>';
}

/** A folga muda o limite na hora: o congelado do dia foi feito com a folga antiga. */
function definirFolga(p) {
  S.config.folga = Math.min(0.5, Math.max(0, Number(p) / 100));
  S.config.folgaEscolhida = true;   // v106: 10% escolhido é resposta; 10% de fábrica não é
  Object.keys(S.config).forEach(function (k) { if (k === 'limite' || k.indexOf('limite_') === 0) S.config[k] = null; });
  guardar();
}

/** Renomear leva junto o que já foi lançado: o histórico não pode ficar com o nome velho. */
function renomearCategoria(antigo, novo) {
  S.categorias = S.categorias.filter(function (c) { return c !== antigo; });
  if (!CAT_SAIDA.concat(CAT_ENTRADA, S.categorias).includes(novo)) S.categorias.push(novo);
  S.lancamentos.forEach(function (l) { if (l.categoria === antigo) l.categoria = novo; });
  guardar();
}
/** Apagar tira da lista. O lançamento continua com o nome que tinha: o gasto existiu. */
function removerCategoria(nome) {
  S.categorias = S.categorias.filter(function (c) { return c !== nome; });
  guardar();
}
function novaCategoria() {
  abrirForm('Nova categoria', campoTexto('cat-nome', 'Nome', 'maxlength="28"'), function () {
    const nome = document.getElementById('cat-nome').value.trim();
    if (!nome) return;
    if (!CAT_SAIDA.concat(CAT_ENTRADA, S.categorias).includes(nome)) S.categorias.push(nome);
    guardar(); fecharFolhas(); desenhar();
  });
}
function editarCategoria(nome) {
  abrirForm('Editar categoria', campoTexto('cat-nome', 'Nome', 'maxlength="28"') +
    botaoApagar('apagar-categoria', nome, 'Apagar esta categoria'), function () {
    const novo = document.getElementById('cat-nome').value.trim();
    if (!novo || novo === nome) return fecharFolhas();
    comDesfazer('Categoria renomeada', function () { renomearCategoria(nome, novo); });
  });
  document.getElementById('cat-nome').value = nome;
}

function copiarCodigo(codigo, oque) {
  const pronto = function () { oferecerDesfazer((oque || 'Código') + ' copiado', null); };
  const falhou = function () { oferecerDesfazer('Não deu para copiar: ' + codigo, null); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(codigo).then(pronto, falhou);
  else falhou();
}
function enviarCodigo(codigo) {
  const texto = 'Entre comigo no Vero: ' + location.origin + location.pathname + ' . Crie a sua conta e use o código ' + codigo + '.';
  window.open('https://wa.me/?text=' + encodeURIComponent(texto), '_blank', 'noopener');
}
function instalarApp() {
  if (!pedidoInstalar) return;
  const p = pedidoInstalar;
  pedidoInstalar = null;
  p.prompt();
  desenhar();
}
function atualizarApp() {
  const recarregar = function () { location.reload(); };
  if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
    navigator.serviceWorker.getRegistration().then(function (r) { return r && r.update(); }).then(recarregar, recarregar);
  } else recarregar();
}

// ── folha de lançamento ──────────────────────────────────────────────────────

let digitos = '', emEdicao = null, categoriaEscolhida = false, valorDaFrase = false, tipoFolha = 'saida', dataLivre = true;
let naturezaFolha = 'necessario', naturezaEscolhida = false;

/** "gastei 50 de gasolina ontem" -> { centavos: 5000, nota: 'Gasolina', data: ontem }.
    Não tem IA e não custa nada: lançar precisa funcionar sem sinal.
    ⚠️ Sem lookbehind na expressão: um iPhone antigo recusaria o ficheiro inteiro. */
function lerFrase(texto, listaCarteiras) {
  let t = String(texto || '').replace(/\s+/g, ' ').trim(), data = hoje(), temData = false;
  if (/\banteontem\b/i.test(t)) { data = dataMais(-2); temData = true; t = t.replace(/\banteontem\b/gi, ' '); }
  else if (/\bontem\b/i.test(t)) { data = dataMais(-1); temData = true; t = t.replace(/\bontem\b/gi, ' '); }
  else if (/\bhoje\b/i.test(t)) { temData = true; t = t.replace(/\bhoje\b/gi, ' '); }

  /* v66 (25/11): "recebi 90 da corrida" já é uma ENTRADA. O verbo é lido aqui, antes de a
     descrição o apagar. Sem lookbehind: um iPhone antigo recusaria o arquivo inteiro. */
  const tipo = /(^|[^a-z\u00e0-\u00fa])(entrou|recebi|ganhei)([^a-z\u00e0-\u00fa]|$)/i.test(t) ? 'entrada' : '';

  /* v66: o nome de uma carteira da casa ("gasolina 50 da Ana") escolhe de quem é e sai da
     descrição. Nome inteiro, sem ligar para maiúsculas: "Ana" não casa dentro de "banana". */
  let vaga = '';
  const lista = listaCarteiras || carteiras();
  for (const c of lista) {
    const nome = String((c && c.nome) || '').trim();
    if (!nome) continue;
    const re = new RegExp('(^|[^a-z0-9\u00e0-\u00fa])' + nome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[^a-z0-9\u00e0-\u00fa]|$)', 'i');
    const m = re.exec(t);
    if (m) { vaga = c.id; t = t.slice(0, m.index) + m[1] + ' ' + t.slice(m.index + m[0].length); break; }
  }

  const marcaDia = /\b(?:no )?dia (\d{1,2})\b/i.exec(t);
  if (marcaDia) {
    const d = Number(marcaDia[1]), agora = hoje();
    let mes = d <= diaDe(agora) ? mesDe(agora) : mesSomado(mesDe(agora), -1);
    // v77: "dia 31" em 1º de dezembro é 31 de outubro (novembro não tem); antes o 31 virava o valor, R$ 31
    for (let i = 0; i < 2 && d <= 31 && d > diasNoMes(mes); i++) mes = mesSomado(mes, -1);
    if (d >= 1 && d <= diasNoMes(mes)) {
      data = mes + '-' + p2(d); temData = true;
      t = t.replace(marcaDia[0], ' ');
    }
  }

  const re = /(r\$\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:[,.](\d{1,2})(?!\d))?(\s*mil\b)?(\s*(?:reais|real|contos?|pilas?)\b)?/gi;
  let achado = null, m;
  while ((m = re.exec(t))) {
    const antes = t[m.index - 1], depois = t[m.index + m[0].length];
    // "90/90" é medida de pneu, não dinheiro.
    if (antes === '/' || depois === '/') continue;
    if (!achado || m[1] || m[5] || !(achado[1] || achado[5])) achado = m;
  }
  let centavos = 0;
  if (achado) {
    const inteiro = achado[2].replace(/\./g, '');
    // v77: "1,5 mil" é 1.500; antes o ",5" virava centavos e dava R$ 1.000,50
    const v = Math.round(Number(inteiro + '.' + (achado[3] || '0')) * (achado[4] ? 100000 : 100));
    if (v > 0 && v <= 99999999) {
      centavos = v;
      t = t.slice(0, achado.index) + ' ' + t.slice(achado.index + achado[0].length);
    }
  }

  let nota = t.replace(/\s+/g, ' ').trim().replace(/^(gastei|paguei|comprei|saiu|entrou|recebi|ganhei|foi)\s+/i, '');
  const solta = /^(de|do|da|dos|das|com|em|no|na|por|pra|para|o|a|os|as|um|uma)\s+/i;
  while (solta.test(nota)) nota = nota.replace(solta, '');
  nota = nota.replace(/\s+(de|do|da|com|em|no|na|por|pra|para)$/i, '').slice(0, 120);
  return { centavos: centavos, nota: nota ? nota[0].toUpperCase() + nota.slice(1) : '', data: data, temData: temData, tipo: tipo, vaga: vaga };
}

/** v66 abria de madrugada em "Ontem" para todo mundo (era o hábito do dono: 63% do que ELE lança entre
    0h e 4h é do dia que passou). v81 (L1.4): a data padrão é HOJE. Só quem disse "Sim" à pergunta da
    madrugada (S.config.madrugada === 'sim') lança como ontem até as 5h. */
function dataPadraoNova(hora) {
  const h = typeof hora === 'number' ? hora : new Date().getHours();
  return viraDeMadrugada() && h >= 0 && h < 5 ? dataMais(-1) : hoje();
}
/** v81 (revisão 2 de 05/12): UMA regra para a madrugada, em todo lugar (data padrão, cartão "Seu dia" e fala
    do Vero). De 0h a 4h59, "ontem" só para quem disse "Sim"; quem disse "Não" ou nunca respondeu vive o dia
    do calendário. Antes a fala tratava a madrugada como ontem para todo mundo e o cartão, para quem não
    respondeu: o herói contava o lanche da 01h20 como hoje e, logo abaixo, a fala e o cartão falavam de ontem. */
function viraDeMadrugada() { return S.config.madrugada === 'sim'; }
/* v81 (L1.4): o padrão da madrugada, nos dados da pessoa. Nas últimas 4 semanas, do que ela lançou entre 0h
   e 5h (pelo carimbo `em`), a maior parte foi datada como o dia anterior? Com pelo menos 5 lançamentos assim.
   [INCERTO no plano: "a maior parte" e 4 semanas são hipótese; a prova usa as 3 vidas.] */
const MADRUGADA_SEMANAS = 4, MADRUGADA_MIN = 5;
function padraoMadrugada() {
  const desde = Date.now() - MADRUGADA_SEMANAS * 7 * 86400000;
  let total = 0, ontem = 0;
  S.lancamentos.forEach(function (l) {
    if (!(l.em > 1e12) || l.em < desde) return;
    const d = new Date(l.em);
    if (d.getHours() >= 5) return;
    total++;
    if (l.data === iso(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1))) ontem++;
  });
  return { total: total, ontem: ontem, tem: total >= MADRUGADA_MIN && ontem * 2 > total };
}
/** A pergunta aparece UMA vez: de madrugada, na folha de lançar, para quem tem o padrão e ainda não respondeu. */
function pintarPerguntaMadrugada() {
  const caixa = document.getElementById('lancar-madrugada');
  if (!caixa) return;
  const h = new Date().getHours();
  const mostra = !emEdicao && !S.config.madrugada && h < 5 && padraoMadrugada().tem;
  caixa.hidden = !mostra;
  caixa.innerHTML = mostra ? '<p>Seu dia costuma virar de madrugada. Lançar como ontem até as 5h?</p>' +
    '<div class="pergunta-botoes"><button type="button" class="btn primario" data-acao="madrugada" data-ref="sim">Sim</button>' +
    '<button type="button" class="btn contorno" data-acao="madrugada" data-ref="nao">Não</button></div>' : '';
}
function responderMadrugada(r) {
  if (r !== 'sim' && r !== 'nao') return;
  const antes = S.config.madrugada;
  S.config.madrugada = r; guardar();
  if (!dataDaFolha && !emEdicao) { document.getElementById('lancar-data').value = dataPadraoNova(); pintarFichas(); }
  pintarPerguntaMadrugada();
  oferecerDesfazer(r === 'sim' ? 'De madrugada, o lançamento vai como ontem' : 'Certo: a data fica sempre hoje', function () {
    if (antes === undefined) delete S.config.madrugada; else S.config.madrugada = antes;
    guardar(); pintarPerguntaMadrugada();
  });
}
let tipoPelaFrase = false, donoAntesDaFrase = '';

function preencherDaFrase(texto) {
  const f = lerFrase(texto);
  if (f.centavos) { digitos = String(f.centavos); valorDaFrase = true; }
  else if (valorDaFrase) { digitos = ''; valorDaFrase = false; }
  document.getElementById('lancar-nota').value = f.nota;
  // v66: sem data dita na frase, fica a data padrão (v81: hoje; de madrugada, ontem só com o "Sim"), não "hoje" fixo.
  document.getElementById('lancar-data').value = f.temData ? f.data : (dataDaFolha || dataPadraoNova());
  // v66: "recebi/entrou/ganhei" liga o Entrou; se o verbo sair da frase, volta a Saiu.
  if (f.tipo === 'entrada') { if (tipoFolha !== 'entrada') { tipoFolha = 'entrada'; tipoPelaFrase = true; } }
  else if (tipoPelaFrase) { tipoFolha = 'saida'; tipoPelaFrase = false; }
  // v66: o nome de uma carteira escolhe o dono; se o nome sair da frase, volta o de antes.
  const donoSel = document.getElementById('lancar-dono');
  if (f.vaga && haContas() && donoSel) { if (!donoAntesDaFrase) donoAntesDaFrase = donoSel.value || '-'; donoSel.value = f.vaga; }
  else if (donoAntesDaFrase && donoSel) { if (donoAntesDaFrase !== '-') donoSel.value = donoAntesDaFrase; donoAntesDaFrase = ''; }
  if (!categoriaEscolhida) document.getElementById('lancar-categoria').value = categoriaParaNota(f.nota);
  if (!naturezaEscolhida) naturezaFolha = naturezaParaNota(f.nota, document.getElementById('lancar-categoria').value);
  pintarValor();
}

/** O que mais se repete, para repetir com um toque. Conta paga e empréstimo ficam de
    fora: têm botão próprio e mexem noutras coisas. */
function gastosFrequentes() {
  const porNota = {};
  const lista = lancamentosVistos().filter(function (l) {
    return l.tipo === 'saida' && String(l.nota || '').trim() && !l.conta && !l.emprestimo && !emprestimoDeOrigem(l);
  }).sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; });
  for (const l of lista) {
    const k = sinNorm(l.nota.trim());
    const g = porNota[k] || (porNota[k] = { vezes: 0 });
    g.vezes++;
    g.nota = l.nota.trim(); g.centavos = l.centavos; g.categoria = l.categoria || '';
  }
  return Object.keys(porNota).map(function (k) { return porNota[k]; })
    .filter(function (g) { return g.vezes >= 2; })
    .sort(function (a, b) { return b.vezes - a.vezes; })
    .slice(0, 4);
}

function pintarAtalhos(novo) {
  const caixa = document.getElementById('lancar-atalhos');
  const lista = novo ? gastosFrequentes() : [];
  caixa.hidden = !lista.length;
  caixa.innerHTML = lista.map(function (g, i) {
    return '<button class="atalho" data-acao="atalho" data-ref="' + i + '">' + esc(g.nota) + ' <b>' + dinheiro(g.centavos) + '</b></button>';
  }).join('');
}

function usarAtalho(i) {
  const g = gastosFrequentes()[Number(i)];
  if (!g) return;
  tipoFolha = 'saida'; tipoPelaFrase = false;   // 28/12: na folha em "Entrou", o almoço virava entrada
  digitos = String(g.centavos);
  valorDaFrase = false;
  document.getElementById('lancar-nota').value = g.nota;
  document.getElementById('lancar-categoria').value = g.categoria || categoriaSugerida(g.nota);
  categoriaEscolhida = !!g.categoria;
  pintarValor();
}

/** Falar em vez de digitar. Onde o navegador não ouve, o botão nem aparece. */
let ouvindo = null;
function reconhecedor() { return window.SpeechRecognition || window.webkitSpeechRecognition || null; }
function ouvir() {
  const R = reconhecedor(), dica = document.getElementById('frase-dica');
  if (!R) return;
  if (ouvindo) { ouvindo.stop(); return; }
  const rec = new R();
  rec.lang = 'pt-BR';
  rec.interimResults = false;
  rec.onresult = function (ev) {
    const texto = ev.results[0][0].transcript;
    document.getElementById('lancar-frase').value = texto;
    preencherDaFrase(texto);
    dica.textContent = 'Confira e toque em Saiu ou Entrou.';
  };
  rec.onerror = function (ev) {
    dica.textContent = ev.error === 'not-allowed' || ev.error === 'service-not-allowed'
      ? 'O microfone está bloqueado neste aparelho. Pode escrever a frase.'
      : 'Não ouvi direito. Tente de novo ou escreva a frase.';
  };
  rec.onend = function () {
    ouvindo = null;
    document.getElementById('lancar-microfone').classList.remove('ouvindo');
  };
  ouvindo = rec;
  document.getElementById('lancar-microfone').classList.add('ouvindo');
  dica.textContent = 'Ouvindo…';
  rec.start();
}

/** O resumo da noite (04/11): das 18h às 5h, a fala do Vero conta o dia numa frase.
    Calculado aqui, sem IA. Ganho primeiro e nunca castigo: quem leva bronca do app
    pára de olhar para ele (o "efeito avestruz" das finanças). v81 (revisão 2 de 05/12): antes das 5h
    conta o dia de ontem só para quem disse que o dia vira de madrugada (viraDeMadrugada); para o resto,
    é o dia de hoje, o mesmo do herói. */
function resumoDaNoite() {
  const agora = new Date(), h = agora.getHours();
  if (h >= 5 && h < 18) return null;
  const deOntem = h < 5 && viraDeMadrugada();
  const base = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() - (deOntem ? 1 : 0));
  const dia = iso(base), quando = deOntem ? 'Ontem' : 'Hoje';
  const vistos = lancamentosVistos(), dias = {}, doDia = vistos.filter(function (l) { return l.data === dia; });
  vistos.forEach(function (l) { dias[l.data] = 1; });   // v106: antes varria tudo de novo para cada dia da sequência
  if (!doDia.length) return quando + ' ainda não tem lançamento. Se entrou ou saiu alguma coisa, é só me contar aqui.';
  const r = resumoEntre(dia, dia), ficou = r.entradas - r.saidas;
  const curto = function (c) { return dinheiro(c).replace(/,00$/, ''); };

  // A semana: os seis dias antes deste, só os que têm lançamento.
  const outros = [];
  for (let i = 1; i <= 6; i++) {
    const d = iso(new Date(base.getFullYear(), base.getMonth(), base.getDate() - i));
    if (dias[d]) {
      const x = resumoEntre(d, d);
      outros.push(x.entradas - x.saidas);
    }
  }
  let seguidos = 1;
  while (seguidos < 60) {
    const d = iso(new Date(base.getFullYear(), base.getMonth(), base.getDate() - seguidos));
    if (!dias[d]) break;
    seguidos++;
  }
  const media = outros.length ? outros.reduce(function (a, v) { return a + v; }, 0) / outros.length : 0;
  let extra = '';
  if (ficou > 0 && outros.length >= 2 && outros.every(function (v) { return ficou > v; })) extra = 'Seu melhor dia da semana.';
  else if (ficou > 0 && outros.length >= 3 && ficou > media) extra = 'Acima da sua média da semana.';
  else if (seguidos >= 3) extra = quantosDias(seguidos) + ' seguidos lançando.';

  // Com os valores escondidos ele está na rua: a frase conta o dia sem número nenhum.
  if (S.config.oculto) {
    return (ficou > 0 ? quando + ' sobrou dinheiro.' : quando + ' você lançou ' + doDia.length + (doDia.length === 1 ? ' coisa.' : ' coisas.')) + (extra ? ' ' + extra : '');
  }
  let frase;
  if (!r.entradas) {
    const cat = {};
    doDia.forEach(function (l) { if (l.tipo === 'saida') { const c = categoriaDe(l) || 'Outros'; cat[c] = (cat[c] || 0) + l.centavos; } });
    const maior = Object.keys(cat).sort(function (a, b) { return cat[b] - cat[a]; })[0];
    frase = quando + ' saiu ' + curto(r.saidas) + (maior && maior !== 'Outros' ? ', a maior parte em ' + maior : '') + ', e não entrou nada.';
  } else if (ficou >= 0) {
    frase = quando + ' entrou ' + curto(r.entradas) + (r.saidas ? ' e sobrou ' + curto(ficou) + '.' : ' e nada saiu.');
  } else {
    frase = quando + ' entrou ' + curto(r.entradas) + ' e saiu ' + curto(r.saidas) + ', ' + curto(-ficou) + ' a mais do que entrou.';
  }
  // 17/11 Modo Recuperação: com o mês abaixo de zero, nada de "acima da média"; a fala orienta.
  // v81 (revisão de 05/12): o MESMO período e a mesma regra do herói (cicloDe + rendaJaEntrou + dias até o fim
  // do período). Antes era o mês do calendário: com ciclo semanal, o herói dizia "Esperando a entrada" e a fala,
  // logo abaixo, "Para empatar o mês". Num dia de hoje, perR é exatamente o entrou/saiu de calc().
  // Revisão 2 de 05/12: o período é SEMPRE o de hoje (o do herói), e os dias contam a partir de hoje. Quando a fala
  // conta ontem (madrugada com o "Sim") e o período virou à meia-noite, o período de ontem já acabou: nada de
  // "empatar" um período fechado com uma data que passou ("R$ 150 por dia até 6 dez" ao lado do herói zerado).
  // A fala conta o dia e diz que começou um período novo.
  const per = cicloDe(hoje());
  if (dia < per.de) return frase + ' Hoje começa ' + (oPeriodo() === 'o mês' ? 'um mês novo' : 'um período novo') + '.';
  const perR = resumoEntre(per.de, per.ate);
  const est = estadoDoDia(ficou, perR.entradas - perR.saidas, diasAteFimDoPeriodo(), rendaJaEntrou(perR));
  if (est && est.estado === 'recuperacao') return quando + ' entrou mais do que saiu, e isso já ajuda ' + oPeriodo() + '.';
  if (est && est.estado === 'contencao') return frase + ' Para empatar ' + oPeriodo() + ': ' + curto(est.metaDia) + ' por dia ' + ateOFimDoPeriodo() + '.';
  return frase + (extra ? ' ' + extra : '');
}

/** "Fale com o Vero" no Início (04/11): ele nem reparou que a conversa existia, porque
    na v15 era uma pílula fina com cara de busca. Agora é um cartão de conversa, com o
    microfone (ele opera por ditado) e três perguntas prontas para um toque. */
function conversaCartao() {
  // Sempre desenhado: o sync.js pode chegar depois do primeiro desenho, e o cartão sumia.
  const prontas = perguntasProntas();
  // v81 (L1.9): sem conta, a IA não responde. O cartão diz isso ANTES de a pessoa digitar.
  const pode = !!(window.veroPodePerguntar && window.veroPodePerguntar());
  // O revisor: "tem campo, microfone e chips: é cara de buscador". Conversa tem fala.
  let fala = pode ? 'Oi! Pergunte o que quiser sobre o que você lançou. Eu procuro nas datas e respondo.'
    : 'Com uma conta eu respondo sobre os seus lançamentos. Sem conta, tudo o mais funciona neste aparelho.';
  try {
    const hist = JSON.parse(localStorage.getItem('vero.chat') || '[]');
    const ultima = hist.filter(function (m) { return m.role === 'assistant'; }).pop();
    if (ultima && ultima.content) fala = ultima.content.length > 180 ? ultima.content.slice(0, 177) + '…' : ultima.content;
  } catch (e) {}
  const noite = resumoDaNoite();
  return '<section class="bloco conversa-vero">' +
    '<div class="conversa-cabeca"><span class="ico">' + icone('conversa') + '</span>' +
      '<div><h2 class="titulo-cartao">Fale com o Vero</h2><small>' + (pode ? 'Pergunte qualquer coisa sobre o que você lançou.' : 'Com uma conta eu respondo sobre os seus lançamentos.') + '</small></div></div>' +
    '<p class="fala-vero' + (noite ? ' noite' : '') + '" data-acao="perguntar">' +
      (noite ? '<small class="fala-quando">Resumo da noite</small>' + valorInteiro(esc(noite)) : valorInteiro(esc(fala))) + '</p>' +
    '<div class="conversa-campo">' +
      '<input type="text" id="ia-inicio" maxlength="500" autocomplete="off" placeholder="Pergunte aqui" aria-label="Sua pergunta ao Vero" value="' + esc(perguntaPendente) + '">' +
      (reconhecedor() ? '<button class="btn microfone" data-acao="ia-ouvir" aria-label="Falar a pergunta"><svg class="traco" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>' : '') +
      '<button class="btn acento" data-acao="ia-enviar">Perguntar</button>' +
    '</div>' +
    '<div class="conversa-prontas">' + prontas.map(function (q) {
      return '<button class="ficha-op" data-acao="ia-pronta" data-ref="' + esc(q) + '">' + esc(q) + '</button>';
    }).join('') + '</div>' +
  '</section>';
}

/* v81 (L1.9): a pergunta digitada sem conta não some. Antes o campo era limpo e a folha de entrar abria por
   cima: quem voltava tinha de escrever tudo de novo. Agora só se limpa quando a pergunta foi mesmo enviada;
   sem conta, ela fica guardada aqui (e no campo, mesmo depois de a tela redesenhar). */
let perguntaPendente = '';
function enviarPerguntaInicio(t) {
  const c = document.getElementById('ia-inicio');
  t = (t || (c && c.value) || '').trim();
  if (!t) { if (c) c.focus(); return; }
  const pode = !!(window.veroPodePerguntar && window.veroPodePerguntar());
  if (pode) { perguntaPendente = ''; if (c) c.value = ''; }
  else { perguntaPendente = t; if (c) c.value = t; }
  if (window.veroPerguntarJa) window.veroPerguntarJa(t);
}
/** v81 (L1.4): as perguntas prontas saem das categorias que a PESSOA mais usa, não da vida do dono. */
function perguntasProntas() {
  const desde = iso(new Date(Date.now() - 60 * 86400000)), soma = {};
  lancamentosVistos().forEach(function (l) {
    if (l.tipo !== 'saida' || l.conta || l.emprestimo || l.data < desde) return;
    const c = categoriaDe(l);
    if (c && c !== 'Outros') soma[c] = (soma[c] || 0) + 1;
  });
  // no meio da frase, "Mercado" vira "mercado"; sigla ("IPVA") e nome com maiúscula dentro ficam como estão
  const meio = function (c) { return /^[A-ZÀ-Ý][a-zà-ÿ]/.test(c) && !/[A-ZÀ-Ý]/.test(c.slice(1)) ? c[0].toLowerCase() + c.slice(1) : c; };
  const top = Object.keys(soma).sort(function (a, b) { return soma[b] - soma[a]; }).map(meio);
  return [top[0] ? 'Quanto gastei com ' + top[0] + ' este mês?' : 'Quanto gastei este mês?',
    'Quanto entrou esta semana?',
    top[1] ? 'Quando foi o último gasto com ' + top[1] + '?' : 'Qual foi o maior gasto do mês?'];
}

function ouvirPergunta() {
  const R = reconhecedor();
  if (!R) return;
  const rec = new R();
  rec.lang = 'pt-BR';
  rec.interimResults = false;
  rec.onresult = function (ev) { enviarPerguntaInicio(ev.results[0][0].transcript); };
  rec.start();
}

function opcoesCategoria() {
  function grupo(rotulo, lista) {
    if (!lista.length) return '';
    return '<optgroup label="' + rotulo + '">' + lista.map(function (c) {
      return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
    }).join('') + '</optgroup>';
  }
  return '<option value="">Sem categoria</option>' + grupo('Saiu', CAT_SAIDA) + grupo('Entrou', CAT_ENTRADA) +
    grupo('Suas categorias', S.categorias) + '<option value="__nova">Criar categoria…</option>';
}

/** Uma folha só para lançar e para corrigir. A categoria nunca é obrigatória:
    registar um gasto não pode passar de uma tela e poucos segundos. */
function abrirFolha(l) {
  esconderDesfazer();   // v81: a faixa da ação anterior não pode cobrir o "Lançar" (ver abrirForm)
  emEdicao = l ? l.id : null;
  digitos = l ? String(l.centavos) : '';
  const ligado = l && (l.emprestimo || l.conta || emprestimoDeOrigem(l));
  document.getElementById('lancar-titulo').textContent = l ? 'Corrigir lançamento' : 'Novo lançamento';
  tipoFolha = l ? l.tipo : 'saida';
  // A conta paga e o empréstimo têm o sentido deles: o tipo não se troca.
  document.getElementById('lancar-tipo').hidden = !!ligado;
  document.getElementById('lancar-nota').value = l ? (l.nota || '') : '';
  document.getElementById('lancar-categoria').innerHTML = opcoesCategoria();
  document.getElementById('lancar-categoria').value = l ? (l.categoria || categoriaSugerida(l.nota)) : '';
  document.getElementById('lancar-nova').value = '';
  document.getElementById('campo-nova').hidden = true;
  document.getElementById('campo-categoria').hidden = !!ligado;
  // A conta paga e o empréstimo seguem o dono deles: o livro não pode dizer outra coisa.
  document.getElementById('campo-dono').hidden = !haContas() || !!ligado;
  if (haContas()) document.getElementById('lancar-dono').innerHTML = opcoesDono(l ? (l.vaga || minhaVaga()) : donoPadrao());
  categoriaEscolhida = !!(l && l.categoria);
  // v46: o porquê e a ocasião. Na conta paga e no empréstimo não se perguntam.
  naturezaEscolhida = !!(l && l.natureza);
  naturezaFolha = l ? naturezaDe(l) : 'necessario';
  document.getElementById('campo-natureza').hidden = !!ligado;
  document.getElementById('campo-ocasiao').hidden = !!ligado;
  document.getElementById('lancar-ocasiao').value = l ? (l.ocasiao || '') : '';
  document.getElementById('lista-ocasioes').innerHTML = ocasioesRecentes().map(function (o) {
    return '<option value="' + esc(o) + '"></option>';
  }).join('');
  const data = document.getElementById('lancar-data');
  document.getElementById('lancar-apagar').hidden = !l;
  document.getElementById('lancar-apagar-escolha').hidden = true;   // v82: a pergunta da parcela nasce fechada
  // Esquecer de lançar é normal: o gasto de ontem entra com a data de ontem.
  data.value = l ? l.data : dataPadraoNova();
  tipoPelaFrase = false; donoAntesDaFrase = '';
  data.max = hoje();
  data.min = '';
  // v106: o dia do pagamento pode mudar de mês; corrigir() guarda de que mês é a conta, e ela continua paga.
  dataLivre = true;
  valorDaFrase = false;
  document.getElementById('campo-frase').hidden = !!l;
  document.getElementById('lancar-frase').value = '';
  // v81 (L1.5): a dica do primeiro lançamento, até a pessoa lançar a primeira saída
  document.getElementById('frase-dica').textContent = !l && !S.config.dicaVista && !S.lancamentos.some(function (x) { return x.tipo === 'saida'; })
    ? (telaUnica && telaUnica.matches
      // v84: no computador a dica fala de clique, não de toque, e cabe numa linha (empurrava o 0 do teclado para baixo do Lançar)
      ? 'Dica: digite o valor (o teclado do computador também serve) e clique em Lançar.'
      : 'Dica: digite o valor no teclado e toque em Lançar. Para corrigir depois, toque na linha.') : '';
  if (!l) avisoMicrofone();
  document.getElementById('lancar-microfone').hidden = !reconhecedor();
  pintarAtalhos(!l);
  abrirOnde(l);   // v82 (L2.3/L2.4): "Pago com" (só com carteira criada) e as parcelas do cartão
  pintarValor();
  pintarPerguntaMadrugada();
  document.getElementById('folha-lancar').hidden = false;
  abriuFolha(document.getElementById('folha-lancar'));
  /* v66 abria JÁ ouvindo (o hábito do dono, que lança por ditado). v81 (L1.4): a folha abre SEM ouvir;
     quem quiser liga "Abrir a folha ouvindo" em Ajustes (desligado de fábrica). Corre dentro do toque
     (o navegador só libera o microfone assim). Sem voz no aparelho, fica calado. */
  if (!l && S.config.ouvirAoAbrir) { try { ouvir(); } catch (e) { /* segue sem voz */ } }
}
/** v81 (revisão de 05/12): o aviso de que o microfone não abre mais sozinho (só para quem veio da v80). */
function avisoMicrofone() {
  const n = S.config.avisoMicrofone;
  if (typeof n !== 'number' || n >= AVISO_MICROFONE_VEZES || S.config.ouvirAoAbrir || !reconhecedor()) return false;
  S.config.avisoMicrofone = n + 1; guardar();
  document.getElementById('frase-dica').innerHTML = 'O microfone agora só ouve quando você toca nele. ' +
    '<button type="button" class="link-aviso" data-acao="ouvir-ao-abrir-ja">Abrir sempre ouvindo</button>';
  return true;
}
// v74: o "Faltou algo" do cartão Seu dia fixa o dia da folha, também para a voz.
let dataDaFolha = null;
function abrirLancar() { dataDaFolha = null; abrirFolha(null); }
function lancarNoDia(d) { abrirLancar(); dataDaFolha = d; document.getElementById('lancar-data').value = d; }

/** Pinta a folha inteira a partir do estado: o tipo, o valor, o botão e as fichas. */
function pintarValor() {
  const c = Number(digitos || '0'), saiu = tipoFolha === 'saida';
  document.getElementById('lancar-valor').innerHTML = numeroGrande(c, true);
  document.getElementById('lancar-valor').classList.toggle('zero', !c);
  document.getElementById('lancar-rotulo').textContent = saiu ? 'Quanto saiu' : 'Quanto entrou';
  document.getElementById('lancar-nota').placeholder = saiu ? 'Mercado, farmácia, lanche…' : 'Salário, venda, Pix…';
  document.getElementById('lancar-frase').placeholder = saiu ? 'Ou escreva: mercado 50 ontem' : 'Ou escreva: recebi 90 hoje';
  // v81 (decisão do dono, 04/12): a saída se marca pela FORMA e pelo SINAL, nunca por uma cor de culpa
  document.getElementById('lancar-valor').classList.toggle('com-sinal-saida', saiu && c > 0);
  document.querySelectorAll('#lancar-tipo [data-tipo]').forEach(function (b) {
    const ativo = b.dataset.tipo === tipoFolha;
    b.classList.toggle('activo', ativo);
    b.setAttribute('aria-pressed', ativo);
  });
  /* v64 (25/11, pedido dele: "o botão de saiu e entrou deve estar na cor estrategicamente pensada,
     o verde e o vermelho"). A cor é o MODO da folha: só o seletor e o botão de lançar. Nunca o
     saldo, o histórico ou o total (Olafsson & Pagel: saldo negativo afasta; a cor aqui diz a direção). */
  document.getElementById('folha-lancar').dataset.modo = tipoFolha;
  const ok = document.getElementById('lancar-confirmar');
  ok.dataset.lancar = tipoFolha;
  ok.disabled = c === 0;
  ok.textContent = emEdicao ? 'Salvar correção'
    : (saiu ? 'Lançar saída' : 'Lançar entrada') + (c ? ' de ' + dinheiroReal(c) : '');
  pintarFichas();
}

/* Categoria e dia em fichas de um toque (04/11): a lista suspensa e o calendário pediam
   dois toques e um olhar para dizer o que quase sempre é "hoje". O <select> e o <input>
   continuam por baixo como a fonte da verdade, e quem lê a folha não mudou. */
function pintarFichas() {
  fecharPerguntaConta();
  const sel = document.getElementById('lancar-categoria'), atual = sel.value;
  let lista = tipoFolha === 'saida' ? CAT_SAIDA.concat(S.categorias) : CAT_ENTRADA.slice();
  if (atual && atual !== '__nova' && !lista.includes(atual)) lista = [atual].concat(lista);
  document.getElementById('chips-categoria').innerHTML = lista.map(function (c) {
    return '<button type="button" class="ficha-op' + (c === atual ? ' activo' : '') + '" data-cat="' + esc(c) + '" aria-pressed="' + (c === atual) + '">' +
      (tipoFolha === 'saida' ? icone(iconeDoGasto(c)) : '') + esc(c) + '</button>';
  }).join('') + '<button type="button" class="ficha-op' + (atual === '__nova' ? ' activo' : '') + '" data-cat="__nova">+ Nova</button>';
  // A escolhida fica à vista: na correção, "Transporte" estava cortada na borda.
  // Depois do quadro: com a folha ainda escondida, as medidas dão zero.
  requestAnimationFrame(function () {
    const ativa = document.querySelector('#chips-categoria .activo');
    if (!ativa) return;
    const caixa = ativa.parentNode, x = ativa.offsetLeft - caixa.offsetLeft;
    if (x < caixa.scrollLeft || x + ativa.offsetWidth > caixa.scrollLeft + caixa.clientWidth) caixa.scrollLeft = Math.max(0, x - 40);
  });

  // v46: o porquê, só na saída. Dois botões e sempre um aceso: a pergunta custa um toque, ou nenhum.
  const campoNat = document.getElementById('campo-natureza');
  if (tipoFolha !== 'saida') campoNat.hidden = true;
  else if (!document.getElementById('campo-categoria').hidden) campoNat.hidden = false;
  document.getElementById('chips-natureza').innerHTML = [['necessario', 'Básico'], ['emocao', 'Gosto']].map(function (o) {
    const on = naturezaFolha === o[0];
    return '<button type="button" class="ficha-op nat-' + o[0] + (on ? ' activo' : '') + '" data-natureza="' + o[0] + '" aria-pressed="' + on + '">' + o[1] + '</button>';
  }).join('');

  const data = document.getElementById('lancar-data'), v = data.value, ontem = dataMais(-1);
  const qual = v === hoje() ? 'hoje' : v === ontem ? 'ontem' : 'outro';
  document.getElementById('chips-data').hidden = !dataLivre;
  document.getElementById('chips-data').innerHTML = [['hoje', 'Hoje'], ['ontem', 'Ontem'], ['outro', qual === 'outro' && v ? porExtensoData(v) : 'Outro dia']].map(function (d) {
    return '<button type="button" class="ficha-op' + (d[0] === qual ? ' activo' : '') + '" data-dia="' + d[0] + '" aria-pressed="' + (d[0] === qual) + '">' +
      (d[0] === 'outro' ? icone('agenda') : '') + d[1] + '</button>';
  }).join('');
  data.classList.toggle('escondido', dataLivre);
  pintarOnde(emEdicao ? S.lancamentos.find(function (x) { return x.id === emEdicao; }) : null);   // v82: segue o tipo (Pago com / Entrou em)
}
function fecharFolhas() {
  document.getElementById('folha-lancar').hidden = true;
  document.getElementById('folha-form').hidden = true;
  emEdicao = null;
  // v106: quem usa teclado ou leitor de tela volta para onde estava
  const volta = focoAntes; focoAntes = null;
  if (volta && volta.isConnected && volta.focus) volta.focus({ preventScroll: true });
}

/* v106 · Voltar do celular fechava o app (ou mudava de tela) com a folha aberta, e o digitado sumia. Ao abrir, a folha
   põe uma marca no histórico; Voltar gasta a marca e fecha a folha. Fechou sem salvar com algo escrito: a faixa oferece
   "Continuar", que reabre como estava (os campos continuam na página; só estavam escondidos). */
let focoAntes = null, mexeuNaFolha = false, digitosAoAbrir = '', enderecoDaMarca = '';
function folhaAberta() {
  return ['folha-lancar', 'folha-form'].map(function (i) { return document.getElementById(i); }).find(function (f) { return f && f.hidden === false; }) || null;
}
function temHistorico() { return typeof history !== 'undefined' && !!history.pushState && typeof location !== 'undefined'; }
function abriuFolha(folha, continuar) {
  if (!continuar) { mexeuNaFolha = false; digitosAoAbrir = digitos; }
  if (!focoAntes && document.activeElement && document.activeElement !== document.body && !(document.activeElement.closest && document.activeElement.closest('.folha'))) focoAntes = document.activeElement;
  if (folha.focus) folha.focus({ preventScroll: true });
  if (!temHistorico()) return;
  if (!(history.state && history.state.folha)) { try { history.pushState({ folha: 1 }, '', location.href); } catch (e) { return; } }
  enderecoDaMarca = location.href;
}
function fecharSemSalvar() {
  const folha = folhaAberta();
  if (!folha) return fecharFolhas();
  const lanca = folha.id === 'folha-lancar', edicao = emEdicao;
  const mexeu = lanca ? (edicao ? mexeuNaFolha || digitos !== digitosAoAbrir
      : !!(Number(digitos || '0') || document.getElementById('lancar-nota').value.trim()))
    : mexeuNaFolha && !!document.getElementById('form-ok') && !folha.querySelector('input[type="password"]');
  fecharPerguntaConta();
  fecharFolhas();
  if (!mexeu) return;
  pilhaDesfazer = [];
  mostrarDesfazer(lanca ? (edicao ? 'A correção não foi salva' : 'O lançamento não foi salvo') : 'Fechou sem salvar', function () {
    emEdicao = edicao;
    folha.hidden = false;
    abriuFolha(folha, true);
  });
  document.getElementById('desfazer-btn').textContent = 'Continuar';
}
if (temHistorico() && window.addEventListener) window.addEventListener('popstate', function (ev) {
  const naMarca = !!(ev.state && ev.state.folha);
  if (folhaAberta() && !naMarca) { enderecoDaMarca = ''; return fecharSemSalvar(); }
  // a marca de uma folha que já fechou não pode custar um toque a mais em Voltar
  const saiuDaMarca = !naMarca && enderecoDaMarca && location.href === enderecoDaMarca;
  enderecoDaMarca = '';
  if ((naMarca && !folhaAberta()) || saiuDaMarca) history.back();
});

/** A categoria que está na folha. Criar uma nova guarda-a para as próximas vezes. */
function categoriaDaFolha() {
  const v = document.getElementById('lancar-categoria').value;
  if (v !== '__nova') return v;
  const nova = document.getElementById('lancar-nova').value.trim();
  if (nova && !CAT_SAIDA.concat(CAT_ENTRADA, S.categorias).includes(nova)) S.categorias.push(nova);
  return nova;
}

// ── corrigir e apagar ────────────────────────────────────────────────────────

/** Um empréstimo fecha quando o devolvido cobre o valor, e reabre se uma correcção
    o deixar a descoberto. "Deixa pra lá" foi decisão dele e não muda sozinho. */
function reajustarEmprestimo(e) {
  if (!e || e.estado === 'perdoado') return;
  const devolvido = S.lancamentos
    .filter(function (l) { return l.emprestimo === e.id; })
    .reduce(function (a, l) { return a + l.centavos; }, 0);
  e.estado = devolvido >= e.centavos ? 'quitado' : 'aberto';
}

/** O lançamento nunca muda sozinho: o que está ligado a ele muda junto, senão a
    conta aparecia paga por um valor e o livro dizia outro. */
function aplicarEdicao(ref, mudancas) {
  const l = S.lancamentos.find(function (x) { return x.id === ref; });
  if (!l) return;
  const origem = emprestimoDeOrigem(l);
  Object.assign(l, mudancas);
  if (origem) {
    l.origem = origem.id;
    origem.centavos = l.centavos;
    origem.data = l.data;
    reajustarEmprestimo(origem);
  }
  if (l.emprestimo) reajustarEmprestimo(S.emprestimos.find(function (e) { return e.id === l.emprestimo; }));
  if (l.conta) {
    const c = S.contas.find(function (x) { return x.id === l.conta; });
    if (c && c.pagos) {
      Object.keys(c.pagos).forEach(function (m) {
        if (c.pagos[m].lanc === l.id) { c.pagos[m].centavos = l.centavos; c.pagos[m].data = l.data; }
      });
    }
  }
  guardar();
}

/** Apagar o lançamento que abriu um empréstimo apaga o empréstimo e as devoluções
    dele: sem o dinheiro que saiu, não há dívida nenhuma. */
/** v77: apagar a linha "Emprestei a..." leva o empréstimo e as devoluções; o aviso dizia só "Lançamento apagado". */
let textoDoApagado = 'Lançamento apagado';
function textoAoApagar(ref) {
  const l = S.lancamentos.find(function (x) { return x.id === ref; }), e = l && emprestimoDeOrigem(l);
  return !e ? 'Lançamento apagado' : S.lancamentos.some(function (x) { return x.emprestimo === e.id; }) ? 'Empréstimo e devoluções apagados' : 'Empréstimo apagado';
}
function removerLancamento(ref) {
  const l = S.lancamentos.find(function (x) { return x.id === ref; });
  if (!l) return;
  textoDoApagado = textoAoApagar(ref);
  const origem = emprestimoDeOrigem(l);
  S.lancamentos = S.lancamentos.filter(function (x) {
    return x.id !== ref && !(origem && x.emprestimo === origem.id);
  });
  if (origem) S.emprestimos = S.emprestimos.filter(function (e) { return e.id !== origem.id; });
  if (l.emprestimo) reajustarEmprestimo(S.emprestimos.find(function (e) { return e.id === l.emprestimo; }));
  if (l.conta) {
    const c = S.contas.find(function (x) { return x.id === l.conta; });
    if (c && c.pagos) {
      Object.keys(c.pagos).forEach(function (m) { if (c.pagos[m].lanc === l.id) delete c.pagos[m]; });
    }
    if (c && l.vaga && l.vaga !== c.vaga && l.vaga === vagaDoOutro(c)) {
      const mes = mesDoPagamento(l);
      c.outroPagou = (c.outroPagou || []).filter(function (m) { return m !== mes; });
    }
  }
  guardar();
}

/** ⚠️ Desfazer devolve só o que esta acção mudou. Voltar a fotografia inteira apagava do
    banco o que a outra pessoa lançou nos 7 segundos do aviso. */
function reporDe(antes) {
  const depois = JSON.stringify(S);
  return function () { reverter(JSON.parse(antes), JSON.parse(depois)); guardar(); desenhar(); };
}
function reverter(a, d) {
  for (const t of ['lancamentos', 'contas', 'emprestimos', 'agenda']) {
    const A = {}, D = {};
    (a[t] || []).forEach(function (x) { A[x.id] = x; });
    (d[t] || []).forEach(function (x) { D[x.id] = x; });
    Object.keys(Object.assign({}, A, D)).forEach(function (k) {
      if (JSON.stringify(A[k]) === JSON.stringify(D[k])) return;
      const atual = S[t].find(function (x) { return x.id === k; });
      if (A[k] && D[k]) {
        // v77: voltar só os campos que esta ação mudou. Repor a linha inteira apagava o que a outra pessoa
        // mudou nesses segundos; e o que ela apagou não volta por causa de um Desfazer de outra coisa.
        if (!atual) return;
        Object.keys(Object.assign({}, A[k], D[k])).forEach(function (c) {
          if (JSON.stringify(A[k][c]) === JSON.stringify(D[k][c])) return;
          if (A[k][c] === undefined) delete atual[c]; else atual[c] = A[k][c];
        });
      } else if (A[k]) { if (!atual) S[t].push(A[k]); }
      else S[t] = S[t].filter(function (x) { return x.id !== k; });
    });
  }
  const criadas = d.categorias.filter(function (c) { return !a.categorias.includes(c); });
  S.categorias = S.categorias.filter(function (c) { return !criadas.includes(c); });
  a.categorias.forEach(function (c) { if (!S.categorias.includes(c)) S.categorias.push(c); });
}

function corrigir(tipo) {
  const centavos = Number(digitos || '0');
  if (!centavos) return;
  const l = S.lancamentos.find(function (x) { return x.id === emEdicao; });
  // A outra pessoa pode tê-lo apagado enquanto esta folha estava aberta.
  if (!l) { fecharFolhas(); desenhar(); return oferecerDesfazer('Esse lançamento já foi apagado.', null); }
  const novaData = document.getElementById('lancar-data').value || l.data;
  if (novaData > hoje() && novaData !== l.data) return oferecerDesfazer('Essa data ainda não chegou. Escolha hoje ou um dia que já passou.', null);   // v77
  const antes = JSON.stringify(S);
  const ligado = l.emprestimo || l.conta || emprestimoDeOrigem(l);
  const mudancas = {
    tipo: tipo, centavos: centavos,
    data: novaData,
    nota: document.getElementById('lancar-nota').value.trim()
  };
  if (l.conta && !/^mes:/.test(l.origem || '') && mesDe(novaData) !== mesDe(l.data)) mudancas.origem = 'mes:' + mesDe(l.data);   // v106: sem isto a conta voltava a "por pagar"
  if (!ligado) {
    mudancas.categoria = categoriaDaFolha();
    mudancas.vaga = lerDono('lancar-dono', l.vaga);
    mudancas.natureza = tipo === 'saida' ? naturezaFolha : '';
    mudancas.ocasiao = document.getElementById('lancar-ocasiao').value.trim().slice(0, 40);
  }
  aplicarEdicao(l.id, mudancas);
  // v82: a carteira daqui (S.config) muda junto; a parcela do cartão fica no cartão dela
  const lc = S.lancamentos.find(function (x) { return x.id === l.id; });
  if (lc && !ligado && !lc.prog) { aplicarOnde(lc); guardar(); }
  fecharFolhas();
  desenhar();
  oferecerDesfazer('Lançamento corrigido', reporDe(antes));
}

function apagarLancamento() {
  // v82 (correção 05-06/12): a parcela de uma compra no cartão que ainda tem próximas pergunta na própria folha.
  // Antes apagava só a linha e a programação seguia: "(2 de 10)" voltava no mês seguinte sem a pessoa ter comprado.
  const l = S.lancamentos.find(function (x) { return x.id === emEdicao; }), n = proximasDaParcela(l);
  if (n > 0) {
    const c = S.contas.find(function (x) { return x.id === l.prog; });
    document.getElementById('lancar-apagar-pergunta').textContent = 'Esta é a parcela ' + (l.parc || 1) + ' de ' + c.parcelas +
      ' de uma compra no cartão. Ainda ' + (n === 1 ? 'falta 1 parcela' : 'faltam ' + n + ' parcelas') + '. O que você quer apagar?';
    document.getElementById('lancar-apagar').hidden = true;
    const e = document.getElementById('lancar-apagar-escolha');
    e.hidden = false;
    if (e.scrollIntoView) e.scrollIntoView({ block: 'nearest' });
    return;
  }
  const antes = JSON.stringify(S);
  removerLancamento(emEdicao);
  fecharFolhas();
  desenhar();
  oferecerDesfazer(textoDoApagado, reporDe(antes));
}

/* v106: "aluguel 500" escrito em Lançar saía como gasto solto e o Aluguel continuava por pagar: contava duas vezes.
   Agora, se o nome bate com uma conta por pagar, a folha pergunta. Quem decide é a pessoa; o app nunca liga sozinho. */
const PALAVRA_VAZIA = 'conta contas fatura boleto parcela pagamento paguei pago pagar de da do das dos em no na pra para com por mes fixa um uma'.split(' ');
function palavrasDaConta(t) {
  const todas = semAcentoMin(t).split(/[^a-z0-9]+/).filter(Boolean), cheias = todas.filter(function (p) { return p.length > 1 && !PALAVRA_VAZIA.includes(p); });
  return cheias.length ? cheias : todas;
}
function contaDoLancamento(nota, centavos, dia, vaga) {
  const n = palavrasDaConta(nota), negadas = S.config.naoEConta || [];
  if (!n.length) return null;
  let melhor = null;
  // paga antes da hora: em 30/12, "aluguel 900" pode ser o que vence em 5/1. Vem por último: a conta deste mês tem a vez.
  const fim = cicloDe(hoje()).ate, vem = [mesDe(fim), mesSeguinte(mesDe(fim))].reduce(function (a, m) {
    return a.concat(contasPorPagar(m).map(function (c) { return { c: c, mes: m, venc: vencimentoEm(c, m) }; }));
  }, []).filter(function (x) { return x.venc > fim && diasEntre(hoje(), x.venc) <= 10; });
  contasAtrasadas().map(function (x) { return { c: x.conta, mes: x.mes, venc: x.venc }; }).concat(contasDoCiclo(), vem).forEach(function (x) {
    const c = x.c, quem = vaga || minhaVaga();
    const minha = (c.vaga || minhaVaga()) === quem, outra = !minha && eDividida(c) && vagaDoOutro(c) === quem;
    if (minha ? donoPagou(c, x.mes) : !outra || outroJaPagou(c, x.mes)) return;
    const valor = outra ? parteDoOutro(c) : centavosDe(c);
    if (diasEntre(dia, x.venc) > 31) return;   // pago com mais de um mês de antecedência: é outra coisa
    const k = palavrasDaConta(c.nome), dentro = k.every(function (p) { return n.includes(p); }), contem = n.every(function (p) { return k.includes(p); });
    const perto = centavos >= valor / 2 && centavos <= valor * 2;
    // O "Não" de uma compra de 12 não cala a de 800. Se a do mês que vem já está perto de vencer, o mesmo "Não" vale para as duas até virar o mês.
    const fimChave = '|' + n.join(' ') + (perto ? '|perto' : ''), antecipada = c.id + '|antes ' + mesDe(hoje()) + fimChave;
    const doOutroMes = function (y) { return y.c.id === c.id && y.mes > mesDe(hoje()); };
    const chave = vem.includes(x) && doOutroMes(x) ? antecipada : c.id + '|' + x.mes + fimChave;
    if (negadas.includes(chave)) return;
    // o mesmo nome pergunta sempre; nome só parecido ("mercado" e "Mercado Livre") só com valor perto do da conta
    const nota1 = dentro && contem ? 3 : perto && dentro ? 2 : perto && contem ? 1 : 0;
    if (nota1 && (!melhor || nota1 > melhor.nota1)) melhor = { c: c, mes: x.mes, venc: x.venc, chave: chave, antecipada: vem.some(doOutroMes) ? antecipada : null, nota1: nota1, valor: valor, outra: outra };
  });
  return melhor;
}
let contaPerguntada = null;
function perguntarSeEConta(x) {
  const caixa = document.getElementById('lancar-e-conta'), ok = document.getElementById('lancar-confirmar');
  if (!caixa) return false;
  contaPerguntada = { id: x.c.id, mes: x.mes, chave: x.chave, antecipada: x.antecipada, em: Date.now(), outra: x.outra };
  const quando = x.venc < hoje() ? 'que venceu dia ' + porExtensoData(x.venc) : x.venc === hoje() ? 'que vence hoje' : 'que vence dia ' + porExtensoData(x.venc);
  caixa.innerHTML = '<p>É ' + (x.outra ? 'a sua parte da conta' : 'a conta') + ' <b>' + esc(x.c.nome) + '</b> de ' + dinheiro(x.valor) + ', ' + quando + '?' +
    '<small>Se for, ela fica paga e o valor não conta duas vezes.</small></p>' +
    '<div class="pergunta-botoes"><button type="button" class="btn primario" data-acao="e-conta" data-ref="sim">Sim, é a conta</button>' +
    '<button type="button" class="btn contorno" data-acao="e-conta" data-ref="nao">Não, é outro gasto</button></div>';
  caixa.hidden = false; ok.hidden = true;
  return true;
}
/** Mudou o valor, o nome ou o dia: a pergunta já não é sobre o que está escrito. */
function fecharPerguntaConta() {
  if (!contaPerguntada) return;
  contaPerguntada = null;
  document.getElementById('lancar-e-conta').hidden = true;
  document.getElementById('lancar-confirmar').hidden = false;
}
function responderEConta(sim) {
  const p = contaPerguntada;
  if (!p || Date.now() - p.em < 350) return;   // o segundo toque de um toque duplo em Lançar não responde pela pessoa
  if (!sim) {
    S.config.naoEConta = (S.config.naoEConta || []).concat(p.antecipada && p.antecipada !== p.chave ? [p.chave, p.antecipada] : [p.chave]).slice(-120);
    fecharPerguntaConta();
    return lancar('saida', true);
  }
  const c = S.contas.find(function (x) { return x.id === p.id; }), mes = p.mes, centavos = Number(digitos || '0'), dia = document.getElementById('lancar-data').value || hoje();
  fecharPerguntaConta();
  if (!c) return oferecerDesfazer('Essa conta foi apagada.', null);
  if (p.outra ? outroJaPagou(c, mes) : donoPagou(c, mes)) return oferecerDesfazer('Essa conta já estava paga.', null);
  // dividida: a folha do Paguei pergunta também pela parte da outra pessoa
  if (p.outra) { fecharFolhas(); return pagarParteDoOutro(c, mes, true, { centavos: centavos, dia: dia, escrito: true }); }
  if (eDividida(c)) { fecharFolhas(); return pagarConta(c.id + '|' + mes, { centavos: centavos, dia: dia, escrito: true }); }
  const l = lancarPagamento(c, mes, centavos, dia);
  aplicarOnde(l);
  lancouAgora = l.id; S.config.dicaVista = true;
  guardar(); fecharFolhas();
  pnDesloca = 0; pnCat = ''; pnTipo = 'todos'; pnMostra = PN_PRIMEIRO; buscaTexto = '';
  desenhar();
  oferecerDesfazer(c.nome + ' pago' + (dia === hoje() ? '' : ' em ' + porExtensoData(dia)) + ': ' + dinheiro(centavos), function () {
    marcarPago(c.id, mes, null);
    S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== l.id; });
    guardar(); desenhar();
  });
}

function lancar(tipo, semPerguntar) {
  if (emEdicao) return corrigir(tipo);
  const centavos = Number(digitos || '0');
  if (!centavos) return;
  const escolhida = document.getElementById('lancar-data').value;
  // v77: data futura virava hoje sem avisar
  if (/^\d{4}-\d{2}-\d{2}$/.test(escolhida) && escolhida > hoje()) return oferecerDesfazer('Essa data ainda não chegou. Escolha hoje ou um dia que já passou.', null);
  const quando = /^\d{4}-\d{2}-\d{2}$/.test(escolhida) ? escolhida : hoje();
  if (tipo === 'saida' && semPerguntar !== true && !(parcelasFolha > 1)) {
    const x = contaDoLancamento(document.getElementById('lancar-nota').value, centavos, quando, lerDono('lancar-dono'));
    if (x && perguntarSeEConta(x)) return;
  }
  const l = {
    id: id(), tipo: tipo, centavos: centavos, data: quando,
    nota: document.getElementById('lancar-nota').value.trim(),
    categoria: categoriaDaFolha(),
    natureza: tipo === 'saida' ? naturezaFolha : '',
    ocasiao: document.getElementById('lancar-ocasiao').value.trim().slice(0, 40),
    conta: null, emprestimo: null, em: Date.now(),
    vaga: lerDono('lancar-dono')
  };
  aplicarOnde(l);   // v82 (L2.3): a carteira escolhida em "Pago com"
  const kCartao = carteiraAqui(l.cart), nParc = tipo === 'saida' && kCartao && kCartao.tipo === 'cartao' ? parcelasFolha : 1;
  S.lancamentos.push(l);
  lancouAgora = l.id;   // v88: a linha nova acende na tela
  // v82 (L2.4): no cartão em N vezes, a compra vira um programado e cada parcela cai no mês dela
  if (nParc > 1) comprarParcelado(l, nParc);
  if (tipo === 'saida') S.config.dicaVista = true;   // v81: a dica do primeiro lançamento já cumpriu o papel
  guardar();
  fecharFolhas();
  // O lançamento novo é de hoje: a tela volta ao período corrente, sem filtro, para ele aparecer.
  pnDesloca = 0; pnCat = ''; pnTipo = 'todos'; pnMostra = PN_PRIMEIRO;
  buscaTexto = '';
  desenhar();
  // Lançado para a outra pessoa, não aparece nesta tela: o aviso diz para onde foi.
  const paraOutra = daVista(l) ? '' : ' para ' + nomeDaVaga(l.vaga);
  oferecerDesfazer((tipo === 'saida' ? 'Saiu ' : 'Entrou ') + dinheiro(nParc > 1 ? l.centavos : centavos) + (nParc > 1 ? ' (1 de ' + nParc + ' no cartão)' : '') + (quando === hoje() ? '' : ' em ' + porExtensoData(quando)) + paraOutra, function () {
    S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== l.id && !(l.prog && x.prog === l.prog); });
    if (l.prog) S.contas = S.contas.filter(function (c) { return c.id !== l.prog; });
    guardar(); desenhar();
  });
}

// ── folha de formulário ──────────────────────────────────────────────────────

function abrirForm(titulo, html, aoGuardar, rotulo) {
  /* v81: a faixa Desfazer da ação anterior ficava POR CIMA do botão da folha nova (medido em 375x629: o "Criar meta"
     da segunda meta caía sob o "Desfazer" da primeira; tocar em salvar desfazia a meta anterior). Uma folha nova é
     uma ação nova: a faixa sai. O aviso do que falta, dado com a folha aberta, continua aparecendo por cima. */
  esconderDesfazer();
  document.getElementById('form-titulo').textContent = titulo;
  document.getElementById('form-corpo').innerHTML = html + (aoGuardar
    ? '<div style="display:flex;gap:10px;margin:22px 0 40px">' +
      '<button class="btn primario" style="flex:1" id="form-ok">' + (rotulo || 'Salvar') + '</button></div>'
    : '');
  document.getElementById('folha-form').hidden = false;
  abriuFolha(document.getElementById('folha-form'));
  if (aoGuardar) document.getElementById('form-ok').addEventListener('click', function () { aoGuardar(); });
}

function escolherConta() {
  const v = contaVista(), eu = minhaVaga();
  const opcao = function (ref, nome, sub) {
    return '<button class="opcao-conta" role="radio" aria-checked="' + (v === ref) + '" data-acao="ver-conta" data-ref="' + ref + '">' +
      '<span>' + esc(nome) + (sub ? '<small>' + sub + '</small>' : '') + '</span>' + icone('certo') + '</button>';
  };
  const lista = carteiras();
  abrirForm('Ver os números de',
    '<div class="opcoes-conta" role="radiogroup">' +
      opcao('todos', 'Total', lista.length > 1 ? 'Soma de todas as carteiras que você vê' : '') +
      lista.map(function (c) {
        return opcao(c.id, c.nome, c.id === eu ? 'Sua carteira' : c.privada ? 'Só você vê' : '');
      }).join('') +
    '</div>' +
    '<button class="btn fraco nova-carteira" data-acao="nova-carteira">+ Nova carteira</button>', null);
}

function campoTexto(nome, rotulo, extra) {
  return '<label class="campo"><span class="rotulo">' + rotulo + '</span>' +
    '<input type="text" id="' + nome + '" autocomplete="off" ' + (extra || '') + '></label>';
}
function campoValor(nome, rotulo) {
  return '<label class="campo"><span class="rotulo">' + rotulo + '</span>' +
    '<input type="text" id="' + nome + '" inputmode="decimal" autocomplete="off" maxlength="14" placeholder="0,00"></label>';
}
function campoData(nome, rotulo, valor) {
  return '<label class="campo"><span class="rotulo">' + rotulo + '</span>' +
    '<input type="date" id="' + nome + '" value="' + (valor || '') + '"></label>';
}
/** 28/12: "1.500", "1.500,00", "1500", "1500,5" e "R$ 12.50" viram centavos. Vazio ou texto estranho: NaN. */
function centavosDigitados(texto) {
  let v = String(texto || '').replace(/R\$|\s/g, '');
  if (v.includes(',')) v = v.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, '');
  return /^(\d+\.?\d*|\.\d+)$/.test(v) ? Math.round(Number(v) * 100) : NaN;
}
function lerValor(nome) {
  const c = centavosDigitados(document.getElementById(nome).value);
  // Valor negativo ou de R$ 1.000.000 para cima o banco recusa, e a linha sumia da tela.
  return c > 0 && c <= 99999999 ? c : 0;
}

// ── corrigir contas fixas e empréstimos ─────────────────────────────────────

/** ⚠️ Um botão "Editar" próprio partia a linha em três e voltava o ar de formulário.
    O nome com um lápis é o botão: a linha continua com a altura que tinha. */
function tituloEditavel(acao, ref, html) {
  return '<button class="titulo-editavel" data-acao="' + acao + '" data-ref="' + ref + '" aria-label="Editar">' +
    '<span>' + html + '</span>' + icone('lapis') + '</button>';
}

function botaoApagar(acao, ref, texto) {
  return '<button class="btn fraco apagar" data-acao="' + acao + '" data-ref="' + esc(ref) + '">' + texto + '</button>';
}

/* Mecanismo do Vero de 11/09: o aviso nasce na agenda de quem toca, sem servidor de
   notificações. O valor fica fora do título: a agenda aparece na tela bloqueada. */
function dataAgenda(data) { return data.replace(/-/g, ''); }
function diaSeguinte(data) {
  const x = dataDe(data);
  return iso(new Date(x.getFullYear(), x.getMonth(), x.getDate() + 1));
}
function linkAgenda(titulo, data, recorrencia) {
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(titulo) +
    '&dates=' + dataAgenda(data) + '/' + dataAgenda(diaSeguinte(data)) +
    '&details=' + encodeURIComponent('Lembrete criado pelo Vero.') +
    (recorrencia ? '&recur=' + encodeURIComponent(recorrencia) : '');
}
/** Dia 29, 30 e 31 não existem em todo mês: o aviso cai no 28, antes de vencer, para
    nenhum mês ficar sem lembrete. */
function linkAgendaConta(c) {
  const dia = Math.min(c.dia, 28), mes = mesDe(hoje());
  const neste = mes + '-' + p2(dia);
  const primeira = neste >= hoje() ? neste : mesSomado(mes, 1) + '-' + p2(dia);
  return linkAgenda('Pagar ' + c.nome + ' (vence dia ' + c.dia + ')', primeira, 'RRULE:FREQ=MONTHLY;BYMONTHDAY=' + dia);
}
function linkAgendaEmprestimo(e) {
  const titulo = e.direcao === 'emprestei' ? e.pessoa + ' prometeu devolver' : 'Devolver a ' + e.pessoa;
  return linkAgenda(titulo, e.prometida, null);
}
function botaoAgenda(href) {
  return '<a class="btn agenda" href="' + esc(href) + '" target="_blank" rel="noopener">' + icone('agenda') + 'Lembrar na agenda</a>';
}

/* ⭐ CONTA DIVIDIDA (10/11, pedido dele: "eu tenho conta fixa junto com a minha mulher, eu
   pago metade e ela paga metade"). A lente é a de quem divide conta (Splitwise e afins): o
   erro comum é lançar só a metade, e aí o app perde o preço real da conta e ninguém sabe se
   a outra parte foi paga. Aqui guarda-se a conta INTEIRA (`total`) e a sua parte fica em
   `centavos`, que é o que sai do seu bolso. Por isso o "Sobrou", o limite do dia, o
   "Paguei" e o atraso não mudam uma linha: todos já liam `centavos`.
   `com` é o nome de quem paga o resto, e `outroPagou` os meses em que essa pessoa já pagou.
   Saber se ela pagou é só registro: o dinheiro dela não entra nas suas contas. */
function eDividida(c) { return !!(c && c.total && c.total > c.centavos); }
function parteDe(total, pct) { return Math.max(1, Math.min(total - 1, Math.round(total * pct / 100))); }
function pctDe(c) { return eDividida(c) ? Math.round(c.centavos / c.total * 100) : 50; }
function nomeOutro(c) { return String(c.com || '').trim() || 'A outra pessoa'; }

function linhaDivisao(c, mes) {
  if (!eDividida(c)) return '';
  const pagou = (c.outroPagou || []).includes(mes), pct = pctDe(c);
  // Na vista de quem paga o resto, a frase vira do lado dela, e o "Paguei" da linha já é dela.
  if (papelNaVista(c) === 'tudo' && vagaDoOutro(c)) {
    return valorInteiro('<span class="divisao">Dividida: ' + esc(nomeDaVaga(c.vaga) || 'Você') + ' ' + dinheiro(c.centavos) + ' · ' +
      esc(nomeOutro(c)) + ' ' + dinheiro(c.total - c.centavos) + '</span>');
  }
  if (papelNaVista(c) === 'outro') {
    return valorInteiro('<span class="divisao">Sua ' + (pct === 50 ? 'metade' : 'parte (' + (100 - pct) + '%)') + ' de ' + dinheiro(c.total) + ' · ' +
      esc(nomeDaVaga(c.vaga) || 'A outra pessoa') + ' paga ' + dinheiro(c.centavos) + '</span>');
  }
  return valorInteiro('<span class="divisao">Sua ' + (pct === 50 ? 'metade' : 'parte (' + pct + '%)') +
    ' de ' + dinheiro(c.total) + ' · ' + esc(nomeOutro(c)) + ' paga ' + dinheiro(c.total - c.centavos) + '</span>') +
    '<button class="btn pequeno fraco outro-pagou' + (pagou ? ' feito' : '') + '" data-acao="outro-pagou" data-ref="' + esc(c.id + '|' + mes) + '" aria-pressed="' + pagou + '">' +
      (pagou ? icone('certo') + esc(nomeOutro(c)) + ' pagou' : 'Marcar que ' + esc(nomeOutro(c)) + ' pagou') + '</button>';
}

/** Quem mais aparece nas contas divididas: a próxima já nasce com esse nome. */
function nomeMaisUsado() {
  const n = {};
  S.contas.forEach(function (c) { if (eDividida(c) && c.com) n[c.com] = (n[c.com] || 0) + 1; });
  return Object.keys(n).sort(function (a, b) { return n[b] - n[a]; })[0] || '';
}

function camposDivisao(c) {
  const ligada = eDividida(c), pct = pctDe(c);
  const opcoes = [[50, 'Metade'], [40, '40%'], [60, '60%'], [30, '30%'], [70, '70%']];
  if (!opcoes.some(function (o) { return o[0] === pct; })) opcoes.push([pct, pct + '%']);
  return '<label class="campo-marcar"><input type="checkbox" id="c-divide"' + (ligada ? ' checked' : '') + '>' +
      '<span>Divido esta conta com alguém</span></label>' +
    '<div id="c-divisao"' + (ligada ? '' : ' hidden') + '>' +
      '<label class="campo"><span class="rotulo">Com quem</span><input type="text" id="c-com" maxlength="40" placeholder="nome da pessoa" autocomplete="off"></label>' +
      // v60: com conta da casa, as pessoas viram um toque (o nome casa com a carteira e a parte dela entra lá)
      (haContas() ? '<div class="chips-com">' + carteiras().filter(function (x) { return x.id !== (c && c.vaga || minhaVaga()); })
        .map(function (x) { return '<button type="button" class="chip-com" data-acao="por-com" data-ref="' + esc(x.nome) + '">' + esc(x.nome) + '</button>'; }).join('') + '</div>' : '') +
      '<label class="campo"><span class="rotulo">Sua parte</span><select id="c-pct">' +
        opcoes.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === pct ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
      '</select></label>' +
      '<p class="frase" id="c-conta-divisao"></p>' +
    '</div>';
}

/** Liga a caixa e o resumo ao vivo: o valor do formulário é sempre a conta INTEIRA. */
function ligarDivisao(c) {
  const caixa = document.getElementById('c-divide'), bloco = document.getElementById('c-divisao');
  const com = document.getElementById('c-com'), pct = document.getElementById('c-pct'), valor = document.getElementById('c-valor');
  if (!caixa || !bloco || !com || !pct || !valor) return;
  com.value = (c && c.com) || nomeMaisUsado();
  const resumo = function () {
    const total = lerValor('c-valor');
    const minha = total > 1 ? parteDe(total, Number(pct.value)) : 0;
    const saida = document.getElementById('c-conta-divisao');
    if (saida) saida.textContent = total > 1
      ? 'Você paga ' + dinheiroReal(minha) + '. ' + (com.value.trim() || 'A outra pessoa') + ' paga ' + dinheiroReal(total - minha) + '. Só a sua parte entra no que sobrou.'
      : 'Escreva acima o valor da conta inteira.';
  };
  caixa.addEventListener('change', function () { bloco.hidden = !caixa.checked; resumo(); });
  [com, pct, valor].forEach(function (x) { x.addEventListener('input', resumo); x.addEventListener('change', resumo); });
  resumo();
}

/** O que o formulário diz, em centavos: {centavos, total, com}. Sem divisão, total = 0. */
function lerDivisao() {
  const total = lerValor('c-valor');
  const caixa = document.getElementById('c-divide');
  if (!total) return null;
  if (!caixa || !caixa.checked || total < 2) return { centavos: total, total: 0, com: '' };
  return { centavos: parteDe(total, Number(document.getElementById('c-pct').value || 50)), total: total,
    com: document.getElementById('c-com').value.trim().slice(0, 40) };
}
function aplicarDivisao(c, d) {
  c.centavos = d.centavos;
  if (d.total) { c.total = d.total; c.com = d.com; c.outroPagou = c.outroPagou || []; }
  // ⚠️ Desfazer a divisão manda total = valor, nunca nulo: nulo é o que um celular com a
  // versão antiga manda, e o banco ignora-o para não apagar a divisão marcada no outro.
  else if (c.total) { c.total = d.centavos; c.com = ''; c.outroPagou = []; }
}

/* v106: a parte de quem divide também pesa no mês em que o dinheiro saiu. Na vista dessa pessoa, "Paguei" pergunta valor e
   dia, como na conta de um só. Marcado pelo dono, só pergunta o dia quando a conta é de mês passado. */
function pagarParteDoOutro(c, mes, dela, pronto) {
  const quem = nomeOutro(c);
  abrirForm(dela ? 'Paguei ' + c.nome + (mes === mesDe(hoje()) ? '' : ' de ' + nomeDoMes(mes)) : quem + ' pagou ' + c.nome + ' de ' + nomeDoMes(mes),
    (dela ? campoValor('o-valor', 'Quanto saiu do seu bolso') +
      '<p class="frase">Deixe como está se foi ' + dinheiro(parteDoOutro(c)) + '. É a sua parte: a conta inteira é ' + dinheiro(c.total) + '.</p>' : '') +
    campoDiaPago('o-dia', dela ? 'Quando você pagou' : 'Quando foi pago'),
    function () {
      const atual = S.contas.find(function (x) { return x.id === c.id; });
      if (!atual) { fecharFolhas(); desenhar(); return oferecerDesfazer('Essa conta foi apagada.', null); }
      const centavos = (dela && lerValor('o-valor')) || parteDoOutro(atual);
      if (dela && centavos >= atual.total) return oferecerDesfazer('Esse é o valor da conta inteira. Deixe só a sua parte.', null);
      const dia = lerDiaPago('o-dia');
      if (!dia) return;
      fecharFolhas();
      marcarOutroPagou(c.id + '|' + mes, { centavos: centavos, dia: dia });
    });
  if (dela) document.getElementById('o-valor').value = ((pronto ? pronto.centavos : parteDoOutro(c)) / 100).toFixed(2).replace('.', ',');
  if (pronto && document.getElementById('o-dia')) document.getElementById('o-dia').value = pronto.dia;
  if (pronto && pronto.escrito) mexeuNaFolha = true;
  acompanharDiaPago('o-dia', 'saiu');
}

function marcarOutroPagou(ref, pago) {
  const p = String(ref).split('|'), c = S.contas.find(function (x) { return x.id === p[0]; });
  if (!c || !p[1]) return;
  const mes = p[1], ja = (c.outroPagou || []).includes(mes);
  /* 10/11 noite (achado da revisão): na v36 a parte do outro pesa no Total e na vista dele,
     logo marcar "pagou" sem lançamento fazia R$ 500 aparecerem do nada no Sobrou. Quando o
     outro tem carteira na casa, a marca leva junto a SAÍDA na carteira dele, ligada à conta;
     desmarcar tira as duas. Sem carteira, continua só registro, como na v35. */
  const vagaB = vagaDoOutro(c), dela = papelNaVista(c) === 'outro' || (!!vagaB && vagaB === minhaVaga());
  if (pago && ja) { desenhar(); return oferecerDesfazer('Essa parte já estava paga.', null); }   // a sincronização marcou com a folha aberta: tocar não pode desmarcar
  if (!ja && !pago && vagaB && (dela || mes < mesDe(hoje()))) return pagarParteDoOutro(c, mes, dela);
  const texto = ja ? (dela ? 'Sua parte de ' + nomeDoMes(mes) + ' voltou a por pagar' : 'Desmarcado')
    : (dela ? 'Sua parte de ' + nomeDoMes(mes) + ': paga' : nomeOutro(c) + ' pagou a parte de ' + nomeDoMes(mes));
  comDesfazer(texto, function () {
    const lista = (c.outroPagou || []).filter(function (m) { return m !== mes; });
    if (!ja) lista.push(mes);
    c.outroPagou = lista.sort();
    if (vagaB && ja) {
      S.lancamentos = S.lancamentos.filter(function (l) { return !(l.conta === c.id && l.vaga === vagaB && mesDoPagamento(l) === mes); });
    } else if (vagaB) {
      const l = { id: id(), tipo: 'saida', centavos: pago ? pago.centavos : parteDoOutro(c), data: pago ? pago.dia : hoje(), nota: c.nome, conta: c.id, emprestimo: null, em: Date.now(), vaga: vagaB };
      if (mes !== mesDe(l.data)) l.origem = 'mes:' + mes;
      S.lancamentos.push(l);
    }
    guardar();
  });
}

/** Os pagamentos já feitos continuam nos lançamentos: o dinheiro saiu mesmo. */
function removerConta(ref) {
  S.contas = S.contas.filter(function (c) { return c.id !== ref; });
  guardar();
}

function editarConta(ref) {
  const c = S.contas.find(function (x) { return x.id === ref; });
  if (!c) return;
  if (ehEntrada(c)) return editarEntrada(c);   // v82
  if (c.cartao) return editarParcelado(c);
  abrirForm('Editar conta fixa',
    campoTexto('c-nome', 'Qual conta', 'maxlength="40"') +
    campoValor('c-valor', 'Quanto é a conta inteira') +
    '<label class="campo"><span class="rotulo">Vence todo dia</span><input type="number" id="c-dia" min="1" max="31"></label>' +
    camposRepete(c) +
    camposDivisao(c) +
    campoDono('c-dono', c.vaga || minhaVaga()) +
    botaoAgenda(linkAgendaConta(c)) +
    botaoApagar('apagar-conta-fixa', c.id, 'Apagar esta conta'),
    function () {
      const nome = document.getElementById('c-nome').value.trim();
      const div = lerDivisao();
      const dia = Math.min(31, Math.max(1, Number(document.getElementById('c-dia').value || c.dia)));
      if (!nome || !div) return oferecerDesfazer(!nome ? 'Falta o nome da conta.' : 'Falta o valor da conta.', null);
      // ⚠️ Procurar de novo: se o outro celular lançou com a folha aberta, a sincronização
      // trocou os objetos e esta correcção ia para um que já não existe.
      const atual = S.contas.find(function (x) { return x.id === ref; });
      if (!atual) { fecharFolhas(); desenhar(); return; }
      const antes = JSON.stringify(S);
      atual.nome = nome; atual.dia = dia; atual.vaga = lerDono('c-dono', atual.vaga);
      aplicarRepete(atual, lerRepete(atual));   // v82: a conta já sincronizada continua indo como era; o novo fica aqui
      aplicarDivisao(atual, div);
      guardar(); fecharFolhas(); desenhar();
      oferecerDesfazer('Conta corrigida', reporDe(antes));
    });
  document.getElementById('c-nome').value = c.nome;
  document.getElementById('c-valor').value = ((eDividida(c) ? c.total : c.centavos) / 100).toFixed(2).replace('.', ',');
  document.getElementById('c-dia').value = c.dia;
  ligarRepete();
  ligarDivisao(c);
}

/** Quem abriu o empréstimo muda junto, para o livro e a dívida nunca dizerem coisas
    diferentes. */
function aplicarEmprestimo(ref, m) {
  const e = S.emprestimos.find(function (x) { return x.id === ref; });
  if (!e) return;
  const origem = S.lancamentos.find(function (l) { return emprestimoDeOrigem(l) === e; });
  Object.assign(e, m);
  if (origem) {
    origem.origem = e.id;
    origem.centavos = e.centavos;
    origem.vaga = e.vaga;
    origem.nota = (e.direcao === 'emprestei' ? 'Emprestei a ' : 'Peguei com ') + e.pessoa;
  }
  reajustarEmprestimo(e);
  guardar();
}

function removerEmprestimo(ref) {
  const e = S.emprestimos.find(function (x) { return x.id === ref; });
  if (!e) return;
  S.lancamentos = S.lancamentos.filter(function (l) { return l.emprestimo !== e.id && emprestimoDeOrigem(l) !== e; });
  S.emprestimos = S.emprestimos.filter(function (x) { return x !== e; });
  guardar();
}

function editarEmprestimo(ref) {
  const e = S.emprestimos.find(function (x) { return x.id === ref; });
  if (!e) return;
  abrirForm('Editar empréstimo',
    campoTexto('e-pessoa', 'Quem', 'maxlength="40"') +
    campoValor('e-valor', 'Quanto') +
    campoData('e-prometida', 'Data prometida', e.prometida || '') +
    campoDono('e-dono', e.vaga || minhaVaga()) +
    (e.prometida ? botaoAgenda(linkAgendaEmprestimo(e)) : '') +
    botaoApagar('apagar-emprestimo', e.id, 'Apagar este empréstimo'),
    function () {
      const pessoa = document.getElementById('e-pessoa').value.trim();
      const centavos = lerValor('e-valor');
      if (!pessoa || !centavos) return oferecerDesfazer(!pessoa ? 'Falta o nome da pessoa.' : 'Falta o valor.', null);
      // v77: valor menor do que já voltou deixava o livro com dois números
      const voltou = S.lancamentos.reduce(function (a, l) { return a + (l.emprestimo === ref ? l.centavos : 0); }, 0);
      if (centavos < voltou) return oferecerDesfazer('Já foram devolvidos ' + dinheiro(voltou) + '. O valor não pode ser menor.', null);
      const antes = JSON.stringify(S);
      aplicarEmprestimo(ref, { pessoa: pessoa, centavos: centavos, prometida: document.getElementById('e-prometida').value || null, vaga: lerDono('e-dono', e.vaga) });
      fecharFolhas(); desenhar();
      oferecerDesfazer('Empréstimo corrigido', reporDe(antes));
    });
  document.getElementById('e-pessoa').value = e.pessoa;
  document.getElementById('e-valor').value = (e.centavos / 100).toFixed(2).replace('.', ',');
}

function comDesfazer(texto, acao) {
  const antes = JSON.stringify(S);
  acao();
  fecharFolhas(); desenhar();
  oferecerDesfazer(texto, reporDe(antes));
}

function novaConta() {
  abrirForm('Nova conta fixa',
    campoTexto('c-nome', 'Qual conta', 'placeholder="aluguel, luz, internet" maxlength="40"') +
    campoValor('c-valor', 'Quanto é a conta inteira') +
    '<label class="campo"><span class="rotulo">Vence todo dia</span>' +
    '<input type="number" id="c-dia" min="1" max="31" value="5"></label>' +
    camposRepete(null) +
    '<p class="frase c-para-entrada">É dinheiro que você recebe (salário, vale)? <button type="button" class="link-aviso" data-acao="nova-entrada">Cadastrar uma entrada</button></p>' +
    camposDivisao(null) +
    campoDono('c-dono', donoPadrao()),
    function () {
      const nome = document.getElementById('c-nome').value.trim();
      const div = lerDivisao();
      const dia = Math.min(31, Math.max(1, Number(document.getElementById('c-dia').value || 1)));
      if (!nome || !div) return oferecerDesfazer(!nome ? 'Falta o nome da conta.' : 'Falta o valor da conta.', null);
      // Conta criada depois do vencimento deste mês só cobra a partir do próximo: a de agora
      // provavelmente já foi paga antes de existir aqui, e viraria atrasada na virada do mês.
      const mes = mesDe(hoje());
      const nova = { id: id(), nome: nome, centavos: div.centavos, dia: dia, ativa: true, pagos: {}, vaga: lerDono('c-dono'),
        desde: dia >= diaDe(hoje()) ? mes : mesSeguinte(mes) };
      // v82 (L2.1): a repetição. Conta que nasce com algo que o banco ainda não guarda (outro ritmo, parcelas,
      // fim) fica SÓ NESTE APARELHO: se fosse, um celular na v81 a contaria todo mês, para sempre.
      const rep = lerRepete();
      aplicarRepete(nova, rep);
      if (rep.novos) nova.aparelho = true;
      // A parcela deste mês já paga antes de cadastrar continua valendo a regra de cima (dia passou = mês que vem).
      aplicarDivisao(nova, div);
      S.contas.push(nova);
      guardar(); fecharFolhas(); desenhar();
    });
  ligarRepete();
  ligarDivisao(null);
}

function novoEmprestimo(direcao) {
  const eu = direcao === 'emprestei';
  abrirForm(eu ? 'Emprestei a alguém' : 'Peguei com alguém',
    campoTexto('e-pessoa', 'Quem', 'placeholder="nome da pessoa" maxlength="40"') +
    campoValor('e-valor', 'Quanto') +
    campoData('e-prometida', eu ? 'Prometeu devolver em' : 'Você prometeu devolver em', '') +
    campoDono('e-dono', donoPadrao()),
    function () {
      const pessoa = document.getElementById('e-pessoa').value.trim();
      const centavos = lerValor('e-valor');
      const prometida = document.getElementById('e-prometida').value || null;
      if (!pessoa || !centavos) return oferecerDesfazer(!pessoa ? 'Falta o nome da pessoa.' : 'Falta o valor.', null);
      const dono = lerDono('e-dono');
      const e = { id: id(), direcao: direcao, pessoa: pessoa, centavos: centavos, data: hoje(), prometida: prometida, estado: 'aberto', vaga: dono };
      S.emprestimos.push(e);
      // O dinheiro mexe-se na hora: emprestar e uma saida, pegar e uma entrada.
      S.lancamentos.push({
        id: id(), tipo: eu ? 'saida' : 'entrada', centavos: centavos, data: hoje(),
        nota: (eu ? 'Emprestei a ' : 'Peguei com ') + pessoa, conta: null, emprestimo: null, origem: e.id, em: Date.now(), vaga: dono
      });
      guardar(); fecharFolhas(); desenhar();
    });
}

/** Devolucao: lancamento LIGADO ao emprestimo, nunca um campo "pago" -- ele
    pediu pagamento parcial com varias datas, e um campo so nao guarda isso. */
function devolucao(ref) {
  const e = S.emprestimos.find(function (x) { return x.id === ref; });
  if (!e) return;
  const eu = e.direcao === 'emprestei';
  abrirForm(eu ? e.pessoa + ' pagou' : 'Devolvi a ' + e.pessoa,
    '<p class="frase" style="margin:14px 0">Falta ' + dinheiro(falta(e)) + '. Pode lançar só uma parte.</p>' +
    campoValor('d-valor', 'Quanto agora'),
    function () {
      const centavos = lerValor('d-valor');
      if (!centavos) return oferecerDesfazer('Falta o valor.', null);
      S.lancamentos.push({
        id: id(), tipo: eu ? 'entrada' : 'saida', centavos: centavos, data: hoje(),
        nota: (eu ? 'Recebi de ' : 'Devolvi a ') + e.pessoa, conta: null, emprestimo: e.id, em: Date.now(), vaga: e.vaga
      });
      reajustarEmprestimo(S.emprestimos.find(function (x) { return x.id === ref; }));
      guardar(); fecharFolhas(); desenhar();
    });
}

/* ⚠️ Desfazer dura 7 segundos e a sincronização troca os objetos nesse meio-tempo, logo
   tudo aqui procura pelo id, nunca guarda o objeto. */
function marcarPago(ref, mes, pago) {
  const c = S.contas.find(function (x) { return x.id === ref; });
  if (!c) return;
  c.pagos = c.pagos || {};
  if (pago) c.pagos[mes] = pago; else delete c.pagos[mes];
}

/* v106 (regra dele, 28/12): o dinheiro pesa no mês em que SAIU. A conta de novembro paga dia 30/11 e marcada só em
   dezembro conta em novembro. O lançamento leva o dia do pagamento; a que mês a conta pertence fica na `origem`,
   só quando os dois meses são diferentes (é o que mesDoPagamento já lê, aqui e na sincronização). */
function lancarPagamento(c, mes, centavos, dia) {
  const l = { id: id(), tipo: 'saida', centavos: centavos, data: dia, nota: c.nome, conta: c.id, emprestimo: null, em: Date.now(), vaga: c.vaga };
  if (mes !== mesDe(dia)) l.origem = 'mes:' + mes;
  S.lancamentos.push(l);
  marcarPago(c.id, mes, { data: dia, centavos: centavos, lanc: l.id });
  return l;
}
function campoDiaPago(nome, rotulo) {
  return campoData(nome, rotulo, dataPadraoNova()).replace('<input ', '<input max="' + hoje() + '" ') +
    '<p class="frase" id="' + nome + '-frase" role="status" hidden></p>';
}
/** Num mês que não é o de hoje, a folha diz em que mês o valor vai aparecer. */
function acompanharDiaPago(nome, verbo) {
  const campo = document.getElementById(nome), frase = document.getElementById(nome + '-frase');
  if (!campo || !frase || !campo.addEventListener) return;
  const ver = function () {
    const v = campo.value, outro = /^\d{4}-\d{2}-\d{2}$/.test(v) && v <= hoje() && mesDe(v) !== mesDe(hoje());
    frase.hidden = !outro;
    frase.textContent = outro ? 'Vai contar em ' + nomeDoMes(mesDe(v)) + ', o mês em que o dinheiro ' + verbo + '.' : '';
  };
  campo.addEventListener('input', ver); campo.addEventListener('change', ver); ver();
}
/** O dia da folha. Vazio vale hoje; dia que não chegou ou de anos atrás (ano pela metade) avisa e devolve ''. */
function lerDiaPago(nome) {
  const campo = document.getElementById(nome), v = campo ? campo.value : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) return hoje();
  if (v > hoje()) { oferecerDesfazer('Essa data ainda não chegou. Escolha hoje ou um dia que já passou.', null); return ''; }
  if (v < somaDias(hoje(), -730)) { oferecerDesfazer('Confira o ano dessa data.', null); return ''; }
  return v;
}

/** A ref traz o mês quando a conta é de um mês passado: "id|2026-10". `pronto` traz valor e dia já escritos na folha de lançar. */
function pagarConta(alvo, pronto) {
  const ref = alvo.split('|')[0], mesAtrasado = alvo.split('|')[1] || null;
  const c = S.contas.find(function (x) { return x.id === ref; });
  if (!c) return;
  /* 16/11, pedido dele: "quando eu coloco os R$500, já dá a opção: foi dividido com a Ana?
     Se eu falo que sim, lá na conta da minha esposa ela não precisa atualizar, e o app avisa
     ela que já foi debitado." A marca é a mesma de "Marcar que a Ana pagou" (a saída entra
     na carteira dela, ligada à conta); a pergunta só a traz para o momento de pagar.
     Vem marcada porque é o caso de todo mês; desmarcar deixa a parte dela por pagar. */
  const mesP = mesAtrasado || mesDe(hoje());
  const perguntaParte = eDividida(c) && papelNaVista(c) !== 'outro' && !outroJaPagou(c, mesP);
  const vagaB = perguntaParte ? vagaDoOutro(c) : null;
  if (!pronto && c.debito && vencimentoEm(c, mesP) < hoje()) pronto = { centavos: centavosDe(c), dia: vencimentoEm(c, mesP) };
  abrirForm('Paguei ' + c.nome + (mesAtrasado ? ' de ' + nomeDoMes(mesAtrasado) : ''),
    campoValor('p-valor', eDividida(c) ? 'Quanto saiu do seu bolso' : 'Quanto saiu') +
    '<p class="frase">Deixe como está se foi ' + dinheiro(centavosDe(c)) + '.' +
      (eDividida(c) ? ' É a sua parte: a conta inteira é ' + dinheiro(c.total) + '.' : '') + '</p>' +
    campoDiaPago('p-dia', 'Quando você pagou') +
    (perguntaParte
      ? '<label class="campo-marcar"><input type="checkbox" id="p-parte-outro" checked>' +
        '<span>A parte de ' + esc(nomeOutro(c)) + ' (' + dinheiro(parteDoOutro(c)) + ') também foi paga' +
        '<small>' + (vagaB ? 'Entra na carteira de ' + esc(nomeOutro(c)) + ' sozinha, e ' + esc(nomeOutro(c)) + ' recebe um aviso no Vero.'
          : 'Fica marcada como paga nesta conta.') + '</small></span></label>'
      : ''),
    function () {
      // v77: com a folha aberta, a sincronização ou outra janela pode ter trocado os dados: procurar a conta de novo
      const c = S.contas.find(function (x) { return x.id === ref; });
      if (!c) { fecharFolhas(); desenhar(); return oferecerDesfazer('Essa conta foi apagada.', null); }
      if (donoPagou(c, mesP)) { fecharFolhas(); desenhar(); return oferecerDesfazer('Essa conta já estava paga.', null); }
      const centavos = lerValor('p-valor') || centavosDe(c);
      const mes = mesP;
      const caixa = document.getElementById('p-parte-outro');
      const comParte = !!(caixa && caixa.checked) && eDividida(c) && !outroJaPagou(c, mes);
      // v77: a conta inteira mais a parte da outra pessoa contava a parte dela duas vezes
      if (comParte && centavos >= c.total) return oferecerDesfazer('Esse é o valor da conta inteira. Deixe só a sua parte ou desmarque a outra.', null);
      const dia = lerDiaPago('p-dia');
      if (!dia) return;
      const l = lancarPagamento(c, mes, centavos, dia);
      let lB = null;
      if (comParte) {
        c.outroPagou = (c.outroPagou || []).filter(function (m) { return m !== mes; }).concat([mes]).sort();
        if (vagaB) {
          lB = { id: id(), tipo: 'saida', centavos: parteDoOutro(c), data: dia, nota: c.nome, conta: c.id, emprestimo: null, em: Date.now(), vaga: vagaB };
          if (mes !== mesDe(dia)) lB.origem = 'mes:' + mes;
          S.lancamentos.push(lB);
        }
      }
      guardar(); fecharFolhas(); desenhar();
      oferecerDesfazer(c.nome + ' pago' + (dia === hoje() ? '' : ' em ' + porExtensoData(dia)) + (comParte ? ', com a parte de ' + nomeOutro(c) : ''), function () {
        marcarPago(ref, mes, null);
        S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== l.id && !(lB && x.id === lB.id); });
        const atual = S.contas.find(function (x) { return x.id === ref; });
        if (comParte && atual) atual.outroPagou = (atual.outroPagou || []).filter(function (m) { return m !== mes; });
        guardar(); desenhar();
      });
    });
  // o campo abre com o valor habitual, para "Paguei" ser mesmo um toque
  document.getElementById('p-valor').value = ((pronto ? pronto.centavos : centavosDe(c)) / 100).toFixed(2).replace('.', ',');
  if (pronto && document.getElementById('p-dia')) document.getElementById('p-dia').value = pronto.dia;
  if (pronto && pronto.escrito) mexeuNaFolha = true;   // veio escrito da folha de lançar: Voltar oferece "Continuar"
  acompanharDiaPago('p-dia', 'saiu');
}

/** Já foi resolvida fora do app, ou não era devida: some sem mexer no dinheiro. */
function dispensarConta(alvo) {
  const c = S.contas.find(function (x) { return x.id === alvo.split('|')[0]; });
  const mes = alvo.split('|')[1];
  if (!c || !mes) return;
  comDesfazer(c.nome + ' de ' + nomeDoMes(mes) + ' dispensada', function () { c.desde = mesSeguinte(mes); guardar(); });
}

function despagar(alvo) {
  const ref = String(alvo).split('|')[0];
  const c = S.contas.find(function (x) { return x.id === ref; });
  const mes = String(alvo).split('|')[1] || mesDe(hoje());
  if (!c || !c.pagos || !c.pagos[mes]) return;
  const guardado = c.pagos[mes];
  const linha = S.lancamentos.find(function (x) { return x.id === guardado.lanc; });
  // v77: se a parte da outra pessoa foi paga no mesmo toque, o Desfazer tira as duas; antes a dela ficava paga
  const vagaB = vagaDoOutro(c), marcada = (c.outroPagou || []).includes(mes);
  const junto = linha && linha.em && vagaB && marcada ? S.lancamentos.find(function (x) {
    return x.id !== linha.id && x.conta === c.id && x.vaga === vagaB && mesDoPagamento(x) === mes && x.em && Math.abs(x.em - linha.em) < 2000;
  }) : null;
  marcarPago(ref, mes, null);
  S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== guardado.lanc && !(junto && x.id === junto.id); });
  if (junto) c.outroPagou = c.outroPagou.filter(function (m) { return m !== mes; });
  guardar(); desenhar();
  oferecerDesfazer(c.nome + (ehEntrada(c) ? ' voltou para "Vai entrar"' : ' voltou a por pagar') + (junto ? ', com a parte de ' + nomeOutro(c) : marcada ? '. A parte de ' + nomeOutro(c) + ' continua paga' : ''), function () {
    // ⚠️ O lançamento volta junto. Só o "pago" voltando, a conta aparecia paga com o
    // dinheiro de fora do livro, e a sincronização desfazia o pagamento logo a seguir.
    [linha, junto].forEach(function (l) { if (l && !S.lancamentos.some(function (x) { return x.id === l.id; })) S.lancamentos.push(l); });
    marcarPago(ref, mes, guardado);
    const atual = S.contas.find(function (x) { return x.id === ref; });
    if (junto && atual && !(atual.outroPagou || []).includes(mes)) atual.outroPagou = (atual.outroPagou || []).concat([mes]).sort();
    guardar(); desenhar();
  });
}

/** Deixa pra la: fecha sem mexer no saldo. Senao fica "atrasado para sempre" e
    a pessoa deixa de abrir o app (efeito avestruz). */
function perdoar(ref) {
  const e = S.emprestimos.find(function (x) { return x.id === ref; });
  if (!e) return;
  e.estado = 'perdoado';
  guardar(); desenhar();
  oferecerDesfazer('Deixou pra lá ' + dinheiro(e.centavos), function () {
    const atual = S.emprestimos.find(function (x) { return x.id === ref; });
    if (atual) atual.estado = 'aberto';
    guardar(); desenhar();
  });
}

/** O empurrao e do dono, nunca do app. Texto neutro, sem numero de telefone --
    ele escolhe o contacto no WhatsApp. */
function lembrar(ref) {
  const e = S.emprestimos.find(function (x) { return x.id === ref; });
  if (!e) return;
  const texto = 'Oi! Lembra daqueles ' + dinheiroReal(falta(e)) + '? Quando puder, me avisa. Sem pressa.';
  window.open('https://wa.me/?text=' + encodeURIComponent(texto), '_blank', 'noopener');
}

// ── cópia: a posse é dele ────────────────────────────────────────────────────

function baixar(nome, texto, tipo) {
  const url = URL.createObjectURL(new Blob([texto], { type: tipo }));
  const a = document.createElement('a');
  a.href = url; a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
}

/* v81 (L1.9): a planilha segura e honesta. Toda célula que começa com =, +, -, @ ou tab ganha um apóstrofo
   na frente: senão o Excel e o Google Planilhas executam a nota como fórmula (=HYPERLINK(...) vira link
   que manda dados para fora). Entram as colunas "básico ou gosto" e "ocasião". */
function celulaCsv(v) {
  let t = String(v === undefined || v === null ? '' : v).replace(/[;\r\n]/g, ' ');
  // o tab no começo também abre fórmula (lista da OWASP: =, +, -, @, tab e retorno); o retorno já virou espaço acima
  if (/^[=+\-@\t]/.test(t)) t = "'" + t;
  return t;
}
function csvDosLancamentos() {
  const linhas = ['data;tipo;valor;categoria;no que foi;básico ou gosto;ocasião;de quem'];
  for (const l of S.lancamentos.slice().sort(function (a, b) { return a.data < b.data ? -1 : 1; })) {
    linhas.push([l.data, l.tipo, (l.centavos / 100).toFixed(2).replace('.', ','),
      categoriaDe(l) || '', l.nota || '',
      l.tipo === 'saida' ? (naturezaDe(l) === 'emocao' ? 'gosto' : 'básico') : '',
      l.ocasiao || '',
      haContas() ? nomeDaVaga(l.vaga || minhaVaga()) : ''].map(celulaCsv).join(';'));
  }
  return linhas.join('\r\n');
}
/* v81 (revisão 2 de 05/12): as contas fixas também em planilha. O README do site promete "todos os registros e
   as contas fixas em CSV" e só os lançamentos saíam; agora a promessa vale. Uma linha por conta, com os meses
   pagos; a mesma proteção contra fórmula (celulaCsv). Só os dados deste aparelho, como a outra planilha. */
function csvDasContas() {
  const linhas = ['conta;vence no dia;valor;dividida com;valor inteiro;ativa;meses pagos;de quem'];
  for (const c of S.contas.filter(function (x) { return !ehEntrada(x) && !x.cartao; }).sort(function (a, b) { return (a.dia || 0) - (b.dia || 0); })) {
    const pagos = Object.keys(c.pagos || {}).sort().map(function (m) { const x = c.pagos[m] || {}; return m + (x.centavos ? ' ' + (x.centavos / 100).toFixed(2).replace('.', ',') : ''); }).join(' | ');
    linhas.push([c.nome || '', c.dia || '', ((c.centavos || 0) / 100).toFixed(2).replace('.', ','),
      c.com || '', c.total ? (c.total / 100).toFixed(2).replace('.', ',') : '',
      c.ativa === false ? 'não' : 'sim', pagos,
      haContas() ? nomeDaVaga(c.vaga || minhaVaga()) : ''].map(celulaCsv).join(';'));
  }
  return linhas.join('\r\n');
}
function guardarCopia() {
  const h = hoje();
  baixar('vero-' + h + '.json', JSON.stringify(S, null, 1), 'application/json');
  baixar('vero-' + h + '.csv', '﻿' + csvDosLancamentos(), 'text/csv');
  if (S.contas.length) baixar('vero-contas-fixas-' + h + '.csv', '﻿' + csvDasContas(), 'text/csv');
  S.config.copia = h;
  guardar(); desenhar();
}

/** Restaurar só acrescenta o que falta, pelo id: nunca apaga nem troca o que está aqui.
    O que não parecer um registro válido fica de fora em vez de chegar ao banco. */
let restauro = { fora: 0, diferentes: 0, ajustes: 0 };
/* v106: o jeito de receber, a reserva e a folga vinham na cópia e eram deixados de fora: o "pode gastar" mudava calado. */
const AJUSTES_DA_COPIA = ['recebe', 'ciclo', 'reserva', 'folga', 'modo', 'madrugada', 'custoTrabalho'];
function ajustesDaCopia(c) {
  const ehObj = function (x) { return !!x && typeof x === 'object' && !Array.isArray(x); }, entre = function (n, a, b) { return Number.isInteger(n) && n >= a && n <= b; };
  const cicloVale = function (x) {
    return ehObj(x) && typeof x.ligado === 'boolean' && (x.tipo === undefined || ['quinto-util', 'dia', 'ultimo-util', 'quinzenal', 'semanal'].indexOf(x.tipo) >= 0) &&
      (x.tipo !== 'dia' || entre(x.dia, 1, 31)) && (x.tipo !== 'semanal' || entre(x.semana, 0, 6)) &&
      (x.tipo !== 'quinzenal' || (Array.isArray(x.dias) && x.dias.length === 2 && x.dias.every(function (n) { return entre(n, 1, 31); }))) &&
      (x.corrigido === undefined || (ehObj(x.corrigido) && Object.keys(x.corrigido).every(function (m) { return /^\d{4}-\d{2}$/.test(m) && /^\d{4}-\d{2}-\d{2}$/.test(x.corrigido[m]); }))) &&
      (x.diaContas === undefined || entre(x.diaContas, 1, 31));
  };
  const s = S.config;
  let n = 0;
  // o jeito de receber e o ciclo são uma resposta só: vêm juntos ou não vêm
  if (s.recebe === undefined && s.ciclo === undefined && (c.ciclo === undefined || cicloVale(c.ciclo)) && (c.recebe === undefined || ['dia', 'semana', 'quinzena', 'mes', 'varia'].indexOf(c.recebe) >= 0) && (c.recebe !== undefined || c.ciclo !== undefined)) {
    if (c.recebe !== undefined) s.recebe = c.recebe;
    if (c.ciclo !== undefined) s.ciclo = c.ciclo;
    n++;
  }
  if (s.reserva === undefined && entre(c.reserva, 1, 20)) { s.reserva = c.reserva; n++; }
  if (s.folga === VAZIO.config.folga && !s.folgaEscolhida && typeof c.folga === 'number' && c.folga >= 0 && c.folga <= 0.5 && c.folga !== s.folga) { s.folga = c.folga; n++; }
  if (s.modo === undefined && MODOS[c.modo]) { s.modo = c.modo; n++; }
  ['madrugada', 'custoTrabalho'].forEach(function (k) { if (s[k] === undefined && (c[k] === 'sim' || c[k] === 'nao')) { s[k] = c[k]; n++; } });
  return n;
}
function juntarCopia(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.lancamentos)) return null;
  restauro = { fora: 0, diferentes: 0, ajustes: 0 };
  const ehData = function (x) { return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && iso(dataDe(x)) === x; };
  const inteiro = function (n) { return Number.isInteger(n) && n > 0 && n < 100000000; };
  const texto = function (x) { return x === undefined || x === null || typeof x === 'string'; };
  const objeto = function (x) { return !!x && typeof x === 'object' && !Array.isArray(x); };
  const ehId = function (x) { return typeof x === 'string' && /^[\w.:-]{1,80}$/.test(x); };
  // v77: confere o tipo de cada campo (uma nota que era número travava o botão de lançar) e conta o que ficou de fora.
  const textos = function (x, campos) { return campos.every(function (c) { return texto(x[c]); }); };
  const regras = {
    // v81 (L1.9): lançamento com data depois de hoje fica de fora, a mesma regra da folha de lançar
    lancamentos: [['data', 'tipo', 'centavos', 'nota'], function (l) { return ehData(l.data) && l.data <= hoje() && inteiro(l.centavos) && ['entrada', 'saida'].includes(l.tipo) && textos(l, ['nota', 'categoria', 'natureza', 'ocasiao', 'origem', 'conta', 'emprestimo']); }],
    contas: [['nome', 'centavos', 'dia'], function (c) {
      return typeof c.nome === 'string' && !!c.nome && inteiro(c.centavos) && c.dia >= 1 && c.dia <= 31 && textos(c, ['com', 'desde']) && (!c.total || inteiro(c.total)) &&
        (!c.pagos || (objeto(c.pagos) && Object.keys(c.pagos).every(function (m) { const p = c.pagos[m]; return objeto(p) && ehData(p.data) && Number.isInteger(p.centavos); }))) &&
        (!c.outroPagou || (Array.isArray(c.outroPagou) && c.outroPagou.every(function (m) { return typeof m === 'string'; })));
    }],
    emprestimos: [['pessoa', 'centavos', 'data', 'estado'], function (e) { return typeof e.pessoa === 'string' && !!e.pessoa && inteiro(e.centavos) && ehData(e.data) && ['emprestei', 'peguei'].includes(e.direcao) && textos(e, ['nota', 'estado']) && (!e.prometida || ehData(e.prometida)); }],
    agenda: [['data', 'hora', 'titulo'], function (a) { return ehData(a.data) && typeof a.titulo === 'string' && !!a.titulo && textos(a, ['hora', 'repete']); }]
  };
  let n = 0;
  const cartoesDaqui = {};
  carteirasAqui().forEach(function (k) { cartoesDaqui[k.id] = 1; });
  Object.keys(regras).forEach(function (t) {
    const aqui = {};
    S[t].forEach(function (x) { aqui[x.id] = x; });
    (Array.isArray(d[t]) ? d[t] : []).forEach(function (x) {
      if (!objeto(x) || !ehId(x.id) || (x.vaga && !ehId(x.vaga)) || !regras[t][1](x)) { restauro.fora++; return; }
      if (aqui[x.id]) {
        if (regras[t][0].some(function (c) { return (aqui[x.id][c] || '') !== (x[c] || ''); })) restauro.diferentes++;
        // 28/12: o banco não guarda em qual cartão foi. Se o cartão está vindo desta cópia, a marca vem junto
        if (t === 'lancamentos' && ehId(x.cart) && !aqui[x.id].cart && !cartoesDaqui[x.cart]) { aqui[x.id].cart = x.cart; n++; }
        return;
      }
      aqui[x.id] = x; S[t].push(x); n++;
    });
  });
  for (const c of Array.isArray(d.categorias) ? d.categorias : []) {
    if (typeof c === 'string' && c && !S.categorias.includes(c)) S.categorias.push(c);
  }
  /* 28/12: a cópia levava estas listas, mas a volta as deixava de fora sem avisar (e elas só existem neste aparelho). */
  const daqui = objeto(d.config) ? d.config : {};
  const listas = {
    carteirasAqui: function (k) { return typeof k.nome === 'string' && !!k.nome && !!TIPO_CARTEIRA[k.tipo] && Number.isInteger(k.saldo || 0) && textos(k, ['desde']); },
    transferencias: function (t) { return inteiro(t.centavos) && ehData(t.data) && (!t.de || ehId(t.de)) && (!t.para || ehId(t.para)) && !!(t.de || t.para); },
    notas: function (x) { return ehId(x.lanc) && textos(x, ['loja']) && Array.isArray(x.itens) && x.itens.every(function (i) { return objeto(i) && typeof i.nome === 'string' && Number.isInteger(i.centavos) && Number.isFinite(i.qtd) && textos(i, ['un', 'tipo', 'papel']); }); },
    metasLista: function (m) { return typeof m.nome === 'string' && !!m.nome && inteiro(m.centavos) && textos(m, ['tipo']); }
  };
  Object.keys(listas).forEach(function (t) {
    if (!Array.isArray(daqui[t])) return;
    const tem = Array.isArray(S.config[t]) ? S.config[t] : [], ids = {};
    tem.forEach(function (x) { ids[x.id] = 1; });
    const novos = daqui[t].filter(function (x) {
      if (!objeto(x) || !ehId(x.id) || !listas[t](x)) { restauro.fora++; return false; }
      return !ids[x.id] && (ids[x.id] = 1);
    });
    if (novos.length) { S.config[t] = tem.concat(novos); n += novos.length; }
  });
  const apagados = S.config.cartoesApagados || [];
  const maisApagados = (Array.isArray(daqui.cartoesApagados) ? daqui.cartoesApagados : []).filter(function (x) { return ehId(x) && !carteiraAqui(x) && apagados.indexOf(x) < 0; });
  if (maisApagados.length) S.config.cartoesApagados = apagados.concat(maisApagados);
  const escolhas = objeto(daqui.notaEscolhas) ? daqui.notaEscolhas : {}, vindas = {};
  Object.keys(escolhas).forEach(function (k) { if (escolhas[k] === 'basico' || escolhas[k] === 'gosto') vindas[k] = escolhas[k]; });
  if (Object.keys(vindas).length) S.config.notaEscolhas = Object.assign(vindas, S.config.notaEscolhas);
  restauro.ajustes = ajustesDaCopia(daqui);
  if (restauro.ajustes) zerarLimites();   // o ciclo mudou: o limite de hoje se refaz
  return n;
}

function restaurarCopia() {
  const campo = document.createElement('input');
  campo.type = 'file';
  campo.accept = '.json,application/json';
  campo.addEventListener('change', function () {
    const arquivo = campo.files[0];
    if (!arquivo) return;
    arquivo.text().then(function (texto) {
      const antes = JSON.stringify(S);
      let n = null;
      try { n = juntarCopia(JSON.parse(texto)); } catch (e) { n = null; }
      if (n === null) return oferecerDesfazer('Esse arquivo não é uma cópia do Vero. Use o .json.', null);
      guardar(); desenhar();
      const volta = n || restauro.ajustes ? reporDe(antes) : null, cfg = JSON.parse(antes).config || {};
      // v77: "já estava aqui" só quando está mesmo igual
      const extra = (restauro.ajustes ? '. Voltaram também os seus ajustes de dinheiro' : '') + (restauro.diferentes ? '. ' + restauro.diferentes + (restauro.diferentes === 1 ? ' está diferente: ficou o daqui' : ' estão diferentes: ficaram os daqui') : '') +
        (restauro.fora ? '. ' + restauro.fora + (restauro.fora === 1 ? ' não deu para ler' : ' não deram para ler') : '');
      oferecerDesfazer((n ? n + (n === 1 ? ' registro restaurado' : ' registros restaurados') : extra ? 'Nenhum registro novo' : 'Tudo dessa cópia já estava aqui') + extra, volta && function () {
        ['carteirasAqui', 'transferencias', 'notas', 'metasLista', 'cartoesApagados', 'notaEscolhas'].concat(AJUSTES_DA_COPIA).forEach(function (t) { if (cfg[t] === undefined) delete S.config[t]; else S.config[t] = cfg[t]; });
        if (restauro.ajustes) zerarLimites();
        volta();
      });
    });
  });
  campo.click();
}

// ── ligações ─────────────────────────────────────────────────────────────────

// Botao que passa o clique: sempre uma funcao que CHAMA, nunca a referencia
// directa -- senao o evento vai como primeiro argumento e vira o valor.
document.getElementById('desfazer-btn').addEventListener('click', function () {
  desfazerAgora();
});

document.getElementById('lancar-tipo').addEventListener('click', function (ev) {
  const b = ev.target.closest('[data-tipo]');
  if (!b) return;
  tipoFolha = b.dataset.tipo;
  // A categoria de saída não serve a uma entrada: volta a sugerir pela descrição.
  // v77: vale também para a escolhida à mão, se ela for do outro tipo ("Mercado" ficava numa entrada).
  const selCat = document.getElementById('lancar-categoria'), doOutro = tipoFolha === 'entrada' ? CAT_SAIDA : CAT_ENTRADA;
  if (!categoriaEscolhida || doOutro.includes(selCat.value)) {
    categoriaEscolhida = false;
    selCat.value = categoriaParaNota(document.getElementById('lancar-nota').value);
  }
  pintarValor();
});
// v82: "Pago com" e as parcelas do cartão
document.getElementById('chips-onde').addEventListener('click', function (ev) {
  const b = ev.target.closest('[data-onde]');
  if (!b) return;
  ondeFolha = b.dataset.onde;
  if (!carteiraAqui(ondeFolha) || carteiraAqui(ondeFolha).tipo !== 'cartao') parcelasFolha = 1;
  pintarOnde(emEdicao ? S.lancamentos.find(function (x) { return x.id === emEdicao; }) : null);
});
document.getElementById('chips-parcelas').addEventListener('click', function (ev) {
  const b = ev.target.closest('[data-parcelas]');
  if (!b) return;
  parcelasFolha = Number(b.dataset.parcelas) || 1;
  pintarOnde(null);
});
document.getElementById('chips-natureza').addEventListener('click', function (ev) {
  const b = ev.target.closest('[data-natureza]');
  if (!b) return;
  naturezaFolha = b.dataset.natureza;
  naturezaEscolhida = true;
  pintarFichas();
});
document.getElementById('chips-categoria').addEventListener('click', function (ev) {
  const b = ev.target.closest('[data-cat]');
  if (!b) return;
  const sel = document.getElementById('lancar-categoria');
  // Tocar na escolhida desfaz: a categoria nunca é obrigatória.
  sel.value = sel.value === b.dataset.cat ? '' : b.dataset.cat;
  categoriaEscolhida = true;
  document.getElementById('campo-nova').hidden = sel.value !== '__nova';
  if (sel.value === '__nova') document.getElementById('lancar-nova').focus();
  // Escolher Lazer já acende "Pela emoção", se ele ainda não escolheu o porquê.
  if (!naturezaEscolhida) naturezaFolha = naturezaParaNota(document.getElementById('lancar-nota').value, sel.value);
  pintarFichas();
});
document.getElementById('chips-data').addEventListener('click', function (ev) {
  const b = ev.target.closest('[data-dia]');
  if (!b) return;
  const data = document.getElementById('lancar-data');
  if (b.dataset.dia === 'hoje') data.value = hoje();
  else if (b.dataset.dia === 'ontem') data.value = dataMais(-1);
  else {
    // O calendário do próprio aparelho; onde não abre sozinho, o campo aparece.
    data.classList.remove('escondido');
    try { data.showPicker(); } catch (e) { data.focus(); }
    return;
  }
  pintarFichas();
});

document.getElementById('teclado').addEventListener('click', function (ev) {
  const b = ev.target.closest('button');
  if (!b) return;
  if (b.hasAttribute('data-apagar')) digitos = digitos.slice(0, -1);
  // 8 dígitos: o banco recusa de R$ 1.000.000,00 para cima.
  else if (b.dataset.d && (digitos + b.dataset.d).length <= 8) digitos = (digitos + b.dataset.d).replace(/^0+(?=\d)/, '');
  pintarValor();
});

/* 16/11, pedido dele: "quando coloca o dedo em cima, fixa, ela mostra completo, como se desse
   um zoom". É um atalho a mais: o nome já cabe em duas linhas e um toque abre o lançamento
   inteiro (gesto escondido nunca é o único caminho, NN/g). Feito com pointer events e não com
   `contextmenu`, que o Safari do iPhone não dispara (WebKit 213953). Arrastar mais de 10 px é
   rolar a lista, não segurar: cancela. */
(function () {
  let relogio = null, alvo = null, x0 = 0, y0 = 0, segurou = false;
  function fecharLupa() { const l = document.getElementById('lupa'); if (l) l.remove(); }
  function abrirLupa(b) {
    const l = S.lancamentos.find(function (x) { return x.id === b.dataset.ref; });
    if (!l) return;
    fecharLupa();
    const cat = categoriaDe(l), e = l.tipo === 'entrada';
    const hora = l.em ? ' · ' + new Date(l.em).toTimeString().slice(0, 5) : '';
    const div = document.createElement('div');
    div.id = 'lupa'; div.setAttribute('role', 'status');
    div.innerHTML = '<b class="lupa-nome">' + esc(String(l.nota || '').trim() || cat || 'Sem nome') + '</b>' +
      '<span class="lupa-sub">' + esc((cat || (e ? 'Entrada' : 'Saída')) + ' · ' + porExtensoData(l.data) + hora) + '</span>' +
      '<b class="lupa-valor' + (e ? ' e-entrada' : '') + '">' + (e ? '+' : '−') + dinheiro(l.centavos) + '</b>';
    document.body.appendChild(div);
    const r = b.getBoundingClientRect(), alt = div.offsetHeight;
    const topo = r.top - alt - 10 > 8 ? r.top - alt - 10 : r.bottom + 10;
    div.style.top = Math.round(topo) + 'px';
    try { if (navigator.vibrate) navigator.vibrate(10); } catch (e2) {}
  }
  document.addEventListener('pointerdown', function (ev) {
    fecharLupa(); segurou = false;
    // v63: segurar o dedo num dia do calendário liga o "Somar dias" e marca esse dia.
    const dia = ev.target.closest && ev.target.closest('.mes-cal .cal [data-acao="dia-abrir"], .i5-cal .k5 [data-acao="dia-abrir"]');
    if (dia && ev.pointerType !== 'mouse') {
      x0 = ev.clientX; y0 = ev.clientY; segurou = false;
      const ref = dia.dataset.ref;
      relogio = setTimeout(function () {
        relogio = null; segurou = true; selModo = true;
        if (selDias.indexOf(ref) < 0) alternarSelDia(ref);
        try { if (navigator.vibrate) navigator.vibrate(10); } catch (e3) {}
        desenhar();
      }, 450);
      return;
    }
    const b = ev.target.closest && ev.target.closest('.item[data-ref]');
    if (!b || ev.pointerType === 'mouse') return;
    alvo = b; x0 = ev.clientX; y0 = ev.clientY; segurou = false;
    relogio = setTimeout(function () { relogio = null; segurou = true; abrirLupa(alvo); }, 450);
  }, { passive: true });
  document.addEventListener('pointermove', function (ev) {
    if (relogio && Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) > 10) { clearTimeout(relogio); relogio = null; }
  }, { passive: true });
  ['pointerup', 'pointercancel'].forEach(function (t) {
    document.addEventListener(t, function () { if (relogio) { clearTimeout(relogio); relogio = null; } }, { passive: true });
  });
  // quem segurou só queria ler: o toque que acaba a seguir não abre a folha de corrigir
  document.addEventListener('click', function (ev) {
    if (segurou && ev.target.closest && ev.target.closest('.item, .mes-cal .d, .i5-cal .k5')) { ev.preventDefault(); ev.stopPropagation(); }
    segurou = false;
  }, true);
  window.addEventListener('scroll', fecharLupa, { passive: true, capture: true });
})();

/* ══ v82 · LOTE 2, ETAPA A: "o dinheiro que se repete e onde ele mora" (05/12) ═══════════════════════════════
   L2.1 programados (no topo do arquivo, junto de contaValeNoMes) · L2.2 sugestão de repetição · L2.3 carteiras com
   saldo e transferência · L2.4 cartão e fatura · L2.5 "Sua semana" e "Seu mês".
   Regras de dinheiro (financas-da-casa): entrada programada nunca soma no Sobrou antes de chegar; transferência não
   é gasto (fora do Saiu e do limite do dia); fatura não conta duas vezes (a compra já contou no dia dela); um
   número, uma fonte (o cartão "Seu mês" lê as mesmas funções do Painel).
   ETAPA A = NADA NOVO VAI AO BANCO. Carteiras, transferências, respostas e vistos moram em S.config (que nunca
   sai do aparelho); os campos novos de conta e de lançamento, sync.js não envia e devolve ao ler. */
var AVISO_APARELHO = 'Neste aparelho por enquanto';
function ligadoAqui() { return !!(window.veroLigado && window.veroLigado()); }
function avisoAparelho(texto) {
  return ligadoAqui() ? '<p class="frase aviso-aparelho">' + AVISO_APARELHO + (texto ? ': ' + texto : '.') + '</p>' : '';
}
/* (o semQuebra do Painel embrulha um TEXTO; aqui: semQuebra(dinheiro(c)). Um de mesmo nome por baixo o quebrava: R$ NaN.) */

// ── L2.1 · entrada programada (salário, vale, aluguel recebido) ──────────────────────────────────────────────────
/** As datas em que a entrada cai entre `de` e `ate`. A chave do "recebido": o mês (AAAA-MM) ou, toda semana, o dia. */
function ocorrenciasDaEntrada(c, de, ate) {
  const out = [];
  if (!c || c.ativa === false || de > ate) return out;
  const fimOk = function (d) { return !ehMes(c.fim) || mesDe(d) <= c.fim; };
  if (c.cada === 'semana' || c.cada === 'quinzena') {
    const passo = c.cada === 'semana' ? 7 : 14;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.base || '')) return out;
    let d = c.base;
    if (d < de) d = somaDias(d, Math.ceil(diasEntre(d, de) / passo) * passo);
    for (let i = 0; d <= ate && i < 60; i++, d = somaDias(d, passo)) if (fimOk(d)) out.push({ chave: d, data: d });
    return out;
  }
  for (let m = mesDe(de); m <= mesDe(ate); m = mesSeguinte(m)) {
    if (ehMes(c.desde) && m < c.desde) continue;
    if (!caiNoMes(c, m)) continue;
    const d = vencimentoEm(c, m);
    if (d >= de && d <= ate) out.push({ chave: m, data: d });
  }
  return out;
}
/** A janela do "vai entrar": do começo do período de hoje até 31 dias à frente (o salário do mês que vem aparece). */
function janelaAReceber() { return { de: cicloDe(hoje()).de, ate: somaDias(hoje(), 31) }; }
/** UMA função para o que vai entrar: Contas, "Seu mês" e calc() leem daqui. NUNCA entra no livre. */
function aReceberProgramado() {
  const j = janelaAReceber(), lista = [];
  S.contas.forEach(function (c) {
    if (!ehEntrada(c) || !daVista(c)) return;
    ocorrenciasDaEntrada(c, j.de, j.ate).forEach(function (o) {
      if (!(c.pagos && c.pagos[o.chave])) lista.push({ c: c, chave: o.chave, data: o.data, centavos: centavosDe(c) });
    });
  });
  return lista.sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; });
}
function receberEntrada(alvo) {
  const p = String(alvo).split('|'), c0 = S.contas.find(function (x) { return x.id === p[0]; });
  if (!c0 || !p[1]) return;
  const chave = p[1];
  abrirForm('Recebi ' + c0.nome,
    campoValor('r-valor', 'Quanto entrou') +
    '<p class="frase">Deixe como está se foi ' + dinheiro(centavosDe(c0)) + '. Só agora ele entra no que sobrou.</p>' +
    campoDiaPago('r-dia', 'Quando entrou'),
    function () {
      const c = S.contas.find(function (x) { return x.id === p[0]; });
      if (!c) { fecharFolhas(); desenhar(); return oferecerDesfazer('Essa entrada foi apagada.', null); }
      if (c.pagos && c.pagos[chave]) { fecharFolhas(); desenhar(); return oferecerDesfazer('Essa entrada já estava marcada.', null); }
      const centavos = lerValor('r-valor') || centavosDe(c), dia = lerDiaPago('r-dia');
      if (!dia) return;
      const l = { id: id(), tipo: 'entrada', centavos: centavos, data: dia, nota: c.nome, categoria: c.categoria || '',
        conta: c.id, emprestimo: null, origem: 'mes:' + chave, em: Date.now(), vaga: c.vaga };
      S.lancamentos.push(l);
      marcarPago(c.id, chave, { data: dia, centavos: centavos, lanc: l.id });
      guardar(); fecharFolhas(); desenhar();
      oferecerDesfazer('Entrou ' + dinheiro(centavos) + (dia === hoje() ? '' : ' em ' + porExtensoData(dia)), function () {
        marcarPago(c.id, chave, null);
        S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== l.id; });
        guardar(); desenhar();
      });
    }, 'Recebi');
  document.getElementById('r-valor').value = (centavosDe(c0) / 100).toFixed(2).replace('.', ',');
  acompanharDiaPago('r-dia', 'entrou');
}

/** Débito automático: o "Paguei" de um toque, com o valor esperado, e Desfazer. */
function pagarDebito(alvo) {
  const ref = String(alvo).split('|')[0], mesAtrasado = String(alvo).split('|')[1] || null;
  const c = S.contas.find(function (x) { return x.id === ref; });
  if (!c) return;
  if (eDividida(c)) return pagarConta(alvo);
  const mes = mesAtrasado || mesDe(hoje());
  if (donoPagou(c, mes)) return oferecerDesfazer('Essa conta já estava paga.', null);
  const centavos = centavosDe(c), venc = vencimentoEm(c, mes);
  // v106: no débito automático o dinheiro saiu no vencimento, não no dia em que a pessoa tocou
  const dia = venc < hoje() ? venc : hoje(), l = lancarPagamento(c, mes, centavos, dia);
  guardar(); desenhar();
  oferecerDesfazer(c.nome + ' pago no débito automático' + (dia === hoje() ? '' : ' em ' + porExtensoData(dia)) + ' (' + dinheiro(centavos) + ')', function () {
    marcarPago(ref, mes, null);
    S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== l.id; });
    guardar(); desenhar();
  });
}

/** O jeito que a conta se repete, em palavras (vai na linha da conta). */
function textoDoRepete(c, mes) {
  if (c.cartao) return 'No cartão';
  const k = mes ? numeroDaParcela(c, mes) : 0;
  if (c.parcelas > 0) return k > 0 && k <= c.parcelas ? 'Parcela ' + k + ' de ' + c.parcelas : c.parcelas + ' parcelas';
  if (c.cada === 'ano') return 'Todo ano';
  if (c.cada === 'meses') return 'A cada ' + (Number(c.n) || 2) + ' meses';
  if (c.cada === 'semana') return 'Toda semana';
  if (c.cada === 'quinzena') return 'A cada 2 semanas';
  return '';
}
/** O que vai à frente da data na linha: "Parcela 3 de 10 · ", "Débito automático · ", "Neste aparelho por enquanto · ". */
function prefixoDoRepete(c, mes) {
  const t = [textoDoRepete(c, mes), c.debito ? 'Débito automático' : '', c.estimado ? 'Valor médio' : ''].filter(Boolean);
  return t.length ? esc(t.join(' · ')) + ' · ' : '';
}
function marcaAparelho(c) { return c.aparelho && ligadoAqui() ? '<span class="aviso-aparelho-mini">' + AVISO_APARELHO + '</span>' : ''; }

/** Próxima ocorrência de uma conta que não cai neste mês (IPVA de março, a 1.ª parcela do mês que vem). */
function proximoMesDa(c, aPartir) {
  for (let m = aPartir, i = 0; i < 25; i++, m = mesSeguinte(m)) {
    if (ehMes(c.desde) && m < c.desde) continue;
    if (ehMes(c.fim) && m > c.fim) return '';
    if (c.parcelas > 0 && ehMes(c.p1) && mesesEntre(c.p1, m) >= c.parcelas) return '';
    if (caiNoMes(c, m)) return m;
  }
  return '';
}

// ── L2.3 · carteiras com saldo e transferência (só neste aparelho) ──────────────────────────────────────────────
var TIPO_CARTEIRA = { dinheiro: 'Dinheiro', banco: 'Banco', cartao: 'Cartão de crédito' };
function carteirasAqui() { return Array.isArray(S.config.carteirasAqui) ? S.config.carteirasAqui : []; }
function transferencias() { return Array.isArray(S.config.transferencias) ? S.config.transferencias : []; }
function carteiraAqui(i) { return carteirasAqui().find(function (k) { return k.id === i; }) || null; }
function cartoesAqui() { return carteirasAqui().filter(function (k) { return k.tipo === 'cartao'; }); }
/** A carteira de quem não escolheu: a primeira que não é cartão (o "dia a dia"). */
function principalAqui() { return carteirasAqui().find(function (k) { return k.tipo !== 'cartao'; }) || null; }
/** Com conta, a carteira deste aparelho é de quem está aqui: o que a outra pessoa lançou não mora nela. */
function ehDaPessoa(l) { return !haContas() || (l.vaga || minhaVaga()) === minhaVaga(); }
function carteiraDoLanc(l) {
  if (l.cart && carteiraAqui(l.cart)) return l.cart;
  if (l.cart && (S.config.cartoesApagados || []).indexOf(l.cart) >= 0) return null;   // 28/12: descontava a compra duas vezes
  if (!ehDaPessoa(l)) return null;
  const p = principalAqui();
  return p ? p.id : null;
}
/** Saldo = o que tinha ao criar + o que entrou − o que saiu desde então ± transferências. Cartão: negativo = o que deve.
    Só lê lançamentos e transferências: nenhum número próprio, nenhuma soma no Sobrou. */
function saldoDaCarteira(k) {
  let s = k.saldo || 0;
  const desde = k.desde || '0000-00-00';
  /* v89 (18/12, "conferir com a carteira"): quando o saldo foi dito num momento (k.em), o que foi lançado
     ANTES desse momento já está dentro do valor que a pessoa digitou. Sem isto, conferir às 23h somava de
     novo o mercado das 10h. Vale também para o que foi lançado depois com data de antes (já estava no bolso). */
  const antes = function (data, em) { return data < desde || (data === desde && (em || 0) <= k.em); };
  S.lancamentos.forEach(function (l) {
    if (carteiraDoLanc(l) !== k.id) return;
    if (k.tipo !== 'cartao' && (k.em ? antes(l.data, l.em) : (!l.cart && l.data < desde))) return;   // 28/12: no cartão conta toda compra marcada nele, como na fatura
      // o histórico de antes já está no saldo que a pessoa disse
    s += l.tipo === 'entrada' ? l.centavos : -l.centavos;
  });
  transferencias().forEach(function (t) {
    if (k.em && k.tipo !== 'cartao' && antes(t.data, t.em)) return;
    if (t.para === k.id) s += t.centavos;
    if (t.de === k.id) s -= t.centavos;
  });
  return s;
}
function guardarAqui(chave, lista) { S.config[chave] = lista; guardar(); }
/** Desfazer do que mora em S.config (o Desfazer comum só volta lançamentos, contas e empréstimos). */
function comDesfazerAqui(texto, acao) {
  const antes = JSON.stringify({ k: carteirasAqui(), t: transferencias(), n: S.config.repeteNao || [] });
  const repor = reporDe(JSON.stringify(S));
  acao();
  fecharFolhas(); desenhar();
  oferecerDesfazer(texto, function () {
    const a = JSON.parse(antes);
    S.config.carteirasAqui = a.k; S.config.transferencias = a.t; S.config.repeteNao = a.n;
    repor();
  });
}

function camposCarteira(k) {
  const tipo = k ? k.tipo : 'banco';
  return campoTexto('k-nome', 'Nome', 'maxlength="28" placeholder="Nubank, Carteira, Cartão Visa"') +
    '<div class="campo"><span class="rotulo">Tipo</span><div class="chips" id="k-tipos">' +
      Object.keys(TIPO_CARTEIRA).map(function (t) {
        return '<button type="button" class="ficha-op' + (t === tipo ? ' activo' : '') + '" data-acao="k-tipo" data-ref="' + t + '" aria-pressed="' + (t === tipo) + '">' + TIPO_CARTEIRA[t] + '</button>';
      }).join('') + '</div><input type="hidden" id="k-tipo" value="' + tipo + '"></div>' +
    '<div id="k-comum"' + (tipo === 'cartao' ? ' hidden' : '') + '>' + campoValor('k-saldo', 'Quanto tem nela hoje (se quiser)') + '</div>' +
    '<div id="k-cartao"' + (tipo === 'cartao' ? '' : ' hidden') + '>' +
      campoValor('k-deve', 'Quanto já deve neste cartão (se quiser)') +
      '<label class="campo"><span class="rotulo">A fatura fecha todo dia</span><input type="number" id="k-fecha" min="1" max="31" inputmode="numeric"></label>' +
      '<label class="campo"><span class="rotulo">E vence todo dia</span><input type="number" id="k-vence" min="1" max="31" inputmode="numeric"></label>' +
    '</div>' + avisoAparelho('as outras pessoas da casa e seus outros aparelhos ainda não veem as carteiras daqui');
}
function tipoDaFolhaCarteira(t) {
  const campo = document.getElementById('k-tipo');
  if (!campo || !TIPO_CARTEIRA[t]) return;
  campo.value = t;
  document.querySelectorAll('#k-tipos .ficha-op').forEach(function (b) { const on = b.dataset.ref === t; b.classList.toggle('activo', on); b.setAttribute('aria-pressed', String(on)); });
  document.getElementById('k-comum').hidden = t === 'cartao';
  document.getElementById('k-cartao').hidden = t !== 'cartao';
}
function lerCarteira() {
  const nome = document.getElementById('k-nome').value.trim().slice(0, 28), tipo = document.getElementById('k-tipo').value;
  if (!nome) return { erro: 'Falta o nome da carteira.' };
  const k = { nome: nome, tipo: TIPO_CARTEIRA[tipo] ? tipo : 'banco' };
  if (k.tipo === 'cartao') {
    k.fecha = Math.min(31, Math.max(1, Number(document.getElementById('k-fecha').value) || 0));
    k.vence = Math.min(31, Math.max(1, Number(document.getElementById('k-vence').value) || 0));
    if (!Number(document.getElementById('k-fecha').value) || !Number(document.getElementById('k-vence').value)) return { erro: 'Falta o dia em que a fatura fecha e o dia em que vence.' };
    k.saldo = -lerValor('k-deve');
  } else k.saldo = lerValor('k-saldo');
  return k;
}
function novaCarteiraAqui() {
  abrirForm('Nova carteira', camposCarteira(null), function () {
    const k = lerCarteira();
    if (k.erro) return oferecerDesfazer(k.erro, null);
    if (carteirasAqui().some(function (x) { return x.nome.toLowerCase() === k.nome.toLowerCase(); })) return oferecerDesfazer('Já existe uma carteira com esse nome.', null);
    k.id = 'k' + id(); k.desde = hoje(); k.em = Date.now();   // v89: o saldo dito agora já tem o que foi lançado hoje
    comDesfazerAqui('Carteira criada', function () { guardarAqui('carteirasAqui', carteirasAqui().concat([k])); });
  }, 'Criar carteira');
}
/** O que as compras e os pagamentos marcados neste cartão já mudaram na dívida (compra é negativo). */
function movimentoDoCartao(ref) {
  let s = 0;
  S.lancamentos.forEach(function (l) { if (l.cart === ref) s += l.tipo === 'entrada' ? l.centavos : -l.centavos; });
  transferencias().forEach(function (t) { if (t.para === ref) s += t.centavos; if (t.de === ref) s -= t.centavos; });
  return s;
}
function editarCarteiraAqui(ref) {
  const k0 = carteiraAqui(ref);
  if (!k0) return;
  abrirForm('Editar carteira', camposCarteira(k0) +
    botaoApagar('apagar-carteira-aqui', k0.id, 'Apagar esta carteira'), function () {
    const k = lerCarteira();
    if (k.erro) return oferecerDesfazer(k.erro, null);
    if (k.tipo === k0.tipo && document.getElementById(campoSaldo).value === saldoNaTela) k.saldo = k0.saldo;   // não mexeu no saldo
    else if (k.tipo === 'cartao') k.saldo -= movimentoDoCartao(k0.id);   // 28/12: só a diferença, senão a fatura somava as compras de novo
    else { k.desde = hoje(); k.em = Date.now(); }   // 28/12: disse o de hoje; o que foi lançado antes já está dentro
    comDesfazerAqui('Carteira corrigida', function () {
      guardarAqui('carteirasAqui', carteirasAqui().map(function (x) { return x.id === ref ? Object.assign({}, x, k) : x; }));
    });
  });
  document.getElementById('k-nome').value = k0.nome;
  const agora = saldoDaCarteira(k0), campoSaldo = k0.tipo === 'cartao' ? 'k-deve' : 'k-saldo';
  if (k0.tipo === 'cartao') {
    document.getElementById('k-fecha').value = k0.fecha || '';
    document.getElementById('k-vence').value = k0.vence || '';
    if (agora < 0) document.getElementById('k-deve').value = (-agora / 100).toFixed(2).replace('.', ',');
  } else if (agora > 0) document.getElementById('k-saldo').value = (agora / 100).toFixed(2).replace('.', ',');
  const saldoNaTela = document.getElementById(campoSaldo).value;
}
/** Apagar a carteira não apaga dinheiro nenhum: os lançamentos voltam para a carteira do dia a dia. */
function apagarCarteiraAqui(ref) {
  const era = carteiraAqui(ref);
  comDesfazerAqui('Carteira apagada. Os lançamentos continuam no app.', function () {
    if (era && era.tipo === 'cartao') S.config.cartoesApagados = (S.config.cartoesApagados || []).concat([ref]);
    guardarAqui('carteirasAqui', carteirasAqui().filter(function (x) { return x.id !== ref; }));
  });
}
function opcoesCarteirasAqui(atual, filtro) {
  return carteirasAqui().filter(filtro || function () { return true; }).map(function (k) {
    return '<option value="' + esc(k.id) + '"' + (k.id === atual ? ' selected' : '') + '>' + esc(k.nome) + '</option>';
  }).join('');
}
/** Transferir não é gastar: não é lançamento, não entra no Saiu nem no limite do dia. Só muda os saldos. */
function transferir(deId, paraId, centavos, nota) {
  const t = { id: 't' + id(), de: deId || '', para: paraId || '', centavos: centavos, data: hoje(), nota: nota || '', em: Date.now() };
  guardarAqui('transferencias', transferencias().concat([t]));
  return t;
}
/* ── v89 · CONFERIR COM A CARTEIRA (18/12, pedido dele) ─────────────────────────────────────────────────
   Ele, no celular: "tá −401... não tá com o dinheiro que eu estou na carteira". O −401 era o RESULTADO de
   dezembro (entrou − saiu), não o saldo: o app nunca soube com quanto o mês começou. A contabilidade chama
   isso de confundir resultado com caixa; o remédio é a conciliação: a pessoa diz quanto TEM, e daí para a
   frente cada lançamento soma ou tira. Reusa a carteira do dia a dia (L2.3); não é lançamento, então não
   entra no Saiu, no Para onde foi nem no limite do dia. O "Sobrou" do mês continua dizendo o mês. */
function linhaCarteiraHeroi() {
  if (inicioVista !== 'hoje') return '';
  const p = principalAqui();
  if (!p) return '<button type="button" class="v2-carteira vazia" data-acao="conferir-carteira">' + icone('carteira') +
    '<span>Quanto você tem na carteira agora?</span><b>Conferir</b></button>';
  const s = saldoDaCarteira(p), quando = p.em ? (p.desde === hoje() ? 'conferido hoje' : 'conferido ' + dataCurta(p.desde)) : '';
  return '<button type="button" class="v2-carteira" data-acao="conferir-carteira" aria-label="Na carteira agora: ' + dinheiro(s) + '. Conferir com a carteira">' +
    icone('carteira') + '<span>Na carteira agora' + (quando ? ' <small>· ' + quando + '</small>' : '') + '</span>' +
    '<b data-centavos="' + s + '">' + (s < 0 ? '−' : '') + dinheiro(Math.abs(s)) + '</b></button>';
}
function abrirConferir() {
  const p = principalAqui(), atual = p ? saldoDaCarteira(p) : null;
  abrirForm('Conferir com a carteira',
    '<p class="frase">Quanto você tem agora, somando o dinheiro na mão e o da conta do dia a dia?</p>' +
    campoValor('cf-valor', 'Tenho agora') +
    '<p class="frase">' + (p ? 'Pelo que foi lançado, o Vero acha que são <b>' + dinheiro(atual) + '</b>. ' : '') +
      'O valor que você disser vira o ponto de partida: não conta como gasto nem como entrada, e o resultado do mês continua o mesmo.</p>' +
    avisoAparelho('o celular e o computador conferem cada um o seu'),
    function () {
      const c = centavosDigitados(document.getElementById('cf-valor').value);
      if (!(c >= 0) || c > 99999999) return oferecerDesfazer('Falta o valor (pode ser zero).', null);
      comDesfazerAqui('Carteira conferida: ' + dinheiro(c), function () {
        const agora = { saldo: c, desde: hoje(), em: Date.now() };
        if (p) guardarAqui('carteirasAqui', carteirasAqui().map(function (x) { return x.id === p.id ? Object.assign({}, x, agora) : x; }));
        else guardarAqui('carteirasAqui', carteirasAqui().concat([Object.assign({ id: 'k' + id(), nome: 'Dia a dia', tipo: 'dinheiro' }, agora)]));
      });
    }, 'Conferir');
  if (p && atual >= 0) document.getElementById('cf-valor').placeholder = (atual / 100).toFixed(2).replace('.', ',');
}

function abrirTransferir() {
  const ks = carteirasAqui();
  if (ks.length < 2) return oferecerDesfazer('Crie duas carteiras para transferir entre elas.', null);
  const p = principalAqui() || ks[0];
  abrirForm('Transferir',
    '<label class="campo"><span class="rotulo">De</span><select id="t-de">' + opcoesCarteirasAqui(p.id) + '</select></label>' +
    '<label class="campo"><span class="rotulo">Para</span><select id="t-para">' + opcoesCarteirasAqui((ks.find(function (k) { return k.id !== p.id; }) || {}).id) + '</select></label>' +
    campoValor('t-valor', 'Quanto') +
    '<p class="frase">Transferir não é gastar: não entra no Saiu nem no limite do dia.</p>',
    function () {
      const de = document.getElementById('t-de').value, para = document.getElementById('t-para').value, c = lerValor('t-valor');
      if (!c) return oferecerDesfazer('Falta o valor.', null);
      if (de === para) return oferecerDesfazer('Escolha duas carteiras diferentes.', null);
      comDesfazerAqui('Transferido ' + dinheiro(c), function () { transferir(de, para, c); });
    }, 'Transferir');
}

// ── L2.4 · cartão e fatura ──────────────────────────────────────────────────────────────────────────────────────
function diaNoMes(mes, d) { return mes + '-' + p2(Math.min(Math.max(1, Number(d) || 1), diasNoMes(mes))); }
/** Fecha no dia F: a compra feita ATÉ o dia F entra na fatura que fecha nele. */
function ultimoFechamento(k, ref) { const m = mesDe(ref), f = diaNoMes(m, k.fecha); return f <= ref ? f : diaNoMes(mesSomado(m, -1), k.fecha); }
function vencimentoDaFatura(k, fech) { const m = mesDe(fech); return Number(k.vence) > Number(k.fecha) ? diaNoMes(m, k.vence) : diaNoMes(mesSeguinte(m), k.vence); }
/** A fatura do cartão. "Fechada" = tudo comprado até o último fechamento menos o que já foi pago (o mais antigo
    primeiro); "aberta" = o que entra na próxima. Nada disto soma no Sobrou: cada compra já contou no dia dela. */
function faturaDoCartao(k) {
  const h = hoje(), ult = ultimoFechamento(k, h), prox = diaNoMes(mesSeguinte(mesDe(ult)), k.fecha);
  let antes = -(k.saldo || 0), depois = 0, pago = 0;
  S.lancamentos.forEach(function (l) {
    if (l.cart !== k.id) return;
    const v = l.tipo === 'saida' ? l.centavos : -l.centavos;
    if (l.data <= ult) antes += v; else depois += v;
  });
  transferencias().forEach(function (t) { if (t.para === k.id) pago += t.centavos; if (t.de === k.id) pago -= t.centavos; });
  const fechada = Math.max(0, antes - pago), aberta = Math.max(0, depois - Math.max(0, pago - antes));
  return { fechou: ult, vence: vencimentoDaFatura(k, ult), fechada: fechada, fecha: prox, venceAberta: vencimentoDaFatura(k, prox), aberta: aberta };
}
function pagarFatura(ref) {
  const k = carteiraAqui(ref);
  if (!k) return;
  const f = faturaDoCartao(k), origens = carteirasAqui().filter(function (x) { return x.tipo !== 'cartao'; });
  abrirForm('Pagar a fatura de ' + k.nome,
    campoValor('f-valor', 'Quanto vai pagar') +
    (origens.length ? '<label class="campo"><span class="rotulo">Sai de</span><select id="f-de">' + opcoesCarteirasAqui((principalAqui() || {}).id, function (x) { return x.tipo !== 'cartao'; }) + '</select></label>' : '') +
    '<p class="frase">As compras já contaram no Saiu quando você comprou. Pagar a fatura não sai de novo do que sobrou.</p>',
    function () {
      const c = lerValor('f-valor');
      if (!c) return oferecerDesfazer('Falta o valor.', null);
      const de = document.getElementById('f-de') ? document.getElementById('f-de').value : '';
      comDesfazerAqui('Fatura paga: ' + dinheiro(c), function () { transferir(de, k.id, c, 'Fatura ' + k.nome); });
    }, 'Paguei a fatura');
  document.getElementById('f-valor').value = ((f.fechada || f.aberta) / 100).toFixed(2).replace('.', ',');
}
function dataMaisMeses(data, k) { const m = mesSomado(mesDe(data), k); return diaNoMes(m, diaDe(data)); }
/** A compra parcelada no cartão: a 1.ª parcela é lançada na hora; as outras viram lançamento no dia delas
    (o mesmo dia do mês da compra), e cada uma cai na sua fatura. "R$ 1.000 em 10x conta R$ 100 por mês." */
function comprarParcelado(l, n) {
  const total = l.centavos, base = Math.floor(total / n), primeira = total - base * (n - 1);
  const c = { id: id(), tipo: 'saida', nome: (l.nota || l.categoria || 'Compra no cartão').slice(0, 40), centavos: base, dia: diaDe(l.data), ativa: true,
    pagos: {}, vaga: l.vaga, desde: mesDe(l.data), p1: mesDe(l.data), parcelas: n, cartao: l.cart, compra: l.data, total0: total, lancados: [1],
    categoria: l.categoria || '', natureza: l.natureza || '', aparelho: true };
  l.centavos = primeira; l.prog = c.id; l.parc = 1; l.nota = c.nome + ' (1 de ' + n + ')';
  S.contas.push(c);
  postarParcelas();
  return c;
}
function postarParcelas() {
  const h = hoje();
  let mudou = false;
  S.contas.forEach(function (c) {
    if (!c.cartao || !(c.parcelas > 1) || !/^\d{4}-\d{2}-\d{2}$/.test(c.compra || '')) return;
    if (!Array.isArray(c.lancados)) c.lancados = [1];
    for (let k = 2; k <= c.parcelas; k++) {
      if (c.lancados.indexOf(k) >= 0) continue;
      const d = dataMaisMeses(c.compra, k - 1);
      if (d > h) break;
      S.lancamentos.push({ id: id(), tipo: 'saida', centavos: c.centavos, data: d, nota: c.nome + ' (' + k + ' de ' + c.parcelas + ')',
        categoria: c.categoria || '', natureza: c.natureza || '', ocasiao: '', conta: null, emprestimo: null, em: Date.now(), vaga: c.vaga,
        cart: c.cartao, prog: c.id, parc: k });
      c.lancados.push(k);
      mudou = true;
    }
  });
  if (mudou) guardar();
  return mudou;
}
/** A parcela mais nova já lançada ("3 de 10") e se a compra ainda tem o que mostrar. */
function andamentoParcelado(c) {
  const feitas = (c.lancados || [1]).reduce(function (a, k) { return Math.max(a, k); }, 0);
  const ultima = dataMaisMeses(c.compra, c.parcelas - 1);
  return { feitas: feitas, falta: Math.max(0, c.parcelas - feitas), proxima: feitas < c.parcelas ? dataMaisMeses(c.compra, feitas) : '', ultima: ultima,
    mostra: feitas < c.parcelas || mesDe(ultima) >= mesDe(hoje()) };
}
/** Correção 05-06/12: quantas parcelas ainda vêm depois desta (as que postarParcelas ainda vai lançar e as já lançadas
    com número maior). 0 = não é parcela, a compra já parou ou esta é a última: apaga como sempre, sem perguntar. */
function proximasDaParcela(l) {
  if (!l || !l.prog) return 0;
  const c = S.contas.find(function (x) { return x.id === l.prog; });
  if (!c || !c.cartao || !(c.parcelas > 1)) return 0;
  const k = l.parc || 1, feitas = (c.lancados || [1]).reduce(function (a, x) { return Math.max(a, x); }, 0);
  const jaLancadas = S.lancamentos.filter(function (x) { return x.prog === c.id && (x.parc || 1) > k; }).length;
  return Math.max(0, c.parcelas - Math.max(feitas, k)) + jaLancadas;
}
/** "Só esta parcela": a linha sai e as próximas continuam. "Esta e as próximas": a linha e as de número maior saem,
    e a compra para de lançar (a programação sai, como em "Parar de lançar as próximas"). As que já passaram ficam. */
function apagarParcela(eProximas) {
  const l = S.lancamentos.find(function (x) { return x.id === emEdicao; });
  if (!l) { fecharFolhas(); desenhar(); return; }
  const antes = JSON.stringify(S);
  if (eProximas && l.prog) {
    const prog = l.prog, k = l.parc || 1;
    S.lancamentos = S.lancamentos.filter(function (x) { return x.id !== l.id && !(x.prog === prog && (x.parc || 1) > k); });
    S.contas = S.contas.filter(function (c) { return c.id !== prog; });
    guardar();
  } else removerLancamento(l.id);
  fecharFolhas();
  desenhar();
  oferecerDesfazer(eProximas ? 'Parcela apagada. As próximas não vão entrar.' : 'Parcela apagada. As próximas continuam.', reporDe(antes));
}
function apagarParcelado(ref) {
  comDesfazer('Parcelamento apagado. As parcelas já lançadas continuam no app.', function () {
    S.contas = S.contas.filter(function (c) { return c.id !== ref; });
    guardar();
  });
}
function editarParcelado(c) {
  const a = andamentoParcelado(c), k = carteiraAqui(c.cartao);
  abrirForm(c.nome,
    '<p class="frase">' + esc((k ? k.nome + ' · ' : '') + c.parcelas + ' parcelas de ') + semQuebra(dinheiro(c.centavos)) + '. Compra de ' + porExtensoData(c.compra) + '.</p>' +
    '<p class="frase">Lançadas: ' + a.feitas + ' de ' + c.parcelas + (a.proxima ? '. A próxima entra em ' + porExtensoData(a.proxima) + '.' : '.') + '</p>' +
    avisoAparelho('as parcelas futuras só são lançadas aqui') +
    botaoApagar('apagar-parcelado', c.id, 'Parar de lançar as próximas'), null);
}

// ── L2.2 · o app sugere a repetição ─────────────────────────────────────────────────────────────────────────────
/* [INCERTO, do plano] 3 meses seguidos, valor ± 15%, dia ± 3. Uma vez por mês e UM lançamento por mês: o mercado
   da semana (4 por mês) não vira conta. "Não" guarda a chave em S.config.repeteNao e não volta a perguntar. */
var REPETE_MESES = 3, REPETE_VALOR = 0.15, REPETE_DIA = 3;
function chaveDoGasto(l) {
  const n = sinNorm(l.nota).trim().replace(/\s+/g, ' ');
  return n ? 'n:' + n : l.categoria ? 'c:' + sinNorm(l.categoria) : '';
}
function mediana(v) { const s = v.slice().sort(function (a, b) { return a - b; }); return s[Math.floor(s.length / 2)]; }
function sugestoesDeRepeticao() {
  const nao = S.config.repeteNao || [], mesH = mesDe(hoje()), porChave = {};
  const nomes = S.contas.map(function (c) { return sinNorm(c.nome).trim(); });
  const desde = mesSomado(mesH, -REPETE_MESES) + '-01';
  lancamentosVistos().forEach(function (l) {
    if (l.tipo !== 'saida' || l.conta || l.emprestimo || l.origem || l.prog || l.data < desde || emprestimoDeOrigem(l)) return;
    const k = chaveDoGasto(l), m = mesDe(l.data);
    if (!k) return;
    porChave[k] = porChave[k] || {};
    (porChave[k][m] = porChave[k][m] || []).push(l);
  });
  const out = [];
  Object.keys(porChave).forEach(function (k) {
    if (nao.indexOf(k) >= 0) return;
    const pm = porChave[k];
    if (pm[mesH] && pm[mesH].length > 1) return;   // duas vezes neste mês: não é do mês
    [0, 1].some(function (atras) {
      const meses = [];
      for (let i = REPETE_MESES - 1; i >= 0; i--) meses.push(mesSomado(mesH, -i - atras));
      if (!meses.every(function (m) { return pm[m] && pm[m].length === 1; })) return false;
      const ls = meses.map(function (m) { return pm[m][0]; });
      const v = mediana(ls.map(function (l) { return l.centavos; })), d = mediana(ls.map(function (l) { return diaDe(l.data); }));
      if (!ls.every(function (l) { return Math.abs(l.centavos - v) <= v * REPETE_VALOR && Math.abs(diaDe(l.data) - d) <= REPETE_DIA; })) return false;
      const ult = ls[ls.length - 1], nome = String(ult.nota || '').trim() || ult.categoria || 'Gasto';
      if (nomes.indexOf(sinNorm(nome.slice(0, 40)).trim()) < 0) out.push({ chave: k, nome: nome.slice(0, 40), centavos: ult.centavos, dia: d, jaEsteMes: !!(pm[mesH] && pm[mesH].length) });
      return true;
    });
  });
  return out.sort(function (a, b) { return b.centavos - a.centavos; });
}
function cartaoSugestao() {
  const s = sugestoesDeRepeticao()[0];
  if (!s) return '';
  return '<div class="pergunta-vero sugestao-repete" data-chave="' + esc(s.chave) + '"><p>' + esc(s.nome) + ' aparece todo mês, perto do dia ' + s.dia +
      ', por volta de ' + semQuebra(dinheiro(s.centavos)) + '. Isto se repete todo mês. Virar conta?</p>' +
    '<div class="pergunta-botoes"><button class="btn primario" data-acao="repete-sim" data-ref="' + esc(s.chave) + '">Sim, virar conta</button>' +
    '<button class="btn contorno" data-acao="repete-nao" data-ref="' + esc(s.chave) + '">Não</button></div></div>';
}
/** v95: as respostas do banco de perguntas. Cada uma conta como a pergunta do dia e oferece Desfazer. */
/** v96: Desfazer de verdade para as respostas do cérebro. O comDesfazerAqui só devolve 3 marcas do aparelho
    (carteiras, transferências, repeteNao) e o comDesfazer só os dados: a marca da resposta (avisoAntes, foraVisto,
    diasFechados...) ficava. Prova que pegou: prova-sabe.js, 18/12 22h20. Aqui volta só o que esta ação mudou em
    S.config (a vez do dia não volta) e, nos dados, o que ela criou. */
function comDesfazerCerebro(texto, acao) {
  const c0 = JSON.parse(JSON.stringify(S.config)), antes = JSON.stringify(S);
  acao();
  const repor = reporDe(antes), c1 = S.config;
  const mudou = Object.keys(Object.assign({}, c0, c1)).filter(function (k) {
    return k !== 'perguntouEm' && k !== 'respostasCerebro' && JSON.stringify(c0[k]) !== JSON.stringify(c1[k]);
  });
  fecharFolhas(); desenhar();
  oferecerDesfazer(texto, function () {
    mudou.forEach(function (k) { if (c0[k] === undefined) delete S.config[k]; else S.config[k] = c0[k]; });
    repor();
  });
}
function responderBanco(acao, ref) {
  const cfg = function (k, v) { S.config[k] = Object.assign({}, S.config[k] || {}); S.config[k][ref] = v; };
  const lista = function (k) { S.config[k] = (S.config[k] || []).concat([ref]); };
  marcarPerguntaRespondida();
  if (acao === 'aviso-antes') {
    const c = S.contas.find(function (x) { return x.id === ref; }); if (!c) return desenhar();
    return comDesfazerCerebro(c.nome + ' vai aparecer no Início ' + AVISO_ANTES_DIAS + ' dias antes de vencer', function () { cfg('avisoAntes', AVISO_ANTES_DIAS); guardar(); });
  }
  if (acao === 'aviso-antes-nao') return comDesfazerCerebro('Certo, não pergunto de novo', function () { lista('avisoAntesNao'); guardar(); });
  if (acao === 'entrada-cai-nao') return comDesfazerCerebro('Certo, não pergunto de novo', function () { lista('entradaNao'); guardar(); });
  if (acao === 'entrada-cai') {
    const e = entradaQueSeRepete(); if (!e || e.chave !== ref) return desenhar();
    const mes = mesDe(hoje());
    return comDesfazerCerebro(e.nome + ': vai aparecer em "Vai entrar" todo mês', function () {
      // A deste mês já entrou (ou o dia já passou): começa no mês que vem, para não contar duas vezes.
      S.contas.push({ id: id(), nome: e.nome, centavos: e.centavos, tipo: 'entrada', cada: 'mes', dia: e.dia, categoria: e.categoria,
        ativa: true, pagos: {}, vaga: donoPadrao(), desde: e.jaEsteMes || e.dia < diaDe(hoje()) ? mesSeguinte(mes) : mes, aparelho: true });
      guardar();
    });
  }
  if (acao === 'fora-uma') return comDesfazerCerebro('Anotado: só desta vez. Fica marcado na lista', function () { cfg('foraVisto', 'uma'); guardar(); });
  if (acao === 'fora-mes') {
    const l = S.lancamentos.find(function (x) { return x.id === ref; }); if (!l) return desenhar();
    const nome = (String(l.nota || '').trim() || categoriaDe(l) || 'Gasto').slice(0, 40);
    return comDesfazerCerebro(nome + ' virou conta de todo mês', function () {
      cfg('foraVisto', 'mes');
      // O deste mês já foi lançado: a conta começa no mês que vem.
      S.contas.push({ id: id(), nome: nome, centavos: l.centavos, dia: diaDe(l.data), categoria: categoriaDe(l) || '', ativa: true, pagos: {},
        vaga: donoPadrao(), desde: mesSeguinte(mesDe(hoje())) });
      guardar();
    });
  }
  if (acao === 'vazio-fechar') return comDesfazerCerebro(rotuloDoDia(ref) + ': fechado, sem gasto', function () { cfg('diasFechados', true); guardar(); });
  if (acao === 'vazio-lancar') { guardar(); desenhar(); return lancarNoDia(ref); }
}
function responderRepeticao(chave, sim) {
  const s = sugestoesDeRepeticao().find(function (x) { return x.chave === chave; });
  if (!s) return;
  marcarPerguntaRespondida();   // v91: respondeu, acabou a pergunta de hoje (o Desfazer não devolve a vez)
  if (!sim) return comDesfazerAqui('Não vou perguntar de novo.', function () { S.config.repeteNao = (S.config.repeteNao || []).concat([chave]); guardar(); });
  // O deste mês já foi lançado: a conta começa no mês que vem (senão contava duas vezes no Sobrou).
  const mes = mesDe(hoje());
  comDesfazer(s.nome + ' virou conta', function () {
    S.contas.push({ id: id(), nome: s.nome, centavos: s.centavos, dia: s.dia, ativa: true, pagos: {}, vaga: donoPadrao(),
      desde: s.jaEsteMes || s.dia < diaDe(hoje()) ? mesSeguinte(mes) : mes });
    guardar();
  });
}

// ── L2.5 · "Sua semana" e "Seu mês" ─────────────────────────────────────────────────────────────────────────────
/** Qual cartão é devido agora: "Seu mês" no dia 1 (ou na primeira abertura do mês), "Sua semana" no domingo
    depois das 18h (ou na segunda). Um por vez, e cada um aparece num dia só: depois de visto, não volta. */
function revisaoDevida() {
  const vista = S.config.revisaoVista || {}, h = hoje(), agora = new Date();
  const livre = function (k) { return !vista[k] || vista[k] === h; };
  const tem = function (P) { return lancamentosVistos().some(function (l) { return l.data >= P.de && l.data <= P.ate; }); };
  const pm = periodoPainel('mes', -1), km = 'mes:' + mesDe(pm.de);
  if (livre(km) && tem(pm)) return { tipo: 'mes', chave: km, P: pm, antes: periodoPainel('mes', -2), ate: somaDias(mesSeguinte(mesDe(h)) + '-01', -1) };
  const w = agora.getDay();
  if ((w === 0 && agora.getHours() >= 18) || w === 1) {
    const ps = periodoPainel('semana', -1), ks = 'sem:' + ps.de;
    if (livre(ks) && tem(ps)) return { tipo: 'semana', chave: ks, P: ps, antes: periodoPainel('semana', -2), ate: somaDias(h, 6) };
  }
  return null;
}
/** Os números do cartão, das MESMAS funções do Painel (resumoEntre e paraOndeEntre sobre periodoPainel). */
function numerosDaRevisao(rv) {
  const r = resumoEntre(rv.P.de, rv.P.ate), ag = paraOndeEntre(rv.P.de, rv.P.ate), an = paraOndeEntre(rv.antes.de, rv.antes.ate);
  const antes = {};
  an.lista.forEach(function (c) { antes[c.nome.toLowerCase()] = c.centavos; });
  // v106: a regra do Painel. Sem o período anterior inteiro registrado, tudo parecia ter "subido"
  const compara = rv.antes.de >= primeiroDia();
  let subiu = null;
  if (compara) ag.lista.forEach(function (c) {
    const d = c.centavos - (antes[c.nome.toLowerCase()] || 0);
    if (d > 0 && (!subiu || d > subiu.dif)) subiu = { nome: c.nome, dif: d, agora: c.centavos, antes: antes[c.nome.toLowerCase()] || 0 };
  });
  return { entrou: r.entradas, saiu: r.saidas, sobrou: r.resultado, subiu: subiu, compara: compara, saiuCategorias: ag.total };
}
function oQueVem(ate) {
  const h = hoje(), itens = [];
  // pelas datas, não pelo período: com o período semanal, a conta do dia 12 é do "próximo" e sumia daqui
  contasVistas().forEach(function (c) {
    for (let m = mesDe(h); m <= mesDe(ate); m = mesSeguinte(m)) {
      const venc = vencimentoEm(c, m);
      if (venc >= h && venc <= ate && contaValeNoMes(c, m) && faltaDaConta(c, m) > 0) itens.push({ data: venc, texto: c.nome, centavos: faltaDaConta(c, m), sinal: '−' });
    }
  });
  aReceberProgramado().forEach(function (x) { if (x.data >= h && x.data <= ate) itens.push({ data: x.data, texto: x.c.nome, centavos: x.centavos, sinal: '+' }); });
  return itens.sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; });
}
/* v106: o cartão fica lá embaixo no celular e contava como visto só por ter sido desenhado: sumia no dia seguinte sem ninguém ter lido.
   Agora conta quando um terço dele aparece na tela. "Fechar" continua fechando de vez. */
var olhoRevisao = null;
function marcarRevisaoVista(chave) {
  const vista = S.config.revisaoVista || (S.config.revisaoVista = {});
  if (!vista[chave]) { vista[chave] = hoje(); guardar(); }
}
function olharRevisao() {
  if (olhoRevisao) { olhoRevisao.disconnect(); olhoRevisao = null; }
  if (typeof IntersectionObserver === 'undefined') return;
  const c = document.querySelector('#tela .revisao[data-chave]');
  if (!c || (S.config.revisaoVista || {})[c.dataset.chave]) return;
  olhoRevisao = new IntersectionObserver(function (vs) {
    if (!vs.some(function (v) { return v.isIntersecting; })) return;
    olhoRevisao.disconnect(); olhoRevisao = null;
    marcarRevisaoVista(c.dataset.chave);
  }, { threshold: 0.34 });
  olhoRevisao.observe(c);
}
function cartaoRevisao() {
  const rv = revisaoDevida();
  if (!rv) return '';
  if (typeof IntersectionObserver === 'undefined') marcarRevisaoVista(rv.chave);   // sem como saber se apareceu: vale o desenho, como antes
  const x = numerosDaRevisao(rv), mes = rv.tipo === 'mes';
  // "em relação a outubro" e "em relação à semana anterior" (antes saía "a a semana")
  const nomeAntes = mes ? 'a ' + MESES[Number(rv.antes.de.slice(5, 7)) - 1] : 'à semana anterior';
  const vem = oQueVem(rv.ate), mostra = vem.slice(0, 3);
  return '<section class="bloco revisao" aria-label="' + (mes ? 'Seu mês' : 'Sua semana') + '" data-revisao="' + rv.tipo + '"' +
      ' data-de="' + rv.P.de + '" data-ate="' + rv.P.ate + '" data-entrou="' + x.entrou + '" data-saiu="' + x.saiu + '" data-sobrou="' + x.sobrou + '" data-chave="' + esc(rv.chave) + '">' +
    '<div class="seu-dia-cab"><span class="rotulo">' + (mes ? 'Seu mês' : 'Sua semana') + '</span><b>' + esc(mes ? MESES[Number(rv.P.de.slice(5, 7)) - 1] : rv.P.nome) + '</b></div>' +
    '<div class="seu-dia-trio">' +
      '<div><span>Entrou</span><b>' + dinheiro(x.entrou) + '</b>' + quandoEntrou(rv, x.entrou) + '</div>' +
      '<div><span>Saiu</span><b>' + dinheiro(x.saiu) + '</b></div>' +
      '<div><span>Sobrou</span><b' + (x.sobrou < 0 ? ' class="neg"' : '') + '>' + comSinal(x.sobrou) + '</b></div>' +
    '</div>' +
    '<p class="seu-dia-sub">' + (x.subiu ? esc(x.subiu.nome) + ' subiu ' + semQuebra(dinheiro(x.subiu.dif)) + ' em relação ' + esc(nomeAntes) + '.'
      : !x.compara ? 'Ainda não há ' + (mes ? 'um mês inteiro' : 'uma semana inteira') + ' antes para comparar.'
      : 'Nenhuma categoria subiu em relação ' + esc(nomeAntes) + '.') + '</p>' +
    (mostra.length ? '<div class="rev-vem"><span class="rotulo">O que vem</span>' + mostra.map(function (it) {
      return '<p class="rev-vem-linha' + (it.sinal === '+' ? ' vem-mais' : '') + '"><span class="rev-vem-nome">' + esc(dataCurta(it.data) + ' · ' + it.texto) + '</span><b class="sem-quebra">' + it.sinal + ' ' + dinheiro(it.centavos) + '</b></p>';
    }).join('') + (vem.length > 3 ? '<p class="rev-vem-mais">e mais ' + (vem.length - 3) + '</p>' : '') + '</div>' : '') +
    '<p class="seu-dia-sub">Faltou lançar algo?</p>' +
    '<div class="seu-dia-botoes">' +
      // v101: um botão cheio por tela, e ele é o "Novo lançamento". Aqui, os dois que respondem à pergunta têm borda; os de guardar, só texto.
      '<button class="btn contorno" data-acao="revisao-lancar">Lançar</button>' +
      '<button class="btn contorno" data-acao="revisao-fechar" data-ref="' + esc(rv.chave) + '">Fechar</button>' +
      '<button class="btn texto" data-acao="revisao-compartilhar">Compartilhar</button>' +
      (mes ? '<button class="btn texto" data-acao="revisao-baixar" data-ref="' + mesDe(rv.P.de) + '">Baixar o mês</button>' : '') +
    '</div></section>';
}
/** v83 (pedido do dono, 06/12): a semana que atravessa o mês (29 nov a 5 dez) mostrava "Entrou R$ 650,00" logo
    abaixo do herói que diz "Ainda não entrou dinheiro este mês". Os dois estão certos, mas lado a lado parecem
    brigar. Debaixo do "Entrou" vai de quando ele é, se veio (todo ou parte) de antes do período do herói (o mês, ou
    o ciclo de quem recebe por salário). Nenhum número muda; a semana inteira dentro do período não ganha nada. */
function quandoEntrou(rv, entrou) {
  if (rv.tipo !== 'semana' || !entrou) return '';
  const ini = cicloDe(hoje()).de;
  if (rv.P.de >= ini) return '';
  const antes = resumoEntre(rv.P.de, rv.P.ate < ini ? rv.P.ate : somaDias(ini, -1)).entradas;
  if (!antes) return '';
  const quando = cicloLigado() ? 'no período anterior' : 'em ' + MESES[Number(rv.P.de.slice(5, 7)) - 1];
  return '<span class="rev-quando">' + (antes < entrou ? 'parte ' : '') + quando + '</span>';
}
function textoDaRevisao() {
  const rv = revisaoDevida() || { tipo: 'mes', P: periodoPainel('mes', -1), antes: periodoPainel('mes', -2), ate: hoje() };
  const x = numerosDaRevisao(rv);
  return (rv.tipo === 'mes' ? 'Meu mês (' + rv.P.nome + ')' : 'Minha semana (' + rv.P.nome + ')') + ' no Vero:\n' +
    'Entrou ' + dinheiroReal(x.entrou) + '\nSaiu ' + dinheiroReal(x.saiu) + '\nSobrou ' + (x.sobrou < 0 ? '−' : '') + dinheiroReal(Math.abs(x.sobrou)) +
    (x.subiu ? '\n' + x.subiu.nome + ' subiu ' + dinheiroReal(x.subiu.dif) : '');
}
function compartilharRevisao() {
  const t = textoDaRevisao();
  if (navigator.share) { navigator.share({ text: t }).catch(function () { /* a pessoa desistiu */ }); return; }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(function () { avisarCurto('Resumo copiado. É só colar.'); }, function () { avisarCurto(t); });
  else avisarCurto(t);
}
function baixarMes(mes) {
  const de = mes + '-01', ate = mes + '-' + p2(diasNoMes(mes));
  const linhas = [['Data', 'Tipo', 'Valor', 'Descrição', 'Categoria']];
  lancamentosVistos().filter(function (l) { return l.data >= de && l.data <= ate; }).sort(function (a, b) { return a.data < b.data ? -1 : 1; }).forEach(function (l) {
    linhas.push([l.data, l.tipo === 'entrada' ? 'Entrou' : 'Saiu', (l.centavos / 100).toFixed(2).replace('.', ','), l.nota || '', categoriaDe(l)]);
  });
  const cel = function (v) { let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  baixar('vero-' + mes + '.csv', '﻿' + linhas.map(function (r) { return r.map(cel).join(';'); }).join('\r\n'), 'text/csv');
}
function fecharRevisao(chave) {
  const vista = S.config.revisaoVista || (S.config.revisaoVista = {});
  vista[chave] = 'fechado';
  guardar(); desenhar();
}

// ── Contas: a coluna do lado ─────────────────────────────────────────────────────────────────────────────────────
/* No celular, as seções novas descem uma depois da outra, antes das Metas (o invólucro não existe: display contents).
   No computador (tela única, nada rola, regra dele de 07/11) a grade de Contas tem 3 colunas e uma só sobra (a das
   Metas): ali as quatro dividem a coluna em abas "Metas · Vai entrar · Cartões · Adiante", cada uma com as páginas
   "1 2 ›" de sempre. A aba começa nas Metas (o PC de antes não muda); o que a pessoa escolhe fica até sair da tela.
   Só vira aba o que tem conteúdo: quem não cadastrou entrada, cartão nem conta de outro ritmo vê a coluna como era
   (a caixa das Metas não encolhe). A primeira entrada nasce pelo "Nova conta" ("É dinheiro que você recebe?"). */
var ladoContas = 'metas';
function ladoDeContas() {
  const temEntrada = S.contas.some(function (c) { return ehEntrada(c) && daVista(c); });
  const partes = [['metas', 'Metas', metasHtml(), true], ['entrar', 'Entradas', secaoVaiEntrar(), temEntrada], ['cartoes', 'Cartões', secaoCartoes(), true], ['adiante', 'Adiante', secaoMaisAdiante(), true]]
    .filter(function (p) { return p[2]; });
  const comAba = partes.filter(function (p) { return p[3]; });
  if (!comAba.some(function (p) { return p[0] === ladoContas; })) ladoContas = 'metas';
  const abas = comAba.length > 1 ? '<nav class="abas filtros c-lado-abas so-pc" aria-label="Ver na coluna">' + comAba.map(function (p) {
    return '<button class="aba' + (p[0] === ladoContas ? ' activo' : '') + '" data-acao="lado-contas" data-ref="' + p[0] + '" aria-pressed="' + (p[0] === ladoContas) + '">' + p[1] + '</button>';
  }).join('') + '</nav>' : '';
  const sug = cartaoSugestao();
  return '<div class="c-lado" data-lado="' + ladoContas + '">' + abas +
    (sug ? sug.replace('class="pergunta-vero sugestao-repete"', 'class="pergunta-vero sugestao-repete so-pc"') : '') +
    partes[1][2] + (partes[2] ? partes.slice(2).map(function (p) { return p[2]; }).join('') : '') + partes[0][2] + '</div>';
}

// ── Contas: as seções novas ──────────────────────────────────────────────────────────────────────────────────────
function secaoVaiEntrar() {
  const lista = aReceberProgramado(), h = hoje(), temEntradas = S.contas.some(ehEntrada);
  const linhas = lista.map(function (x) {
    const dd = diasEntre(h, x.data);
    return linhaHtml({
      icone: 'entrou', cor: 'casa',
      titulo: tituloEditavel('editar-conta', x.c.id, esc(x.c.nome)),
      sub: prefixoDoRepete(x.c, x.chave.length === 7 ? x.chave : '') + (dd < 0 ? 'Era para ' + porExtensoData(x.data) : dd === 0 ? 'Hoje' : dd === 1 ? 'Amanhã' : porExtensoData(x.data) + ' · em ' + quantosDias(dd)),
      extra: marcaAparelho(x.c),
      acaoDireita: botao('receber', x.c.id + '|' + x.chave, 'Recebi'),
      centavos: x.centavos, prefixo: '+ ',
      classes: 'conta-linha entrada-prog'
    });
  }).join('');
  return '<section class="bloco c-entrar" data-paginar=".lista-pag" data-chave="entrar"><h2 class="secao"><span class="rotulo">Vai entrar</span>' +
      '<button class="btn pequeno" data-acao="nova-entrada">Nova entrada</button></h2>' +
    (linhas ? '<div class="lista-pag grade-cartoes">' + linhas + '</div>'
      : '<p class="vazio">' + (temEntradas ? 'Nada para receber nos próximos 30 dias.' : 'Salário, vale ou um aluguel que você recebe: cadastre e ele aparece aqui antes de chegar.') + '</p>') +
    '<p class="frase c-entrar-nota">O que vai entrar só soma no que sobrou quando você toca em Recebi.</p>' +
    '</section>';
}
function secaoCartoes() {
  const ks = cartoesAqui();
  if (!ks.length) return '';
  let linhas = '';
  ks.forEach(function (k) {
    const f = faturaDoCartao(k);
    linhas += linhaHtml({
      icone: 'recibo', cor: 'casa',
      titulo: tituloEditavel('carteira-aqui', k.id, esc(k.nome)),
      sub: f.fechada ? 'Fatura fechada · ' + (f.vence < hoje() ? 'venceu ' : 'vence ') + porExtensoData(f.vence) : 'Fatura de ' + nomeDoMes(mesDe(f.vence)) + ' paga',
      extra: '<span class="divisao">Já contada no Saiu quando você comprou</span>',
      acaoDireita: f.fechada ? botao('pagar-fatura', k.id, 'Pagar fatura') : '',
      centavos: f.fechada,
      classes: 'conta-linha fatura-linha' + (f.fechada ? '' : ' fraca')
    });
    linhas += linhaHtml({
      icone: 'recibo', cor: 'casa',
      titulo: esc(k.nome) + ' · aberta',
      sub: 'Fecha ' + porExtensoData(f.fecha) + ' · vence ' + porExtensoData(f.venceAberta),
      acaoDireita: !f.fechada && f.aberta ? botao('pagar-fatura', k.id, 'Adiantar', true) : '',
      centavos: f.aberta,
      classes: 'conta-linha fatura-aberta'
    });
  });
  S.contas.filter(function (c) { return c.cartao && c.parcelas > 1 && daVista(c); }).forEach(function (c) {
    const a = andamentoParcelado(c);
    if (!a.mostra) return;
    linhas += linhaHtml({
      icone: iconeDoGasto(c.nome), cor: familiaDe(c.nome) || 'casa',
      titulo: tituloEditavel('editar-conta', c.id, esc(c.nome)),
      sub: 'Parcela ' + a.feitas + ' de ' + c.parcelas + (a.proxima ? ' · a próxima em ' + porExtensoData(a.proxima) : ' · a última'),
      extra: marcaAparelho(c),
      centavos: c.centavos,
      classes: 'conta-linha parcela-cartao'
    });
  });
  return '<section class="bloco c-cartoes" data-paginar=".lista-pag" data-chave="cartoes"><h2 class="secao"><span class="rotulo">Cartões</span></h2>' +
    '<div class="lista-pag grade-cartoes">' + linhas + '</div>' +
    '<p class="frase c-entrar-nota">A fatura não soma de novo no que sobrou: cada compra contou no dia em que foi feita. Pagar a fatura é uma transferência.</p></section>';
}
function secaoMaisAdiante() {
  const mesH = mesDe(hoje()), itens = [];
  S.contas.forEach(function (c) {
    if (c.cartao || c.ativa === false || !daVista(c)) return;
    if (ehEntrada(c)) {
      if (c.fim && c.fim < mesH) return;   // 28/12: já terminou, não vem mais
      if (ocorrenciasDaEntrada(c, janelaAReceber().de, janelaAReceber().ate).length) return;
    } else if (contaValeNoMes(c, mesDaContaNoCiclo(c))) return;
    const m = ehEntrada(c) && (c.cada === 'semana' || c.cada === 'quinzena') ? '' : proximoMesDa(c, mesSeguinte(mesH));
    if (!m && !(c.cada === 'semana' || c.cada === 'quinzena')) return;
    itens.push({ c: c, m: m });
  });
  if (!itens.length) return '';
  itens.sort(function (a, b) { return a.m < b.m ? -1 : a.m > b.m ? 1 : 0; });
  return '<section class="bloco c-adiante" data-paginar=".lista-pag" data-chave="adiante"><h2 class="secao"><span class="rotulo">Mais adiante</span></h2>' +
    '<div class="lista-pag grade-cartoes">' + itens.map(function (x) {
      return linhaHtml({
        icone: ehEntrada(x.c) ? 'entrou' : iconeDoGasto(x.c.nome), cor: familiaDe(x.c.nome) || 'casa',
        titulo: tituloEditavel('editar-conta', x.c.id, esc(x.c.nome)),
        sub: prefixoDoRepete(x.c, x.m) + (x.m ? (ehEntrada(x.c) ? 'Entra em ' : 'Vence em ') + nomeDoMes(x.m) + (x.m.slice(0, 4) !== mesH.slice(0, 4) ? ' de ' + x.m.slice(0, 4) : '') : ''),
        extra: marcaAparelho(x.c),
        centavos: centavosDe(x.c), prefixo: ehEntrada(x.c) ? '+ ' : '',
        classes: 'conta-linha fraca'
      });
    }).join('') + '</div></section>';
}

// ── Ajustes: "Dinheiro e cartões" ────────────────────────────────────────────────────────────────────────────────
function ajustesCarteirasAqui() {
  const ks = carteirasAqui(), p = principalAqui();
  const linhas = ks.map(function (k) {
    const s = saldoDaCarteira(k);
    let sub;
    if (k.tipo === 'cartao') {
      const f = faturaDoCartao(k);
      sub = 'Deve ' + semQuebra(dinheiro(Math.max(0, -s))) + ' · fecha dia ' + k.fecha + ' · vence dia ' + k.vence + (f.fechada ? ' · fatura fechada ' + semQuebra(dinheiro(f.fechada)) : '');
    } else sub = TIPO_CARTEIRA[k.tipo] + (p && p.id === k.id ? ' · do dia a dia' : '') + ' · saldo <b class="sem-quebra" data-saldo="' + s + '">' + (s < 0 ? '−' : '') + dinheiro(Math.abs(s)) + '</b>';
    return linhaAjuste(esc(k.nome), sub, botao('carteira-aqui', k.id, 'Editar'));
  }).join('');
  return '<section class="bloco aju-carteiras"><h2 class="titulo-cartao">Dinheiro e cartões</h2>' +
    '<p class="frase">' + (ks.length ? 'O saldo de cada carteira e a fatura do cartão. Transferir entre elas não é gastar.'
      : 'Separe onde o dinheiro está (dinheiro, banco, cartão de crédito) e veja o saldo de cada um. É opcional.') + '</p>' +
    avisoAparelho('as outras pessoas da casa e seus outros aparelhos ainda não veem') +
    linhas +
    '<div class="aju-carteiras-botoes"><button class="btn fraco" data-acao="nova-carteira-aqui">+ Nova carteira</button>' +
    (ks.length >= 2 ? '<button class="btn fraco" data-acao="transferir">Transferir</button>' : '') + '</div></section>';
}

// ── formulários de conta: a repetição ───────────────────────────────────────────────────────────────────────────
function opcoesDeMes(atual) {
  const h = mesDe(hoje()), lista = [];
  for (let i = 0; i < 12; i++) lista.push(mesSomado(h, i));
  if (ehMes(atual) && lista.indexOf(atual) < 0) lista.unshift(atual);
  return lista.map(function (m) { return '<option value="' + m + '"' + (m === atual ? ' selected' : '') + '>' + MESES[Number(m.slice(5, 7)) - 1] + ' de ' + m.slice(0, 4) + '</option>'; }).join('');
}
/** Em que parcela a conta está, como o formulário mostra (sempre entre a 1ª e a última). */
function parcelaAgora(c) { return c && c.parcelas > 0 && ehMes(c.p1) ? Math.min(c.parcelas, Math.max(1, mesesEntre(c.p1, mesDe(hoje())) + 1)) : 1; }
function camposRepete(c) {
  const cada = !c ? 'mes' : c.parcelas > 0 ? 'parcelas' : c.cada === 'meses' ? String(Number(c.n) || 2) : c.cada === 'ano' ? 'ano' : 'mes';
  const op = [['mes', 'Todo mês'], ['2', 'A cada 2 meses'], ['3', 'A cada 3 meses'], ['6', 'A cada 6 meses'], ['ano', 'Todo ano'], ['parcelas', 'Em parcelas']];
  const agora = parcelaAgora(c);
  return '<label class="campo"><span class="rotulo">Repete</span><select id="c-cada">' +
      op.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === cada ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
    '<div id="c-rep-parcelas"' + (cada === 'parcelas' ? '' : ' hidden') + '>' +
      '<label class="campo"><span class="rotulo">Quantas parcelas</span><input type="number" id="c-parcelas" min="2" max="72" inputmode="numeric" value="' + (c && c.parcelas || 10) + '"></label>' +
      '<label class="campo"><span class="rotulo">A deste mês é a parcela nº</span><input type="number" id="c-parcela-agora" min="1" max="72" inputmode="numeric" value="' + agora + '"></label>' +
    '</div>' +
    '<label class="campo" id="c-rep-mes"' + (cada === 'ano' || /^\d+$/.test(cada) ? '' : ' hidden') + '><span class="rotulo">Próxima vez</span><select id="c-mes-base">' +
      opcoesDeMes(c && ehMes(c.mesBase) ? (proximoMesDa(c, mesDe(hoje())) || c.mesBase) : mesDe(hoje())) + '</select></label>' +
    '<label class="campo" id="c-rep-fim"' + (cada === 'parcelas' ? ' hidden' : '') + '><span class="rotulo">Termina em (se tiver fim)</span><input type="month" id="c-fim" value="' + (c && ehMes(c.fim) ? c.fim : '') + '"></label>' +
    '<label class="campo-marcar"><input type="checkbox" id="c-estimado"' + (c && c.estimado ? ' checked' : '') + '><span>O valor muda todo mês<small>O Vero usa a média dos 3 últimos pagamentos.</small></span></label>' +
    '<label class="campo-marcar"><input type="checkbox" id="c-debito"' + (c && c.debito ? ' checked' : '') + '><span>Débito automático<small>Paguei vira um toque, sem perguntar o valor.</small></span></label>' +
    avisoAparelho('repetição, parcelas, valor que muda e débito automático ainda não vão para os outros aparelhos');
}
function ligarRepete() {
  const sel = document.getElementById('c-cada');
  if (!sel) return;
  const pinta = function () {
    const v = sel.value;
    document.getElementById('c-rep-parcelas').hidden = v !== 'parcelas';
    document.getElementById('c-rep-mes').hidden = !(v === 'ano' || /^\d+$/.test(v));
    document.getElementById('c-rep-fim').hidden = v === 'parcelas';
  };
  sel.addEventListener('change', pinta);
  pinta();
}
/** O que o formulário diz da repetição. `novos` = algo que o banco ainda não guarda (vira "só neste aparelho"). */
function lerRepete(era) {
  const sel = document.getElementById('c-cada');
  if (!sel) return { campos: {}, novos: false };
  const v = sel.value, r = {}, mesH = mesDe(hoje());
  if (v === 'parcelas') {
    const n = Math.min(72, Math.max(2, Number(document.getElementById('c-parcelas').value) || 2));
    const k = Math.min(n, Math.max(1, Number(document.getElementById('c-parcela-agora').value) || 1));
    // 28/12: não mexeu no número da parcela, o mês de início fica (antes, corrigir o nome adiantava as parcelas)
    r.parcelas = n; r.p1 = era && era.parcelas > 0 && ehMes(era.p1) && k === Math.min(n, parcelaAgora(era)) ? era.p1 : mesSomado(mesH, -(k - 1));
  } else {
    if (v === 'ano') r.cada = 'ano';
    else if (/^\d+$/.test(v)) { r.cada = 'meses'; r.n = Number(v); }
    if (r.cada) r.mesBase = document.getElementById('c-mes-base').value || mesH;
    const fim = document.getElementById('c-fim').value;
    if (ehMes(fim)) r.fim = fim;
  }
  if (document.getElementById('c-estimado').checked) r.estimado = true;
  if (document.getElementById('c-debito').checked) r.debito = true;
  return { campos: r, novos: !!(r.parcelas || r.cada || r.fim) };
}
function aplicarRepete(c, r) {
  ['cada', 'n', 'mesBase', 'parcelas', 'p1', 'fim', 'estimado', 'debito'].forEach(function (k) {
    if (r.campos[k] !== undefined) c[k] = r.campos[k]; else delete c[k];
  });
}

// ── formulário da entrada programada ────────────────────────────────────────────────────────────────────────────
var DIAS_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
function camposEntrada(c) {
  const cada = c ? (c.cada || 'mes') : 'mes';
  const op = [['mes', 'Todo mês'], ['semana', 'Toda semana'], ['quinzena', 'A cada 2 semanas'], ['ano', 'Todo ano']];
  return campoTexto('e2-nome', 'O que vai entrar', 'maxlength="40" placeholder="salário, vale, aluguel recebido"') +
    campoValor('e2-valor', 'Quanto') +
    '<label class="campo"><span class="rotulo">Quando</span><select id="e2-cada">' +
      op.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === cada ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
    '<label class="campo" id="e2-campo-dia"><span class="rotulo">Em que dia do mês</span><input type="number" id="e2-dia" min="1" max="31" inputmode="numeric" value="' + (c ? c.dia : 5) + '"></label>' +
    '<label class="campo" id="e2-campo-mes"><span class="rotulo">Em que mês</span><select id="e2-mes">' + opcoesDeMes(c && ehMes(c.mesBase) ? (proximoMesDa(c, mesDe(hoje())) || c.mesBase) : mesDe(hoje())) + '</select></label>' +
    campoData('e2-base', 'Próxima vez', c && c.base ? c.base : hoje()) +
    '<label class="campo"><span class="rotulo">Termina em (se tiver fim)</span><input type="month" id="e2-fim" value="' + (c && ehMes(c.fim) ? c.fim : '') + '"></label>' +
    '<label class="campo-marcar"><input type="checkbox" id="e2-estimado"' + (c && c.estimado ? ' checked' : '') + '><span>O valor muda<small>O Vero usa a média das 3 últimas vezes.</small></span></label>' +
    '<p class="frase">Só entra no que sobrou quando você tocar em Recebi. Antes disso, aparece em "Vai entrar".</p>' +
    avisoAparelho('as entradas programadas ainda não vão para os outros aparelhos');
}
function ligarEntrada() {
  const sel = document.getElementById('e2-cada');
  if (!sel) return;
  const pinta = function () {
    const v = sel.value, base = document.getElementById('e2-base');
    document.getElementById('e2-campo-dia').hidden = v === 'semana' || v === 'quinzena';
    document.getElementById('e2-campo-mes').hidden = v !== 'ano';
    if (base && base.closest) { const campo = base.closest('.campo'); if (campo) campo.hidden = !(v === 'semana' || v === 'quinzena'); }
  };
  sel.addEventListener('change', pinta);
  pinta();
}
function lerEntrada() {
  const nome = document.getElementById('e2-nome').value.trim().slice(0, 40), centavos = lerValor('e2-valor');
  if (!nome || !centavos) return { erro: !nome ? 'Falta o nome da entrada.' : 'Falta o valor.' };
  const cada = document.getElementById('e2-cada').value, e = { nome: nome, centavos: centavos, tipo: 'entrada', cada: cada };
  if (cada === 'semana' || cada === 'quinzena') {
    const b = document.getElementById('e2-base').value;
    e.base = /^\d{4}-\d{2}-\d{2}$/.test(b) ? b : hoje();
    e.dia = diaDe(e.base);
  } else {
    e.dia = Math.min(31, Math.max(1, Number(document.getElementById('e2-dia').value) || 1));
    if (cada === 'ano') e.mesBase = document.getElementById('e2-mes').value || mesDe(hoje());
  }
  const fim = document.getElementById('e2-fim').value;
  if (ehMes(fim)) e.fim = fim;
  if (document.getElementById('e2-estimado').checked) e.estimado = true;
  const cat = categoriaSugerida(nome);
  e.categoria = CAT_ENTRADA.indexOf(cat) >= 0 ? cat : /sal[aá]rio|vale|pagamento|13/i.test(nome) ? 'Salário' : '';
  return e;
}
function novaEntrada() {
  abrirForm('Nova entrada programada', camposEntrada(null), function () {
    const e = lerEntrada();
    if (e.erro) return oferecerDesfazer(e.erro, null);
    // Começa no mês de hoje: a deste mês, se ainda não chegou, já aparece em "Vai entrar".
    const nova = Object.assign({ id: id(), ativa: true, pagos: {}, vaga: donoPadrao(), desde: mesDe(hoje()), aparelho: true }, e);
    comDesfazer(nova.nome + ': vai aparecer em "Vai entrar"', function () { S.contas.push(nova); guardar(); });
  }, 'Criar');
  ligarEntrada();
}
function editarEntrada(c0) {
  abrirForm('Editar entrada programada', camposEntrada(c0) + botaoApagar('apagar-conta-fixa', c0.id, 'Apagar esta entrada'), function () {
    const e = lerEntrada();
    if (e.erro) return oferecerDesfazer(e.erro, null);
    const atual = S.contas.find(function (x) { return x.id === c0.id; });
    if (!atual) { fecharFolhas(); desenhar(); return; }
    comDesfazer('Entrada corrigida', function () {
      ['cada', 'base', 'mesBase', 'fim', 'estimado'].forEach(function (k) { delete atual[k]; });
      Object.assign(atual, e);
      guardar();
    });
  });
  document.getElementById('e2-nome').value = c0.nome;
  document.getElementById('e2-valor').value = (c0.centavos / 100).toFixed(2).replace('.', ',');
  ligarEntrada();
}

// ── a folha de lançar: "Pago com" e as parcelas do cartão ──────────────────────────────────────────────────────
var ondeFolha = '', parcelasFolha = 1;
function pintarOnde(l) {
  const campo = document.getElementById('campo-onde'), campoP = document.getElementById('campo-parcelas');
  if (!campo) return;
  const ks = carteirasAqui(), ligado = l && (l.emprestimo || l.conta || l.prog || emprestimoDeOrigem(l));
  campo.hidden = !ks.length || !!ligado;
  if (campo.hidden) { if (campoP) campoP.hidden = true; return; }
  const p = principalAqui();
  const ops = (p ? [] : [{ id: '', nome: 'Fora das carteiras' }]).concat(ks);
  document.getElementById('onde-rotulo').textContent = tipoFolha === 'entrada' ? 'Entrou em' : 'Pago com';
  document.getElementById('chips-onde').innerHTML = ops.map(function (k) {
    const on = (k.id || '') === ondeFolha;
    return '<button type="button" class="ficha-op' + (on ? ' activo' : '') + '" data-onde="' + esc(k.id || '') + '" aria-pressed="' + on + '">' + esc(k.nome) + '</button>';
  }).join('');
  const k = carteiraAqui(ondeFolha);
  if (campoP) {
    campoP.hidden = !(k && k.tipo === 'cartao' && tipoFolha === 'saida' && !emEdicao);
    if (!campoP.hidden) document.getElementById('chips-parcelas').innerHTML = [1, 2, 3, 4, 5, 6, 10, 12].map(function (n) {
      const on = n === parcelasFolha;
      return '<button type="button" class="ficha-op' + (on ? ' activo' : '') + '" data-parcelas="' + n + '" aria-pressed="' + on + '">' + (n === 1 ? 'À vista' : n + 'x') + '</button>';
    }).join('');
  }
}
function abrirOnde(l) {
  const p = principalAqui();
  ondeFolha = l ? (l.cart && carteiraAqui(l.cart) ? l.cart : p ? p.id : '') : (S.config.ultimaCarteira && carteiraAqui(S.config.ultimaCarteira) ? S.config.ultimaCarteira : p ? p.id : '');
  parcelasFolha = 1;
  pintarOnde(l);
}
/** Grava no lançamento a carteira escolhida (só quando não é a do dia a dia: o resto já mora nela). */
function aplicarOnde(l) {
  if (!carteirasAqui().length) return;
  const p = principalAqui();
  if (ondeFolha && carteiraAqui(ondeFolha) && !(p && p.id === ondeFolha)) l.cart = ondeFolha;
  else if (!(l.cart && !carteiraAqui(l.cart) && (S.config.cartoesApagados || []).indexOf(l.cart) >= 0)) delete l.cart;   // 28/12: a compra de um cartão apagado continua sendo dele
  S.config.ultimaCarteira = ondeFolha;
}

// ── as ações novas (o tratador de cliques chama aqui antes do seu switch) ───────────────────────────────────────
function acaoV82(acao, ref) {
  switch (acao) {
    case 'lado-contas':         ladoContas = ref; desenhar(); return true;
    case 'pagar-debito':        pagarDebito(ref); return true;
    case 'receber':             receberEntrada(ref); return true;
    case 'nova-entrada':        novaEntrada(); return true;
    case 'nova-carteira-aqui':  novaCarteiraAqui(); return true;
    case 'conferir-carteira':   abrirConferir(); return true;   // v89
    case 'nt-abrir':            abrirNotinha(); return true;   // v105
    case 'nt-papel':            mudarPapel(ref); return true;
    case 'nt-ver':              pnPeriodo = periodoPadraoPainel(); pnDesloca = 0; rolarPara = 'm5-merc'; return false;
    case 'carteira-aqui':       editarCarteiraAqui(ref); return true;
    case 'apagar-carteira-aqui': apagarCarteiraAqui(ref); return true;
    case 'k-tipo':              tipoDaFolhaCarteira(ref); return true;
    case 'transferir':          abrirTransferir(); return true;
    case 'pagar-fatura':        pagarFatura(ref); return true;
    case 'apagar-parcelado':    apagarParcelado(ref); return true;
    case 'apagar-parcela-so':       apagarParcela(false); return true;
    case 'apagar-parcela-proximas': apagarParcela(true); return true;
    case 'repete-sim':          responderRepeticao(ref, true); return true;
    case 'sabe-esquecer':       esquecerSabe(ref); return true;
    case 'aviso-antes': case 'aviso-antes-nao': case 'entrada-cai': case 'entrada-cai-nao':
    case 'fora-uma': case 'fora-mes': case 'vazio-fechar': case 'vazio-lancar':
                                responderBanco(acao, ref); return true;
    case 'repete-nao':          responderRepeticao(ref, false); return true;
    case 'revisao-lancar':      abrirLancar(); return true;
    case 'revisao-fechar':      fecharRevisao(ref); return true;
    case 'revisao-compartilhar': compartilharRevisao(); return true;
    case 'revisao-baixar':      baixarMes(ref); return true;
  }
  return false;
}

// v106: na captura, porque a ficha tocada é redesenhada antes de o toque chegar aqui em cima
document.addEventListener('click', function (ev) {
  if (ev.target.closest('.folha [data-cat],.folha [data-dia],.folha [data-tipo],.folha [data-natureza],.folha [data-onde],.folha [data-parcelas]')) mexeuNaFolha = true;   // v106
}, true);
document.addEventListener('click', function (ev) {
  const b = ev.target.closest('[data-lancar],[data-acao],[data-fechar-folha]');
  if (!b) return;
  if (b.hasAttribute('data-fechar-folha')) return fecharSemSalvar();
  if (b.dataset.lancar) return lancar(b.dataset.lancar);
  const ref = b.dataset.ref;
  if (acaoV82(b.dataset.acao, ref)) return;   // v82: as ações do Lote 2
  switch (b.dataset.acao) {
    case 'lancar':          return abrirLancar();
    case 'e-conta':         return responderEConta(ref === 'sim');   // v106
    case 'pn-periodo':      pnPeriodo = ref; pnDesloca = 0; pnMostra = PN_PRIMEIRO; return desenhar();
    case 'pn-volta':        if (!podeVoltarPainel()) return; pnDesloca--; pnMostra = PN_PRIMEIRO; return desenhar();
    case 'pn-avanca':       pnDesloca = Math.min(0, pnDesloca + 1); pnMostra = PN_PRIMEIRO; return desenhar();
    // v80: tocar numa categoria de "Para onde foi" filtra os lançamentos (tocar de novo tira o filtro)
    case 'pn-cat':
      pnCat = pnCat.toLowerCase() === String(ref).toLowerCase() ? '' : ref;
      pnMostra = PN_PRIMEIRO;
      desenhar();
      if (pnCat) { const l = document.getElementById('pv-lanc'); if (l && l.scrollIntoView) l.scrollIntoView({ block: 'start' }); }
      return;
    case 'pn-tipo':         pnTipo = ref; pnMostra = PN_PRIMEIRO; return pintarLancamentos();
    case 'pn-sem-cat':      pnCat = ''; pnMostra = PN_PRIMEIRO; return desenhar();
    // v80 (revisão): "Nada em Transporte · 8 em todo o histórico": o toque tira a categoria e o Entrou/Saiu
    case 'pn-sem-filtro':   pnCat = ''; pnTipo = 'todos'; pnMostra = PN_PRIMEIRO; return desenhar();
    // v80 (revisão): "Mês a mês" desce ao mês no Painel; "Dia a dia" abre o dia no Início ("Outro dia"),
    // que é onde o Dia mora desde a v80 (o Painel não tem o período Dia).
    case 'pn-descer-mes': {
      pnPeriodo = 'mes'; pnDesloca = deslocaAte('mes', ref); pnMostra = PN_PRIMEIRO;
      desenhar();
      const m = document.querySelector('main'); if (m) m.scrollTop = 0;
      return window.scrollTo(0, 0);
    }
    case 'pn-descer-dia':
      inicioDia = ref; inicioVista = ref === hoje() ? 'hoje' : 'dia';
      if (!(telaUnica && telaUnica.matches)) rolarPara = 'o-dia';   // 28/12: no celular o dia fica embaixo do calendário
      location.hash = '#/inicio';
      return;
    case 'pn-mais':         pnMostra += PN_PASSO; return pintarLancamentos();
    // v80 (04/12): a resposta à pergunta do custo de trabalho. Só este aparelho (S.config não vai ao banco).
    case 'custo-trabalho': {
      if (ref !== 'sim' && ref !== 'nao') return;
      const antes = S.config.custoTrabalho;
      S.config.custoTrabalho = ref; marcarPerguntaRespondida(); guardar(); desenhar();
      return oferecerDesfazer(ref === 'sim' ? 'Transporte separado como custo de trabalho' : 'Certo, não pergunto de novo', function () {
        if (antes === undefined) delete S.config.custoTrabalho; else S.config.custoTrabalho = antes;
        guardar(); desenhar();
      });
    }
    case 'pn-ultima':       S.config.pnDesde = ref; pnPeriodo = 'livre'; pnDesloca = 0; guardar(); return desenhar();
    case 'nova-conta':      return novaConta();
    case 'novo-emprestimo': return novoEmprestimo(ref);
    case 'pagar':           return pagarConta(ref);
    case 'despagar':        return despagar(ref);
    case 'outro-pagou':     return marcarOutroPagou(ref);
    case 'aviso-ok':        return marcarAvisoVisto(ref);
    // v81 (L1.3): metas da pessoa, em Contas
    case 'meta-nova':       return abrirMeta(null);
    case 'meta-editar':     return abrirMeta(ref);
    case 'meta-guardei':    return guardeiNaMeta(ref);
    case 'meta-apagar':     return mudarMetas('Meta apagada', function (lista) { const i = lista.findIndex(function (x) { return x.id === ref; }); if (i >= 0) lista.splice(i, 1); });
    // v81: "Você recebe por dia trabalhado?" (o padrão nos dados pergunta; a pessoa decide). Só este aparelho.
    case 'recebe-diaria': {
      if (ref !== 'sim' && ref !== 'nao') return;
      const antes = { recebe: S.config.recebe, perguntou: S.config.perguntouDiaria };
      if (ref === 'sim') S.config.recebe = 'dia'; else S.config.perguntouDiaria = 'nao';
      marcarPerguntaRespondida(); guardar(); desenhar();
      return oferecerDesfazer(ref === 'sim' ? 'Certo: você recebe por dia trabalhado' : 'Certo, não pergunto de novo', function () {
        if (antes.recebe === undefined) delete S.config.recebe; else S.config.recebe = antes.recebe;
        if (antes.perguntou === undefined) delete S.config.perguntouDiaria; else S.config.perguntouDiaria = antes.perguntou;
        guardar(); desenhar();
      });
    }
    case 'significa':       return abrirSignifica();
    case 'madrugada':       return responderMadrugada(ref);
    case 'ouvir-ao-abrir':
      S.config.ouvirAoAbrir = !S.config.ouvirAoAbrir; guardar();
      return desenhar();
    case 'ouvir-ao-abrir-ja':
      // o aviso da folha: liga "Abrir a folha ouvindo" e já ouve (o toque libera o microfone)
      S.config.ouvirAoAbrir = true; S.config.avisoMicrofone = AVISO_MICROFONE_VEZES; guardar();
      document.getElementById('frase-dica').textContent = '';
      try { ouvir(); } catch (e) { /* segue sem voz */ }
      return;
    case 'madrugada-mudar': {
      const antes = S.config.madrugada;
      S.config.madrugada = antes === 'sim' ? 'nao' : 'sim'; guardar(); desenhar();
      return oferecerDesfazer(S.config.madrugada === 'sim' ? 'De madrugada, o lançamento vai como ontem' : 'Certo: a data fica sempre hoje', function () {
        if (antes === undefined) delete S.config.madrugada; else S.config.madrugada = antes;
        guardar(); desenhar();
      });
    }
    case 'recebe-mudar':    return abrirRecebe();
    case 'quem-usa-mudar':  return abrirQuemUsa();
    case 'quem-usa': {
      const antes = S.config.modo;
      definirModo(ref); fecharFolhas(); desenhar();
      return oferecerDesfazer('Pronto: ' + (MODOS[ref] || '').toLowerCase(), function () {
        if (antes === undefined) delete S.config.modo; else S.config.modo = antes;
        guardar(); desenhar();
      });
    }
    case 'salario-automatico':
      definirSalarioDoMes(ref, '');
      fecharFolhas();
      return desenhar();
    case 'apagar-aparelho': return abrirApagarAparelho();
    case 'apagar-aparelho-ja': return apagarAparelho();
    case 'dispensar-conta': return dispensarConta(ref);
    case 'devolvi':         return devolucao(ref);
    case 'perdoar':         return perdoar(ref);
    case 'lembrar':         return lembrar(ref);
    case 'copia':           return guardarCopia();
    case 'restaurar':       return restaurarCopia();
    case 'ouvir':           return ouvir();
    case 'atalho':          return usarAtalho(ref);
    case 'conta':           return window.veroAbrirConta();
    case 'alterar-nome':    return window.veroAlterarNome();
    case 'carteira':        return window.veroCarteira(ref);
    case 'nova-carteira':   return window.veroCarteira(null);
    case 'convidar':        return window.veroConvidar();
    case 'copiar-convite':  return window.veroCopiarConvite();
    case 'novo-codigo':     return window.veroNovoCodigo();
    case 'apagar-conta':    return window.veroApagarConta();
    case 'trocar-senha':    return window.veroAbrirSenha();
    case 'sincronizar':     return window.veroSincronizar();
    case 'sair':            return window.veroSair();
    case 'recusados':       return window.veroRecusados();
    case 'recusado-tentar': return window.veroRecusado(ref, true);
    case 'recusado-tirar':  return window.veroRecusado(ref, false);
    case 'apagar-conversa': return window.veroLimparConversa();
    case 'copiar-codigo':   return copiarCodigo(window.veroConta().codigo);
    case 'enviar-codigo':   return enviarCodigo(window.veroConta().codigo);
    case 'reserva':
      definirReserva(ref);
      return desenhar();
    case 'dia-certo':       return fecharDia(ref);
    case 'pergunta-adiar':  return adiarPergunta(ref);
    case 'dia-faltou':      return lancarNoDia(ref);
    case 'folga':
      definirFolga(ref);
      return desenhar();
    case 'ciclo':
      definirCiclo(ref === 'ligar');
      oferecerDesfazer(ref === 'ligar' ? 'O mês agora começa quando o salário cai' : 'O mês voltou a começar no dia 1', null);
      return desenhar();
    // v81 (L1.6): a folha própria no lugar da caixa de pergunta do navegador
    case 'corrigir-salario': return corrigirSalario(ref);
    case 'nova-categoria':  return novaCategoria();
    case 'editar-categoria': return editarCategoria(ref);
    case 'apagar-categoria': return comDesfazer('Categoria apagada', function () { removerCategoria(ref); });
    case 'instalar':        return instalarApp();
    case 'atualizar':       return atualizarApp();
    case 'escolher-conta':  return escolherConta();
    case 'ver-conta':
      mudarVista(ref);
      fecharFolhas();
      return desenhar();
    case 'por-com': { const i = document.getElementById('c-com'); if (i) { i.value = ref; i.dispatchEvent(new Event('input', { bubbles: true })); } return; }
    case 'editar':          return abrirFolha(S.lancamentos.find(function (l) { return l.id === ref; }));
    case 'apagar-lanc':     return apagarLancamento();
    case 'repetir':         return tocarRepetir(ref);
    case 'apagar-direto':   return comDesfazer(textoAoApagar(ref), function () { removerLancamento(ref); });
    case 'editar-conta':    return editarConta(ref);
    case 'apagar-conta-fixa': return comDesfazer('Conta apagada', function () { removerConta(ref); });
    case 'editar-emprestimo': return editarEmprestimo(ref);
    case 'apagar-emprestimo': return comDesfazer('Empréstimo apagado', function () { removerEmprestimo(ref); });
    case 'reabrir':
      return comDesfazer('Empréstimo reaberto', function () {
        const e = S.emprestimos.find(function (x) { return x.id === ref; });
        if (e) { e.estado = 'aberto'; reajustarEmprestimo(e); guardar(); }
      });
    case 'perguntar':       return window.veroAbrirIA();
    case 'ia-enviar':       return enviarPerguntaInicio();
    case 'ia-pronta':       return enviarPerguntaInicio(ref);
    case 'ia-ouvir':        return ouvirPergunta();
    case 'inicio-vista':
      inicioVista = ref;
      return desenhar();
    case 'inicio-filtro':
      inicioFiltro = ref;
      return desenhar();
    case 'avisos-ativar':    return ativarAvisos();
    case 'avisos-desativar': return desativarAvisos();
    case 'dia-abrir':
      // v63: Ctrl+clique (⌘ no Mac) ou o modo "Somar dias" marcam o dia em vez de o abrir.
      if (ev.ctrlKey || ev.metaKey || selModo) { ev.preventDefault(); alternarSelDia(ref); return desenhar(); }
      return abrirDia(ref);
    case 'cal-somar':       selModo = !selModo; return desenhar();
    case 'cal-limpar':      selDias = []; selModo = false; return desenhar();
    case 'cal-mes':         return mudarMesCal(ref);
    case 'apagar-lembrete': return apagarLembrete(ref);
    case 'dia-ver':
      fecharFolhas();
      calMes = null;
      inicioVista = ref === hoje() ? 'hoje' : 'dia';
      inicioDia = ref;
      desenhar();
      return window.scrollTo(0, 0);
    case 'inicio-abrir-dia':
      inicioVista = ref === hoje() ? 'hoje' : 'dia';
      inicioDia = ref;
      desenhar();
      return window.scrollTo(0, 0);
    case 'roda-proximo':    return avancarRoda();
    case 'pagina': {
      const pr = ref.split('|');
      paginaDe[pr[0]] = Number(pr[1]);
      const cx = document.querySelector('[data-chave="' + pr[0] + '"]');
      return cx ? paginar(cx) : undefined;
    }
    /* Do Início, o destino leva ao Painel já filtrado por aquela categoria (v80; antes, a tela Gastos).
       Revisão de 04/12: no período que CONTÉM o dia aberto no Início. Em "Outro dia" de um mês passado,
       abria o mês corrente, vazio. O "Mais N destinos" (ver-destinos) leva ao mesmo período, sem filtro. */
    case 'ver-destino-mes':   // v105: no Início, a lista é sempre do mês corrente, qualquer que seja o dia aberto
      pnPeriodo = periodoPadraoPainel(); pnDesloca = 0; pnCat = ref; pnTipo = 'todos'; buscaTexto = ''; pnMostra = PN_PRIMEIRO; rolarPara = 'pv-lanc';
      location.hash = '#/painel'; return;
    case 'ver-destino':
    case 'ver-destinos': {
      const dia = periodoInicio().de;
      pnPeriodo = periodoPadraoPainel(); pnDesloca = deslocaAte(pnPeriodo, dia);
      pnCat = b.dataset.acao === 'ver-destino' ? ref : ''; pnTipo = pnCat ? 'todos' : 'saiu'; buscaTexto = ''; pnMostra = PN_PRIMEIRO;
      rolarPara = 'pv-lanc';
      if (b.tagName === 'A') ev.preventDefault();
      location.hash = '#/painel';
      return;
    }
    case 'tema':            return trocarTema();
    case 'tema-escolher':   return escolherTema(ref);
    case 'ocultar':
      S.config.oculto = !S.config.oculto;
      guardar();
      return desenhar();
  }
});

// A busca não redesenha a tela: redesenhar tirava o foco do campo a cada letra.
document.addEventListener('input', function (ev) {
  if (ev.target.closest && ev.target.closest('.folha')) { mexeuNaFolha = true; fecharPerguntaConta(); }   // v106
  if (ev.target.id === 'busca') {
    buscaTexto = ev.target.value;
    pnMostra = PN_PRIMEIRO;
    pintarLancamentos();
  } else if (ev.target.id === 'lancar-frase') {
    preencherDaFrase(ev.target.value);
  } else if (ev.target.id === 'lancar-nota' && (!categoriaEscolhida || !naturezaEscolhida)) {
    if (!categoriaEscolhida) document.getElementById('lancar-categoria').value = categoriaParaNota(ev.target.value);
    if (!naturezaEscolhida) naturezaFolha = naturezaParaNota(ev.target.value, document.getElementById('lancar-categoria').value);
    pintarFichas();
  }
});
document.addEventListener('change', function (ev) {
  // v63: o "Desde…" do Painel. Data vazia ou no futuro não muda nada.
  if (ev.target.id === 'pn-desde') {
    const v = ev.target.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '') || v > hoje()) return;
    S.config.pnDesde = v; pnDesloca = 0; pnMostra = PN_PRIMEIRO; guardar();
    return desenhar();
  }
  // v80: a categoria escolhida na lista dos Lançamentos (a mesma que o toque em "Para onde foi" acende)
  if (ev.target.id === 'pv-cat-sel') {
    pnCat = ev.target.value; pnMostra = PN_PRIMEIRO;
    return desenhar();
  }
  if (ev.target.id === 'inicio-dia') {
    if (!ev.target.value) return;
    inicioDia = ev.target.value;
    inicioVista = inicioDia === hoje() ? 'hoje' : 'dia';
    return desenhar();
  }
  if (ev.target.id === 'lancar-data') return pintarFichas();
  // v81: as folhas de meta e de "Como você recebe" mostram só os campos do tipo escolhido
  if (ev.target.id === 'mt-tipo') {
    document.getElementById('mt-so-gastar').hidden = ev.target.value !== 'gastar';
    document.getElementById('mt-so-juntar').hidden = ev.target.value !== 'juntar';
    return;
  }
  if (ev.target.id === 'rc-tipo') return pintarCamposRecebe();
  if (ev.target.id !== 'lancar-categoria') return;
  categoriaEscolhida = true;
  document.getElementById('campo-nova').hidden = ev.target.value !== '__nova';
});

window.addEventListener('hashchange', function () { trocarDeTela(); });   // v88: a troca de tela com movimento

// No computador, Esc fecha a folha aberta.
document.addEventListener('keydown', function (ev) {
  if (ev.key === 'Escape') fecharSemSalvar();
  // v106: a dica diz que o teclado do computador serve para o valor. Fora de um campo de texto, o número vai para o valor.
  if (/^(\d|Backspace)$/.test(ev.key) && !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.target && !/^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName || '')) {
    const aberta = folhaAberta(), tecla = aberta && aberta.id === 'folha-lancar' ? aberta.querySelector(ev.key === 'Backspace' ? '[data-apagar]' : '[data-d="' + ev.key + '"]') : null;
    if (tecla) { ev.preventDefault(); tecla.click(); fecharPerguntaConta(); }
  }
  // v106: com a folha aberta, o Tab anda só dentro dela
  const folha = ev.key === 'Tab' ? folhaAberta() : null;
  if (folha) {
    const itens = [].filter.call(folha.querySelectorAll('button,input,select,textarea,a[href]'), function (x) { return !x.disabled && x.getClientRects().length; });
    const i = itens.indexOf(document.activeElement);
    if (itens.length && (ev.shiftKey ? i <= 0 : i === itens.length - 1)) { ev.preventDefault(); itens[ev.shiftKey ? itens.length - 1 : 0].focus(); }
  }
  if (ev.key === 'Enter' && ev.target && ev.target.id === 'ia-inicio') enviarPerguntaInicio();
});

// O navegador só deixa pedir a instalação depois deste aviso, e só uma vez.
window.addEventListener('beforeinstallprompt', function (ev) {
  ev.preventDefault();
  pedidoInstalar = ev;
  if (rota() === 'ajustes') desenhar();
});
window.addEventListener('appinstalled', function () {
  pedidoInstalar = null;
  if (rota() === 'ajustes') desenhar();
});

// O dia pode mudar com o app aberto (ele opera das 00h as 03h): ao voltar ao
// app, recalcular, senao o limite de ontem fica na tela.
// (as provas correm num sandbox sem relógio: daí o typeof)
/* v81 (L1.9): a cada 60 s, junto do tema, confere se o DIA virou com o app aberto (ele opera das 00h às 03h).
   Antes só o voltar à aba redesenhava, e o "Hoje" de ontem ficava na tela a madrugada inteira. Com uma folha
   aberta não redesenha (não pode apagar o que está sendo digitado): fica para o próximo minuto. */
if (typeof setInterval === 'function') setInterval(function () {
  const folhaAberta = [].some.call(document.querySelectorAll('.folha'), function (f) { return !f.hidden; });
  if (hoje() !== diaPintado && !folhaAberta) { diaPintado = hoje(); return desenhar(); }
  const r = document.documentElement; if ((S.config.tema || 'auto') === 'auto' && r && r.dataset && r.dataset.tema !== temaAgora()) desenhar();
}, 60000);
let diaPintado = hoje();
document.addEventListener('visibilitychange', function () {
  if (!document.hidden && hoje() !== diaPintado) { diaPintado = hoje(); desenhar(); }
});

if (!location.hash) location.hash = '#/inicio';
desenhar();

/* ── ACABAMENTO, ETAPA 5 · RESPOSTA (11/11, v42→v43) ─────────────────────────────────────
   O número rei CONTA até o valor novo quando muda (não na primeira pintura nem ao trocar de
   tela: só quando o mesmo número muda debaixo dos olhos dele, que é quando a contagem diz
   "isto aconteceu"). 420 ms, a desacelerar. Com "reduzir movimento" no aparelho, ou com os
   valores escondidos, salta direto. Mexe só no texto do inteiro, entre o R$ e os centavos. */
const numeroAntes = {};
/* 28/12: na troca de aba, duas animações escreviam no mesmo número, e a segunda terminava no valor ANTIGO. */
var numeroContando = null;
function contarNumero() {
  numeroContando = null;
  if (typeof document === 'undefined' || !document.querySelector) return;
  const el = document.querySelector('.he .numero-grande');
  if (!el || !el.childNodes) return;
  let txt = null;
  for (let i = 0; i < el.childNodes.length; i++) if (el.childNodes[i].nodeType === 3 && /\d/.test(el.childNodes[i].nodeValue)) { txt = el.childNodes[i]; break; }
  const chave = (typeof location !== 'undefined' ? location.hash : '') || '#/inicio';
  if (!txt) { delete numeroAntes[chave]; return; }
  const sinal = /^[−-]/.test(txt.nodeValue) ? '−' : '';
  const novo = Number(txt.nodeValue.replace(/\D/g, '')) * (sinal ? -1 : 1);
  const antes = numeroAntes[chave];
  numeroAntes[chave] = novo;
  const calmo = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (antes === undefined || antes === novo || calmo || S.config.oculto || !window.requestAnimationFrame) return;
  numeroContando = txt;
  const t0 = performance.now(), dur = 420;
  (function passo(t) {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    const v = Math.round(antes + (novo - antes) * e);
    txt.nodeValue = (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('pt-BR');
    if (k < 1 && txt.parentNode) requestAnimationFrame(passo);
  })(t0);
}
if (typeof window !== 'undefined' && window.requestAnimationFrame) {
  const desenharSemConta = desenhar;
  desenhar = function () { desenharSemConta.apply(this, arguments); try { contarNumero(); } catch (e) { /* o número fica, só não conta */ } };
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(function () { /* abre igual sem isto */ });
}

/* ── v73 (25/11) · Avisos no celular (Web Push) ─────────────────────────────────────────
   Chave PÚBLICA VAPID (não é segredo). A privada fica no servidor (privado.config_push). */
const VAPID_PUBLICA = 'BIWzHv041wvrHpjaz4oekVJawMEXOLDT_S_138wpj2zQkrKhOglfXIT2gBtTKqQLVGnio5BM2Mvcp63KFIg1AgQ';
const AVISOS_OPCOES = [['', 'Nenhum'], ['15', '15 minutos'], ['60', '1 hora'], ['1440', '1 dia']];

function b64urlParaBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, function (c) { return c.charCodeAt(0); });
}

/** No iPhone o push só existe com o app na tela inicial (iOS 16.4+). */
function avisosSuporte() {
  const instalado = (navigator.standalone === true) ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { ok: false, motivo: instalado ? 'Este aparelho não aceita avisos (precisa do iOS 16.4 ou mais novo).' : 'Abra o Vero pelo ícone na tela inicial para ativar os avisos.' };
  }
  if (!instalado) return { ok: false, motivo: 'Abra o Vero pelo ícone na tela inicial para ativar os avisos.' };
  return { ok: true };
}

var avisosAtivos = null; // null = ainda não sei; true/false depois de olhar
function lerAvisosAtivos() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
    const v = !!sub && Notification.permission === 'granted';
    if (v !== avisosAtivos) { avisosAtivos = v; if (location.hash === '#/ajustes') desenhar(); }
  }).catch(function () { /* sem push: o bloco explica */ });
}

/** Bloco da tela Configurações (entra em telaAjustes, depois de ajustesCiclo). */
function ajustesAvisos() {
  const su = avisosSuporte();
  if (avisosAtivos === null) lerAvisosAtivos();
  let linha;
  if (!su.ok) linha = linhaAjuste('Avisos no celular', su.motivo, '');
  else if (Notification.permission === 'denied') {
    linha = linhaAjuste('Avisos bloqueados', 'Ajustes do iPhone, Notificações, Vero: permita e volte aqui.', '');
  } else if (avisosAtivos) {
    linha = linhaAjuste('Avisos ligados', 'Compromissos, contas que vencem amanhã e o dia em branco.', botao('avisos-desativar', '', 'Desligar', true));
  } else {
    linha = linhaAjuste('Avisos no celular', 'Compromissos, contas que vencem amanhã e o dia em branco, mesmo com o app fechado.', botao('avisos-ativar', '', 'Ativar avisos'));
  }
  return blocoAjuste('Avisos', linha);
}

/** Chamado pelo clique (case 'avisos-ativar'). requestPermission é a PRIMEIRA coisa dentro do toque. */
function ativarAvisos() {
  const su = avisosSuporte();
  if (!su.ok) { avisarCurto(su.motivo); return; }
  if (!window.veroSync || !window.veroSync.cliente || !window.veroSync.cliente() || !window.veroConta || !window.veroConta().entrou) {
    avisarCurto('Entre na sua conta para ligar os avisos.'); return;
  }
  let nova = null;
  Notification.requestPermission().then(function (perm) {
    if (perm !== 'granted') { avisarCurto('Sem permissão, não dá para avisar.'); desenhar(); return; }
    return navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription().then(function (atual) {
        return atual || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlParaBytes(VAPID_PUBLICA) }).then(function (s) { nova = s; return s; });
      });
    }).then(gravarInscricao).then(function () {
      avisosAtivos = true; avisarCurto('Avisos ligados.'); desenhar();
    });
  }).catch(function (e) {
    if (nova) nova.unsubscribe().catch(function () { /* fica para a próxima tentativa */ });   // 28/12: senão a tela dizia "Avisos ligados"
    console.error('avisos', e); avisarCurto('Não consegui ligar os avisos agora.');
  });
}

function gravarInscricao(sub) {
  const sync = window.veroSync, sb = sync && sync.cliente && sync.cliente(), casa = sync && sync.casa && sync.casa();
  if (!sb || !casa) throw new Error('sem conta ligada');
  const j = sub.toJSON();
  return sb.auth.getUser().then(function (r) {
    if (!r.data || !r.data.user) throw new Error('sem usuario');
    return sb.from('push_inscricoes').upsert({
      casa_id: casa, user_id: r.data.user.id, endpoint: j.endpoint,
      p256dh: j.keys.p256dh, auth: j.keys.auth, agente: String(navigator.userAgent).slice(0, 120)
    }, { onConflict: 'endpoint' });
  }).then(function (r) { if (r.error) throw r.error; });
}

function tirarInscricao(reg) {
  if (!reg || !reg.pushManager) return Promise.resolve();
  return reg.pushManager.getSubscription().then(function (sub) {
    if (!sub) return;
    const sb = window.veroSync && window.veroSync.cliente && window.veroSync.cliente();
    const fim = function () { return sub.unsubscribe(); };
    return sb ? sb.from('push_inscricoes').delete().eq('endpoint', sub.endpoint).then(fim, fim) : fim();
  });
}
/** v106: quem saía da conta continuava recebendo os avisos com o nome das contas. Chamado antes de encerrar a sessão, porque
    apagar a inscrição pede o login. Nunca segura a saída por mais de 4 segundos. */
window.veroSoltarAvisos = function () {
  const sw = navigator.serviceWorker;
  if (!sw || !sw.getRegistration) return Promise.resolve();
  const limite = new Promise(function (ok) { setTimeout(ok, 4000); });
  return Promise.race([sw.getRegistration().then(tirarInscricao), limite]).catch(function () { /* a saída não depende disto */ }).then(function () { avisosAtivos = null; });
};
function desativarAvisos() {
  navigator.serviceWorker.ready.then(tirarInscricao).then(function () { avisosAtivos = false; desenhar(); });
}
/* Aviso curto: oferecerDesfazer(texto, null) mostra só o texto, sem "Desfazer". */
function avisarCurto(t) { oferecerDesfazer(t, null); }

/* ── Abrir o dia certo (ou o "+") quando se toca na notificação ───────────────────────── */
(function () {
  function abrirDoAviso(dia, acao) {
    if (location.hash !== '#/inicio') location.hash = '#/inicio';
    setTimeout(function () {
      if (/^\d{4}-\d{2}-\d{2}$/.test(dia || '')) abrirDia(dia);
      else if (acao === 'mais') abrirLancar();
    }, 150);
  }
  // App fechado: o sw abriu './?dia=...' ou './?acao=mais'. Lê sem URLSearchParams (o teste roda sem ele).
  const busca = (typeof location !== 'undefined' && location.search) || '';
  const pega = function (nome) { const m = new RegExp('[?&]' + nome + '=([^&]*)').exec(busca); return m ? decodeURIComponent(m[1]) : null; };
  const dia = pega('dia'), acao = pega('acao');
  if (dia || acao) {
    if (typeof history !== 'undefined' && history.replaceState) history.replaceState(null, '', location.pathname + location.hash);
    abrirDoAviso(dia, acao);
  }
  // App aberto: o sw manda uma mensagem.
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (ev) {
      if (ev.data && ev.data.tipo === 'abrir-dia') abrirDoAviso(ev.data.dia, ev.data.acao);
    });
  }
})();

/* ── v88 · MOVIMENTO (prova de 14/12, pedido dele: "deixe o aplicativo dinâmico, algo tecnológico") ──────
   Regras (nota "Animação web, as quatro camadas" do cofre): só movimento RESPONSIVO (nasce do toque dele),
   só transform e opacity, troca de tela pela View Transitions API como enhancement, e "reduzir movimento"
   no aparelho desliga tudo. Nada pisca, nada fica em loop. Nenhuma conta muda: é só a pintura. */
var lancouAgora = null;           // o id do lançamento que acabou de nascer (acende na lista)
var rotaDoMovimento = null;       // a tela que esta camada viu por último
var heroiAntes = null;            // o número do herói da tela de antes, para rolar até o da nova
function movCalmo() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
function movVisivel(e) { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; }
const MOV_ORDEM = ['inicio', 'painel', 'contas', 'pessoas', 'ajustes'];

/* O herói de cada tela ganha o mesmo nome: na troca, o cartão azul de uma "vira" o da outra. */
function movHeroi() {
  const tela = document.getElementById('tela');
  if (!tela) return null;
  tela.querySelectorAll('.mv-heroi').forEach(function (e) { e.classList.remove('mv-heroi'); });
  const h = [].slice.call(tela.querySelectorAll('section')).find(function (e) { return /heroi|\bhe\b/.test(e.className) && movVisivel(e); });
  if (h) h.classList.add('mv-heroi');
  return h || null;
}
function movInteiro(h) {
  // o número grande é: [sinal] <R$> inteiro <,centavos>; o sinal mora fora do nó do inteiro
  const el = h && h.querySelector('.numero-grande, .v3-numero, .v2-numero');
  if (!el) return null;
  for (let i = 0; i < el.childNodes.length; i++) {
    const t = el.childNodes[i];
    if (t.nodeType === 3 && /\d/.test(t.nodeValue)) return { t: t, neg: /^\s*[−-]/.test(el.textContent) };
  }
  return null;
}
function movValor(n) { return n ? Number(n.t.nodeValue.replace(/\D/g, '')) * (n.neg ? -1 : 1) : null; }
/* O número do herói rola do valor da tela de antes até o desta (odômetro, 520 ms, a desacelerar).
   Só o inteiro gira; se o sinal mudou de uma tela para a outra, gira a partir do zero. */
function movRolar(n, de, para) {
  if (!n || n.t === numeroContando || de === null || para === null || de === para || S.config.oculto || movCalmo()) return;
  const t = n.t, alvo = Math.abs(para), ini = (de < 0) === (para < 0) ? Math.abs(de) : 0;
  const t0 = performance.now(), dur = 520;
  (function passo(agora) {
    const k = Math.min(1, Math.max(0, (agora - t0) / dur)), e = 1 - Math.pow(1 - k, 4);
    t.nodeValue = Math.round(ini + (alvo - ini) * e).toLocaleString('pt-BR');
    if (k < 1 && t.parentNode) requestAnimationFrame(passo);
  })(t0);
}
/* A tela nova chega em ondas: os cartões sobem um atrás do outro, o calendário acende dia a dia,
   as barras do gráfico crescem da linha do zero e as de "Para onde foi" enchem. */
var movEntrouEm = -1e9;          // quando a última onda começou (performance.now)
var movChavePainel = '';          // período e deslocamento do Painel na última pintura
/* ja: milissegundos que a onda já andou (um redesenho no meio dela continua do mesmo ponto, sem pulo).
   soGrafico: só as barras (troca de período dentro do Painel: os cartões ficam onde estão). */
function movEntrar(ja, soGrafico) {
  const tela = document.getElementById('tela');
  if (!tela || movCalmo()) return;
  ja = ja || 0;
  if (!ja) movEntrouEm = performance.now();
  tela.style.setProperty('--mv-ja', Math.round(ja) + 'ms');
  const marcar = function (lista, classe) { lista.forEach(function (e, i) { e.style.setProperty('--i', i); e.classList.add(classe); }); return lista; };
  const todos = [];
  if (!soGrafico) {
    todos.push.apply(todos, marcar([].slice.call(tela.querySelectorAll('section')).filter(movVisivel).slice(0, 10), 'mv-entra'));
    todos.push.apply(todos, marcar([].slice.call(tela.querySelectorAll('.cal button.d')), 'mv-onda'));
  }
  [].forEach.call(tela.querySelectorAll('.pv-graf'), function (gr) {
    const barras = [].slice.call(gr.querySelectorAll('rect.pd-b'));
    if (!barras.length) return;
    // a linha do zero é o pé mais comum; barra que começa nela (valor negativo) cresce para baixo
    barras.forEach(function (b, i) { if (b.classList.contains('neg')) b.classList.add('mv-desce'); b.style.setProperty('--i', i); b.classList.add('mv-cresce'); todos.push(b); });
  });
  todos.push.apply(todos, marcar([].slice.call(tela.querySelectorAll('.pn-trilho > span')).slice(0, 24), 'mv-enche'));
  // tiradas no fim, para não brigar com o redesenho seguinte
  setTimeout(function () { todos.forEach(function (e) { e.classList.remove('mv-entra', 'mv-onda', 'mv-cresce', 'mv-desce', 'mv-enche'); }); }, Math.max(200, 1800 - ja));
}
/* O lançamento que acabou de nascer acende onde aparecer (lista do dia, extrato do Painel). */
function movAcender(idNovo) {
  const tela = document.getElementById('tela');
  if (!tela) return;
  tela.querySelectorAll('[data-ref="' + idNovo + '"]').forEach(function (e) {
    e.classList.remove('mv-recem'); void e.offsetWidth; e.classList.add('mv-recem');
  });
  if (navigator.vibrate && !movCalmo()) { try { navigator.vibrate(12); } catch (e) { /* sem vibrar */ } }
}
if (typeof window !== 'undefined' && window.requestAnimationFrame) {
  const desenharSemMovimento = desenhar;
  desenhar = function () {
    const antes = rotaDoMovimento;
    const tAntes = movInteiro(document.querySelector('#tela .mv-heroi'));
    const vAntes = movValor(tAntes);
    desenharSemMovimento.apply(this, arguments);
    const r = rota();
    rotaDoMovimento = r;
    const h = movHeroi();
    const nNovo = movInteiro(h);
    const chave = r === 'painel' && typeof pnPeriodo !== 'undefined' ? pnPeriodo + '|' + pnDesloca : '';
    const mudouPeriodo = antes === r && r === 'painel' && chave !== movChavePainel;
    movChavePainel = chave;
    const andou = performance.now() - movEntrouEm;
    if (antes !== r) {
      movEntrar();
      movRolar(nNovo, vAntes, movValor(nNovo));
    } else if (mudouPeriodo) {
      // outro período no Painel (Semana, Mês, Ano, setas): as barras crescem de novo; o número já rola pelo contarNumero
      movEntrar(0, true);
    } else if (andou < 1400) {
      // a tela foi redesenhada no meio da onda (Configurações faz isso ao abrir): a onda continua de onde estava
      movEntrar(andou);
    } else if (lancouAgora && h && !h.classList.contains('he')) {
      // lançou na mesma tela: o herói rola até o valor novo (no Painel quem rola é o contarNumero de sempre)
      movRolar(nNovo, vAntes, movValor(nNovo));
    }
    if (lancouAgora) { const idNovo = lancouAgora; lancouAgora = null; movAcender(idNovo); }
  };
}
/* A troca de tela (barra, voltar do celular): com View Transitions, o conteúdo velho sai para um lado,
   o novo entra do outro, a pílula da aba desliza até a nova e o herói azul se transforma no da outra tela.
   Sem a API, ou com "reduzir movimento", a troca é a de sempre. */
function trocarDeTela() {
  const de = rotaDoMovimento, para = rota();
  if (!document.startViewTransition || movCalmo() || de === null || de === para) return desenhar();
  const i = MOV_ORDEM.indexOf(de), j = MOV_ORDEM.indexOf(para);
  const raiz = document.documentElement;
  raiz.setAttribute('data-mv-dir', j >= i ? 'frente' : 'tras');
  raiz.classList.add('mv-troca');
  let vt;
  try { vt = document.startViewTransition(function () { desenhar(); }); } catch (e) { raiz.classList.remove('mv-troca'); return desenhar(); }
  // tocar outra aba antes de a troca acabar pula a troca anterior (AbortError): é esperado, não é erro
  const nada = function () {};
  if (vt.ready) vt.ready.catch(nada);
  if (vt.updateCallbackDone) vt.updateCallbackDone.catch(nada);
  vt.finished.catch(nada).then(function () { if (!document.documentElement.classList.contains('mv-troca') || rota() === para) raiz.classList.remove('mv-troca'); });
}
/* A luz que segue o mouse na borda do cartão (só no PC, com mouse de verdade). */
if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
  document.addEventListener('pointermove', function (ev) {
    const b = ev.target && ev.target.closest ? ev.target.closest('#tela section.bloco') : null;
    if (!b) return;
    const r = b.getBoundingClientRect();
    b.style.setProperty('--mx', (ev.clientX - r.left) + 'px');
    b.style.setProperty('--my', (ev.clientY - r.top) + 'px');
  }, { passive: true });
}
// a primeira pintura já aconteceu antes desta camada existir: o app abre em ondas também
if (typeof document !== 'undefined' && document.getElementById && document.getElementById('tela')) {
  try { rotaDoMovimento = rota(); movHeroi(); movEntrar(); } catch (e) { /* abre parado */ }
}

/* v92 (manual da marca, 18/12): o prumo do "Sobrou hoje" e o lugar da pergunta se movem só ao abrir o app;
   depois o corpo ganha "assentou" e o redesenho de cada toque não repete o movimento. */
setTimeout(function () { document.body && document.body.classList.add('assentou'); }, 2500);
