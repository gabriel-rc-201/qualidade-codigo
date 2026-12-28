package main

import (
	"go/ast"
	"go/parser"
	"go/scanner"
	"go/token"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/uudashr/gocognit"
)

type Token struct {
	Text string `json:"text"`
	Line int    `json:"line"`
}

type IgnoreMark struct {
	Rule   string `json:"rule"`
	Reason string `json:"reason"`
	Line   int    `json:"line"`
}

type FunctionMetric struct {
	Name         string       `json:"name"`
	Line         int          `json:"line"`
	EndLine      int          `json:"endLine"`
	Cyclomatic   int          `json:"cyclomatic"`
	Cognitive    int          `json:"cognitive"`
	Lines        int          `json:"lines"`
	Nesting      int          `json:"nesting"`
	Params       int          `json:"params"`
	ParamsExempt bool         `json:"paramsExempt"`
	Ignores      []IgnoreMark `json:"ignores"`
}

type FileMetrics struct {
	Path      string           `json:"path"`
	CodeLines []int            `json:"codeLines"`
	Functions []FunctionMetric `json:"functions"`
	Tokens    []Token          `json:"tokens"`
}

func measureFile(path string, src []byte) (FileMetrics, error) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, path, src, parser.ParseComments)
	if err != nil {
		return FileMetrics{}, err
	}
	tokens, codeLines := readTokens(src, importRanges(fset, file))
	metrics := FileMetrics{Path: path, CodeLines: codeLines, Functions: []FunctionMetric{}, Tokens: tokens}
	for _, decl := range file.Decls {
		if fn, ok := decl.(*ast.FuncDecl); ok && fn.Body != nil {
			metrics.Functions = append(metrics.Functions, measureFunc(fset, fn, codeLines))
		}
	}
	return metrics, nil
}

func importRanges(fset *token.FileSet, file *ast.File) (ranges [][2]int) {
	for _, decl := range file.Decls {
		if gen, ok := decl.(*ast.GenDecl); ok && gen.Tok == token.IMPORT {
			ranges = append(ranges, [2]int{fset.Position(gen.Pos()).Offset, fset.Position(gen.End()).Offset})
		}
	}
	return ranges
}

// readTokens devolve os tokens (sem comentário, ";" nem import) e as linhas que têm código.
func readTokens(src []byte, imports [][2]int) ([]Token, []int) {
	fset := token.NewFileSet()
	file := fset.AddFile("", fset.Base(), len(src))
	var s scanner.Scanner
	s.Init(file, src, nil, 0)

	tokens := []Token{}
	lines := map[int]bool{}
	for {
		pos, tok, lit := s.Scan()
		if tok == token.EOF {
			break
		}
		if tok == token.SEMICOLON {
			continue
		}
		if lit == "" {
			lit = tok.String()
		}
		at := file.Position(pos)
		for line := at.Line; line <= at.Line+strings.Count(lit, "\n"); line++ {
			lines[line] = true
		}
		inImport := slices.ContainsFunc(imports, func(r [2]int) bool { return at.Offset >= r[0] && at.Offset < r[1] })
		if !inImport {
			tokens = append(tokens, Token{Text: lit, Line: at.Line})
		}
	}

	codeLines := make([]int, 0, len(lines))
	for line := range lines {
		codeLines = append(codeLines, line)
	}
	slices.Sort(codeLines)
	return tokens, codeLines
}

func measureFunc(fset *token.FileSet, fn *ast.FuncDecl, codeLines []int) FunctionMetric {
	line := fset.Position(fn.Pos()).Line
	endLine := fset.Position(fn.End() - 1).Line
	count := 0
	for _, l := range codeLines {
		if l >= line && l <= endLine {
			count++
		}
	}
	return FunctionMetric{
		Name:         funcName(fn),
		Line:         line,
		EndLine:      endLine,
		Cyclomatic:   cyclomatic(fn.Body),
		Cognitive:    gocognit.Complexity(fn),
		Lines:        count,
		Nesting:      nesting(fn.Body),
		Params:       params(fn),
		ParamsExempt: isConstructor(fn.Name.Name),
		Ignores:      ignoreMarks(fset, fn.Doc),
	}
}

func funcName(fn *ast.FuncDecl) string {
	if fn.Recv == nil || len(fn.Recv.List) == 0 {
		return fn.Name.Name
	}
	expr, pointer := fn.Recv.List[0].Type, ""
	if star, ok := expr.(*ast.StarExpr); ok {
		expr, pointer = star.X, "*"
	}
	switch generic := expr.(type) {
	case *ast.IndexExpr:
		expr = generic.X
	case *ast.IndexListExpr:
		expr = generic.X
	}
	name := "?"
	if ident, ok := expr.(*ast.Ident); ok {
		name = ident.Name
	}
	return "(" + pointer + name + ")." + fn.Name.Name
}

// isConstructor reconhece New e NewAlgo; "Newsletter" não é construtor.
func isConstructor(name string) bool {
	rest, ok := strings.CutPrefix(name, "New")
	return ok && (rest == "" || unicode.IsUpper([]rune(rest)[0]))
}

func params(fn *ast.FuncDecl) (total int) {
	for _, field := range fn.Type.Params.List {
		if isContext(field.Type) {
			continue
		}
		total += max(len(field.Names), 1)
	}
	return total
}

func isContext(expr ast.Expr) bool {
	selector, ok := expr.(*ast.SelectorExpr)
	if !ok || selector.Sel.Name != "Context" {
		return false
	}
	pkg, ok := selector.X.(*ast.Ident)
	return ok && pkg.Name == "context"
}

func cyclomatic(body *ast.BlockStmt) int {
	total := 1
	ast.Inspect(body, func(node ast.Node) bool {
		switch n := node.(type) {
		case *ast.IfStmt, *ast.ForStmt, *ast.RangeStmt:
			total++
		case *ast.CaseClause:
			if n.List != nil {
				total++
			}
		case *ast.CommClause:
			if n.Comm != nil {
				total++
			}
		case *ast.BinaryExpr:
			if n.Op == token.LAND || n.Op == token.LOR {
				total++
			}
		}
		return true
	})
	return total
}

// opensBlock diz se o nó abre um nível de aninhamento; `else if` continua o nível do `if`.
func opensBlock(node, parent ast.Node) bool {
	switch n := node.(type) {
	case *ast.IfStmt:
		outer, ok := parent.(*ast.IfStmt)
		return !ok || outer.Else != n
	case *ast.ForStmt, *ast.RangeStmt, *ast.SwitchStmt, *ast.TypeSwitchStmt, *ast.SelectStmt:
		return true
	}
	return false
}

func nesting(body *ast.BlockStmt) (deepest int) {
	var path []ast.Node
	var opened []bool
	depth := 0
	ast.Inspect(body, func(node ast.Node) bool {
		if node == nil {
			if opened[len(opened)-1] {
				depth--
			}
			path, opened = path[:len(path)-1], opened[:len(opened)-1]
			return true
		}
		var parent ast.Node
		if len(path) > 0 {
			parent = path[len(path)-1]
		}
		opens := opensBlock(node, parent)
		if opens {
			depth++
			deepest = max(deepest, depth)
		}
		path, opened = append(path, node), append(opened, opens)
		return true
	})
	return deepest
}

var ignorePattern = regexp.MustCompile(`quality-ignore\s+([a-z][a-z-]*)\s*(?::(.*))?`)

func ignoreMarks(fset *token.FileSet, doc *ast.CommentGroup) []IgnoreMark {
	marks := []IgnoreMark{}
	if doc == nil {
		return marks
	}
	for _, comment := range doc.List {
		start := fset.Position(comment.Pos()).Line
		for offset, text := range strings.Split(comment.Text, "\n") {
			if match := ignorePattern.FindStringSubmatch(text); match != nil {
				reason := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(match[2]), "*/"))
				marks = append(marks, IgnoreMark{Rule: match[1], Reason: reason, Line: start + offset})
			}
		}
	}
	return marks
}
