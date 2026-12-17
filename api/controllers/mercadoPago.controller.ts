import { type Request, type Response } from "express";
import { verificarAssinaturaMP } from "../mercadoPago/verificarAssinatura.js";
import { processarNotificacaoPagamento, sincronizarFinanceiroDoPagamento, ehPagamentoRifa, dadosRifaDoPagamento } from "../services/mercadoPago.service.js";
import { sincronizarPagamentoRifa } from "../services/rifa.service.js";
import { processarPagamentoPedido } from "../services/pedido.service.js";
import Rifa, { type IRifa } from "../models/Rifa.js";
import { buscarPagamento } from "../mercadoPago/buscarPagamento.js";
import * as RifaTypes from "../types/rifa.types.js";
import { assinarTokenPagamento } from "../middlewares/token.middleware.js";

export const WebhookController = async (req: Request, res: Response) => {
    const assinaturaValida = verificarAssinaturaMP({
        xSignature: req.header("x-signature"),
        xRequestId: req.header("x-request-id"),
        dataId: req.body?.data?.id ?? req.query["data.id"],
        secret: process.env.MP_WEBHOOK_SECRET!,
    });

    if (!assinaturaValida) {
        return res.status(401).json({ message: "Assinatura inválida." });
    }

    try {
        await processarNotificacaoPagamento(req.body);
        return res.status(200).end();
    } catch (error) {
        // Sem o objeto do erro: ele pode carregar dados de quem pagou.
        console.error("[webhook mercadopago] erro não tratado", error instanceof Error ? error.name : typeof error);
        return res.status(500).json({ message: "Falha ao processar webhook." });
    }
};

export const VerificarPagamentoController = async (req: Request, res: Response) => {

    try {
        const paymentId = String(req.query.payment_id ?? "");
        if (!paymentId) return res.status(400).json({ message: "payment_id ausente" });

        let pagamento = await Rifa.findOne({ paymentId });

        // Número de um pedido (PEDIDO-…): só existe no banco. Os que ainda vão
        // escolher número estão APROVADO; o resto não libera escolha.
        if (paymentId.startsWith("PEDIDO-") && (!pagamento || pagamento.status !== "APROVADO")) {
            return res.status(402).json({ message: "Pagamento não aprovado." });
        }

        // Sem registro (webhook ainda não chegou) ou registro ainda não
        // aprovado (ex: PIX gravado como PENDENTE e o webhook de
        // aprovação atrasou/falhou): consulta o dado real no MP.
        if (!pagamento || pagamento.status !== "APROVADO") {

            const dadoReal = await buscarPagamento(paymentId);

            // Só pagamento da rifa vira número: sem isso, o payment_id de
            // uma doação (de qualquer valor) liberava a escolha de um número.
            if (!ehPagamentoRifa(dadoReal)) {
                return res.status(402).json({ message: "Este pagamento não é da rifa." });
            }

            if (dadoReal.status !== "approved") {
                return res.status(402).json({ message: "Pagamento não aprovado." });
            }

            // Compra com reserva: os números já foram escolhidos antes de pagar.
            // Sem isto, o id do pagamento liberaria a escolha de mais um número.
            if (dadoReal.metadata?.pedido_id) {
                const compra = await processarPagamentoPedido(dadoReal);
                await sincronizarFinanceiroDoPagamento(dadoReal).catch((err) =>
                    console.error("[verificar-pagamento] falha ao sincronizar painel", paymentId, err)
                );
                return res.status(409).json({
                    message: "Esta compra já tem os números escolhidos.",
                    pedidoId: compra?.reservaId ?? String(dadoReal.metadata.pedido_id),
                    numeros: compra?.numerosConfirmados ?? [],
                });
            }

            await sincronizarPagamentoRifa(paymentId, dadosRifaDoPagamento(dadoReal));

            // O webhook que atualizaria o painel atrasou/falhou: atualiza por
            // aqui também. Se o painel estiver fora, a pessoa segue o fluxo.
            await sincronizarFinanceiroDoPagamento(dadoReal).catch((err) =>
                console.error("[verificar-pagamento] falha ao sincronizar painel", paymentId, err)
            );

            pagamento = await Rifa.findOne({ paymentId });
        }
        
        if (!pagamento) {
            return res.status(500).json({ message: "Não foi possível confirmar o pagamento agora." });
        }

        if (pagamento.status !== "APROVADO") {
            return res.status(402).json({ message: "Pagamento não aprovado." });
        }
        if (pagamento.claimedNumber !== null) {

            // Não é um erro de verdade — a pessoa já concluiu esse
            // fluxo antes (ex: recarregou a página). Devolve o número
            // pra o frontend mostrar a confirmação de novo, em vez de
            // tratar isso como se o pagamento tivesse sido recusado.

            // tokenReenvio: só serve pra reenviar o e-mail desse número.
            return res.status(409).json({
                message: "Este pagamento já escolheu um número.",
                claimedNumber: pagamento.claimedNumber,
                tokenReenvio: assinarTokenPagamento(paymentId, "reenviar", "15m"),
            });
        }

        const token = assinarTokenPagamento(paymentId, "escolher", "30m");

        res.json({ token });
    }
    catch (error) {

        console.error("[verificar-pagamento] erro", req.query.payment_id, error);
        res.status(500).json({ message: "Erro ao verificar pagamento. Tente novamente." });
        
    }

}