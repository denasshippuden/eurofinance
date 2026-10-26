# Patrões, recebimentos e estornos

## Publicação

1. No banco do projeto Supabase, aplicar `supabase/finance_workflow.sql`, depois dos scripts existentes `receivables.sql` e `employers_payments.sql`. O script é transacional, pode ser reaplicado e não altera os valores ou vencimentos existentes.
2. Validar a função `record_receivable_payment` e as policies com uma conta de teste do grupo. Verificar pagamento parcial, quitação, duas abas tentando baixar o mesmo saldo e recusa de acesso entre grupos. A função executa como o usuário autenticado e respeita RLS.
3. Publicar a aplicação com as variáveis Supabase já utilizadas pelo projeto. Não publicar o novo fluxo de recebimentos antes da atualização do banco.
4. No navegador que contém os estornos antigos, abrir **Estornos → Importar registros locais**. A importação mantém os IDs, consulta o banco antes de cada tentativa e preserva a cópia original no navegador. Valores desconhecidos continuam sem valor até serem conferidos.
5. Conferir manualmente os vencimentos antigos. A atualização não presume novos prazos nem reclassifica débitos existentes.

## Regras

- Título: valor original, total recebido e saldo restante. “Parcial” significa que houve recebimento e ainda existe saldo; “Vencido” é um alerta de prazo, independente do pagamento parcial.
- Um recebimento pertence a um único patrão e moeda. A baixa segue os vencimentos mais antigos e não aceita valor acima do saldo selecionado.
- No Supabase, pagamento, alocações e atualização dos títulos são uma única transação, com bloqueio dos títulos e conferência do saldo e valor original. Na versão local, a gravação usa um único documento de armazenamento e Web Locks entre abas compatíveis.
- O extrato usa alocações dos pagamentos. Recebimentos legados são somados apenas na parte que não tem alocação. Legados sem data aparecem em “Sem data” e entram no total geral, sem data inventada para filtros mensais.
- Valores de moedas diferentes aparecem separados. Valores de horas trabalhadas continuam na moeda principal configurada, explicitada no painel do patrão.
- Novo trabalho por diária mantém previsão no próprio dia. Mensal/personalizado com dia combinado usa a próxima ocorrência desse dia; sem prazo combinado (inclusive semanal/quinzenal sem calendário definido), a previsão fica vazia. Datas antigas não são alteradas.
- Estornos têm valor, moeda, previsão, data de recebimento e histórico de status. Arquivar preserva o registro e permite restaurá-lo no filtro **Arquivados**.
- Fotos ficam no bucket privado `refund-photos`, organizadas por grupo, e são exibidas por URLs temporárias. Atualizar a página renova essas URLs. Os arquivos locais só são enviados pelo usuário ao salvar/importar.

## Validação local

```powershell
pnpm test
pnpm run typecheck
$env:FINANCE_BUILD_DIR='.next-review'
pnpm run build
```

Os testes não usam dados financeiros reais. A validação SQL no banco e o teste de armazenamento remoto dependem da migração e de acesso ao Supabase; não são substituídos pelos testes locais de regras e de chamadas RPC.
