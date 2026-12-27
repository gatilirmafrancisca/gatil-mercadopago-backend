import { Given } from "@cucumber/cucumber";

Given("que as vendas da rifa estão encerradas", function () {
    delete process.env.RIFA_VENDAS_ABERTAS;
});
