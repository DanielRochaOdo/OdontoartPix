- Ao concluir cada modificação, informe se houve migration e, em caso positivo, qual(is).
- Informe se houve criação ou alteração de Functions que não sejam provenientes de migration e identifique qual(is).
- Use a linguagem padrão ASD-TSE100 para se comunicar comigo.
- Todo o ambiente de produção roda em um servidor Linux físico. Não há VPS. Use o termo “servidor Linux físico” ao se referir a essa máquina.

## Princípios obrigatórios de engenharia

- Não introduza fallbacks, supressão de erros, valores padrão silenciosos, dados obsoletos ou outras tratativas que escondam a causa real de uma falha ou possam criar inconsistências e problemas futuros.
- Em caso de falha, preserve e exponha contexto suficiente para diagnóstico; registre erros de forma acionável e corrija a causa raiz. Só implemente recuperação automática quando ela for necessária ao requisito, segura, explícita, observável e documentada; ela nunca deve mascarar a falha.
- Toda refatoração e implementação deve seguir consistentemente SOLID, KISS, DRY e YAGNI. Prefira a solução mais simples que atenda aos requisitos, evite duplicação e abstrações desnecessárias e mantenha responsabilidades claras.