# language: pt
Funcionalidade: Doações aprovadas viram conversões offline no Google Ads (gclid)

  Cenário: Doação com gclid e aceite de marketing vira conversão no Google Ads
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910001" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910001" com assinatura válida
    Então o status no Google Ads da doação "910001" deve ser "ENVIADO"
    E a conversão da doação "910001" enviada ao Google Ads deve ter o gclid "Cj0KCQiA_gads-teste_123", valor 50 e o horário "2026-12-08T14:03:00-03:00"
    E nenhum log deve conter credenciais do Google Ads nem o gclid "Cj0KCQiA_gads-teste_123"

  Esquema do Cenário: Sem gclid válido, sem aceite ou abaixo do mínimo, nada vai ao Google Ads
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "<id>" de <valor>, aprovada em "2026-12-08T17:03:00.000Z", com metadata <metadata>
    Quando o backend recebe uma notificação de webhook para "<id>" com assinatura válida
    Então o status no Google Ads da doação "<id>" deve ser "NAO_APLICAVEL"
    E o Google Ads não deve ter recebido nenhuma chamada

    Exemplos:
      | id     | valor | metadata                                                                  |
      | 910002 | 50    | {"consentimento_marketing": true}                                         |
      | 910003 | 50    | {"consentimento_marketing": false, "gclid": "Cj0KCQiA_gads-teste_123"}    |
      | 910004 | 0.5   | {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}     |
      | 910005 | 50    | {"consentimento_marketing": true, "gclid": "gclid inválido"}              |

  Cenário: Valor mínimo configurável
    Dado que a integração com o Google Ads está ligada
    E o valor mínimo do Google Ads é 20
    E que existe uma doação aprovada "910006" de 10, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910006" com assinatura válida
    Então o status no Google Ads da doação "910006" deve ser "NAO_APLICAVEL"

  Cenário: Notificações repetidas do Mercado Pago geram uma conversão só
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910007" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910007" com assinatura válida
    E o backend recebe uma segunda notificação de webhook para "910007" com assinatura válida
    E o backend recebe uma segunda notificação de webhook para "910007" com assinatura válida
    E o cron do Google Ads é chamado
    Então o status no Google Ads da doação "910007" deve ser "ENVIADO"
    E o Google Ads deve ter recebido 1 conversão da doação "910007"

  Esquema do Cenário: Falha temporária do Google fica na fila e o cron reenvia
    Dado que a integração com o Google Ads está ligada
    E o Google Ads vai responder "<resposta>"
    E que existe uma doação aprovada "<id>" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "<id>" com assinatura válida
    Então a doação "<id>" deve ter uma nova tentativa agendada no Google Ads
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "<id>" deve ser "PENDENTE"
    Dado o tempo de espera do Google Ads passou
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "<id>" deve ser "ENVIADO"
    E a resposta do cron do Google Ads deve ter "enviados" igual a 1
    E nenhum log deve conter credenciais do Google Ads nem o gclid "Cj0KCQiA_gads-teste_123"

    Exemplos:
      | id     | resposta                               |
      | 910008 | erro 500                               |
      | 910009 | erro 429                               |
      | 910010 | timeout                                |

  Cenário: Erro permanente do Google descarta a conversão com o código do erro
    Dado que a integração com o Google Ads está ligada
    E o Google Ads vai responder "recusa events.events[0].ad_identifiers.gclid INVALID_FORMAT"
    E que existe uma doação aprovada "910012" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910012" com assinatura válida
    Então o status no Google Ads da doação "910012" deve ser "DESCARTADO" com o erro "INVALID_FORMAT"
    E nenhum log deve conter credenciais do Google Ads nem o gclid "Cj0KCQiA_gads-teste_123"

  Cenário: Campo recusado que não é o clique espera a correção, sem perder a doação
    Dado que a integração com o Google Ads está ligada
    E o Google Ads vai responder "recusa destinations[0].product_destination_id INVALID_DESTINATION"
    E que existe uma doação aprovada "910013" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910013" com assinatura válida
    Então o status no Google Ads da doação "910013" deve ser "PENDENTE" com o erro "INVALID_DESTINATION"
    E a doação "910013" deve ter uma nova tentativa agendada no Google Ads

  Cenário: Uma doação recusada não impede o envio das outras
    Dado que a integração com o Google Ads está desligada
    E que existe uma doação aprovada "910030" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    E que existe uma doação aprovada "910031" de 70, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910030" com assinatura válida
    Então o status no Google Ads da doação "910030" deve ser "PENDENTE"
    Quando o backend recebe uma notificação de webhook para "910031" com assinatura válida
    Então o status no Google Ads da doação "910031" deve ser "PENDENTE"
    Dado que a integração com o Google Ads está ligada
    E o Google Ads vai responder "recusa events.events[0].ad_identifiers.gclid INVALID_FORMAT"
    Quando o cron do Google Ads é chamado
    Então a resposta do cron do Google Ads deve ter "enviados" igual a 1
    E a resposta do cron do Google Ads deve ter "descartados" igual a 1

  Cenário: O envio aceito é confirmado depois que o Google processa
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910032" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910032" com assinatura válida
    Então a confirmação do Google Ads da doação "910032" deve ser "AGUARDANDO"
    Dado o Google Ads vai processar o próximo envio como "SUCCESS"
    E o Google Ads já teve tempo de processar os envios
    Quando o cron do Google Ads é chamado
    Então a resposta do cron do Google Ads deve ter "confirmados" igual a 1
    E a confirmação do Google Ads da doação "910032" deve ser "CONFIRMADO"
    E o Google Ads deve ter recebido 1 conversão da doação "910032"

  Cenário: Antes de 30 minutos o resultado não é consultado
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910033" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910033" com assinatura válida
    Então o status no Google Ads da doação "910033" deve ser "ENVIADO"
    Quando o cron do Google Ads é chamado
    Então a resposta do cron do Google Ads deve ter "confirmados" igual a 0
    E a confirmação do Google Ads da doação "910033" deve ser "AGUARDANDO"

  Cenário: gclid recusado no processamento descarta a conversão
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910034" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910034" com assinatura válida
    Então o status no Google Ads da doação "910034" deve ser "ENVIADO"
    Dado o Google Ads vai processar o próximo envio como "INVALID_GCLID"
    E o Google Ads já teve tempo de processar os envios
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "910034" deve ser "DESCARTADO" com o erro "INVALID_GCLID"
    E a resposta do cron do Google Ads deve ter "recusados" igual a 1

  Cenário: Conversão que já existe no Google conta como confirmada
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910035" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910035" com assinatura válida
    Então o status no Google Ads da doação "910035" deve ser "ENVIADO"
    Dado o Google Ads vai processar o próximo envio como "DUPLICATE_TRANSACTION_ID"
    E o Google Ads já teve tempo de processar os envios
    Quando o cron do Google Ads é chamado
    Então a confirmação do Google Ads da doação "910035" deve ser "CONFIRMADO"

  Cenário: Clique recente demais volta para a fila e é reenviado
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910036" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910036" com assinatura válida
    Então o status no Google Ads da doação "910036" deve ser "ENVIADO"
    Dado o Google Ads vai processar o próximo envio como "TOO_RECENT_CLICK"
    E o Google Ads já teve tempo de processar os envios
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "910036" deve ser "PENDENTE" com o erro "TOO_RECENT_CLICK"
    E a doação "910036" deve ter uma nova tentativa agendada no Google Ads
    Dado o tempo de espera do Google Ads passou
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "910036" deve ser "ENVIADO"
    E o Google Ads deve ter recebido 2 conversões da doação "910036"

  Esquema do Cenário: Sem resultado do Google, a consulta se repete por 72 horas e nunca reenvia
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "<id>" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "<id>" com assinatura válida
    Então o status no Google Ads da doação "<id>" deve ser "ENVIADO"
    Dado o Google Ads vai processar o próximo envio como "<resultado>"
    E a doação "<id>" foi enviada ao Google Ads há <horas> horas
    Quando o cron do Google Ads é chamado
    Então a confirmação do Google Ads da doação "<id>" deve ser "<confirmacao>"
    E o status no Google Ads da doação "<id>" deve ser "ENVIADO"
    E o Google Ads deve ter recebido 1 conversão da doação "<id>"

    Exemplos:
      | id     | resultado  | horas | confirmacao  |
      | 910037 | PROCESSING | 10    | AGUARDANDO   |
      | 910038 | erro 500   | 10    | AGUARDANDO   |
      | 910039 | PROCESSING | 80    | SEM_RESPOSTA |

  Cenário: Depois de 6 falhas temporárias a conversão é descartada
    Dado que a integração com o Google Ads está ligada
    E o Google Ads vai responder "erro 503" nas próximas 6 chamadas
    E que existe uma doação aprovada "910014" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910014" com assinatura válida
    Então a doação "910014" deve ter uma nova tentativa agendada no Google Ads
    Quando o cron do Google Ads é chamado 5 vezes, com a espera vencida a cada vez
    Então o status no Google Ads da doação "910014" deve ser "DESCARTADO" com o erro "MAX_TENTATIVAS"
    E o Google Ads deve ter recebido 6 conversões da doação "910014"

  Cenário: Credencial recusada não gasta tentativas e espera a correção
    Dado que a integração com o Google Ads está ligada
    E o Google Ads vai responder "erro 401"
    E que existe uma doação aprovada "910015" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910015" com assinatura válida
    Então o status no Google Ads da doação "910015" deve ser "PENDENTE" com o erro "HTTP_401"
    E a doação "910015" deve ter uma nova tentativa agendada no Google Ads

  Cenário: Integração desligada guarda a conversão na fila, e o cron envia ao ligar
    Dado que a integração com o Google Ads está desligada
    E que existe uma doação aprovada "910016" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910016" com assinatura válida
    Então o status no Google Ads da doação "910016" deve ser "PENDENTE"
    E o Google Ads não deve ter recebido nenhuma chamada
    Dado que a integração com o Google Ads está ligada
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "910016" deve ser "ENVIADO"
    E a resposta do cron do Google Ads deve ter "enviados" igual a 1

  Cenário: Configuração inválida não chama o Google
    Dado que a integração com o Google Ads está ligada com o ID de cliente "123/../../outra-rota"
    E que existe uma doação aprovada "910017" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910017" com assinatura válida
    Então o status no Google Ads da doação "910017" deve ser "PENDENTE"
    E o Google Ads não deve ter recebido nenhuma chamada

  Cenário: Chave privada inválida não chama o Google
    Dado que a integração com o Google Ads está ligada com a chave privada "cortada"
    E que existe uma doação aprovada "910044" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910044" com assinatura válida
    Então o status no Google Ads da doação "910044" deve ser "PENDENTE"
    E o Google Ads não deve ter recebido nenhuma chamada
    E nenhum log deve conter credenciais do Google Ads nem o gclid "Cj0KCQiA_gads-teste_123"

  Cenário: Chave privada copiada do JSON, com aspas e \n, funciona
    Dado que a integração com o Google Ads está ligada com a chave privada "como no JSON"
    E que existe uma doação aprovada "910045" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910045" com assinatura válida
    Então o status no Google Ads da doação "910045" deve ser "ENVIADO"

  Cenário: Modo só validação não registra a conversão
    Dado que a integração com o Google Ads está ligada só para validar
    E que existe uma doação aprovada "910018" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910018" com assinatura válida
    Então a última chamada ao Google Ads deve ser só de validação
    E o status no Google Ads da doação "910018" deve ser "PENDENTE"

  Cenário: Doação estornada depois de confirmada tem o valor zerado no Google Ads
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910019" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910019" com assinatura válida
    Então o status no Google Ads da doação "910019" deve ser "ENVIADO"
    Dado o Google Ads vai processar o próximo envio como "SUCCESS"
    E o Google Ads já teve tempo de processar os envios
    Quando o cron do Google Ads é chamado
    Então a confirmação do Google Ads da doação "910019" deve ser "CONFIRMADO"
    Quando o pagamento "910019" é estornado no Mercado Pago
    E o backend recebe uma segunda notificação de webhook para "910019" com assinatura válida
    Então o status no Google Ads da doação "910019" deve ser "RETRATADO"
    E o valor da doação "910019" deve ter sido zerado 1 vez no Google Ads
    Quando o backend recebe uma segunda notificação de webhook para "910019" com assinatura válida
    E o cron do Google Ads é chamado
    Então o valor da doação "910019" deve ter sido zerado 1 vez no Google Ads

  Cenário: Estorno durante o processamento espera a confirmação para zerar o valor
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910040" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910040" com assinatura válida
    Então o status no Google Ads da doação "910040" deve ser "ENVIADO"
    Quando o pagamento "910040" é estornado no Mercado Pago
    E o backend recebe uma segunda notificação de webhook para "910040" com assinatura válida
    Então o status no Google Ads da doação "910040" deve ser "RETRATACAO_PENDENTE"
    Quando o cron do Google Ads é chamado
    Então o valor da doação "910040" deve ter sido zerado 0 vezes no Google Ads
    Dado o Google Ads vai processar o próximo envio como "SUCCESS"
    E o Google Ads já teve tempo de processar os envios
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "910040" deve ser "RETRATADO"
    E o valor da doação "910040" deve ter sido zerado 1 vez no Google Ads

  Cenário: Estorno de uma conversão que o Google recusou não envia nada
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910041" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910041" com assinatura válida
    Então o status no Google Ads da doação "910041" deve ser "ENVIADO"
    Quando o pagamento "910041" é estornado no Mercado Pago
    E o backend recebe uma segunda notificação de webhook para "910041" com assinatura válida
    Então o status no Google Ads da doação "910041" deve ser "RETRATACAO_PENDENTE"
    Dado o Google Ads vai processar o próximo envio como "INVALID_GCLID"
    E o Google Ads já teve tempo de processar os envios
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "910041" deve ser "DESCARTADO" com o erro "INVALID_GCLID"
    E o valor da doação "910041" deve ter sido zerado 0 vezes no Google Ads

  Cenário: Estorno depois de um envio sem resposta também zera o valor
    Dado que a integração com o Google Ads está ligada
    E o Google Ads vai responder "timeout"
    E que existe uma doação aprovada "910042" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910042" com assinatura válida
    Então o status no Google Ads da doação "910042" deve ser "PENDENTE" com o erro "TIMEOUT"
    Quando o pagamento "910042" é estornado no Mercado Pago
    E o backend recebe uma segunda notificação de webhook para "910042" com assinatura válida
    Então o status no Google Ads da doação "910042" deve ser "RETRATACAO_PENDENTE"
    Dado o tempo de espera do Google Ads passou
    Quando o cron do Google Ads é chamado
    Então o status no Google Ads da doação "910042" deve ser "RETRATADO"
    E o valor da doação "910042" deve ter sido zerado 1 vez no Google Ads

  Cenário: Estorno sem gclid guardado deixa a conversão marcada como não ajustada
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910043" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910043" com assinatura válida
    Então o status no Google Ads da doação "910043" deve ser "ENVIADO"
    Dado o Google Ads vai processar o próximo envio como "SUCCESS"
    E o Google Ads já teve tempo de processar os envios
    Quando o cron do Google Ads é chamado
    Então a confirmação do Google Ads da doação "910043" deve ser "CONFIRMADO"
    Dado o gclid da doação "910043" já foi apagado
    Quando o pagamento "910043" é estornado no Mercado Pago
    E o backend recebe uma segunda notificação de webhook para "910043" com assinatura válida
    Então o status no Google Ads da doação "910043" deve ser "ENVIADO" com o erro "AJUSTE_SEM_GCLID_OU_DATA"

  Cenário: Doação estornada antes do envio nunca chega ao Google Ads
    Dado que a integração com o Google Ads está desligada
    E que existe uma doação aprovada "910020" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    Quando o backend recebe uma notificação de webhook para "910020" com assinatura válida
    Então o status no Google Ads da doação "910020" deve ser "PENDENTE"
    Quando o pagamento "910020" é estornado no Mercado Pago
    E o backend recebe uma segunda notificação de webhook para "910020" com assinatura válida
    Então o status no Google Ads da doação "910020" deve ser "DESCARTADO" com o erro "ESTORNADO_ANTES_DO_ENVIO"
    Dado que a integração com o Google Ads está ligada
    Quando o cron do Google Ads é chamado
    Então o Google Ads não deve ter recebido nenhuma chamada

  Cenário: O token de acesso é reutilizado enquanto vale
    Dado que a integração com o Google Ads está ligada
    E que existe uma doação aprovada "910021" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    E que existe uma doação aprovada "910022" de 70, aprovada em "2026-12-08T18:00:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_456"}
    Quando o backend recebe uma notificação de webhook para "910021" com assinatura válida
    Então o status no Google Ads da doação "910021" deve ser "ENVIADO"
    Quando o backend recebe uma notificação de webhook para "910022" com assinatura válida
    Então o status no Google Ads da doação "910022" deve ser "ENVIADO"
    E o token do Google Ads deve ter sido pedido 1 vez

  Cenário: O token de acesso é renovado quando está para vencer
    Dado que a integração com o Google Ads está ligada
    E o token de acesso do Google Ads vale só 30 segundos
    E que existe uma doação aprovada "910023" de 50, aprovada em "2026-12-08T17:03:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_123"}
    E que existe uma doação aprovada "910024" de 70, aprovada em "2026-12-08T18:00:00.000Z", com metadata {"consentimento_marketing": true, "gclid": "Cj0KCQiA_gads-teste_456"}
    Quando o backend recebe uma notificação de webhook para "910023" com assinatura válida
    Então o status no Google Ads da doação "910023" deve ser "ENVIADO"
    Quando o backend recebe uma notificação de webhook para "910024" com assinatura válida
    Então o status no Google Ads da doação "910024" deve ser "ENVIADO"
    E o token do Google Ads deve ter sido pedido 2 vezes

  Esquema do Cenário: A rota do cron do Google Ads exige o CRON_SECRET
    Dado que a integração com o Google Ads está ligada
    Quando <chamada>
    Então a resposta HTTP deve ser 401

    Exemplos:
      | chamada                                                  |
      | o cron do Google Ads é chamado sem token                 |
      | o cron do Google Ads é chamado com o token "errado"      |

  Cenário: Sem CRON_SECRET configurado a rota fica fechada
    Dado que a integração com o Google Ads está ligada
    Quando o CRON_SECRET não está configurado
    E o cron do Google Ads é chamado com o token "undefined"
    Então a resposta HTTP deve ser 401

  Cenário: O cron apaga o gclid depois da retenção e descarta o que passou da janela do Google
    Dado que a integração com o Google Ads está ligada
    E a doação "910025" com gclid foi registrada há 100 dias com status "ENVIADO" no Google Ads
    E a doação "910026" com gclid foi registrada há 100 dias com status "PENDENTE" no Google Ads
    E a doação "910027" com gclid foi registrada há 10 dias com status "ENVIADO" no Google Ads
    Quando o cron do Google Ads é chamado
    Então a conversão da doação "910025" deve estar sem gclid
    E o status no Google Ads da doação "910026" deve ser "DESCARTADO" com o erro "JANELA_EXPIRADA"
    E a conversão da doação "910026" deve estar sem gclid
    E a conversão da doação "910027" ainda deve ter o gclid
    E o Google Ads não deve ter recebido nenhuma chamada
