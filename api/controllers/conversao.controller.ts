import type { NextFunction, Request, Response } from "express";
import { processarPendentesGoogleAds } from "../services/googleAdsConversao.service.js";
import { cronAutorizado } from "../utils/segredoCron.js";

const LIMITE_POR_EXECUCAO = 200;
/** Folga para a função da Vercel responder antes de ser encerrada. */
const TEMPO_MAXIMO_MS = 45_000;

/**
 * Chamado 1×/dia pelo Cron da Vercel (vercel.json) com
 * "Authorization: Bearer <CRON_SECRET>": confere os envios anteriores no Google
 * Ads, zera as conversões estornadas, envia as pendentes e apaga gclids antigos.
 * Responde só contagens. Sem CRON_SECRET configurado, a rota fica fechada.
 */
export const processarGoogleAds = async (req: Request, res: Response, next: NextFunction) => {
    try {
        if (!cronAutorizado(req.header("authorization"))) {
            return res.status(401).json({ message: "Não autorizado." });
        }
        const resumo = await processarPendentesGoogleAds({ limite: LIMITE_POR_EXECUCAO, tempoMaximoMs: TEMPO_MAXIMO_MS });
        res.set("Cache-Control", "no-store").json({ message: "Conversões do Google Ads processadas.", data: resumo });
    } catch (error) {
        next(error);
    }
};
