// Fila de conversões offline do Google Ads: cada ConversaoDoacao com gclid é
// um item. O webhook tenta na hora (tentarEnviarGoogleAds); o cron diário e o
// script reprocessam o que ficou e conferem o resultado dos envios
// (processarPendentesGoogleAds). O transactionId (= paymentId) impede contagem
// dupla no Google, então tentar de novo é seguro.
import ConversaoDoacao, { type IConversaoDoacao, type StatusGoogleAds } from "../models/ConversaoDoacao.js";
import {
    SEM_RESPOSTA_DO_GOOGLE,
    consultarEnvio,
    enviarConversao,
    lerConfigGoogleAds,
    type ConfigGoogleAds,
    type ResultadoConsulta,
    type ResultadoEnvio,
} from "../googleAds/cliente.js";

const MINUTO = 60_000;
const HORA = 60 * MINUTO;
/** Espera depois da 1ª, 2ª... falha temporária. Na 6ª, desiste. */
const ESPERAS_MIN = [15, 60, 6 * 60, 24 * 60, 72 * 60];
export const MAX_TENTATIVAS_GOOGLE_ADS = ESPERAS_MIN.length + 1;
/** Credencial ou permissão errada: espera alguém corrigir, sem gastar tentativas. */
const ESPERA_CONFIGURACAO_MS = 6 * HORA;
const TRAVA_MS = 2 * MINUTO;
/** Chamadas ao mesmo tempo (o Google aceita até 10 por projeto). */
const EM_PARALELO = 5;
/** O Google pede 30 min antes da primeira consulta e pode levar até 24 h. */
const CONFERIR_APOS_MS = 30 * MINUTO;
const PROCESSAMENTO_MAXIMO_MS = 24 * HORA;
const DESISTIR_DE_CONFERIR_MS = 72 * HORA;

// ------------------------------------------------------------- config ----

export const googleAdsAtivo = () => process.env.GOOGLE_ADS_ATIVO === "true";
const somenteValidar = () => process.env.GOOGLE_ADS_SOMENTE_VALIDAR === "true";

function numeroDoAmbiente(nome: string, padrao: number, min: number, max: number): number {
    const valor = Number(process.env[nome]);
    return Number.isFinite(valor) && valor >= min && valor <= max ? valor : padrao;
}

/** Abaixo disso a doação não vira conversão: evita inflar a contagem com Pix de centavos. */
export const valorMinimoGoogleAds = () => numeroDoAmbiente("GOOGLE_ADS_VALOR_MINIMO", 1, 0.01, 100_000);
/** Dias que o gclid fica guardado depois do envio (90 = janela de clique do Google Ads). */
const retencaoDias = () => numeroDoAmbiente("GOOGLE_ADS_RETENCAO_DIAS", 90, 1, 540);

/**
 * Status com que a conversão nasce. Fica PENDENTE mesmo com a integração
 * desligada: ao ligar, o cron envia o que ainda estiver na janela de 90 dias.
 */
export function statusInicialGoogleAds(gclid: string | null, valor: number): StatusGoogleAds {
    return gclid && valor >= valorMinimoGoogleAds() ? "PENDENTE" : "NAO_APLICAVEL";
}

// ----------------------------------------------------------- reivindicar --

type Item = Pick<IConversaoDoacao, "paymentId" | "valor" | "gclid" | "aprovadoEm" | "googleAds"> & { _id: unknown };
/** "retratacao" = zerar o valor de uma doação estornada (a API não remove conversões). */
type Tipo = "envio" | "retratacao";
const STATUS_DO_TIPO: Record<Tipo, StatusGoogleAds> = { envio: "PENDENTE", retratacao: "RETRATACAO_PENDENTE" };
const PROJECAO = { paymentId: 1, valor: 1, gclid: 1, aprovadoEm: 1, googleAds: 1 } as const;

/**
 * Trava atômica: só pega o item quem conseguir gravar travadoAte. Webhook,
 * cron e script podem rodar juntos sem mandar o mesmo item duas vezes.
 */
async function reivindicar(tipo: Tipo, limite: number, paymentId?: string, jaVistos: unknown[] = []): Promise<Item[]> {
    const itens: Item[] = [];
    const agora = new Date();
    while (itens.length < limite) {
        const item = await ConversaoDoacao.findOneAndUpdate(
            {
                ...(paymentId ? { paymentId } : {}),
                // No modo só validação os itens são soltos sem mudar de status: não pegar de novo na mesma execução.
                ...(jaVistos.length ? { _id: { $nin: jaVistos } } : {}),
                "googleAds.status": STATUS_DO_TIPO[tipo],
                // $not $gt: aceita campo ausente, null ou já vencido.
                "googleAds.proximaTentativa": { $not: { $gt: agora } },
                "googleAds.travadoAte": { $not: { $gt: agora } },
            },
            { $set: { "googleAds.travadoAte": new Date(agora.getTime() + TRAVA_MS) } },
            { returnDocument: "after", sort: { "googleAds.proximaTentativa": 1, _id: 1 }, projection: PROJECAO },
        ).lean<Item>();
        if (!item) break;
        itens.push(item);
    }
    return itens;
}

// ------------------------------------------------------------- aplicar ----

interface Contagem {
    enviados: number;
    /** Estornos com o valor zerado no Google. */
    retratados: number;
    adiados: number;
    descartados: number;
    /** Resultado dos envios anteriores, consultado no Google. */
    confirmados: number;
    recusados: number;
    aguardando: number;
}
const contagemVazia = (): Contagem => ({
    enviados: 0, retratados: 0, adiados: 0, descartados: 0, confirmados: 0, recusados: 0, aguardando: 0,
});

const daqui = (ms: number) => new Date(Date.now() + ms);
const esperaDaTentativa = (tentativas: number) => (ESPERAS_MIN[tentativas - 1] ?? ESPERAS_MIN.at(-1)!) * MINUTO;
const LIMPAR_FILA = { "googleAds.travadoAte": 1, "googleAds.proximaTentativa": 1 } as const;
const LIMPAR_CONFERENCIA = { "googleAds.requestId": 1, "googleAds.confirmacao": 1, "googleAds.conferirEm": 1 } as const;

/**
 * Como fica o item quando não há mais o que tentar. Um estorno que não pôde ser
 * ajustado volta a ENVIADO: a conversão continua no Google com o valor cheio.
 */
const desistencia = (tipo: Tipo, codigo: string) =>
    tipo === "envio"
        ? { "googleAds.status": "DESCARTADO" as const, "googleAds.ultimoErro": codigo }
        : { "googleAds.status": "ENVIADO" as const, "googleAds.ultimoErro": `AJUSTE_${codigo}` };

async function aplicar(item: Item, tipo: Tipo, resultado: ResultadoEnvio, contagem: Contagem) {
    const filtro = { _id: item._id, "googleAds.status": STATUS_DO_TIPO[tipo] };
    const tentativas = (item.googleAds?.tentativas ?? 0) + 1;

    if (resultado.tipo === "ok") {
        const aceito = {
            "googleAds.enviadoEm": new Date(),
            ...(resultado.requestId
                ? {
                      "googleAds.requestId": resultado.requestId,
                      "googleAds.confirmacao": "AGUARDANDO" as const,
                      "googleAds.conferirEm": daqui(CONFERIR_APOS_MS),
                  }
                : { "googleAds.confirmacao": "SEM_RESPOSTA" as const }),
        };
        const r = await ConversaoDoacao.updateOne(filtro, {
            $set: {
                ...aceito,
                "googleAds.status": tipo === "envio" ? ("ENVIADO" as const) : ("RETRATADO" as const),
                "googleAds.tentativas": tentativas,
            },
            $unset: { ...LIMPAR_FILA, "googleAds.ultimoErro": 1 },
        });
        if (r.matchedCount === 0 && tipo === "envio") {
            // Estornado enquanto o envio estava em andamento: a conversão chegou
            // ao Google, então o valor precisa ser zerado depois de processada.
            await ConversaoDoacao.updateOne(
                { _id: item._id, "googleAds.status": "DESCARTADO", "googleAds.ultimoErro": "ESTORNADO_ANTES_DO_ENVIO" },
                {
                    $set: {
                        ...aceito,
                        "googleAds.status": "RETRATACAO_PENDENTE" as const,
                        "googleAds.tentativas": 0,
                        "googleAds.proximaTentativa": daqui(PROCESSAMENTO_MAXIMO_MS),
                    },
                    $unset: { "googleAds.travadoAte": 1, "googleAds.ultimoErro": 1 },
                },
            );
        }
        if (tipo === "envio") contagem.enviados++;
        else contagem.retratados++;
        return;
    }

    if (resultado.tipo === "configuracao") {
        await ConversaoDoacao.updateOne(filtro, {
            $set: { "googleAds.proximaTentativa": daqui(ESPERA_CONFIGURACAO_MS), "googleAds.ultimoErro": resultado.codigo },
            $unset: { "googleAds.travadoAte": 1 },
        });
        contagem.adiados++;
        return;
    }

    if (resultado.tipo === "permanente" || tentativas >= MAX_TENTATIVAS_GOOGLE_ADS) {
        await ConversaoDoacao.updateOne(filtro, {
            $set: {
                ...desistencia(tipo, resultado.tipo === "permanente" ? resultado.codigo : "MAX_TENTATIVAS"),
                "googleAds.tentativas": tentativas,
            },
            $unset: LIMPAR_FILA,
        });
        contagem.descartados++;
        return;
    }

    await ConversaoDoacao.updateOne(filtro, {
        $set: {
            "googleAds.tentativas": tentativas,
            "googleAds.proximaTentativa": daqui(esperaDaTentativa(tentativas)),
            "googleAds.ultimoErro": resultado.codigo,
        },
        $unset: { "googleAds.travadoAte": 1 },
    });
    contagem.adiados++;
}

async function enviarItem(config: ConfigGoogleAds, tipo: Tipo, item: Item): Promise<ResultadoEnvio> {
    // gclid já expurgado ou data ausente (registro antigo): não há o que enviar.
    if (!item.gclid || !item.aprovadoEm) return { tipo: "permanente", codigo: "SEM_GCLID_OU_DATA" };
    return enviarConversao(
        config,
        {
            gclid: item.gclid,
            valor: tipo === "envio" ? item.valor : 0,
            aprovadoEm: item.aprovadoEm,
            transactionId: item.paymentId,
        },
        { somenteValidar: somenteValidar() },
    );
}

/** Envia ao mesmo tempo os itens já reivindicados (no máximo EM_PARALELO). */
async function processarItens(config: ConfigGoogleAds, tipo: Tipo, itens: Item[], contagem: Contagem) {
    if (!itens.length) return;
    const resultados = await Promise.all(itens.map(async (item) => ({ item, resultado: await enviarItem(config, tipo, item) })));
    const erros = resultados.flatMap(({ resultado }) => (resultado.tipo === "ok" ? [] : [resultado.codigo]));

    if (somenteValidar()) {
        // Só validação: nada muda de status; os erros aparecem no log, por código.
        console.info("[google ads] validação", { tipo, itens: itens.length, erros });
        await ConversaoDoacao.updateMany({ _id: { $in: itens.map((i) => i._id) } }, { $unset: { "googleAds.travadoAte": 1 } });
        return;
    }

    if (erros.length) console.warn("[google ads] falha no envio", { tipo, itens: itens.length, erros });
    for (const { item, resultado } of resultados) await aplicar(item, tipo, resultado, contagem);
}

// ------------------------------------------------------------ conferir ----

/** Guarda o resultado que o Google deu a um envio já aceito. */
async function aplicarConsulta(item: Item, resultado: ResultadoConsulta, contagem: Contagem) {
    const { status, enviadoEm, tentativas = 0 } = item.googleAds;
    // requestId e status no filtro: não aplica o resultado a um envio mais novo
    // nem a uma doação estornada durante a consulta.
    const filtro = { _id: item._id, "googleAds.requestId": item.googleAds.requestId ?? "", "googleAds.status": status };

    if (resultado.tipo === "ok") {
        await ConversaoDoacao.updateOne(filtro, {
            $set: { "googleAds.confirmacao": "CONFIRMADO" as const },
            $unset: {
                "googleAds.conferirEm": 1,
                // Estornada à espera do processamento: já pode ser zerada.
                ...(status === "RETRATACAO_PENDENTE" ? { "googleAds.proximaTentativa": 1 } : {}),
            },
        });
        contagem.confirmados++;
        return;
    }

    if (resultado.tipo === "processando") {
        const desistir = Date.now() - (enviadoEm?.getTime() ?? 0) > DESISTIR_DE_CONFERIR_MS;
        await ConversaoDoacao.updateOne(
            filtro,
            desistir
                ? { $set: { "googleAds.confirmacao": "SEM_RESPOSTA" as const }, $unset: { "googleAds.conferirEm": 1 } }
                : { $set: { "googleAds.conferirEm": daqui(HORA) } },
        );
        contagem.aguardando++;
        return;
    }

    const tipo: Tipo = status === "RETRATADO" ? "retratacao" : "envio";
    console.warn("[google ads] envio recusado no processamento", { tipo, codigo: resultado.codigo });
    contagem.recusados++;

    if (status === "RETRATACAO_PENDENTE") {
        // A conversão original foi recusada: não há valor para zerar.
        await ConversaoDoacao.updateOne(filtro, {
            $set: desistencia("envio", resultado.codigo),
            $unset: { ...LIMPAR_FILA, ...LIMPAR_CONFERENCIA },
        });
    } else if (resultado.tipo === "permanente" || tentativas >= MAX_TENTATIVAS_GOOGLE_ADS) {
        await ConversaoDoacao.updateOne(filtro, {
            $set: desistencia(tipo, resultado.tipo === "permanente" ? resultado.codigo : "MAX_TENTATIVAS"),
            $unset: LIMPAR_CONFERENCIA,
        });
    } else {
        await ConversaoDoacao.updateOne(filtro, {
            $set: {
                "googleAds.status": STATUS_DO_TIPO[tipo],
                "googleAds.proximaTentativa": daqui(esperaDaTentativa(tentativas)),
                "googleAds.ultimoErro": resultado.codigo,
            },
            $unset: LIMPAR_CONFERENCIA,
        });
    }
}

async function conferirEnvios(config: ConfigGoogleAds, limite: number, prazo: number, contagem: Contagem) {
    const itens = await ConversaoDoacao.find(
        { "googleAds.confirmacao": "AGUARDANDO", "googleAds.conferirEm": { $lte: new Date() } },
        PROJECAO,
    )
        .sort({ "googleAds.conferirEm": 1 })
        .limit(limite)
        .lean<Item[]>();

    for (let i = 0; i < itens.length && Date.now() < prazo; i += EM_PARALELO) {
        await Promise.all(
            itens
                .slice(i, i + EM_PARALELO)
                .map(async (item) => aplicarConsulta(item, await consultarEnvio(config, item.googleAds.requestId ?? ""), contagem)),
        );
    }
}

// --------------------------------------------------------------- API ----

/**
 * Tentativa imediata, chamada depois que a doação é registrada. Nunca lança
 * erro: o que falhar fica na fila para o cron.
 */
export async function tentarEnviarGoogleAds(paymentId: string): Promise<void> {
    try {
        if (!googleAdsAtivo()) return;
        const config = lerConfigGoogleAds();
        if (!config) return;
        const contagem = contagemVazia();
        for (const tipo of ["retratacao", "envio"] as const) {
            await processarItens(config, tipo, await reivindicar(tipo, 1, paymentId), contagem);
        }
    } catch (err: any) {
        console.error("[google ads] falha ao enviar", paymentId, err?.name ?? "Error");
    }
}

/**
 * Pagamento estornado ou contestado. Se a conversão já foi ao Google, o valor
 * dela é zerado; se ainda não foi, deixa de ser enviada.
 */
export async function marcarRetratacaoGoogleAds(paymentId: string): Promise<void> {
    // Pode estar em processamento no Google (aceita há pouco, ou enviada sem
    // resposta). Se o valor 0 fosse processado antes do envio original, o
    // original voltaria a valer: espera a confirmação ou 24 h.
    const { modifiedCount: esperando } = await ConversaoDoacao.updateOne(
        {
            paymentId,
            $or: [
                { "googleAds.status": "ENVIADO", "googleAds.confirmacao": "AGUARDANDO" },
                { "googleAds.status": "PENDENTE", "googleAds.ultimoErro": { $in: SEM_RESPOSTA_DO_GOOGLE } },
            ],
        },
        {
            $set: {
                "googleAds.status": "RETRATACAO_PENDENTE" as const,
                "googleAds.tentativas": 0,
                "googleAds.proximaTentativa": daqui(PROCESSAMENTO_MAXIMO_MS),
            },
            $unset: { "googleAds.ultimoErro": 1 },
        },
    );
    if (esperando) return;

    await ConversaoDoacao.updateOne(
        { paymentId, "googleAds.status": "PENDENTE" },
        {
            $set: { "googleAds.status": "DESCARTADO" as const, "googleAds.ultimoErro": "ESTORNADO_ANTES_DO_ENVIO" },
            $unset: { "googleAds.proximaTentativa": 1 },
        },
    );
    const { modifiedCount } = await ConversaoDoacao.updateOne(
        // Um ajuste que já falhou de vez não recomeça a cada notificação do MP.
        { paymentId, "googleAds.status": "ENVIADO", "googleAds.ultimoErro": { $not: /^AJUSTE_/ } },
        {
            $set: { "googleAds.status": "RETRATACAO_PENDENTE" as const, "googleAds.tentativas": 0 },
            $unset: { "googleAds.proximaTentativa": 1, "googleAds.ultimoErro": 1 },
        },
    );
    if (modifiedCount) await tentarEnviarGoogleAds(paymentId);
}

export interface ResumoGoogleAds extends Contagem {
    ativo: boolean;
    configurado: boolean;
    somenteValidar: boolean;
    gclidsExpurgados: number;
}

/**
 * Cron e script: confere os envios anteriores, zera os estornos e envia o que
 * está pendente. Passado o tempo máximo, o resto fica para a próxima execução.
 */
export async function processarPendentesGoogleAds({
    limite,
    tempoMaximoMs = Infinity,
}: {
    limite: number;
    tempoMaximoMs?: number;
}): Promise<ResumoGoogleAds> {
    const prazo = Date.now() + tempoMaximoMs;
    const contagem = contagemVazia();
    const config = googleAdsAtivo() ? lerConfigGoogleAds() : null;
    // Antes de enviar: o que passou da janela de 90 dias nem chega ao Google.
    await descartarForaDaJanela();

    if (config) {
        await conferirEnvios(config, limite, prazo, contagem);
        for (const tipo of ["retratacao", "envio"] as const) {
            // Reivindica aos poucos: a trava de cada item (2 min) cobre só o
            // tempo do seu próprio grupo, mesmo com um limite grande no script.
            const vistos: unknown[] = [];
            while (vistos.length < limite && Date.now() < prazo) {
                const grupo = await reivindicar(tipo, Math.min(EM_PARALELO, limite - vistos.length), undefined, vistos);
                if (!grupo.length) break;
                vistos.push(...grupo.map((item) => item._id));
                await processarItens(config, tipo, grupo, contagem);
            }
        }
    } else if (googleAdsAtivo()) {
        console.warn("[google ads] ativo, mas a configuração está incompleta ou inválida");
    }

    const gclidsExpurgados = await expurgarGclidsAntigos();
    const resumo = { ativo: googleAdsAtivo(), configurado: Boolean(config), somenteValidar: somenteValidar(), gclidsExpurgados, ...contagem };
    console.info("[google ads] processamento", resumo);
    return resumo;
}

/**
 * Volta para a fila o que parou só por esgotar as tentativas (ex.: Google fora
 * do ar por dias), se ainda tiver gclid e estiver na janela de 90 dias.
 */
export async function reabrirDescartadosGoogleAds(): Promise<number> {
    let total = 0;
    for (const tipo of ["envio", "retratacao"] as const) {
        const { modifiedCount } = await ConversaoDoacao.updateMany(
            {
                ...desistencia(tipo, "MAX_TENTATIVAS"),
                gclid: { $exists: true },
                createdAt: { $gte: daqui(-90 * 24 * HORA) },
            },
            {
                $set: { "googleAds.status": STATUS_DO_TIPO[tipo], "googleAds.tentativas": 0 },
                $unset: { "googleAds.ultimoErro": 1, "googleAds.proximaTentativa": 1 },
            },
        );
        total += modifiedCount;
    }
    return total;
}

async function contarPor(campo: "status" | "confirmacao" | "ultimoErro"): Promise<Record<string, number>> {
    const grupos = await ConversaoDoacao.aggregate<{ _id: string; total: number }>([
        { $match: { [`googleAds.${campo}`]: { $type: "string" } } },
        { $group: { _id: `$googleAds.${campo}`, total: { $sum: 1 } } },
        { $sort: { total: -1 } },
        { $limit: 20 },
    ]);
    return Object.fromEntries(grupos.map((g) => [g._id, g.total]));
}

/** Retrato da fila para o script: contagens por status, confirmação e código de erro. */
export async function resumirFilaGoogleAds() {
    return { status: await contarPor("status"), confirmacao: await contarPor("confirmacao"), erros: await contarPor("ultimoErro") };
}

/**
 * O Google Ads só aceita conversões de cliques dos últimos 90 dias: o que
 * ficou na fila além disso (ex.: integração desligada) não vai mais.
 */
async function descartarForaDaJanela() {
    await ConversaoDoacao.updateMany(
        { "googleAds.status": "PENDENTE", createdAt: { $lt: daqui(-90 * 24 * HORA) } },
        {
            $set: { "googleAds.status": "DESCARTADO" as const, "googleAds.ultimoErro": "JANELA_EXPIRADA" },
            $unset: { "googleAds.proximaTentativa": 1 },
        },
    );
}

/** Minimização (LGPD): o gclid só fica guardado enquanto pode ser útil. */
export async function expurgarGclidsAntigos(): Promise<number> {
    await descartarForaDaJanela();
    const { modifiedCount } = await ConversaoDoacao.updateMany(
        {
            gclid: { $exists: true },
            createdAt: { $lt: daqui(-retencaoDias() * 24 * HORA) },
            "googleAds.status": { $in: ["NAO_APLICAVEL", "ENVIADO", "DESCARTADO", "RETRATADO"] },
        },
        { $unset: { gclid: 1 } },
    );
    return modifiedCount;
}
