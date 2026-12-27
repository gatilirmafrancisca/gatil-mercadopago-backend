import type { NextFunction, Request, Response } from "express";

/**
 * Ação de Natal encerrada (sorteio em 25/12/2026): nenhuma compra nova começa.
 * Consultas, webhook e pagamentos já feitos continuam funcionando.
 * RIFA_VENDAS_ABERTAS=true reabre as vendas (próxima ação e testes).
 */
export function exigirVendasAbertas(_req: Request, res: Response, next: NextFunction) {
    if (process.env.RIFA_VENDAS_ABERTAS === "true") return next();
    return res.status(410).json({ message: "As vendas da ação foram encerradas. O sorteio já foi realizado." });
}
