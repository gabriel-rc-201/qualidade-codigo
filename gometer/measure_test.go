package main

import (
	"slices"
	"strings"
	"testing"
)

func measure(t *testing.T, src string) FileMetrics {
	t.Helper()
	file, err := measureFile("pkg/a.go", []byte("package a\n"+src))
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func TestReferencia(t *testing.T) {
	file := measure(t, `
func Classify(ctx context.Context, values []int, limit int) int {
	total := 0
	for _, v := range values {
		if v > limit && v%2 == 0 {
			total += v
		} else if v < 0 {
			total--
		} else {
			total++
		}
	}
	return total
}
`)
	got := file.Functions[0]
	want := []int{5, 6, 2, 2, 13, 3, 15}
	have := []int{got.Cyclomatic, got.Cognitive, got.Nesting, got.Params, got.Lines, got.Line, got.EndLine}
	if got.Name != "Classify" || got.ParamsExempt || !slices.Equal(have, want) {
		t.Errorf("%s: cyc, cog, nesting, params, lines, line, endLine = %v, esperado %v", got.Name, have, want)
	}
}

func TestConstrutorEReceptor(t *testing.T) {
	file := measure(t, `
func NewX(a, b, c int, d, e string) {}
func Newsletter(a int) {}
func (l *List[T]) Push(v T) {}
func (l List[K, V]) Len() int { return 0 }
`)
	var names []string
	for _, f := range file.Functions {
		names = append(names, f.Name)
	}
	if !slices.Equal(names, []string{"NewX", "Newsletter", "(*List).Push", "(List).Len"}) {
		t.Errorf("nomes = %v", names)
	}
	first := file.Functions[0]
	if first.Params != 5 || !first.ParamsExempt || file.Functions[1].ParamsExempt {
		t.Errorf("NewX = %+v, Newsletter = %+v", first, file.Functions[1])
	}
}

func TestSwitchEFuncaoAnonima(t *testing.T) {
	file := measure(t, `
func F(ch chan int, a int) {
	switch a {
	case 1:
	case 2, 3:
	default:
	}
	select {
	case <-ch:
	default:
	}
	g := func() {
		if a > 0 {
		}
	}
	g()
}
`)
	if len(file.Functions) != 1 {
		t.Fatalf("funções = %d", len(file.Functions))
	}
	got := file.Functions[0]
	// ciclomática: 1 + case 1 + case 2,3 + case do select + if; aninhamento: o if dentro da anônima.
	if got.Cyclomatic != 5 || got.Nesting != 1 {
		t.Errorf("cyc=%d nesting=%d", got.Cyclomatic, got.Nesting)
	}
}

func TestQualityIgnore(t *testing.T) {
	file := measure(t, `
// F faz algo.
// quality-ignore cognitive: tabela de decisão
func F() {}

// quality-ignore params
func G(a int) {}

func H() {}
`)
	f, g, h := file.Functions[0], file.Functions[1], file.Functions[2]
	if !slices.Equal(f.Ignores, []IgnoreMark{{Rule: "cognitive", Reason: "tabela de decisão", Line: 4}}) {
		t.Errorf("F = %+v", f.Ignores)
	}
	if !slices.Equal(g.Ignores, []IgnoreMark{{Rule: "params", Reason: "", Line: 7}}) || len(h.Ignores) != 0 {
		t.Errorf("G = %+v, H = %+v", g.Ignores, h.Ignores)
	}
}

func TestLinhasETokens(t *testing.T) {
	file := measure(t, `
import "fmt"

// F imprime.
func F() {
	// comentário

	fmt.Println(`+"`a\nb`"+`)
}
`)
	if !slices.Equal(file.CodeLines, []int{1, 3, 6, 9, 10, 11}) {
		t.Errorf("codeLines = %v", file.CodeLines)
	}
	var texts []string
	for _, token := range file.Tokens {
		texts = append(texts, token.Text)
	}
	want := []string{"package", "a", "func", "F", "(", ")", "{", "fmt", ".", "Println", "(", "`a\nb`", ")", "}"}
	if !slices.Equal(texts, want) {
		t.Errorf("tokens = %q", texts)
	}
}

func TestErroDeSintaxe(t *testing.T) {
	_, err := measureFile("pkg/a.go", []byte("package a\nfunc {"))
	if err == nil || !strings.Contains(err.Error(), "pkg/a.go:2") {
		t.Errorf("err = %v", err)
	}
}
