import type { NextFunction, Request, Response } from "express";
import { processarPendentesGoogleAds } from "../services/googleAdsConversao.service.js";
import { cronAutorizado } from "../utils/segredoCron.js";

const LIMITE_POR_EXECUCAO = 200;

/**
 * Chamado 1×/dia pelo Cron da Vercel (vercel.json) com
 * "Authorization: Bearer <CRON_SECRET>": reenvia ao Google Ads as conversões
 * pendentes, faz as retratações de estornos e apaga gclids antigos.
 * Responde só contagens. Sem CRON_SECRET configurado, a rota fica fechada.
 */
export const processarGoogleAds = async (req: Request, res: Response, next: NextFunction) => {
    try {
        if (!cronAutorizado(req.header("authorization"))) {
            return res.status(401).json({ message: "Não autorizado." });
        }
        const resumo = await processarPendentesGoogleAds({ limite: LIMITE_POR_EXECUCAO });
        res.set("Cache-Control", "no-store").json({ message: "Conversões do Google Ads processadas.", data: resumo });
    } catch (error) {
        next(error);
    }
};
