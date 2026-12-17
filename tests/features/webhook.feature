# language: pt
Funcionalidade: Recebimento de notificações do Mercado Pago

  Cenário: Assinatura válida registra o pagamento
    Dado que existe um pagamento aprovado "999001" na API do Mercado Pago
    Quando o backend recebe uma notificação de webhook para "999001" com assinatura válida
    Então a resposta HTTP deve ser 200
    E deve existir um documento na coleção "rifas" com paymentId "999001"
    E o campo "claimedNumber" desse documento deve ser null

  Cenário: Assinatura inválida é rejeitada
    Quando o backend recebe uma notificação de webhook com assinatura inválida
    Então a resposta HTTP deve ser 401
    E nenhum documento deve ser criado na coleção "rifas"

  Cenário: Reenvio do mesmo pagamento não duplica o registro
    Dado que existe um pagamento aprovado "999002" já registrado no banco
    Quando o backend recebe uma segunda notificação de webhook para "999002" com assinatura válida
    Então a resposta HTTP deve ser 200
    E deve existir exatamente 1 documento com paymentId "999002" na coleção "rifas"

  Cenário: Pagamento com status "rejected" é registrado, mas não libera número
    Dado que existe um pagamento com status "rejected" "999003" na API do Mercado Pago
    Quando o backend recebe uma notificação de webhook para "999003" com assinatura válida
    Então deve existir um documento com paymentId "999003" e status "CANCELADO"
  Cenário: PIX notificado primeiro como pendente e depois aprovado atualiza o status
    Dado que existe um pagamento "999004" registrado no banco como "PENDENTE"
    E que existe um pagamento aprovado "999004" na API do Mercado Pago
    Quando o backend recebe uma notificação de webhook para "999004" com assinatura válida
    Então deve existir um documento com paymentId "999004" e status "APROVADO"

  Cenário: Pix pago no Checkout Pro antigo, com outra campanha no link, é reconhecido como rifa
    Dado que existe um Pix aprovado "999005" da preferência antiga da rifa com a campanha "CAMPANHA_ESPECIFICA"
    Quando o backend recebe uma notificação de webhook para "999005" com assinatura válida
    Então deve existir um documento com paymentId "999005" e status "APROVADO"

  Cenário: Notificação com o id numérico no corpo é aceita
    Dado que existe na API do Mercado Pago o pagamento "870030" "approved" de 50, líquido 49.5, com metadata {"tipo": "DOACAO"}
    Quando o backend recebe uma notificação de webhook para "870030" com o id numérico e assinatura válida
    Então a resposta HTTP deve ser 200
    E o painel deve ter recebido o pagamento "870030" com valor 49.5, status "APROVADO" e utmCampaign ""

  Esquema do Cenário: Notificação com o id em formato inesperado é recusada sem erro interno
    Quando o backend recebe uma notificação de webhook com o id <id>
    Então a resposta HTTP deve ser 401

    Exemplos:
      | id                   |
      | {"$gt": ""}          |
      | ["870031"]           |
      | true                 |
