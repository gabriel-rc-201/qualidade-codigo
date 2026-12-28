# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## O projeto

Ferramenta de linha de comando que mede a qualidade do código de cada merge request (Go e TypeScript) e
mantém **um** comentário no GitLab, atualizado a cada push. Nada bloqueia o merge, e a máquina de quem
desenvolve chega aos mesmos números da pipeline. O código mora no GitHub; quem usa são projetos no GitLab,
que incluem `templates/quality.yml`. O `README.md` é a documentação de uso: limites padrão, formato do
`quality/config.json` e como cada métrica é contada.

**Este repositório é público.** Nada de um projeto medido (código, caminhos, limites ajustados, ponto de
partida, relatórios), nomes de empresas ou projetos de trabalho, tokens ou e-mail pessoal entra aqui.
Exemplos e testes usam só dados inventados.

Mensagens, comentários, testes e commits (`feat:`, `fix:`) são em português.

## Comandos

```bash
npm ci
npm run typecheck
npm test
node --test test/rules.test.ts                                              # um arquivo
node --test --test-name-pattern="template clona" test/template.test.ts      # um teste
(cd gometer && go vet ./... && go test ./...)
(cd gometer && go test -run TestReferencia ./...)                           # um teste de Go
node src/cli.ts <ci|all|changed|baseline> --root ../projeto-medido
```

A CLI precisa de um `quality/config.json` no projeto medido; este repositório não tem um. Os testes em
`test/` que medem Go também exigem o `go` instalado.

Não há build: o Node 24+ executa o TypeScript direto. Por isso os imports levam a extensão `.ts`, tipos vêm
com `import type`, e sintaxe que gera código (`enum`, `namespace`, parâmetro-propriedade) não é permitida.
`typescript` é dependência de execução (é o parser de TS), porque a pipeline instala com `--omit=dev`.

## Arquitetura

`src/run.ts` é o fluxo inteiro:

1. `config.ts` lê o `quality/config.json`; cada **área** tem linguagem, pasta, globs e comando de teste.
2. Roda os testes de cada área e lê a cobertura (`coverage.ts`: `coverprofile` de Go ou JSON do Istanbul).
3. Mede os arquivos (`measure/ts.ts` no próprio processo; `measure/go.ts` chama `go run .` em `gometer/`,
   com JSON por stdin e stdout) e procura clones nos tokens (`duplication.ts`).
4. `baseline` grava o ponto de partida e para aqui. Os outros comandos comparam com a base do git
   (`git.ts`), montam o relatório (`report.ts`) e, no `ci`, publicam o comentário (`gitlab.ts`).

`reports/quality.md` e `.json` são gravados no projeto medido.

### O que depende de vários arquivos

- **Dois medidores, um contrato.** `gometer` e `measure/ts.ts` devolvem o mesmo `FileMetrics`
  (`src/types.ts`, espelhado nas structs de `gometer/measure.go`). Mudança numa regra de contagem vale para
  as duas linguagens, com as diferenças documentadas no README; `test/measure-go.test.ts` compara as duas.
- **"Novo ou piorado"** só vale para o que o MR tocou. Uma violação é identificada por regra, arquivo e
  **nome da função** (`baseline.ts`), e um clone pelos hashes das janelas de tokens. Mudar como funções são
  nomeadas ou como tokens são lidos invalida o ponto de partida já versionado nos projetos.
- **Regra de função nova** passa por `types.ts` (`RuleId`), os padrões em `config.ts`, `METRICS` em
  `rules.ts`, `LABELS` em `report.ts`, os dois medidores e a tabela do README.
- **Local igual à pipeline.** Na pipeline a base é `CI_MERGE_REQUEST_DIFF_BASE_SHA`; na máquina, o
  `merge-base`, incluindo o que não foi commitado. As opções do `git diff` são fixas para a configuração de
  quem roda não mudar o resultado.

## Regras de comportamento

- Saída 0 mesmo com violações; 2 só quando a própria ferramenta falha. Falha esperada (configuração, git,
  medidor, API) é `ToolError`, que imprime a mensagem sem a pilha.
- O código do projeto medido nunca recebe `QUALITY_GITLAB_TOKEN`: `run.ts` o remove do ambiente, e o
  template faz o mesmo no `npm ci` (há teste para isso).
- O comentário é reconhecido pelo `MARKER` no início do corpo; alterá-lo duplica o comentário nos MRs abertos.

## Versões

Os projetos usam o template e a ferramenta por tag (`v1`). No GitHub, as tags `v*` são protegidas e não
podem ser movidas nem apagadas: um commit na `main` não chega a quem usa a `v1`. O `test/template.test.ts`
exige que `QUALITY_VERSION` no template seja `v<maior versão do package.json>`, então publicar uma versão
menor (`v1.1`) pede ajustar o template e esse teste.

As versões de Go e Node aparecem em `templates/quality.yml`, `.github/workflows/test.yml`,
`gometer/go.mod` e `package.json`.
