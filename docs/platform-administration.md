# User, ADM e Gestor

Os valores persistidos são `member` (User), `master` (ADM) e `manager` (Gestor). Não são criadas identidades novas nem substituídos IDs existentes. A conta que já era master passa a aparecer como ADM.

- User usa suas próprias horas e carteira. Não acessa Usuários nem a equipe.
- Gestor mantém seu uso pessoal e acessa a Gerência somente para UUIDs vinculados pelo ADM, no mesmo grupo. Visualizar, ajustar e registrar pagamentos externos são permissões separadas. Não acessa o diretório administrativo nem altera cargos ou vínculos.
- ADM administra contas provisionadas de todos os grupos em `/users`, atribui os três cargos e configura vínculos. A Gerência consulta horas de todos os grupos; a área financeira existente continua organizada pelo grupo da sessão.

O vínculo usa `profiles.id` (UUID autenticado), não nome, email ou `app_user_id` (ID da carteira). As telas mostram ambos os IDs para evitar confusão. O ADM não altera o próprio cargo. Revogar um vínculo ou remover o cargo de Gestor retira imediatamente a autorização no banco, inclusive para tokens antigos; atualizar a página descarta as informações já carregadas. Promover alguém a ADM também remove vínculos em que era colaborador. Troca de grupo, exclusão de usuários e alteração de IDs não são oferecidas por esta tela.

As RPCs consultam o cargo atual em `profiles`; a alteração de cargo exige motivo e grava antes/depois. Vínculos também geram log. Ajustes de horas exigem motivo, controle de versão e preservam autoria. Pagamentos são registros de transferências feitas por fora: não movimentam dinheiro. Geram pedido de confirmação para o destinatário, sem aprovação automática. Horas pagas não podem ser editadas. Os logs não podem ser alterados ou excluídos por clientes, inclusive ADM.

As restrições de carteira, jornadas e títulos são verificadas no PostgreSQL, mesmo em consultas diretas. O cadastro legado de patrões e o ledger de pagamentos por títulos continuam com a estrutura compartilhada do grupo; a migração de sua propriedade individual exige mapear os dados antigos e não está incluída. Não preencher donos por suposição nem aplicar `user_isolation_proposed.sql`.

## Ativação

`npm run db:administration` gera [activate_administration.sql](../supabase/activate_administration.sql) com as regras de identidade, fluxo financeiro (estornos, bucket privado de comprovantes e baixa de títulos), gerência, administração e confirmações em uma transação. Não executa a migração remota. O script verifica no final que IDs, donos e horários preexistentes não mudaram e reverte tudo se houver divergência. Não executar `schema.sql` para ativar um banco existente.

Antes da execução, confirmar o projeto correto no Supabase, ter um backup e revisar as permissões e dependências. `identity_permissions.sql` possui verificações que interrompem a instalação se o ambiente tiver privilégios inseguros ou triggers inesperados. Não remover essas verificações para fazer passar. A migração não promove usuários automaticamente; mantém o ADM existente. A criação e o provisionamento inicial de contas continuam sendo administrativos pelo Auth, com `app_metadata.financeos` validado.

Depois, verificar `/users`, `/management`, `/work-hours` e confirmar com contas de teste que um Gestor não vinculado não vê horas, não se promove e perde acesso depois de revogação. Não promover contas reais apenas para testar.

## Validação local

`npm test` executa os testes de aplicação e um PostgreSQL embarcado PGlite com dados sintéticos. O teste de banco instala as migrations, testa RLS como `authenticated` e `anon`, enumeração por IDs, escopo entre grupos, promoção indevida, revogação com o mesmo subject, auditoria e preservação de jornadas. Não substitui a validação do projeto Supabase de produção e não testa a concorrência entre conexões independentes.
