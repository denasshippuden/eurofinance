# Lacunas confirmadas na produção

Verificação por sessão de desenvolvedor autorizada no projeto de produção `ohnthaeogcqjyaehcblp`, usando consultas REST com limite zero. Nenhum registro financeiro ou de horas foi alterado e a sessão de diagnóstico foi encerrada. Tokens e senha não foram gravados.

| Recurso | Resultado | Migração que instala |
| --- | --- | --- |
| `profiles`, `time_entries`, `employers`, `receivables`, `payments`, `payment_items`, `recurring_expenses`, `recurring_expense_instances` | Consultas responderam HTTP 200 | Já disponíveis nas colunas verificadas |
| `refunds` | HTTP 404, PGRST205 | `finance_workflow.sql` |
| `finance_confirmations` | HTTP 404, PGRST205 | `finance_confirmations.sql` |
| `work_manager_assignments`, `work_hour_payments`, `work_hour_audit` | HTTP 404, PGRST205 | `work_management.sql` |
| `platform_user_audit` | HTTP 404, PGRST205 | `platform_administration.sql` |
| `admin_list_users`, `work_management_roster` | HTTP 404, PGRST202 | Administração e gerência |

O resultado 200 comprova apenas que as tabelas e colunas consultadas estão disponíveis para a sessão usada. Não comprova a configuração de todas as políticas, triggers, constraints, funções ou o isolamento de outros usuários. Os erros de schema cache confirmam que os recursos novos não estão disponíveis na API; o catálogo administrativo deve confirmar se estão ausentes fisicamente ou se houve uma instalação parcial sem atualização do cache.

A tela publicada de Usuários exibe pendência de ativação; a Gerência exibe pendência de ativação; Notificações lista lançamentos pendentes. Não foram confirmados gastos reais para testar o banco.

O arquivo único [activate_administration.sql](../supabase/activate_administration.sql) agora inclui também o fluxo financeiro, que cria estornos, o bucket privado `refund-photos` e a função atômica de baixa de títulos. A versão anterior do pacote continha somente identidade, gerência, administração e confirmações, deixando de fora essa dependência.

A instalação remota ainda exige uma sessão administrativa do Supabase SQL Editor ou uma conexão PostgreSQL de migração. O login de ADM do EuroAP autentica a aplicação e não permite criar tabelas. Não usar a chave pública, JWT da aplicação ou chaves no navegador para tentar contornar essa restrição.

Após a execução administrativa, conferir o resultado de sucesso, a contagem de horas preservadas, atualizar as telas Usuários/Gerência/Estornos/Notificações e testar permissões com contas sintéticas. O pacote é testado localmente no PGlite com o modelo mínimo de Storage, mas a execução remota e uploads reais precisam ser verificados no Supabase.
