import mongoose, { Schema, model, Model } from "mongoose";
import { GCLID_REGEX } from "../types/rastreio.types.js";

/**
 * Estado do envio da doação ao Google Ads como conversão offline (gclid).
 * O próprio documento é a fila: o webhook tenta na hora e o cron
 * (/api/conversoes/google-ads/processar) reenvia o que ficou pendente.
 */
export const STATUS_GOOGLE_ADS = [
    "NAO_APLICAVEL",        // sem gclid, sem aceite de marketing ou abaixo do valor mínimo
    "PENDENTE",             // falta enviar (ou reenviar depois de uma falha temporária)
    "ENVIADO",              // o Google recebeu a conversão (resultado em "confirmacao")
    "DESCARTADO",           // erro permanente, estornado antes do envio ou tentativas esgotadas
    "RETRATACAO_PENDENTE",  // estornado depois do envio: falta zerar o valor
    "RETRATADO",            // valor zerado no Google Ads (continua na contagem)
] as const;
export type StatusGoogleAds = (typeof STATUS_GOOGLE_ADS)[number];

/**
 * O Google processa o envio depois de aceitá-lo, e só então recusa um gclid
 * inválido. O cron consulta o resultado até ter resposta (ou 72 h).
 */
export const CONFIRMACOES_GOOGLE_ADS = ["AGUARDANDO", "CONFIRMADO", "SEM_RESPOSTA"] as const;
export type ConfirmacaoGoogleAds = (typeof CONFIRMACOES_GOOGLE_ADS)[number];

export interface IGoogleAdsEnvio {
    status: StatusGoogleAds;
    tentativas: number;
    proximaTentativa?: Date;
    /** Trava curta para que webhook, cron e script não enviem o mesmo item juntos. */
    travadoAte?: Date;
    enviadoEm?: Date;
    /** Identifica o último envio na consulta de resultado do Google. */
    requestId?: string;
    confirmacao?: ConfirmacaoGoogleAds;
    /** Quando consultar o resultado (só com confirmacao AGUARDANDO). */
    conferirEm?: Date;
    /** Só o código do erro do Google (ex.: INVALID_GCLID), nunca a mensagem. */
    ultimoErro?: string;
}

// Uma linha por pagamento já reportado ao Meta/GA4. O Mercado Pago manda
// várias notificações para o mesmo pagamento (created, updated...), e o índice
// único garante que a conversão seja enviada uma vez só, mesmo em paralelo.
export interface IConversaoDoacao {
    paymentId: string;
    rastreioId: string;
    valor: number;
    enviadoMeta: boolean;
    enviadoGA4: boolean;
    /** Quando o Mercado Pago aprovou: é o horário da conversão no Google Ads. */
    aprovadoEm?: Date;
    /**
     * Clique do Google Ads que trouxe a doação (só com aceite de marketing).
     * Apagado depois do envio + retenção (expurgarGclidsAntigos).
     */
    gclid?: string;
    googleAds: IGoogleAdsEnvio;
    createdAt?: Date;
    updatedAt?: Date;
}

const GoogleAdsEnvioSchema = new mongoose.Schema<IGoogleAdsEnvio>(
    {
        status: { type: String, enum: STATUS_GOOGLE_ADS, default: "NAO_APLICAVEL" },
        tentativas: { type: Number, default: 0, min: 0 },
        proximaTentativa: { type: Date },
        travadoAte: { type: Date },
        enviadoEm: { type: Date },
        requestId: { type: String, maxlength: 200 },
        confirmacao: { type: String, enum: CONFIRMACOES_GOOGLE_ADS },
        conferirEm: { type: Date },
        ultimoErro: { type: String, maxlength: 80 },
    },
    { _id: false },
);

const ConversaoDoacaoSchema: Schema<IConversaoDoacao> = new mongoose.Schema(
    {
        paymentId: { type: String, required: true, unique: true },
        rastreioId: { type: String, required: true },
        valor: { type: Number, required: true },
        enviadoMeta: { type: Boolean, default: false },
        enviadoGA4: { type: Boolean, default: false },
        aprovadoEm: { type: Date },
        gclid: { type: String, match: GCLID_REGEX, maxlength: 500 },
        googleAds: { type: GoogleAdsEnvioSchema, default: () => ({}) },
    },
    { timestamps: true },
);

// Varredura do cron: o que está na fila e já pode ser tentado.
ConversaoDoacaoSchema.index({ "googleAds.status": 1, "googleAds.proximaTentativa": 1 });
// E o que já foi enviado e falta conferir.
ConversaoDoacaoSchema.index({ "googleAds.confirmacao": 1, "googleAds.conferirEm": 1 });

const ConversaoDoacao: Model<IConversaoDoacao> = model("ConversaoDoacao", ConversaoDoacaoSchema);
export default ConversaoDoacao;
