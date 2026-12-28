// Command gometer mede arquivos Go: lê {"root","files"} na entrada e escreve {"files"} na saída,
// com os mesmos campos do medidor de TypeScript.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

type request struct {
	Root  string   `json:"root"`
	Files []string `json:"files"`
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	var in request
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
		return fmt.Errorf("entrada inválida: %w", err)
	}
	files := make([]FileMetrics, 0, len(in.Files))
	for _, path := range in.Files {
		src, err := os.ReadFile(filepath.Join(in.Root, path))
		if err != nil {
			return err
		}
		file, err := measureFile(path, src)
		if err != nil {
			return err
		}
		files = append(files, file)
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"files": files})
}
