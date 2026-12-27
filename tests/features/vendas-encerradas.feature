# language: pt
Funcionalidade: Vendas encerradas depois do sorteio

  Esquema do Cenário: Nenhuma compra nova começa
    Dado que as vendas da rifa estão encerradas
    Quando eu chamo "<rota>"
    Então a resposta HTTP deve ser 410

    Exemplos:
      | rota                            |
      | POST /api/rifa/reservar         |
      | POST /api/rifa/criar-pagamento  |
      | GET /api/rifa/criar-pagamento   |
      | POST /api/rifa/criar-pix        |

  Cenário: A consulta dos números continua no ar
    Dado que as vendas da rifa estão encerradas
    Quando eu chamo "GET /api/rifa/numeros-ocupados"
    Então a resposta HTTP deve ser 200
