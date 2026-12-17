import { Router } from "express";
import * as conversaoController from "../controllers/conversao.controller.js";

const router = Router();

// Cron da Vercel (GET, com Bearer CRON_SECRET).
router.get("/google-ads/processar", conversaoController.processarGoogleAds);

export default router;
