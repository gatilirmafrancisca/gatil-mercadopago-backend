// Fila de conversões offline do Google Ads: cada ConversaoDoacao com gclid é
// um item. O webhook tenta na hora (tentarEnviarGoogleAds), o cron diário e o
// script reprocessam o que ficou (processarPendentesGoogleAds). O orderId
// (= paymentId) faz o Google descartar reenvios, então tentar de novo é seguro.
import ConversaoDoacao, { type IConversaoDoacao, type StatusGoogleAds } from "../models/ConversaoDoacao.js";
import {
    ErroGoogleAds,
    enviarConversoes,
    lerConfigGoogleAds,
    retratarConversoes,
    type ConfigGoogleAds,
    type Resultado,
} from "../googleAds/cliente.js";

const MINUTO = 60_000;
/** Espera depois da 1ª, 2ª... falha temporária. Na 6ª, desiste. */
const ESPERAS_MIN = [15, 60, 6 * 60, 24 * 60, 72 * 60];
export const MAX_TENTATIVAS_GOOGLE_ADS = ESPERAS_MIN.length + 1;
/** Credencial ou permissão errada: espera alguém corrigir, sem gastar tentativas. */
const ESPERA_CONFIGURACAO_MS = 6 * 60 * MINUTO;
const TRAVA_MS = 2 * MINUTO;
const TAMANHO_LOTE = 50;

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
type Tipo = "envio" | "retratacao";
const STATUS_DO_TIPO: Record<Tipo, StatusGoogleAds> = { envio: "PENDENTE", retratacao: "RETRATACAO_PENDENTE" };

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
            { returnDocument: "after", sort: { "googleAds.proximaTentativa": 1, _id: 1 }, projection: { paymentId: 1, valor: 1, gclid: 1, aprovadoEm: 1, googleAds: 1 } },
        ).lean<Item>();
        if (!item) break;
        itens.push(item);
    }
    return itens;
}

// ------------------------------------------------------------- aplicar ----

interface Contagem {
    enviados: number;
    retratados: number;
    adiados: number;
    descartados: number;
}
const contagemVazia = (): Contagem => ({ enviados: 0, retratados: 0, adiados: 0, descartados: 0 });

async function aplicar(item: Item, tipo: Tipo, resultado: Resultado, contagem: Contagem) {
    const statusAntes = STATUS_DO_TIPO[tipo];
    const filtro = { _id: item._id, "googleAds.status": statusAntes };
    const agora = new Date();
    const tentativas = (item.googleAds?.tentativas ?? 0) + 1;

    if (resultado.tipo === "ok") {
        const status = tipo === "envio" ? "ENVIADO" : "RETRATADO";
        const r = await ConversaoDoacao.updateOne(filtro, {
            $set: { "googleAds.status": status, "googleAds.enviadoEm": agora, "googleAds.tentativas": tentativas },
            $unset: { "googleAds.travadoAte": 1, "googleAds.proximaTentativa": 1, "googleAds.ultimoErro": 1 },
        });
        if (r.matchedCount === 0 && tipo === "envio") {
            // Estornado enquanto o envio estava em andamento: a conversão chegou
            // ao Google, então agora precisa ser retirada.
            await ConversaoDoacao.updateOne(
                { _id: item._id, "googleAds.status": "DESCARTADO", "googleAds.ultimoErro": "ESTORNADO_ANTES_DO_ENVIO" },
                {
                    $set: { "googleAds.status": "RETRATACAO_PENDENTE", "googleAds.tentativas": 0, "googleAds.enviadoEm": agora },
                    $unset: { "googleAds.travadoAte": 1, "googleAds.proximaTentativa": 1, "googleAds.ultimoErro": 1 },
                },
            );
        }
        if (tipo === "envio") contagem.enviados++;
        else contagem.retratados++;
        return;
    }

    if (resultado.tipo === "configuracao") {
        await ConversaoDoacao.updateOne(filtro, {
            $set: { "googleAds.proximaTentativa": new Date(agora.getTime() + ESPERA_CONFIGURACAO_MS), "googleAds.ultimoErro": resultado.codigo },
            $unset: { "googleAds.travadoAte": 1 },
        });
        contagem.adiados++;
        return;
    }

    const desistir = resultado.tipo === "permanente" || tentativas >= MAX_TENTATIVAS_GOOGLE_ADS;
    if (desistir) {
        await ConversaoDoacao.updateOne(filtro, {
            $set: {
                "googleAds.status": "DESCARTADO",
                "googleAds.tentativas": tentativas,
                "googleAds.ultimoErro": resultado.tipo === "permanente" ? resultado.codigo : "MAX_TENTATIVAS",
            },
            $unset: { "googleAds.travadoAte": 1, "googleAds.proximaTentativa": 1 },
        });
        contagem.descartados++;
        return;
    }

    const esperaMin = ESPERAS_MIN[tentativas - 1] ?? ESPERAS_MIN.at(-1)!;
    await ConversaoDoacao.updateOne(filtro, {
        $set: {
            "googleAds.tentativas": tentativas,
            "googleAds.proximaTentativa": new Date(agora.getTime() + esperaMin * MINUTO),
            "googleAds.ultimoErro": resultado.codigo,
        },
        $unset: { "googleAds.travadoAte": 1 },
    });
    contagem.adiados++;
}

async function soltar(itens: Item[]) {
    if (itens.length) await ConversaoDoacao.updateMany({ _id: { $in: itens.map((i) => i._id) } }, { $unset: { "googleAds.travadoAte": 1 } });
}

async function processarItens(config: ConfigGoogleAds, tipo: Tipo, itens: Item[], contagem: Contagem) {
    if (!itens.length) return;
    const validar = somenteValidar();

    // gclid já expurgado ou data ausente (registro antigo): não há o que enviar.
    const enviaveis: Item[] = [];
    for (const item of itens) {
        if (tipo === "envio" && (!item.gclid || !item.aprovadoEm)) {
            await aplicar(item, tipo, { tipo: "permanente", codigo: "SEM_GCLID_OU_DATA" }, contagem);
        } else {
            enviaveis.push(item);
        }
    }

    for (let i = 0; i < enviaveis.length; i += TAMANHO_LOTE) {
        const lote = enviaveis.slice(i, i + TAMANHO_LOTE);
        let resultados: Resultado[];
        try {
            resultados =
                tipo === "envio"
                    ? await enviarConversoes(
                          config,
                          lote.map((item) => ({ gclid: item.gclid!, valor: item.valor, aprovadoEm: item.aprovadoEm!, orderId: item.paymentId })),
                          { somenteValidar: validar },
                      )
                    : await retratarConversoes(config, lote.map((item) => ({ orderId: item.paymentId })), { somenteValidar: validar });
        } catch (err) {
            const erro = err instanceof ErroGoogleAds ? err : new ErroGoogleAds("temporario", "FALHA_INESPERADA");
            console.warn("[google ads] falha na chamada", { tipo, codigo: erro.codigo, itens: lote.length });
            resultados = lote.map(() => ({ tipo: erro.tipo, codigo: erro.codigo }));
        }

        if (validar) {
            // Só validação: nada muda de status; os erros aparecem no log, por código.
            const erros = resultados.flatMap((r) => (r.tipo === "ok" ? [] : [r.codigo]));
            console.info("[google ads] validação", { tipo, itens: lote.length, erros });
            await soltar(lote);
            continue;
        }

        for (const [indice, item] of lote.entries()) {
            await aplicar(item, tipo, resultados[indice] ?? { tipo: "temporario", codigo: "SEM_RESULTADO" }, contagem);
        }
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
 * Pagamento estornado ou contestado. Se a conversão já foi ao Google, ela é
 * retirada; se ainda não foi, deixa de ser enviada.
 */
export async function marcarRetratacaoGoogleAds(paymentId: string): Promise<void> {
    await ConversaoDoacao.updateOne(
        { paymentId, "googleAds.status": "PENDENTE" },
        {
            $set: { "googleAds.status": "DESCARTADO", "googleAds.ultimoErro": "ESTORNADO_ANTES_DO_ENVIO" },
            $unset: { "googleAds.proximaTentativa": 1 },
        },
    );
    const { modifiedCount } = await ConversaoDoacao.updateOne(
        { paymentId, "googleAds.status": "ENVIADO" },
        {
            $set: { "googleAds.status": "RETRATACAO_PENDENTE", "googleAds.tentativas": 0 },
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

/** Cron e script: retratações primeiro, depois os envios pendentes. */
export async function processarPendentesGoogleAds({ limite }: { limite: number }): Promise<ResumoGoogleAds> {
    const contagem = contagemVazia();
    const config = googleAdsAtivo() ? lerConfigGoogleAds() : null;
    // Antes de enviar: o que passou da janela de 90 dias nem chega ao Google.
    await descartarForaDaJanela();

    if (config) {
        for (const tipo of ["retratacao", "envio"] as const) {
            // Reivindica lote a lote: a trava de cada item (2 min) cobre só o
            // tempo do seu próprio lote, mesmo com um limite grande no script.
            const vistos: unknown[] = [];
            while (vistos.length < limite) {
                const lote = await reivindicar(tipo, Math.min(TAMANHO_LOTE, limite - vistos.length), undefined, vistos);
                if (!lote.length) break;
                vistos.push(...lote.map((item) => item._id));
                await processarItens(config, tipo, lote, contagem);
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
 * Volta para a fila o que foi descartado só por esgotar as tentativas (ex.:
 * Google fora do ar por dias), se ainda tiver gclid e estiver na janela de 90 dias.
 */
export async function reabrirDescartadosGoogleAds(): Promise<number> {
    const { modifiedCount } = await ConversaoDoacao.updateMany(
        {
            "googleAds.status": "DESCARTADO",
            "googleAds.ultimoErro": "MAX_TENTATIVAS",
            gclid: { $exists: true },
            createdAt: { $gte: new Date(Date.now() - 90 * 24 * 60 * MINUTO) },
        },
        { $set: { "googleAds.status": "PENDENTE", "googleAds.tentativas": 0 }, $unset: { "googleAds.ultimoErro": 1, "googleAds.proximaTentativa": 1 } },
    );
    return modifiedCount;
}

/** Quantas conversões há em cada status (para o script mostrar a fila). */
export async function contarPorStatusGoogleAds(): Promise<Record<string, number>> {
    const grupos = await ConversaoDoacao.aggregate<{ _id: string; total: number }>([
        { $group: { _id: "$googleAds.status", total: { $sum: 1 } } },
    ]);
    return Object.fromEntries(grupos.map((g) => [g._id ?? "SEM_STATUS", g.total]));
}

/**
 * O Google Ads só aceita conversões de cliques dos últimos 90 dias: o que
 * ficou na fila além disso (ex.: integração desligada) não vai mais.
 */
async function descartarForaDaJanela() {
    await ConversaoDoacao.updateMany(
        { "googleAds.status": "PENDENTE", createdAt: { $lt: new Date(Date.now() - 90 * 24 * 60 * MINUTO) } },
        {
            $set: { "googleAds.status": "DESCARTADO", "googleAds.ultimoErro": "JANELA_EXPIRADA" },
            $unset: { "googleAds.proximaTentativa": 1 },
        },
    );
}

/** Minimização (LGPD): o gclid só fica guardado enquanto pode ser útil. */
export async function expurgarGclidsAntigos(): Promise<number> {
    const DIA = 24 * 60 * MINUTO;
    await descartarForaDaJanela();
    const limite = new Date(Date.now() - retencaoDias() * DIA);
    const { modifiedCount } = await ConversaoDoacao.updateMany(
        {
            gclid: { $exists: true },
            createdAt: { $lt: limite },
            "googleAds.status": { $in: ["NAO_APLICAVEL", "ENVIADO", "DESCARTADO", "RETRATADO"] },
        },
        { $unset: { gclid: 1 } },
    );
    return modifiedCount;
}
