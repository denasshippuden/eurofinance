# EuroAP — revisão do sistema

A Gerência foi ampliada para gerir horas designadas e registrar pagamentos feitos por fora. Consulte `docs/work-management.md` para as regras de IDs, permissões e instalação de `supabase/work_management.sql`. O resumo abaixo descreve a entrega anterior.

## Entrega desta revisão

- Gerência em `/management`, disponível para o papel master existente, com resultado mensal por moeda, carteiras e histórico recente de alterações de transações. A visão usa somente os dados carregados do grupo atual; não cria um novo papel nem amplia permissões no banco.
- Navegação com identificação EuroAP, item Visão geral e barra lateral com rolagem em telas de pouca altura.
- Falhas de carregamento mostram recuperação em vez de uma espera infinita. Falhas de login e restauração de sessão também encerram a espera.
- Repositório exige usuário autenticado. Configuração Supabase sem cliente válido gera erro explícito, sem gravar silenciosamente no navegador.
- Proteção de erro nas páginas privadas com opção de recuperação.

## Validação necessária antes da operação com pagamentos

Verificações locais desta revisão: 22 testes passaram e `npm run build` concluiu com sucesso, incluindo checagem de tipos e geração da rota `/management`. A tentativa de checagem HTTP local não conseguiu estabelecer conexão com o servidor iniciado pela ferramenta; a navegação visual e os fluxos autenticados permanecem sem validação nesta revisão.

Os testes locais e o build não comprovam a configuração do banco remoto. Validar com duas contas de grupos diferentes: login, renovação de sessão, isolamento dos dados, inclusão/edição/exclusão, contas fixas, horas, recebimento parcial e estornos. Confirmar no ambiente de destino quais migrations já foram aplicadas; as instruções de homologação existentes continuam aplicáveis. Esta revisão não executa migrations ou alterações no ambiente remoto.

O modo local continua sendo demonstração. Para equipe e pagamentos, autenticação e dados devem usar Supabase com perfis provisionados e políticas de acesso verificadas.

## Próxima etapa: parceiro de pagamentos

Definir país de operação, moeda de cobrança, entidade recebedora e parceiro. Depois implementar criação de cobrança no servidor, confirmação por webhook autenticado, idempotência, conciliação, cancelamento e estorno. Validar duplicação e reenvio de eventos em sandbox antes da ativação real. Nunca marcar pagamento como confirmado apenas pelo retorno do navegador.

A indicação de integração pendente na Gerência é informativa; não representa uma verificação de credenciais ou disponibilidade do parceiro. Nenhuma cobrança é processada nesta entrega.
