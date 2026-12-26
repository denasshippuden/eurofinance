# Gerência de horas e pagamentos externos

Atualização: a integração com a dashboard agora usa pedidos de confirmação descritos em `docs/transaction-confirmations.md`. Instalar `finance_confirmations.sql` depois deste módulo para que cada pagamento de horas gere uma entrada pendente para o trabalhador, vinculada por ID, sem duplicação e sem aprovação automática.

A administração atual está descrita em [platform-administration.md](platform-administration.md). Instalar `activate_administration.sql` para ativar os três cargos e os logs em uma transação. As regras abaixo referem-se ao módulo de horas original; o ADM agora administra usuários de todos os grupos pela tela Usuários.

## Regras de acesso

- `master`: define cargos e vínculos dentro do próprio grupo e acompanha as horas da equipe.
- `manager`: visualiza apenas as pessoas explicitamente designadas. Cada vínculo tem permissões independentes para ajustar horas e registrar pagamentos. Nenhuma delas é concedida por padrão.
- `member`: mantém acesso às próprias horas e pode consultar os pagamentos registrados para elas.
- A Gerência não serve para pagar ou ajustar as próprias horas. Use Horas trabalhadas para o ponto pessoal.
- Os vínculos usam `profiles.id`, o UUID autenticado do Supabase. O `app_user_id` continua identificando a carteira; um índice único impede que duas contas usem o mesmo ID. Nome e email não determinam vínculo.
- O banco confere o papel persistido, os dois usuários, o grupo e as permissões em cada operação. Esconder botões não substitui autorização. A remoção de vínculo revoga o acesso futuro imediatamente no servidor; o usuário deve atualizar a tela para descartar dados já carregados.

## Ajustes

O gerente pode corrigir entrada, saída, intervalo e remuneração por hora ou diária, informando motivo. Data, dono, grupo e ID do registro não mudam. Antes e depois ficam no histórico com o ator autenticado. O ajuste verifica a versão (`updated_at`) para impedir que uma tela antiga sobrescreva uma edição mais recente.

Os horários são interpretados em Europe/Brussels. Jornadas são do mesmo dia; horários noturnos que cruzam meia-noite não são suportados nesta versão. Intervalo deve ser menor que a duração da jornada. Remuneração aceita duas casas decimais. Um valor global da calculadora do usuário não é usado para quitar horas: a tarifa precisa estar gravada na jornada.

## Pagamentos

O fluxo registra pagamentos **já realizados por fora**, conforme confirmado pelo usuário. Não chama banco ou provedor de pagamentos nem agenda transferência. Com o módulo de confirmações instalado, cria uma entrada pendente para o trabalhador; ela só entra nos totais após reconhecimento pelo destinatário. Não baixa automaticamente títulos em A receber. Títulos já criados nessa outra área devem ser conciliados separadamente para evitar contabilizar o mesmo recebimento duas vezes.

Nesta versão o registro quita **uma jornada inteira**. O total é calculado novamente no servidor e comparado com a versão e o valor conferidos na tela. A moeda é confirmada explicitamente, sem presumir que a moeda atual do perfil é a moeda combinada. Data, forma e referência são obrigatórias; a data não pode estar no futuro. Cada jornada admite um pagamento e cada solicitação possui chave de idempotência. Repetir a mesma solicitação não duplica o registro.

Pagamento e auditoria são gravados na mesma transação. As horas pagas não podem ser alteradas nem excluídas, inclusive pelo dono. Não há edição, exclusão, pagamento parcial ou reversão pela interface nesta versão. Qualquer correção após registro exige procedimento administrativo auditado; não liberar UPDATE/DELETE direto no ledger como atalho.

## Instalação no Supabase

1. Conferir backup, versão e políticas do ambiente de destino. Validar primeiro em homologação. Não há execução automática de SQL pelo deploy da Vercel.
2. Confirmar que `schema.sql` e `time_entries.sql` já estão instalados. Instalar e validar `identity_permissions.sql` conforme `docs/identity-permissions.md` antes deste módulo. Não executar novamente o schema inicial sobre uma instalação endurecida: ele contém o fluxo antigo de provisionamento e políticas.
3. Executar `work_management.sql` por uma sessão administrativa autorizada. A transação rejeita perfis com autorização editável pelo cliente e provisionamento antigo. IDs de carteira duplicados também impedem a instalação; investigar e corrigir os vínculos originais antes de repetir. Não inventar novos donos para registros antigos.
4. Confirmar RLS e ACLs de `work_manager_assignments`, `work_hour_payments`, `work_hour_audit` e `time_entries`. Somente RPCs autorizadas alteram cargos, vínculos e pagamentos. As funções elevadas devem permanecer de propriedade de um papel administrativo confiável; não conceder associação desse papel a clientes.
5. Publicar o frontend compatível. Como master, abrir Gerência, promover um membro a gerente, selecionar gerente e usuário designado e conceder as ações desejadas. O gerente deve entrar novamente ou renovar a sessão para atualizar o menu. Não é necessário alterar metadados pessoais para vincular pessoas.
6. Para contas novas, o provisionamento administrativo aceita `role: "manager"` em `app_metadata.financeos`. A edição do perfil na interface continua limitada às três preferências, sem alteração de cargo pelo próprio usuário.

Aplicação: `identity_permissions.sql` → `work_management.sql`. Se for preciso reaplicar o endurecimento depois, revalidar as RPCs e a concessão administrativa de cargos. A migration atualizada inclui as três novas tabelas no inventário de permissões.

## Homologação obrigatória no banco real

Usar fixtures sintéticas: master e gerente no grupo A, dois trabalhadores no grupo A (apenas um vinculado), e trabalhador/gerente no grupo B. Validar como anônimo e com JWTs reais de cada conta:

1. Master atribui cargo e vínculo somente no próprio grupo. Membro e gerente não conseguem promover a si mesmos nem definir vínculos. Cargo master não pode ser atribuído por esta RPC.
2. Gerente lê horas apenas do usuário designado. Consultas diretas e RPCs não expõem usuário não vinculado ou outro grupo. `can_adjust=false` e `can_pay=false` negam as respectivas operações mesmo com requisição manual.
3. Ajuste autorizado preserva dono/grupo/ID, exige motivo, salva antes/depois e aparece no ponto do trabalhador após atualizar. Um ajuste com versão antiga falha. Worker com tela antiga também não sobrescreve o ajuste.
4. Registrar pagamento com tarifa ausente, jornada aberta, valor divergente, data futura ou referência vazia falha. Registro válido grava valor, moeda confirmada, responsável e snapshot sem executar transferência.
5. Repetir a mesma chave e os mesmos dados não duplica. Outra chave para as mesmas horas falha. Repetir a chave com dados divergentes falha. Simular concorrência de dois gerentes e conferir um único pagamento.
6. Depois do pagamento, UPDATE e DELETE diretos e por RPC são negados para o dono e gerentes. DML direto em pagamentos, auditoria e vínculos é negado. Leituras do próprio trabalhador continuam permitidas.
7. Revogar vínculo e remover cargo; repetir leitura/ajuste/pagamento com o token anterior para confirmar a revogação no servidor. Remover cargo elimina os vínculos em que a pessoa atuava como gerente e mantém registros históricos.
8. Conferir login, preferências e os módulos financeiros existentes. Capturar resultados sem tokens, senhas ou dados reais. Um erro de instalação reverte a transação inteira.

Os testes locais exercitam as regras na demonstração e o contrato das chamadas RPC, além de inspeções estáticas do SQL. Não substituem estes testes de RLS, triggers e concorrência no PostgreSQL real. A instalação e os testes remotos não foram executados nesta revisão: não há uma conexão administrativa de PostgreSQL disponível na sessão.

## Demonstração local

O master de demonstração pode vincular `gerente@financeos.local` a um membro do grupo A. Depois entrar como esse gerente no mesmo navegador, com a senha de demonstração. O novo ledger importa os registros antigos do mesmo grupo sem apagá-los, preserva a autoria e impede reimportação de jornadas já excluídas. A conta de demonstração não é adicionada ao diretório financeiro quando a aplicação usa a nuvem.

Os dados ficam em `euroap:work-management:<groupId>`. As gravações locais incluem o ledger e a auditoria em uma única escrita. O modo local não oferece autenticação ou isolamento contra manipulação do próprio navegador e não deve ser usado para folha real.
