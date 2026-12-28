# qualidade-codigo

Mede a qualidade do código de cada merge request (Go e TypeScript) e publica **um** comentário no GitLab,
atualizado a cada push. Nada bloqueia o merge. O mesmo relatório sai na máquina, com os mesmos números.

Precisa de Node 24 e, para medir Go, do Go 1.24.

## O que é medido

| Regra | Limite padrão | Nível |
|---|---|---|
| `cognitive` — complexidade cognitiva por função | 15 | erro |
| `cyclomatic` — complexidade ciclomática por função | 20 (aviso acima de 10) | erro |
| `function-lines` — linhas de código por função | 80 | erro |
| `nesting` — aninhamento de blocos | 4 | erro |
| `params` — parâmetros por função | 4 | aviso |
| `file-lines` — linhas de código por arquivo | 500 | aviso |
| duplicação (ao menos 10 linhas e 70 tokens) | nenhum clone novo; total até o ponto de partida + 0,1 | erro |
| cobertura das linhas alteradas | 80% | erro |
| cobertura de cada área | ponto de partida − 0,5 p.p. | erro |

Só entra como **novo ou piorado** o que o merge request tocou. O resto aparece contado como legado.

## Configuração do projeto medido

`quality/config.json` (exemplo de um projeto inventado, uma livraria):

```json
{
  "base": "origin/main",
  "areas": [
    {
      "name": "api",
      "language": "go",
      "dir": "api",
      "include": ["**/*.go"],
      "exclude": ["**/*_test.go"],
      "test": { "command": "go test ./... -coverprofile=coverage.out", "report": "coverage.out" }
    },
    {
      "name": "loja",
      "language": "ts",
      "dir": "loja",
      "include": ["src/**/*.{ts,tsx}"],
      "exclude": ["**/*.test.ts", "**/*.d.ts"],
      "test": { "setup": "npm ci", "command": "npx vitest run --coverage", "report": "coverage/coverage-final.json" }
    }
  ],
  "coverageExclude": ["loja/**/*.tsx"],
  "rules": { "params": { "max": 5 } }
}
```

- `include` e `exclude` são relativos à pasta da área; `coverageExclude`, à raiz do projeto. O que está em
  `coverageExclude` continua valendo para as outras regras.
- `test.setup` só roda na pipeline. O relatório é o `coverprofile` do Go ou o `coverage-final.json`
  (Istanbul) do TypeScript.
- `rules`, `duplication` (`minLines`, `minTokens`, `tolerance`, `level`) e `coverage` (`changedMin`,
  `tolerance`, `level`) são opcionais; `level` é `error` ou `warning`.

## Comandos

```bash
git clone --branch v1 https://github.com/gabriel-rc-201/qualidade-codigo.git ../qualidade-codigo
(cd ../qualidade-codigo && npm ci --omit=dev)
node ../qualidade-codigo/src/cli.ts changed     # o relatório do merge request
node ../qualidade-codigo/src/cli.ts all         # o mesmo, mais todas as violações do projeto
node ../qualidade-codigo/src/cli.ts baseline    # grava quality/baseline.json (rode na branch principal)
```

`ci` é o comando da pipeline: faz o `changed`, roda `test.setup` e publica o comentário. Os relatórios ficam
em `reports/quality.md` e `reports/quality.json`. A saída é 0 mesmo com violações; 2 quando a própria
ferramenta falha.

O **ponto de partida** (`quality/baseline.json`) guarda o que já estourava algum limite, a duplicação e a
cobertura. Ele é versionado no projeto, e o comentário avisa quando um merge request o altera.

## Ignorar uma função

```ts
// quality-ignore cognitive: tabela de decisão, mais clara inteira
export function classificar(livro: Livro): Estante {
```

O motivo é obrigatório. Vale para `cognitive`, `cyclomatic`, `function-lines`, `nesting` e `params`.

## No GitLab

```yaml
include:
  - remote: https://raw.githubusercontent.com/gabriel-rc-201/qualidade-codigo/v1/templates/quality.yml
```

Para o comentário, crie um token pessoal *fine-grained* limitado ao projeto, só com a permissão de ler e
comentar em notas de merge request (se faltar permissão, o log do job mostra a resposta do GitLab), e
cadastre-o em *Settings → CI/CD → Variables* como `QUALITY_GITLAB_TOKEN`, mascarada.

Se a variável não for protegida, qualquer código rodando numa pipeline do projeto consegue lê-la. A
ferramenta não a repassa aos testes nem à instalação de dependências, mas isso não impede um código mal
intencionado no mesmo job. Fixe a versão: além da tag, o projeto pode definir `QUALITY_TOOL_SHA` com o
commit esperado e usar `integrity` no `include`.

## Como as métricas são contadas

- **Função.** Go: cada função ou método declarado; função anônima conta dentro dela. TypeScript: cada função
  com corpo, inclusive as anônimas; o corpo de uma função interna não soma na complexidade da externa, mas
  suas linhas contam no tamanho dela.
- **Ciclomática:** 1 + `if`, laço, `case` (menos `default`), `catch`, ternário, `&&`, `||`, `??`.
- **Cognitiva:** regras da SonarSource; em Go, via [gocognit](https://github.com/uudashr/gocognit).
- **Linhas:** linhas com algum código (brancos e comentários não contam).
- **Parâmetros:** em Go, `context.Context` não conta e funções `New...` não têm limite.
- **Duplicação:** tokens idênticos, sem comentários, `;` e imports.
- **Cobertura:** por linha, nas duas linguagens (o total de Go difere do `go tool cover`, que conta comandos).

## Desenvolvimento

```bash
npm ci && npm run typecheck && npm test
cd gometer && go vet ./... && go test ./...
```
