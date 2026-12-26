# Notificações e confirmação de lançamentos

## Comportamento

O assistente flutuante do Stark não é mais renderizado nas páginas privadas. As páginas de missões, recompensas e Casa do Stark continuam acessíveis pelo menu; a remoção não apaga seus dados.

O sino no cabeçalho, no computador e no celular, leva a `/notifications` e mostra a quantidade de lançamentos pendentes da própria carteira. A página tem Pendentes, Confirmadas e Recusadas. Abrir a página não confirma nada.

Gastos, compras, entradas e contas fixas geradas começam pendentes. Somente o dono da carteira pode confirmar ou recusar, mesmo quando o registro foi cadastrado por um master ou gerente. O papel de gerente não dá permissão para confirmar em nome de outra pessoa. A identidade usada no banco vem de `auth.uid()` e do perfil provisionado; o cliente não escolhe o aprovador.

Saldo atual, entradas, gastos, resultado, sugestão de reserva, saldos por moeda, categorias, carteiras e últimas transações da dashboard usam somente registros confirmados da revisão atual. Os dados enviados ao assistente financeiro e a contagem financeira das missões usam a mesma restrição. Um membro visualiza a própria carteira; o master pode consultar as carteiras do grupo que já são acessíveis pelas políticas do banco.

Editar um lançamento gera uma nova revisão e invalida sua confirmação anterior. Uma decisão com revisão antiga é recusada. Repetir a mesma decisão da mesma revisão é idempotente. Trocar a decisão exige clicar em **Revisar novamente**, que devolve o registro a pendente e o retira dos totais até nova confirmação. O histórico anterior é preservado.

## Registros existentes

Os lançamentos antigos são preservados e ficam pendentes: não se inventa uma confirmação histórica. Após a publicação, os totais podem ficar menores ou zerados até os usuários revisarem as notificações. Isso não apaga transações ou pagamentos. Esta alteração deve ser comunicada aos usuários antes da operação com dados reais.

## Recebimentos provenientes de outros módulos

- **A receber:** cada alocação real de um pagamento gera uma entrada pendente para a carteira do título. Em pagamentos parciais ou que abrangem mais de um destinatário, não se atribui o valor total do pagamento a cada pessoa. A chave de origem inclui o pagamento e o título, evitando duplicação na sincronização.
- **Horas:** cada pagamento externo de horas gera uma entrada pendente para o trabalhador identificado pelo UUID do perfil. O valor e a moeda vêm do registro real do pagamento.
- Não se executa transferência bancária. Confirmar reconhece o lançamento na carteira; recusar não desfaz um recebimento ou um pagamento registrado na origem.
- Recebimentos vinculados não são editados ou excluídos pela lista de transações. As fontes pagas preservam seus valores. Correções na origem exigem procedimento auditado, sem apagar a trilha ou recriar o mesmo recebimento como se fosse novo.
- O backfill usa somente pagamentos e alocações efetivamente existentes. Títulos antigos marcados como recebidos, mas sem histórico de pagamento, não geram entradas com valores inventados. Destinatários sem perfil provisionado precisam ser corrigidos administrativamente por ID, sem deduzir identidade pelo nome.
- Estornos não são importados automaticamente: o módulo atual não possui um ID canônico da carteira destinatária separado do nome livre do responsável. Para refletir um reembolso, cadastrá-lo como entrada na carteira correta e confirmá-lo, evitando duplicar a mesma ocorrência. Não adivinhar destinatário por nome.

Antes de confirmar um recebimento importado, conferir se ele já foi lançado manualmente como entrada. A chave de origem elimina repetições da mesma integração; ela não identifica lançamentos manuais sem vínculo que representem o mesmo fato.

## Instalação na nuvem

1. Validar `identity_permissions.sql` e os módulos financeiros instalados. Conferir backup, políticas e uma homologação antes de produção. IDs de carteira duplicados dentro do grupo impedem a instalação; investigar, sem alterar donos automaticamente.
2. Executar `supabase/finance_confirmations.sql` em sessão administrativa autorizada. Ela cria a revisão de transações, o histórico de decisões, as RPCs de confirmar/reabrir, as proteções da origem e os triggers para módulos presentes. Não realiza confirmações automáticas nem pagamentos.
3. Para importar pagamentos de horas, instalar `work_management.sql` antes. Caso esse módulo seja instalado posteriormente, reaplicar a migration de confirmações para instalar seu trigger e sincronizar os pagamentos existentes. O vínculo único evita repetir entradas que já foram sincronizadas.
4. Publicar o frontend compatível. Clientes antigos não exibem pedidos de confirmação, mas edições que fizerem também invalidam a revisão confirmada. Solicitar atualização da aplicação.
5. Testar com duas contas do mesmo grupo e uma de outro grupo: criação, leitura, aprovação alheia negada, alteração de valores após aprovação, versão antiga recusada, repetição idempotente, recusa e reabertura.
6. Testar pagamentos parciais com mais de um título, pagamento de horas, backfill reaplicado e limites de acesso diretos à tabela de decisões. Conferir o responsável por UUID, o total realmente alocado e o resultado da dashboard em cada etapa.

Sem a migration, o frontend não presume que registros da nuvem foram aprovados. Eles aparecem pendentes e tentar confirmar informa que o módulo precisa ser ativado no banco. Não há fallback de confirmação da nuvem para localStorage.

Esta sessão não aplicou SQL no Supabase nem testou RLS/triggers no PostgreSQL real. A instalação precisa ser concluída por uma conexão administrativa autorizada. O deploy da Vercel não executa migrations SQL.

## Persistência e atualização

Na nuvem, decisões são append-only por `(transaction_id, confirmation_revision)`. A operação bloqueia o registro, verifica a carteira/grupo/revisão e grava o snapshot decidido. Novas revisões mantêm decisões anteriores para auditoria. As permissões de leitura seguem a carteira, o grupo, o papel e o acesso ao registro atual.

Na demonstração local, a decisão e o histórico são gravados juntos no snapshot financeiro. Pagamentos de outros módulos permanecem nos respectivos ledgers; a importação pendente pode ser repetida após falha, sem duplicação. Falha de leitura não substitui os dados por demonstrações. A restauração demo foi bloqueada no repositório de nuvem para não apagar transações reais ou criar pedidos artificiais.

Os dados são atualizados ao retornar à janela, por mudanças locais, por eventos de recebimento e a cada minuto quando a aplicação está visível. O botão Atualizar permite consultar imediatamente. Não há push externo, envio de email ou notificação do sistema operacional nesta entrega.

## Verificação

A suíte local verifica o bloqueio de totais antes da aprovação, dono da carteira, revisões, idempotência, recusa/reabertura, conservação de registros antigos, falha de persistência, recebimentos parciais por destinatário, deduplicação, contas fixas, RPCs e proteção da restauração demo na nuvem. As verificações estáticas do SQL não substituem a homologação real descrita acima.
