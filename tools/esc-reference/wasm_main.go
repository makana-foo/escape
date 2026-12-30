//go:build js

// Pulumi ESC's evaluator as a WebAssembly module, for the benchmark. esc_harness.blood builds it
// inside the pinned SDK, beside upstream's fixture providers and crypter, which it copies from the
// eval package's tests. It exports what runBench in reference_test.go does.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"syscall/js"

	"github.com/pulumi/pulumi/sdk/v3/go/common/esc"
	"github.com/pulumi/pulumi/sdk/v3/go/common/esc/eval"
	"github.com/pulumi/pulumi/sdk/v3/go/common/esc/syntax"
)

type memoryEnvironments map[string]string

func (e memoryEnvironments) LoadEnvironment(_ context.Context, name string) ([]byte, string, eval.Decrypter, error) {
	definition, ok := e[name]
	if !ok {
		return nil, "", nil, fmt.Errorf("environment %q not found", name)
	}
	return []byte(definition), name, rot128{}, nil
}

func (memoryEnvironments) AuthorizeImport(_ context.Context, _, _ string, _ bool) error {
	return nil
}

type golden struct {
	EvalDiags syntax.Diagnostics `json:"evalDiags,omitempty"`
	Eval      *esc.Environment   `json:"eval,omitempty"`
}

func evaluate(name string, source []byte, imports string, repeats int) ([]byte, error) {
	var environments memoryEnvironments
	if err := json.Unmarshal([]byte(imports), &environments); err != nil {
		return nil, err
	}
	execContext, err := esc.NewExecContext(map[string]esc.Value{
		"pulumi": esc.NewValue(map[string]esc.Value{
			"user": esc.NewValue(map[string]esc.Value{"id": esc.NewValue("USER_123")}),
		}),
	})
	if err != nil {
		return nil, err
	}
	var last []byte
	for range repeats {
		decl, _, err := eval.LoadYAMLBytes(name, source)
		if err != nil {
			return nil, err
		}
		env, diags := eval.EvalEnvironment(context.Background(), name, decl, rot128{}, testProviders{}, environments,
			execContext, eval.EvalOptions{TraceMode: eval.TraceModeFull})
		last, err = json.Marshal(golden{Eval: env, EvalDiags: diags})
		if err != nil {
			return nil, err
		}
	}
	return last, nil
}

func main() {
	// escRun(name, source, environments, repeats) returns the checksum of what it wrote last.
	js.Global().Set("escRun", js.FuncOf(func(_ js.Value, args []js.Value) any {
		last, err := evaluate(args[0].String(), []byte(args[1].String()), args[2].String(), args[3].Int())
		if err != nil {
			return "error: " + err.Error()
		}
		hash := fnv.New64a()
		hash.Write(last)
		return fmt.Sprintf("%016x", hash.Sum64())
	}))
	select {}
}
