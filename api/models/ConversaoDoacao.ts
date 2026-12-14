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
    "ENVIADO",              // o Google Ads aceitou a conversão
    "DESCARTADO",           // erro permanente, estornado antes do envio ou tentativas esgotadas
    "RETRATACAO_PENDENTE",  // estornado depois do envio: falta retirar a conversão
    "RETRATADO",            // conversão retirada do Google Ads
] as const;
export type StatusGoogleAds = (typeof STATUS_GOOGLE_ADS)[number];

export interface IGoogleAdsEnvio {
    status: StatusGoogleAds;
    tentativas: number;
    proximaTentativa?: Date;
    /** Trava curta para que webhook, cron e script não enviem o mesmo item juntos. */
    travadoAte?: Date;
    enviadoEm?: Date;
    /** Só o código do erro do Google (ex.: GCLID_NOT_FOUND), nunca a mensagem. */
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

const ConversaoDoacao: Model<IConversaoDoacao> = model("ConversaoDoacao", ConversaoDoacaoSchema);
export default ConversaoDoacao;
