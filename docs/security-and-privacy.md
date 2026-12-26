# Segurança e registros técnicos do EuroAP

## Objetivo e limites

O objetivo é proteger contas, investigar incidentes e preservar um histórico técnico restrito. Não se coleta "tudo que for possível". Guardar credenciais reutilizáveis cria um novo alvo e pode facilitar a tomada de contas. Termos de privacidade não substituem finalidade, necessidade, fundamento jurídico aplicável e controles de acesso.

IP não identifica com certeza uma pessoa: conexões compartilhadas, redes móveis, VPNs e proxies afetam a atribuição. Registros devem ser tratados como indícios técnicos e preservados para investigação legítima. Não servem para perseguição, divulgação de dados ou conclusões automáticas sobre autoria. Os exports são cópias JSON dos registros disponíveis, não documentos invioláveis ou laudos periciais.

## O que esta implementação registra

Somente quando `SECURITY_AUDIT_ENABLED=true` e a infraestrutura estiver instalada:

- Horário do servidor e tipo/resultado do evento.
- UUID autenticado e grupo quando a identidade foi validada no servidor. Tentativas fracassadas ficam sem atribuição a uma conta: o email digitado não prova autoria e não é copiado para o histórico.
- IP recebido do ingresso da Vercel (`x-vercel-forwarded-for`), somente com `VERCEL=1` e valor válido. Fora dessa infraestrutura, IP fica vazio até uma integração com proxy confiável ser implementada. Não se aceita IP enviado no corpo, `x-forwarded-for` arbitrário ou geolocalização do dispositivo.
- Família do navegador e sistema operacional, a partir de categorias fixas. Não se guarda User-Agent completo, fingerprint, histórico de navegação, localização precisa ou dados de outros sites.
- Caminho fixo de uma das APIs integradas e ID gerado no servidor para correlacionar os eventos de uma requisição. Query strings e IDs de requisição enviados pelo cliente não são copiados.

**Nunca entram em security_events:** senha, hash de senha, cookie, cabeçalho Authorization, access token, refresh token, chave de API, formulário completo ou resumo financeiro. A tabela não tem campo de metadados livres para despejar requisições.

Os tokens continuam sendo usados pelo SDK do Supabase para manter a sessão do usuário. Essa necessidade operacional não significa autorização para copiá-los para auditoria. A biblioteca ainda persiste a sessão no navegador; esta entrega não migra a autenticação para cookies HttpOnly. O cookie `financeos_session` é somente uma dica para navegação; não comprova identidade na API. O email não é mais copiado para o cookie auxiliar no modo Supabase.

## Cobertura real dos eventos

- Login realizado pela nova rota do EuroAP: sucesso confirmado pelo Supabase e perfil provisionado; falha genérica sem enumeração de emails.
- API de IA: acesso negado, solicitação/conclusão/falha e limite atingido. O conteúdo enviado ao modelo não é copiado para a auditoria.
- Consulta ao histórico de segurança.
- Solicitação autenticada de logout: marcada `client_reported`, não é prova de que a revogação terminou. O resultado efetivo deve ser conferido no provedor de autenticação.

Clientes antigos ou chamadas diretas ao Supabase Auth podem não passar pela rota do EuroAP. Os logs e limites do próprio Supabase Auth continuam necessários. Também não se promete um IP para cada operação direta do banco ou uma gravação de cada página visitada. Horas, vínculos e pagamentos já têm uma auditoria própria em `work_hour_audit`; esta entrega não inventa IPs para essas operações.

Há limitação de volume de logs (30 eventos/minuto por conta verificada ou IP de origem para eventos anônimos). Isso evita usar o próprio histórico para esgotar o banco, mas significa que ele não é um registro ilimitado de todas as requisições. Falha de gravação não copia o payload para o console nem transforma credenciais em logs alternativos.

## Acesso aos registros

- Usuário autenticado: até 50 eventos recentes da própria conta, filtrados pelo UUID verificado no servidor.
- Visão da plataforma: exige papel `master` persistido **e** inclusão explícita do UUID Auth em `SECURITY_ADMIN_USER_IDS`. Um gerente ou outro master não recebe acesso global automaticamente. IDs de carteira e emails não substituem o UUID Auth.
- `security_events` e `security_rate_limits` têm RLS e nenhum grant/policy para acesso direto por anon/authenticated. A API usa credencial privilegiada somente no servidor e faz a autorização antes da consulta. O papel de serviço pode SELECT/INSERT em eventos; retenção usa função administrativa específica. Não conceder UPDATE/DELETE a usuários como atalho.
- Os administradores da infraestrutura continuam capazes de administrar o banco. Não há promessa de resistência a adulteração por um administrador comprometido. Backups e separação de acesso administrativo continuam necessários.

## Retenção e limpeza

O padrão técnico inicial é **30 dias** para eventos e **2 dias** para contadores de limite. É uma escolha operacional inicial, não uma afirmação de que esse prazo satisfaz qualquer obrigação legal. O responsável deve justificá-lo conforme a finalidade e a jurisdição e revisar todas as camadas, inclusive backups e logs dos provedores.

Consultas ocultam eventos além de 30 dias. A eliminação física depende do cron diário da Vercel em `/api/internal/security-retention` às 03:17 UTC; numa execução diária saudável, registros podem permanecer por até aproximadamente mais 24 horas até a próxima limpeza. Sem cron, segredo ou acesso ao banco funcionando, ocultar não é apagar. Monitorar execuções e alertar se a limpeza falhar. O endpoint exige `CRON_SECRET` com pelo menos 32 caracteres e não aceita uma sessão comum de usuário como autorização.

Exports salvos por um operador são cópias independentes e precisam de controle e descarte próprios. Um incidente que exija preservação especial deve ser tratado com procedimento documentado e base adequada; não manter todos os dados de todos os usuários indefinidamente por precaução.

## Instalação e configuração

1. Preservar backup e conferir o ambiente de destino. Validar `identity_permissions.sql` e as migrations anteriores aplicáveis. A instalação de `work_management.sql` permanece uma etapa separada para a gerência de horas.
2. Executar `supabase/security_audit.sql` por uma conexão administrativa autorizada em homologação. Não há execução de SQL pelo deploy da Vercel.
3. Configurar somente no servidor da Vercel: `SUPABASE_SERVICE_ROLE_KEY`, `SECURITY_ADMIN_USER_IDS` (UUIDs Auth explícitos) e `CRON_SECRET` (segredo aleatório de pelo menos 32 caracteres). Nunca prefixar essas variáveis com NEXT_PUBLIC_, colocá-las no Git ou enviá-las pelo chat.
4. Somente depois de validar a tabela, funções e ACLs, definir `SECURITY_AUDIT_ENABLED=true` e publicar. Sem isso a interface mostra auditoria não configurada e **não afirma estar salvando eventos**. Esta sessão não instalou a migration nem configurou segredos na Vercel.
5. Testar login, logout, consulta própria, tentativa de leitura alheia, operador autorizado e operador não listado. Confirmar que eventos não contêm os segredos sintéticos usados nos testes.
6. Executar e monitorar a manutenção diária; testar que usuário anônimo e autenticado sem CRON_SECRET recebem recusa. Conferir eliminação física e retenção dos backups/provedores separadamente.

## Limites e proteção de autenticação

Esta entrega usa limites por minuto: login 10 por origem, IA 8 por usuário autenticado, histórico 20 e logout 20 por usuário. Com auditoria ativada, um contador atômico no banco compartilha esses limites entre instâncias. Se a infraestrutura explicitamente ativada estiver indisponível, as rotas protegidas falham com 503 em vez de liberar a operação cara sem o contador.

Com auditoria desativada, o limite em memória é apenas uma proteção por processo e **não substitui** limitação distribuída, Firewall/WAF da Vercel, controles de bots e limites do Supabase Auth. Os limites do EuroAP não impedem chamadas diretas ao provedor de autenticação.

O login agora passa pelo servidor. Sem configuração adicional, o Supabase pode enxergar o IP de saída do servidor para seus próprios limites, compartilhado entre usuários. Para escalar, configurar IP forwarding no Supabase Auth e preencher `SUPABASE_AUTH_SECRET_KEY` com uma chave **nova** `sb_secret_...`, além de `SUPABASE_AUTH_IP_FORWARDING=true`. O código aceita apenas o IP do ingresso confiável e não usa essa opção com anon/service_role legados. Validar em homologação antes de ativar. A captura do IP no histórico próprio não depende desse encaminhamento ao provedor.

## Outras medidas entregues e pendentes

Entregues: API de IA recusa cookies de demonstração em produção; autorização de servidor usa JWT validado e papel persistido; corpos JSON limitados; mensagens de login não revelam detalhes internos; APIs sem cache; anti-iframe/clickjacking, nosniff, referência externa restrita e proibição de geolocalização/câmera/microfone pelo aplicativo. HSTS só é emitido na produção da Vercel. A CSP é uma restrição inicial de enquadramento/base/objetos/formulários; não é uma CSP completa com nonces para bloquear scripts injetados.

Pendentes de configuração/revisão operacional: MFA nas contas administrativas do GitHub, Vercel e Supabase; estratégia de MFA obrigatório para usuários privilegiados da aplicação; política de sessões e migração para cookies HttpOnly quando apropriado; WAF/bots/limites no provedor; restauração de backups; alertas e resposta a incidentes. Esta entrega não habilita essas opções nas contas externas nem promete ausência de vulnerabilidades.

Em privacidade, preencher identidade e contato do controlador, finalidade/base aplicável, destinatários/processadores, direitos/canal de atendimento e prazos justificados. O aviso técnico no login não substitui a política completa nem coleta consentimento genérico para tudo.

## Evidência e fontes

Testes locais cobrem exclusão de credenciais, origem, tamanho do corpo, limites, autorização por usuário, autorização do operador, configuração desativada e recusa de cookies demo na API de produção. Não substituem homologação do SQL, da autenticação real nem uma avaliação independente.

Verificação desta entrega: 49 testes passaram e o build de produção concluiu. Em um servidor local desse build, login retornou 200, consulta anônima ao histórico retornou 401, cookies demo na API retornaram 401 e login com origem externa retornou 403. As respostas exibiram DENY/nosniff e a API exibiu no-store/private. A inspeção dos 52 arquivos JavaScript do cliente não encontrou o valor da chave privada OpenAI configurada nem os nomes das novas variáveis de segredo do servidor. O teste não usou senhas reais e não realizou login de produção.

Uma consulta de contagem, sem baixar registros, à API anônima configurada retornou zero registros observáveis para profiles, transactions e time_entries. Isso não comprova políticas corretas: tabelas vazias podem dar o mesmo resultado. As consultas aos módulos novos não produziram contagem conclusiva. Nenhuma escrita remota foi realizada.

Referências:

- [OWASP — Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html): excluir credenciais e limitar dados/volume de logs.
- [OWASP — Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html): proteger identificadores de sessão e registrar atividade relevante.
- [Supabase — Auth audit logs](https://supabase.com/docs/guides/auth/audit-logs): cobertura do provedor; IP não está preenchido para todos os eventos.
- [Supabase — IP forwarding](https://supabase.com/docs/guides/auth/rate-limits/ip-forwarding): requisitos e chave secreta nova para encaminhamento confiável.
- [Vercel — Request headers](https://vercel.com/docs/headers/request-headers): procedência dos cabeçalhos do ingresso.
- [RGPD — texto oficial, especialmente artigos 5, 6 e 32](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/): finalidade, minimização, fundamento e segurança quando aplicável. Determinar a legislação efetivamente aplicável à operação antes de finalizar a política.
