//go:build js

// Pulumi ESC's evaluator for JavaScript hosts, for the load test. It asks the same functions of a host
// for the same things as escape's evaluator for JavaScript, and answers the same. Each evaluation has a
// goroutine, so that others go on in the instance while one waits for the host.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"syscall/js"

	"github.com/pulumi/pulumi/sdk/v3/go/common/esc"
	"github.com/pulumi/pulumi/sdk/v3/go/common/esc/eval"
	"github.com/pulumi/pulumi/sdk/v3/go/common/esc/schema"
)

type settled struct {
	value js.Value
	err   error
}

// The evaluations that wait for a promise. One function for all of them takes less than two for each.
var (
	waiting  = map[int]chan settled{}
	lastWait int
	settle   = js.FuncOf(func(_ js.Value, args []js.Value) any {
		id := args[0].Int()
		done := waiting[id]
		delete(waiting, id)
		if args[1].Bool() {
			done <- settled{value: args[2]}
		} else {
			done <- settled{err: errors.New(args[2].String())}
		}
		return nil
	})
	follow = js.Global().Get("Function").New("promise", "id", "settle",
		"promise.then((value) => settle(id, true, value), (error) => settle(id, false, error.message))")
)

// await parks the goroutine until a promise settles.
func await(promise js.Value) (js.Value, error) {
	lastWait++
	done := make(chan settled, 1)
	waiting[lastWait] = done
	follow.Invoke(promise, lastWait, settle)
	found := <-done
	return found.value, found.err
}

type jsHost struct{ host js.Value }

func (h jsHost) AuthorizeImport(_ context.Context, importer, imported string, isRoot bool) error {
	_, err := await(h.host.Call("authorizeImport", importer, imported, isRoot))
	return err
}

func (h jsHost) LoadEnvironment(_ context.Context, name string) ([]byte, string, eval.Decrypter, error) {
	found, err := await(h.host.Call("loadEnvironment", name))
	if err != nil {
		return nil, "", nil, err
	}
	resolved := found.Get("name").String()
	return []byte(found.Get("yaml").String()), resolved, jsDecrypter{h.host, resolved}, nil
}

func (h jsHost) LoadProvider(_ context.Context, name string) (esc.Provider, error) {
	provider, err := await(h.host.Call("loadProvider", name))
	if err != nil {
		return nil, err
	}
	if provider.Get("inputs").Type() != js.TypeBoolean || provider.Get("outputs").Type() != js.TypeBoolean {
		return nil, errors.New("the load test has no providers with schemas")
	}
	return jsProvider{provider}, nil
}

func (jsHost) LoadRotator(_ context.Context, name string) (esc.Rotator, error) {
	return nil, fmt.Errorf("the load test has no rotator %q", name)
}

type jsDecrypter struct {
	host        js.Value
	environment string
}

func (d jsDecrypter) Decrypt(_ context.Context, ciphertext []byte) ([]byte, error) {
	given := js.Global().Get("Uint8Array").New(len(ciphertext))
	js.CopyBytesToJS(given, ciphertext)
	found, err := await(d.host.Call("decrypt", d.environment, given))
	if err != nil {
		return nil, err
	}
	plaintext := make([]byte, found.Get("length").Int())
	js.CopyBytesToGo(plaintext, found)
	return plaintext, nil
}

type jsProvider struct{ provider js.Value }

func (jsProvider) Schema() (*schema.Schema, *schema.Schema) { return schema.Always(), schema.Always() }

func (p jsProvider) Open(_ context.Context, inputs map[string]esc.Value, where esc.EnvExecContext) (esc.Value, error) {
	given, err := json.Marshal(inputs)
	if err != nil {
		return esc.Value{}, err
	}
	values, err := json.Marshal(esc.NewValue(where.Values()).ToJSON(false))
	if err != nil {
		return esc.Value{}, err
	}
	execution := js.Global().Get("Object").New()
	execution.Set("rootEnvironment", where.GetRootEnvironmentName())
	execution.Set("currentEnvironment", where.GetCurrentEnvironmentName())
	execution.Set("values", js.Global().Get("JSON").Call("parse", string(values)))
	found, err := await(p.provider.Call("open", string(given), execution))
	if err != nil {
		return esc.Value{}, err
	}
	var output esc.Value
	err = json.Unmarshal([]byte(found.String()), &output)
	return output, err
}

// open evaluates as `open` of escape's evaluator for JavaScript does.
func open(name, source, given string, host js.Value) (environment, diagnostics string, err error) {
	var plain map[string]any
	if err := json.Unmarshal([]byte(given), &plain); err != nil {
		return "", "", err
	}
	values := map[string]esc.Value{}
	for key, value := range plain {
		if values[key], err = esc.FromJSON(value); err != nil {
			return "", "", err
		}
	}
	execContext, err := esc.NewExecContext(values)
	if err != nil {
		return "", "", err
	}
	decl, diags, err := eval.LoadYAMLBytes(name, []byte(source))
	if err != nil {
		return "", "", err
	}
	var env *esc.Environment
	if !diags.HasErrors() {
		bridge := jsHost{host}
		opened, more := eval.EvalEnvironment(context.Background(), name, decl, jsDecrypter{host, name}, bridge, bridge,
			execContext, eval.EvalOptions{TraceMode: eval.TraceModeFull})
		env = opened
		diags.Extend(more...)
	}
	encoded, err := json.Marshal(env)
	if err != nil {
		return "", "", err
	}
	summaries := make([]string, len(diags))
	for i, diag := range diags {
		summaries[i] = diag.Summary
	}
	listed, err := json.Marshal(summaries)
	return string(encoded), string(listed), err
}

func init() {
	// escOpen(name, yaml, context, host, resolve, reject) calls `resolve` with the environment and the
	// summaries of the diagnostics, both as JSON.
	js.Global().Set("escOpen", js.FuncOf(func(_ js.Value, args []js.Value) any {
		name, source, given := args[0].String(), args[1].String(), args[2].String()
		host, resolve, reject := args[3], args[4], args[5]
		go func() {
			environment, diagnostics, err := open(name, source, given, host)
			if err != nil {
				reject.Invoke(err.Error())
				return
			}
			resolve.Invoke(environment, diagnostics)
		}()
		return nil
	}))
}
